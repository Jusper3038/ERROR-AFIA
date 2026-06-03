ALTER TABLE public.ecommerce_orders
ADD COLUMN IF NOT EXISTS delivery_zone_id TEXT,
ADD COLUMN IF NOT EXISTS delivery_zone_label TEXT,
ADD COLUMN IF NOT EXISTS delivery_distance_km NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (delivery_distance_km >= 0),
ADD COLUMN IF NOT EXISTS platform_sales_commission NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (platform_sales_commission >= 0),
ADD COLUMN IF NOT EXISTS platform_delivery_commission NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (platform_delivery_commission >= 0),
ADD COLUMN IF NOT EXISTS rider_payout NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (rider_payout >= 0),
ADD COLUMN IF NOT EXISTS pharmacy_net_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (pharmacy_net_amount >= 0),
ADD COLUMN IF NOT EXISTS platform_net_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (platform_net_amount >= 0);

UPDATE public.ecommerce_orders
SET
  pharmacy_net_amount = subtotal,
  platform_net_amount = platform_sales_commission + platform_delivery_commission
WHERE pharmacy_net_amount = 0
  AND platform_net_amount = 0;

CREATE TABLE IF NOT EXISTS public.platform_ecommerce_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE,
  sales_commission_rate NUMERIC(5,2) NOT NULL DEFAULT 3 CHECK (sales_commission_rate >= 0 AND sales_commission_rate <= 100),
  delivery_commission_rate NUMERIC(5,2) NOT NULL DEFAULT 10 CHECK (delivery_commission_rate >= 0 AND delivery_commission_rate <= 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT platform_ecommerce_settings_singleton CHECK (id = TRUE)
);

INSERT INTO public.platform_ecommerce_settings (id, sales_commission_rate, delivery_commission_rate)
VALUES (TRUE, 3, 10)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_ecommerce_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Platform owner can view ecommerce commission settings" ON public.platform_ecommerce_settings;
CREATE POLICY "Platform owner can view ecommerce commission settings"
ON public.platform_ecommerce_settings
FOR SELECT
USING (public.is_platform_owner(auth.uid()));

DROP POLICY IF EXISTS "Platform owner can update ecommerce commission settings" ON public.platform_ecommerce_settings;
CREATE POLICY "Platform owner can update ecommerce commission settings"
ON public.platform_ecommerce_settings
FOR UPDATE
USING (public.is_platform_owner(auth.uid()))
WITH CHECK (public.is_platform_owner(auth.uid()));

CREATE OR REPLACE FUNCTION public.create_ecommerce_order(
  p_store_id UUID,
  p_customer_name TEXT,
  p_customer_phone TEXT,
  p_customer_email TEXT DEFAULT '',
  p_delivery_method TEXT DEFAULT 'pickup',
  p_delivery_zone_id TEXT DEFAULT NULL,
  p_delivery_address TEXT DEFAULT '',
  p_notes TEXT DEFAULT '',
  p_items JSONB DEFAULT '[]'::jsonb
)
RETURNS public.ecommerce_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store public.ecommerce_stores%ROWTYPE;
  v_customer_id UUID := gen_random_uuid();
  v_order_id UUID := gen_random_uuid();
  v_order public.ecommerce_orders%ROWTYPE;
  v_item JSONB;
  v_product public.ecommerce_products%ROWTYPE;
  v_drug public.drugs%ROWTYPE;
  v_product_id UUID;
  v_quantity INTEGER;
  v_expected_unit_price NUMERIC(12,2);
  v_subtotal NUMERIC(12,2) := 0;
  v_delivery_fee NUMERIC(12,2) := 0;
  v_total NUMERIC(12,2) := 0;
  v_order_number TEXT;
  v_settings JSONB := '{}'::jsonb;
  v_free_delivery_threshold NUMERIC(12,2) := 3000;
  v_delivery_base_fee NUMERIC(12,2) := 100;
  v_delivery_per_km_fee NUMERIC(12,2) := 35;
  v_delivery_minimum_fee NUMERIC(12,2) := 150;
  v_delivery_distance_km NUMERIC(12,2) := 0;
  v_delivery_zone_id TEXT := NULL;
  v_delivery_zone_label TEXT := NULL;
  v_sales_commission_rate NUMERIC(5,2) := 3;
  v_delivery_commission_rate NUMERIC(5,2) := 10;
  v_platform_sales_commission NUMERIC(12,2) := 0;
  v_platform_delivery_commission NUMERIC(12,2) := 0;
  v_rider_payout NUMERIC(12,2) := 0;
  v_pharmacy_net_amount NUMERIC(12,2) := 0;
  v_platform_net_amount NUMERIC(12,2) := 0;
  v_zone JSONB;
BEGIN
  SELECT *
  INTO v_store
  FROM public.ecommerce_stores
  WHERE id = p_store_id
    AND status = 'published';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This shop is not available for checkout';
  END IF;

  IF length(trim(COALESCE(p_customer_name, ''))) = 0 THEN
    RAISE EXCEPTION 'Customer name is required';
  END IF;

  IF length(trim(COALESCE(p_customer_phone, ''))) = 0 THEN
    RAISE EXCEPTION 'Customer phone is required';
  END IF;

  IF p_delivery_method NOT IN ('pickup', 'delivery') THEN
    RAISE EXCEPTION 'Invalid delivery method';
  END IF;

  IF p_delivery_method = 'delivery' AND length(trim(COALESCE(p_delivery_address, ''))) = 0 THEN
    RAISE EXCEPTION 'Delivery address is required';
  END IF;

  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one product to checkout';
  END IF;

  FOR v_item IN
    SELECT value
    FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
    v_quantity := COALESCE((v_item->>'quantity')::integer, 0);
    v_expected_unit_price := NULLIF(v_item->>'expected_unit_price', '')::numeric;

    IF v_product_id IS NULL OR v_quantity <= 0 THEN
      RAISE EXCEPTION 'Invalid checkout item';
    END IF;

    SELECT *
    INTO v_product
    FROM public.ecommerce_products
    WHERE id = v_product_id
      AND store_id = v_store.id
      AND is_active = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'One of the selected products is no longer available';
    END IF;

    IF v_product.inventory_drug_id IS NULL THEN
      RAISE EXCEPTION '% is not linked to pharmacy inventory', v_product.name;
    END IF;

    SELECT *
    INTO v_drug
    FROM public.drugs
    WHERE id = v_product.inventory_drug_id
      AND user_id = v_store.owner_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Inventory item for % is not available', v_product.name;
    END IF;

    IF v_drug.stock_quantity < v_quantity THEN
      RAISE EXCEPTION '% only has % left', v_product.name, v_drug.stock_quantity;
    END IF;

    IF v_expected_unit_price IS NOT NULL AND v_expected_unit_price <> v_product.price THEN
      RAISE EXCEPTION 'Price changed for %. Refresh the cart and try again', v_product.name;
    END IF;

    v_subtotal := v_subtotal + (v_product.price * v_quantity);
  END LOOP;

  v_settings := COALESCE(v_store.settings, '{}'::jsonb);
  v_free_delivery_threshold := COALESCE(NULLIF(v_settings->>'freeDeliveryThreshold', '')::numeric, v_free_delivery_threshold);
  v_delivery_base_fee := COALESCE(NULLIF(v_settings->>'deliveryBaseFee', '')::numeric, v_delivery_base_fee);
  v_delivery_per_km_fee := COALESCE(NULLIF(v_settings->>'deliveryPerKmFee', '')::numeric, v_delivery_per_km_fee);
  v_delivery_minimum_fee := COALESCE(NULLIF(v_settings->>'deliveryMinimumFee', '')::numeric, v_delivery_minimum_fee);

  SELECT
    sales_commission_rate,
    delivery_commission_rate
  INTO
    v_sales_commission_rate,
    v_delivery_commission_rate
  FROM public.platform_ecommerce_settings
  WHERE id = TRUE;

  IF p_delivery_method = 'delivery' THEN
    IF jsonb_typeof(v_settings->'deliveryZones') = 'array' THEN
      SELECT zone
      INTO v_zone
      FROM jsonb_array_elements(v_settings->'deliveryZones') zone
      WHERE zone->>'id' = COALESCE(p_delivery_zone_id, '')
      LIMIT 1;

      IF v_zone IS NULL THEN
        SELECT zone
        INTO v_zone
        FROM jsonb_array_elements(v_settings->'deliveryZones') zone
        LIMIT 1;
      END IF;

      v_delivery_zone_id := v_zone->>'id';
      v_delivery_zone_label := v_zone->>'label';
      v_delivery_distance_km := COALESCE(NULLIF(v_zone->>'distanceKm', '')::numeric, 0);
    END IF;

    IF v_subtotal < v_free_delivery_threshold THEN
      v_delivery_fee := GREATEST(
        v_delivery_minimum_fee,
        v_delivery_base_fee + (v_delivery_distance_km * v_delivery_per_km_fee)
      );
    END IF;
  END IF;

  v_platform_sales_commission := round(v_subtotal * (v_sales_commission_rate / 100), 2);
  v_platform_delivery_commission := round(v_delivery_fee * (v_delivery_commission_rate / 100), 2);
  v_rider_payout := GREATEST(0, v_delivery_fee - v_platform_delivery_commission);
  v_pharmacy_net_amount := GREATEST(0, v_subtotal - v_platform_sales_commission);
  v_platform_net_amount := v_platform_sales_commission + v_platform_delivery_commission;
  v_total := v_subtotal + v_delivery_fee;
  v_order_number := 'ORD-' || to_char(clock_timestamp(), 'YYMMDDHH24MISSMS') || '-' || upper(substr(replace(v_order_id::text, '-', ''), 1, 4));

  INSERT INTO public.ecommerce_customers (
    id,
    store_id,
    name,
    phone,
    email
  )
  VALUES (
    v_customer_id,
    v_store.id,
    trim(p_customer_name),
    trim(p_customer_phone),
    lower(trim(COALESCE(p_customer_email, '')))
  );

  INSERT INTO public.ecommerce_orders (
    id,
    store_id,
    customer_id,
    order_number,
    customer_name,
    customer_phone,
    customer_email,
    delivery_method,
    delivery_address,
    delivery_zone_id,
    delivery_zone_label,
    delivery_distance_km,
    payment_method,
    subtotal,
    delivery_fee,
    total_amount,
    platform_sales_commission,
    platform_delivery_commission,
    rider_payout,
    pharmacy_net_amount,
    platform_net_amount,
    notes
  )
  VALUES (
    v_order_id,
    v_store.id,
    v_customer_id,
    v_order_number,
    trim(p_customer_name),
    trim(p_customer_phone),
    lower(trim(COALESCE(p_customer_email, ''))),
    p_delivery_method,
    CASE WHEN p_delivery_method = 'delivery' THEN trim(COALESCE(p_delivery_address, '')) ELSE '' END,
    v_delivery_zone_id,
    v_delivery_zone_label,
    v_delivery_distance_km,
    'cash',
    v_subtotal,
    v_delivery_fee,
    v_total,
    v_platform_sales_commission,
    v_platform_delivery_commission,
    v_rider_payout,
    v_pharmacy_net_amount,
    v_platform_net_amount,
    trim(COALESCE(p_notes, ''))
  )
  RETURNING * INTO v_order;

  FOR v_item IN
    SELECT value
    FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := NULLIF(v_item->>'product_id', '')::uuid;
    v_quantity := COALESCE((v_item->>'quantity')::integer, 0);

    SELECT *
    INTO v_product
    FROM public.ecommerce_products
    WHERE id = v_product_id
      AND store_id = v_store.id
      AND is_active = true;

    INSERT INTO public.ecommerce_order_items (
      order_id,
      product_id,
      product_name,
      quantity,
      unit_price,
      total_price
    )
    VALUES (
      v_order.id,
      v_product.id,
      v_product.name,
      v_quantity,
      v_product.price,
      v_product.price * v_quantity
    );
  END LOOP;

  RETURN v_order;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_ecommerce_order(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;

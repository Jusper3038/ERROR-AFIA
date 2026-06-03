-- Ecommerce products use pharmacy inventory as the single source of stock.
-- Storefront products keep a mirrored stock_quantity only for public display/search.

UPDATE public.ecommerce_products product
SET inventory_drug_id = (
      SELECT drug.id
      FROM public.drugs drug
      JOIN public.ecommerce_stores store
        ON store.id = product.store_id
       AND store.owner_user_id = drug.user_id
      WHERE lower(drug.name) = lower(product.name)
      ORDER BY drug.created_at DESC
      LIMIT 1
    ),
    stock_quantity = COALESCE((
      SELECT drug.stock_quantity
      FROM public.drugs drug
      JOIN public.ecommerce_stores store
        ON store.id = product.store_id
       AND store.owner_user_id = drug.user_id
      WHERE lower(drug.name) = lower(product.name)
      ORDER BY drug.created_at DESC
      LIMIT 1
    ), product.stock_quantity),
    track_inventory = true
WHERE product.inventory_drug_id IS NULL
  AND EXISTS (
    SELECT 1
    FROM public.drugs drug
    JOIN public.ecommerce_stores store
      ON store.id = product.store_id
     AND store.owner_user_id = drug.user_id
    WHERE lower(drug.name) = lower(product.name)
  );

INSERT INTO public.drugs (
  user_id,
  name,
  buying_price,
  selling_price,
  stock_quantity,
  low_stock_threshold,
  serial_number
)
SELECT
  store.owner_user_id,
  product.name,
  0,
  product.price,
  0,
  10,
  'ecommerce-product:' || product.id::text
FROM public.ecommerce_products product
JOIN public.ecommerce_stores store
  ON store.id = product.store_id
WHERE product.inventory_drug_id IS NULL;

UPDATE public.ecommerce_products product
SET inventory_drug_id = drug.id,
    stock_quantity = drug.stock_quantity,
    track_inventory = true
FROM public.drugs drug
WHERE product.inventory_drug_id IS NULL
  AND drug.serial_number = 'ecommerce-product:' || product.id::text;

ALTER TABLE public.ecommerce_products
DROP CONSTRAINT IF EXISTS ecommerce_products_inventory_drug_required;

ALTER TABLE public.ecommerce_products
ADD CONSTRAINT ecommerce_products_inventory_drug_required
CHECK (inventory_drug_id IS NOT NULL) NOT VALID;

ALTER TABLE public.ecommerce_products
VALIDATE CONSTRAINT ecommerce_products_inventory_drug_required;

CREATE OR REPLACE FUNCTION public.sync_ecommerce_product_inventory_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store public.ecommerce_stores%ROWTYPE;
  v_drug public.drugs%ROWTYPE;
BEGIN
  SELECT *
  INTO v_store
  FROM public.ecommerce_stores
  WHERE id = NEW.store_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ecommerce store not found';
  END IF;

  IF NEW.inventory_drug_id IS NOT NULL THEN
    SELECT *
    INTO v_drug
    FROM public.drugs
    WHERE id = NEW.inventory_drug_id
      AND user_id = v_store.owner_user_id;
  END IF;

  IF v_drug.id IS NULL THEN
    SELECT *
    INTO v_drug
    FROM public.drugs
    WHERE user_id = v_store.owner_user_id
      AND lower(name) = lower(NEW.name)
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  IF v_drug.id IS NULL THEN
    INSERT INTO public.drugs (
      user_id,
      name,
      buying_price,
      selling_price,
      stock_quantity,
      low_stock_threshold,
      serial_number
    )
    VALUES (
      v_store.owner_user_id,
      NEW.name,
      0,
      NEW.price,
      0,
      10,
      'ecommerce-product:' || COALESCE(NEW.id::text, gen_random_uuid()::text)
    )
    RETURNING * INTO v_drug;
  END IF;

  NEW.inventory_drug_id := v_drug.id;
  NEW.stock_quantity := v_drug.stock_quantity;
  NEW.track_inventory := true;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_ecommerce_product_inventory_fields_trigger
ON public.ecommerce_products;

CREATE TRIGGER sync_ecommerce_product_inventory_fields_trigger
BEFORE INSERT OR UPDATE OF inventory_drug_id, store_id, stock_quantity, track_inventory
ON public.ecommerce_products
FOR EACH ROW
EXECUTE FUNCTION public.sync_ecommerce_product_inventory_fields();

CREATE OR REPLACE FUNCTION public.sync_ecommerce_stock_from_inventory()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.ecommerce_products product
  SET stock_quantity = NEW.stock_quantity,
      track_inventory = true
  FROM public.ecommerce_stores store
  WHERE product.inventory_drug_id = NEW.id
    AND product.store_id = store.id
    AND store.owner_user_id = NEW.user_id
    AND product.stock_quantity IS DISTINCT FROM NEW.stock_quantity;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_ecommerce_stock_from_inventory_trigger
ON public.drugs;

CREATE TRIGGER sync_ecommerce_stock_from_inventory_trigger
AFTER UPDATE OF stock_quantity
ON public.drugs
FOR EACH ROW
EXECUTE FUNCTION public.sync_ecommerce_stock_from_inventory();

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
  v_delivery_distance_km NUMERIC(12,2) := 3;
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

  IF p_delivery_method = 'delivery' AND v_subtotal < v_free_delivery_threshold THEN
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

      v_delivery_distance_km := COALESCE(NULLIF(v_zone->>'distanceKm', '')::numeric, v_delivery_distance_km);
    END IF;

    v_delivery_fee := GREATEST(
      v_delivery_minimum_fee,
      v_delivery_base_fee + (v_delivery_distance_km * v_delivery_per_km_fee)
    );
  END IF;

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
    payment_method,
    subtotal,
    delivery_fee,
    total_amount,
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
    'cash',
    v_subtotal,
    v_delivery_fee,
    v_total,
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

CREATE OR REPLACE FUNCTION public.complete_ecommerce_order(p_order_id UUID)
RETURNS public.ecommerce_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.ecommerce_orders%ROWTYPE;
  v_store public.ecommerce_stores%ROWTYPE;
  v_item public.ecommerce_order_items%ROWTYPE;
  v_product public.ecommerce_products%ROWTYPE;
  v_drug public.drugs%ROWTYPE;
  v_completed_at TIMESTAMPTZ := now();
  v_sale_day DATE := timezone('Africa/Nairobi', v_completed_at)::date;
  v_sale_week_start DATE := (
    timezone('Africa/Nairobi', v_completed_at)::date
    - (
      EXTRACT(ISODOW FROM timezone('Africa/Nairobi', v_completed_at))::integer - 1
    )
  )::date;
  v_sale_month INTEGER := EXTRACT(MONTH FROM timezone('Africa/Nairobi', v_completed_at))::integer;
  v_sale_year INTEGER := EXTRACT(YEAR FROM timezone('Africa/Nairobi', v_completed_at))::integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO v_order
  FROM public.ecommerce_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ecommerce order not found';
  END IF;

  SELECT *
  INTO v_store
  FROM public.ecommerce_stores
  WHERE id = v_order.store_id;

  IF NOT FOUND OR v_store.owner_user_id <> public.current_clinic_owner_id() THEN
    RAISE EXCEPTION 'You cannot manage this ecommerce order';
  END IF;

  IF v_order.status = 'completed' AND v_order.stock_deducted_at IS NOT NULL AND v_order.dashboard_recorded_at IS NOT NULL THEN
    RETURN v_order;
  END IF;

  IF v_order.stock_deducted_at IS NULL THEN
    FOR v_item IN
      SELECT *
      FROM public.ecommerce_order_items
      WHERE order_id = v_order.id
      ORDER BY created_at ASC
    LOOP
      SELECT *
      INTO v_product
      FROM public.ecommerce_products
      WHERE id = v_item.product_id
        AND store_id = v_order.store_id;

      IF NOT FOUND OR v_product.inventory_drug_id IS NULL THEN
        RAISE EXCEPTION 'Order item product is not linked to this store inventory';
      END IF;

      SELECT *
      INTO v_drug
      FROM public.drugs
      WHERE id = v_product.inventory_drug_id
        AND user_id = v_store.owner_user_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item for % is not available', v_item.product_name;
      END IF;

      IF v_drug.stock_quantity < v_item.quantity THEN
        RAISE EXCEPTION 'Insufficient pharmacy stock for %', v_drug.name;
      END IF;

      UPDATE public.drugs
      SET stock_quantity = stock_quantity - v_item.quantity
      WHERE id = v_drug.id
        AND user_id = v_store.owner_user_id;
    END LOOP;

    UPDATE public.ecommerce_orders
    SET stock_deducted_at = v_completed_at
    WHERE id = v_order.id
    RETURNING * INTO v_order;
  END IF;

  IF v_order.dashboard_recorded_at IS NULL THEN
    FOR v_item IN
      SELECT *
      FROM public.ecommerce_order_items
      WHERE order_id = v_order.id
      ORDER BY created_at ASC
    LOOP
      SELECT *
      INTO v_product
      FROM public.ecommerce_products
      WHERE id = v_item.product_id
        AND store_id = v_order.store_id;

      IF NOT FOUND OR v_product.inventory_drug_id IS NULL THEN
        RAISE EXCEPTION 'Order item product is not linked to this store inventory';
      END IF;

      SELECT *
      INTO v_drug
      FROM public.drugs
      WHERE id = v_product.inventory_drug_id
        AND user_id = v_store.owner_user_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Inventory item for % is not available', v_item.product_name;
      END IF;

      INSERT INTO public.transactions (
        user_id,
        patient_id,
        drug_id,
        quantity,
        total_cost,
        date,
        sale_day,
        sale_week_start,
        sale_month,
        sale_year,
        unit_buying_price,
        unit_selling_price,
        unit_list_price,
        discount_percentage,
        discount_amount
      )
      VALUES (
        v_store.owner_user_id,
        NULL,
        v_drug.id,
        v_item.quantity,
        v_item.total_price,
        v_completed_at,
        v_sale_day,
        v_sale_week_start,
        v_sale_month,
        v_sale_year,
        COALESCE(v_drug.buying_price, 0),
        v_item.unit_price,
        v_item.unit_price,
        0,
        0
      );
    END LOOP;

    UPDATE public.ecommerce_orders
    SET dashboard_recorded_at = v_completed_at
    WHERE id = v_order.id
    RETURNING * INTO v_order;
  END IF;

  UPDATE public.ecommerce_orders
  SET status = 'completed',
      payment_status = CASE
        WHEN payment_method = 'cash' THEN payment_status
        ELSE payment_status
      END
  WHERE id = v_order.id
  RETURNING * INTO v_order;

  RETURN v_order;
END;
$$;

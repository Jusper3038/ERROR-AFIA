-- Public checkout must go through create_ecommerce_order so prices, stock,
-- delivery fees, and store ownership are recalculated server-side.

DROP POLICY IF EXISTS "Public can create ecommerce customers" ON public.ecommerce_customers;
DROP POLICY IF EXISTS "Public can create ecommerce orders" ON public.ecommerce_orders;
DROP POLICY IF EXISTS "Public can create ecommerce order items" ON public.ecommerce_order_items;

GRANT EXECUTE ON FUNCTION public.create_ecommerce_order(
  UUID,
  TEXT,
  TEXT,
  TEXT,
  TEXT,
  TEXT,
  TEXT,
  TEXT,
  JSONB
) TO anon, authenticated;

DROP POLICY IF EXISTS "Public can create ecommerce order items" ON public.ecommerce_order_items;

CREATE POLICY "Public can create ecommerce order items"
ON public.ecommerce_order_items
FOR INSERT
WITH CHECK (
  product_id IS NOT NULL
  AND quantity > 0
  AND EXISTS (
    SELECT 1
    FROM public.ecommerce_orders orders
    JOIN public.ecommerce_stores store
      ON store.id = orders.store_id
    JOIN public.ecommerce_products product
      ON product.id = ecommerce_order_items.product_id
     AND product.store_id = orders.store_id
    WHERE orders.id = ecommerce_order_items.order_id
      AND store.status = 'published'
      AND product.is_active = true
      AND product.stock_quantity >= ecommerce_order_items.quantity
      AND ecommerce_order_items.unit_price = product.price
      AND ecommerce_order_items.total_price = product.price * ecommerce_order_items.quantity
  )
);

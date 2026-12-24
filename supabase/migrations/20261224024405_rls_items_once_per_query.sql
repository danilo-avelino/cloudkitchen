-- Compras e Faturamento: a permissão dos ITENS chamava app.my_*tenants() uma vez por
-- linha, porque o planner transforma `EXISTS (... tenant_id IN (SELECT f()))` em join.
-- `= ANY (ARRAY(SELECT f()))` tem o mesmo resultado e roda a função uma vez por consulta.
-- Só o USING muda; o WITH CHECK (gravação) fica como está.
set local lock_timeout = '3s';

alter policy purchase_order_items_select on public.purchase_order_items using (
  exists (select 1 from public.purchase_orders po
           where po.id = purchase_order_items.purchase_order_id
             and po.tenant_id = any (array(select app.my_tenants()))));

alter policy purchase_order_items_write on public.purchase_order_items using (
  exists (select 1 from public.purchase_orders po
           where po.id = purchase_order_items.purchase_order_id
             and po.tenant_id = any (array(select app.my_module_tenants('purchases')))));

alter policy goods_receipt_items_select on public.goods_receipt_items using (
  exists (select 1 from public.goods_receipts gr
           where gr.id = goods_receipt_items.goods_receipt_id
             and gr.tenant_id = any (array(select app.my_tenants()))));

alter policy goods_receipt_items_write on public.goods_receipt_items using (
  exists (select 1 from public.goods_receipts gr
           where gr.id = goods_receipt_items.goods_receipt_id
             and gr.tenant_id = any (array(select app.my_module_tenants('purchases')))));

alter policy revenue_payment_breakdown_select on public.revenue_payment_breakdown using (
  exists (select 1 from public.revenue_entries re
           where re.id = revenue_payment_breakdown.revenue_entry_id
             and re.tenant_id = any (array(select app.my_tenants()))));

alter policy revenue_payment_breakdown_write on public.revenue_payment_breakdown using (
  exists (select 1 from public.revenue_entries re
           where re.id = revenue_payment_breakdown.revenue_entry_id
             and re.tenant_id = any (array(select app.my_module_tenants('revenue')))));

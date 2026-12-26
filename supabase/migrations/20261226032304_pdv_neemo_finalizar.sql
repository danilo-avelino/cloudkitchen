-- PDV: ao finalizar um pedido da Neemo, o caixa escolhe a forma de pagamento (p_method). NULL = a que dá para deduzir do pedido.
DROP FUNCTION public.pdv_order_status(uuid, uuid, text);
CREATE FUNCTION public.pdv_order_status(p_tenant uuid, p_order uuid, p_status text, p_method uuid DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_now text; v_tab uuid;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('preparing', 'ready', 'delivered') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  IF p_method IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.payment_methods WHERE id = p_method AND tenant_id = p_tenant AND is_active) THEN
    RAISE EXCEPTION 'Forma de pagamento inválida.';
  END IF;
  s := app.pdv_session(p_tenant);
  SELECT status, tab_id INTO v_now, v_tab FROM public.pdv_orders WHERE id = p_order AND tenant_id = p_tenant AND status <> 'cancelled' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado ou cancelado.'; END IF;
  IF v_now = p_status THEN RETURN; END IF;  -- outro aparelho já marcou
  -- Voltar para a produção só desfaz um "pronto" marcado sem querer.
  IF p_status = 'preparing' AND v_now <> 'ready' THEN RAISE EXCEPTION 'A fila inicia sozinha quando abre uma vaga.'; END IF;
  UPDATE public.pdv_orders SET status = p_status,
         ready_at = CASE p_status WHEN 'ready' THEN now() WHEN 'preparing' THEN NULL ELSE ready_at END
   WHERE id = p_order;
  IF p_status = 'delivered' THEN
    INSERT INTO public.pdv_payments (tenant_id, tab_id, payment_method_id, amount, client_key)
    SELECT p_tenant, t.id, coalesce(p_method, app.pdv_neemo_method(p_tenant, t.neemo)), x.total, p_order
      FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x
     WHERE t.id = v_tab AND t.neemo IS NOT NULL AND t.status = 'open' AND x.total > 0
    ON CONFLICT (tab_id, client_key) DO NOTHING;
    UPDATE public.pdv_tabs SET status = 'closed', closed_at = now() WHERE id = v_tab AND neemo IS NOT NULL AND status = 'open';
  END IF;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pdv_order_status(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_order_status(uuid, uuid, text, uuid) TO service_role;
NOTIFY pgrst, 'reload schema';

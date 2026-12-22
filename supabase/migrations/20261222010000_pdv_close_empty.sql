-- PDV: conta sem nenhum item não fica parada no salão.
-- 1) Cancelou o último item (ou estornou o pagamento de uma conta sem itens): fecha na hora.
-- 2) Aberta e sem pedido por 1 hora: fecha sozinha (cron a cada 5 minutos). Antes disso a mesa
--    precisa continuar aberta, senão o cliente não consegue pedir pelo QR code.

-- Quem chama já travou a conta.
CREATE OR REPLACE FUNCTION app.pdv_close_if_empty(p_tab uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.pdv_order_items WHERE tab_id = p_tab AND cancelled_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.pdv_payments WHERE tab_id = p_tab AND voided_at IS NULL) THEN RETURN false; END IF;
  RETURN app.pdv_close_if_paid(p_tab);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_cancel_item(p_tenant uuid, p_actor uuid, p_line uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_tab uuid; v_order uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  SELECT tab_id, order_id INTO v_tab, v_order FROM public.pdv_order_items WHERE id = p_line AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_tab);
  IF nullif(trim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo do cancelamento.'; END IF;
  UPDATE public.pdv_order_items SET cancelled_at = now(), cancelled_by = p_actor, cancel_reason = left(trim(p_reason), 200)
   WHERE id = p_line AND cancelled_at IS NULL;
  PERFORM app.pdv_check_overpaid(v_tab);
  UPDATE public.pdv_orders SET status = 'cancelled' WHERE id = v_order
     AND NOT EXISTS (SELECT 1 FROM public.pdv_order_items WHERE order_id = v_order AND cancelled_at IS NULL);
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  PERFORM app.pdv_close_if_empty(v_tab);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_void_payment(p_tenant uuid, p_actor uuid, p_payment uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_tab uuid;
BEGIN
  SELECT tab_id INTO v_tab FROM public.pdv_payments WHERE id = p_payment AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pagamento não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_tab);
  UPDATE public.pdv_payments SET voided_at = now(), voided_by = p_actor WHERE id = p_payment AND voided_at IS NULL;
  PERFORM app.pdv_close_if_empty(v_tab);
END;
$function$;

-- SKIP LOCKED: uma conta em uso neste instante (pedido entrando) fica para a próxima rodada.
CREATE OR REPLACE FUNCTION app.pdv_close_idle()
 RETURNS int
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_id uuid; v_n int := 0;
BEGIN
  FOR v_id IN
    SELECT t.id FROM public.pdv_tabs t
     WHERE t.status = 'open' AND t.opened_at < now() - interval '1 hour'
       AND NOT EXISTS (SELECT 1 FROM public.pdv_order_items i WHERE i.tab_id = t.id AND (i.cancelled_at IS NULL OR i.cancelled_at > now() - interval '1 hour'))
     FOR UPDATE OF t SKIP LOCKED
  LOOP
    IF app.pdv_close_if_empty(v_id) THEN v_n := v_n + 1; END IF;
  END LOOP;
  RETURN v_n;
END;
$function$;

REVOKE EXECUTE ON FUNCTION app.pdv_close_if_empty(uuid), app.pdv_close_idle(), public.pdv_cancel_item(uuid, uuid, uuid, text), public.pdv_void_payment(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_close_if_empty(uuid), app.pdv_close_idle(), public.pdv_cancel_item(uuid, uuid, uuid, text), public.pdv_void_payment(uuid, uuid, uuid) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

SELECT cron.schedule('pdv-close-idle-5min', '*/5 * * * *', 'select app.pdv_close_idle()');

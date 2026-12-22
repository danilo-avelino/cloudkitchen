-- PDV: o primeiro pedido pelo QR code abre a mesa sozinho, sem esperar o garçom.
-- Com o caixa fechado não há pedido: a página do cliente avisa (cash_open).

CREATE OR REPLACE FUNCTION public.pdv_table_order(p_token uuid, p_key uuid, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_table public.pdv_tables; t public.pdv_tabs; v_number int; v_tab uuid;
BEGIN
  SELECT * INTO v_table FROM public.pdv_tables WHERE token = p_token AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este QR code não vale mais. Chame o garçom.'; END IF;
  IF NOT (SELECT qr_ordering FROM public.pdv_settings WHERE tenant_id = v_table.tenant_id) THEN
    RAISE EXCEPTION 'Os pedidos pelo celular estão desligados. Chame o garçom.';
  END IF;
  PERFORM 1 FROM public.pdv_cash_sessions WHERE tenant_id = v_table.tenant_id AND closed_at IS NULL FOR UPDATE;  -- trava: caixa → comanda
  IF NOT FOUND THEN RAISE EXCEPTION 'Ainda não estamos recebendo pedidos pelo celular. Chame o garçom.'; END IF;
  SELECT * INTO t FROM public.pdv_tabs WHERE table_id = v_table.id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    -- Reenvio de um pedido cuja conta já fechou: devolve o número, não abre a mesa de novo.
    SELECT min(o.number) INTO v_number FROM public.pdv_orders o JOIN public.pdv_tabs b ON b.id = o.tab_id
     WHERE b.table_id = v_table.id AND o.tenant_id = v_table.tenant_id AND o.client_key = p_key;
    IF v_number IS NOT NULL THEN RETURN jsonb_build_object('number', v_number); END IF;
    -- Se o pedido der erro (item esgotado), a transação desfaz a abertura também.
    v_tab := public.pdv_open_tab(v_table.tenant_id, v_table.id, NULL, 'Cliente');
    RETURN public.pdv_add_order(v_table.tenant_id, v_tab, 'qr', 'Cliente', p_key, p_items);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pdv_orders WHERE tab_id = t.id AND client_key = p_key) THEN
    IF t.bill_requested_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.pdv_payments WHERE tab_id = t.id AND voided_at IS NULL) THEN
      RAISE EXCEPTION 'A conta já foi pedida. Para pedir mais, chame o garçom.';
    END IF;
    IF (SELECT count(DISTINCT client_key) FROM public.pdv_orders
         WHERE tab_id = t.id AND origin = 'qr' AND created_at > now() - interval '5 minutes') >= 8 THEN
      RAISE EXCEPTION 'Muitos pedidos seguidos. Aguarde alguns minutos ou chame o garçom.';
    END IF;
  END IF;
  RETURN public.pdv_add_order(v_table.tenant_id, t.id, 'qr', 'Cliente', p_key, p_items);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_table_state(p_token uuid, p_menu boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('title', s.title, 'table', t.label, 'ordering', s.qr_ordering, 'called', t.call_at IS NOT NULL,
           'cash_open', EXISTS (SELECT 1 FROM public.pdv_cash_sessions c WHERE c.tenant_id = t.tenant_id AND c.closed_at IS NULL),
           'brand', jsonb_build_object('slug', o.slug, 'color', CASE WHEN s.button_color = 'brand' THEN o.color END, 'accent', o.color, 'logo', s.logo_path),
           'tab', (SELECT app.pdv_tab_json(b.id) FROM public.pdv_tabs b WHERE b.table_id = t.id AND b.status = 'open'))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(t.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_tables t JOIN public.pdv_settings s ON s.tenant_id = t.tenant_id
    LEFT JOIN public.operations o ON o.id = s.operation_id AND o.tenant_id = s.tenant_id
   WHERE t.token = p_token AND t.active;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_table_order(uuid, uuid, jsonb), public.pdv_table_state(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_table_order(uuid, uuid, jsonb), public.pdv_table_state(uuid, boolean) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

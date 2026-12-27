-- PDV: nome da pessoa da mesa (quem pediu / por quem se pagou) e até 6 vagas na cozinha.

ALTER TABLE public.pdv_orders   ADD COLUMN guest text CHECK (length(guest) BETWEEN 1 AND 40);
ALTER TABLE public.pdv_payments ADD COLUMN guest text CHECK (length(guest) BETWEEN 1 AND 40);

CREATE FUNCTION app.pdv_guest(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT nullif(btrim(left(btrim(regexp_replace(p, '\s+', ' ', 'g')), 40)), '');
$function$;
REVOKE EXECUTE ON FUNCTION app.pdv_guest(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_guest(text) TO service_role;

-- Novo parâmetro muda a assinatura: derruba a antiga para não sobrar sobrecarga ambígua.
DROP FUNCTION public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb);
DROP FUNCTION public.pdv_table_order(uuid, uuid, jsonb);
DROP FUNCTION public.pdv_pay(uuid, uuid, uuid, uuid, numeric, uuid);

CREATE FUNCTION public.pdv_add_order(p_tenant uuid, p_tab uuid, p_origin text, p_by text, p_key uuid, p_items jsonb, p_guest text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_number int; v_routes jsonb; v record; v_order uuid; v_missing text;
BEGIN
  s := app.pdv_session(p_tenant);
  -- Reenvio (sinal ruim, toque duplo): devolve o pedido já gravado, mesmo com a conta já fechada.
  SELECT min(number) INTO v_number FROM public.pdv_orders WHERE tab_id = p_tab AND tenant_id = p_tenant AND client_key = p_key;
  IF v_number IS NOT NULL THEN RETURN jsonb_build_object('number', v_number); END IF;
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);

  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Escolha pelo menos um item.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int) WHERE l.qty IS NULL OR l.qty NOT BETWEEN 1 AND 99) THEN
    RAISE EXCEPTION 'Quantidade inválida.';
  END IF;
  SELECT coalesce(max(i.name), 'Um dos itens') INTO v_missing
    FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int)
    LEFT JOIN public.pdv_items i ON i.id = l.id AND i.tenant_id = p_tenant
   WHERE i.id IS NULL OR i.archived_at IS NOT NULL OR NOT i.available
  HAVING count(*) > 0;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION '% não está mais disponível. Atualize o cardápio.', v_missing; END IF;

  UPDATE public.pdv_cash_sessions SET last_number = last_number + 1 WHERE id = s.id RETURNING last_number INTO v_number;
  SELECT routes INTO v_routes FROM public.pdv_settings WHERE tenant_id = p_tenant; -- lido uma vez: mudar no meio não perde item
  FOR v IN SELECT DISTINCT i.sector, r.kds, r.print, r.printer, r.fast
             FROM jsonb_to_recordset(p_items) AS l(id uuid) JOIN public.pdv_items i ON i.id = l.id
            CROSS JOIN LATERAL app.pdv_route(v_routes, i.category) r LOOP
    INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, client_key, kds, print, printer, fast, status, guest)
    VALUES (p_tenant, s.id, p_tab, v_number, v.sector, p_origin, p_by, p_key, v.kds, v.print, v.printer, v.fast, CASE WHEN v.kds THEN 'new' ELSE 'delivered' END, app.pdv_guest(p_guest))
    RETURNING id INTO v_order;
    INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes, options)
    SELECT p_tenant, v_order, p_tab, i.id, i.operation_id, i.name,
           i.price + coalesce((SELECT sum(c.price * c.qty) FROM jsonb_to_recordset(k.picked) AS c(price numeric, qty int)), 0),
           l.qty, left(nullif(trim(l.notes), ''), 200), k.picked
      FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int, notes text, options jsonb) JOIN public.pdv_items i ON i.id = l.id
     CROSS JOIN LATERAL app.pdv_route(v_routes, i.category) r
     CROSS JOIN LATERAL (SELECT app.pdv_pick(i.name, i.options, l.options) AS picked) k
     WHERE i.sector = v.sector AND r.kds = v.kds AND r.print = v.print AND r.printer IS NOT DISTINCT FROM v.printer AND r.fast = v.fast;
  END LOOP;
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = p_tab AND bill_requested_at IS NOT NULL;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  RETURN jsonb_build_object('number', v_number);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb, text) TO service_role;

CREATE FUNCTION public.pdv_table_order(p_token uuid, p_key uuid, p_items jsonb, p_guest text DEFAULT NULL::text)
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
  IF NOT FOUND THEN
    -- Caixa fechado: abre um provisório, que a equipe confirma em "Abrir caixa".
    INSERT INTO public.pdv_cash_sessions (tenant_id, business_date, opening_amount, pending)
    VALUES (v_table.tenant_id, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 0, true) ON CONFLICT DO NOTHING;
    PERFORM 1 FROM public.pdv_cash_sessions WHERE tenant_id = v_table.tenant_id AND closed_at IS NULL FOR UPDATE;
  END IF;
  PERFORM set_config('pdv.pending_ok', '1', true);
  SELECT * INTO t FROM public.pdv_tabs WHERE table_id = v_table.id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN
    -- Reenvio de um pedido cuja conta já fechou: devolve o número, não abre a mesa de novo.
    SELECT min(o.number) INTO v_number FROM public.pdv_orders o JOIN public.pdv_tabs b ON b.id = o.tab_id
     WHERE b.table_id = v_table.id AND o.tenant_id = v_table.tenant_id AND o.client_key = p_key;
    IF v_number IS NOT NULL THEN RETURN jsonb_build_object('number', v_number); END IF;
    -- Se o pedido der erro (item esgotado), a transação desfaz a abertura também.
    v_tab := public.pdv_open_tab(v_table.tenant_id, v_table.id, NULL, 'Cliente');
    RETURN public.pdv_add_order(v_table.tenant_id, v_tab, 'qr', 'Cliente', p_key, p_items, p_guest);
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
  RETURN public.pdv_add_order(v_table.tenant_id, t.id, 'qr', 'Cliente', p_key, p_items, p_guest);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pdv_table_order(uuid, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_table_order(uuid, uuid, jsonb, text) TO service_role;

CREATE FUNCTION public.pdv_pay(p_tenant uuid, p_actor uuid, p_tab uuid, p_method uuid, p_amount numeric, p_key uuid, p_guest text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE x record;
BEGIN
  PERFORM app.pdv_session(p_tenant);
  IF EXISTS (SELECT 1 FROM public.pdv_payments WHERE tenant_id = p_tenant AND tab_id = p_tab AND client_key = p_key) THEN  -- reenvio
    RETURN jsonb_build_object('closed', (SELECT status = 'closed' FROM public.pdv_tabs WHERE id = p_tab));
  END IF;
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  IF NOT EXISTS (SELECT 1 FROM public.payment_methods WHERE id = p_method AND tenant_id = p_tenant AND is_active) THEN
    RAISE EXCEPTION 'Forma de pagamento inválida.';
  END IF;
  SELECT * INTO x FROM app.pdv_tab_totals(p_tab);
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Informe o valor do pagamento.'; END IF;
  IF round(p_amount, 2) > x.total - x.paid THEN RAISE EXCEPTION 'O valor é maior que o que falta pagar.'; END IF;
  INSERT INTO public.pdv_payments (tenant_id, tab_id, payment_method_id, amount, client_key, created_by, guest)
  VALUES (p_tenant, p_tab, p_method, round(p_amount, 2), p_key, p_actor, app.pdv_guest(p_guest));
  RETURN jsonb_build_object('closed', app.pdv_close_if_paid(p_tab));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pdv_pay(uuid, uuid, uuid, uuid, numeric, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_pay(uuid, uuid, uuid, uuid, numeric, uuid, text) TO service_role;

-- Daqui para baixo a assinatura não muda: CREATE OR REPLACE preserva os direitos.
CREATE OR REPLACE FUNCTION public.pdv_move_item(p_tenant uuid, p_actor uuid, p_by text, p_line uuid, p_table uuid, p_tab uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; i public.pdv_order_items; v_to uuid; v_from_label text; v_to_label text; v_order uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  IF nullif(trim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo da transferência.'; END IF;
  SELECT * INTO i FROM public.pdv_order_items WHERE id = p_line AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, i.tab_id);
  SELECT * INTO i FROM public.pdv_order_items WHERE id = p_line FOR UPDATE; -- de novo, já com a conta travada
  IF i.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Este item já foi cancelado ou transferido.'; END IF;

  IF p_table IS NULL AND p_tab IS NULL THEN RAISE EXCEPTION 'Escolha a mesa de destino.'; END IF;
  v_to := CASE WHEN p_table IS NOT NULL THEN public.pdv_open_tab(p_tenant, p_table, NULL, p_by) ELSE p_tab END;
  IF v_to = i.tab_id THEN RAISE EXCEPTION 'O item já está nesta conta.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_to);
  SELECT label INTO v_from_label FROM public.pdv_tabs WHERE id = i.tab_id;
  SELECT label INTO v_to_label FROM public.pdv_tabs WHERE id = v_to;

  INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, status, client_key, created_at, priority_at, started_at, ready_at, kds, print, printer, fast, guest)
  SELECT tenant_id, session_id, v_to, number, sector, origin, by_name, status, gen_random_uuid(), created_at, priority_at, started_at, ready_at, kds, false, printer, fast, guest
    FROM public.pdv_orders WHERE id = i.order_id
  RETURNING id INTO v_order;
  INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes, options, moved_from)
  VALUES (i.tenant_id, v_order, v_to, i.item_id, i.operation_id, i.name, i.price, i.qty, i.notes, i.options, v_from_label);

  UPDATE public.pdv_order_items SET cancelled_at = now(), cancelled_by = p_actor, cancel_reason = left(trim(p_reason), 200), moved_to = v_to_label
   WHERE id = p_line;
  PERFORM app.pdv_check_overpaid(i.tab_id);
  UPDATE public.pdv_orders SET status = 'cancelled' WHERE id = i.order_id
     AND NOT EXISTS (SELECT 1 FROM public.pdv_order_items WHERE order_id = i.order_id AND cancelled_at IS NULL);
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = v_to AND bill_requested_at IS NOT NULL; -- a conta mudou
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  PERFORM app.pdv_close_if_empty(i.tab_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_live(p_tenant uuid, p_stamp text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_cash jsonb; v_session uuid; v jsonb; v_stamp text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Faça login.' USING ERRCODE = '42501'; END IF;

  SELECT s.id, CASE WHEN NOT s.pending THEN jsonb_build_object('id', s.id, 'business_date', s.business_date, 'opening_amount', s.opening_amount, 'opened_at', s.opened_at) END
    INTO v_session, v_cash
    FROM public.pdv_cash_sessions s WHERE s.tenant_id = p_tenant AND s.closed_at IS NULL;

  SELECT jsonb_build_object(
    'cash', v_cash,
    'calls', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'call_at', t.call_at) ORDER BY t.id)
                         FROM public.pdv_tables t WHERE t.tenant_id = p_tenant AND t.call_at IS NOT NULL), '[]'),
    'tabs', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id', t.id, 'table_id', t.table_id, 'label', t.label, 'status', t.status, 'people', t.people, 'service_pct', t.service_pct,
                'discount', t.discount, 'bill_requested_at', t.bill_requested_at, 'bill_staff_at', t.bill_staff_at, 'opened_by_name', t.opened_by_name, 'opened_at', t.opened_at, 'closed_at', t.closed_at, 'neemo', t.neemo, 'online', t.online,
                'payments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'payment_method_id', p.payment_method_id, 'amount', p.amount,
                                             'created_at', p.created_at, 'voided_at', p.voided_at, 'guest', p.guest) ORDER BY p.created_at, p.id)
                                        FROM public.pdv_payments p WHERE p.tab_id = t.id), '[]')) ORDER BY t.opened_at, t.id)
                        FROM public.pdv_tabs t WHERE t.session_id = v_session), '[]'),
    'orders', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id', o.id, 'tab_id', o.tab_id, 'number', o.number, 'sector', o.sector, 'origin', o.origin, 'by_name', o.by_name, 'status', o.status,
                'created_at', o.created_at, 'priority_at', o.priority_at, 'fast', o.fast, 'started_at', o.started_at, 'ready_at', o.ready_at,
                'kds', o.kds, 'print', o.print, 'printer', o.printer, 'guest', o.guest,
                'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'item_id', i.item_id, 'operation_id', i.operation_id, 'name', i.name,
                                          'price', i.price, 'qty', i.qty, 'line_total', i.line_total, 'notes', i.notes, 'options', i.options,
                                          'cancelled_at', i.cancelled_at, 'cancel_reason', i.cancel_reason, 'moved_to', i.moved_to, 'moved_from', i.moved_from) ORDER BY i.ctid)
                                     FROM public.pdv_order_items i WHERE i.order_id = o.id), '[]')) ORDER BY o.created_at, o.id)
                          FROM public.pdv_orders o WHERE o.session_id = v_session), '[]'),
    'moves', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'amount', m.amount, 'notes', m.notes, 'created_at', m.created_at) ORDER BY m.created_at, m.id)
                         FROM public.pdv_cash_movements m WHERE m.session_id = v_session), '[]')
  ) INTO v;

  v_stamp := md5(v::text);
  IF v_stamp = p_stamp THEN RETURN jsonb_build_object('same', true); END IF;
  RETURN v || jsonb_build_object('stamp', v_stamp);
END;
$function$;

CREATE OR REPLACE FUNCTION app.pdv_tab_json(p_tab uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('id', t.id, 'table_id', t.table_id, 'label', t.label, 'opened_at', t.opened_at,
    'bill_requested_at', t.bill_requested_at, 'bill_staff_at', t.bill_staff_at, 'service_pct', t.service_pct,
    'subtotal', x.subtotal, 'discount', x.discount, 'service', x.service, 'total', x.total, 'paid', x.paid,
    'orders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'sector', o.sector,
        'status', CASE WHEN NOT o.kds AND o.status = 'delivered' THEN 'sent' ELSE o.status END,
        'origin', o.origin, 'by', o.by_name, 'guest', o.guest, 'created_at', o.created_at,
        'items', (SELECT jsonb_agg(jsonb_build_object('name', i.name, 'qty', i.qty, 'total', i.line_total, 'notes', i.notes, 'options', i.options,
                    'cancelled', i.cancelled_at IS NOT NULL) ORDER BY i.name) FROM public.pdv_order_items i WHERE i.order_id = o.id))
        ORDER BY o.created_at DESC, o.sector) FROM public.pdv_orders o WHERE o.tab_id = t.id), '[]'::jsonb))
    FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x WHERE t.id = p_tab;
$function$;

-- Cozinha: até 6 pedidos ao mesmo tempo (o valor gravado não muda).
ALTER TABLE public.pdv_settings DROP CONSTRAINT pdv_settings_kds_slots_check;
ALTER TABLE public.pdv_settings ADD CONSTRAINT pdv_settings_kds_slots_check CHECK (kds_slots BETWEEN 1 AND 6);

CREATE OR REPLACE FUNCTION public.pdv_kds_slots(p_tenant uuid, p_slots integer)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_session uuid;
BEGIN
  IF p_slots IS NULL OR p_slots NOT BETWEEN 1 AND 6 THEN RAISE EXCEPTION 'Escolha de 1 a 6 pedidos ao mesmo tempo.'; END IF;
  SELECT id INTO v_session FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL FOR UPDATE;
  UPDATE public.pdv_settings SET kds_slots = p_slots WHERE tenant_id = p_tenant;
  IF v_session IS NOT NULL THEN PERFORM app.pdv_kds_fill(p_tenant, v_session); END IF;
END;
$function$;

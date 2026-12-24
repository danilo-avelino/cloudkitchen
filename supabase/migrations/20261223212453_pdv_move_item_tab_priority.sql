-- PDV: transferir um item para outra mesa e dar prioridade à conta inteira.
--
-- Transferência: a linha de origem fica riscada (cancelled_at + moved_to) e uma cópia nasce na outra conta.
-- Assim totais, cozinha e fechamento, que já ignoram linha cancelada, seguem certos, e o motivo fica guardado.
-- A cópia mantém número, horários, situação e lugar na fila, e não é impressa de novo (a cozinha não refaz o prato).
ALTER TABLE public.pdv_order_items
  ADD COLUMN moved_to text,     -- na origem: nome da mesa que recebeu o item
  ADD COLUMN moved_from text;   -- no destino: nome da mesa de onde ele veio

-- Destino: p_table (mesa livre é aberta na hora) ou p_tab (comanda sem mesa).
CREATE FUNCTION public.pdv_move_item(p_tenant uuid, p_actor uuid, p_by text, p_line uuid, p_table uuid, p_tab uuid, p_reason text)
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

  INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, status, client_key, created_at, priority_at, started_at, ready_at, kds, print, printer)
  SELECT tenant_id, session_id, v_to, number, sector, origin, by_name, status, gen_random_uuid(), created_at, priority_at, started_at, ready_at, kds, false, printer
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

-- Todos os pedidos da conta que ainda não ficaram prontos. Na fila, passam à frente; em produção, vão para o
-- começo da tela da cozinha. Nada que já está em produção é interrompido. Mesma ordem de pdvPlaces (lib-pdv.js).
CREATE FUNCTION public.pdv_tab_priority(p_tenant uuid, p_tab uuid, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_at timestamptz;
BEGIN
  s := app.pdv_session(p_tenant);
  v_at := CASE WHEN p_on THEN clock_timestamp() END; -- um só horário: entre si, os pedidos da conta seguem a ordem de chegada
  UPDATE public.pdv_orders SET priority_at = v_at
   WHERE tenant_id = p_tenant AND session_id = s.id AND tab_id = p_tab AND status IN ('new', 'preparing');
  IF NOT FOUND THEN RAISE EXCEPTION 'Esta conta não tem pedido na cozinha.'; END IF;
END;
$function$;

-- Igual à anterior + itens transferidos separados dos cancelados.
CREATE OR REPLACE FUNCTION public.pdv_cash_report(p_tenant uuid, p_session uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'opened_by', (SELECT full_name FROM public.profiles WHERE id = s.opened_by),
    'closed_by', (SELECT full_name FROM public.profiles WHERE id = s.closed_by),
    'opening', s.opening_amount,
    'methods', (SELECT coalesce(jsonb_agg(jsonb_build_object('label', q.label, 'expected', q.expected, 'counted', q.counted) ORDER BY q.cash DESC, q.sort_order), '[]'::jsonb)
                  FROM (SELECT m.label, m.sort_order, m.slug::text = 'dinheiro' AS cash,
                               CASE WHEN m.slug::text = 'dinheiro' THEN s.expected_cash ELSE coalesce(p.v, 0) END AS expected,
                               CASE WHEN m.slug::text = 'dinheiro' THEN s.counted_cash WHEN s.counts IS NOT NULL THEN coalesce((s.counts ->> m.slug::text)::numeric, 0) END AS counted
                          FROM public.payment_methods m
                          LEFT JOIN LATERAL (SELECT sum(y.amount) v FROM public.pdv_payments y JOIN public.pdv_tabs t ON t.id = y.tab_id
                                              WHERE t.session_id = s.id AND y.payment_method_id = m.id AND y.voided_at IS NULL) p ON true
                         WHERE m.tenant_id = p_tenant) q
                 WHERE q.cash OR q.expected <> 0 OR q.counted <> 0),
    'moves', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', c.kind, 'amount', c.amount, 'reason', c.notes, 'at', c.created_at,
                       'by', (SELECT full_name FROM public.profiles WHERE id = c.created_by)) ORDER BY c.created_at), '[]'::jsonb)
                FROM public.pdv_cash_movements c WHERE c.session_id = s.id),
    'cancelled', (SELECT coalesce(jsonb_agg(jsonb_build_object('tab', t.label, 'name', i.qty || 'x ' || i.name, 'amount', i.line_total, 'reason', i.cancel_reason, 'at', i.cancelled_at,
                           'by', (SELECT full_name FROM public.profiles WHERE id = i.cancelled_by)) ORDER BY i.cancelled_at), '[]'::jsonb)
                    FROM public.pdv_order_items i JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE t.session_id = s.id AND i.cancelled_at IS NOT NULL AND i.moved_to IS NULL),
    'moved', (SELECT coalesce(jsonb_agg(jsonb_build_object('tab', t.label || ' → ' || i.moved_to, 'name', i.qty || 'x ' || i.name, 'amount', i.line_total, 'reason', i.cancel_reason, 'at', i.cancelled_at,
                       'by', (SELECT full_name FROM public.profiles WHERE id = i.cancelled_by)) ORDER BY i.cancelled_at), '[]'::jsonb)
                FROM public.pdv_order_items i JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE t.session_id = s.id AND i.moved_to IS NOT NULL),
    'voided', (SELECT coalesce(jsonb_agg(jsonb_build_object('tab', t.label, 'name', m.label, 'amount', y.amount, 'reason', y.void_reason, 'at', y.voided_at,
                        'by', (SELECT full_name FROM public.profiles WHERE id = y.voided_by)) ORDER BY y.voided_at), '[]'::jsonb)
                 FROM public.pdv_payments y JOIN public.pdv_tabs t ON t.id = y.tab_id JOIN public.payment_methods m ON m.id = y.payment_method_id
                WHERE t.session_id = s.id AND y.voided_at IS NOT NULL))
    FROM public.pdv_cash_sessions s WHERE s.id = p_session AND s.tenant_id = p_tenant AND s.closed_at IS NOT NULL;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_move_item(uuid, uuid, text, uuid, uuid, uuid, text), public.pdv_tab_priority(uuid, uuid, boolean), public.pdv_cash_report(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_move_item(uuid, uuid, text, uuid, uuid, uuid, text), public.pdv_tab_priority(uuid, uuid, boolean), public.pdv_cash_report(uuid, uuid) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

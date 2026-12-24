-- Movimento do caixa aberto em uma consulta só (a tela pergunta a cada 5 s).
-- p_stamp = carimbo da última resposta: se nada mudou, volta só { same: true }.
-- SECURITY INVOKER: a RLS das tabelas decide o que cada pessoa vê, como antes.
CREATE OR REPLACE FUNCTION public.pdv_live(p_tenant uuid, p_stamp text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_cash jsonb; v_session uuid; v jsonb; v_stamp text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Faça login.' USING ERRCODE = '42501'; END IF;

  SELECT s.id, jsonb_build_object('id', s.id, 'business_date', s.business_date, 'opening_amount', s.opening_amount, 'opened_at', s.opened_at)
    INTO v_session, v_cash
    FROM public.pdv_cash_sessions s WHERE s.tenant_id = p_tenant AND s.closed_at IS NULL;

  SELECT jsonb_build_object(
    'cash', v_cash,
    'calls', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'call_at', t.call_at) ORDER BY t.id)
                         FROM public.pdv_tables t WHERE t.tenant_id = p_tenant AND t.call_at IS NOT NULL), '[]'),
    'tabs', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id', t.id, 'table_id', t.table_id, 'label', t.label, 'status', t.status, 'people', t.people, 'service_pct', t.service_pct,
                'discount', t.discount, 'bill_requested_at', t.bill_requested_at, 'opened_by_name', t.opened_by_name, 'opened_at', t.opened_at, 'closed_at', t.closed_at,
                'payments', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'payment_method_id', p.payment_method_id, 'amount', p.amount,
                                             'created_at', p.created_at, 'voided_at', p.voided_at) ORDER BY p.created_at, p.id)
                                        FROM public.pdv_payments p WHERE p.tab_id = t.id), '[]')) ORDER BY t.opened_at, t.id)
                        FROM public.pdv_tabs t WHERE t.session_id = v_session), '[]'),
    'orders', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id', o.id, 'tab_id', o.tab_id, 'number', o.number, 'sector', o.sector, 'origin', o.origin, 'by_name', o.by_name, 'status', o.status,
                'created_at', o.created_at, 'priority_at', o.priority_at, 'fast', o.fast, 'started_at', o.started_at, 'ready_at', o.ready_at,
                'kds', o.kds, 'print', o.print, 'printer', o.printer,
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
$$;

REVOKE EXECUTE ON FUNCTION public.pdv_live(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pdv_live(uuid, text) TO authenticated, service_role;

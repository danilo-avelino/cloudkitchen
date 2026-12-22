-- PDV: fechamento de caixa cego. O operador conta e informa os valores sem saber o esperado, uma vez só;
-- só dono/administrador vê o resultado. A regra vale aqui (RLS), não só na tela.

ALTER TABLE public.pdv_cash_sessions ADD COLUMN IF NOT EXISTS counts jsonb;      -- contado além do dinheiro: {"pix": 120.5, "credito": 300}
ALTER TABLE public.pdv_payments ADD COLUMN IF NOT EXISTS void_reason text CHECK (length(void_reason) <= 200);

-- Mesma regra de requireAdmin na edge function pdv.
CREATE OR REPLACE FUNCTION app.pdv_is_admin(p_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.tenant_members WHERE tenant_id = p_tenant AND user_id = auth.uid() AND role IN ('owner', 'admin'))
    OR EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_superadmin));
$function$;

-- Operador: só o caixa aberto e os pagamentos das contas ainda abertas (precisa deles para cobrar).
ALTER POLICY pdv_cash_sessions_read ON public.pdv_cash_sessions
  USING (app.can_access_module(tenant_id, 'pdv') AND (closed_at IS NULL OR app.pdv_is_admin(tenant_id)));
ALTER POLICY pdv_cash_movements_read ON public.pdv_cash_movements
  USING (app.can_access_module(tenant_id, 'pdv') AND (app.pdv_is_admin(tenant_id)
         OR EXISTS (SELECT 1 FROM public.pdv_cash_sessions s WHERE s.id = session_id AND s.closed_at IS NULL)));
ALTER POLICY pdv_payments_read ON public.pdv_payments
  USING (app.can_access_module(tenant_id, 'pdv') AND (app.pdv_is_admin(tenant_id)
         OR EXISTS (SELECT 1 FROM public.pdv_tabs t WHERE t.id = tab_id AND t.status = 'open')));

DROP FUNCTION public.pdv_close_cash(uuid, uuid, numeric);
CREATE FUNCTION public.pdv_close_cash(p_tenant uuid, p_actor uuid, p_counted numeric, p_counts jsonb DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_open int; v_cash numeric; v_expected numeric; v_diff numeric; v_summary jsonb; r record; v_entry uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  IF p_counted IS NULL OR p_counted < 0 THEN RAISE EXCEPTION 'Informe o dinheiro contado na gaveta.'; END IF;
  IF p_counts IS NOT NULL AND (jsonb_typeof(p_counts) <> 'object' OR EXISTS (
       SELECT 1 FROM jsonb_each(p_counts) c WHERE CASE WHEN jsonb_typeof(c.value) = 'number' THEN (c.value)::numeric < 0 OR (c.value)::numeric > 9999999 ELSE true END)) THEN
    RAISE EXCEPTION 'Confira os valores contados.';
  END IF;
  SELECT count(*) INTO v_open FROM public.pdv_tabs WHERE session_id = s.id AND status = 'open';
  IF v_open > 0 THEN RAISE EXCEPTION 'Contas ainda abertas: %. Feche todas antes de fechar o caixa.', v_open; END IF;

  CREATE TEMP TABLE _pdv_tot ON COMMIT DROP AS
    SELECT t.id AS tab_id, t.people, x.* FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x WHERE t.session_id = s.id;
  CREATE TEMP TABLE _pdv_rev ON COMMIT DROP AS
    SELECT o.operation_id, p.payment_method_id,
           round(sum(p.amount * (t.subtotal - t.discount) / t.total * o.v / t.subtotal), 2) AS amount
      FROM _pdv_tot t
      JOIN public.pdv_payments p ON p.tab_id = t.tab_id AND p.voided_at IS NULL
      JOIN (SELECT i.tab_id, i.operation_id, sum(i.line_total) v FROM public.pdv_order_items i
             WHERE i.cancelled_at IS NULL GROUP BY 1, 2) o ON o.tab_id = t.tab_id
     WHERE t.total > 0
     GROUP BY 1, 2;
  v_diff := (SELECT coalesce(sum(subtotal - discount), 0) FROM _pdv_tot) - (SELECT coalesce(sum(amount), 0) FROM _pdv_rev);
  UPDATE _pdv_rev SET amount = amount + v_diff
   WHERE (operation_id, payment_method_id) = (SELECT operation_id, payment_method_id FROM _pdv_rev ORDER BY amount DESC LIMIT 1);

  FOR r IN
    SELECT v.operation_id, (SELECT count(DISTINCT i.tab_id) FROM public.pdv_order_items i JOIN _pdv_tot t ON t.tab_id = i.tab_id
                             WHERE i.operation_id = v.operation_id AND i.cancelled_at IS NULL) AS n
      FROM _pdv_rev v GROUP BY 1
  LOOP
    -- Segundo caixa no mesmo dia soma no lançamento que o primeiro criou.
    INSERT INTO public.revenue_entries (tenant_id, operation_id, business_date, source, orders_count, status, notes)
    VALUES (p_tenant, r.operation_id, s.business_date, 'pdv', r.n, 'confirmed', 'Lançado pelo fechamento de caixa do PDV')
    ON CONFLICT (tenant_id, operation_id, business_date, source, (COALESCE(shift_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    DO UPDATE SET orders_count = public.revenue_entries.orders_count + EXCLUDED.orders_count
    RETURNING id INTO v_entry;
    INSERT INTO public.revenue_payment_breakdown (revenue_entry_id, payment_method_id, amount)
    SELECT v_entry, payment_method_id, amount FROM _pdv_rev WHERE operation_id = r.operation_id AND amount > 0
    ON CONFLICT (revenue_entry_id, payment_method_id)
    DO UPDATE SET amount = public.revenue_payment_breakdown.amount + EXCLUDED.amount;
  END LOOP;

  SELECT coalesce(sum(p.amount), 0) INTO v_cash
    FROM public.pdv_payments p JOIN _pdv_tot t ON t.tab_id = p.tab_id JOIN public.payment_methods m ON m.id = p.payment_method_id
   WHERE p.voided_at IS NULL AND m.slug::text = 'dinheiro';
  v_expected := s.opening_amount + v_cash + (SELECT coalesce(sum(CASE kind WHEN 'supply' THEN amount ELSE -amount END), 0)
                                               FROM public.pdv_cash_movements WHERE session_id = s.id);
  SELECT jsonb_build_object('tabs', count(*) FILTER (WHERE subtotal > 0), 'subtotal', coalesce(sum(subtotal), 0),
           'discount', coalesce(sum(discount), 0), 'service', coalesce(sum(service), 0), 'total', coalesce(sum(total), 0),
           'people', coalesce(sum(people) FILTER (WHERE subtotal > 0), 0),
           'ticket', round(sum(subtotal - discount) FILTER (WHERE subtotal > 0 AND people IS NOT NULL) / nullif(sum(people) FILTER (WHERE subtotal > 0), 0), 2),
           'methods', (SELECT coalesce(jsonb_agg(jsonb_build_object('label', q.label, 'amount', q.v) ORDER BY q.v DESC), '[]'::jsonb)
                         FROM (SELECT m.label, sum(p.amount) v FROM public.pdv_payments p JOIN _pdv_tot t2 ON t2.tab_id = p.tab_id
                                 JOIN public.payment_methods m ON m.id = p.payment_method_id WHERE p.voided_at IS NULL GROUP BY 1) q))
    INTO v_summary FROM _pdv_tot;
  UPDATE public.pdv_cash_sessions SET closed_at = now(), closed_by = p_actor, expected_cash = v_expected,
         counted_cash = p_counted, counts = p_counts, summary = v_summary WHERE id = s.id;
  DROP TABLE _pdv_tot;
  DROP TABLE _pdv_rev;
  RETURN v_summary || jsonb_build_object('expected_cash', v_expected, 'counted_cash', p_counted);
END;
$function$;

DROP FUNCTION public.pdv_void_payment(uuid, uuid, uuid);
CREATE FUNCTION public.pdv_void_payment(p_tenant uuid, p_actor uuid, p_payment uuid, p_reason text DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_tab uuid;
BEGIN
  SELECT tab_id INTO v_tab FROM public.pdv_payments WHERE id = p_payment AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pagamento não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_tab);
  UPDATE public.pdv_payments SET voided_at = now(), voided_by = p_actor, void_reason = left(nullif(trim(p_reason), ''), 200)
   WHERE id = p_payment AND voided_at IS NULL;
  PERFORM app.pdv_close_if_empty(v_tab);
END;
$function$;

-- Conferência de um caixa fechado (a edge function só entrega a administrador).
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
                    FROM public.pdv_order_items i JOIN public.pdv_tabs t ON t.id = i.tab_id WHERE t.session_id = s.id AND i.cancelled_at IS NOT NULL),
    'voided', (SELECT coalesce(jsonb_agg(jsonb_build_object('tab', t.label, 'name', m.label, 'amount', y.amount, 'reason', y.void_reason, 'at', y.voided_at,
                        'by', (SELECT full_name FROM public.profiles WHERE id = y.voided_by)) ORDER BY y.voided_at), '[]'::jsonb)
                 FROM public.pdv_payments y JOIN public.pdv_tabs t ON t.id = y.tab_id JOIN public.payment_methods m ON m.id = y.payment_method_id
                WHERE t.session_id = s.id AND y.voided_at IS NOT NULL))
    FROM public.pdv_cash_sessions s WHERE s.id = p_session AND s.tenant_id = p_tenant AND s.closed_at IS NOT NULL;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_close_cash(uuid, uuid, numeric, jsonb), public.pdv_void_payment(uuid, uuid, uuid, text), public.pdv_cash_report(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_close_cash(uuid, uuid, numeric, jsonb), public.pdv_void_payment(uuid, uuid, uuid, text), public.pdv_cash_report(uuid, uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION app.pdv_is_admin(uuid) FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA app TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION app.pdv_is_admin(uuid) TO authenticated, service_role;
GRANT USAGE ON SCHEMA public TO service_role;

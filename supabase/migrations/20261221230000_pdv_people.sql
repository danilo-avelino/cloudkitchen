-- PDV: quantas pessoas havia na conta, obrigatório para fechar. Só para o ticket médio
-- (consumo menos desconto ÷ pessoas); não tem relação com a divisão do pagamento.

ALTER TABLE public.pdv_tabs ADD COLUMN IF NOT EXISTS people int CHECK (people BETWEEN 1 AND 99);

-- Conta já fechada é ignorada sem erro: reenviar um pagamento que deu certo não pode falhar aqui.
CREATE OR REPLACE FUNCTION public.pdv_set_people(p_tenant uuid, p_tab uuid, p_people int)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_people IS NULL OR p_people NOT BETWEEN 1 AND 99 THEN RAISE EXCEPTION 'Informe de 1 a 99 pessoas.'; END IF;
  UPDATE public.pdv_tabs SET people = p_people WHERE id = p_tab AND tenant_id = p_tenant AND status = 'open';
END;
$function$;

-- Único ponto que fecha conta (pdv_pay e pdv_close_tab). Conta sem consumo não precisa de pessoas.
CREATE OR REPLACE FUNCTION app.pdv_close_if_paid(p_tab uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x
              WHERE t.id = p_tab AND x.paid >= x.total AND x.subtotal > 0 AND t.people IS NULL) THEN
    RAISE EXCEPTION 'Informe quantas pessoas havia na mesa. Se o campo não aparecer, atualize a página.';
  END IF;
  UPDATE public.pdv_tabs t SET status = 'closed', closed_at = now()
    FROM app.pdv_tab_totals(p_tab) x WHERE t.id = p_tab AND x.paid >= x.total;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.pdv_tables SET call_at = NULL WHERE id = (SELECT table_id FROM public.pdv_tabs WHERE id = p_tab);
  RETURN true;
END;
$function$;

-- Igual à anterior, com pessoas e ticket médio no resumo do caixa.
CREATE OR REPLACE FUNCTION public.pdv_close_cash(p_tenant uuid, p_actor uuid, p_counted numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_open int; v_cash numeric; v_expected numeric; v_diff numeric; v_summary jsonb; r record; v_entry uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  IF p_counted IS NULL OR p_counted < 0 THEN RAISE EXCEPTION 'Informe o dinheiro contado na gaveta.'; END IF;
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
         counted_cash = p_counted, summary = v_summary WHERE id = s.id;
  DROP TABLE _pdv_tot;
  DROP TABLE _pdv_rev;
  RETURN v_summary || jsonb_build_object('expected_cash', v_expected, 'counted_cash', p_counted);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.pdv_set_people(uuid, uuid, int), app.pdv_close_if_paid(uuid), public.pdv_close_cash(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_set_people(uuid, uuid, int), app.pdv_close_if_paid(uuid), public.pdv_close_cash(uuid, uuid, numeric) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

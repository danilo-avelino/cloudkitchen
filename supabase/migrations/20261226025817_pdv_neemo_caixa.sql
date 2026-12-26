-- PDV: a venda da Neemo passa a entrar no caixa e no Faturamento (antes só passava pela cozinha).
--
--   • A conta da Neemo vale neemo.total (o que o cliente paga, com a taxa de entrega). Os itens seguem com preço 0.
--   • O pagamento é registrado sozinho quando o pedido é marcado como entregue. Cancelado não gera nada.
--   • No fechamento do caixa, o valor vai para a marca do pedido, junto com as mesas.

-- Forma de pagamento do pedido. Pago pelo aplicativo = online; texto desconhecido também, para não somar na maquininha nem na gaveta.
CREATE OR REPLACE FUNCTION app.pdv_neemo_method(p_tenant uuid, p_neemo jsonb)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT m.id FROM public.payment_methods m
   CROSS JOIN (SELECT lower(coalesce(p_neemo->>'payment', '')) AS t) x
   WHERE m.tenant_id = p_tenant AND m.is_active
   ORDER BY m.slug::text = CASE
       WHEN (p_neemo->>'online')::boolean THEN 'online'
       WHEN x.t ~ 'dinheiro' THEN 'dinheiro'
       WHEN x.t ~ 'pix' THEN 'pix'
       WHEN x.t ~ 'voucher|vale|refei|alimenta' THEN 'voucher'
       WHEN x.t ~ 'd[eé]bito' THEN 'debito'
       WHEN x.t ~ 'cr[eé]dito|cart[aã]o' THEN 'credito'
       ELSE 'online' END DESC, m.slug::text = 'online' DESC, m.sort_order
   LIMIT 1;
$function$;

CREATE OR REPLACE FUNCTION app.pdv_tab_totals(p_tab uuid)
 RETURNS TABLE(subtotal numeric, discount numeric, service numeric, total numeric, paid numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT s.v, d.v, sv.v, s.v - d.v + sv.v, p.v
    FROM public.pdv_tabs t
   CROSS JOIN LATERAL (SELECT CASE WHEN t.neemo IS NULL THEN coalesce(sum(i.line_total), 0)
                                   WHEN count(*) > 0 THEN round(coalesce((t.neemo->>'total')::numeric, 0), 2) ELSE 0 END v
                         FROM public.pdv_order_items i WHERE i.tab_id = t.id AND i.cancelled_at IS NULL) s
   CROSS JOIN LATERAL (SELECT least(t.discount, s.v) v) d
   CROSS JOIN LATERAL (SELECT round((s.v - d.v) * t.service_pct / 100, 2) v) sv
   CROSS JOIN LATERAL (SELECT coalesce(sum(y.amount), 0) v FROM public.pdv_payments y WHERE y.tab_id = t.id AND y.voided_at IS NULL) p
   WHERE t.id = p_tab;
$function$;

-- Três funções mudam em um trecho só. Se o trecho não estiver lá, a migration falha em vez de passar sem mudar.
DO $do$
DECLARE r record; v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- entregue: registra o pagamento e fecha a conta (a chave é o próprio pedido, então nunca entra duas vezes)
    ('public.pdv_order_status(uuid, uuid, text)', $a$  IF p_status = 'delivered' THEN
$a$, $b$  IF p_status = 'delivered' THEN
    INSERT INTO public.pdv_payments (tenant_id, tab_id, payment_method_id, amount, client_key)
    SELECT p_tenant, t.id, app.pdv_neemo_method(p_tenant, t.neemo), x.total, p_order
      FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x
     WHERE t.id = v_tab AND t.neemo IS NOT NULL AND t.status = 'open' AND x.total > 0
    ON CONFLICT (tab_id, client_key) DO NOTHING;
$b$),
    -- o valor da Neemo entra pela marca dos itens dela
    ('public.pdv_close_cash(uuid, uuid, numeric, jsonb)', $a$WHERE i.cancelled_at IS NULL GROUP BY 1, 2) o ON o.tab_id = t.tab_id$a$, $b$WHERE i.cancelled_at IS NULL GROUP BY 1, 2
            UNION ALL
            SELECT DISTINCT n.id, i.operation_id, nt.subtotal FROM public.pdv_tabs n JOIN _pdv_tot nt ON nt.tab_id = n.id
              JOIN public.pdv_order_items i ON i.tab_id = n.id AND i.cancelled_at IS NULL WHERE n.neemo IS NOT NULL) o ON o.tab_id = t.tab_id$b$),
    -- pedido da Neemo entregue não reabre
    ('public.pdv_reopen_tab(uuid, uuid)', $a$AND session_id = s.id AND status = 'closed'$a$, $b$AND session_id = s.id AND status = 'closed' AND neemo IS NULL$b$)
  ) AS x(fn, old, new) LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    r.old := replace(r.old, chr(13), ''); r.new := replace(r.new, chr(13), '');
    IF (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) THEN RAISE EXCEPTION 'Trecho não encontrado em %', r.fn; END IF;
    EXECUTE replace(v_def, r.old, r.new);
  END LOOP;
END
$do$;

REVOKE EXECUTE ON FUNCTION app.pdv_neemo_method(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_neemo_method(uuid, jsonb) TO service_role;

-- PDV: o QR code da mesa recebe pedido mesmo com o caixa fechado.
--   • O primeiro pedido cria um caixa provisório (pending). Cozinha e impressora já recebem o pedido.
--   • Para a equipe o caixa continua fechado: mesas, garçom, pagamento e Neemo só andam depois de "Abrir caixa",
--     que confirma o provisório com o valor de abertura e fica com os pedidos que já chegaram.
--   • Exceção: a cozinha pode marcar pronto/entregue (pdv_order_status).
ALTER TABLE public.pdv_cash_sessions ADD COLUMN IF NOT EXISTS pending boolean NOT NULL DEFAULT false;

-- pdv.pending_ok = '1' (só dentro das funções marcadas abaixo) deixa usar o caixa provisório.
CREATE OR REPLACE FUNCTION app.pdv_session(p_tenant uuid)
 RETURNS public.pdv_cash_sessions
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions;
BEGIN
  SELECT * INTO s FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR (s.pending AND current_setting('pdv.pending_ok', true) IS DISTINCT FROM '1') THEN RAISE EXCEPTION 'O caixa está fechado.'; END IF;
  RETURN s;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_open_cash(p_tenant uuid, p_actor uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_day date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'Informe o valor de abertura (pode ser zero).'; END IF;
  -- Já chegou pedido pelo QR code: confirma o caixa provisório. O dia é o da abertura, não o do pedido.
  UPDATE public.pdv_cash_sessions SET pending = false, business_date = v_day, opening_amount = p_amount, opened_by = p_actor, opened_at = now()
   WHERE tenant_id = p_tenant AND closed_at IS NULL AND pending;
  IF FOUND THEN RETURN; END IF;
  INSERT INTO public.pdv_cash_sessions (tenant_id, business_date, opening_amount, opened_by)
  VALUES (p_tenant, v_day, p_amount, p_actor);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'O caixa já está aberto.';
END;
$function$;

-- As outras funções mudam em um trecho só: parte da versão que está no banco e falha se o trecho não existir.
DO $do$
DECLARE r record; v_old text; v_new text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pdv_table_order(uuid,uuid,jsonb)',
     $a$  IF NOT FOUND THEN RAISE EXCEPTION 'Ainda não estamos recebendo pedidos pelo celular. Chame o garçom.'; END IF;$a$,
     $b$  IF NOT FOUND THEN
    -- Caixa fechado: abre um provisório, que a equipe confirma em "Abrir caixa".
    INSERT INTO public.pdv_cash_sessions (tenant_id, business_date, opening_amount, pending)
    VALUES (v_table.tenant_id, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 0, true) ON CONFLICT DO NOTHING;
    PERFORM 1 FROM public.pdv_cash_sessions WHERE tenant_id = v_table.tenant_id AND closed_at IS NULL FOR UPDATE;
  END IF;
  PERFORM set_config('pdv.pending_ok', '1', true);$b$),
    ('public.pdv_order_status(uuid,uuid,text,uuid)',
     $a$  s := app.pdv_session(p_tenant);$a$,
     $b$  PERFORM set_config('pdv.pending_ok', '1', true);  -- a cozinha não espera o caixa abrir
  s := app.pdv_session(p_tenant);$b$),
    ('public.pdv_table_state(uuid,boolean)',
     $a$EXISTS (SELECT 1 FROM public.pdv_cash_sessions c WHERE c.tenant_id = t.tenant_id AND c.closed_at IS NULL)$a$,
     $b$true$b$),
    ('public.pdv_waiter_state(uuid,boolean)',
     $a$WHERE tenant_id = p_tenant AND closed_at IS NULL)$a$,
     $b$WHERE tenant_id = p_tenant AND closed_at IS NULL AND NOT pending)$b$),
    ('public.pdv_neemo_claim(uuid,boolean)',
     $a$s.tenant_id = p_tenant AND s.closed_at IS NULL)$a$,
     $b$s.tenant_id = p_tenant AND s.closed_at IS NULL AND NOT s.pending)$b$),
    -- cash nulo com pedidos na lista = caixa provisório.
    ('public.pdv_live(uuid,text)',
     $a$jsonb_build_object('id', s.id, 'business_date', s.business_date, 'opening_amount', s.opening_amount, 'opened_at', s.opened_at)$a$,
     $b$CASE WHEN NOT s.pending THEN jsonb_build_object('id', s.id, 'business_date', s.business_date, 'opening_amount', s.opening_amount, 'opened_at', s.opened_at) END$b$)
  ) AS x(fn, a, b) LOOP
    v_old := pg_get_functiondef(r.fn::regprocedure);
    v_new := replace(v_old, r.a, r.b);
    IF v_new = v_old THEN RAISE EXCEPTION 'Trecho não encontrado em %', r.fn; END IF;
    EXECUTE v_new;
  END LOOP;
END;
$do$;

GRANT USAGE ON SCHEMA public, app TO service_role;
NOTIFY pgrst, 'reload schema';

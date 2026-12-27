-- Responsável pela abertura do caixa: o login do caixa é da loja, então o nome é digitado ao abrir.
-- Aparece no relatório do fechamento. Nulo = aberto por uma tela antiga: vale o nome do login.
ALTER TABLE public.pdv_cash_sessions ADD COLUMN IF NOT EXISTS opened_name text;

DROP FUNCTION IF EXISTS public.pdv_open_cash(uuid, uuid, numeric);
CREATE OR REPLACE FUNCTION public.pdv_open_cash(p_tenant uuid, p_actor uuid, p_amount numeric, p_name text DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_day date := (now() AT TIME ZONE 'America/Sao_Paulo')::date; v_name text := left(nullif(trim(p_name), ''), 60);
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'Informe o valor de abertura (pode ser zero).'; END IF;
  -- Já chegou pedido pelo QR code: confirma o caixa provisório. O dia é o da abertura, não o do pedido.
  UPDATE public.pdv_cash_sessions SET pending = false, business_date = v_day, opening_amount = p_amount, opened_by = p_actor, opened_name = v_name, opened_at = now()
   WHERE tenant_id = p_tenant AND closed_at IS NULL AND pending;
  IF FOUND THEN RETURN; END IF;
  INSERT INTO public.pdv_cash_sessions (tenant_id, business_date, opening_amount, opened_by, opened_name)
  VALUES (p_tenant, v_day, p_amount, p_actor, v_name);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'O caixa já está aberto.';
END;
$function$;

DO $$
DECLARE v_old text := pg_get_functiondef('public.pdv_cash_report(uuid,uuid)'::regprocedure);
  v_from text := '''opened_by'', (SELECT full_name FROM public.profiles WHERE id = s.opened_by)';
BEGIN
  IF position('opened_name' IN v_old) > 0 THEN RETURN; END IF;
  IF position(v_from IN v_old) = 0 THEN RAISE EXCEPTION 'pdv_cash_report mudou: confira antes de aplicar.'; END IF;
  EXECUTE replace(v_old, v_from, '''opened_by'', coalesce(s.opened_name, (SELECT full_name FROM public.profiles WHERE id = s.opened_by))');
END $$;

REVOKE EXECUTE ON FUNCTION public.pdv_open_cash(uuid, uuid, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_open_cash(uuid, uuid, numeric, text) TO service_role;
NOTIFY pgrst, 'reload schema';

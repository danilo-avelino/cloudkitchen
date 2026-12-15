-- Validação FEBRABAN exposta só para a service_role (edge fn bill-extract
-- confere a linha lida pela IA e relê o arquivo quando ela não fecha).
CREATE OR REPLACE FUNCTION public.boleto_check(p_line text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$ SELECT app.boleto_parse(p_line) $$;

REVOKE EXECUTE ON FUNCTION public.boleto_check(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.boleto_check(text) TO service_role;

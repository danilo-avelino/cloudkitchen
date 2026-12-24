-- Velocidade: a permissão passa a ser conferida uma vez por consulta, não uma vez por linha.
-- app.is_tenant_member(x)        → x IN (SELECT app.my_tenants())
-- app.can_access_module(x, 'm')  → x IN (SELECT app.my_module_tenants('m'))
-- Os acessos são os mesmos: só muda o USING; o WITH CHECK das gravações fica como estava.
SET LOCAL lock_timeout = '4s'; -- tabela ocupada: desiste inteira em vez de travar o sistema

CREATE OR REPLACE FUNCTION app.my_tenants()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER ROWS 5
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT tm.tenant_id FROM public.tenant_members tm WHERE tm.user_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION app.my_module_tenants(p_module text)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER ROWS 5
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT tm.tenant_id FROM public.tenant_members tm
   WHERE tm.user_id = auth.uid() AND app.can_access_module(tm.tenant_id, p_module);
$$;

GRANT USAGE ON SCHEMA app TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION app.my_tenants(), app.my_module_tenants(text) TO authenticated, anon, service_role;

DO $$
DECLARE p record; v text;
BEGIN
  FOR p IN SELECT tablename, policyname, qual FROM pg_policies
            WHERE schemaname = 'public' AND qual ~ 'app\.(is_tenant_member|is_member|can_access_module)\('
              AND tablename NOT IN ('tenants', 'tenant_members', 'profiles') -- pequenas; ficam como estão
            ORDER BY tablename, policyname LOOP
    v := regexp_replace(p.qual, 'app\.(is_tenant_member|is_member)\(([a-z_.]+)\)', '(\2 IN (SELECT app.my_tenants()))', 'g');
    v := regexp_replace(v, 'app\.can_access_module\(([a-z_.]+), (''[a-z_]+'')::text\)', '(\1 IN (SELECT app.my_module_tenants(\2)))', 'g');
    IF v ~ 'app\.(is_tenant_member|is_member|can_access_module)\(' THEN
      RAISE EXCEPTION 'Regra não convertida: %.%', p.tablename, p.policyname;
    END IF;
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', p.policyname, p.tablename, v);
  END LOOP;
END $$;

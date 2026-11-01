-- =====================================================================
-- Cadeia de suprimentos · dias de carregamento por unidade
--
--  • supply_members.load_days: dias da semana em que a central carrega
--    (envia) para a unidade. 0=domingo … 6=sábado (mesma convenção de
--    Date.getDay() no front). Vazio = sem agenda.
--  • O cálculo de quanto enviar fica no front (lib-supply-load.js), a partir
--    de supply_unit_assortment: consumo médio diário × dias até o próximo
--    carregamento + mínimo, menos estoque projetado e o que está a caminho.
--  • Escrita só via RPC (supply_members não tem policy de write).
-- =====================================================================

alter table public.supply_members
  add column if not exists load_days smallint[] not null default '{}';

do $$ begin
  alter table public.supply_members
    add constraint supply_members_load_days_chk
    check (load_days <@ array[0,1,2,3,4,5,6]::smallint[]);
exception when duplicate_object then null; end $$;

comment on column public.supply_members.load_days is
  'Dias de carregamento da central p/ esta unidade (0=dom … 6=sáb).';

-- Define os dias de carregamento de uma unidade. Só gestor da central.
create or replace function public.supply_set_load_days(
  p_central uuid, p_unit uuid, p_days int[]
) returns smallint[]
language plpgsql
volatile
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  v_days smallint[];
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'não autenticado';
  end if;
  -- valida papel de gestor na central + unidade ativa na rede
  perform app.supply_assert_central(p_central, p_unit);

  select coalesce(array_agg(d order by d), '{}')::smallint[]
    into v_days
    from (select distinct d from unnest(coalesce(p_days, '{}'::int[])) as d
           where d between 0 and 6) s;

  update public.supply_members
     set load_days = v_days
   where central_tenant_id = p_central
     and member_tenant_id  = p_unit;

  return v_days;
end;
$$;

-- ---------- GRANTs (CLAUDE.md §5.2 / §5.3) ---------------------------
grant usage on schema app to authenticated, anon, service_role;
grant execute on all functions in schema app to authenticated, anon, service_role;
alter default privileges in schema app
  grant execute on functions to authenticated, anon, service_role;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

-- Mesmo padrão das demais RPCs da rede (supply_assortment_*): validação
-- interna de papel + exposição a authenticated.
GRANT  EXECUTE ON FUNCTION public.supply_set_load_days(uuid, uuid, int[]) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.supply_set_load_days(uuid, uuid, int[]) FROM anon, PUBLIC;

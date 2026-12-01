-- ============================================================================
-- Escala · Setores cadastráveis com mínimo por dia da semana
-- ----------------------------------------------------------------------------
-- Antes (20261128120000): setor era texto fixo (cozinha/salao/bar/gestao) e o
-- mínimo ficava em staff_coverage_minimums (1 número por setor).
-- Agora: a unidade cria os próprios setores (staff_sectors) e cada setor tem o
-- mínimo de pessoas trabalhando por dia da semana (min_by_weekday[1..7] =
-- DOM..SÁB). staff_members.sector (texto) vira staff_members.sector_id.
-- Excluir um setor NÃO apaga colaboradores: sector_id vira NULL ("Sem setor").
-- ============================================================================

-- 1. Setores -------------------------------------------------------------------
create table if not exists public.staff_sectors (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  name            text not null check (length(btrim(name)) > 0),
  position        integer not null default 0,
  min_by_weekday  smallint[] not null default '{0,0,0,0,0,0,0}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, tenant_id),
  unique (tenant_id, name),
  check (array_length(min_by_weekday, 1) = 7),
  check (0 <= all (min_by_weekday) and 99 >= all (min_by_weekday))
);

create index if not exists staff_sectors_tenant_idx on public.staff_sectors (tenant_id, position);

drop trigger if exists tg_staff_sectors_updated_at on public.staff_sectors;
create trigger tg_staff_sectors_updated_at
  before update on public.staff_sectors
  for each row execute function app.tg_set_updated_at();

-- 2. Colaborador → setor (FK composta garante mesmo tenant) --------------------
alter table public.staff_members add column if not exists sector_id uuid;

alter table public.staff_members drop constraint if exists staff_members_sector_fk;
alter table public.staff_members
  add constraint staff_members_sector_fk
  foreign key (sector_id, tenant_id) references public.staff_sectors (id, tenant_id)
  on delete set null (sector_id);

create index if not exists staff_members_sector_idx on public.staff_members (sector_id);

-- 3. Migra dados do modelo antigo (se houver) ---------------------------------
--    Cria um setor por (tenant, setor-texto) usado por colaborador OU que tinha
--    mínimo cadastrado; mínimo antigo vale para os 7 dias.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema='public' and table_name='staff_members' and column_name='sector') then
    insert into public.staff_sectors (tenant_id, name, position, min_by_weekday)
    select s.tenant_id,
           case s.sector when 'cozinha' then 'Cozinha' when 'salao' then 'Salão e apoio'
                         when 'bar' then 'Bar' when 'gestao' then 'Gestão' else s.sector end,
           case s.sector when 'cozinha' then 0 when 'salao' then 1 when 'bar' then 2 else 3 end,
           array_fill(coalesce(cm.min_count, 0)::smallint, array[7])
    from (
      select tenant_id, sector from public.staff_members
      union
      select tenant_id, sector from public.staff_coverage_minimums where min_count > 0
    ) s
    left join public.staff_coverage_minimums cm on cm.tenant_id = s.tenant_id and cm.sector = s.sector
    on conflict (tenant_id, name) do nothing;

    update public.staff_members m
       set sector_id = ss.id
      from public.staff_sectors ss
     where ss.tenant_id = m.tenant_id
       and ss.name = case m.sector when 'cozinha' then 'Cozinha' when 'salao' then 'Salão e apoio'
                                   when 'bar' then 'Bar' when 'gestao' then 'Gestão' else m.sector end
       and m.sector_id is null;

    alter table public.staff_members drop column sector;
  end if;
end $$;

drop table if exists public.staff_coverage_minimums;

-- ============================ RLS ===========================================
alter table public.staff_sectors enable row level security;

drop policy if exists staff_sectors_sel   on public.staff_sectors;
create policy staff_sectors_sel   on public.staff_sectors
  for select using (app.is_member(tenant_id));
drop policy if exists staff_sectors_write on public.staff_sectors;
create policy staff_sectors_write on public.staff_sectors
  for all using (app.can_access_module(tenant_id,'staff'))
  with check (app.can_access_module(tenant_id,'staff'));

-- ============================ GRANTs (CLAUDE.md §5.2 / §5.3) ================
grant select, insert, update, delete on public.staff_sectors to authenticated;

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

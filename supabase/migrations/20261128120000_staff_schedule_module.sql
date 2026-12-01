-- ============================================================================
-- Módulo Escala (id 'staff') — MVP
-- ----------------------------------------------------------------------------
-- Referência: Sistema_Escala_Analise.pdf (2026-11-28).
--
-- Modelo: a escala do mês NÃO é gravada dia a dia. Ela é derivada no cliente
-- (lib-escala.js) da REGRA de cada colaborador (regime 6x1 / 5x2 / 12x36, folga
-- fixa, rodízio de domingos, turma). O banco guarda só:
--   • staff_members          → cadastro + regra
--   • staff_schedule_days    → EXCEÇÕES (ajuste manual de um dia: falta,
--                              atestado, férias, troca de folga…). Dia sem linha
--                              = vale a regra. É daqui que sai o "% automático".
--   • staff_coverage_minimums → mínimo de pessoas trabalhando por setor/dia.
--
-- RLS no padrão do app: SELECT p/ membro do tenant; ESCRITA p/ quem tem o
-- módulo 'staff' (app.can_access_module). Sem RPC/SECURITY DEFINER novo.
-- ============================================================================

-- 1. Colaboradores -------------------------------------------------------------
create table if not exists public.staff_members (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  name              text not null,
  role_title        text,                                   -- função: Garçom, Cozinheiro…
  sector            text not null default 'cozinha'
                      check (sector in ('cozinha','salao','bar','gestao')),
  phone             text,
  admission_date    date,
  dismissal_date    date,
  regime            text not null default '6x1'
                      check (regime in ('6x1','5x2','12x36')),
  fixed_day_off     smallint check (fixed_day_off between 0 and 6),   -- 0 = domingo
  second_day_off    smallint check (second_day_off between 0 and 6),  -- só 5x2
  sunday_off_every  smallint not null default 4
                      check (sunday_off_every between 0 and 8),       -- 0 = sem rodízio
  sunday_off_anchor date,                                   -- um domingo de folga do ciclo
  shift_team        smallint check (shift_team in (1,2)),   -- só 12x36
  start_time        time,
  end_time          time,
  break_minutes     integer not null default 60 check (break_minutes between 0 and 600),
  notes             text,
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (id, tenant_id),
  check (dismissal_date is null or admission_date is null or dismissal_date >= admission_date),
  check (sunday_off_anchor is null or extract(dow from sunday_off_anchor) = 0)
);

create index if not exists staff_members_tenant_idx on public.staff_members (tenant_id, active);

drop trigger if exists tg_staff_members_updated_at on public.staff_members;
create trigger tg_staff_members_updated_at
  before update on public.staff_members
  for each row execute function app.tg_set_updated_at();

-- 2. Exceções da escala (colaborador × dia) -----------------------------------
--    FK composta (staff_id, tenant_id) garante que a exceção é do mesmo tenant
--    do colaborador — sem isso um INSERT com tenant_id próprio + staff_id alheio
--    passaria na RLS.
create table if not exists public.staff_schedule_days (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  staff_id    uuid not null,
  day         date not null,
  status      text not null
                check (status in ('work','off','absence','medical','vacation')),
  note        text,
  updated_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (staff_id, day),
  foreign key (staff_id, tenant_id)
    references public.staff_members (id, tenant_id) on delete cascade
);

create index if not exists staff_schedule_days_tenant_day_idx
  on public.staff_schedule_days (tenant_id, day);

drop trigger if exists tg_staff_schedule_days_updated_at on public.staff_schedule_days;
create trigger tg_staff_schedule_days_updated_at
  before update on public.staff_schedule_days
  for each row execute function app.tg_set_updated_at();

-- 3. Cobertura mínima por setor -----------------------------------------------
create table if not exists public.staff_coverage_minimums (
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  sector      text not null check (sector in ('cozinha','salao','bar','gestao')),
  min_count   integer not null default 0 check (min_count between 0 and 99),
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, sector)
);

drop trigger if exists tg_staff_coverage_minimums_updated_at on public.staff_coverage_minimums;
create trigger tg_staff_coverage_minimums_updated_at
  before update on public.staff_coverage_minimums
  for each row execute function app.tg_set_updated_at();

-- ============================ RLS ===========================================
alter table public.staff_members           enable row level security;
alter table public.staff_schedule_days     enable row level security;
alter table public.staff_coverage_minimums enable row level security;

drop policy if exists staff_members_sel   on public.staff_members;
create policy staff_members_sel   on public.staff_members
  for select using (app.is_member(tenant_id));
drop policy if exists staff_members_write on public.staff_members;
create policy staff_members_write on public.staff_members
  for all using (app.can_access_module(tenant_id,'staff'))
  with check (app.can_access_module(tenant_id,'staff'));

drop policy if exists staff_schedule_days_sel   on public.staff_schedule_days;
create policy staff_schedule_days_sel   on public.staff_schedule_days
  for select using (app.is_member(tenant_id));
drop policy if exists staff_schedule_days_write on public.staff_schedule_days;
create policy staff_schedule_days_write on public.staff_schedule_days
  for all using (app.can_access_module(tenant_id,'staff'))
  with check (app.can_access_module(tenant_id,'staff'));

drop policy if exists staff_coverage_minimums_sel   on public.staff_coverage_minimums;
create policy staff_coverage_minimums_sel   on public.staff_coverage_minimums
  for select using (app.is_member(tenant_id));
drop policy if exists staff_coverage_minimums_write on public.staff_coverage_minimums;
create policy staff_coverage_minimums_write on public.staff_coverage_minimums
  for all using (app.can_access_module(tenant_id,'staff'))
  with check (app.can_access_module(tenant_id,'staff'));

-- ===================== Presets por papel (+ 'staff') =========================
-- Mesmo corpo da 20260712120000_transformed_into_production.sql, só acrescenta
-- 'staff' a owner/admin/manager. Espelha ROLE_DEFAULT_MODULES (shell.jsx).
CREATE OR REPLACE FUNCTION app.role_default_modules(p_role app.member_role)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT CASE p_role
    WHEN 'owner'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff']
    WHEN 'admin'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff']
    WHEN 'manager'    THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','production','supply','distribution','staff']
    WHEN 'kitchen'    THEN ARRAY['dashboard','stock','requests','recipes','production']
    WHEN 'stock'      THEN ARRAY['dashboard','stock','requests','purchases','production','supply']
    WHEN 'accountant' THEN ARRAY['dashboard','revenue','cmv','finance','dre']
    WHEN 'viewer'     THEN ARRAY['dashboard']
    ELSE ARRAY['dashboard']
  END;
$$;

-- ============================ GRANTs (CLAUDE.md §5.2 / §5.3) ================
grant select, insert, update, delete on
  public.staff_members, public.staff_schedule_days, public.staff_coverage_minimums
  to authenticated;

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

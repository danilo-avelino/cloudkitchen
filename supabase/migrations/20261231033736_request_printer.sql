-- Impressão automática das requisições (programa do Windows).
--
-- printed_at: o "impresso" vivia no localStorage do navegador; no banco, o programa e todas as telas
-- enxergam a mesma marca. Não mexe em status: a requisição continua pendente até alguém separar.
-- request_printers: o computador autorizado. Só a edge function `request-printer` lê e escreve.

alter table public.kitchen_requests  add column if not exists printed_at timestamptz;
alter table public.production_orders add column if not exists printed_at timestamptz;

create table if not exists public.request_printers (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  user_name    text,
  device_name  text,
  challenge    text not null unique,  -- SHA-256 do segredo que só o programa tem
  code_hash    text not null,         -- SHA-256 do código entregue ao programa pelo navegador
  created_at   timestamptz not null default now(),
  activated_at timestamptz            -- primeira chamada do programa; antes disso o computador anterior segue valendo
);
-- Um computador por unidade: dois imprimiriam tudo em dobro.
create unique index if not exists request_printers_one_active on public.request_printers (tenant_id) where activated_at is not null;
create index if not exists request_printers_tenant_idx on public.request_printers (tenant_id);
create index if not exists request_printers_user_idx on public.request_printers (user_id);

alter table public.request_printers enable row level security; -- sem policy: ninguém acessa pelo navegador
revoke all on public.request_printers from anon, authenticated;

-- O quadro já escuta production_orders, mas a tabela não era publicada: o "impresso" só apareceria ao recarregar.
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'production_orders') then
    alter publication supabase_realtime add table public.production_orders;
  end if;
end $$;

grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on functions to service_role;

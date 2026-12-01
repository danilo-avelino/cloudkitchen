-- Agentes de IA (SaaS agêntico) · chaves de API por unidade.
--
-- Cada chave tem um usuário-bot próprio em auth.users, vinculado à unidade via
-- tenant_members (role 'manager', modules restritos). O edge function `mcp`
-- valida a chave (hash SHA-256) e executa cada ferramenta numa transação com
-- `SET LOCAL ROLE authenticated` + `request.jwt.claims.sub = bot_user_id`, então
-- a RLS atual (can_access_module / has_tenant_role) vale igual para o bot.
-- Criação/revogação via edge function `agent-keys` (service_role) — o front só lê.

create table if not exists public.agent_api_keys (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  bot_user_id   uuid not null references auth.users(id) on delete cascade,
  name          text not null,
  key_prefix    text not null,
  key_hash      text not null unique,
  modules       text[] not null default '{}',
  created_by    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);

create index if not exists agent_api_keys_tenant_idx on public.agent_api_keys (tenant_id);
create index if not exists agent_api_keys_bot_idx    on public.agent_api_keys (bot_user_id);

alter table public.agent_api_keys enable row level security;

drop policy if exists agent_api_keys_select on public.agent_api_keys;
create policy agent_api_keys_select on public.agent_api_keys
  for select to authenticated
  using (app.has_tenant_role(tenant_id, array['owner','admin']::app.member_role[]));

-- Log de cada chamada de ferramenta feita por um agente.
create table if not exists public.agent_audit_log (
  id          bigserial primary key,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  key_id      uuid references public.agent_api_keys(id) on delete set null,
  tool        text not null,
  args        jsonb,
  ok          boolean not null,
  error       text,
  created_at  timestamptz not null default now()
);

create index if not exists agent_audit_log_tenant_idx on public.agent_audit_log (tenant_id, created_at desc);
create index if not exists agent_audit_log_key_idx    on public.agent_audit_log (key_id);

alter table public.agent_audit_log enable row level security;

drop policy if exists agent_audit_log_select on public.agent_audit_log;
create policy agent_audit_log_select on public.agent_audit_log
  for select to authenticated
  using (app.has_tenant_role(tenant_id, array['owner','admin']::app.member_role[]));

grant select on public.agent_api_keys, public.agent_audit_log to authenticated;
revoke all on public.agent_api_keys, public.agent_audit_log from anon;

-- §5.3: edge functions com SERVICE_ROLE_KEY
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all functions in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant all on functions to service_role;

-- Usuários-bot não aparecem em Configurações > Usuários (são geridos na aba Agentes).
create or replace function public.list_tenant_members(p_tenant uuid)
 returns table(tenant_id uuid, user_id uuid, role text, joined_at timestamp with time zone, ops jsonb, modules text[], full_name text, avatar_url text, email text)
 language plpgsql
 security definer
 set search_path to 'app', 'public', 'pg_temp'
as $function$
#variable_conflict use_column
begin
  if auth.uid() is null then
    raise exception 'forbidden: not authenticated' using errcode = '42501';
  end if;

  if auth.role() <> 'service_role' and not exists (
    select 1
      from public.tenant_members tm
     where tm.tenant_id = p_tenant
       and tm.user_id   = auth.uid()
  ) then
    raise exception 'forbidden: caller is not a member of tenant %', p_tenant
      using errcode = '42501';
  end if;

  return query
    select tm.tenant_id,
           tm.user_id,
           tm.role::text,
           tm.joined_at,
           tm.ops,
           tm.modules,
           p.full_name,
           p.avatar_url,
           au.email::text
      from public.tenant_members tm
      left join public.profiles  p  on p.id  = tm.user_id
      left join auth.users       au on au.id = tm.user_id
     where tm.tenant_id = p_tenant
       and not exists (select 1 from public.agent_api_keys k where k.bot_user_id = tm.user_id)
  order by tm.joined_at asc;
end;
$function$;

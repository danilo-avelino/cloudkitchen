-- Agentes de IA · chave pessoal: cada login conecta o próprio agente (ex.: Muse).
--
-- A chave pessoal não tem usuário-bot: a edge function `mcp` roda como o próprio
-- login (user_id), então RLS, papel e módulos dele valem na hora, a cada chamada.
-- Sair da unidade apaga a chave (FK composta para tenant_members).
alter table public.agent_api_keys
  add column if not exists user_id uuid,
  alter column bot_user_id drop not null;

alter table public.agent_api_keys
  add constraint agent_api_keys_member_fk foreign key (tenant_id, user_id)
    references public.tenant_members (tenant_id, user_id) on delete cascade,
  add constraint agent_api_keys_one_owner check (num_nonnulls(user_id, bot_user_id) = 1);

-- Uma chave pessoal ativa por login em cada unidade.
create unique index if not exists agent_api_keys_active_user_idx
  on public.agent_api_keys (tenant_id, user_id) where revoked_at is null and user_id is not null;

-- Cada login vê a própria chave (owner/admin já veem todas da unidade).
drop policy if exists agent_api_keys_select_own on public.agent_api_keys;
create policy agent_api_keys_select_own on public.agent_api_keys
  for select to authenticated
  using (user_id = (select auth.uid()));

-- O que o agente pessoal pode fazer dentro dos módulos do login: só ler ou tudo.
-- Definido em Configurações > Usuários; aplicado pela edge function `mcp`.
alter table public.tenant_members
  add column if not exists agent_access text not null default 'read'
    constraint tenant_members_agent_access_check check (agent_access in ('read', 'write'));

-- Mesma função de 20261201120000, com agent_access no fim (mudar o retorno exige recriar).
drop function if exists public.list_tenant_members(uuid);
create function public.list_tenant_members(p_tenant uuid)
 returns table(tenant_id uuid, user_id uuid, role text, joined_at timestamp with time zone, ops jsonb, modules text[], full_name text, avatar_url text, email text, agent_access text)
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
           au.email::text,
           tm.agent_access
      from public.tenant_members tm
      left join public.profiles  p  on p.id  = tm.user_id
      left join auth.users       au on au.id = tm.user_id
     where tm.tenant_id = p_tenant
       and not exists (select 1 from public.agent_api_keys k where k.bot_user_id = tm.user_id)
  order by tm.joined_at asc;
end;
$function$;
revoke execute on function public.list_tenant_members(uuid) from public, anon;
grant execute on function public.list_tenant_members(uuid) to authenticated, service_role;

-- §5.3: edge functions com SERVICE_ROLE_KEY
grant usage on schema public to service_role;
grant all on public.agent_api_keys, public.agent_audit_log to service_role;

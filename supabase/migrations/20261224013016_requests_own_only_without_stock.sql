-- Quem tem o módulo Requisições mas não tem o Estoque enxerga só as requisições
-- que a própria conta fez, e pode editá-las enquanto estão pendentes. Separar,
-- entregar, voltar e excluir ficam com quem tem o módulo Estoque.
-- Devolve os tenants em que a conta tem essa restrição; como não depende da
-- linha, o Postgres calcula uma vez por consulta em vez de uma vez por requisição.
create or replace function app.requests_own_only_tenants()
returns setof uuid
language sql
stable security definer
set search_path = 'app','public','pg_temp'
as $$
  select tm.tenant_id
    from public.tenant_members tm
   where tm.user_id = auth.uid()
     and app.can_access_module(tm.tenant_id, 'requests')
     and not app.can_access_module(tm.tenant_id, 'stock');
$$;
grant execute on function app.requests_own_only_tenants() to authenticated, anon, service_role;

alter policy kitchen_requests_select on public.kitchen_requests
  using (app.is_tenant_member(tenant_id)
         and (requested_by = (select auth.uid()) or tenant_id not in (select app.requests_own_only_tenants())));

alter policy kitchen_requests_insert on public.kitchen_requests
  with check (app.can_access_module(tenant_id, 'requests')
              and ((requested_by = (select auth.uid()) and status = 'pending')
                   or tenant_id not in (select app.requests_own_only_tenants())));

alter policy kitchen_requests_update on public.kitchen_requests
  using (app.can_access_module(tenant_id, 'requests')
         and ((requested_by = (select auth.uid()) and status = 'pending')
              or tenant_id not in (select app.requests_own_only_tenants())))
  with check (app.can_access_module(tenant_id, 'requests')
              and ((requested_by = (select auth.uid()) and status = 'pending')
                   or tenant_id not in (select app.requests_own_only_tenants())));

alter policy kitchen_requests_delete on public.kitchen_requests
  using (app.can_access_module(tenant_id, 'requests')
         and tenant_id not in (select app.requests_own_only_tenants()));

-- A leitura dos itens já segue a da requisição (o EXISTS passa pela RLS acima).
alter policy kitchen_request_items_write on public.kitchen_request_items
  using (exists (
    select 1 from public.kitchen_requests kr
     where kr.id = kitchen_request_items.kitchen_request_id
       and app.can_access_module(kr.tenant_id, 'requests')
       and ((kr.requested_by = (select auth.uid()) and kr.status = 'pending')
            or kr.tenant_id not in (select app.requests_own_only_tenants()))))
  with check (exists (
    select 1 from public.kitchen_requests kr
     where kr.id = kitchen_request_items.kitchen_request_id
       and app.can_access_module(kr.tenant_id, 'requests')
       and ((kr.requested_by = (select auth.uid()) and kr.status = 'pending')
            or kr.tenant_id not in (select app.requests_own_only_tenants()))));

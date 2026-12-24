-- 1) Mesma correção de 20261224024405 nas demais tabelas de itens: a função de permissão
--    roda uma vez por consulta, não uma vez por linha. Só o USING muda, com o mesmo resultado.
-- 2) stock_summary e revenue_daily: movimento de estoque e faturamento já somados no banco,
--    numa resposta só (sem o corte de 1000 linhas do PostgREST). SECURITY INVOKER: vale a RLS.
set local lock_timeout = '3s';

do $$
declare r record;
begin
  for r in
    select tablename, policyname, qual from pg_policies
     where schemaname = 'public'
       and tablename in ('inventory_session_items','kitchen_request_items','preparation_items',
         'production_order_inputs','production_order_outputs','production_recipe_inputs','production_recipe_outputs',
         'stock_allocations','supply_request_items','supply_transfer_items','tech_sheet_items')
       and qual ~ 'IN \( SELECT app\.'
  loop
    execute format('alter policy %I on public.%I using (%s)', r.policyname, r.tablename,
      regexp_replace(r.qual, 'IN \( SELECT (app\.\w+\([^)]*\)) AS \w+\)', '= ANY (ARRAY( SELECT \1))', 'g'));
  end loop;
end $$;

create or replace function public.stock_summary(p_tenant uuid, p_from timestamptz, p_to timestamptz, p_grain text default 'day')
returns json
language sql stable security invoker
set search_path = 'app', 'public', 'pg_temp'
as $$
with g as (
  select m.stock_item_id, m.operation_id, m.kind::text as kind, m.reference_type,
         case when kr.is_shared and jsonb_typeof(kr.splits) = 'array' and jsonb_array_length(kr.splits) > 0
              then kr.splits end as splits,
         min(m.performed_at) as at,
         sum(m.qty) as qty,
         sum(abs(m.qty) * coalesce(m.unit_cost, 0)) as cost
    from public.stock_movements m
    left join public.kitchen_requests kr
      on m.reference_type = 'kitchen_request' and kr.id = m.reference_id and kr.tenant_id = m.tenant_id
   where m.tenant_id = p_tenant
     and (p_from is null or m.performed_at >= p_from)
     and (p_to   is null or m.performed_at <  p_to)
   group by 1, 2, 3, 4, 5, sign(m.qty),
            case when m.kind = 'in' then m.id end,
            case p_grain
              when 'day'   then date_trunc('day',   m.performed_at at time zone 'America/Sao_Paulo')
              when 'week'  then date_trunc('week',  m.performed_at at time zone 'America/Sao_Paulo')
              when 'month' then date_trunc('month', m.performed_at at time zone 'America/Sao_Paulo')
            end
), it as (
  select si.id, si.name, si.unit, si.compose_cmv, c.id as cat_id, c.name as cat_name,
         row_number() over (order by si.id) - 1 as n
    from public.stock_items si
    left join public.stock_categories c on c.id = si.category_id
   where si.id in (select stock_item_id from g)
), op as (
  select o.id, o.slug, o.name, o.short_label, o.color, row_number() over (order by o.id) - 1 as n
    from public.operations o
   where o.id in (select operation_id from g)
), sp as (
  select s.splits, row_number() over () - 1 as n
    from (select distinct splits from g where splits is not null) s
)
select json_build_object(
  'items',  (select coalesce(json_agg(json_build_array(id, name, unit, compose_cmv, cat_id, cat_name) order by n), '[]') from it),
  'ops',    (select coalesce(json_agg(json_build_array(id, slug, name, short_label, color) order by n), '[]') from op),
  'splits', (select coalesce(json_agg(splits order by n), '[]') from sp),
  'rows',   (select coalesce(json_agg(json_build_array(it.n, op.n, g.kind, g.reference_type, sp.n, g.at, g.qty::float8, g.cost::float8) order by g.at desc), '[]')
               from g
               left join it on it.id = g.stock_item_id
               left join op on op.id = g.operation_id
               left join sp on sp.splits = g.splits)
);
$$;

create or replace function public.revenue_daily(p_tenant uuid, p_from date, p_to date)
returns json
language sql stable security invoker
set search_path = 'app', 'public', 'pg_temp'
as $$
select coalesce(json_agg(json_build_array(x.d, x.operation_id, o.slug, x.revenue::float8, x.orders) order by x.d), '[]')
  from (
    select re.business_date as d, re.operation_id, sum(b.v) as revenue, sum(re.orders_count) as orders
      from public.revenue_entries re
      left join lateral (select coalesce(sum(p.amount), 0) as v
                           from public.revenue_payment_breakdown p
                          where p.revenue_entry_id = re.id) b on true
     where re.tenant_id = p_tenant
       and re.business_date >= p_from
       and (p_to is null or re.business_date <= p_to)
     group by 1, 2
  ) x
  left join public.operations o on o.id = x.operation_id;
$$;

revoke execute on function public.stock_summary(uuid, timestamptz, timestamptz, text) from public, anon;
revoke execute on function public.revenue_daily(uuid, date, date) from public, anon;
grant execute on function public.stock_summary(uuid, timestamptz, timestamptz, text) to authenticated, service_role;
grant execute on function public.revenue_daily(uuid, date, date) to authenticated, service_role;

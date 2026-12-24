-- Resposta menor: data em milissegundos e custo com 4 casas.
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
  'rows',   (select coalesce(json_agg(json_build_array(it.n, op.n, g.kind, g.reference_type, sp.n, floor(extract(epoch from g.at) * 1000)::bigint, g.qty::float8, round(g.cost, 4)::float8) order by g.at desc), '[]')
               from g
               left join it on it.id = g.stock_item_id
               left join op on op.id = g.operation_id
               left join sp on sp.splits = g.splits)
);
$$;

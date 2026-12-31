-- =====================================================================
-- Pedido automático da unidade para a central. Ligado por unidade em
-- Distribuição > Unidades > Dias e hora limite.
--
--  • Com dias de entrega: no dia em que o pedido fecha, a partir das 6h,
--    nasce o pedido daquela entrega. A unidade ajusta até a hora limite.
--  • Sem dias de entrega: todo dia, a partir das 6h, se algum item do
--    catálogo estiver no mínimo ou abaixo, pede até o máximo.
--
-- Pedido aberto ou automático já feito hoje para a mesma entrega não se
-- repete (cancelar não faz nascer outro). Mesma conta de suggestOrder()
-- em lib-supply-load.js.
-- =====================================================================
alter table public.supply_members  add column if not exists auto_request boolean not null default false;
alter table public.supply_requests add column if not exists is_auto boolean not null default false;

create or replace function app.supply_auto_requests(p_now timestamptz default now())
returns integer language plpgsql volatile
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  v_local timestamp := p_now at time zone 'America/Sao_Paulo';
  v_today date := v_local::date;
  m       record;
  v_date  date;
  v_cycle int;
  v_req   uuid;
  v_items jsonb;
  v_count int := 0;
begin
  if extract(hour from v_local) < 6 then return 0; end if;
  -- Rotina do sistema (pg_cron): ninguém logado, então fala como serviço.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  for m in
    select sm.* from public.supply_members sm
      join public.tenants c on c.id = sm.central_tenant_id and c.kind = 'distribution_center'
     where sm.status = 'active' and sm.auto_request
  loop
    v_date := null; v_cycle := 0;
    if cardinality(m.load_days) > 0 then
      v_date := v_today + m.order_cutoff_days;
      continue when not (extract(dow from v_date)::smallint = any(m.load_days));
      continue when v_local::time >= coalesce(m.order_cutoff_time, '23:59'::time);
      select min(i) into v_cycle from generate_series(1, 7) i
       where extract(dow from v_date + i)::smallint = any(m.load_days);
    end if;

    continue when exists (
      select 1 from public.supply_requests r
       where r.central_tenant_id = m.central_tenant_id
         and r.requester_tenant_id = m.member_tenant_id
         and r.supplier_tenant_id = m.central_tenant_id
         and r.delivery_date is not distinct from v_date
         and ((r.status in ('pending','approved')
               and not exists (select 1 from public.supply_transfers t
                                where t.request_id = r.id and t.status in ('sent','received')))
              or (r.is_auto and (r.requested_at at time zone 'America/Sao_Paulo')::date = v_today)));

    select jsonb_agg(jsonb_build_object('id', x.central_item_id, 'name', x.name, 'unit', x.unit, 'qty', x.need) order by x.name)
      into v_items
      from (
        select l.central_item_id, l.name, l.unit,
          case when v_date is null then
            case when l.current_qty + l.in_transit_qty + l.ordered_qty <= l.reorder_point
              then coalesce(nullif(l.max_qty, 0), l.reorder_point) - greatest(l.current_qty, 0) - l.in_transit_qty - l.ordered_qty
              else 0 end
          else
            least(
              case when lower(l.unit) in ('un','und','unid','unidade','cx','pct','pc','fd') then ceil(n.need - 0.000001) else round(n.need, 3) end,
              case when coalesce(l.max_qty, 0) > 0
                then l.max_qty - greatest(l.current_qty, 0) - l.in_transit_qty - l.ordered_qty
                else 'Infinity'::numeric end)
          end as need
        from public.supply_order_lines(m.central_tenant_id, m.member_tenant_id) l
        cross join lateral (
          select l.usage30d / 30 * v_cycle + l.reorder_point
                 - greatest(l.current_qty - l.usage30d / 30 * coalesce(v_date - v_today, 0), 0)
                 - l.in_transit_qty - l.ordered_qty as need
        ) n
      ) x
     where x.need > 0;
    continue when v_items is null;

    insert into public.supply_requests
      (central_tenant_id, requester_tenant_id, supplier_tenant_id, delivery_date, is_auto, requested_at)
    values (m.central_tenant_id, m.member_tenant_id, m.central_tenant_id, v_date, true, p_now)
    returning id into v_req;
    insert into public.supply_request_items (request_id, supplier_item_id, display_name, qty, unit, sort_order)
    select v_req, (e.v->>'id')::uuid, e.v->>'name', (e.v->>'qty')::numeric, coalesce(e.v->>'unit', 'un'), e.ord::int
      from jsonb_array_elements(v_items) with ordinality e(v, ord);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Liga e desliga junto com os dias de entrega. p_auto nulo = não mexe.
drop function if exists public.supply_set_delivery(uuid, uuid, int[], int, text);
create or replace function public.supply_set_delivery(
  p_central uuid, p_unit uuid, p_days int[], p_cutoff_days int, p_cutoff_time text, p_auto boolean default null
) returns void language plpgsql volatile
security definer
set search_path = 'app','public','pg_temp'
as $$
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'não autenticado';
  end if;
  -- valida papel de gestor na central + unidade ativa na rede
  perform app.supply_assert_central(p_central, p_unit);
  update public.supply_members
     set load_days = (select coalesce(array_agg(d order by d), '{}')::smallint[]
                        from (select distinct d from unnest(coalesce(p_days, '{}'::int[])) as d
                               where d between 0 and 6) s),
         order_cutoff_days = least(greatest(coalesce(p_cutoff_days, 1), 0), 6),
         order_cutoff_time = nullif(p_cutoff_time, '')::time,
         auto_request = coalesce(p_auto, auto_request)
   where central_tenant_id = p_central and member_tenant_id = p_unit;
end;
$$;

-- ---------- GRANTs (CLAUDE.md §5.2 / §5.3) ---------------------------
grant usage on schema app to authenticated, anon, service_role;
grant usage on schema public to service_role;
revoke all on function app.supply_auto_requests(timestamptz) from public, anon, authenticated;
grant execute on function app.supply_auto_requests(timestamptz) to service_role;
revoke all on function public.supply_set_delivery(uuid, uuid, int[], int, text, boolean) from public, anon;
grant execute on function public.supply_set_delivery(uuid, uuid, int[], int, text, boolean) to authenticated, service_role;

-- De hora em hora: quem ainda não fechou hoje entra na próxima passada.
do $cron$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('supply-auto-requests', '5 * * * *', 'select app.supply_auto_requests();');
  end if;
end $cron$;

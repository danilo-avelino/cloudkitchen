-- =====================================================================
-- Produção e Distribuição refeitas do zero. Só acrescenta: nenhuma coluna
-- ou dado existente é apagado.
--
--  1. Lotes com validade (stock_lots). Nascem ao fechar uma produção ou ao
--     receber da central. Toda saída de estoque consome o lote que vence
--     primeiro; a movimentação pode apontar um lote específico (lot_id).
--  2. Receita: conservação e prazo de validade. Ordem: receita, receitas
--     (bateladas), dia previsto e responsável.
--  3. Sobra de insumo devolvida ao fechar a produção (volta ao estoque e
--     sai do custo das porções).
--  4. Agenda semanal de produção.
--  5. Distribuição: dias de entrega, prazo do pedido, data de entrega no
--     pedido e na carga, separação parcial e lote por item.
--  6. Módulo único 'distribution' (antes 'supply' + 'distribution').
--
-- Absorve 20261101120000_supply_load_days, que nunca chegou a ser aplicada.
-- =====================================================================

-- ---------- 1. Lotes -------------------------------------------------
create table if not exists public.stock_lots (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  stock_item_id       uuid not null references public.stock_items(id) on delete cascade,
  code                text not null,
  source              text not null check (source in ('production','transfer')),
  production_order_id uuid references public.production_orders(id) on delete set null,
  transfer_id         uuid references public.supply_transfers(id) on delete set null,
  origin_lot_id       uuid references public.stock_lots(id) on delete set null,
  origin_name         text,
  qty_initial         numeric(14,4) not null check (qty_initial > 0),
  qty_left            numeric(14,4) not null default 0 check (qty_left >= 0),
  made_at             timestamptz not null default now(),
  expires_at          date,
  storage             text check (storage in ('refrigerado','congelado','ambiente')),
  responsible_name    text,
  created_at          timestamptz not null default now()
);
create index if not exists stock_lots_open_idx
  on public.stock_lots (stock_item_id, expires_at) where qty_left > 0;
create index if not exists stock_lots_tenant_idx
  on public.stock_lots (tenant_id, made_at desc);
create index if not exists stock_lots_order_idx    on public.stock_lots (production_order_id);
create index if not exists stock_lots_transfer_idx on public.stock_lots (transfer_id);
create index if not exists stock_lots_origin_idx   on public.stock_lots (origin_lot_id);

create table if not exists public.stock_lot_moves (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  lot_id      uuid not null references public.stock_lots(id) on delete cascade,
  movement_id uuid not null references public.stock_movements(id) on delete cascade,
  qty         numeric(14,4) not null check (qty <> 0),
  created_at  timestamptz not null default now()
);
create index if not exists stock_lot_moves_lot_idx      on public.stock_lot_moves (lot_id);
create index if not exists stock_lot_moves_movement_idx on public.stock_lot_moves (movement_id);
create index if not exists stock_lot_moves_tenant_idx   on public.stock_lot_moves (tenant_id);

comment on table public.stock_lots is
  'Lotes com validade. qty_left é mantido pelos gatilhos; ninguém escreve direto.';

alter table public.stock_lots      enable row level security;
alter table public.stock_lot_moves enable row level security;

drop policy if exists stock_lots_select on public.stock_lots;
create policy stock_lots_select on public.stock_lots for select to authenticated
  using (tenant_id in (select app.my_tenants()));
drop policy if exists stock_lot_moves_select on public.stock_lot_moves;
create policy stock_lot_moves_select on public.stock_lot_moves for select to authenticated
  using (tenant_id in (select app.my_tenants()));

grant select on public.stock_lots, public.stock_lot_moves to authenticated;
revoke all on public.stock_lots, public.stock_lot_moves from anon;
revoke insert, update, delete, truncate on public.stock_lots, public.stock_lot_moves from authenticated;

-- Movimentação pode apontar o lote. Vazio = o sistema usa o que vence primeiro.
alter table public.stock_movements
  add column if not exists lot_id uuid references public.stock_lots(id);
create index if not exists stock_movements_lot_idx
  on public.stock_movements (lot_id) where lot_id is not null;

-- Código curto e legível para escrever na etiqueta: L301226-2
create or replace function app.next_lot_code(p_tenant uuid)
returns text language plpgsql volatile
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  v_day text := to_char(now() at time zone 'America/Sao_Paulo', 'DDMMYY');
  v_n   int;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || v_day, 0));
  select count(*) + 1 into v_n from public.stock_lots
   where tenant_id = p_tenant and code like 'L' || v_day || '-%';
  return 'L' || v_day || '-' || v_n;
end;
$$;

-- Abre o lote vazio de uma saída de produção; a movimentação de entrada, que
-- aponta para ele, é que coloca o saldo (tg_stock_movement_lots).
create or replace function app.open_production_lot(
  p_order uuid, p_item uuid, p_qty numeric, p_expires date, p_storage text, p_responsible text
) returns uuid language plpgsql volatile
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  v_tenant uuid;
  v_id     uuid;
begin
  select po.tenant_id into v_tenant
    from public.production_orders po
    join public.production_order_outputs o on o.order_id = po.id and o.stock_item_id = p_item
   where po.id = p_order and po.status = 'issued'
   limit 1;
  if v_tenant is null then
    raise exception 'lote: ordem de produção não está em andamento';
  end if;
  if auth.uid() is not null and not exists (
    select 1 from public.tenant_members tm where tm.tenant_id = v_tenant and tm.user_id = auth.uid()
  ) then
    raise exception 'sem permissão no tenant';
  end if;
  insert into public.stock_lots
    (tenant_id, stock_item_id, code, source, production_order_id, qty_initial,
     expires_at, storage, responsible_name)
  values
    (v_tenant, p_item, app.next_lot_code(v_tenant), 'production', p_order, p_qty,
     p_expires, p_storage, nullif(trim(p_responsible), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- Mantém o saldo dos lotes a partir das movimentações.
create or replace function app.tg_stock_movement_lots()
returns trigger language plpgsql
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  r      record;
  v_rest numeric(14,4);
  v_take numeric(14,4);
begin
  -- Quase todo item não tem lote: sai rápido.
  if not exists (select 1 from public.stock_lots where stock_item_id = new.stock_item_id) then
    return new;
  end if;
  if new.lot_id is not null and not exists (
    select 1 from public.stock_lots where id = new.lot_id and stock_item_id = new.stock_item_id
  ) then
    raise exception 'o lote informado não é deste item';
  end if;

  -- Entrada em lote conhecido
  if new.qty > 0 and new.lot_id is not null then
    update public.stock_lots set qty_left = qty_left + new.qty where id = new.lot_id;
    insert into public.stock_lot_moves (tenant_id, lot_id, movement_id, qty)
    values (new.tenant_id, new.lot_id, new.id, new.qty);
    return new;
  end if;

  -- Saída: primeiro o lote apontado, depois o que vence antes.
  if new.qty < 0 then
    v_rest := -new.qty;
    for r in
      select id, qty_left from public.stock_lots
       where stock_item_id = new.stock_item_id and qty_left > 0
       order by (id = new.lot_id) desc nulls last, expires_at nulls last, made_at
       for update
    loop
      exit when v_rest <= 0;
      v_take := least(r.qty_left, v_rest);
      update public.stock_lots set qty_left = qty_left - v_take where id = r.id;
      insert into public.stock_lot_moves (tenant_id, lot_id, movement_id, qty)
      values (new.tenant_id, r.id, new.id, -v_take);
      v_rest := v_rest - v_take;
    end loop;
    return new;
  end if;

  -- Entrada que desfaz uma saída (mesma referência): devolve aos mesmos lotes.
  if new.reference_id is not null then
    v_rest := new.qty;
    for r in
      select lm.lot_id as id, -sum(lm.qty) as consumed, max(lm.created_at) as last_at
        from public.stock_lot_moves lm
        join public.stock_movements m on m.id = lm.movement_id
       where m.reference_id   = new.reference_id
         and m.reference_type is not distinct from new.reference_type
         and m.stock_item_id  = new.stock_item_id
         and m.id <> new.id
       group by lm.lot_id
      having -sum(lm.qty) > 0
       order by last_at desc
    loop
      exit when v_rest <= 0;
      v_take := least(r.consumed, v_rest);
      update public.stock_lots set qty_left = qty_left + v_take where id = r.id;
      insert into public.stock_lot_moves (tenant_id, lot_id, movement_id, qty)
      values (new.tenant_id, r.id, new.id, v_take);
      v_rest := v_rest - v_take;
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists tg_stock_movements_lots on public.stock_movements;
create trigger tg_stock_movements_lots after insert on public.stock_movements
  for each row execute function app.tg_stock_movement_lots();

-- ---------- 2/3. Receita e ordem -------------------------------------
alter table public.production_recipes
  add column if not exists storage text not null default 'refrigerado',
  add column if not exists shelf_life_days integer,         -- refrigerado ou ambiente
  add column if not exists shelf_life_frozen_days integer;  -- congelado
do $$ begin
  alter table public.production_recipes add constraint production_recipes_storage_chk
    check (storage in ('refrigerado','congelado','ambiente'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.production_recipes add constraint production_recipes_shelf_chk
    check ((shelf_life_days is null or shelf_life_days between 1 and 730)
       and (shelf_life_frozen_days is null or shelf_life_frozen_days between 1 and 730));
exception when duplicate_object then null; end $$;

alter table public.production_orders
  add column if not exists recipe_id uuid references public.production_recipes(id) on delete set null,
  add column if not exists batches numeric(10,3),
  add column if not exists planned_for date,
  add column if not exists responsible_name text;
create index if not exists production_orders_recipe_idx on public.production_orders (recipe_id);

alter table public.production_order_inputs
  add column if not exists returned_qty numeric(14,4);
do $$ begin
  alter table public.production_order_inputs add constraint production_order_inputs_returned_chk
    check (returned_qty is null or (returned_qty >= 0 and returned_qty <= qty));
exception when duplicate_object then null; end $$;

alter table public.production_order_outputs
  add column if not exists expires_at date,
  add column if not exists storage text;
do $$ begin
  alter table public.production_order_outputs add constraint production_order_outputs_storage_chk
    check (storage is null or storage in ('refrigerado','congelado','ambiente'));
exception when duplicate_object then null; end $$;

-- Com a produção em andamento, a única coisa editável no insumo é a sobra.
create or replace function app.tg_check_production_input()
returns trigger language plpgsql
set search_path = 'app','public','pg_temp'
as $$
declare
  v_order  record;
  v_item_tenant uuid;
begin
  select tenant_id, status into v_order
    from public.production_orders
   where id = coalesce(new.order_id, old.order_id);
  -- DELETE em cascata da própria ordem: o pai já foi removido nesse ponto do
  -- cascade, então v_order vem null. Não é erro — deixa o cascade concluir.
  if tg_op = 'DELETE' and v_order is null then
    return old;
  end if;
  if v_order is null then
    raise exception 'production_order_inputs: ordem não encontrada';
  end if;
  -- DELETE em cascata da ordem cancelada também passa por aqui
  if tg_op = 'DELETE' and v_order.status in ('draft','cancelled') then
    return old;
  end if;
  if tg_op = 'UPDATE' and v_order.status = 'issued'
     and new.order_id = old.order_id and new.stock_item_id = old.stock_item_id
     and new.qty = old.qty and new.unit = old.unit and new.unit_cost = old.unit_cost then
    return new;
  end if;
  if v_order.status <> 'draft' then
    raise exception 'Insumos só podem ser alterados com a ordem em rascunho (status atual: %)', v_order.status;
  end if;
  if tg_op <> 'DELETE' then
    select tenant_id into v_item_tenant from public.stock_items where id = new.stock_item_id;
    if v_item_tenant is null or v_item_tenant <> v_order.tenant_id then
      raise exception 'production_order_inputs: stock_item pertence a outro tenant';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function app.tg_production_order_transition()
returns trigger language plpgsql
set search_path = 'app','public','pg_temp'
as $$
declare
  r               record;
  v_total_cost    numeric(14,4) := 0;
  v_input_weight  numeric(14,4);
  v_output_weight numeric(14,4);
  v_w             numeric;
  v_out_count     int;
  v_sum_weight    numeric(14,4);
  v_sum_value     numeric(14,4);
  v_sum_qty       numeric(14,4);
  v_all_have_ref  boolean;
  v_all_have_wt   boolean;
  v_mode          text;
  v_share         numeric(14,4);
  v_unit_cost     numeric(12,4);
  v_lot           uuid;
begin
  if tg_op <> 'UPDATE' or new.status = old.status then
    return new;
  end if;

  -- Transições válidas
  if not (
       (old.status = 'draft'  and new.status in ('issued','cancelled'))
    or (old.status = 'issued' and new.status in ('completed','cancelled'))
  ) then
    raise exception 'Transição de status inválida: % → %', old.status, new.status;
  end if;

  -- ===== draft → issued (ordem de saída): snapshot de custos + baixa =====
  -- Os transformados NÃO são exigidos aqui — serão lançados na devolução.
  if new.status = 'issued' then
    if not exists (select 1 from public.production_order_inputs where order_id = new.id) then
      raise exception 'A ordem precisa de pelo menos um insumo';
    end if;

    v_input_weight := 0;
    for r in
      -- current_qty não é mais lido: a saída pode deixar o saldo negativo
      select pi.id, pi.stock_item_id, pi.qty, pi.unit, si.name, si.unit_cost as cost_now,
             si.portion_qty, si.portion_unit
        from public.production_order_inputs pi
        join public.stock_items si on si.id = pi.stock_item_id
       where pi.order_id = new.id
    loop
      -- Snapshot do custo atual (última compra)
      update public.production_order_inputs
         set unit_cost = round(coalesce(r.cost_now, 0), 4)
       where id = r.id;
      v_total_cost := v_total_cost + round(r.qty * coalesce(r.cost_now, 0), 4);

      -- Unidade nao-massica (un): o peso vem do peso unitario cadastrado no
      -- Estoque (portion_qty/portion_unit). Sem ele o peso do lote fica NULL,
      -- e sem peso de entrada nao ha como calcular desperdicio.
      v_w := coalesce(
        app.production_weight_kg(r.qty, r.unit),
        app.production_weight_kg(r.qty * r.portion_qty, coalesce(r.portion_unit, 'kg'))
      );
      if v_w is not null and v_input_weight is not null then
        v_input_weight := v_input_weight + v_w;
      else
        v_input_weight := null; -- alguma unidade não-mássica → peso indefinido
      end if;

      insert into public.stock_movements
        (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
      values
        (new.tenant_id, r.stock_item_id, 'out', -r.qty, round(coalesce(r.cost_now,0),4),
         'Produção ' || coalesce(new.code, new.id::text),
         'production_order', new.id, coalesce(new.issued_by, auth.uid()));
    end loop;

    new.total_input_cost := v_total_cost;
    new.input_weight     := v_input_weight;
    if new.issued_at is null then new.issued_at := now(); end if;
    if new.issued_by is null then new.issued_by := auth.uid(); end if;
    return new;
  end if;

  -- ===== issued → completed (devolução): rateio em cascata + entrada =====
  if new.status = 'completed' then
    select count(*) into v_out_count
      from public.production_order_outputs where order_id = new.id;

    if not exists (
      select 1 from public.production_order_outputs
       where order_id = new.id and coalesce(returned_qty, 0) > 0
    ) then
      raise exception 'Informe as porções devolvidas de pelo menos uma saída';
    end if;

    -- Sobra de insumo: volta ao estoque e sai do custo e do peso de entrada.
    -- unit_cost vazio na movimentação: a devolução não é compra e não pode
    -- sobrescrever o último custo do item.
    for r in
      select pi.id, pi.stock_item_id, pi.returned_qty, pi.unit, pi.unit_cost,
             si.portion_qty, si.portion_unit
        from public.production_order_inputs pi
        join public.stock_items si on si.id = pi.stock_item_id
       where pi.order_id = new.id and coalesce(pi.returned_qty, 0) > 0
    loop
      insert into public.stock_movements
        (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
      values
        (new.tenant_id, r.stock_item_id, 'in', r.returned_qty, null,
         'Sobra da produção ' || coalesce(new.code, new.id::text),
         'production_order', new.id, coalesce(new.completed_by, auth.uid()));
      new.total_input_cost := greatest(
        coalesce(new.total_input_cost, 0) - round(r.returned_qty * r.unit_cost, 4), 0);
      v_w := coalesce(
        app.production_weight_kg(r.returned_qty, r.unit),
        app.production_weight_kg(r.returned_qty * r.portion_qty, coalesce(r.portion_unit, 'kg'))
      );
      if new.input_weight is not null and v_w is not null then
        new.input_weight := greatest(new.input_weight - v_w, 0);
      end if;
    end loop;

    -- Direcionadores candidatos, sobre as saídas efetivamente devolvidas
    select
      sum(po.returned_qty * po.ref_value) filter (where po.ref_value is not null),
      sum(coalesce(app.production_weight_kg(po.returned_qty, si.unit), app.production_weight_kg(po.returned_qty * si.portion_qty, coalesce(si.portion_unit,'kg')))),
      sum(po.returned_qty),
      bool_and(po.ref_value is not null),
      bool_and(coalesce(app.production_weight_kg(po.returned_qty, si.unit), app.production_weight_kg(po.returned_qty * si.portion_qty, coalesce(si.portion_unit,'kg'))) is not null)
      into v_sum_value, v_sum_weight, v_sum_qty, v_all_have_ref, v_all_have_wt
      from public.production_order_outputs po
      join public.stock_items si on si.id = po.stock_item_id
     where po.order_id = new.id
       and coalesce(po.returned_qty, 0) > 0;

    v_mode := case
      when v_out_count <= 1                                 then 'single'
      when v_all_have_ref and coalesce(v_sum_value, 0)  > 0 then 'value'
      when v_all_have_wt  and coalesce(v_sum_weight, 0) > 0 then 'weight'
      else 'qty'   -- nunca aborta: pior caso divide pela quantidade devolvida
    end;

    v_output_weight := 0;
    for r in
      select po.id, po.stock_item_id, po.returned_qty, po.ref_value, po.expires_at, po.storage,
             si.name, si.unit, si.portion_qty, si.portion_unit
        from public.production_order_outputs po
        join public.stock_items si on si.id = po.stock_item_id
       where po.order_id = new.id
    loop
      if coalesce(r.returned_qty, 0) <= 0 then
        -- Saída sem retorno: zera snapshots e não gera movimento
        update public.production_order_outputs
           set weight_qty = null, cost_share = 0, unit_cost = null
         where id = r.id;
        continue;
      end if;

      -- Peso continua sendo calculado sempre: alimenta yield_pct/waste_qty,
      -- independente de ser ou não o direcionador do rateio. Item estocado em
      -- kg/g já é o próprio peso; em unidade, vale o peso da porção.
      v_w := coalesce(
        app.production_weight_kg(r.returned_qty, r.unit),
        app.production_weight_kg(r.returned_qty * r.portion_qty, coalesce(r.portion_unit,'kg'))
      );
      if v_w is not null and v_output_weight is not null then
        v_output_weight := v_output_weight + v_w;
      elsif v_w is null then
        v_output_weight := null;   -- peso agregado deixa de ser confiável
      end if;

      v_share := case v_mode
        when 'single' then coalesce(new.total_input_cost, 0)
        when 'value'  then round(coalesce(new.total_input_cost,0) * (r.returned_qty * r.ref_value) / v_sum_value, 4)
        when 'weight' then round(coalesce(new.total_input_cost,0) * v_w / v_sum_weight, 4)
        else               round(coalesce(new.total_input_cost,0) * r.returned_qty / v_sum_qty, 4)
      end;
      v_unit_cost := round(v_share / r.returned_qty, 4);

      update public.production_order_outputs
         set weight_qty = v_w, cost_share = v_share, unit_cost = v_unit_cost
       where id = r.id;

      v_lot := app.open_production_lot(new.id, r.stock_item_id, r.returned_qty,
                                       r.expires_at, r.storage, new.responsible_name);

      insert into public.stock_movements
        (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by, lot_id)
      values
        (new.tenant_id, r.stock_item_id, 'in', r.returned_qty, v_unit_cost,
         'Retorno produção ' || coalesce(new.code, new.id::text),
         'production_order', new.id, coalesce(new.completed_by, auth.uid()), v_lot);
    end loop;

    new.output_weight := v_output_weight;
    if new.input_weight is not null and new.input_weight > 0 and v_output_weight is not null then
      new.yield_pct := round((v_output_weight / new.input_weight) * 100, 2);
      new.waste_qty := greatest(new.input_weight - v_output_weight, 0);
    end if;
    if new.completed_at is null then new.completed_at := now(); end if;
    if new.completed_by is null then new.completed_by := auth.uid(); end if;
    return new;
  end if;

  -- ===== cancelamento =====
  if new.status = 'cancelled' then
    if old.status = 'issued' then
      -- Movimentos imutáveis: cancelar = movimentos inversos (in) dos insumos
      for r in
        select stock_item_id, qty
          from public.production_order_inputs
         where order_id = new.id
      loop
        insert into public.stock_movements
          (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
        values
          (new.tenant_id, r.stock_item_id, 'in', r.qty, null,
           'Cancelamento produção ' || coalesce(new.code, new.id::text),
           'production_order', new.id, auth.uid());
      end loop;
    end if;
    return new;
  end if;

  return new;
end;
$$;

-- Quem separa Requisições também separa os insumos da produção: as ordens
-- aparecem no mesmo quadro. Antes a RLS só deixava quem tinha o módulo Produção.
drop policy if exists production_orders_separate on public.production_orders;
create policy production_orders_separate on public.production_orders for update to authenticated
  using (tenant_id in (select app.my_module_tenants('requests'))
         and not (tenant_id in (select app.requests_own_only_tenants())))
  with check (app.can_access_module(tenant_id, 'requests')
         and not (tenant_id in (select app.requests_own_only_tenants())));
drop policy if exists production_order_inputs_separate on public.production_order_inputs;
create policy production_order_inputs_separate on public.production_order_inputs for all to authenticated
  using (exists (select 1 from public.production_orders po
                  where po.id = order_id
                    and po.tenant_id = any (array(select app.my_module_tenants('requests')))
                    and not (po.tenant_id = any (array(select app.requests_own_only_tenants())))))
  with check (exists (select 1 from public.production_orders po
                  where po.id = order_id
                    and app.can_access_module(po.tenant_id, 'requests')
                    and not (po.tenant_id in (select app.requests_own_only_tenants()))));

-- ---------- 4. Agenda semanal ----------------------------------------
create table if not exists public.production_schedules (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  recipe_id  uuid not null references public.production_recipes(id) on delete cascade,
  weekday    smallint not null check (weekday between 0 and 6),  -- 0=domingo
  batches    numeric(10,3) not null check (batches > 0),
  created_at timestamptz not null default now(),
  unique (recipe_id, weekday)
);
create index if not exists production_schedules_tenant_idx on public.production_schedules (tenant_id);
alter table public.production_schedules enable row level security;
drop policy if exists production_schedules_select on public.production_schedules;
create policy production_schedules_select on public.production_schedules for select to authenticated
  using (tenant_id in (select app.my_tenants()));
drop policy if exists production_schedules_insert on public.production_schedules;
create policy production_schedules_insert on public.production_schedules for insert to authenticated
  with check (app.can_access_module(tenant_id, 'production')
    and exists (select 1 from public.production_recipes r where r.id = recipe_id and r.tenant_id = production_schedules.tenant_id));
drop policy if exists production_schedules_update on public.production_schedules;
create policy production_schedules_update on public.production_schedules for update to authenticated
  using (tenant_id in (select app.my_module_tenants('production')))
  with check (app.can_access_module(tenant_id, 'production')
    and exists (select 1 from public.production_recipes r where r.id = recipe_id and r.tenant_id = production_schedules.tenant_id));
drop policy if exists production_schedules_delete on public.production_schedules;
create policy production_schedules_delete on public.production_schedules for delete to authenticated
  using (tenant_id in (select app.my_module_tenants('production')));
grant select, insert, update, delete on public.production_schedules to authenticated;
revoke all on public.production_schedules from anon;

-- ---------- 4b. Equipes da cozinha -----------------------------------
-- Equipe sai de uso por is_active: as produções antigas continuam com o nome.
create table if not exists public.production_teams (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 40),
  sort_order integer not null default 0,
  is_active  boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists production_teams_name_uidx
  on public.production_teams (tenant_id, lower(trim(name))) where is_active;
alter table public.production_teams enable row level security;
drop policy if exists production_teams_select on public.production_teams;
create policy production_teams_select on public.production_teams for select to authenticated
  using (tenant_id in (select app.my_tenants()));
drop policy if exists production_teams_insert on public.production_teams;
create policy production_teams_insert on public.production_teams for insert to authenticated
  with check (app.can_access_module(tenant_id, 'production'));
drop policy if exists production_teams_update on public.production_teams;
create policy production_teams_update on public.production_teams for update to authenticated
  using (tenant_id in (select app.my_module_tenants('production')))
  with check (app.can_access_module(tenant_id, 'production'));
grant select, insert, update on public.production_teams to authenticated;
revoke delete, truncate on public.production_teams from authenticated;
revoke all on public.production_teams from anon;

-- Vazio = qualquer equipe faz a receita.
alter table public.production_recipes
  add column if not exists team_ids uuid[] not null default '{}';
alter table public.production_orders
  add column if not exists team_id uuid references public.production_teams(id) on delete set null;
create index if not exists production_orders_team_idx on public.production_orders (team_id);

-- As equipes que a MobyDick já tem hoje.
insert into public.production_teams (tenant_id, name, sort_order)
select t.id, x.name, x.ord
  from public.tenants t
  cross join (values ('Nippon Dia', 1), ('Nippon Noite', 2), ('Terra Querida', 3), ('Aglio Nero', 4), ('Cookies', 5)) x(name, ord)
 where t.id = 'a20b1108-8227-448a-ba5b-9ea8e6261d54'
   and not exists (select 1 from public.production_teams p where p.tenant_id = t.id);

-- ---------- 5. Distribuição ------------------------------------------
alter table public.supply_members
  add column if not exists load_days smallint[] not null default '{}',
  add column if not exists order_cutoff_days smallint not null default 1,
  add column if not exists order_cutoff_time time;
do $$ begin
  alter table public.supply_members add constraint supply_members_load_days_chk
    check (load_days <@ array[0,1,2,3,4,5,6]::smallint[]);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.supply_members add constraint supply_members_cutoff_chk
    check (order_cutoff_days between 0 and 6);
exception when duplicate_object then null; end $$;
comment on column public.supply_members.load_days is
  'Dias em que a central entrega nesta unidade (0=dom … 6=sáb).';
comment on column public.supply_members.order_cutoff_days is
  'Pedido fecha tantos dias antes da entrega, no horário order_cutoff_time.';

create or replace function public.supply_set_delivery(
  p_central uuid, p_unit uuid, p_days int[], p_cutoff_days int, p_cutoff_time text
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
         order_cutoff_time = nullif(p_cutoff_time, '')::time
   where central_tenant_id = p_central and member_tenant_id = p_unit;
end;
$$;

alter table public.supply_requests  add column if not exists delivery_date date;
alter table public.supply_transfers add column if not exists delivery_date date;
alter table public.supply_transfer_items
  add column if not exists ordered_qty numeric(14,4),
  add column if not exists lot_id uuid references public.stock_lots(id) on delete set null,
  add column if not exists picked_at timestamptz;
create index if not exists supply_transfer_items_lot_idx on public.supply_transfer_items (lot_id);
-- Item pedido que a central não tem para mandar fica na carga com zero.
alter table public.supply_transfer_items drop constraint if exists supply_transfer_items_qty_check;
alter table public.supply_transfer_items add constraint supply_transfer_items_qty_check check (qty >= 0);

-- Leva os lotes enviados para o estoque de quem recebeu, do que vence antes
-- para o que vence depois, até completar a quantidade que chegou.
create or replace function app.carry_transfer_lots(
  p_transfer uuid, p_from_item uuid, p_to_tenant uuid, p_to_item uuid,
  p_movement uuid, p_qty numeric, p_from_name text
) returns void language plpgsql volatile
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  r      record;
  v_rest numeric(14,4) := p_qty;
  v_take numeric(14,4);
  v_lot  uuid;
begin
  if not exists (select 1 from public.supply_transfers t
                  where t.id = p_transfer and t.to_tenant_id = p_to_tenant and t.status = 'sent') then
    raise exception 'lotes: transferência não está em trânsito';
  end if;
  for r in
    select l.id, l.code, l.made_at, l.expires_at, l.storage, l.responsible_name, -sum(lm.qty) as sent
      from public.stock_lot_moves lm
      join public.stock_movements m on m.id = lm.movement_id
      join public.stock_lots l on l.id = lm.lot_id
     where m.reference_type = 'supply_transfer' and m.reference_id = p_transfer
       and m.stock_item_id = p_from_item
     group by l.id
    having -sum(lm.qty) > 0
     order by l.expires_at nulls last, l.made_at
  loop
    exit when v_rest <= 0;
    v_take := least(r.sent, v_rest);
    insert into public.stock_lots
      (tenant_id, stock_item_id, code, source, transfer_id, origin_lot_id, origin_name,
       qty_initial, qty_left, made_at, expires_at, storage, responsible_name)
    values
      (p_to_tenant, p_to_item, r.code, 'transfer', p_transfer, r.id, p_from_name,
       v_take, v_take, r.made_at, r.expires_at, r.storage, r.responsible_name)
    returning id into v_lot;
    insert into public.stock_lot_moves (tenant_id, lot_id, movement_id, qty)
    values (p_to_tenant, v_lot, p_movement, v_take);
    v_rest := v_rest - v_take;
  end loop;
end;
$$;

create or replace function app.tg_supply_transfer_transition()
returns trigger language plpgsql
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  r record;
  v_total numeric(14,4) := 0;
  v_to_item uuid;
  v_cat uuid;
  v_direct boolean;
  v_op uuid;
  v_recv numeric(14,4);
  v_recv_total numeric(14,4) := 0;
  v_mov uuid;
begin
  if tg_op <> 'UPDATE' then return new; end if;

  -- Campos estruturais são imutáveis fora do rascunho
  if old.status <> 'draft' then
    new.central_tenant_id := old.central_tenant_id;
    new.from_tenant_id    := old.from_tenant_id;
    new.to_tenant_id      := old.to_tenant_id;
    new.code              := old.code;
    new.request_id        := old.request_id;
    new.total_value       := old.total_value;
    new.delivery_date     := old.delivery_date;
  end if;

  if new.status = old.status then
    if old.status <> 'draft' then
      -- fora do draft, só o receive (mesma transação) mexe — bloqueia edição solta
      if new.direct_to_kitchen <> old.direct_to_kitchen
         or coalesce(new.receive_operation_id::text,'') <> coalesce(old.receive_operation_id::text,'')
         or coalesce(new.notes,'') <> coalesce(old.notes,'')
         or coalesce(new.divergence_notes,'') <> coalesce(old.divergence_notes,'')
         or new.received_value   is distinct from old.received_value
         or new.divergence_value is distinct from old.divergence_value then
        raise exception 'transferência % não pode mais ser editada', old.status;
      end if;
    end if;
    return new;
  end if;

  -- ===== draft → sent (remetente): guard de saldo + baixa + snapshots =====
  if old.status = 'draft' and new.status = 'sent' then
    if not app.supply_can_write(old.from_tenant_id) then
      raise exception 'sem permissão para enviar (módulo Distribuição do remetente)';
    end if;
    if not exists (select 1 from public.supply_transfer_items where transfer_id = new.id and qty > 0) then
      raise exception 'separe pelo menos um item antes de enviar';
    end if;
    for r in
      select ti.id, ti.from_item_id, ti.qty, ti.display_name, ti.lot_id,
             si.current_qty, si.unit_cost
        from public.supply_transfer_items ti
        left join public.stock_items si on si.id = ti.from_item_id
       where ti.transfer_id = new.id and ti.qty > 0
    loop
      if r.from_item_id is null then
        raise exception 'item "%" sem vínculo com o estoque do remetente', r.display_name;
      end if;
      if r.current_qty < r.qty then
        raise exception 'Saldo insuficiente de "%" (disponível %, necessário %)',
          r.display_name, r.current_qty, r.qty;
      end if;
      update public.supply_transfer_items
         set unit_cost = round(coalesce(r.unit_cost, 0), 4)
       where id = r.id;
      v_total := v_total + round(r.qty * coalesce(r.unit_cost, 0), 4);

      insert into public.stock_movements
        (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by, lot_id)
      values
        (old.from_tenant_id, r.from_item_id, 'out', -r.qty, round(coalesce(r.unit_cost,0),4),
         'Transferência ' || coalesce(new.code, new.id::text) || ' → ' || coalesce(new.to_name,'—'),
         'supply_transfer', new.id, coalesce(new.sent_by, auth.uid()), r.lot_id);
    end loop;
    new.total_value := v_total;
    if new.sent_at is null then new.sent_at := now(); end if;
    if new.sent_by is null then new.sent_by := auth.uid(); end if;
    return new;
  end if;

  -- ===== sent → received (destinatário): confere, dá entrada, ledger, finance =====
  if old.status = 'sent' and new.status = 'received' then
    if not app.supply_can_write(old.to_tenant_id) then
      raise exception 'sem permissão para receber (módulo Distribuição do destinatário)';
    end if;

    for r in
      select ti.id, ti.from_item_id, ti.to_item_id, ti.display_name, ti.item_kind,
             ti.category_name, ti.qty, ti.unit, ti.unit_cost, ti.portion_qty, ti.portion_unit,
             ti.direct_to_kitchen, ti.receive_operation_id, ti.received_qty
        from public.supply_transfer_items ti
       where ti.transfer_id = new.id
    loop
      -- Quantidade conferida pelo destinatário (null = não conferiu → assume o enviado)
      v_recv := coalesce(r.received_qty, r.qty);
      v_recv_total := v_recv_total + round(v_recv * r.unit_cost, 4);

      -- Item que não chegou não gera movimento nem cria insumo no destino —
      -- só entra na divergência.
      if v_recv <= 0 then
        continue;
      end if;

      -- Direto na cozinha é por item; o flag da transferência é o fallback
      -- (linhas gravadas antes de 20260811120000).
      v_direct := coalesce(r.direct_to_kitchen, false) or coalesce(new.direct_to_kitchen, false);
      v_op     := coalesce(r.receive_operation_id, new.receive_operation_id);
      if v_direct then
        if v_op is null then
          raise exception 'escolha a operação de "%" para entregar direto na cozinha', r.display_name;
        end if;
        if not exists (select 1 from public.operations o
                        where o.id = v_op and o.tenant_id = old.to_tenant_id) then
          raise exception 'operação de "%" não pertence ao tenant destinatário', r.display_name;
        end if;
      end if;

      -- 1) link memorizado (catálogo de abastecimento ou recebimento anterior)
      v_to_item := null;
      select l.to_item_id into v_to_item
        from public.supply_item_links l
        join public.stock_items si on si.id = l.to_item_id and si.is_active
       where l.central_tenant_id = old.central_tenant_id
         and l.from_item_id = r.from_item_id
         and l.to_tenant_id = old.to_tenant_id;

      -- 2) match por nome+unidade no destino
      if v_to_item is null then
        select si.id into v_to_item
          from public.stock_items si
         where si.tenant_id = old.to_tenant_id
           and si.is_active
           and lower(trim(si.name)) = lower(trim(r.display_name))
           and si.unit = r.unit
         order by si.created_at limit 1;
      end if;

      -- 3) cria o item no destino (categoria mapeada por nome quando existir)
      if v_to_item is null then
        v_cat := null;
        if r.category_name is not null then
          select id into v_cat from public.stock_categories
           where tenant_id = old.to_tenant_id
             and lower(trim(name)) = lower(trim(r.category_name))
           limit 1;
        end if;
        insert into public.stock_items
          (tenant_id, name, unit, unit_cost, current_qty, item_kind, portion_qty, portion_unit, category_id)
        values
          (old.to_tenant_id, r.display_name, r.unit, r.unit_cost, 0,
           coalesce(r.item_kind,'raw'), r.portion_qty, r.portion_unit, v_cat)
        returning id into v_to_item;
      end if;

      -- memoriza o mapeamento p/ próximas transferências
      if r.from_item_id is not null then
        insert into public.supply_item_links (central_tenant_id, from_item_id, to_tenant_id, to_item_id)
        values (old.central_tenant_id, r.from_item_id, old.to_tenant_id, v_to_item)
        on conflict (central_tenant_id, from_item_id, to_tenant_id)
          do update set to_item_id = excluded.to_item_id, updated_at = now();
      end if;

      update public.supply_transfer_items set to_item_id = v_to_item where id = r.id;

      insert into public.stock_movements
        (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
      values
        (old.to_tenant_id, v_to_item, 'in', v_recv, r.unit_cost,
         'Transferência ' || coalesce(old.code, new.id::text) || ' · ' || coalesce(old.from_name,'—'),
         'supply_transfer', new.id, coalesce(new.received_by, auth.uid()))
      returning id into v_mov;

      -- o lote e a validade chegam junto com a mercadoria
      perform app.carry_transfer_lots(new.id, r.from_item_id, old.to_tenant_id, v_to_item,
                                      v_mov, v_recv, old.from_name);

      -- direto na cozinha: saída imediata que COMPÕE o CMV da operação do item
      if v_direct then
        insert into public.stock_movements
          (tenant_id, stock_item_id, operation_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
        values
          (old.to_tenant_id, v_to_item, v_op, 'out', -v_recv, r.unit_cost,
           'Transferência ' || coalesce(old.code, new.id::text) || ' · direto na cozinha',
           'supply_transfer_kitchen', new.id, coalesce(new.received_by, auth.uid()));
      end if;

      -- memoriza a escolha p/ o próximo recebimento deste item
      update public.stock_items
         set auto_direct_kitchen         = v_direct,
             direct_kitchen_operation_id = coalesce(v_op, direct_kitchen_operation_id)
       where id = v_to_item;
    end loop;

    new.received_value   := v_recv_total;
    new.divergence_value := round(v_recv_total - coalesce(old.total_value, 0), 4);

    -- Ledger de Gastos e financeiro cobram o que CHEGOU, não o que foi enviado.
    -- A diferença é perda de quem enviou (o estoque dele já saiu no envio) e
    -- fica visível na aba Divergências dos dois lados.
    if v_recv_total <> 0 then
      if old.from_tenant_id = old.central_tenant_id then
        insert into public.supply_ledger_entries (central_tenant_id, tenant_id, delta, kind, transfer_id, created_by)
        values (old.central_tenant_id, old.to_tenant_id, v_recv_total, 'transfer_in', new.id, auth.uid());
      elsif old.to_tenant_id = old.central_tenant_id then
        insert into public.supply_ledger_entries (central_tenant_id, tenant_id, delta, kind, transfer_id, created_by)
        values (old.central_tenant_id, old.from_tenant_id, -v_recv_total, 'transfer_out', new.id, auth.uid());
      else
        insert into public.supply_ledger_entries (central_tenant_id, tenant_id, delta, kind, transfer_id, created_by)
        values (old.central_tenant_id, old.from_tenant_id, -v_recv_total, 'transfer_out', new.id, auth.uid()),
               (old.central_tenant_id, old.to_tenant_id,    v_recv_total, 'transfer_in',  new.id, auth.uid());
      end if;

      -- Financeiro (CMV real = EI + Compras − EF dos dois lados)
      perform app.supply_finance_entry(old.to_tenant_id,  v_recv_total,
        'Transferência ' || coalesce(old.code,'') || ' · recebida de ' || coalesce(old.from_name,'—'), new.id);
      perform app.supply_finance_entry(old.from_tenant_id, -v_recv_total,
        'Transferência ' || coalesce(old.code,'') || ' · enviada para ' || coalesce(old.to_name,'—'), new.id);
    end if;

    -- Solicitação vinculada vira 'fulfilled'
    if old.request_id is not null then
      perform set_config('app.supply_receive', '1', true);
      update public.supply_requests
         set status = 'fulfilled', responded_at = coalesce(responded_at, now())
       where id = old.request_id and status in ('pending','approved');
      perform set_config('app.supply_receive', '0', true);
    end if;

    if new.received_at is null then new.received_at := now(); end if;
    if new.received_by is null then new.received_by := auth.uid(); end if;
    return new;
  end if;

  -- ===== cancelamento =====
  if new.status = 'cancelled' and old.status in ('draft','sent') then
    if not app.supply_can_write(old.from_tenant_id) then
      raise exception 'só o remetente pode cancelar a transferência';
    end if;
    if old.status = 'sent' then
      for r in
        select from_item_id, qty
          from public.supply_transfer_items where transfer_id = new.id and qty > 0
      loop
        insert into public.stock_movements
          (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
        values
          (old.from_tenant_id, r.from_item_id, 'in', r.qty, null,
           'Cancelamento transferência ' || coalesce(old.code, new.id::text),
           'supply_transfer', new.id, auth.uid());
      end loop;
    end if;
    return new;
  end if;

  raise exception 'Transição de status inválida: % → %', old.status, new.status;
end;
$$;

-- O que a unidade pode pedir, com tudo que a sugestão precisa: saldo, mínimo,
-- consumo de 30 dias, o que está a caminho e o que já foi pedido.
create or replace function public.supply_order_lines(p_central uuid, p_unit uuid)
returns table (
  unit_item_id uuid, central_item_id uuid, name text, unit text, item_kind text,
  category_name text, current_qty numeric, reorder_point numeric, max_qty numeric,
  usage30d numeric, in_transit_qty numeric, ordered_qty numeric, unit_cost numeric
) language plpgsql stable
security definer
set search_path = 'app','public','pg_temp'
as $$
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'não autenticado';
  end if;
  if not (app.supply_can_write(p_unit) or app.supply_can_write(p_central)) then
    raise exception 'sem permissão no tenant';
  end if;
  if not app.supply_unit_ok(p_central, p_unit) then
    raise exception 'unidade não participa (ativa) da rede desta central';
  end if;
  return query
    select ui.id, ci.id, ui.name::text, ui.unit::text, ui.item_kind::text, sc.name::text,
      ui.current_qty, ui.reorder_point, ui.max_qty,
      coalesce((select sum(abs(m.qty)) from public.stock_movements m
                 where m.stock_item_id = ui.id and m.kind = 'out'
                   and m.performed_at >= now() - interval '30 days'), 0),
      coalesce((select sum(ti.qty) from public.supply_transfer_items ti
                  join public.supply_transfers st on st.id = ti.transfer_id
                 where st.status = 'sent' and st.central_tenant_id = p_central
                   and st.to_tenant_id = p_unit and ti.from_item_id = ci.id), 0),
      coalesce((select sum(ri.qty) from public.supply_request_items ri
                  join public.supply_requests sr on sr.id = ri.request_id
                 where sr.status in ('pending','approved') and sr.central_tenant_id = p_central
                   and sr.requester_tenant_id = p_unit and sr.supplier_tenant_id = p_central
                   and ri.supplier_item_id = ci.id
                   and not exists (select 1 from public.supply_transfers st
                                    where st.request_id = sr.id and st.status in ('sent','received'))), 0),
      ci.unit_cost
    from public.supply_item_links l
    join public.stock_items ui on ui.id = l.to_item_id and ui.is_active
    join public.stock_items ci on ci.id = l.from_item_id and ci.is_active
    left join public.stock_categories sc on sc.id = ui.category_id
   where l.central_tenant_id = p_central and l.to_tenant_id = p_unit and l.is_assortment
   order by ui.name;
end;
$$;

-- ---------- 6. Módulo único -------------------------------------------
-- 'supply' e 'transformed' continuam nas listas até o front novo ir ao ar.
create or replace function app.role_default_modules(p_role app.member_role)
returns text[] language sql immutable
set search_path = 'app','public','pg_temp'
as $$
  SELECT CASE p_role
    WHEN 'owner'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos','loyalty','pdv']
    WHEN 'admin'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos','loyalty','pdv']
    WHEN 'manager'    THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','production','supply','distribution','staff','boletos','loyalty','pdv']
    WHEN 'kitchen'    THEN ARRAY['dashboard','stock','requests','recipes','production']
    WHEN 'stock'      THEN ARRAY['dashboard','stock','requests','purchases','production','supply','distribution','boletos']
    WHEN 'accountant' THEN ARRAY['dashboard','revenue','cmv','finance','dre','boletos']
    WHEN 'viewer'     THEN ARRAY['dashboard']
    ELSE ARRAY['dashboard']
  END;
$$;
update public.tenant_members set modules = array_append(modules, 'distribution')
 where 'supply' = any(modules) and not ('distribution' = any(modules));
update public.tenant_members set modules = array_append(modules, 'production')
 where 'transformed' = any(modules) and not ('production' = any(modules));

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

REVOKE EXECUTE ON FUNCTION public.supply_set_delivery(uuid, uuid, int[], int, text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.supply_set_delivery(uuid, uuid, int[], int, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.supply_order_lines(uuid, uuid) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.supply_order_lines(uuid, uuid) TO authenticated, service_role;

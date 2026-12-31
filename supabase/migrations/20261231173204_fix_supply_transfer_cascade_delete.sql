-- Desfazer a separação falhava com "transferência não encontrada": ao apagar a carga, os itens saem em
-- cascata e, nessa hora, a carga já não existe. Mesmo caso de fix_production_cascade_delete.
-- Só rascunho chega aqui: tg_block_supply_transfer_delete barra o resto antes.
create or replace function app.tg_supply_transfer_item_check()
returns trigger
language plpgsql
security definer
set search_path = 'app','public','pg_temp'
as $$
declare
  v_tr record;
  v_item record;
begin
  select from_tenant_id, status into v_tr
    from public.supply_transfers where id = coalesce(new.transfer_id, old.transfer_id);
  if tg_op = 'DELETE' and v_tr is null then
    return old;
  end if;
  if v_tr is null then
    raise exception 'supply_transfer_items: transferência não encontrada';
  end if;

  if tg_op = 'DELETE' then
    if v_tr.status not in ('draft','cancelled') then
      raise exception 'itens só podem ser removidos com a transferência em rascunho';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' and v_tr.status <> 'draft' then
    raise exception 'itens só podem ser adicionados com a transferência em rascunho';
  end if;
  if tg_op = 'UPDATE' and v_tr.status not in ('draft','sent') then
    raise exception 'itens de transferência % não podem ser alterados', v_tr.status;
  end if;

  if new.from_item_id is not null then
    select tenant_id, name, unit, unit_cost, item_kind, portion_qty, portion_unit, category_id
      into v_item from public.stock_items where id = new.from_item_id;
    if v_item is null or v_item.tenant_id <> v_tr.from_tenant_id then
      raise exception 'item % não pertence ao tenant remetente', new.from_item_id;
    end if;
    -- Snapshots (sempre re-derivados do item do remetente)
    if new.display_name is null or new.display_name = '' then new.display_name := v_item.name; end if;
    new.unit         := coalesce(new.unit, v_item.unit);
    new.item_kind    := coalesce(v_item.item_kind, 'raw');
    new.portion_qty  := v_item.portion_qty;
    new.portion_unit := v_item.portion_unit;
    select name into new.category_name from public.stock_categories where id = v_item.category_id;
  end if;
  return new;
end;
$$;

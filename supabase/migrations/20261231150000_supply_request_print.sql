-- Pedido de distribuição também sai na impressão automática da central (programa do Windows).
--
-- printed_at: mesma marca de kitchen_requests. Só a edge function `request-printer` escreve.
-- Pedido corrigido pela unidade depois de impresso sai de novo: a tela troca os itens (apaga e grava).
-- O gatilho roda na gravação dos itens, e não no cabeçalho, para nunca imprimir a versão antiga.

alter table public.supply_requests add column if not exists printed_at timestamptz;

create or replace function app.tg_supply_request_reprint()
returns trigger language plpgsql
set search_path = 'app','public','pg_temp'
as $$
begin
  update public.supply_requests r set printed_at = null
   where r.id in (select request_id from new_items)
     and r.status = 'pending' and r.printed_at is not null;
  return null;
end;
$$;

drop trigger if exists tg_supply_request_items_reprint on public.supply_request_items;
create trigger tg_supply_request_items_reprint
  after insert on public.supply_request_items
  referencing new table as new_items
  for each statement execute function app.tg_supply_request_reprint();

grant usage on schema app to authenticated, anon, service_role;
grant execute on function app.tg_supply_request_reprint() to authenticated, service_role;
grant usage on schema public to service_role;
grant all on public.supply_requests, public.supply_request_items to service_role;

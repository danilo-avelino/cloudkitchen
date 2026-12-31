-- Pedidos das unidades aparecem no quadro de Requisições da central sem recarregar a tela.
-- Só entra na publicação do Realtime: quem recebe o aviso continua decidido pela RLS de cada tabela.
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'supply_requests') then
    alter publication supabase_realtime add table public.supply_requests;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'supply_transfers') then
    alter publication supabase_realtime add table public.supply_transfers;
  end if;
end $$;

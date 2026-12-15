-- Leitura de finance_entries restrita a quem enxerga o Financeiro ou a DRE.
--
-- Até aqui a policy de SELECT era app.is_member(tenant_id) (Fase 12): qualquer
-- membro da unidade — inclusive estoque, cozinha e viewer — lia todas as
-- despesas pela API, mesmo sem o módulo na tela. A escrita já seguia
-- app.can_access_module (2026-06-01); a leitura passa a seguir a mesma regra.
--
-- Efeito colateral conhecido: o KPI "Compras do mês" do Dashboard (lê
-- finance_entries) fica sem dados para quem não tem Financeiro/DRE — o front
-- mostra "—" nesse caso. Triggers SECURITY DEFINER (supply_transfers) não são
-- afetados.

DROP POLICY IF EXISTS finance_entries_read ON public.finance_entries;
CREATE POLICY finance_entries_read ON public.finance_entries
  FOR SELECT
  USING (
    app.can_access_module(tenant_id, 'finance')
    OR app.can_access_module(tenant_id, 'dre')
  );

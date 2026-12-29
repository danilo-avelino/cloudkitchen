-- Boletos em lote (bipes de boletos + chaves de NF-e; edge fn bill-batch).
--
-- 1. Correção: a aprovação do fornecedor se perdia em qualquer UPDATE.
--    cnpj_digits é coluna GERADA e ainda é NULL em gatilho BEFORE, então a
--    comparação NEW.cnpj_digits x OLD.cnpj_digits dava "mudou" sempre. Agora
--    compara os dígitos do próprio cnpj.
-- 2. bills.nfe_key: chave da NF-e bipada (a competência é o mês dela, dia 1º;
--    a chave não traz o dia). Uma nota pode ter vários boletos.
-- 3. bill_batch_access: quem pode lançar em lote (Boletos ou Financeiro).

CREATE OR REPLACE FUNCTION app.tg_suppliers_payment_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND regexp_replace(coalesce(NEW.cnpj, ''), '\D', '', 'g') <> regexp_replace(coalesce(OLD.cnpj, ''), '\D', '', 'g')
     AND OLD.payment_approved_at IS NOT NULL
     AND NEW.payment_approved_at IS NOT DISTINCT FROM OLD.payment_approved_at THEN
    NEW.payment_approved_at := NULL;
    NEW.payment_approved_by := NULL;
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.payment_approved_at IS NOT NULL)
  OR (TG_OP = 'UPDATE' AND NEW.payment_approved_at IS DISTINCT FROM OLD.payment_approved_at) THEN
    IF NEW.payment_approved_at IS NOT NULL THEN
      IF NOT (auth.role() = 'service_role' OR app.can_approve_payments(NEW.tenant_id)) THEN
        RAISE EXCEPTION 'Sem permissão para aprovar fornecedor para pagamento' USING ERRCODE = '42501';
      END IF;
      NEW.payment_approved_by := auth.uid();
    ELSE
      NEW.payment_approved_by := NULL;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.payment_approved_by := OLD.payment_approved_by;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE public.bills ADD COLUMN IF NOT EXISTS nfe_key text;

CREATE OR REPLACE FUNCTION public.bill_batch_access(p_tenant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT auth.uid() IS NOT NULL
     AND (app.can_access_module(p_tenant, 'boletos') OR app.can_access_module(p_tenant, 'finance'));
$$;
REVOKE EXECUTE ON FUNCTION public.bill_batch_access(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_batch_access(uuid) TO authenticated;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

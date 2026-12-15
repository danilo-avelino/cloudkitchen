-- Módulo Boletos (contas a pagar a partir do upload de boletos).
--
-- Fluxo (status de public.bills):
--   uploaded          → arquivo/linha recebidos; aguardando leitura (edge fn bill-extract, Haiku)
--   needs_review      → falta dado ou a linha digitável não confere: humano do Financeiro corrige
--   awaiting_supplier → beneficiário (CNPJ) ainda não aprovado para pagamento
--   ready             → despesa criada em finance_entries; aparece em "A pagar"
--   scheduled         → agendado no banco (aprovação final é SEMPRE no app do banco)
--   paid | rejected
--
-- Decisões (usuário, 2026-12-15):
--   • Cadastro automático; só fornecedor NOVO exige aprovação humana.
--   • Aprova fornecedor: dono e quem tem acesso ao Financeiro — nunca usuário-bot.
--   • Pagamento: agente só agenda; aprovação fica no banco (Stone).
--   • Quem envia (módulo `boletos`) só vê os próprios envios; Financeiro vê todos.
--
-- Todas as funções de fluxo são SECURITY INVOKER: valem as RLS de quem chama
-- (front, bot do MCP via SET LOCAL ROLE, ou service_role na edge fn).

-- =====================================================================
-- 1. Módulo `boletos` nos presets por papel (espelha shell.jsx)
-- =====================================================================
CREATE OR REPLACE FUNCTION app.role_default_modules(p_role app.member_role)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT CASE p_role
    WHEN 'owner'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos']
    WHEN 'admin'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos']
    WHEN 'manager'    THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','production','supply','distribution','staff','boletos']
    WHEN 'kitchen'    THEN ARRAY['dashboard','stock','requests','recipes','production']
    WHEN 'stock'      THEN ARRAY['dashboard','stock','requests','purchases','production','supply','boletos']
    WHEN 'accountant' THEN ARRAY['dashboard','revenue','cmv','finance','dre','boletos']
    WHEN 'viewer'     THEN ARRAY['dashboard']
    ELSE ARRAY['dashboard']
  END;
$$;

-- =====================================================================
-- 2. Helpers de permissão
-- =====================================================================
-- Usuário-bot (chave de agente), inclusive de chave revogada.
CREATE OR REPLACE FUNCTION app.is_agent_user(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT EXISTS (SELECT 1 FROM public.agent_api_keys k WHERE k.bot_user_id = p_user);
$$;

-- Pode aprovar fornecedor para pagamento: pessoa (não bot) com acesso ao Financeiro.
-- (owner/admin já passam em can_access_module.)
CREATE OR REPLACE FUNCTION app.can_approve_payments(p_tenant uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT auth.uid() IS NOT NULL
     AND NOT app.is_agent_user(auth.uid())
     AND app.can_access_module(p_tenant, 'finance');
$$;

-- =====================================================================
-- 3. Linha digitável / código de barras (FEBRABAN)
-- =====================================================================
CREATE OR REPLACE FUNCTION app.boleto_mod10(p text)
RETURNS int
LANGUAGE plpgsql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s int := 0; w int := 2; d int; i int;
BEGIN
  FOR i IN REVERSE length(p)..1 LOOP
    d := substr(p, i, 1)::int * w;
    IF d > 9 THEN d := d / 10 + d % 10; END IF;
    s := s + d;
    w := CASE WHEN w = 2 THEN 1 ELSE 2 END;
  END LOOP;
  RETURN (10 - s % 10) % 10;
END;
$$;

-- Soma ponderada 2..9 da direita p/ esquerda; devolve o resto mod 11.
CREATE OR REPLACE FUNCTION app.boleto_mod11_rest(p text)
RETURNS int
LANGUAGE plpgsql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s int := 0; w int := 2; i int;
BEGIN
  FOR i IN REVERSE length(p)..1 LOOP
    s := s + substr(p, i, 1)::int * w;
    w := CASE WHEN w = 9 THEN 2 ELSE w + 1 END;
  END LOOP;
  RETURN s % 11;
END;
$$;

-- Aceita linha digitável (47 boleto bancário / 48 arrecadação) ou código de
-- barras (44). Devolve { valid, kind, barcode, digitable, amount, due_date, error }.
-- amount/due_date são null quando o código não os traz (valor livre, arrecadação).
CREATE OR REPLACE FUNCTION app.boleto_parse(p_input text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE
  d text := regexp_replace(coalesce(p_input, ''), '\D', '', 'g');
  bc text; dig text; kind text; dv int; r int; fator int; due date; amt numeric;
  c1 date; c2 date; i int; blk text; use10 boolean;
BEGIN
  IF length(d) = 47 THEN
    kind := 'bancario';
    IF app.boleto_mod10(substr(d, 1, 9))  <> substr(d, 10, 1)::int
    OR app.boleto_mod10(substr(d, 11, 10)) <> substr(d, 21, 1)::int
    OR app.boleto_mod10(substr(d, 22, 10)) <> substr(d, 32, 1)::int THEN
      RETURN jsonb_build_object('valid', false, 'kind', kind, 'error', 'Dígito verificador de campo da linha digitável não confere');
    END IF;
    bc := substr(d, 1, 4) || substr(d, 33, 1) || substr(d, 34, 14) || substr(d, 5, 5) || substr(d, 11, 10) || substr(d, 22, 10);
  ELSIF length(d) = 48 THEN
    kind := 'arrecadacao';
    IF substr(d, 1, 1) <> '8' THEN
      RETURN jsonb_build_object('valid', false, 'kind', kind, 'error', 'Linha de 48 dígitos deve começar com 8 (arrecadação)');
    END IF;
    use10 := substr(d, 3, 1) IN ('6', '7');
    bc := '';
    FOR i IN 0..3 LOOP
      blk := substr(d, i * 12 + 1, 11);
      IF use10 THEN dv := app.boleto_mod10(blk);
      ELSE r := app.boleto_mod11_rest(blk); dv := CASE WHEN r IN (0, 1) THEN 0 ELSE 11 - r END;
      END IF;
      IF dv <> substr(d, i * 12 + 12, 1)::int THEN
        RETURN jsonb_build_object('valid', false, 'kind', kind, 'error', 'Dígito verificador de bloco não confere');
      END IF;
      bc := bc || blk;
    END LOOP;
  ELSIF length(d) = 44 THEN
    bc := d;
    kind := CASE WHEN substr(d, 1, 1) = '8' THEN 'arrecadacao' ELSE 'bancario' END;
  ELSE
    RETURN jsonb_build_object('valid', false, 'error', 'Esperado 44, 47 ou 48 dígitos (recebido ' || length(d) || ')');
  END IF;

  IF kind = 'bancario' THEN
    r := app.boleto_mod11_rest(substr(bc, 1, 4) || substr(bc, 6, 39));
    dv := 11 - r; IF dv IN (0, 10, 11) THEN dv := 1; END IF;
    IF dv <> substr(bc, 5, 1)::int THEN
      RETURN jsonb_build_object('valid', false, 'kind', kind, 'error', 'Dígito verificador geral não confere');
    END IF;
    fator := substr(bc, 6, 4)::int;
    amt := substr(bc, 10, 10)::numeric / 100;
    IF fator > 0 THEN
      -- Fator reiniciou em 1000 no dia 2025-02-22: escolhe a base mais próxima de hoje.
      c1 := date '1997-10-07' + fator;
      c2 := date '2022-05-29' + fator;
      due := CASE WHEN abs(c1 - current_date) <= abs(c2 - current_date) THEN c1 ELSE c2 END;
    END IF;
    dig := substr(bc, 1, 4) || substr(bc, 20, 5); dig := dig || app.boleto_mod10(dig)::text;
    blk := substr(bc, 25, 10); dig := dig || blk || app.boleto_mod10(blk)::text;
    blk := substr(bc, 35, 10); dig := dig || blk || app.boleto_mod10(blk)::text;
    dig := dig || substr(bc, 5, 1) || substr(bc, 6, 14);
  ELSE
    use10 := substr(bc, 3, 1) IN ('6', '7');
    IF use10 THEN dv := app.boleto_mod10(substr(bc, 1, 3) || substr(bc, 5, 40));
    ELSE r := app.boleto_mod11_rest(substr(bc, 1, 3) || substr(bc, 5, 40)); dv := CASE WHEN r IN (0, 1) THEN 0 ELSE 11 - r END;
    END IF;
    IF dv <> substr(bc, 4, 1)::int THEN
      RETURN jsonb_build_object('valid', false, 'kind', kind, 'error', 'Dígito verificador geral não confere');
    END IF;
    IF substr(bc, 3, 1) IN ('6', '8') THEN amt := substr(bc, 5, 11)::numeric / 100; END IF;
    dig := '';
    FOR i IN 0..3 LOOP
      blk := substr(bc, i * 11 + 1, 11);
      IF use10 THEN dv := app.boleto_mod10(blk);
      ELSE r := app.boleto_mod11_rest(blk); dv := CASE WHEN r IN (0, 1) THEN 0 ELSE 11 - r END;
      END IF;
      dig := dig || blk || dv::text;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'valid', true, 'kind', kind, 'barcode', bc, 'digitable', dig,
    'amount', CASE WHEN amt > 0 THEN amt END, 'due_date', due);
END;
$$;

-- =====================================================================
-- 4. Fornecedores: aprovação para pagamento + subcategoria padrão
-- =====================================================================
ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS payment_approved_at    timestamptz,
  ADD COLUMN IF NOT EXISTS payment_approved_by    uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS default_subcategory_id uuid REFERENCES public.dre_subcategories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cnpj_digits            text GENERATED ALWAYS AS (nullif(regexp_replace(coalesce(cnpj, ''), '\D', '', 'g'), '')) STORED;
CREATE INDEX IF NOT EXISTS suppliers_tenant_cnpj_idx ON public.suppliers (tenant_id, cnpj_digits);

-- Só quem pode aprovar mexe em payment_approved_*; o "por quem" é sempre auth.uid().
-- Trocar o CNPJ de um fornecedor aprovado derruba a aprovação.
CREATE OR REPLACE FUNCTION app.tg_suppliers_payment_approval()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.cnpj_digits IS DISTINCT FROM OLD.cnpj_digits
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

DROP TRIGGER IF EXISTS tg_suppliers_payment_approval ON public.suppliers;
CREATE TRIGGER tg_suppliers_payment_approval
  BEFORE INSERT OR UPDATE ON public.suppliers
  FOR EACH ROW EXECUTE FUNCTION app.tg_suppliers_payment_approval();

-- =====================================================================
-- 5. Tabela bills
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.bills (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  uploaded_by        uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id),
  uploaded_via       text NOT NULL DEFAULT 'app' CHECK (uploaded_via IN ('app', 'agent')),
  file_path          text,
  file_name          text,
  mime_type          text,
  status             text NOT NULL DEFAULT 'uploaded'
                     CHECK (status IN ('uploaded','needs_review','awaiting_supplier','ready','scheduled','paid','rejected')),
  status_reason      text,
  digitable_line     text,
  barcode            text,
  amount             numeric(14,2),
  due_date           date,
  competence_date    date,
  issue_date         date,
  beneficiary_name   text,
  beneficiary_cnpj   text,
  description        text,
  subcategory_id     uuid REFERENCES public.dre_subcategories(id) ON DELETE SET NULL,
  supplier_id        uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  extraction         jsonb,
  extracted_at       timestamptz,
  extraction_error   text,
  finance_entry_id   uuid REFERENCES public.finance_entries(id) ON DELETE SET NULL,
  payment_provider   text,
  payment_external_id text,
  scheduled_for      date,
  paid_at            timestamptz,
  reviewed_by        uuid REFERENCES auth.users(id),
  reviewed_at        timestamptz,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (file_path IS NOT NULL OR digitable_line IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS bills_tenant_status_idx ON public.bills (tenant_id, status, due_date);
CREATE INDEX IF NOT EXISTS bills_uploader_idx      ON public.bills (uploaded_by, created_at DESC);
CREATE INDEX IF NOT EXISTS bills_supplier_idx      ON public.bills (supplier_id);
-- Mesmo boleto não entra duas vezes (recusados não contam).
CREATE UNIQUE INDEX IF NOT EXISTS bills_tenant_barcode_uq
  ON public.bills (tenant_id, barcode) WHERE barcode IS NOT NULL AND status <> 'rejected';

DROP TRIGGER IF EXISTS tg_bills_updated_at ON public.bills;
CREATE TRIGGER tg_bills_updated_at
  BEFORE UPDATE ON public.bills
  FOR EACH ROW EXECUTE FUNCTION app.tg_set_updated_at();

ALTER TABLE public.bills ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bills_select ON public.bills;
CREATE POLICY bills_select ON public.bills FOR SELECT
  USING (uploaded_by = auth.uid() OR app.can_access_module(tenant_id, 'finance'));

-- Envio: quem tem Boletos ou Financeiro; sempre em nome próprio e no início do fluxo.
DROP POLICY IF EXISTS bills_insert ON public.bills;
CREATE POLICY bills_insert ON public.bills FOR INSERT
  WITH CHECK (
    uploaded_by = auth.uid()
    AND status = 'uploaded'
    AND finance_entry_id IS NULL
    AND (app.can_access_module(tenant_id, 'boletos') OR app.can_access_module(tenant_id, 'finance'))
  );

DROP POLICY IF EXISTS bills_update ON public.bills;
CREATE POLICY bills_update ON public.bills FOR UPDATE
  USING (app.can_access_module(tenant_id, 'finance'))
  WITH CHECK (app.can_access_module(tenant_id, 'finance'));

-- Quem enviou pode apagar o próprio envio enquanto ninguém mexeu.
DROP POLICY IF EXISTS bills_delete ON public.bills;
CREATE POLICY bills_delete ON public.bills FOR DELETE
  USING (
    app.can_access_module(tenant_id, 'finance')
    OR (uploaded_by = auth.uid() AND status IN ('uploaded', 'needs_review'))
  );

-- =====================================================================
-- 5b. Helpers DEFINER do motor (fornecedor exige módulo Estoque na RLS;
--     quem cadastra boleto pelo Financeiro nem sempre tem). Não aprovam nada:
--     o fornecedor nasce SEM payment_approved_at.
-- =====================================================================
CREATE OR REPLACE FUNCTION app.bill_create_supplier(p_tenant uuid, p_cnpj text, p_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_name text; v_id uuid;
BEGIN
  IF NOT (auth.role() = 'service_role'
          OR app.can_access_module(p_tenant, 'finance')
          OR app.can_access_module(p_tenant, 'boletos')) THEN
    RAISE EXCEPTION 'Sem permissão' USING ERRCODE = '42501';
  END IF;
  IF p_cnpj IS NULL OR p_cnpj !~ '^\d{11}$|^\d{14}$' THEN
    RAISE EXCEPTION 'CNPJ/CPF inválido: %', p_cnpj;
  END IF;
  v_name := coalesce(nullif(trim(p_name), ''), 'CNPJ ' || p_cnpj);
  IF EXISTS (SELECT 1 FROM public.suppliers WHERE tenant_id = p_tenant AND name = v_name) THEN
    v_name := v_name || ' (' || p_cnpj || ')';
  END IF;
  INSERT INTO public.suppliers (tenant_id, name, legal_name, cnpj, notes)
  VALUES (p_tenant, v_name, nullif(trim(p_name), ''), p_cnpj, 'Criado automaticamente a partir de boleto')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Primeira categoria usada vira o padrão do fornecedor (próximos boletos já saem prontos).
CREATE OR REPLACE FUNCTION app.bill_learn_subcategory(p_supplier uuid, p_sub uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  UPDATE public.suppliers s SET default_subcategory_id = p_sub
   WHERE s.id = p_supplier AND s.default_subcategory_id IS NULL
     AND (auth.role() = 'service_role' OR app.can_access_module(s.tenant_id, 'finance'));
$$;

-- Despesa marcada como paga/agendada direto no Financeiro reflete no boleto.
CREATE OR REPLACE FUNCTION app.tg_finance_entries_sync_bill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    UPDATE public.bills b SET
      status = CASE NEW.status WHEN 'paid' THEN 'paid' WHEN 'scheduled' THEN 'scheduled' ELSE 'ready' END,
      paid_at = CASE WHEN NEW.status = 'paid' THEN coalesce(b.paid_at, coalesce(NEW.payment_date::timestamptz, now())) END,
      scheduled_for = CASE WHEN NEW.status = 'scheduled' THEN coalesce(NEW.payment_date, b.due_date) END
     WHERE b.finance_entry_id = NEW.id
       AND b.status IN ('ready', 'scheduled', 'paid')
       AND b.status IS DISTINCT FROM (CASE NEW.status WHEN 'paid' THEN 'paid' WHEN 'scheduled' THEN 'scheduled' ELSE 'ready' END);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tg_finance_entries_sync_bill ON public.finance_entries;
CREATE TRIGGER tg_finance_entries_sync_bill
  AFTER UPDATE OF status ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_entries_sync_bill();

-- Despesa apagada no Financeiro: boleto volta para revisão.
CREATE OR REPLACE FUNCTION app.tg_finance_entries_unlink_bill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  UPDATE public.bills SET status = 'needs_review', finance_entry_id = NULL,
         status_reason = 'Despesa excluída no Financeiro'
   WHERE finance_entry_id = OLD.id AND status IN ('ready', 'scheduled');
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS tg_finance_entries_unlink_bill ON public.finance_entries;
CREATE TRIGGER tg_finance_entries_unlink_bill
  BEFORE DELETE ON public.finance_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_entries_unlink_bill();

-- =====================================================================
-- 6. Motor do fluxo: app.bill_advance (INVOKER)
-- =====================================================================
-- Normaliza a linha digitável, resolve/cria o fornecedor pelo CNPJ e, quando
-- tudo confere, cria a despesa (finance_entries) e põe o boleto em "ready".
-- Só avança boletos em uploaded/needs_review/awaiting_supplier.
CREATE OR REPLACE FUNCTION public.bill_advance(p_bill uuid)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE
  b public.bills;
  s public.suppliers;
  pr jsonb;
  v_cnpj text;
  v_entry uuid;
  v_sid uuid;
  v_missing text[] := '{}';
BEGIN
  SELECT * INTO b FROM public.bills WHERE id = p_bill FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Boleto não encontrado'; END IF;
  IF b.status NOT IN ('uploaded', 'needs_review', 'awaiting_supplier') THEN RETURN b; END IF;
  IF b.status = 'uploaded' AND b.extracted_at IS NULL AND b.file_path IS NOT NULL THEN RETURN b; END IF;

  -- Linha digitável: valida e completa valor/vencimento quando o código traz.
  IF b.digitable_line IS NOT NULL OR b.barcode IS NOT NULL THEN
    pr := app.boleto_parse(coalesce(b.digitable_line, b.barcode));
    IF (pr->>'valid')::boolean THEN
      b.barcode := pr->>'barcode';
      b.digitable_line := pr->>'digitable';
      IF pr->>'amount' IS NOT NULL THEN
        IF b.amount IS NOT NULL AND b.amount <> (pr->>'amount')::numeric THEN
          v_missing := v_missing || format('valor lido (%s) difere do código (%s)', b.amount, pr->>'amount');
        END IF;
        b.amount := (pr->>'amount')::numeric;
      END IF;
      IF pr->>'due_date' IS NOT NULL THEN
        IF b.due_date IS NOT NULL AND b.due_date <> (pr->>'due_date')::date THEN
          v_missing := v_missing || format('vencimento lido (%s) difere do código (%s)', to_char(b.due_date, 'DD/MM/YYYY'), to_char((pr->>'due_date')::date, 'DD/MM/YYYY'));
        END IF;
        b.due_date := (pr->>'due_date')::date;
      END IF;
    ELSE
      v_missing := v_missing || ('linha digitável inválida: ' || (pr->>'error'));
    END IF;
  ELSE
    v_missing := v_missing || 'linha digitável'::text;
  END IF;

  IF EXISTS (SELECT 1 FROM public.bills o
              WHERE o.tenant_id = b.tenant_id AND o.barcode = b.barcode
                AND o.id <> b.id AND o.status <> 'rejected') THEN
    b.status := 'rejected';
    b.status_reason := 'Boleto duplicado (mesmo código de barras já enviado)';
    b.barcode := NULL;
    UPDATE public.bills SET status = b.status, status_reason = b.status_reason, barcode = NULL,
           digitable_line = b.digitable_line WHERE id = b.id RETURNING * INTO b;
    RETURN b;
  END IF;

  IF b.amount IS NULL OR b.amount <= 0 THEN v_missing := v_missing || 'valor'::text; END IF;
  IF b.due_date IS NULL THEN v_missing := v_missing || 'vencimento'::text; END IF;
  b.competence_date := coalesce(b.competence_date, b.issue_date, b.due_date);

  -- Fornecedor: SEMPRE pelo CNPJ (nunca por nome — evita boleto falso com nome conhecido).
  v_cnpj := nullif(regexp_replace(coalesce(b.beneficiary_cnpj, ''), '\D', '', 'g'), '');
  IF v_cnpj IS NOT NULL AND v_cnpj !~ '^\d{11}$|^\d{14}$' THEN
    v_missing := v_missing || ('CNPJ/CPF do beneficiário inválido: ' || v_cnpj);
    v_cnpj := NULL;
  END IF;
  IF b.supplier_id IS NULL AND v_cnpj IS NOT NULL THEN
    SELECT * INTO s FROM public.suppliers
     WHERE tenant_id = b.tenant_id AND cnpj_digits = v_cnpj
     ORDER BY (payment_approved_at IS NOT NULL) DESC, created_at
     LIMIT 1;
    IF NOT FOUND THEN
      v_sid := app.bill_create_supplier(b.tenant_id, v_cnpj, b.beneficiary_name);
      SELECT * INTO s FROM public.suppliers WHERE id = v_sid;
    END IF;
    b.supplier_id := s.id;
  ELSIF b.supplier_id IS NOT NULL THEN
    SELECT * INTO s FROM public.suppliers WHERE id = b.supplier_id;
    IF NOT FOUND OR s.tenant_id <> b.tenant_id THEN RAISE EXCEPTION 'Fornecedor de outra unidade'; END IF;
  END IF;
  IF b.supplier_id IS NULL THEN v_missing := v_missing || 'CNPJ do beneficiário'::text; END IF;

  b.subcategory_id := coalesce(b.subcategory_id, s.default_subcategory_id);
  IF b.subcategory_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.dre_subcategories WHERE id = b.subcategory_id AND tenant_id = b.tenant_id) THEN
    RAISE EXCEPTION 'Categoria da DRE de outra unidade';
  END IF;
  IF b.subcategory_id IS NULL THEN
    v_missing := v_missing || 'categoria da DRE'::text;
  ELSIF EXISTS (SELECT 1 FROM public.dre_subcategories WHERE id = b.subcategory_id AND autofeed IS NOT NULL) THEN
    v_missing := v_missing || 'categoria da DRE é automática (escolha outra)'::text;
  END IF;

  IF array_length(v_missing, 1) > 0 THEN
    b.status := 'needs_review';
    b.status_reason := 'Revisar: ' || array_to_string(v_missing, '; ');
  ELSIF s.payment_approved_at IS NULL THEN
    b.status := 'awaiting_supplier';
    b.status_reason := 'Fornecedor novo aguardando aprovação: ' || s.name;
  ELSE
    INSERT INTO public.finance_entries
      (tenant_id, subcategory_id, description, value, competence_date, payment_date, status, auto_source, auto_source_id, notes)
    VALUES
      (b.tenant_id, b.subcategory_id,
       coalesce(nullif(trim(b.description), ''), 'Boleto ' || s.name),
       b.amount, b.competence_date, b.due_date, 'pending', NULL, NULL,
       'Boleto ' || b.digitable_line)
    RETURNING id INTO v_entry;
    b.finance_entry_id := v_entry;
    b.status := 'ready';
    b.status_reason := NULL;
    PERFORM app.bill_learn_subcategory(s.id, b.subcategory_id);
  END IF;

  UPDATE public.bills SET
    status = b.status, status_reason = b.status_reason,
    digitable_line = b.digitable_line, barcode = b.barcode,
    amount = b.amount, due_date = b.due_date, competence_date = b.competence_date,
    supplier_id = b.supplier_id, subcategory_id = b.subcategory_id,
    finance_entry_id = b.finance_entry_id
  WHERE id = b.id
  RETURNING * INTO b;
  RETURN b;
END;
$$;

-- =====================================================================
-- 7. RPCs (INVOKER) usados pelo front e pelo MCP
-- =====================================================================
-- Revisão humana/agente: grava os campos enviados e roda o motor.
CREATE OR REPLACE FUNCTION public.bill_review(p_bill uuid, p_fields jsonb)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE b public.bills;
BEGIN
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  SELECT * INTO b FROM public.bills WHERE id = p_bill;
  IF NOT FOUND THEN RAISE EXCEPTION 'Boleto não encontrado'; END IF;
  IF b.status NOT IN ('uploaded', 'needs_review', 'awaiting_supplier') THEN
    RAISE EXCEPTION 'Boleto já cadastrado (status %): altere pela despesa no Financeiro', b.status;
  END IF;
  UPDATE public.bills SET
    digitable_line   = CASE WHEN p_fields ? 'digitable_line'   THEN nullif(p_fields->>'digitable_line', '') ELSE digitable_line END,
    barcode          = CASE WHEN p_fields ? 'digitable_line'   THEN NULL ELSE barcode END,
    amount           = CASE WHEN p_fields ? 'amount'           THEN (nullif(p_fields->>'amount', ''))::numeric ELSE amount END,
    due_date         = CASE WHEN p_fields ? 'due_date'         THEN (nullif(p_fields->>'due_date', ''))::date ELSE due_date END,
    competence_date  = CASE WHEN p_fields ? 'competence_date'  THEN (nullif(p_fields->>'competence_date', ''))::date ELSE competence_date END,
    beneficiary_name = CASE WHEN p_fields ? 'beneficiary_name' THEN nullif(p_fields->>'beneficiary_name', '') ELSE beneficiary_name END,
    beneficiary_cnpj = CASE WHEN p_fields ? 'beneficiary_cnpj' THEN nullif(p_fields->>'beneficiary_cnpj', '') ELSE beneficiary_cnpj END,
    supplier_id      = CASE WHEN p_fields ? 'beneficiary_cnpj' OR p_fields ? 'supplier_id'
                            THEN (nullif(p_fields->>'supplier_id', ''))::uuid ELSE supplier_id END,
    subcategory_id   = CASE WHEN p_fields ? 'subcategory_id'   THEN (nullif(p_fields->>'subcategory_id', ''))::uuid ELSE subcategory_id END,
    description      = CASE WHEN p_fields ? 'description'      THEN nullif(p_fields->>'description', '') ELSE description END,
    notes            = CASE WHEN p_fields ? 'notes'            THEN nullif(p_fields->>'notes', '') ELSE notes END,
    status           = CASE WHEN status = 'uploaded' THEN 'needs_review' ELSE status END,
    reviewed_by      = auth.uid(),
    reviewed_at      = now()
  WHERE id = p_bill;
  -- Revisão manual libera o motor mesmo sem leitura automática.
  UPDATE public.bills SET extracted_at = coalesce(extracted_at, now()) WHERE id = p_bill;
  RETURN public.bill_advance(p_bill);
END;
$$;

-- Aprova (ou desaprova) fornecedor para pagamento e libera os boletos travados nele.
CREATE OR REPLACE FUNCTION public.supplier_approve_payment(p_supplier uuid, p_approve boolean DEFAULT true)
RETURNS int
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_tenant uuid; v_id uuid; n int := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.suppliers WHERE id = p_supplier;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fornecedor não encontrado'; END IF;
  IF NOT app.can_approve_payments(v_tenant) THEN
    RAISE EXCEPTION 'Só pessoas com acesso ao Financeiro aprovam fornecedores (agentes não)' USING ERRCODE = '42501';
  END IF;
  UPDATE public.suppliers
     SET payment_approved_at = CASE WHEN p_approve THEN now() END
   WHERE id = p_supplier;
  IF p_approve THEN
    FOR v_id IN SELECT id FROM public.bills WHERE supplier_id = p_supplier AND status = 'awaiting_supplier' LOOP
      PERFORM public.bill_advance(v_id);
      n := n + 1;
    END LOOP;
  END IF;
  RETURN n;
END;
$$;

-- Etapas de pagamento: scheduled | paid | rejected (rejeita só antes de pagar).
CREATE OR REPLACE FUNCTION public.bill_set_status(
  p_bill uuid, p_status text, p_date date DEFAULT NULL, p_reason text DEFAULT NULL,
  p_provider text DEFAULT NULL, p_external_id text DEFAULT NULL)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE b public.bills; v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  SELECT * INTO b FROM public.bills WHERE id = p_bill FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Boleto não encontrado'; END IF;
  IF NOT app.can_access_module(b.tenant_id, 'finance') AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Sem acesso ao Financeiro' USING ERRCODE = '42501';
  END IF;

  IF p_status = 'scheduled' THEN
    IF b.status NOT IN ('ready', 'scheduled') THEN RAISE EXCEPTION 'Só boletos "a pagar" podem ser agendados (status atual: %)', b.status; END IF;
    UPDATE public.bills SET status = 'scheduled', scheduled_for = coalesce(p_date, b.due_date),
           payment_provider = coalesce(p_provider, payment_provider), payment_external_id = coalesce(p_external_id, payment_external_id),
           status_reason = NULL
     WHERE id = b.id RETURNING * INTO b;
    UPDATE public.finance_entries SET status = 'scheduled', payment_date = b.scheduled_for WHERE id = b.finance_entry_id;
  ELSIF p_status = 'paid' THEN
    IF b.status NOT IN ('ready', 'scheduled') THEN RAISE EXCEPTION 'Só boletos "a pagar" ou agendados podem ser marcados como pagos (status atual: %)', b.status; END IF;
    UPDATE public.bills SET status = 'paid', paid_at = coalesce(p_date::timestamptz, now()),
           payment_provider = coalesce(p_provider, payment_provider), payment_external_id = coalesce(p_external_id, payment_external_id),
           status_reason = NULL
     WHERE id = b.id RETURNING * INTO b;
    UPDATE public.finance_entries SET status = 'paid', payment_date = coalesce(p_date, v_today) WHERE id = b.finance_entry_id;
  ELSIF p_status = 'ready' THEN
    -- Desfaz agendamento (ex.: cancelado no banco).
    IF b.status <> 'scheduled' THEN RAISE EXCEPTION 'Só boletos agendados voltam para "a pagar"'; END IF;
    UPDATE public.bills SET status = 'ready', scheduled_for = NULL, payment_external_id = NULL, status_reason = p_reason
     WHERE id = b.id RETURNING * INTO b;
    UPDATE public.finance_entries SET status = 'pending', payment_date = b.due_date WHERE id = b.finance_entry_id;
  ELSIF p_status = 'rejected' THEN
    IF b.status IN ('paid', 'scheduled') THEN RAISE EXCEPTION 'Boleto agendado/pago não pode ser recusado: cancele no banco primeiro'; END IF;
    IF nullif(trim(coalesce(p_reason, '')), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo da recusa'; END IF;
    IF b.finance_entry_id IS NOT NULL THEN
      DELETE FROM public.finance_entries WHERE id = b.finance_entry_id;
    END IF;
    UPDATE public.bills SET status = 'rejected', status_reason = p_reason, finance_entry_id = NULL
     WHERE id = b.id RETURNING * INTO b;
  ELSE
    RAISE EXCEPTION 'Status inválido: %', p_status;
  END IF;
  RETURN b;
END;
$$;

-- =====================================================================
-- 8. Storage: bucket privado `bills` — caminho {tenant}/{user}/{arquivo}
-- =====================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('bills', 'bills', false, 10485760,
        ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
ON CONFLICT (id) DO NOTHING;

-- Tenant do caminho (null se não for uuid).
CREATE OR REPLACE FUNCTION app.bill_path_tenant(p_name text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT CASE WHEN split_part(p_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN split_part(p_name, '/', 1)::uuid END;
$$;

DROP POLICY IF EXISTS bills_files_insert ON storage.objects;
CREATE POLICY bills_files_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'bills'
    AND split_part(name, '/', 2) = auth.uid()::text
    AND (app.can_access_module(app.bill_path_tenant(name), 'boletos')
         OR app.can_access_module(app.bill_path_tenant(name), 'finance'))
  );

DROP POLICY IF EXISTS bills_files_select ON storage.objects;
CREATE POLICY bills_files_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'bills'
    AND (
      (split_part(name, '/', 2) = auth.uid()::text AND app.is_tenant_member(app.bill_path_tenant(name)))
      OR app.can_access_module(app.bill_path_tenant(name), 'finance')
    )
  );

DROP POLICY IF EXISTS bills_files_delete ON storage.objects;
CREATE POLICY bills_files_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'bills'
    AND (split_part(name, '/', 2) = auth.uid()::text
         OR app.can_access_module(app.bill_path_tenant(name), 'finance'))
  );

-- =====================================================================
-- 9. GRANTs (CLAUDE.md §5.2 / §5.3)
-- =====================================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bills TO authenticated;
GRANT ALL ON public.bills TO service_role;
GRANT EXECUTE ON FUNCTION public.bill_advance(uuid)                 TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bill_review(uuid, jsonb)           TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.supplier_approve_payment(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bill_set_status(uuid, text, date, text, text, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.bill_advance(uuid)                 FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.bill_review(uuid, jsonb)           FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.supplier_approve_payment(uuid, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.bill_set_status(uuid, text, date, text, text, text) FROM PUBLIC, anon;

GRANT USAGE ON SCHEMA app TO authenticated, anon, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO authenticated, anon, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT EXECUTE ON FUNCTIONS TO authenticated, anon, service_role;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

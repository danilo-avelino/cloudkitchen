-- Boletos: agendamento do pagamento pela API da Stone (Stone Banking API / Openbank).
--
-- Fluxo (edge fn stone-payments):
--   1. bill_payment_begin   → confere permissão/estado e devolve o que a API precisa
--                             (código de barras, valor, CNPJ do fornecedor, conta Stone).
--   2. edge fn chama a Stone (dry-run + POST /api/v1/payments com scheduled_to).
--   3. bill_payment_record  → grava o status devolvido pela Stone e move o boleto:
--        CREATED/MONEY_RESERVED/APPROVED/SCHEDULED → scheduled (aguarda/aprovado)
--        FINISHED                                  → paid
--        REJECTED/EXPIRED/CANCELLED/FAILED         → volta para ready com o motivo
--
-- A aprovação continua SÓ no app da Stone (menu "Aprovar transações"): a API cria
-- o pagamento e ele fica CREATED até o dono aprovar. Nada aqui aprova pagamento.
--
-- Conta Stone da unidade: public.bank_accounts (provider = 'stone', external_id =
-- id da conta na Stone), vinculada pelo fluxo de consentimento da edge fn.

-- =====================================================================
-- 1. Colunas de acompanhamento do pagamento no provedor
-- =====================================================================
ALTER TABLE public.bills
  ADD COLUMN IF NOT EXISTS payment_status       text,          -- status bruto no provedor (Stone: CREATED, SCHEDULED, FINISHED…)
  ADD COLUMN IF NOT EXISTS payment_error        text,          -- último erro/motivo devolvido pelo provedor
  ADD COLUMN IF NOT EXISTS payment_synced_at    timestamptz,   -- última leitura do status no provedor
  ADD COLUMN IF NOT EXISTS payment_attempts     int NOT NULL DEFAULT 0, -- compõe a chave de idempotência
  ADD COLUMN IF NOT EXISTS payment_requested_by uuid REFERENCES auth.users(id);

CREATE INDEX IF NOT EXISTS bills_provider_open_idx
  ON public.bills (tenant_id, payment_provider)
  WHERE status = 'scheduled' AND payment_external_id IS NOT NULL;

-- =====================================================================
-- 2. Permissões do usuário para a integração (consultado pela edge fn)
--    operate = agendar/cancelar/sincronizar (Financeiro)
--    manage  = vincular a conta Stone (pessoa com Financeiro; agente não)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.bill_payment_access(p_tenant uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object(
    'operate', auth.uid() IS NOT NULL AND app.can_access_module(p_tenant, 'finance'),
    'manage',  auth.uid() IS NOT NULL AND app.can_approve_payments(p_tenant));
$$;

-- =====================================================================
-- 3. Início do agendamento
-- =====================================================================
CREATE OR REPLACE FUNCTION public.bill_payment_begin(p_bill uuid, p_provider text DEFAULT 'stone')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE b public.bills; v_cnpj text; v_acc public.bank_accounts;
BEGIN
  IF auth.uid() IS NULL AND auth.role() <> 'service_role' THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  IF p_provider IS DISTINCT FROM 'stone' THEN RAISE EXCEPTION 'Provedor não suportado: %', p_provider; END IF;
  SELECT * INTO b FROM public.bills WHERE id = p_bill FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Boleto não encontrado'; END IF;
  IF auth.role() <> 'service_role' AND NOT app.can_access_module(b.tenant_id, 'finance') THEN
    RAISE EXCEPTION 'Sem acesso ao Financeiro' USING ERRCODE = '42501';
  END IF;
  IF b.status <> 'ready' THEN
    RAISE EXCEPTION 'Só boletos "a pagar" podem ser agendados (status atual: %)', b.status;
  END IF;
  IF b.barcode IS NULL OR b.amount IS NULL OR b.amount <= 0 THEN
    RAISE EXCEPTION 'Boleto sem código de barras ou valor';
  END IF;

  SELECT s.cnpj_digits INTO v_cnpj FROM public.suppliers s
   WHERE s.id = b.supplier_id AND s.payment_approved_at IS NOT NULL;
  IF v_cnpj IS NULL THEN RAISE EXCEPTION 'Fornecedor do boleto não está aprovado para pagamento'; END IF;

  SELECT * INTO v_acc FROM public.bank_accounts
   WHERE tenant_id = b.tenant_id AND provider = 'stone' AND is_active AND external_id IS NOT NULL
   ORDER BY updated_at DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nenhuma conta Stone vinculada a esta unidade'; END IF;

  UPDATE public.bills SET
    payment_attempts     = payment_attempts + 1,
    payment_requested_by = auth.uid(),
    payment_error        = NULL
  WHERE id = b.id RETURNING * INTO b;

  RETURN jsonb_build_object(
    'bill_id', b.id, 'tenant_id', b.tenant_id, 'attempt', b.payment_attempts,
    'barcode', b.barcode, 'digitable_line', b.digitable_line,
    'amount_cents', round(b.amount * 100)::bigint, 'due_date', b.due_date,
    'supplier_cnpj', v_cnpj, 'account_id', v_acc.external_id, 'bank_account_id', v_acc.id);
END;
$$;

-- =====================================================================
-- 4. Registro do status devolvido pelo provedor (só service_role / edge fn)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.bill_payment_record(
  p_bill uuid, p_provider_status text, p_external_id text DEFAULT NULL,
  p_date date DEFAULT NULL, p_error text DEFAULT NULL)
RETURNS public.bills
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE b public.bills; v_st text := upper(nullif(trim(coalesce(p_provider_status, '')), '')); v_reason text;
BEGIN
  IF auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Só a integração do banco grava o status do pagamento' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO b FROM public.bills WHERE id = p_bill FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Boleto não encontrado'; END IF;

  -- Falha na chamada (sem pagamento criado): só registra o erro.
  IF v_st IS NULL THEN
    UPDATE public.bills SET payment_error = p_error, payment_synced_at = now()
     WHERE id = b.id RETURNING * INTO b;
    RETURN b;
  END IF;

  -- Status de um pagamento antigo (já substituído) não mexe no boleto.
  IF b.payment_external_id IS NOT NULL AND p_external_id IS NOT NULL
     AND b.payment_external_id <> p_external_id THEN
    RETURN b;
  END IF;

  IF v_st IN ('CREATED', 'MONEY_RESERVED', 'APPROVED', 'SCHEDULED') THEN
    IF b.status = 'ready' THEN
      b := public.bill_set_status(b.id, 'scheduled', coalesce(p_date, b.due_date), NULL, 'stone', p_external_id);
    END IF;
    v_reason := NULL;
  ELSIF v_st = 'FINISHED' THEN
    IF b.status IN ('ready', 'scheduled') THEN
      b := public.bill_set_status(b.id, 'paid', coalesce(p_date, (now() AT TIME ZONE 'America/Sao_Paulo')::date), NULL, 'stone', p_external_id);
    END IF;
    v_reason := NULL;
  ELSIF v_st IN ('REJECTED', 'EXPIRED', 'CANCELLED', 'FAILED') THEN
    v_reason := CASE v_st
      WHEN 'REJECTED'  THEN 'Pagamento recusado no app da Stone'
      WHEN 'EXPIRED'   THEN 'Aprovação do pagamento expirou na Stone'
      WHEN 'CANCELLED' THEN 'Agendamento cancelado na Stone'
      ELSE 'Pagamento falhou na Stone' || coalesce(': ' || p_error, '')
    END;
    IF b.status = 'scheduled' THEN
      b := public.bill_set_status(b.id, 'ready', NULL, v_reason);
    END IF;
  ELSE
    RAISE EXCEPTION 'Status de pagamento desconhecido: %', p_provider_status;
  END IF;

  UPDATE public.bills SET
    payment_status    = v_st,
    payment_error     = coalesce(v_reason, CASE WHEN v_st = 'FAILED' THEN p_error END),
    payment_synced_at = now()
  WHERE id = b.id RETURNING * INTO b;
  RETURN b;
END;
$$;

-- =====================================================================
-- 5. bill_set_status: boleto com pagamento vivo na Stone não é desagendado
--    à mão (o pagamento continuaria lá). Cancelar pelo botão "Cancelar na
--    Stone" (edge fn) ou no app; a sincronização devolve para "a pagar".
--    Resto da função igual à 20261215130000_bills_module.
-- =====================================================================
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
    IF b.payment_provider = 'stone' AND b.payment_external_id IS NOT NULL AND auth.role() <> 'service_role' THEN
      RAISE EXCEPTION 'Boleto agendado pela integração Stone: use "Cancelar na Stone" (ou cancele no app da Stone e sincronize)';
    END IF;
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

-- Financeiro: tirar a despesa de "agendado" com pagamento vivo na Stone também
-- não pode desfazer o boleto (o trigger tg_finance_entries_sync_bill faria isso).
CREATE OR REPLACE FUNCTION app.tg_finance_entries_sync_bill()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status NOT IN ('paid', 'scheduled') AND auth.role() <> 'service_role' AND EXISTS (
         SELECT 1 FROM public.bills b
          WHERE b.finance_entry_id = NEW.id AND b.status = 'scheduled'
            AND b.payment_provider = 'stone' AND b.payment_external_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Despesa com pagamento agendado na Stone: cancele pela aba Boletos ou no app da Stone';
    END IF;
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

-- =====================================================================
-- 6. GRANTs (CLAUDE.md §5.2 / §5.3)
-- =====================================================================
GRANT EXECUTE ON FUNCTION public.bill_payment_access(uuid)        TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bill_payment_begin(uuid, text)   TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.bill_payment_record(uuid, text, text, date, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.bill_payment_access(uuid)       FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.bill_payment_begin(uuid, text)  FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.bill_payment_record(uuid, text, text, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bill_set_status(uuid, text, date, text, text, text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.bill_set_status(uuid, text, date, text, text, text) FROM PUBLIC, anon;

GRANT USAGE ON SCHEMA app TO authenticated, anon, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO authenticated, anon, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT EXECUTE ON FUNCTIONS TO authenticated, anon, service_role;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

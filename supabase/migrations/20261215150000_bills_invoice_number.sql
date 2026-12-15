-- Boletos: número da nota fiscal e competência pela emissão da NF.
--
-- invoice_number = número da NF (ou "Nº do documento" do boleto), lido pela IA
-- ou digitado na revisão; vai junto para a descrição/observação da despesa.
-- Competência = data de emissão da NF (issue_date); sem NF (ex.: conta de
-- telefone), a competência é o vencimento. A regra já está em bill_advance
-- (coalesce(competence_date, issue_date, due_date)); bill_review agora aceita
-- invoice_number e issue_date.

ALTER TABLE public.bills ADD COLUMN IF NOT EXISTS invoice_number text;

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
    invoice_number   = CASE WHEN p_fields ? 'invoice_number'   THEN nullif(trim(p_fields->>'invoice_number'), '') ELSE invoice_number END,
    issue_date       = CASE WHEN p_fields ? 'issue_date'       THEN (nullif(p_fields->>'issue_date', ''))::date ELSE issue_date END,
    status           = CASE WHEN status = 'uploaded' THEN 'needs_review' ELSE status END,
    reviewed_by      = auth.uid(),
    reviewed_at      = now()
  WHERE id = p_bill;
  -- Revisão manual libera o motor mesmo sem leitura automática.
  UPDATE public.bills SET extracted_at = coalesce(extracted_at, now()) WHERE id = p_bill;
  RETURN public.bill_advance(p_bill);
END;
$$;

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
       coalesce(nullif(trim(b.description), ''), 'Boleto ' || s.name)
         || CASE WHEN b.invoice_number IS NOT NULL
                  AND position(b.invoice_number IN coalesce(b.description, '')) = 0
                 THEN ' · NF ' || b.invoice_number ELSE '' END,
       b.amount, b.competence_date, b.due_date, 'pending', NULL, NULL,
       'Boleto ' || b.digitable_line || coalesce(' · NF ' || b.invoice_number, ''))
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

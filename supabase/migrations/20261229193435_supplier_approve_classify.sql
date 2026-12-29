-- Classificação automática dos boletos.
-- 1. bill_advance: fornecedor novo sem categoria vai para a aprovação (antes parava em "Revisar").
--    Fornecedor já aprovado usa a categoria dele (default_subcategory_id) e entra direto.
-- 2. supplier_approve_payment: aprovar exige a categoria da DRE, que vale para os próximos boletos.
-- 3. Fornecedores que já tinham boleto cadastrado e perderam a aprovação pelo erro corrigido em
--    20261229144119 (TIM e Equatorial) voltam a ser conhecidos.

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
    -- Fornecedor novo é classificado junto com a aprovação; aqui só falta a do já aprovado.
    IF s.payment_approved_at IS NOT NULL THEN v_missing := v_missing || 'categoria da DRE'::text; END IF;
  ELSIF EXISTS (SELECT 1 FROM public.dre_subcategories WHERE id = b.subcategory_id AND autofeed IS NOT NULL) THEN
    v_missing := v_missing || 'categoria da DRE é automática (escolha outra)'::text;
  END IF;

  IF array_length(v_missing, 1) > 0 THEN
    b.status := 'needs_review';
    b.status_reason := 'Revisar: ' || array_to_string(v_missing, '; ');
  ELSIF s.payment_approved_at IS NULL THEN
    b.status := 'awaiting_supplier';
    b.status_reason := 'Fornecedor novo: aprovar e classificar na DRE: ' || s.name;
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

DROP FUNCTION IF EXISTS public.supplier_approve_payment(uuid, boolean);
CREATE OR REPLACE FUNCTION public.supplier_approve_payment(p_supplier uuid, p_approve boolean DEFAULT true, p_subcategory uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_tenant uuid; v_sub uuid; v_id uuid; n int := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  SELECT tenant_id, coalesce(p_subcategory, default_subcategory_id) INTO v_tenant, v_sub FROM public.suppliers WHERE id = p_supplier;
  IF NOT FOUND THEN RAISE EXCEPTION 'Fornecedor não encontrado'; END IF;
  IF NOT app.can_approve_payments(v_tenant) THEN
    RAISE EXCEPTION 'Só pessoas com acesso ao Financeiro aprovam fornecedores (agentes não)' USING ERRCODE = '42501';
  END IF;
  IF p_approve AND NOT EXISTS (
       SELECT 1 FROM public.dre_subcategories WHERE id = v_sub AND tenant_id = v_tenant AND autofeed IS NULL) THEN
    RAISE EXCEPTION 'Escolha a categoria da DRE para aprovar o fornecedor';
  END IF;
  UPDATE public.suppliers
     SET payment_approved_at = CASE WHEN p_approve THEN now() END,
         default_subcategory_id = CASE WHEN p_approve THEN v_sub ELSE default_subcategory_id END
   WHERE id = p_supplier;
  IF p_approve THEN
    -- A categoria escolhida na aprovação vale para todos os que esperavam.
    UPDATE public.bills SET subcategory_id = v_sub
     WHERE supplier_id = p_supplier AND status = 'awaiting_supplier' AND (p_subcategory IS NOT NULL OR subcategory_id IS NULL);
    FOR v_id IN SELECT id FROM public.bills WHERE supplier_id = p_supplier AND status = 'awaiting_supplier' LOOP
      PERFORM public.bill_advance(v_id);
      n := n + 1;
    END LOOP;
  END IF;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.supplier_approve_payment(uuid, boolean, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.supplier_approve_payment(uuid, boolean, uuid) TO authenticated, service_role;

-- O gatilho de aprovação só aceita service_role ou uma pessoa do Financeiro.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
UPDATE public.suppliers s SET payment_approved_at = now()
 WHERE s.payment_approved_at IS NULL AND s.default_subcategory_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM public.bills b
                WHERE b.supplier_id = s.id AND b.status IN ('ready', 'scheduled', 'paid')
                  AND regexp_replace(coalesce(b.beneficiary_cnpj, ''), '\D', '', 'g') = s.cnpj_digits);
SELECT set_config('request.jwt.claims', '', true);

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- Excluir boleto. O dono exclui qualquer um da unidade, e a despesa criada por ele
-- sai junto do Financeiro. Quem enviou continua podendo excluir o próprio envio
-- enquanto ele não foi cadastrado. SECURITY INVOKER: a RLS também vale.
CREATE OR REPLACE FUNCTION public.bill_delete(p_bill uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE b public.bills;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  SELECT * INTO b FROM public.bills WHERE id = p_bill;
  IF NOT FOUND THEN RAISE EXCEPTION 'Boleto não encontrado'; END IF;
  IF NOT app.has_tenant_role(b.tenant_id, ARRAY['owner']::app.member_role[])
     AND NOT (b.uploaded_by = auth.uid() AND b.status IN ('uploaded', 'needs_review')) THEN
    RAISE EXCEPTION 'Só o dono da unidade pode excluir este boleto' USING ERRCODE = '42501';
  END IF;
  -- O boleto sai primeiro: apagar a despesa antes o devolveria para "Revisar".
  DELETE FROM public.bills WHERE id = b.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sem permissão para excluir este boleto' USING ERRCODE = '42501'; END IF;
  IF b.finance_entry_id IS NOT NULL THEN
    DELETE FROM public.finance_entries WHERE id = b.finance_entry_id;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.bill_delete(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bill_delete(uuid) TO authenticated;

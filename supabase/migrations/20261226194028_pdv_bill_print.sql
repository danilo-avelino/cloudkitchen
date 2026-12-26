-- PDV: pedir a conta imprime sozinho. Equipe (caixa ou garçom): sai a conta com os valores.
-- Cliente (QR code): sai só o aviso de que a mesa pediu a conta.
-- bill_staff_at vale enquanto for igual ou depois de bill_requested_at: pedido novo zera o
-- bill_requested_at (pdv_add_order), e a próxima conta pedida pelo cliente volta a ser só aviso.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.pdv_tabs ADD COLUMN IF NOT EXISTS bill_staff_at timestamptz;

CREATE OR REPLACE FUNCTION public.pdv_request_bill(p_tenant uuid, p_tab uuid)
RETURNS void LANGUAGE plpgsql SET search_path = 'app','public','pg_temp' AS $$
BEGIN
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  UPDATE public.pdv_tabs
     SET bill_requested_at = coalesce(bill_requested_at, now()),
         bill_staff_at = CASE WHEN bill_staff_at >= bill_requested_at THEN bill_staff_at ELSE now() END -- toque duplo não imprime de novo
   WHERE id = p_tab;
END;
$$;

CREATE OR REPLACE FUNCTION public.pdv_table_bill(p_token uuid)
RETURNS void LANGUAGE plpgsql SET search_path = 'app','public','pg_temp' AS $$
DECLARE t record;
BEGIN
  SELECT b.id, b.tenant_id INTO t FROM public.pdv_tables x JOIN public.pdv_tabs b ON b.table_id = x.id AND b.status = 'open'
   WHERE x.token = p_token AND x.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esta mesa não tem conta aberta.'; END IF;
  PERFORM app.pdv_lock_tab(t.tenant_id, t.id);
  UPDATE public.pdv_tabs SET bill_requested_at = coalesce(bill_requested_at, now()) WHERE id = t.id;
END;
$$;

-- Só acrescenta o campo na versão que está no banco.
DO $$
DECLARE f regprocedure; v_old text; v_from text := '''bill_requested_at'', t.bill_requested_at,';
BEGIN
  FOREACH f IN ARRAY ARRAY['public.pdv_live(uuid,text)', 'app.pdv_tab_json(uuid)']::regprocedure[] LOOP
    v_old := pg_get_functiondef(f);
    IF position('bill_staff_at' IN v_old) > 0 THEN CONTINUE; END IF;
    IF position(v_from IN v_old) = 0 THEN RAISE EXCEPTION '% mudou: confira antes de aplicar.', f; END IF;
    EXECUTE replace(v_old, v_from, v_from || ' ''bill_staff_at'', t.bill_staff_at,');
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION public.pdv_request_bill(uuid, uuid), public.pdv_table_bill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_request_bill(uuid, uuid), public.pdv_table_bill(uuid) TO service_role;

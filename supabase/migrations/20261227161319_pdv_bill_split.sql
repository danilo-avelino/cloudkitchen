-- PDV: quem pede a conta escolhe junta ou separada por pessoa.
-- bill_split: false = junta, true = separada, NULL = tela antiga, que não perguntava.
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.pdv_tabs ADD COLUMN IF NOT EXISTS bill_split boolean;

-- Sai a assinatura antiga: com as duas, a chamada sem p_split ficaria ambígua.
DROP FUNCTION IF EXISTS public.pdv_request_bill(uuid, uuid);
DROP FUNCTION IF EXISTS public.pdv_table_bill(uuid);

CREATE OR REPLACE FUNCTION public.pdv_request_bill(p_tenant uuid, p_tab uuid, p_split boolean DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = 'app','public','pg_temp' AS $$
BEGIN
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  UPDATE public.pdv_tabs
     SET bill_requested_at = coalesce(bill_requested_at, now()),
         bill_staff_at = CASE WHEN bill_staff_at >= bill_requested_at THEN bill_staff_at ELSE now() END, -- toque duplo não imprime de novo
         bill_split = CASE WHEN bill_staff_at >= bill_requested_at THEN bill_split ELSE p_split END      -- a escolha da equipe vale mais que a do cliente
   WHERE id = p_tab;
END;
$$;

CREATE OR REPLACE FUNCTION public.pdv_table_bill(p_token uuid, p_split boolean DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path = 'app','public','pg_temp' AS $$
DECLARE t record;
BEGIN
  SELECT b.id, b.tenant_id INTO t FROM public.pdv_tables x JOIN public.pdv_tabs b ON b.table_id = x.id AND b.status = 'open'
   WHERE x.token = p_token AND x.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esta mesa não tem conta aberta.'; END IF;
  PERFORM app.pdv_lock_tab(t.tenant_id, t.id);
  UPDATE public.pdv_tabs SET bill_requested_at = now(), bill_split = p_split WHERE id = t.id AND bill_requested_at IS NULL; -- vale o primeiro pedido
END;
$$;

-- Só acrescenta o campo na versão que está no banco.
DO $$
DECLARE f regprocedure; v_old text; v_from text := '''bill_staff_at'', t.bill_staff_at,';
BEGIN
  FOREACH f IN ARRAY ARRAY['public.pdv_live(uuid,text)', 'app.pdv_tab_json(uuid)']::regprocedure[] LOOP
    v_old := pg_get_functiondef(f);
    IF position('bill_split' IN v_old) > 0 THEN CONTINUE; END IF;
    IF position(v_from IN v_old) = 0 THEN RAISE EXCEPTION '% mudou: confira antes de aplicar.', f; END IF;
    EXECUTE replace(v_old, v_from, v_from || ' ''bill_split'', t.bill_split,');
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION public.pdv_request_bill(uuid, uuid, boolean), public.pdv_table_bill(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_request_bill(uuid, uuid, boolean), public.pdv_table_bill(uuid, boolean) TO service_role;

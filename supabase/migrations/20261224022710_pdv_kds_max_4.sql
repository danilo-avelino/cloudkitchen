-- Cozinha: no máximo 4 pedidos em produção ao mesmo tempo (4 cartões por tela).
SET LOCAL lock_timeout = '4s';
UPDATE public.pdv_settings SET kds_slots = 4 WHERE kds_slots > 4;
ALTER TABLE public.pdv_settings DROP CONSTRAINT pdv_settings_kds_slots_check;
ALTER TABLE public.pdv_settings ADD CONSTRAINT pdv_settings_kds_slots_check CHECK (kds_slots BETWEEN 1 AND 4);

CREATE OR REPLACE FUNCTION public.pdv_kds_slots(p_tenant uuid, p_slots integer)
RETURNS void LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_session uuid;
BEGIN
  IF p_slots IS NULL OR p_slots NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'Escolha de 1 a 4 pedidos ao mesmo tempo.'; END IF;
  SELECT id INTO v_session FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL FOR UPDATE;
  UPDATE public.pdv_settings SET kds_slots = p_slots WHERE tenant_id = p_tenant;
  IF v_session IS NOT NULL THEN PERFORM app.pdv_kds_fill(p_tenant, v_session); END IF;
END;
$$;

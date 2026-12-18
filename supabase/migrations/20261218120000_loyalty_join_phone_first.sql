-- Cartão Fidelidade: a página pede primeiro só o telefone.
-- loyalty_join sem p_name: telefone cadastrado → entra e marca o ponto;
-- telefone novo → 'need_name' (o toque continua válido para concluir o cadastro).

-- Consultas de telefone sem cadastro por toque (freio para quem tenta descobrir clientes).
ALTER TABLE public.loyalty_taps ADD COLUMN lookups int NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.loyalty_join(p_tag uuid, p_counter int, p_name text, p_phone text, p_marketing boolean, p_device_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE p public.loyalty_programs; v_customer uuid; v_new boolean := false; v text; v_lookups int;
BEGIN
  SELECT pr.* INTO p FROM public.loyalty_tags t JOIN public.loyalty_programs pr ON pr.id = t.program_id
   WHERE t.id = p_tag AND t.active AND pr.active;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'inactive'); END IF;

  -- Freio contra cadastro em massa.
  IF (SELECT count(*) FROM public.loyalty_devices d JOIN public.loyalty_customers c ON c.id = d.customer_id
       WHERE c.program_id = p.id AND d.created_at > now() - interval '1 hour') >= 120 THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;

  SELECT id INTO v_customer FROM public.loyalty_customers WHERE program_id = p.id AND phone = p_phone;

  IF v_customer IS NULL AND p_name IS NULL THEN
    v := app.loyalty_check_tap(p_tag, p_counter, false);
    IF v IS NOT NULL THEN RETURN jsonb_build_object('status', v); END IF;
    UPDATE public.loyalty_taps SET lookups = lookups + 1
     WHERE tag_id = p_tag AND counter = p_counter RETURNING lookups INTO v_lookups;
    IF v_lookups > 5 THEN RETURN jsonb_build_object('status', 'tap_expired'); END IF;
    RETURN jsonb_build_object('status', 'need_name');
  END IF;

  v := app.loyalty_check_tap(p_tag, p_counter, true);
  IF v IS NOT NULL THEN RETURN jsonb_build_object('status', v); END IF;

  IF v_customer IS NULL THEN
    INSERT INTO public.loyalty_customers (tenant_id, program_id, name, phone, marketing_opt_in)
    VALUES (p.tenant_id, p.id, p_name, p_phone, coalesce(p_marketing, false))
    ON CONFLICT (program_id, phone) DO NOTHING
    RETURNING id INTO v_customer;
    v_new := v_customer IS NOT NULL;
    IF NOT v_new THEN
      SELECT id INTO v_customer FROM public.loyalty_customers WHERE program_id = p.id AND phone = p_phone;
    END IF;
  END IF;

  INSERT INTO public.loyalty_devices (token_hash, customer_id, verified) VALUES (p_device_hash, v_customer, v_new);
  v := app.loyalty_add_point(p_tag, v_customer);
  RETURN jsonb_build_object('status', v, 'card', app.loyalty_card(v_customer, v_new));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.loyalty_join(uuid, int, text, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.loyalty_join(uuid, int, text, text, boolean, text) TO service_role;

-- Cartão Fidelidade: o prêmio passa a valer a partir do dia seguinte (0h, horário local),
-- em vez de N horas depois do último ponto. Só muda o cálculo de usable_from.
CREATE OR REPLACE FUNCTION app.loyalty_add_point(p_tag uuid, p_customer uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'extensions', 'pg_temp'
AS $$
DECLARE
  c public.loyalty_customers; p public.loyalty_programs; v_code text; b bytea; i int;
  letters constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ';  -- sem I, L, O
BEGIN
  SELECT * INTO c FROM public.loyalty_customers WHERE id = p_customer FOR UPDATE;
  PERFORM app.loyalty_expire(p_customer);
  SELECT * INTO c FROM public.loyalty_customers WHERE id = p_customer;
  SELECT * INTO p FROM public.loyalty_programs WHERE id = c.program_id;

  IF EXISTS (SELECT 1 FROM public.loyalty_rewards WHERE customer_id = p_customer AND status = 'available') THEN
    RETURN 'reward_pending';
  END IF;
  IF c.last_point_at > now() - make_interval(hours => p.min_hours_between) THEN
    RETURN 'too_soon';
  END IF;

  INSERT INTO public.loyalty_visits (tenant_id, customer_id, tag_id) VALUES (c.tenant_id, c.id, p_tag);
  UPDATE public.loyalty_customers SET points = points + 1, last_point_at = now() WHERE id = c.id;
  IF c.points + 1 < p.visits_required THEN RETURN 'marked'; END IF;

  -- Prêmio: código único entre os prêmios em aberto da unidade.
  FOR i IN 1..50 LOOP
    b := gen_random_bytes(4);
    v_code := substr(letters, get_byte(b, 0) % 23 + 1, 1) || (get_byte(b, 1) % 8 + 2)::text
           || substr(letters, get_byte(b, 2) % 23 + 1, 1) || (get_byte(b, 3) % 8 + 2)::text;
    BEGIN
      INSERT INTO public.loyalty_rewards (tenant_id, customer_id, code, label, usable_from, expires_at)
      VALUES (c.tenant_id, c.id, v_code, p.reward_label,
              (date_trunc('day', now() AT TIME ZONE 'America/Fortaleza') + interval '1 day') AT TIME ZONE 'America/Fortaleza',
              now() + make_interval(days => p.reward_valid_days));
      RETURN 'reward_earned';
    EXCEPTION WHEN unique_violation THEN NULL;  -- código já em uso: sorteia outro
    END;
  END LOOP;
  RAISE EXCEPTION 'Não foi possível gerar o código do prêmio';
END;
$$;

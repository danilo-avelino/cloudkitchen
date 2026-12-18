-- Cartão Fidelidade: o código do prêmio aparece também para quem entrou só pelo telefone
-- (decisão do usuário, 2026-12-18). O nome continua oculto nesse caso: o caixa pergunta o
-- nome ao cliente e confere na tela antes da baixa.
CREATE OR REPLACE FUNCTION app.loyalty_card(p_customer uuid, p_verified boolean)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE c public.loyalty_customers; p public.loyalty_programs; r public.loyalty_rewards;
BEGIN
  PERFORM app.loyalty_expire(p_customer);
  SELECT * INTO c FROM public.loyalty_customers WHERE id = p_customer;
  SELECT * INTO p FROM public.loyalty_programs WHERE id = c.program_id;
  SELECT * INTO r FROM public.loyalty_rewards WHERE customer_id = p_customer AND status = 'available';
  RETURN jsonb_build_object(
    'program', p.name, 'required', p.visits_required, 'reward_label', p.reward_label,
    'points', c.points,
    'first_name', CASE WHEN p_verified THEN split_part(c.name, ' ', 1) END,
    'reward', CASE WHEN r.id IS NOT NULL THEN jsonb_build_object(
      'label', r.label, 'code', r.code,
      'usable_from', r.usable_from, 'expires_at', r.expires_at) END);
END;
$$;

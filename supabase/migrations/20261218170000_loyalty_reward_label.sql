-- Cartão Fidelidade: novo texto do prêmio do Terra Querida (decisão do usuário, 2026-12-18).
-- Vale também para os prêmios já ganhos e ainda não usados.
UPDATE public.loyalty_programs SET reward_label = '400g de desconto na sua refeição'
WHERE reward_label = '400 g grátis na comida';

UPDATE public.loyalty_rewards SET label = '400g de desconto na sua refeição'
WHERE status = 'available' AND label = '400 g grátis na comida';

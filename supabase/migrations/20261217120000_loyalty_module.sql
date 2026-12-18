-- Módulo Cartão Fidelidade (id 'loyalty'). Começa só no Terra Querida.
--
-- Regra: 1 ponto por visita (toque na plaquinha NFC); 10 visitas = 400 g grátis.
--   • 1 ponto a cada `min_hours_between` horas por cliente.
--   • No último ponto nasce um prêmio com código de 4 caracteres (letra-número-letra-número),
--     utilizável a partir da visita seguinte e válido por `reward_valid_days` dias.
--   • Com prêmio em aberto o cartão não marca ponto; no resgate (ou vencimento) volta a zero.
--   • A baixa é feita pelo caixa, que confere o nome do cliente antes.
--
-- Escrita só por funções SECURITY DEFINER liberadas apenas para service_role e
-- chamadas pela edge fn `loyalty`, que valida a plaquinha (cliente) ou o JWT (caixa).

-- =====================================================================
-- 1. Módulo nos presets por papel (espelha shell.jsx)
-- =====================================================================
CREATE OR REPLACE FUNCTION app.role_default_modules(p_role app.member_role)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT CASE p_role
    WHEN 'owner'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos','loyalty']
    WHEN 'admin'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos','loyalty']
    WHEN 'manager'    THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','production','supply','distribution','staff','boletos','loyalty']
    WHEN 'kitchen'    THEN ARRAY['dashboard','stock','requests','recipes','production']
    WHEN 'stock'      THEN ARRAY['dashboard','stock','requests','purchases','production','supply','boletos']
    WHEN 'accountant' THEN ARRAY['dashboard','revenue','cmv','finance','dre','boletos']
    WHEN 'viewer'     THEN ARRAY['dashboard']
    ELSE ARRAY['dashboard']
  END;
$$;

-- =====================================================================
-- 2. Tabelas
-- =====================================================================
CREATE TABLE public.loyalty_programs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  name              text NOT NULL,
  active            boolean NOT NULL DEFAULT true,
  visits_required   int NOT NULL DEFAULT 10 CHECK (visits_required BETWEEN 1 AND 50),
  reward_label      text NOT NULL,
  min_hours_between int NOT NULL DEFAULT 12 CHECK (min_hours_between >= 0),
  reward_valid_days int NOT NULL DEFAULT 60 CHECK (reward_valid_days > 0),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.loyalty_customers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  program_id       uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  phone            text NOT NULL CHECK (phone ~ '^\d{10,11}$'),
  points           int NOT NULL DEFAULT 0 CHECK (points >= 0),
  last_point_at    timestamptz,            -- também é atualizado no resgate (a visita do resgate não pontua)
  consent_at       timestamptz NOT NULL DEFAULT now(),
  marketing_opt_in boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (program_id, phone)
);
CREATE INDEX loyalty_customers_tenant_idx ON public.loyalty_customers (tenant_id, created_at DESC);

-- Aparelho do cliente (token aleatório guardado no navegador; aqui só o hash).
-- verified = aparelho do cadastro. Quem entra só digitando o telefone pontua,
-- mas não vê o código do prêmio.
CREATE TABLE public.loyalty_devices (
  token_hash  text PRIMARY KEY,
  customer_id uuid NOT NULL REFERENCES public.loyalty_customers(id) ON DELETE CASCADE,
  verified    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_devices_customer_idx ON public.loyalty_devices (customer_id);

-- mode: signed = NTAG 424 DNA (link assinado por toque) | open = link fixo, só para teste.
CREATE TABLE public.loyalty_tags (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  program_id uuid NOT NULL REFERENCES public.loyalty_programs(id) ON DELETE CASCADE,
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  mode       text NOT NULL DEFAULT 'open' CHECK (mode IN ('signed', 'open')),
  uid        text CHECK (uid ~ '^[0-9A-F]{14}$'),
  sdm_key    text CHECK (sdm_key ~ '^[0-9A-F]{32}$'),  -- chave AES da tag; nunca exposta ao front
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (mode = 'open' OR (uid IS NOT NULL AND sdm_key IS NOT NULL))
);
CREATE INDEX loyalty_tags_program_idx ON public.loyalty_tags (program_id);

-- Toques das tags assinadas: cada contador vale uma vez e por 15 minutos.
CREATE TABLE public.loyalty_taps (
  tag_id        uuid NOT NULL REFERENCES public.loyalty_tags(id) ON DELETE CASCADE,
  counter       int NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  used_at       timestamptz,
  PRIMARY KEY (tag_id, counter)
);

CREATE TABLE public.loyalty_visits (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.loyalty_customers(id) ON DELETE CASCADE,
  tag_id      uuid REFERENCES public.loyalty_tags(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_visits_tenant_idx ON public.loyalty_visits (tenant_id, created_at DESC);
CREATE INDEX loyalty_visits_customer_idx ON public.loyalty_visits (customer_id);

CREATE TABLE public.loyalty_rewards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES public.loyalty_customers(id) ON DELETE CASCADE,
  code        text NOT NULL CHECK (code ~ '^[A-HJKMNP-Z][2-9][A-HJKMNP-Z][2-9]$'),
  label       text NOT NULL,
  status      text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'redeemed', 'expired')),
  usable_from timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  redeemed_at timestamptz,
  redeemed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX loyalty_rewards_open_code ON public.loyalty_rewards (tenant_id, code) WHERE status = 'available';
CREATE UNIQUE INDEX loyalty_rewards_one_open  ON public.loyalty_rewards (customer_id) WHERE status = 'available';
CREATE INDEX loyalty_rewards_tenant_idx ON public.loyalty_rewards (tenant_id, created_at DESC);

-- Códigos errados digitados no caixa (trava de tentativas).
CREATE TABLE public.loyalty_code_misses (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX loyalty_code_misses_idx ON public.loyalty_code_misses (user_id, tenant_id, created_at DESC);

-- =====================================================================
-- 3. RLS e GRANTs
-- =====================================================================
ALTER TABLE public.loyalty_programs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_devices     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_tags        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_taps        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_visits      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_rewards     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_code_misses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.loyalty_programs, public.loyalty_customers, public.loyalty_devices, public.loyalty_tags,
  public.loyalty_taps, public.loyalty_visits, public.loyalty_rewards, public.loyalty_code_misses FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.loyalty_programs, public.loyalty_customers, public.loyalty_visits TO authenticated;
-- O código do prêmio não é legível pelo front: o caixa precisa recebê-lo do cliente.
GRANT SELECT (id, tenant_id, customer_id, label, status, usable_from, expires_at, redeemed_at, redeemed_by, created_at)
  ON public.loyalty_rewards TO authenticated;
GRANT DELETE ON public.loyalty_customers TO authenticated;  -- pedido de exclusão (LGPD)
GRANT SELECT (id, tenant_id, program_id, label, mode, uid, active, created_at) ON public.loyalty_tags TO authenticated;
GRANT INSERT (tenant_id, program_id, label) ON public.loyalty_tags TO authenticated;  -- só tag de teste (mode 'open')
GRANT UPDATE (label, active) ON public.loyalty_tags TO authenticated;

CREATE POLICY loyalty_programs_read ON public.loyalty_programs
  FOR SELECT TO authenticated USING (app.can_access_module(tenant_id, 'loyalty'));
CREATE POLICY loyalty_customers_read ON public.loyalty_customers
  FOR SELECT TO authenticated USING (app.can_access_module(tenant_id, 'loyalty'));
CREATE POLICY loyalty_customers_delete ON public.loyalty_customers
  FOR DELETE TO authenticated USING (app.has_tenant_role(tenant_id, ARRAY['owner','admin']::app.member_role[]));
CREATE POLICY loyalty_visits_read ON public.loyalty_visits
  FOR SELECT TO authenticated USING (app.can_access_module(tenant_id, 'loyalty'));
CREATE POLICY loyalty_rewards_read ON public.loyalty_rewards
  FOR SELECT TO authenticated USING (app.can_access_module(tenant_id, 'loyalty'));
CREATE POLICY loyalty_tags_read ON public.loyalty_tags
  FOR SELECT TO authenticated USING (app.can_access_module(tenant_id, 'loyalty'));
CREATE POLICY loyalty_tags_insert ON public.loyalty_tags
  FOR INSERT TO authenticated WITH CHECK (
    app.has_tenant_role(tenant_id, ARRAY['owner','admin']::app.member_role[])
    AND EXISTS (SELECT 1 FROM public.loyalty_programs p WHERE p.id = program_id AND p.tenant_id = loyalty_tags.tenant_id));
CREATE POLICY loyalty_tags_update ON public.loyalty_tags
  FOR UPDATE TO authenticated
  USING (app.has_tenant_role(tenant_id, ARRAY['owner','admin']::app.member_role[]))
  WITH CHECK (app.has_tenant_role(tenant_id, ARRAY['owner','admin']::app.member_role[]));
-- loyalty_devices, loyalty_taps e loyalty_code_misses: sem policy de propósito (só service_role).

-- =====================================================================
-- 4. Regras (internas, schema app)
-- =====================================================================
-- Vence o prêmio em aberto, se for o caso, e zera o cartão.
CREATE FUNCTION app.loyalty_expire(p_customer uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  UPDATE public.loyalty_rewards SET status = 'expired'
   WHERE customer_id = p_customer AND status = 'available' AND expires_at < now();
  IF FOUND THEN
    UPDATE public.loyalty_customers SET points = 0 WHERE id = p_customer;
  END IF;
END;
$$;

-- Registra/valida o toque de uma tag assinada. NULL = ok; senão tap_used | tap_expired.
CREATE FUNCTION app.loyalty_check_tap(p_tag uuid, p_counter int, p_use boolean)
RETURNS text
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE t public.loyalty_taps; v_mode text;
BEGIN
  SELECT mode INTO v_mode FROM public.loyalty_tags WHERE id = p_tag;
  IF v_mode = 'open' THEN RETURN NULL; END IF;
  IF p_counter IS NULL THEN RETURN 'tap_expired'; END IF;

  SELECT * INTO t FROM public.loyalty_taps WHERE tag_id = p_tag AND counter = p_counter FOR UPDATE;
  IF NOT FOUND THEN
    -- Link guardado sem abrir: deixa de valer depois que a tag recebeu outros 10 toques.
    IF p_counter < (SELECT coalesce(max(counter), 0) FROM public.loyalty_taps WHERE tag_id = p_tag) - 10 THEN
      RETURN 'tap_expired';
    END IF;
    INSERT INTO public.loyalty_taps (tag_id, counter) VALUES (p_tag, p_counter) ON CONFLICT DO NOTHING;
    SELECT * INTO t FROM public.loyalty_taps WHERE tag_id = p_tag AND counter = p_counter FOR UPDATE;
  END IF;
  IF t.used_at IS NOT NULL THEN RETURN 'tap_used'; END IF;
  IF t.first_seen_at < now() - interval '15 minutes' THEN RETURN 'tap_expired'; END IF;
  IF p_use THEN
    UPDATE public.loyalty_taps SET used_at = now() WHERE tag_id = p_tag AND counter = p_counter;
  END IF;
  RETURN NULL;
END;
$$;

-- Estado do cartão para a página do cliente.
CREATE FUNCTION app.loyalty_card(p_customer uuid, p_verified boolean)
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
      'label', r.label, 'code', CASE WHEN p_verified THEN r.code END,
      'usable_from', r.usable_from, 'expires_at', r.expires_at) END);
END;
$$;

-- Marca a visita. Devolve marked | reward_earned | too_soon | reward_pending.
CREATE FUNCTION app.loyalty_add_point(p_tag uuid, p_customer uuid)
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
              now() + make_interval(hours => p.min_hours_between),
              now() + make_interval(days => p.reward_valid_days));
      RETURN 'reward_earned';
    EXCEPTION WHEN unique_violation THEN NULL;  -- código já em uso: sorteia outro
    END;
  END LOOP;
  RAISE EXCEPTION 'Não foi possível gerar o código do prêmio';
END;
$$;

REVOKE EXECUTE ON FUNCTION app.loyalty_expire(uuid), app.loyalty_check_tap(uuid, int, boolean),
  app.loyalty_card(uuid, boolean), app.loyalty_add_point(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- =====================================================================
-- 5. RPCs do cliente (edge fn `loyalty`, service_role). A edge já validou a
--    assinatura da tag; aqui valem tag/programa ativos e uso único do toque.
-- =====================================================================
-- Toque na plaquinha. Sem aparelho conhecido → need_join.
CREATE FUNCTION public.loyalty_tap(p_tag uuid, p_counter int, p_device_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE d record; p public.loyalty_programs; v text;
BEGIN
  SELECT pr.* INTO p FROM public.loyalty_tags t JOIN public.loyalty_programs pr ON pr.id = t.program_id
   WHERE t.id = p_tag AND t.active AND pr.active;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'inactive'); END IF;

  SELECT dv.customer_id, dv.verified INTO d
    FROM public.loyalty_devices dv JOIN public.loyalty_customers c ON c.id = dv.customer_id
   WHERE dv.token_hash = p_device_hash AND c.program_id = p.id;

  v := app.loyalty_check_tap(p_tag, p_counter, d.customer_id IS NOT NULL);
  IF d.customer_id IS NULL THEN
    RETURN jsonb_build_object('status', coalesce(v, 'need_join'),
      'card', jsonb_build_object('program', p.name, 'required', p.visits_required, 'reward_label', p.reward_label));
  END IF;
  v := coalesce(v, app.loyalty_add_point(p_tag, d.customer_id));
  RETURN jsonb_build_object('status', v, 'card', app.loyalty_card(d.customer_id, d.verified));
END;
$$;

-- Cadastro (ou volta de quem perdeu o acesso, pelo telefone) + ponto da visita.
CREATE FUNCTION public.loyalty_join(p_tag uuid, p_counter int, p_name text, p_phone text, p_marketing boolean, p_device_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE p public.loyalty_programs; v_customer uuid; v_new boolean := false; v text;
BEGIN
  SELECT pr.* INTO p FROM public.loyalty_tags t JOIN public.loyalty_programs pr ON pr.id = t.program_id
   WHERE t.id = p_tag AND t.active AND pr.active;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'inactive'); END IF;

  -- Freio contra cadastro em massa.
  IF (SELECT count(*) FROM public.loyalty_devices d JOIN public.loyalty_customers c ON c.id = d.customer_id
       WHERE c.program_id = p.id AND d.created_at > now() - interval '1 hour') >= 120 THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;

  v := app.loyalty_check_tap(p_tag, p_counter, true);
  IF v IS NOT NULL THEN RETURN jsonb_build_object('status', v); END IF;

  INSERT INTO public.loyalty_customers (tenant_id, program_id, name, phone, marketing_opt_in)
  VALUES (p.tenant_id, p.id, p_name, p_phone, coalesce(p_marketing, false))
  ON CONFLICT (program_id, phone) DO NOTHING
  RETURNING id INTO v_customer;
  v_new := v_customer IS NOT NULL;
  IF NOT v_new THEN
    SELECT id INTO v_customer FROM public.loyalty_customers WHERE program_id = p.id AND phone = p_phone;
  END IF;

  INSERT INTO public.loyalty_devices (token_hash, customer_id, verified) VALUES (p_device_hash, v_customer, v_new);
  v := app.loyalty_add_point(p_tag, v_customer);
  RETURN jsonb_build_object('status', v, 'card', app.loyalty_card(v_customer, v_new));
END;
$$;

-- Só consulta o cartão (página aberta sem tocar na plaquinha).
CREATE FUNCTION public.loyalty_card_by_device(p_device_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE d public.loyalty_devices;
BEGIN
  SELECT * INTO d FROM public.loyalty_devices WHERE token_hash = p_device_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'unknown'); END IF;
  RETURN jsonb_build_object('status', 'card', 'card', app.loyalty_card(d.customer_id, d.verified));
END;
$$;

-- =====================================================================
-- 6. RPCs do caixa (edge fn `loyalty`, service_role). A edge confere pelo JWT,
--    sob a RLS, que o usuário tem o módulo 'loyalty' no programa informado.
-- =====================================================================
CREATE FUNCTION public.loyalty_lookup(p_program uuid, p_actor uuid, p_code text, p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_tenant uuid; c public.loyalty_customers; r public.loyalty_rewards; p public.loyalty_programs;
BEGIN
  SELECT * INTO p FROM public.loyalty_programs WHERE id = p_program;
  v_tenant := p.tenant_id;

  IF (SELECT count(*) FROM public.loyalty_code_misses
       WHERE user_id = p_actor AND tenant_id = v_tenant AND created_at > now() - interval '10 minutes') >= 8 THEN
    RETURN jsonb_build_object('status', 'locked');
  END IF;

  IF p_code IS NOT NULL THEN
    -- Prêmio em aberto primeiro; senão o último com esse código, para dizer "já utilizado".
    SELECT * INTO r FROM public.loyalty_rewards WHERE tenant_id = v_tenant AND code = p_code
     ORDER BY (status = 'available') DESC, created_at DESC LIMIT 1;
    SELECT * INTO c FROM public.loyalty_customers WHERE id = r.customer_id;
  ELSE
    SELECT * INTO c FROM public.loyalty_customers WHERE program_id = p_program AND phone = p_phone;
    SELECT * INTO r FROM public.loyalty_rewards WHERE customer_id = c.id AND status = 'available';
  END IF;
  IF c.id IS NULL THEN
    INSERT INTO public.loyalty_code_misses (tenant_id, user_id) VALUES (v_tenant, p_actor);
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  RETURN jsonb_build_object(
    'status', CASE
      WHEN r.id IS NULL THEN 'no_reward'
      WHEN r.status = 'redeemed' THEN 'redeemed'
      WHEN r.status = 'expired' OR r.expires_at < now() THEN 'expired'
      WHEN r.usable_from > now() THEN 'not_yet'
      ELSE 'ok' END,
    'customer', jsonb_build_object('name', c.name, 'phone', c.phone, 'points', c.points),
    'required', p.visits_required,
    'reward', CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id', r.id, 'label', r.label,
      'usable_from', r.usable_from, 'expires_at', r.expires_at, 'redeemed_at', r.redeemed_at) END);
END;
$$;

CREATE FUNCTION public.loyalty_redeem(p_program uuid, p_actor uuid, p_reward uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_customer uuid;
BEGIN
  UPDATE public.loyalty_rewards r
     SET status = 'redeemed', redeemed_at = now(), redeemed_by = p_actor
    FROM public.loyalty_programs p
   WHERE r.id = p_reward AND p.id = p_program AND r.tenant_id = p.tenant_id
     AND r.status = 'available' AND r.usable_from <= now() AND r.expires_at >= now()
  RETURNING r.customer_id INTO v_customer;
  IF v_customer IS NULL THEN RETURN jsonb_build_object('status', 'unavailable'); END IF;
  UPDATE public.loyalty_customers SET points = 0, last_point_at = now() WHERE id = v_customer;
  RETURN jsonb_build_object('status', 'redeemed');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.loyalty_tap(uuid, int, text), public.loyalty_join(uuid, int, text, text, boolean, text),
  public.loyalty_card_by_device(text), public.loyalty_lookup(uuid, uuid, text, text), public.loyalty_redeem(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;

-- =====================================================================
-- 7. Programa do Terra Querida + plaquinha de teste
-- =====================================================================
INSERT INTO public.loyalty_programs (tenant_id, name, reward_label)
SELECT id, 'Terra Querida', '400 g grátis na comida' FROM public.tenants WHERE slug = 'terra-querida-dom-severino';

INSERT INTO public.loyalty_tags (tenant_id, program_id, label)
SELECT tenant_id, id, 'Teste (link fixo)' FROM public.loyalty_programs;

-- =====================================================================
-- 8. GRANTs para a edge function (CLAUDE.md §5.2/§5.3)
-- =====================================================================
GRANT USAGE ON SCHEMA public, app TO service_role;
GRANT ALL ON public.loyalty_programs, public.loyalty_customers, public.loyalty_devices, public.loyalty_tags,
  public.loyalty_taps, public.loyalty_visits, public.loyalty_rewards, public.loyalty_code_misses TO service_role;
GRANT EXECUTE ON FUNCTION public.loyalty_tap(uuid, int, text), public.loyalty_join(uuid, int, text, text, boolean, text),
  public.loyalty_card_by_device(text), public.loyalty_lookup(uuid, uuid, text, text), public.loyalty_redeem(uuid, uuid, uuid)
  TO service_role;

-- PDV: cardápio digital por link (public/cardapio.html). O cliente informa nome e telefone e pede para retirar.
--   • Mesmo cardápio e mesmas regras do QR code da mesa. O pedido vira uma comanda sem mesa ("Pedido 3xxxx · Retirada").
--   • Número sorteado de 30000 a 39999, sem repetir em 30 dias.
--   • Só com o caixa aberto (a exceção do caixa fechado é só do QR code da mesa).
--   • O telefone não é verificado: nenhuma resposta devolve dados de um telefone. O cliente acompanha pelo id da comanda.

ALTER TABLE public.pdv_settings
  ADD COLUMN IF NOT EXISTS online_ordering boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS online_link text NOT NULL DEFAULT substr(md5(gen_random_uuid()::text), 1, 10);
ALTER TABLE public.pdv_settings
  ADD CONSTRAINT pdv_settings_online_link_key UNIQUE (online_link),
  ADD CONSTRAINT pdv_settings_online_link_check CHECK (online_link ~ '^[a-z0-9-]{3,40}$');
-- Unidade com a marca Nippon: link legível e já ligado.
UPDATE public.pdv_settings s SET online_ordering = true, online_link = o.slug
  FROM public.operations o WHERE o.id = s.operation_id AND o.slug = 'nippon';

ALTER TABLE public.pdv_tabs ADD COLUMN IF NOT EXISTS online jsonb;  -- { name, phone, kind }
ALTER TABLE public.pdv_orders DROP CONSTRAINT pdv_orders_origin_check;
ALTER TABLE public.pdv_orders ADD CONSTRAINT pdv_orders_origin_check CHECK (origin IN ('qr', 'waiter', 'cashier', 'neemo', 'online'));

CREATE TABLE public.pdv_customers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  phone      text NOT NULL CHECK (phone ~ '^[1-9]{2}[0-9]{8,9}$'),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, phone)
);
ALTER TABLE public.pdv_customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY pdv_customers_read ON public.pdv_customers FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT app.my_module_tenants('pdv')));
REVOKE ALL ON public.pdv_customers FROM anon, authenticated;
GRANT SELECT ON public.pdv_customers TO authenticated;
GRANT ALL ON public.pdv_customers TO service_role;

-- Cadastro: grava ou atualiza e devolve { name, phone } já limpos.
CREATE FUNCTION app.pdv_customer(p_tenant uuid, p_name text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_name text := left(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), 60); v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
BEGIN
  IF length(v_name) < 2 THEN RAISE EXCEPTION 'Informe seu nome.'; END IF;
  IF length(v_phone) IN (12, 13) AND v_phone LIKE '55%' THEN v_phone := substr(v_phone, 3); END IF;
  IF v_phone !~ '^[1-9]{2}(9[0-9]{8}|[2-5][0-9]{7})$' THEN RAISE EXCEPTION 'Confira o telefone, com o DDD.'; END IF;
  INSERT INTO public.pdv_customers AS c (tenant_id, phone, name) VALUES (p_tenant, v_phone, v_name)
  ON CONFLICT (tenant_id, phone) DO UPDATE SET name = EXCLUDED.name, updated_at = now() WHERE c.name <> EXCLUDED.name;
  RETURN jsonb_build_object('name', v_name, 'phone', v_phone);
END;
$function$;

CREATE FUNCTION public.pdv_online_join(p_link text, p_name text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.pdv_settings WHERE online_link = p_link;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este link não vale mais.'; END IF;
  RETURN app.pdv_customer(v_tenant, p_name, p_phone);
END;
$function$;

-- p_tabs = comandas que este celular abriu (ids que só ele recebeu).
CREATE FUNCTION public.pdv_online_state(p_link text, p_menu boolean, p_tabs uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('title', s.title, 'brand', app.pdv_brand(s.tenant_id), 'ordering', s.online_ordering,
           'open', EXISTS (SELECT 1 FROM public.pdv_cash_sessions c WHERE c.tenant_id = s.tenant_id AND c.closed_at IS NULL AND NOT c.pending),
           'tabs', coalesce((SELECT jsonb_agg(app.pdv_tab_json(t.id) ORDER BY t.opened_at DESC) FROM public.pdv_tabs t
                              WHERE t.id = ANY (p_tabs) AND t.tenant_id = s.tenant_id AND t.online IS NOT NULL AND t.opened_at > now() - interval '12 hours'), '[]'::jsonb))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(s.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_settings s WHERE s.online_link = p_link;
$function$;

CREATE FUNCTION public.pdv_online_order(p_link text, p_key uuid, p_name text, p_phone text, p_kind text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE c public.pdv_settings; s public.pdv_cash_sessions; v_who jsonb; v_tab uuid; v_number int;
BEGIN
  SELECT * INTO c FROM public.pdv_settings WHERE online_link = p_link;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este link não vale mais.'; END IF;
  SELECT * INTO s FROM public.pdv_cash_sessions WHERE tenant_id = c.tenant_id AND closed_at IS NULL FOR UPDATE;  -- trava: um sorteio por vez
  -- Reenvio (sinal ruim, toque duplo): devolve o pedido já gravado.
  SELECT o.tab_id, o.number INTO v_tab, v_number FROM public.pdv_orders o
   WHERE o.tenant_id = c.tenant_id AND o.origin = 'online' AND o.client_key = p_key AND o.created_at > now() - interval '1 day' LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('id', v_tab, 'number', v_number); END IF;

  IF NOT c.online_ordering THEN RAISE EXCEPTION 'Os pedidos pelo cardápio digital estão desligados.'; END IF;
  IF s.id IS NULL OR s.pending THEN RAISE EXCEPTION 'Estamos fechados agora.'; END IF;
  IF p_kind IS DISTINCT FROM 'pickup' THEN RAISE EXCEPTION 'Escolha como quer receber.'; END IF;
  v_who := app.pdv_customer(c.tenant_id, p_name, p_phone) || jsonb_build_object('kind', p_kind);
  IF (SELECT count(*) FROM public.pdv_tabs WHERE session_id = s.id AND online->>'phone' = v_who->>'phone' AND opened_at > now() - interval '10 minutes') >= 3
     OR (SELECT count(*) FROM public.pdv_tabs WHERE session_id = s.id AND online IS NOT NULL AND opened_at > now() - interval '10 minutes') >= 40 THEN
    RAISE EXCEPTION 'Muitos pedidos seguidos. Aguarde alguns minutos.';
  END IF;

  SELECT n INTO v_number FROM generate_series(30000, 39999) n
   WHERE NOT EXISTS (SELECT 1 FROM public.pdv_orders o WHERE o.tenant_id = c.tenant_id AND o.number = n AND o.created_at > now() - interval '30 days')
   ORDER BY random() LIMIT 1;
  IF v_number IS NULL THEN RAISE EXCEPTION 'Não foi possível gerar o número do pedido. Tente de novo.'; END IF;

  v_tab := public.pdv_open_tab(c.tenant_id, NULL, 'Pedido ' || v_number || ' · Retirada', v_who->>'name');
  UPDATE public.pdv_tabs SET online = v_who WHERE id = v_tab;
  PERFORM public.pdv_add_order(c.tenant_id, v_tab, 'online', v_who->>'name', p_key, p_items);
  -- Troca o número da sequência das mesas pelo sorteado e devolve o da sequência.
  UPDATE public.pdv_orders SET number = v_number WHERE tab_id = v_tab;
  UPDATE public.pdv_cash_sessions SET last_number = s.last_number WHERE id = s.id;
  RETURN jsonb_build_object('id', v_tab, 'number', v_number);
END;
$function$;

-- Trechos em funções que já existem: parte da versão do banco e falha se o trecho não existir.
DO $do$
DECLARE r record; v_old text; v_new text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pdv_live(uuid,text)', $a$'neemo', t.neemo,$a$, $b$'neemo', t.neemo, 'online', t.online,$b$),
    -- Retirada não tem mesa: fecha sem perguntar quantas pessoas.
    ('app.pdv_close_if_paid(uuid)', $a$AND t.people IS NULL)$a$, $b$AND t.people IS NULL AND t.online IS NULL)$b$)
  ) AS x(fn, a, b) LOOP
    v_old := pg_get_functiondef(r.fn::regprocedure);
    v_new := replace(v_old, r.a, r.b);
    IF v_new = v_old THEN RAISE EXCEPTION 'Trecho não encontrado em %', r.fn; END IF;
    EXECUTE v_new;
  END LOOP;
END;
$do$;

REVOKE EXECUTE ON FUNCTION app.pdv_customer(uuid, text, text), public.pdv_online_join(text, text, text), public.pdv_online_state(text, boolean, uuid[]),
  public.pdv_online_order(text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_customer(uuid, text, text), public.pdv_online_join(text, text, text), public.pdv_online_state(text, boolean, uuid[]),
  public.pdv_online_order(text, uuid, text, text, text, jsonb) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;
NOTIFY pgrst, 'reload schema';

-- PDV: pedidos da Neemo (entrega e retirada) na tela da cozinha; a comanda completa sai quando o pedido fica pronto.
--
--   • Cada pedido vira uma conta sem mesa ("Pedido 123 · Entrega") com pdv_tabs.neemo preenchido e um pedido
--     origin 'neemo'. Endereço, pagamento e valores ficam em pdv_tabs.neemo, só para mostrar e imprimir.
--   • Os itens entram com preço 0: a venda da Neemo NÃO soma no caixa nem no Faturamento.
--   • A conta fecha sozinha quando o pedido é marcado como entregue ou é cancelado na Neemo.
--   • O token fica no Vault (neemo_token_<unidade>); nunca volta para a tela.
-- Quem busca os pedidos é a edge fn `pdv` (staff.neemo_sync), chamada pelas telas do PDV abertas.

ALTER TABLE public.pdv_tabs ADD COLUMN IF NOT EXISTS neemo jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS pdv_tabs_neemo_order ON public.pdv_tabs (tenant_id, (neemo->>'id')) WHERE neemo IS NOT NULL;

ALTER TABLE public.pdv_settings
  ADD COLUMN IF NOT EXISTS neemo_on boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS neemo_from bigint NOT NULL DEFAULT 0,  -- último pedido que já existia ao conectar: até ele, nada entra
  ADD COLUMN IF NOT EXISTS neemo_polled_at timestamptz,
  ADD COLUMN IF NOT EXISTS neemo_ok_at timestamptz,
  ADD COLUMN IF NOT EXISTS neemo_error text;

ALTER TABLE public.pdv_orders DROP CONSTRAINT pdv_orders_origin_check;
ALTER TABLE public.pdv_orders ADD CONSTRAINT pdv_orders_origin_check CHECK (origin IN ('qr', 'waiter', 'cashier', 'neemo'));
-- A observação do aplicativo pode ser longa (alergia, por exemplo) e não pode chegar cortada na cozinha.
ALTER TABLE public.pdv_order_items DROP CONSTRAINT pdv_order_items_notes_check;
ALTER TABLE public.pdv_order_items ADD CONSTRAINT pdv_order_items_notes_check CHECK (length(notes) <= 1000);

-- Token: NULL desconecta.
CREATE OR REPLACE FUNCTION public.pdv_neemo_connect(p_tenant uuid, p_token text, p_from bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_name text := 'neemo_token_' || p_tenant; v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Sem permissão.' USING ERRCODE = '42501'; END IF;
  SELECT id INTO v_id FROM vault.secrets WHERE name = v_name;
  IF p_token IS NULL THEN DELETE FROM vault.secrets WHERE id = v_id;
  ELSIF v_id IS NULL THEN PERFORM vault.create_secret(p_token, v_name, 'Token da Neemo usado pelo PDV');
  ELSE PERFORM vault.update_secret(v_id, p_token);
  END IF;
  UPDATE public.pdv_settings SET neemo_on = p_token IS NOT NULL, neemo_from = coalesce(p_from, 0), neemo_polled_at = NULL,
         neemo_ok_at = CASE WHEN p_token IS NOT NULL THEN now() END, neemo_error = NULL
   WHERE tenant_id = p_tenant;
END;
$function$;

-- Vez de buscar: a Neemo pede cerca de 1 minuto entre consultas, e há várias telas abertas. Só uma recebe o token.
CREATE OR REPLACE FUNCTION public.pdv_neemo_claim(p_tenant uuid, p_force boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_from bigint;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Sem permissão.' USING ERRCODE = '42501'; END IF;
  UPDATE public.pdv_settings c SET neemo_polled_at = now()
   WHERE c.tenant_id = p_tenant AND c.neemo_on
     AND EXISTS (SELECT 1 FROM public.pdv_cash_sessions s WHERE s.tenant_id = p_tenant AND s.closed_at IS NULL)
     AND (c.neemo_polled_at IS NULL OR c.neemo_polled_at < now() - CASE WHEN p_force THEN interval '5 seconds' ELSE interval '50 seconds' END)
  RETURNING neemo_from INTO v_from;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('from', v_from, 'token', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'neemo_token_' || p_tenant));
END;
$function$;

-- p_items = [{ name, qty, notes?, options: [{ group, name, qty, price }] }]. Devolve false se o pedido já estava aqui.
CREATE OR REPLACE FUNCTION public.pdv_neemo_add(p_tenant uuid, p_label text, p_number int, p_neemo jsonb, p_items jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_tab uuid; v_order uuid; v_sector text; v_brand uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  -- Um cartão só para o pedido inteiro, no setor com mais itens do cardápio.
  SELECT i.sector, i.operation_id INTO v_sector, v_brand FROM public.pdv_items i
   WHERE i.tenant_id = p_tenant AND i.archived_at IS NULL GROUP BY 1, 2 ORDER BY count(*) DESC LIMIT 1;
  v_brand := coalesce((SELECT operation_id FROM public.pdv_settings WHERE tenant_id = p_tenant), v_brand);
  IF v_brand IS NULL THEN RAISE EXCEPTION 'Escolha a marca do PDV em Configurar.'; END IF;

  INSERT INTO public.pdv_tabs (tenant_id, session_id, label, service_pct, opened_by_name, neemo)
  VALUES (p_tenant, s.id, left(p_label, 60), 0, 'Neemo', p_neemo)
  ON CONFLICT (tenant_id, (neemo->>'id')) WHERE neemo IS NOT NULL DO NOTHING
  RETURNING id INTO v_tab;
  IF v_tab IS NULL THEN RETURN false; END IF;

  INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, client_key)
  VALUES (p_tenant, s.id, v_tab, p_number, coalesce(v_sector, 'Cozinha'), 'neemo', 'Neemo', gen_random_uuid())
  RETURNING id INTO v_order;
  INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, operation_id, name, price, qty, notes, options)
  SELECT p_tenant, v_order, v_tab, v_brand, l.name, 0, l.qty, left(nullif(trim(l.notes), ''), 1000), coalesce(l.options, '[]'::jsonb)
    FROM jsonb_to_recordset(p_items) AS l(name text, qty int, notes text, options jsonb);
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  RETURN true;
END;
$function$;

-- Cancelado na Neemo: sai da cozinha e a conta fecha.
CREATE OR REPLACE FUNCTION public.pdv_neemo_cancel(p_tenant uuid, p_tab uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions;
BEGIN
  s := app.pdv_session(p_tenant);
  UPDATE public.pdv_tabs SET status = 'closed', closed_at = now()
   WHERE id = p_tab AND tenant_id = p_tenant AND neemo IS NOT NULL AND status = 'open';
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.pdv_order_items SET cancelled_at = now(), cancel_reason = 'Cancelado na Neemo' WHERE tab_id = p_tab AND cancelled_at IS NULL;
  UPDATE public.pdv_orders SET status = 'cancelled' WHERE tab_id = p_tab;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
END;
$function$;

-- Ponto único por onde passam lançar, cobrar, cancelar, transferir e mudar de mesa: pedido da Neemo não aceita nenhum.
CREATE OR REPLACE FUNCTION app.pdv_lock_tab(p_tenant uuid, p_tab uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_status text; v_neemo boolean;
BEGIN
  SELECT status, neemo IS NOT NULL INTO v_status, v_neemo FROM public.pdv_tabs WHERE id = p_tab AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conta não encontrada.'; END IF;
  IF v_neemo THEN RAISE EXCEPTION 'Este pedido é da Neemo. Mude ou cancele por lá.'; END IF;
  IF v_status <> 'open' THEN RAISE EXCEPTION 'Esta conta já foi fechada.'; END IF;
END;
$function$;

-- Igual à anterior + pedido da Neemo entregue fecha a conta dele.
CREATE OR REPLACE FUNCTION public.pdv_order_status(p_tenant uuid, p_order uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_now text; v_tab uuid;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('preparing', 'ready', 'delivered') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  s := app.pdv_session(p_tenant);
  SELECT status, tab_id INTO v_now, v_tab FROM public.pdv_orders WHERE id = p_order AND tenant_id = p_tenant AND status <> 'cancelled' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado ou cancelado.'; END IF;
  IF v_now = p_status THEN RETURN; END IF;  -- outro aparelho já marcou
  -- Voltar para a produção só desfaz um "pronto" marcado sem querer.
  IF p_status = 'preparing' AND v_now <> 'ready' THEN RAISE EXCEPTION 'A fila inicia sozinha quando abre uma vaga.'; END IF;
  UPDATE public.pdv_orders SET status = p_status,
         ready_at = CASE p_status WHEN 'ready' THEN now() WHEN 'preparing' THEN NULL ELSE ready_at END
   WHERE id = p_order;
  IF p_status = 'delivered' THEN
    UPDATE public.pdv_tabs SET status = 'closed', closed_at = now() WHERE id = v_tab AND neemo IS NOT NULL AND status = 'open';
  END IF;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
END;
$function$;

-- Três funções longas mudam em um trecho só. Se o trecho não estiver lá, a migration falha em vez de passar sem mudar.
DO $do$
DECLARE r record; v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- a tela recebe os dados da Neemo
    ('public.pdv_live(uuid, text)', $a$'closed_at', t.closed_at,$a$, $b$'closed_at', t.closed_at, 'neemo', t.neemo,$b$),
    -- o garçom não vê os pedidos da Neemo
    ('public.pdv_waiter_state(uuid, boolean)', $a$WHERE tenant_id = p_tenant AND status = 'open')$a$, $b$WHERE tenant_id = p_tenant AND status = 'open' AND neemo IS NULL)$b$),
    -- pedido da Neemo não conta como venda do PDV no Faturamento
    ('public.pdv_close_cash(uuid, uuid, numeric, jsonb)', $a$WHERE i.operation_id = v.operation_id AND i.cancelled_at IS NULL)$a$, $b$WHERE i.operation_id = v.operation_id AND i.cancelled_at IS NULL AND t.subtotal > 0)$b$)
  ) AS x(fn, old, new) LOOP
    v_def := pg_get_functiondef(r.fn::regprocedure);
    IF (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) THEN RAISE EXCEPTION 'Trecho não encontrado em %', r.fn; END IF;
    EXECUTE replace(v_def, r.old, r.new);
  END LOOP;
END
$do$;

REVOKE EXECUTE ON FUNCTION public.pdv_neemo_connect(uuid, text, bigint), public.pdv_neemo_claim(uuid, boolean), public.pdv_neemo_add(uuid, text, int, jsonb, jsonb),
  public.pdv_neemo_cancel(uuid, uuid), app.pdv_lock_tab(uuid, uuid), public.pdv_order_status(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_neemo_connect(uuid, text, bigint), public.pdv_neemo_claim(uuid, boolean), public.pdv_neemo_add(uuid, text, int, jsonb, jsonb),
  public.pdv_neemo_cancel(uuid, uuid), app.pdv_lock_tab(uuid, uuid), public.pdv_order_status(uuid, uuid, text) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

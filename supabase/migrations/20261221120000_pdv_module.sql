-- Módulo PDV de mesas (id 'pdv'). Começa só no MobyDick Dark Kitchen.
--
--   • Caixa: um aberto por unidade. Sem caixa aberto não se abre mesa nem se lança pedido.
--   • Comanda (pdv_tabs): uma aberta por mesa; sem mesa = balcão/comanda avulsa.
--   • Pedido (pdv_orders): um por setor de preparo (cozinha, bar…), com número sequencial no caixa.
--     Origem: 'qr' (cliente, vai direto para o preparo), 'waiter' (garçom) ou 'cashier'.
--   • O cliente só pede pelo QR com a mesa ABERTA e sem conta pedida nem pagamento iniciado.
--   • Quitou a conta → a comanda fecha sozinha.
--   • Fechar o caixa lança o dia no Faturamento (source 'pdv'), por marca e forma de
--     pagamento, sem a taxa de serviço. NÃO dá baixa no estoque: ela segue pelas requisições.
--
-- Escrita operacional só pelas funções abaixo, liberadas apenas para service_role e
-- chamadas pela edge fn `pdv`, que valida o JWT (caixa), a sessão do garçom ou o QR da mesa.
-- Cadastros (cardápio, mesas, ajustes) são gravados pelo app sob a RLS.
-- RAISE EXCEPTION sem ERRCODE (P0001) = mensagem mostrada ao usuário.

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
    WHEN 'owner'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos','loyalty','pdv']
    WHEN 'admin'      THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','settings','production','supply','distribution','staff','boletos','loyalty','pdv']
    WHEN 'manager'    THEN ARRAY['dashboard','stock','recipes','revenue','requests','purchases','cmv','finance','dre','analise-mercado','production','supply','distribution','staff','boletos','loyalty','pdv']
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
CREATE TABLE public.pdv_settings (
  tenant_id   uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  title       text NOT NULL CHECK (length(title) BETWEEN 1 AND 60),   -- nome no cardápio do cliente e na conta
  service_pct numeric(5,2) NOT NULL DEFAULT 10 CHECK (service_pct BETWEEN 0 AND 30),
  qr_ordering boolean NOT NULL DEFAULT true,                          -- false = QR só mostra o cardápio
  waiter_link uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),         -- chave do link do garçom
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.pdv_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL REFERENCES public.operations(id) ON DELETE RESTRICT,
  category     text NOT NULL CHECK (length(category) BETWEEN 1 AND 60),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description  text CHECK (length(description) <= 400),
  price        numeric(12,2) NOT NULL CHECK (price >= 0),
  sector       text NOT NULL DEFAULT 'Cozinha' CHECK (length(sector) BETWEEN 1 AND 40),
  photo_path   text,                              -- bucket público pdv-menu
  sort_order   int NOT NULL DEFAULT 0,
  available    boolean NOT NULL DEFAULT true,     -- false = esgotado
  archived_at  timestamptz,                       -- excluído (o histórico guarda nome e preço)
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pdv_items_tenant_idx ON public.pdv_items (tenant_id) WHERE archived_at IS NULL;
CREATE INDEX pdv_items_operation_idx ON public.pdv_items (operation_id);

CREATE TABLE public.pdv_tables (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  label      text NOT NULL CHECK (length(label) BETWEEN 1 AND 30),
  sort_order int NOT NULL DEFAULT 0,
  token      uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),   -- vai no QR; trocar invalida o impresso
  call_at    timestamptz,                                      -- cliente chamou o garçom
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pdv_tables_label ON public.pdv_tables (tenant_id, lower(label)) WHERE active;

CREATE TABLE public.pdv_waiters (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  pin_hash     text NOT NULL,                   -- nunca exposto ao front
  active       boolean NOT NULL DEFAULT true,
  misses       int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pdv_waiters_tenant_idx ON public.pdv_waiters (tenant_id);

CREATE TABLE public.pdv_waiter_sessions (
  token_hash text PRIMARY KEY,
  waiter_id  uuid NOT NULL REFERENCES public.pdv_waiters(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pdv_waiter_sessions_waiter_idx ON public.pdv_waiter_sessions (waiter_id);

CREATE TABLE public.pdv_cash_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  business_date  date NOT NULL,                 -- dia da ABERTURA (São Paulo): virar a meia-noite não muda o dia
  opening_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (opening_amount >= 0),
  opened_at      timestamptz NOT NULL DEFAULT now(),
  opened_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  last_number    int NOT NULL DEFAULT 0,        -- último número de pedido
  closed_at      timestamptz,
  closed_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  expected_cash  numeric(12,2),
  counted_cash   numeric(12,2) CHECK (counted_cash >= 0),
  summary        jsonb                          -- totais congelados no fechamento
);
CREATE UNIQUE INDEX pdv_cash_sessions_one_open ON public.pdv_cash_sessions (tenant_id) WHERE closed_at IS NULL;
CREATE INDEX pdv_cash_sessions_tenant_idx ON public.pdv_cash_sessions (tenant_id, opened_at DESC);

CREATE TABLE public.pdv_cash_movements (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.pdv_cash_sessions(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('supply', 'withdrawal')),   -- suprimento | sangria
  amount     numeric(12,2) NOT NULL CHECK (amount > 0),
  notes      text CHECK (length(notes) <= 200),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pdv_cash_movements_session_idx ON public.pdv_cash_movements (session_id);

CREATE TABLE public.pdv_tabs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  session_id        uuid NOT NULL REFERENCES public.pdv_cash_sessions(id) ON DELETE CASCADE,
  table_id          uuid REFERENCES public.pdv_tables(id) ON DELETE SET NULL,
  label             text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),   -- nome da mesa ou da comanda
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  service_pct       numeric(5,2) NOT NULL CHECK (service_pct BETWEEN 0 AND 30),
  discount          numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  bill_requested_at timestamptz,
  opened_by_name    text,
  opened_at         timestamptz NOT NULL DEFAULT now(),
  closed_at         timestamptz
);
CREATE UNIQUE INDEX pdv_tabs_one_open ON public.pdv_tabs (table_id) WHERE status = 'open' AND table_id IS NOT NULL;
CREATE INDEX pdv_tabs_session_idx ON public.pdv_tabs (session_id);
CREATE INDEX pdv_tabs_tenant_idx ON public.pdv_tabs (tenant_id);

CREATE TABLE public.pdv_orders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.pdv_cash_sessions(id) ON DELETE CASCADE,
  tab_id     uuid NOT NULL REFERENCES public.pdv_tabs(id) ON DELETE CASCADE,
  number     int NOT NULL,
  sector     text NOT NULL,
  origin     text NOT NULL CHECK (origin IN ('qr', 'waiter', 'cashier')),
  by_name    text,
  status     text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'preparing', 'ready', 'delivered', 'cancelled')),
  client_key uuid NOT NULL,                     -- reenvio do mesmo pedido não duplica
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tab_id, client_key, sector)
);
CREATE INDEX pdv_orders_session_idx ON public.pdv_orders (session_id, created_at);
CREATE INDEX pdv_orders_tenant_idx ON public.pdv_orders (tenant_id);

CREATE TABLE public.pdv_order_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  order_id      uuid NOT NULL REFERENCES public.pdv_orders(id) ON DELETE CASCADE,
  tab_id        uuid NOT NULL REFERENCES public.pdv_tabs(id) ON DELETE CASCADE,
  item_id       uuid REFERENCES public.pdv_items(id) ON DELETE SET NULL,
  operation_id  uuid NOT NULL REFERENCES public.operations(id) ON DELETE RESTRICT,
  name          text NOT NULL,
  price         numeric(12,2) NOT NULL,
  qty           int NOT NULL CHECK (qty BETWEEN 1 AND 99),
  line_total    numeric(12,2) GENERATED ALWAYS AS (price * qty) STORED,
  notes         text CHECK (length(notes) <= 200),
  cancelled_at  timestamptz,
  cancelled_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  cancel_reason text CHECK (length(cancel_reason) <= 200)
);
CREATE INDEX pdv_order_items_tab_idx ON public.pdv_order_items (tab_id);
CREATE INDEX pdv_order_items_order_idx ON public.pdv_order_items (order_id);
CREATE INDEX pdv_order_items_tenant_idx ON public.pdv_order_items (tenant_id);
CREATE INDEX pdv_order_items_operation_idx ON public.pdv_order_items (operation_id);

CREATE TABLE public.pdv_payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  tab_id            uuid NOT NULL REFERENCES public.pdv_tabs(id) ON DELETE CASCADE,
  payment_method_id uuid NOT NULL REFERENCES public.payment_methods(id) ON DELETE RESTRICT,
  amount            numeric(12,2) NOT NULL CHECK (amount > 0),
  client_key        uuid NOT NULL,
  created_by        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  voided_at         timestamptz,
  voided_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  UNIQUE (tab_id, client_key)
);
CREATE INDEX pdv_payments_method_idx ON public.pdv_payments (payment_method_id);
CREATE INDEX pdv_payments_tenant_idx ON public.pdv_payments (tenant_id);

-- Item só pode apontar para marca da mesma unidade.
CREATE FUNCTION app.tg_pdv_item_operation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.operations WHERE id = NEW.operation_id AND tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'A marca não pertence a esta unidade.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tg_pdv_items_operation BEFORE INSERT OR UPDATE OF operation_id, tenant_id ON public.pdv_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_pdv_item_operation();

-- Mesa com comanda aberta não pode ser desativada.
CREATE FUNCTION app.tg_pdv_table_deactivate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF OLD.active AND NOT NEW.active AND EXISTS (SELECT 1 FROM public.pdv_tabs WHERE table_id = NEW.id AND status = 'open') THEN
    RAISE EXCEPTION 'Feche a conta desta mesa antes de excluir.';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tg_pdv_tables_deactivate BEFORE UPDATE OF active ON public.pdv_tables
  FOR EACH ROW EXECUTE FUNCTION app.tg_pdv_table_deactivate();

-- =====================================================================
-- 3. RLS e GRANTs
-- =====================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pdv_settings','pdv_items','pdv_tables','pdv_waiters','pdv_waiter_sessions','pdv_cash_sessions',
                           'pdv_cash_movements','pdv_tabs','pdv_orders','pdv_order_items','pdv_payments'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    IF t <> 'pdv_waiter_sessions' THEN  -- sem policy de propósito (só service_role)
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (app.can_access_module(tenant_id, ''pdv''))', t || '_read', t);
    END IF;
    IF t NOT IN ('pdv_waiter_sessions', 'pdv_waiters') THEN
      EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    END IF;
  END LOOP;
END $$;
GRANT SELECT (id, tenant_id, name, active, created_at) ON public.pdv_waiters TO authenticated;

GRANT UPDATE (title, service_pct, qr_ordering, waiter_link) ON public.pdv_settings TO authenticated;
CREATE POLICY pdv_settings_update ON public.pdv_settings FOR UPDATE TO authenticated
  USING (app.can_access_module(tenant_id, 'pdv')) WITH CHECK (app.can_access_module(tenant_id, 'pdv'));

GRANT INSERT, UPDATE ON public.pdv_items TO authenticated;
CREATE POLICY pdv_items_insert ON public.pdv_items FOR INSERT TO authenticated
  WITH CHECK (app.can_access_module(tenant_id, 'pdv'));
CREATE POLICY pdv_items_update ON public.pdv_items FOR UPDATE TO authenticated
  USING (app.can_access_module(tenant_id, 'pdv')) WITH CHECK (app.can_access_module(tenant_id, 'pdv'));

GRANT INSERT (tenant_id, label, sort_order), UPDATE (label, sort_order, token, active) ON public.pdv_tables TO authenticated;
CREATE POLICY pdv_tables_insert ON public.pdv_tables FOR INSERT TO authenticated
  WITH CHECK (app.can_access_module(tenant_id, 'pdv'));
CREATE POLICY pdv_tables_update ON public.pdv_tables FOR UPDATE TO authenticated
  USING (app.can_access_module(tenant_id, 'pdv')) WITH CHECK (app.can_access_module(tenant_id, 'pdv'));

-- Fotos do cardápio: leitura pública por URL; envio só de quem tem o módulo, na pasta da unidade.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('pdv-menu', 'pdv-menu', true, 1048576, ARRAY['image/jpeg']);
CREATE POLICY pdv_menu_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'pdv-menu'
              AND app.can_access_module(CASE WHEN name ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f-]{36}\.jpg$'
                                             THEN split_part(name, '/', 1)::uuid END, 'pdv'));

-- =====================================================================
-- 4. Regras internas (schema app)
-- =====================================================================
CREATE FUNCTION app.pdv_tab_totals(p_tab uuid)
RETURNS TABLE (subtotal numeric, discount numeric, service numeric, total numeric, paid numeric)
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT s.v, d.v, sv.v, s.v - d.v + sv.v, p.v
    FROM public.pdv_tabs t
   CROSS JOIN LATERAL (SELECT coalesce(sum(i.line_total), 0) v FROM public.pdv_order_items i WHERE i.tab_id = t.id AND i.cancelled_at IS NULL) s
   CROSS JOIN LATERAL (SELECT least(t.discount, s.v) v) d
   CROSS JOIN LATERAL (SELECT round((s.v - d.v) * t.service_pct / 100, 2) v) sv
   CROSS JOIN LATERAL (SELECT coalesce(sum(y.amount), 0) v FROM public.pdv_payments y WHERE y.tab_id = t.id AND y.voided_at IS NULL) p
   WHERE t.id = p_tab;
$$;

-- Caixa aberto da unidade, travado até o fim da transação (ordem de trava: caixa → comanda).
CREATE FUNCTION app.pdv_session(p_tenant uuid)
RETURNS public.pdv_cash_sessions
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions;
BEGIN
  SELECT * INTO s FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'O caixa está fechado.'; END IF;
  RETURN s;
END;
$$;

CREATE FUNCTION app.pdv_lock_tab(p_tenant uuid, p_tab uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM public.pdv_tabs WHERE id = p_tab AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conta não encontrada.'; END IF;
  IF v_status <> 'open' THEN RAISE EXCEPTION 'Esta conta já foi fechada.'; END IF;
END;
$$;

-- Mudança que reduz o total não pode deixar a conta com pagamento a mais.
CREATE FUNCTION app.pdv_check_overpaid(p_tab uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.pdv_tab_totals(p_tab) x WHERE x.paid > x.total) THEN
    RAISE EXCEPTION 'O valor já pago ficaria maior que a conta. Estorne um pagamento antes.';
  END IF;
END;
$$;

CREATE FUNCTION app.pdv_close_if_paid(p_tab uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  UPDATE public.pdv_tabs t SET status = 'closed', closed_at = now()
    FROM app.pdv_tab_totals(p_tab) x WHERE t.id = p_tab AND x.paid >= x.total;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.pdv_tables SET call_at = NULL WHERE id = (SELECT table_id FROM public.pdv_tabs WHERE id = p_tab);
  RETURN true;
END;
$$;

-- Cardápio visível (cliente e garçom). Categorias na ordem do menor sort_order dos itens.
CREATE FUNCTION app.pdv_menu(p_tenant uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'category', i.category, 'name', i.name, 'description', i.description,
           'price', i.price, 'photo', i.photo_path, 'available', i.available, 'brand', o.name)
         ORDER BY i.min_sort, i.category, i.sort_order, i.name), '[]'::jsonb)
    FROM (SELECT x.*, min(x.sort_order) OVER (PARTITION BY x.category) AS min_sort FROM public.pdv_items x
           WHERE x.tenant_id = p_tenant AND x.archived_at IS NULL) i
    JOIN public.operations o ON o.id = i.operation_id;
$$;

-- Conta com pedidos e totais (cliente e garçom).
CREATE FUNCTION app.pdv_tab_json(p_tab uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', t.id, 'table_id', t.table_id, 'label', t.label, 'opened_at', t.opened_at,
    'bill_requested_at', t.bill_requested_at, 'service_pct', t.service_pct,
    'subtotal', x.subtotal, 'discount', x.discount, 'service', x.service, 'total', x.total, 'paid', x.paid,
    'orders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'sector', o.sector, 'status', o.status,
        'origin', o.origin, 'by', o.by_name, 'created_at', o.created_at,
        'items', (SELECT jsonb_agg(jsonb_build_object('name', i.name, 'qty', i.qty, 'total', i.line_total, 'notes', i.notes,
                    'cancelled', i.cancelled_at IS NOT NULL) ORDER BY i.name) FROM public.pdv_order_items i WHERE i.order_id = o.id))
        ORDER BY o.created_at DESC, o.sector) FROM public.pdv_orders o WHERE o.tab_id = t.id), '[]'::jsonb))
    FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x WHERE t.id = p_tab;
$$;

-- =====================================================================
-- 5. RPCs do atendimento (caixa e garçom)
-- =====================================================================
CREATE FUNCTION public.pdv_open_tab(p_tenant uuid, p_table uuid, p_label text, p_by text)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions; v_label text; v_id uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  IF p_table IS NOT NULL THEN
    SELECT label INTO v_label FROM public.pdv_tables WHERE id = p_table AND tenant_id = p_tenant AND active;
    IF NOT FOUND THEN RAISE EXCEPTION 'Mesa não encontrada.'; END IF;
    SELECT id INTO v_id FROM public.pdv_tabs WHERE table_id = p_table AND status = 'open';
    IF FOUND THEN RETURN v_id; END IF;  -- outra pessoa acabou de abrir
  ELSE
    v_label := nullif(trim(p_label), '');
    IF v_label IS NULL THEN RAISE EXCEPTION 'Informe o nome da comanda.'; END IF;
  END IF;
  -- Balcão/comanda avulsa nasce sem taxa de serviço; o caixa pode incluir.
  INSERT INTO public.pdv_tabs (tenant_id, session_id, table_id, label, service_pct, opened_by_name)
  SELECT p_tenant, s.id, p_table, left(v_label, 60), CASE WHEN p_table IS NULL THEN 0 ELSE c.service_pct END, p_by
    FROM public.pdv_settings c WHERE c.tenant_id = p_tenant
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- p_items = [{ id, qty, notes? }]. Preço, nome e setor vêm sempre do cadastro.
CREATE FUNCTION public.pdv_add_order(p_tenant uuid, p_tab uuid, p_origin text, p_by text, p_key uuid, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions; v_number int; v_sector text; v_order uuid; v_missing text;
BEGIN
  s := app.pdv_session(p_tenant);
  -- Reenvio (sinal ruim, toque duplo): devolve o pedido já gravado, mesmo com a conta já fechada.
  SELECT min(number) INTO v_number FROM public.pdv_orders WHERE tab_id = p_tab AND tenant_id = p_tenant AND client_key = p_key;
  IF v_number IS NOT NULL THEN RETURN jsonb_build_object('number', v_number); END IF;
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);

  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Escolha pelo menos um item.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int) WHERE l.qty IS NULL OR l.qty NOT BETWEEN 1 AND 99) THEN
    RAISE EXCEPTION 'Quantidade inválida.';
  END IF;
  SELECT coalesce(max(i.name), 'Um dos itens') INTO v_missing
    FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int)
    LEFT JOIN public.pdv_items i ON i.id = l.id AND i.tenant_id = p_tenant
   WHERE i.id IS NULL OR i.archived_at IS NOT NULL OR NOT i.available
  HAVING count(*) > 0;
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION '% não está mais disponível. Atualize o cardápio.', v_missing; END IF;

  UPDATE public.pdv_cash_sessions SET last_number = last_number + 1 WHERE id = s.id RETURNING last_number INTO v_number;
  FOR v_sector IN SELECT DISTINCT i.sector FROM jsonb_to_recordset(p_items) AS l(id uuid) JOIN public.pdv_items i ON i.id = l.id LOOP
    INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, client_key)
    VALUES (p_tenant, s.id, p_tab, v_number, v_sector, p_origin, p_by, p_key) RETURNING id INTO v_order;
    INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes)
    SELECT p_tenant, v_order, p_tab, i.id, i.operation_id, i.name, i.price, l.qty, left(nullif(trim(l.notes), ''), 200)
      FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int, notes text) JOIN public.pdv_items i ON i.id = l.id WHERE i.sector = v_sector;
  END LOOP;
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = p_tab AND bill_requested_at IS NOT NULL;
  RETURN jsonb_build_object('number', v_number);
END;
$$;

CREATE FUNCTION public.pdv_order_status(p_tenant uuid, p_order uuid, p_status text)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('new', 'preparing', 'ready', 'delivered') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  UPDATE public.pdv_orders SET status = p_status WHERE id = p_order AND tenant_id = p_tenant AND status <> 'cancelled';
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado ou cancelado.'; END IF;
END;
$$;

CREATE FUNCTION public.pdv_request_bill(p_tenant uuid, p_tab uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  UPDATE public.pdv_tabs SET bill_requested_at = coalesce(bill_requested_at, now()) WHERE id = p_tab;
END;
$$;

CREATE FUNCTION public.pdv_clear_call(p_tenant uuid, p_table uuid)
RETURNS void
LANGUAGE sql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  UPDATE public.pdv_tables SET call_at = NULL WHERE id = p_table AND tenant_id = p_tenant;
$$;

CREATE FUNCTION public.pdv_move_tab(p_tenant uuid, p_tab uuid, p_table uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_label text;
BEGIN
  PERFORM app.pdv_session(p_tenant);
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  SELECT label INTO v_label FROM public.pdv_tables WHERE id = p_table AND tenant_id = p_tenant AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Mesa não encontrada.'; END IF;
  IF EXISTS (SELECT 1 FROM public.pdv_tabs WHERE table_id = p_table AND status = 'open') THEN
    RAISE EXCEPTION 'Essa mesa já está ocupada.';
  END IF;
  UPDATE public.pdv_tabs SET table_id = p_table, label = v_label WHERE id = p_tab;
END;
$$;

-- =====================================================================
-- 6. RPCs só do caixa
-- =====================================================================
CREATE FUNCTION public.pdv_open_cash(p_tenant uuid, p_actor uuid, p_amount numeric)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN RAISE EXCEPTION 'Informe o valor de abertura (pode ser zero).'; END IF;
  INSERT INTO public.pdv_cash_sessions (tenant_id, business_date, opening_amount, opened_by)
  VALUES (p_tenant, (now() AT TIME ZONE 'America/Sao_Paulo')::date, p_amount, p_actor);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'O caixa já está aberto.';
END;
$$;

CREATE FUNCTION public.pdv_cash_move(p_tenant uuid, p_actor uuid, p_kind text, p_amount numeric, p_notes text)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions;
BEGIN
  s := app.pdv_session(p_tenant);
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Informe o valor.'; END IF;
  INSERT INTO public.pdv_cash_movements (tenant_id, session_id, kind, amount, notes, created_by)
  VALUES (p_tenant, s.id, p_kind, p_amount, left(nullif(trim(p_notes), ''), 200), p_actor);
END;
$$;

CREATE FUNCTION public.pdv_cancel_item(p_tenant uuid, p_actor uuid, p_line uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_tab uuid; v_order uuid;
BEGIN
  SELECT tab_id, order_id INTO v_tab, v_order FROM public.pdv_order_items WHERE id = p_line AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_tab);
  IF nullif(trim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo do cancelamento.'; END IF;
  UPDATE public.pdv_order_items SET cancelled_at = now(), cancelled_by = p_actor, cancel_reason = left(trim(p_reason), 200)
   WHERE id = p_line AND cancelled_at IS NULL;
  PERFORM app.pdv_check_overpaid(v_tab);
  UPDATE public.pdv_orders SET status = 'cancelled' WHERE id = v_order
     AND NOT EXISTS (SELECT 1 FROM public.pdv_order_items WHERE order_id = v_order AND cancelled_at IS NULL);
END;
$$;

CREATE FUNCTION public.pdv_set_bill(p_tenant uuid, p_tab uuid, p_service_pct numeric, p_discount numeric)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  IF p_service_pct IS NULL OR p_service_pct NOT BETWEEN 0 AND 30 THEN RAISE EXCEPTION 'Taxa de serviço inválida.'; END IF;
  IF p_discount IS NULL OR p_discount < 0 OR p_discount > (SELECT x.subtotal FROM app.pdv_tab_totals(p_tab) x) THEN
    RAISE EXCEPTION 'O desconto não pode ser maior que o consumo.';
  END IF;
  UPDATE public.pdv_tabs SET service_pct = p_service_pct, discount = p_discount WHERE id = p_tab;
  PERFORM app.pdv_check_overpaid(p_tab);
END;
$$;

CREATE FUNCTION public.pdv_pay(p_tenant uuid, p_actor uuid, p_tab uuid, p_method uuid, p_amount numeric, p_key uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE x record;
BEGIN
  PERFORM app.pdv_session(p_tenant);
  IF EXISTS (SELECT 1 FROM public.pdv_payments WHERE tenant_id = p_tenant AND tab_id = p_tab AND client_key = p_key) THEN  -- reenvio
    RETURN jsonb_build_object('closed', (SELECT status = 'closed' FROM public.pdv_tabs WHERE id = p_tab));
  END IF;
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  IF NOT EXISTS (SELECT 1 FROM public.payment_methods WHERE id = p_method AND tenant_id = p_tenant AND is_active) THEN
    RAISE EXCEPTION 'Forma de pagamento inválida.';
  END IF;
  SELECT * INTO x FROM app.pdv_tab_totals(p_tab);
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'Informe o valor do pagamento.'; END IF;
  IF round(p_amount, 2) > x.total - x.paid THEN RAISE EXCEPTION 'O valor é maior que o que falta pagar.'; END IF;
  INSERT INTO public.pdv_payments (tenant_id, tab_id, payment_method_id, amount, client_key, created_by)
  VALUES (p_tenant, p_tab, p_method, round(p_amount, 2), p_key, p_actor);
  RETURN jsonb_build_object('closed', app.pdv_close_if_paid(p_tab));
END;
$$;

CREATE FUNCTION public.pdv_void_payment(p_tenant uuid, p_actor uuid, p_payment uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_tab uuid;
BEGIN
  SELECT tab_id INTO v_tab FROM public.pdv_payments WHERE id = p_payment AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pagamento não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_tab);
  UPDATE public.pdv_payments SET voided_at = now(), voided_by = p_actor WHERE id = p_payment AND voided_at IS NULL;
END;
$$;

-- Fecha conta sem saldo (mesa aberta por engano, tudo cancelado ou desconto total).
CREATE FUNCTION public.pdv_close_tab(p_tenant uuid, p_tab uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  PERFORM app.pdv_session(p_tenant);
  PERFORM app.pdv_lock_tab(p_tenant, p_tab);
  IF NOT app.pdv_close_if_paid(p_tab) THEN RAISE EXCEPTION 'Ainda falta pagar esta conta.'; END IF;
END;
$$;

-- Reabre conta fechada por engano, enquanto o caixa não fecha.
CREATE FUNCTION public.pdv_reopen_tab(p_tenant uuid, p_tab uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions;
BEGIN
  s := app.pdv_session(p_tenant);
  UPDATE public.pdv_tabs SET status = 'open', closed_at = NULL
   WHERE id = p_tab AND tenant_id = p_tenant AND session_id = s.id AND status = 'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Só dá para reabrir contas do caixa atual.'; END IF;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'A mesa já tem outra conta aberta. Mude essa conta de mesa antes.';
END;
$$;

-- Fecha o caixa e lança no Faturamento. Rateio por comanda: cada pagamento é dividido entre as
-- marcas na proporção do consumo, descontada a taxa de serviço. A diferença de centavos do
-- arredondamento vai para a maior linha, então a soma bate com consumo − descontos.
CREATE FUNCTION public.pdv_close_cash(p_tenant uuid, p_actor uuid, p_counted numeric)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions; v_open int; v_cash numeric; v_expected numeric; v_diff numeric; v_summary jsonb; r record; v_entry uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  IF p_counted IS NULL OR p_counted < 0 THEN RAISE EXCEPTION 'Informe o dinheiro contado na gaveta.'; END IF;
  SELECT count(*) INTO v_open FROM public.pdv_tabs WHERE session_id = s.id AND status = 'open';
  IF v_open > 0 THEN RAISE EXCEPTION 'Contas ainda abertas: %. Feche todas antes de fechar o caixa.', v_open; END IF;

  CREATE TEMP TABLE _pdv_tot ON COMMIT DROP AS
    SELECT t.id AS tab_id, x.* FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x WHERE t.session_id = s.id;
  CREATE TEMP TABLE _pdv_rev ON COMMIT DROP AS
    SELECT o.operation_id, p.payment_method_id,
           round(sum(p.amount * (t.subtotal - t.discount) / t.total * o.v / t.subtotal), 2) AS amount
      FROM _pdv_tot t
      JOIN public.pdv_payments p ON p.tab_id = t.tab_id AND p.voided_at IS NULL
      JOIN (SELECT i.tab_id, i.operation_id, sum(i.line_total) v FROM public.pdv_order_items i
             WHERE i.cancelled_at IS NULL GROUP BY 1, 2) o ON o.tab_id = t.tab_id
     WHERE t.total > 0
     GROUP BY 1, 2;
  v_diff := (SELECT coalesce(sum(subtotal - discount), 0) FROM _pdv_tot) - (SELECT coalesce(sum(amount), 0) FROM _pdv_rev);
  UPDATE _pdv_rev SET amount = amount + v_diff
   WHERE (operation_id, payment_method_id) = (SELECT operation_id, payment_method_id FROM _pdv_rev ORDER BY amount DESC LIMIT 1);

  FOR r IN
    SELECT v.operation_id, (SELECT count(DISTINCT i.tab_id) FROM public.pdv_order_items i JOIN _pdv_tot t ON t.tab_id = i.tab_id
                             WHERE i.operation_id = v.operation_id AND i.cancelled_at IS NULL) AS n
      FROM _pdv_rev v GROUP BY 1
  LOOP
    -- Segundo caixa no mesmo dia soma no lançamento que o primeiro criou.
    INSERT INTO public.revenue_entries (tenant_id, operation_id, business_date, source, orders_count, status, notes)
    VALUES (p_tenant, r.operation_id, s.business_date, 'pdv', r.n, 'confirmed', 'Lançado pelo fechamento de caixa do PDV')
    ON CONFLICT (tenant_id, operation_id, business_date, source, (COALESCE(shift_id, '00000000-0000-0000-0000-000000000000'::uuid)))
    DO UPDATE SET orders_count = public.revenue_entries.orders_count + EXCLUDED.orders_count
    RETURNING id INTO v_entry;
    INSERT INTO public.revenue_payment_breakdown (revenue_entry_id, payment_method_id, amount)
    SELECT v_entry, payment_method_id, amount FROM _pdv_rev WHERE operation_id = r.operation_id AND amount > 0
    ON CONFLICT (revenue_entry_id, payment_method_id)
    DO UPDATE SET amount = public.revenue_payment_breakdown.amount + EXCLUDED.amount;
  END LOOP;

  SELECT coalesce(sum(p.amount), 0) INTO v_cash
    FROM public.pdv_payments p JOIN _pdv_tot t ON t.tab_id = p.tab_id JOIN public.payment_methods m ON m.id = p.payment_method_id
   WHERE p.voided_at IS NULL AND m.slug::text = 'dinheiro';
  v_expected := s.opening_amount + v_cash + (SELECT coalesce(sum(CASE kind WHEN 'supply' THEN amount ELSE -amount END), 0)
                                               FROM public.pdv_cash_movements WHERE session_id = s.id);
  SELECT jsonb_build_object('tabs', count(*) FILTER (WHERE subtotal > 0), 'subtotal', coalesce(sum(subtotal), 0),
           'discount', coalesce(sum(discount), 0), 'service', coalesce(sum(service), 0), 'total', coalesce(sum(total), 0),
           'methods', (SELECT coalesce(jsonb_agg(jsonb_build_object('label', q.label, 'amount', q.v) ORDER BY q.v DESC), '[]'::jsonb)
                         FROM (SELECT m.label, sum(p.amount) v FROM public.pdv_payments p JOIN _pdv_tot t2 ON t2.tab_id = p.tab_id
                                 JOIN public.payment_methods m ON m.id = p.payment_method_id WHERE p.voided_at IS NULL GROUP BY 1) q))
    INTO v_summary FROM _pdv_tot;
  UPDATE public.pdv_cash_sessions SET closed_at = now(), closed_by = p_actor, expected_cash = v_expected,
         counted_cash = p_counted, summary = v_summary WHERE id = s.id;
  DROP TABLE _pdv_tot;
  DROP TABLE _pdv_rev;
  RETURN v_summary || jsonb_build_object('expected_cash', v_expected, 'counted_cash', p_counted);
END;
$$;

-- Cadastro do garçom (o PIN só existe como hash).
CREATE FUNCTION public.pdv_waiter_save(p_tenant uuid, p_id uuid, p_name text, p_pin text, p_active boolean)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'extensions', 'pg_temp'
AS $$
DECLARE v_name text := trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
BEGIN
  IF length(v_name) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'Informe o nome do garçom.'; END IF;
  IF p_pin IS NOT NULL AND p_pin !~ '^\d{4}$' THEN RAISE EXCEPTION 'O PIN precisa ter 4 números.'; END IF;
  IF p_id IS NULL THEN
    IF p_pin IS NULL THEN RAISE EXCEPTION 'Informe o PIN de 4 números.'; END IF;
    INSERT INTO public.pdv_waiters (tenant_id, name, pin_hash) VALUES (p_tenant, v_name, crypt(p_pin, gen_salt('bf')));
    RETURN;
  END IF;
  UPDATE public.pdv_waiters SET name = v_name, active = coalesce(p_active, active), misses = 0, locked_until = NULL,
         pin_hash = CASE WHEN p_pin IS NULL THEN pin_hash ELSE crypt(p_pin, gen_salt('bf')) END
   WHERE id = p_id AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Garçom não encontrado.'; END IF;
  -- PIN novo ou desativação derruba os celulares conectados.
  IF p_pin IS NOT NULL OR p_active IS FALSE THEN DELETE FROM public.pdv_waiter_sessions WHERE waiter_id = p_id; END IF;
END;
$$;

-- =====================================================================
-- 7. RPCs do garçom (link + PIN)
-- =====================================================================
CREATE FUNCTION public.pdv_waiter_names(p_link uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('title', s.title, 'waiters', coalesce((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name) ORDER BY w.name)
           FROM public.pdv_waiters w WHERE w.tenant_id = s.tenant_id AND w.active), '[]'::jsonb))
    FROM public.pdv_settings s WHERE s.waiter_link = p_link;
$$;

-- Devolve ok | wrong | locked (não usa RAISE: o contador de erros precisa ser gravado).
CREATE FUNCTION public.pdv_waiter_login(p_link uuid, p_waiter uuid, p_pin text, p_token_hash text)
RETURNS text
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'extensions', 'pg_temp'
AS $$
DECLARE w public.pdv_waiters;
BEGIN
  SELECT x.* INTO w FROM public.pdv_waiters x JOIN public.pdv_settings s ON s.tenant_id = x.tenant_id
   WHERE x.id = p_waiter AND x.active AND s.waiter_link = p_link FOR UPDATE OF x;
  IF NOT FOUND THEN RETURN 'wrong'; END IF;
  IF w.locked_until > now() THEN RETURN 'locked'; END IF;
  IF crypt(coalesce(p_pin, ''), w.pin_hash) <> w.pin_hash THEN
    UPDATE public.pdv_waiters SET misses = CASE WHEN misses >= 4 THEN 0 ELSE misses + 1 END,
           locked_until = CASE WHEN misses >= 4 THEN now() + interval '15 minutes' END WHERE id = w.id;
    RETURN CASE WHEN w.misses >= 4 THEN 'locked' ELSE 'wrong' END;
  END IF;
  UPDATE public.pdv_waiters SET misses = 0, locked_until = NULL WHERE id = w.id;
  DELETE FROM public.pdv_waiter_sessions WHERE expires_at < now();
  INSERT INTO public.pdv_waiter_sessions (token_hash, waiter_id, expires_at) VALUES (p_token_hash, w.id, now() + interval '16 hours');
  RETURN 'ok';
END;
$$;

CREATE FUNCTION public.pdv_waiter_session(p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('tenant', w.tenant_id, 'name', w.name)
    FROM public.pdv_waiter_sessions s JOIN public.pdv_waiters w ON w.id = s.waiter_id
   WHERE s.token_hash = p_token_hash AND s.expires_at > now() AND w.active;
$$;

CREATE FUNCTION public.pdv_waiter_state(p_tenant uuid, p_menu boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object(
    'cash_open', EXISTS (SELECT 1 FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL),
    'tables', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'label', label, 'call_at', call_at) ORDER BY sort_order, label)
                          FROM public.pdv_tables WHERE tenant_id = p_tenant AND active), '[]'::jsonb),
    'tabs', coalesce((SELECT jsonb_agg(app.pdv_tab_json(id) ORDER BY opened_at) FROM public.pdv_tabs WHERE tenant_id = p_tenant AND status = 'open'), '[]'::jsonb))
    || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(p_tenant)) ELSE '{}'::jsonb END;
$$;

-- =====================================================================
-- 8. RPCs do cliente (QR da mesa)
-- =====================================================================
CREATE FUNCTION public.pdv_table_state(p_token uuid, p_menu boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('title', s.title, 'table', t.label, 'ordering', s.qr_ordering, 'called', t.call_at IS NOT NULL,
           'tab', (SELECT app.pdv_tab_json(b.id) FROM public.pdv_tabs b WHERE b.table_id = t.id AND b.status = 'open'))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(t.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_tables t JOIN public.pdv_settings s ON s.tenant_id = t.tenant_id
   WHERE t.token = p_token AND t.active;
$$;

CREATE FUNCTION public.pdv_table_call(p_token uuid)
RETURNS void
LANGUAGE sql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  UPDATE public.pdv_tables SET call_at = coalesce(call_at, now()) WHERE token = p_token AND active;
$$;

CREATE FUNCTION public.pdv_table_bill(p_token uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE t record;
BEGIN
  SELECT b.id, b.tenant_id INTO t FROM public.pdv_tables x JOIN public.pdv_tabs b ON b.table_id = x.id AND b.status = 'open'
   WHERE x.token = p_token AND x.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Esta mesa não tem conta aberta.'; END IF;
  PERFORM public.pdv_request_bill(t.tenant_id, t.id);
END;
$$;

CREATE FUNCTION public.pdv_table_order(p_token uuid, p_key uuid, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_table public.pdv_tables; t public.pdv_tabs;
BEGIN
  SELECT * INTO v_table FROM public.pdv_tables WHERE token = p_token AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este QR code não vale mais. Chame o garçom.'; END IF;
  IF NOT (SELECT qr_ordering FROM public.pdv_settings WHERE tenant_id = v_table.tenant_id) THEN
    RAISE EXCEPTION 'Os pedidos pelo celular estão desligados. Chame o garçom.';
  END IF;
  PERFORM 1 FROM public.pdv_cash_sessions WHERE tenant_id = v_table.tenant_id AND closed_at IS NULL FOR UPDATE;  -- trava: caixa → comanda
  SELECT * INTO t FROM public.pdv_tabs WHERE table_id = v_table.id AND status = 'open' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'A mesa ainda não foi aberta. Chame o garçom.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pdv_orders WHERE tab_id = t.id AND client_key = p_key) THEN
    IF t.bill_requested_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.pdv_payments WHERE tab_id = t.id AND voided_at IS NULL) THEN
      RAISE EXCEPTION 'A conta já foi pedida. Para pedir mais, chame o garçom.';
    END IF;
    IF (SELECT count(DISTINCT client_key) FROM public.pdv_orders
         WHERE tab_id = t.id AND origin = 'qr' AND created_at > now() - interval '5 minutes') >= 8 THEN
      RAISE EXCEPTION 'Muitos pedidos seguidos. Aguarde alguns minutos ou chame o garçom.';
    END IF;
  END IF;
  RETURN public.pdv_add_order(v_table.tenant_id, t.id, 'qr', 'Cliente', p_key, p_items);
END;
$$;

-- =====================================================================
-- 9. GRANTs (CLAUDE.md §5): funções operacionais só para a edge function
-- =====================================================================
GRANT USAGE ON SCHEMA public, app TO service_role;
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace IN ('public'::regnamespace, 'app'::regnamespace) AND p.proname LIKE 'pdv\_%' LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- =====================================================================
-- 10. Primeira unidade: MobyDick Dark Kitchen
-- =====================================================================
INSERT INTO public.pdv_settings (tenant_id, title)
SELECT id, 'MobyDick' FROM public.tenants WHERE id = 'a20b1108-8227-448a-ba5b-9ea8e6261d54';

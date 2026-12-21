-- PDV: complementos dos itens (sabor, molho, adicional…).
--
-- pdv_items.options = grupos do item, na ordem da tela:
--   [{ id, name, min, max, options: [{ id, name, price, available, photo? }] }]
-- O cliente manda só { id, qty } de cada opção; nome, preço e regras vêm do cadastro.
-- pdv_order_items.options = cópia do que foi escolhido: [{ group, name, price, qty }].
-- pdv_order_items.price já inclui os complementos.

CREATE FUNCTION app.pdv_options_ok(p jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE g jsonb; o jsonb; ids text[] := '{}';
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 20 THEN RETURN false; END IF;
  FOR g IN SELECT * FROM jsonb_array_elements(p) LOOP
    IF (length(g->>'id') BETWEEN 1 AND 40 AND length(trim(g->>'name')) BETWEEN 1 AND 80
        AND jsonb_typeof(g->'options') = 'array' AND jsonb_array_length(g->'options') BETWEEN 1 AND 60
        AND (g->>'min')::int BETWEEN 0 AND 100 AND (g->>'max')::int BETWEEN 1 AND 100
        AND (g->>'min')::int <= (g->>'max')::int) IS NOT TRUE THEN RETURN false; END IF;
    FOR o IN SELECT * FROM jsonb_array_elements(g->'options') LOOP
      IF (length(o->>'id') BETWEEN 1 AND 40 AND length(trim(o->>'name')) BETWEEN 1 AND 120
          AND jsonb_typeof(o->'price') = 'number' AND (o->>'price')::numeric BETWEEN 0 AND 99999
          AND jsonb_typeof(o->'available') = 'boolean' AND NOT (o->>'id') = ANY (ids)) IS NOT TRUE THEN RETURN false; END IF;
      ids := ids || (o->>'id');
    END LOOP;
  END LOOP;
  RETURN true;
EXCEPTION WHEN data_exception THEN  -- número malformado, objeto no lugar de lista…
  RETURN false;
END;
$$;

ALTER TABLE public.pdv_items
  ADD COLUMN options jsonb NOT NULL DEFAULT '[]'::jsonb CONSTRAINT pdv_items_options_ok CHECK (app.pdv_options_ok(options));
ALTER TABLE public.pdv_order_items ADD COLUMN options jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Confere as escolhas contra os grupos do item e devolve a cópia com nome e preço.
CREATE FUNCTION app.pdv_pick(p_name text, p_groups jsonb, p_picks jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE v_picks jsonb := coalesce(nullif(p_picks, 'null'::jsonb), '[]'::jsonb); v_bad text; g record; v_n int;
BEGIN
  IF jsonb_typeof(v_picks) <> 'array' OR jsonb_array_length(v_picks) > 100
     OR (SELECT count(*) <> count(DISTINCT x.id) OR bool_or(x.qty IS NULL OR x.qty NOT BETWEEN 1 AND 99)
           FROM jsonb_to_recordset(v_picks) AS x(id text, qty int)) THEN
    RAISE EXCEPTION 'Complemento inválido em %.', p_name;
  END IF;

  SELECT coalesce(max(o.name), 'Um complemento') INTO v_bad
    FROM jsonb_to_recordset(v_picks) AS x(id text, qty int)
    LEFT JOIN (SELECT o.* FROM jsonb_array_elements(p_groups) e(grp), jsonb_to_recordset(e.grp->'options') AS o(id text, name text, available boolean)) o ON o.id = x.id
   WHERE o.id IS NULL OR NOT o.available
  HAVING count(*) > 0;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '% não está mais disponível em %. Atualize o cardápio.', v_bad, p_name; END IF;

  FOR g IN SELECT * FROM jsonb_to_recordset(p_groups) AS r(name text, min int, max int, options jsonb) LOOP
    SELECT coalesce(sum(x.qty), 0) INTO v_n
      FROM jsonb_to_recordset(v_picks) AS x(id text, qty int) JOIN jsonb_to_recordset(g.options) AS o(id text) ON o.id = x.id;
    IF v_n < g.min THEN RAISE EXCEPTION '%: escolha % em "%".', p_name, g.min, g.name; END IF;
    IF v_n > g.max THEN RAISE EXCEPTION '%: no máximo % em "%".', p_name, g.max, g.name; END IF;
  END LOOP;

  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('group', e.grp->>'name', 'name', o.opt->>'name', 'price', o.opt->'price', 'qty', x.qty) ORDER BY e.n, o.n), '[]'::jsonb)
            FROM jsonb_array_elements(p_groups) WITH ORDINALITY e(grp, n)
           CROSS JOIN LATERAL jsonb_array_elements(e.grp->'options') WITH ORDINALITY o(opt, n)
            JOIN jsonb_to_recordset(v_picks) AS x(id text, qty int) ON x.id = o.opt->>'id');
END;
$$;

GRANT USAGE ON SCHEMA app TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION app.pdv_options_ok(jsonb), app.pdv_pick(text, jsonb, jsonb) TO authenticated, anon, service_role;

-- Igual à versão de 20261221120000, com options.
CREATE OR REPLACE FUNCTION app.pdv_menu(p_tenant uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'category', i.category, 'name', i.name, 'description', i.description,
           'price', i.price, 'photo', i.photo_path, 'available', i.available, 'brand', o.name, 'options', i.options)
         ORDER BY i.min_sort, i.category, i.sort_order, i.name), '[]'::jsonb)
    FROM (SELECT x.*, min(x.sort_order) OVER (PARTITION BY x.category) AS min_sort FROM public.pdv_items x
           WHERE x.tenant_id = p_tenant AND x.archived_at IS NULL) i
    JOIN public.operations o ON o.id = i.operation_id;
$$;

CREATE OR REPLACE FUNCTION app.pdv_tab_json(p_tab uuid)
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
        'items', (SELECT jsonb_agg(jsonb_build_object('name', i.name, 'qty', i.qty, 'total', i.line_total, 'notes', i.notes, 'options', i.options,
                    'cancelled', i.cancelled_at IS NOT NULL) ORDER BY i.name) FROM public.pdv_order_items i WHERE i.order_id = o.id))
        ORDER BY o.created_at DESC, o.sector) FROM public.pdv_orders o WHERE o.tab_id = t.id), '[]'::jsonb))
    FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x WHERE t.id = p_tab;
$$;

-- p_items = [{ id, qty, notes?, options?: [{ id, qty }] }]. Preço, nome e setor vêm sempre do cadastro.
CREATE OR REPLACE FUNCTION public.pdv_add_order(p_tenant uuid, p_tab uuid, p_origin text, p_by text, p_key uuid, p_items jsonb)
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
    INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes, options)
    SELECT p_tenant, v_order, p_tab, i.id, i.operation_id, i.name,
           i.price + coalesce((SELECT sum(c.price * c.qty) FROM jsonb_to_recordset(k.picked) AS c(price numeric, qty int)), 0),
           l.qty, left(nullif(trim(l.notes), ''), 200), k.picked
      FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int, notes text, options jsonb) JOIN public.pdv_items i ON i.id = l.id
     CROSS JOIN LATERAL (SELECT app.pdv_pick(i.name, i.options, l.options) AS picked) k
     WHERE i.sector = v_sector;
  END LOOP;
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = p_tab AND bill_requested_at IS NOT NULL;
  RETURN jsonb_build_object('number', v_number);
END;
$$;

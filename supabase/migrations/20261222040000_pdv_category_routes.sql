-- PDV: cada categoria do cardápio escolhe se o pedido vai para a tela da cozinha, se imprime e em qual impressora.
-- routes: {"Bebidas": {"kds": false, "print": true, "printer": "ELGIN i8"}}. Sem registro = tela + impressora padrão.
-- printers: nomes das impressoras do computador, enviados pelo programa do Windows.
ALTER TABLE public.pdv_settings
  ADD COLUMN routes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(routes) = 'object'),
  ADD COLUMN printers jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(printers) = 'array');
GRANT UPDATE (routes, printers) ON public.pdv_settings TO authenticated;

-- O destino fica gravado no pedido: mudar a categoria só vale para os próximos. printer NULL = impressora padrão do programa.
ALTER TABLE public.pdv_orders
  ADD COLUMN kds boolean NOT NULL DEFAULT true,
  ADD COLUMN print boolean NOT NULL DEFAULT true,
  ADD COLUMN printer text;
ALTER TABLE public.pdv_orders DROP CONSTRAINT pdv_orders_tab_id_client_key_sector_key;
CREATE UNIQUE INDEX pdv_orders_send_key ON public.pdv_orders (tab_id, client_key, sector, kds, print, coalesce(printer, ''));

CREATE FUNCTION app.pdv_route(p_routes jsonb, p_category text)
 RETURNS TABLE (kds boolean, print boolean, printer text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  SELECT r->>'kds' IS DISTINCT FROM 'false', r->>'print' IS DISTINCT FROM 'false',
         CASE WHEN r->>'print' IS DISTINCT FROM 'false' THEN left(nullif(trim(r->>'printer'), ''), 200) END
    FROM (SELECT p_routes->p_category AS r) x;
$$;

-- Igual à anterior + separa por destino. Fora da tela da cozinha, o pedido já nasce entregue (não ocupa vaga nem fila).
CREATE OR REPLACE FUNCTION public.pdv_add_order(p_tenant uuid, p_tab uuid, p_origin text, p_by text, p_key uuid, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE s public.pdv_cash_sessions; v_number int; v_routes jsonb; v record; v_order uuid; v_missing text;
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
  SELECT routes INTO v_routes FROM public.pdv_settings WHERE tenant_id = p_tenant; -- lido uma vez: mudar no meio não perde item
  FOR v IN SELECT DISTINCT i.sector, r.kds, r.print, r.printer
             FROM jsonb_to_recordset(p_items) AS l(id uuid) JOIN public.pdv_items i ON i.id = l.id
            CROSS JOIN LATERAL app.pdv_route(v_routes, i.category) r LOOP
    INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, client_key, kds, print, printer, status)
    VALUES (p_tenant, s.id, p_tab, v_number, v.sector, p_origin, p_by, p_key, v.kds, v.print, v.printer, CASE WHEN v.kds THEN 'new' ELSE 'delivered' END)
    RETURNING id INTO v_order;
    INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes, options)
    SELECT p_tenant, v_order, p_tab, i.id, i.operation_id, i.name,
           i.price + coalesce((SELECT sum(c.price * c.qty) FROM jsonb_to_recordset(k.picked) AS c(price numeric, qty int)), 0),
           l.qty, left(nullif(trim(l.notes), ''), 200), k.picked
      FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int, notes text, options jsonb) JOIN public.pdv_items i ON i.id = l.id
     CROSS JOIN LATERAL app.pdv_route(v_routes, i.category) r
     CROSS JOIN LATERAL (SELECT app.pdv_pick(i.name, i.options, l.options) AS picked) k
     WHERE i.sector = v.sector AND r.kds = v.kds AND r.print = v.print AND r.printer IS NOT DISTINCT FROM v.printer;
  END LOOP;
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = p_tab AND bill_requested_at IS NOT NULL;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  RETURN jsonb_build_object('number', v_number);
END;
$$;

-- Igual à anterior + 'sent' para o pedido que não passa pela tela (ninguém marca entrega dele).
CREATE OR REPLACE FUNCTION app.pdv_tab_json(p_tab uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  SELECT jsonb_build_object('id', t.id, 'table_id', t.table_id, 'label', t.label, 'opened_at', t.opened_at,
    'bill_requested_at', t.bill_requested_at, 'service_pct', t.service_pct,
    'subtotal', x.subtotal, 'discount', x.discount, 'service', x.service, 'total', x.total, 'paid', x.paid,
    'orders', coalesce((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'number', o.number, 'sector', o.sector,
        'status', CASE WHEN NOT o.kds AND o.status = 'delivered' THEN 'sent' ELSE o.status END,
        'origin', o.origin, 'by', o.by_name, 'created_at', o.created_at,
        'items', (SELECT jsonb_agg(jsonb_build_object('name', i.name, 'qty', i.qty, 'total', i.line_total, 'notes', i.notes, 'options', i.options,
                    'cancelled', i.cancelled_at IS NOT NULL) ORDER BY i.name) FROM public.pdv_order_items i WHERE i.order_id = o.id))
        ORDER BY o.created_at DESC, o.sector) FROM public.pdv_orders o WHERE o.tab_id = t.id), '[]'::jsonb))
    FROM public.pdv_tabs t CROSS JOIN LATERAL app.pdv_tab_totals(t.id) x WHERE t.id = p_tab;
$$;

REVOKE EXECUTE ON FUNCTION app.pdv_route(jsonb, text), app.pdv_tab_json(uuid), public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_route(jsonb, text), app.pdv_tab_json(uuid), public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

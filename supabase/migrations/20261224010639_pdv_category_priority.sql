-- PDV: categoria com prioridade (entradas, sobremesas). Os pedidos dela passam na frente dos outros na
-- fila da cozinha; entre eles vale a ordem de chegada. A prioridade dada à mão (priority_at) continua acima.
-- Vale para os próximos pedidos: o valor é copiado de pdv_settings.routes[categoria].fast no lançamento.
ALTER TABLE public.pdv_orders ADD COLUMN IF NOT EXISTS fast boolean NOT NULL DEFAULT false;

DROP INDEX public.pdv_orders_send_key;
CREATE UNIQUE INDEX pdv_orders_send_key ON public.pdv_orders (tab_id, client_key, sector, kds, print, coalesce(printer, ''), fast);

-- Mesma regra de pdvRoute (lib-pdv.js). Sem registro: tela da cozinha + impressora padrão, sem prioridade.
DROP FUNCTION app.pdv_route(jsonb, text);
CREATE FUNCTION app.pdv_route(p_routes jsonb, p_category text)
RETURNS TABLE (kds boolean, print boolean, printer text, fast boolean)
LANGUAGE sql IMMUTABLE SET search_path = 'app', 'public', 'pg_temp' AS $$
  SELECT r->>'kds' IS DISTINCT FROM 'false', r->>'print' IS DISTINCT FROM 'false',
         CASE WHEN r->>'print' IS DISTINCT FROM 'false' THEN left(nullif(trim(r->>'printer'), ''), 200) END,
         r->>'fast' IS NOT DISTINCT FROM 'true' AND r->>'kds' IS DISTINCT FROM 'false'
    FROM (SELECT p_routes->p_category AS r) x;
$$;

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
  FOR v IN SELECT DISTINCT i.sector, r.kds, r.print, r.printer, r.fast
             FROM jsonb_to_recordset(p_items) AS l(id uuid) JOIN public.pdv_items i ON i.id = l.id
            CROSS JOIN LATERAL app.pdv_route(v_routes, i.category) r LOOP
    INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, client_key, kds, print, printer, fast, status)
    VALUES (p_tenant, s.id, p_tab, v_number, v.sector, p_origin, p_by, p_key, v.kds, v.print, v.printer, v.fast, CASE WHEN v.kds THEN 'new' ELSE 'delivered' END)
    RETURNING id INTO v_order;
    INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes, options)
    SELECT p_tenant, v_order, p_tab, i.id, i.operation_id, i.name,
           i.price + coalesce((SELECT sum(c.price * c.qty) FROM jsonb_to_recordset(k.picked) AS c(price numeric, qty int)), 0),
           l.qty, left(nullif(trim(l.notes), ''), 200), k.picked
      FROM jsonb_to_recordset(p_items) AS l(id uuid, qty int, notes text, options jsonb) JOIN public.pdv_items i ON i.id = l.id
     CROSS JOIN LATERAL app.pdv_route(v_routes, i.category) r
     CROSS JOIN LATERAL (SELECT app.pdv_pick(i.name, i.options, l.options) AS picked) k
     WHERE i.sector = v.sector AND r.kds = v.kds AND r.print = v.print AND r.printer IS NOT DISTINCT FROM v.printer AND r.fast = v.fast;
  END LOOP;
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = p_tab AND bill_requested_at IS NOT NULL;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  RETURN jsonb_build_object('number', v_number);
END;
$$;

-- Mesma ordem de pdvQueue (lib-pdv.js).
CREATE OR REPLACE FUNCTION app.pdv_kds_fill(p_tenant uuid, p_session uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  UPDATE public.pdv_orders o SET status = 'preparing', started_at = now()
    FROM (SELECT q.id, q.sector, row_number() OVER (PARTITION BY q.sector ORDER BY q.priority_at DESC NULLS LAST, q.fast DESC, q.created_at, q.number, q.id) AS pos
            FROM public.pdv_orders q WHERE q.session_id = p_session AND q.status = 'new') f
   WHERE o.id = f.id
     AND f.pos <= (SELECT kds_slots FROM public.pdv_settings WHERE tenant_id = p_tenant)
                  - (SELECT count(*) FROM public.pdv_orders b WHERE b.session_id = p_session AND b.sector = f.sector AND b.status = 'preparing');
$function$;

CREATE OR REPLACE FUNCTION public.pdv_move_item(p_tenant uuid, p_actor uuid, p_by text, p_line uuid, p_table uuid, p_tab uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; i public.pdv_order_items; v_to uuid; v_from_label text; v_to_label text; v_order uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  IF nullif(trim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo da transferência.'; END IF;
  SELECT * INTO i FROM public.pdv_order_items WHERE id = p_line AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, i.tab_id);
  SELECT * INTO i FROM public.pdv_order_items WHERE id = p_line FOR UPDATE; -- de novo, já com a conta travada
  IF i.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Este item já foi cancelado ou transferido.'; END IF;

  IF p_table IS NULL AND p_tab IS NULL THEN RAISE EXCEPTION 'Escolha a mesa de destino.'; END IF;
  v_to := CASE WHEN p_table IS NOT NULL THEN public.pdv_open_tab(p_tenant, p_table, NULL, p_by) ELSE p_tab END;
  IF v_to = i.tab_id THEN RAISE EXCEPTION 'O item já está nesta conta.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_to);
  SELECT label INTO v_from_label FROM public.pdv_tabs WHERE id = i.tab_id;
  SELECT label INTO v_to_label FROM public.pdv_tabs WHERE id = v_to;

  INSERT INTO public.pdv_orders (tenant_id, session_id, tab_id, number, sector, origin, by_name, status, client_key, created_at, priority_at, started_at, ready_at, kds, print, printer, fast)
  SELECT tenant_id, session_id, v_to, number, sector, origin, by_name, status, gen_random_uuid(), created_at, priority_at, started_at, ready_at, kds, false, printer, fast
    FROM public.pdv_orders WHERE id = i.order_id
  RETURNING id INTO v_order;
  INSERT INTO public.pdv_order_items (tenant_id, order_id, tab_id, item_id, operation_id, name, price, qty, notes, options, moved_from)
  VALUES (i.tenant_id, v_order, v_to, i.item_id, i.operation_id, i.name, i.price, i.qty, i.notes, i.options, v_from_label);

  UPDATE public.pdv_order_items SET cancelled_at = now(), cancelled_by = p_actor, cancel_reason = left(trim(p_reason), 200), moved_to = v_to_label
   WHERE id = p_line;
  PERFORM app.pdv_check_overpaid(i.tab_id);
  UPDATE public.pdv_orders SET status = 'cancelled' WHERE id = i.order_id
     AND NOT EXISTS (SELECT 1 FROM public.pdv_order_items WHERE order_id = i.order_id AND cancelled_at IS NULL);
  UPDATE public.pdv_tabs SET bill_requested_at = NULL WHERE id = v_to AND bill_requested_at IS NOT NULL; -- a conta mudou
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  PERFORM app.pdv_close_if_empty(i.tab_id);
END;
$function$;

REVOKE EXECUTE ON FUNCTION app.pdv_route(jsonb, text), app.pdv_kds_fill(uuid, uuid), public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb),
  public.pdv_move_item(uuid, uuid, text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_route(jsonb, text), app.pdv_kds_fill(uuid, uuid), public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb),
  public.pdv_move_item(uuid, uuid, text, uuid, uuid, uuid, text) TO service_role;

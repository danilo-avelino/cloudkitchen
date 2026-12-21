-- PDV: fila da cozinha (KDS). Cada setor produz até kds_slots pedidos ao mesmo tempo; quando um
-- sai da produção, o próximo da fila começa sozinho. Prioridade = primeira posição da fila,
-- sem interromper o que já está em produção.
-- Situação do pedido: new = na fila, preparing = em produção, ready = pronto, delivered = entregue.

ALTER TABLE public.pdv_settings ADD COLUMN IF NOT EXISTS kds_slots int NOT NULL DEFAULT 3 CHECK (kds_slots BETWEEN 1 AND 20);
ALTER TABLE public.pdv_orders
  ADD COLUMN IF NOT EXISTS priority_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS ready_at timestamptz;

-- Preenche as vagas livres de cada setor. Quem chama já travou o caixa (app.pdv_session), então
-- dois aparelhos ao mesmo tempo nunca iniciam pedidos além do limite. Mesma ordem de pdvQueue (lib-pdv.js).
CREATE OR REPLACE FUNCTION app.pdv_kds_fill(p_tenant uuid, p_session uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  UPDATE public.pdv_orders o SET status = 'preparing', started_at = now()
    FROM (SELECT q.id, q.sector, row_number() OVER (PARTITION BY q.sector ORDER BY q.priority_at DESC NULLS LAST, q.created_at, q.number, q.id) AS pos
            FROM public.pdv_orders q WHERE q.session_id = p_session AND q.status = 'new') f
   WHERE o.id = f.id
     AND f.pos <= (SELECT kds_slots FROM public.pdv_settings WHERE tenant_id = p_tenant)
                  - (SELECT count(*) FROM public.pdv_orders b WHERE b.session_id = p_session AND b.sector = f.sector AND b.status = 'preparing');
$function$;

-- Quantos pedidos ao mesmo tempo. Aumentar já inicia os próximos; diminuir não interrompe os que estão em produção.
CREATE OR REPLACE FUNCTION public.pdv_kds_slots(p_tenant uuid, p_slots int)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_session uuid;
BEGIN
  IF p_slots IS NULL OR p_slots NOT BETWEEN 1 AND 20 THEN RAISE EXCEPTION 'Escolha de 1 a 20 pedidos ao mesmo tempo.'; END IF;
  SELECT id INTO v_session FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL FOR UPDATE;
  UPDATE public.pdv_settings SET kds_slots = p_slots WHERE tenant_id = p_tenant;
  IF v_session IS NOT NULL THEN PERFORM app.pdv_kds_fill(p_tenant, v_session); END IF;
END;
$function$;

-- p_order: um pedido da fila. p_key: o pedido recém-enviado (todos os setores); se já começou, não é erro.
CREATE OR REPLACE FUNCTION public.pdv_order_priority(p_tenant uuid, p_order uuid, p_key uuid, p_on boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions;
BEGIN
  s := app.pdv_session(p_tenant);
  UPDATE public.pdv_orders SET priority_at = CASE WHEN p_on THEN clock_timestamp() END
   WHERE tenant_id = p_tenant AND session_id = s.id AND status = 'new' AND (id = p_order OR client_key = p_key);
  IF NOT FOUND AND p_order IS NOT NULL THEN RAISE EXCEPTION 'Este pedido já saiu da fila.'; END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_order_status(p_tenant uuid, p_order uuid, p_status text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_now text;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('preparing', 'ready', 'delivered') THEN RAISE EXCEPTION 'Situação inválida.'; END IF;
  s := app.pdv_session(p_tenant);
  SELECT status INTO v_now FROM public.pdv_orders WHERE id = p_order AND tenant_id = p_tenant AND status <> 'cancelled' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado ou cancelado.'; END IF;
  IF v_now = p_status THEN RETURN; END IF;  -- outro aparelho já marcou
  -- Voltar para a produção só desfaz um "pronto" marcado sem querer.
  IF p_status = 'preparing' AND v_now <> 'ready' THEN RAISE EXCEPTION 'A fila inicia sozinha quando abre uma vaga.'; END IF;
  UPDATE public.pdv_orders SET status = p_status,
         ready_at = CASE p_status WHEN 'ready' THEN now() WHEN 'preparing' THEN NULL ELSE ready_at END
   WHERE id = p_order;
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
END;
$function$;

-- Igual à anterior + trava do caixa e fila (pedido todo cancelado libera a vaga).
CREATE OR REPLACE FUNCTION public.pdv_cancel_item(p_tenant uuid, p_actor uuid, p_line uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE s public.pdv_cash_sessions; v_tab uuid; v_order uuid;
BEGIN
  s := app.pdv_session(p_tenant);
  SELECT tab_id, order_id INTO v_tab, v_order FROM public.pdv_order_items WHERE id = p_line AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, v_tab);
  IF nullif(trim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Informe o motivo do cancelamento.'; END IF;
  UPDATE public.pdv_order_items SET cancelled_at = now(), cancelled_by = p_actor, cancel_reason = left(trim(p_reason), 200)
   WHERE id = p_line AND cancelled_at IS NULL;
  PERFORM app.pdv_check_overpaid(v_tab);
  UPDATE public.pdv_orders SET status = 'cancelled' WHERE id = v_order
     AND NOT EXISTS (SELECT 1 FROM public.pdv_order_items WHERE order_id = v_order AND cancelled_at IS NULL);
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
END;
$function$;

-- Igual à anterior + fila no fim.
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
  PERFORM app.pdv_kds_fill(p_tenant, s.id);
  RETURN jsonb_build_object('number', v_number);
END;
$$;

REVOKE EXECUTE ON FUNCTION app.pdv_kds_fill(uuid, uuid), public.pdv_kds_slots(uuid, int), public.pdv_order_priority(uuid, uuid, uuid, boolean),
  public.pdv_order_status(uuid, uuid, text), public.pdv_cancel_item(uuid, uuid, uuid, text), public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_kds_fill(uuid, uuid), public.pdv_kds_slots(uuid, int), public.pdv_order_priority(uuid, uuid, uuid, boolean),
  public.pdv_order_status(uuid, uuid, text), public.pdv_cancel_item(uuid, uuid, uuid, text), public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

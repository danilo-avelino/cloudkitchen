-- PDV: o cliente vê a posição do pedido na fila e a fila inteira (mesa ou nº do pedido e hora), sem nome de ninguém.

-- Mesma ordem que o caixa vê (pdvPlaces em lib-pdv.js): em preparo primeiro, depois a espera, por setor.
-- places = { pedido: posição } só das contas em p_tabs; sectors = fila dos setores delas. NULL = nada delas na fila.
CREATE OR REPLACE FUNCTION app.pdv_queue_json(p_tenant uuid, p_tabs uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  WITH q AS (
    SELECT o.id, o.tab_id, o.sector, o.created_at,
           CASE WHEN t.table_id IS NOT NULL THEN t.label ELSE 'Pedido ' || o.number END AS label,
           row_number() OVER (PARTITION BY o.sector ORDER BY o.status = 'preparing' DESC, o.priority_at DESC NULLS LAST, o.fast DESC,
                                CASE WHEN o.status = 'preparing' THEN coalesce(o.started_at, o.created_at) ELSE o.created_at END, o.number, o.id) AS place
      FROM public.pdv_cash_sessions s
      JOIN public.pdv_orders o ON o.session_id = s.id AND o.status IN ('new', 'preparing')
      JOIN public.pdv_tabs t ON t.id = o.tab_id
     WHERE s.tenant_id = p_tenant AND s.closed_at IS NULL
  ), mine AS (SELECT * FROM q WHERE tab_id = ANY (p_tabs))
  SELECT jsonb_build_object('places', jsonb_object_agg(m.id, m.place),
           'sectors', (SELECT jsonb_object_agg(l.sector, l.rows)
                         FROM (SELECT q.sector, jsonb_agg(jsonb_build_object('label', q.label, 'at', q.created_at) ORDER BY q.place) AS rows
                                 FROM q WHERE q.sector IN (SELECT sector FROM mine) GROUP BY q.sector) l))
    FROM mine m HAVING count(*) > 0;
$function$;

-- Iguais às anteriores + queue.
CREATE OR REPLACE FUNCTION public.pdv_table_state(p_token uuid, p_menu boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('title', s.title, 'table', t.label, 'ordering', s.qr_ordering, 'called', t.call_at IS NOT NULL,
           'cash_open', true,
           'brand', jsonb_build_object('slug', o.slug, 'color', CASE WHEN s.button_color = 'brand' THEN o.color END, 'accent', o.color, 'logo', s.logo_path),
           'tab', (SELECT app.pdv_tab_json(b.id) FROM public.pdv_tabs b WHERE b.table_id = t.id AND b.status = 'open'),
           'queue', app.pdv_queue_json(t.tenant_id, ARRAY(SELECT b.id FROM public.pdv_tabs b WHERE b.table_id = t.id AND b.status = 'open')))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(t.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_tables t JOIN public.pdv_settings s ON s.tenant_id = t.tenant_id
    LEFT JOIN public.operations o ON o.id = s.operation_id AND o.tenant_id = s.tenant_id
   WHERE t.token = p_token AND t.active;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_online_state(p_link text, p_menu boolean, p_tabs uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('title', s.title, 'brand', app.pdv_brand(s.tenant_id), 'ordering', s.online_ordering,
           'open', EXISTS (SELECT 1 FROM public.pdv_cash_sessions c WHERE c.tenant_id = s.tenant_id AND c.closed_at IS NULL AND NOT c.pending),
           'tabs', coalesce((SELECT jsonb_agg(j.tab || jsonb_build_object('orders', (SELECT coalesce(jsonb_agg(o.v - 'by' ORDER BY o.n), '[]'::jsonb)
                                                                                      FROM jsonb_array_elements(j.tab->'orders') WITH ORDINALITY o(v, n))) ORDER BY t.opened_at DESC)
                               FROM public.pdv_tabs t CROSS JOIN LATERAL (SELECT app.pdv_tab_json(t.id) AS tab) j
                              WHERE t.id = ANY (p_tabs) AND t.tenant_id = s.tenant_id AND t.online IS NOT NULL AND t.opened_at > now() - interval '12 hours'), '[]'::jsonb),
           'queue', app.pdv_queue_json(s.tenant_id, p_tabs))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(s.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_settings s WHERE s.online_link = p_link;
$function$;

REVOKE EXECUTE ON FUNCTION app.pdv_queue_json(uuid, uuid[]), public.pdv_table_state(uuid, boolean), public.pdv_online_state(text, boolean, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_queue_json(uuid, uuid[]), public.pdv_table_state(uuid, boolean), public.pdv_online_state(text, boolean, uuid[]) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

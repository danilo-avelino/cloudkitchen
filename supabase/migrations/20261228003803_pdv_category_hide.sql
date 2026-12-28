-- PDV: a categoria pode ficar oculta no QR code das mesas (hide_qr) e/ou no cardápio digital (hide_online).
-- Fica em pdv_settings.routes, junto do destino: {"Bebidas": {"hide_qr": true}}. Garçom e caixa continuam vendo tudo.
CREATE FUNCTION app.pdv_public_menu(p_tenant uuid, p_hide text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(m.v ORDER BY m.n), '[]'::jsonb)
    FROM public.pdv_settings s CROSS JOIN LATERAL jsonb_array_elements(app.pdv_menu(p_tenant)) WITH ORDINALITY m(v, n)
   WHERE s.tenant_id = p_tenant AND s.routes->(m.v->>'category')->>p_hide IS DISTINCT FROM 'true';
$function$;
REVOKE EXECUTE ON FUNCTION app.pdv_public_menu(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_public_menu(uuid, text) TO service_role;

-- Iguais às anteriores, só troca o cardápio.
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
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_public_menu(t.tenant_id, 'hide_qr')) ELSE '{}'::jsonb END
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
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_public_menu(s.tenant_id, 'hide_online')) ELSE '{}'::jsonb END
    FROM public.pdv_settings s WHERE s.online_link = p_link;
$function$;

-- CREATE OR REPLACE mantém as permissões; repetido por garantia (CLAUDE.md §5).
REVOKE EXECUTE ON FUNCTION public.pdv_table_state(uuid, boolean), public.pdv_online_state(text, boolean, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_table_state(uuid, boolean), public.pdv_online_state(text, boolean, uuid[]) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

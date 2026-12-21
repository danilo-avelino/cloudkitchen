-- PDV: o celular do garçom também mostra a marca do PDV (a mesma que o cliente vê). Só acrescenta campos.

-- Marca de outra unidade nunca aparece: o JOIN exige o mesmo tenant.
CREATE OR REPLACE FUNCTION app.pdv_brand(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('slug', o.slug, 'color', CASE WHEN s.button_color = 'brand' THEN o.color END, 'accent', o.color, 'logo', s.logo_path)
    FROM public.pdv_settings s LEFT JOIN public.operations o ON o.id = s.operation_id AND o.tenant_id = s.tenant_id
   WHERE s.tenant_id = p_tenant;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_waiter_names(p_link uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('title', s.title, 'brand', app.pdv_brand(s.tenant_id), 'waiters', coalesce((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name) ORDER BY w.name)
           FROM public.pdv_waiters w WHERE w.tenant_id = s.tenant_id AND w.active), '[]'::jsonb))
    FROM public.pdv_settings s WHERE s.waiter_link = p_link;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_waiter_state(p_tenant uuid, p_menu boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'brand', app.pdv_brand(p_tenant),
    'cash_open', EXISTS (SELECT 1 FROM public.pdv_cash_sessions WHERE tenant_id = p_tenant AND closed_at IS NULL),
    'tables', coalesce((SELECT jsonb_agg(jsonb_build_object('id', id, 'label', label, 'call_at', call_at) ORDER BY sort_order, label)
                          FROM public.pdv_tables WHERE tenant_id = p_tenant AND active), '[]'::jsonb),
    'tabs', coalesce((SELECT jsonb_agg(app.pdv_tab_json(id) ORDER BY opened_at) FROM public.pdv_tabs WHERE tenant_id = p_tenant AND status = 'open'), '[]'::jsonb))
    || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(p_tenant)) ELSE '{}'::jsonb END;
$function$;

REVOKE EXECUTE ON FUNCTION app.pdv_brand(uuid), public.pdv_waiter_names(uuid), public.pdv_waiter_state(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_brand(uuid), public.pdv_waiter_names(uuid), public.pdv_waiter_state(uuid, boolean) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

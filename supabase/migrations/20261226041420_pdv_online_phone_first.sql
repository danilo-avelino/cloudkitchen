-- PDV: cardápio digital pede primeiro só o telefone; o nome só é pedido a quem ainda não tem cadastro.
--   • pdv_online_join sem nome responde { phone, known }: diz se há cadastro, nunca o nome (o telefone não é verificado).
--   • pdv_online_order sem nome usa o do cadastro, que só aparece no PDV.

CREATE FUNCTION app.pdv_phone(p_phone text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
BEGIN
  IF length(v_phone) IN (12, 13) AND v_phone LIKE '55%' THEN v_phone := substr(v_phone, 3); END IF;
  IF v_phone !~ '^[1-9]{2}(9[0-9]{8}|[2-5][0-9]{7})$' THEN RAISE EXCEPTION 'Confira o telefone, com o DDD.'; END IF;
  RETURN v_phone;
END;
$function$;

-- Sem nome, usa o do cadastro. Com nome, grava ou atualiza.
CREATE OR REPLACE FUNCTION app.pdv_customer(p_tenant uuid, p_name text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_name text := left(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), 60); v_phone text := app.pdv_phone(p_phone);
BEGIN
  IF v_name = '' THEN SELECT name INTO v_name FROM public.pdv_customers WHERE tenant_id = p_tenant AND phone = v_phone; END IF;
  IF v_name IS NULL OR length(v_name) < 2 THEN RAISE EXCEPTION 'Informe seu nome.'; END IF;
  INSERT INTO public.pdv_customers AS c (tenant_id, phone, name) VALUES (p_tenant, v_phone, v_name)
  ON CONFLICT (tenant_id, phone) DO UPDATE SET name = EXCLUDED.name, updated_at = now() WHERE c.name <> EXCLUDED.name;
  RETURN jsonb_build_object('name', v_name, 'phone', v_phone);
END;
$function$;

CREATE OR REPLACE FUNCTION public.pdv_online_join(p_link text, p_name text, p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE v_tenant uuid; v_phone text;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.pdv_settings WHERE online_link = p_link;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este link não vale mais.'; END IF;
  IF trim(coalesce(p_name, '')) <> '' THEN RETURN app.pdv_customer(v_tenant, p_name, p_phone) || '{"known": true}'; END IF;
  v_phone := app.pdv_phone(p_phone);
  RETURN jsonb_build_object('phone', v_phone, 'known', EXISTS (SELECT 1 FROM public.pdv_customers WHERE tenant_id = v_tenant AND phone = v_phone));
END;
$function$;

-- Igual à anterior, sem o nome de quem pediu ("by"): pode ter vindo do cadastro.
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
                              WHERE t.id = ANY (p_tabs) AND t.tenant_id = s.tenant_id AND t.online IS NOT NULL AND t.opened_at > now() - interval '12 hours'), '[]'::jsonb))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(s.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_settings s WHERE s.online_link = p_link;
$function$;

REVOKE EXECUTE ON FUNCTION app.pdv_phone(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_phone(text) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

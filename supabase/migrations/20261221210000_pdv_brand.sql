-- PDV: marca que o cliente vê (nome, cor dos botões, logo), fundo da placa do QR code
-- e itens em destaque no cardápio do celular. Só acrescenta: a versão anterior do app continua funcionando.

ALTER TABLE public.pdv_settings
  ADD COLUMN IF NOT EXISTS operation_id uuid REFERENCES public.operations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS button_color text NOT NULL DEFAULT 'black' CHECK (button_color IN ('black', 'brand')),
  ADD COLUMN IF NOT EXISTS logo_path text CHECK (length(logo_path) <= 200),
  ADD COLUMN IF NOT EXISTS qr_dark boolean NOT NULL DEFAULT false;

ALTER TABLE public.pdv_items ADD COLUMN IF NOT EXISTS featured boolean NOT NULL DEFAULT false;

GRANT UPDATE (operation_id, button_color, logo_path, qr_dark) ON public.pdv_settings TO authenticated;

-- Marca de outra unidade nunca aparece: o JOIN exige o mesmo tenant.
CREATE OR REPLACE FUNCTION public.pdv_table_state(p_token uuid, p_menu boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('title', s.title, 'table', t.label, 'ordering', s.qr_ordering, 'called', t.call_at IS NOT NULL,
           'brand', jsonb_build_object('slug', o.slug, 'color', CASE WHEN s.button_color = 'brand' THEN o.color END, 'accent', o.color, 'logo', s.logo_path),
           'tab', (SELECT app.pdv_tab_json(b.id) FROM public.pdv_tabs b WHERE b.table_id = t.id AND b.status = 'open'))
         || CASE WHEN p_menu THEN jsonb_build_object('menu', app.pdv_menu(t.tenant_id)) ELSE '{}'::jsonb END
    FROM public.pdv_tables t JOIN public.pdv_settings s ON s.tenant_id = t.tenant_id
    LEFT JOIN public.operations o ON o.id = s.operation_id AND o.tenant_id = s.tenant_id
   WHERE t.token = p_token AND t.active;
$function$;

CREATE OR REPLACE FUNCTION app.pdv_menu(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'category', i.category, 'name', i.name, 'description', i.description,
           'price', i.price, 'photo', i.photo_path, 'available', i.available, 'brand', o.name, 'options', i.options, 'featured', i.featured)
         ORDER BY i.min_sort, i.category, i.sort_order, i.name), '[]'::jsonb)
    FROM (SELECT x.*, min(x.sort_order) OVER (PARTITION BY x.category) AS min_sort FROM public.pdv_items x
           WHERE x.tenant_id = p_tenant AND x.archived_at IS NULL) i
    JOIN public.operations o ON o.id = i.operation_id;
$function$;

-- CREATE OR REPLACE mantém as permissões; repetido por garantia (CLAUDE.md §5).
REVOKE EXECUTE ON FUNCTION public.pdv_table_state(uuid, boolean), app.pdv_menu(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_table_state(uuid, boolean), app.pdv_menu(uuid) TO service_role;
GRANT USAGE ON SCHEMA public, app TO service_role;

-- MobyDick Dark Kitchen: o PDV é do Nippon, com placa preta e os destaques aprovados no design.
UPDATE public.pdv_settings s SET operation_id = o.id, title = o.name, qr_dark = true
  FROM public.operations o
 WHERE s.tenant_id = 'a20b1108-8227-448a-ba5b-9ea8e6261d54' AND o.tenant_id = s.tenant_id AND o.slug = 'nippon' AND s.operation_id IS NULL;
UPDATE public.pdv_items SET featured = true
 WHERE tenant_id = 'a20b1108-8227-448a-ba5b-9ea8e6261d54' AND archived_at IS NULL
   AND name IN ('Combo de Especiais (36 und)', 'Poke Nippon', 'Salmão no Maracujá', 'Temaki');

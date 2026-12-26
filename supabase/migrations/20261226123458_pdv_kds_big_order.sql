-- Cozinha: comanda com mais de 12 itens vale por 2 vagas e segura a entrada de outra até ficar pronta.
-- Mesma ordem de pdvQueue e mesmo limite de pdvBig (lib-pdv.js).
-- O pedido entra se ainda há vaga: a comanda grande começa mesmo com uma vaga só (a tela rola até abrir a segunda).
CREATE OR REPLACE FUNCTION app.pdv_kds_fill(p_tenant uuid, p_session uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  WITH w AS (
    SELECT o.id, o.sector, o.status, o.priority_at, o.fast, o.created_at, o.number,
           CASE WHEN (SELECT count(*) FROM public.pdv_order_items i WHERE i.order_id = o.id AND i.cancelled_at IS NULL) > 12 THEN 2 ELSE 1 END AS size
      FROM public.pdv_orders o WHERE o.session_id = p_session AND o.status IN ('new', 'preparing')
  ), f AS (
    SELECT q.id, q.sector, coalesce(sum(q.size) OVER (PARTITION BY q.sector ORDER BY q.priority_at DESC NULLS LAST, q.fast DESC, q.created_at, q.number, q.id
                                                      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
      FROM w q WHERE q.status = 'new'
  )
  UPDATE public.pdv_orders o SET status = 'preparing', started_at = now()
    FROM f
   WHERE o.id = f.id
     AND f.before + (SELECT coalesce(sum(b.size), 0) FROM w b WHERE b.sector = f.sector AND b.status = 'preparing')
         < (SELECT kds_slots FROM public.pdv_settings WHERE tenant_id = p_tenant);
$function$;

REVOKE EXECUTE ON FUNCTION app.pdv_kds_fill(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_kds_fill(uuid, uuid) TO service_role;

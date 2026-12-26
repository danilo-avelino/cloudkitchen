-- PDV: avisa a Neemo quando o pedido fica pronto, sai ou é entregue. Quem envia é a edge fn `pdv`.

-- Última situação que a Neemo já sabe (1 confirmado, 4 pronto para retirada ou saiu, 2 entregue). Diferente da daqui = falta enviar.
ALTER TABLE public.pdv_tabs ADD COLUMN IF NOT EXISTS neemo_sent smallint;

CREATE OR REPLACE FUNCTION public.pdv_neemo_token(p_tenant uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Sem permissão.' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT v.decrypted_secret FROM vault.decrypted_secrets v
           WHERE v.name = 'neemo_token_' || p_tenant AND EXISTS (SELECT 1 FROM public.pdv_settings WHERE tenant_id = p_tenant AND neemo_on));
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pdv_neemo_token(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_neemo_token(uuid) TO service_role;

-- A Neemo manda só a bandeira do cartão ("Visa", "Elo"), sem dizer débito ou crédito: entra como crédito, não como Online.
CREATE OR REPLACE FUNCTION app.pdv_neemo_method(p_tenant uuid, p_neemo jsonb)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT m.id FROM public.payment_methods m
   CROSS JOIN (SELECT lower(trim(coalesce(p_neemo->>'payment', ''))) AS t) x
   WHERE m.tenant_id = p_tenant AND m.is_active
   ORDER BY m.slug::text = CASE
       WHEN (p_neemo->>'online')::boolean OR x.t = '' THEN 'online'
       WHEN x.t ~ 'dinheiro' THEN 'dinheiro'
       WHEN x.t ~ 'pix' THEN 'pix'
       WHEN x.t ~ 'voucher|vale|refei|alimenta|alelo|sodexo|pluxee|ticket' THEN 'voucher'
       WHEN x.t ~ 'd[eé]bito' THEN 'debito'
       ELSE 'credito' END DESC, m.slug::text = 'online' DESC, m.sort_order
   LIMIT 1;
$function$;

-- Recebimento de mercadoria por foto da nota (edge fn receipt-read + modal do Estoque).
-- stock_receipts: notas já recebidas por foto (trava de nota repetida e registro do que foi conferido).
-- stock_receipt_aliases: memória "descrição na nota do fornecedor X" → insumo e conversão de unidade.
CREATE TABLE IF NOT EXISTS public.stock_receipts (
  id          uuid PRIMARY KEY,
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  chave       text,
  numero      text,
  cnpj        text,
  fornecedor  text,
  emissao     date,
  total       numeric(14,2),
  itens       jsonb NOT NULL,
  received_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_receipts_tenant_idx ON public.stock_receipts (tenant_id, received_at DESC);

CREATE TABLE IF NOT EXISTS public.stock_receipt_aliases (
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  fornecedor    text NOT NULL,
  descricao     text NOT NULL,
  unidade       text NOT NULL DEFAULT '',
  stock_item_id uuid NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
  fator         numeric NOT NULL CHECK (fator > 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, fornecedor, descricao, unidade)
);
CREATE INDEX IF NOT EXISTS stock_receipt_aliases_item_idx ON public.stock_receipt_aliases (stock_item_id);

ALTER TABLE public.stock_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_receipt_aliases ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_receipts_read ON public.stock_receipts FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT app.my_module_tenants('stock')));
CREATE POLICY stock_receipts_insert ON public.stock_receipts FOR INSERT TO authenticated
  WITH CHECK (received_by = auth.uid() AND tenant_id IN (SELECT app.my_module_tenants('stock')));
CREATE POLICY stock_receipt_aliases_all ON public.stock_receipt_aliases FOR ALL TO authenticated
  USING (tenant_id IN (SELECT app.my_module_tenants('stock')))
  WITH CHECK (tenant_id IN (SELECT app.my_module_tenants('stock')));
REVOKE ALL ON public.stock_receipts, public.stock_receipt_aliases FROM anon;
GRANT SELECT, INSERT ON public.stock_receipts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.stock_receipt_aliases TO authenticated;

-- Nota já recebida? igual = mesma nota (bloqueia); senão é só parecida (avisa).
CREATE OR REPLACE FUNCTION public.stock_receipt_find(
  p_tenant uuid, p_chave text DEFAULT NULL, p_cnpj text DEFAULT NULL, p_numero text DEFAULT NULL,
  p_fornecedor text DEFAULT NULL, p_total numeric DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE r jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  IF NOT app.can_access_module(p_tenant, 'stock') THEN
    RAISE EXCEPTION 'Sem acesso ao Estoque nesta unidade' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('igual', true, 'quando', s.received_at, 'numero', s.numero, 'fornecedor', s.fornecedor) INTO r
    FROM public.stock_receipts s
   WHERE s.tenant_id = p_tenant
     AND (s.chave = p_chave
          OR ((s.chave IS NULL OR p_chave IS NULL) AND s.cnpj = p_cnpj AND s.numero = p_numero))
   ORDER BY s.received_at DESC LIMIT 1;
  IF r IS NOT NULL THEN RETURN r; END IF;
  SELECT jsonb_build_object('igual', false, 'quando', s.received_at, 'numero', s.numero, 'fornecedor', s.fornecedor) INTO r
    FROM public.stock_receipts s
   WHERE s.tenant_id = p_tenant AND s.total = p_total AND lower(s.fornecedor) = lower(p_fornecedor)
     AND s.received_at > now() - interval '7 days'
   ORDER BY s.received_at DESC LIMIT 1;
  IF r IS NOT NULL THEN RETURN r; END IF;
  -- Mesmo número já digitado num recebimento de Compras.
  SELECT jsonb_build_object('igual', false, 'quando', g.received_at, 'numero', g.nf_number, 'fornecedor', f.name, 'compras', true) INTO r
    FROM public.goods_receipts g LEFT JOIN public.suppliers f ON f.id = g.supplier_id
   WHERE g.tenant_id = p_tenant AND p_numero <> ''
     AND ltrim(regexp_replace(coalesce(g.nf_number, ''), '\D', '', 'g'), '0') = p_numero
     AND g.received_at > now() - interval '60 days'
   ORDER BY g.received_at DESC LIMIT 1;
  RETURN r;
END;
$$;

-- Dá entrada na nota inteira de uma vez (tudo ou nada). p_id vem da tela: repetir não duplica.
-- p_itens: [{ descricao, chave, unidade, qtd_nota, fator, stock_item_id | null, qty, unit_cost }]
CREATE OR REPLACE FUNCTION public.stock_receipt_confirm(p_tenant uuid, p_id uuid, p_nota jsonb, p_itens jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
DECLARE i jsonb; n integer := 0; v_dup jsonb; v_nota text; v_qty numeric; v_custo numeric;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  IF NOT app.can_access_module(p_tenant, 'stock') THEN
    RAISE EXCEPTION 'Sem acesso ao Estoque nesta unidade' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('stock_receipt:' || p_tenant::text, 0));
  IF EXISTS (SELECT 1 FROM public.stock_receipts WHERE id = p_id) THEN RETURN 0; END IF;
  v_dup := public.stock_receipt_find(p_tenant, p_nota->>'chave', p_nota->>'cnpj', p_nota->>'numero');
  IF (v_dup->>'igual')::boolean THEN
    RAISE EXCEPTION 'Esta nota já teve entrada em %', to_char((v_dup->>'quando')::timestamptz AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY HH24:MI');
  END IF;

  INSERT INTO public.stock_receipts (id, tenant_id, chave, numero, cnpj, fornecedor, emissao, total, itens, received_by)
  VALUES (p_id, p_tenant, p_nota->>'chave', nullif(p_nota->>'numero', ''), p_nota->>'cnpj', left(p_nota->>'fornecedor', 200),
          (p_nota->>'emissao')::date, (p_nota->>'total')::numeric, p_itens, auth.uid());
  v_nota := concat_ws(' · ', 'Nota por foto', 'NF ' || nullif(p_nota->>'numero', ''), nullif(left(p_nota->>'fornecedor', 200), ''));

  FOR i IN SELECT * FROM jsonb_array_elements(p_itens) LOOP
    CONTINUE WHEN i->>'stock_item_id' IS NULL;
    v_qty := (i->>'qty')::numeric; v_custo := (i->>'unit_cost')::numeric;
    IF v_qty IS NULL OR v_qty <= 0 THEN RAISE EXCEPTION 'Quantidade inválida em "%"', i->>'descricao'; END IF;
    INSERT INTO public.stock_movements (tenant_id, stock_item_id, kind, qty, unit_cost, notes, reference_type, reference_id, performed_by)
    VALUES (p_tenant, (i->>'stock_item_id')::uuid, 'in', v_qty, CASE WHEN v_custo > 0 THEN v_custo END, v_nota, 'receipt_photo', p_id, auth.uid());
    n := n + 1;
    IF (i->>'fator')::numeric > 0 AND coalesce(i->>'chave', '') <> '' THEN
      INSERT INTO public.stock_receipt_aliases (tenant_id, fornecedor, descricao, unidade, stock_item_id, fator)
      VALUES (p_tenant, coalesce(p_nota->>'fornecedor_chave', ''), i->>'chave', coalesce(i->>'unidade', ''), (i->>'stock_item_id')::uuid, (i->>'fator')::numeric)
      ON CONFLICT (tenant_id, fornecedor, descricao, unidade)
      DO UPDATE SET stock_item_id = excluded.stock_item_id, fator = excluded.fator, updated_at = now();
    END IF;
  END LOOP;
  IF n = 0 THEN RAISE EXCEPTION 'Nenhum item para dar entrada'; END IF;
  RETURN n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.stock_receipt_find(uuid, text, text, text, text, numeric) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.stock_receipt_confirm(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_receipt_find(uuid, text, text, text, text, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stock_receipt_confirm(uuid, uuid, jsonb, jsonb) TO authenticated;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

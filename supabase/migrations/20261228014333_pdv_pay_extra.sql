-- PDV: aceita pagamento acima do que falta (troco ou gorjeta que o cliente deixou).
-- p_extra = quanto a mais a tela mostrou a quem confirmou. Sem ele o limite continua: se outro aparelho recebeu
-- no meio-tempo, o pagamento repetido é recusado em vez de virar gorjeta.
-- O valor a mais entra no dinheiro esperado e nos totais por forma; no Faturamento não (como a taxa de serviço).
-- Troca trechos das funções que estão no ar. Se algum trecho mudou, para tudo em vez de aplicar pela metade.
DO $$
DECLARE r record; v_def text; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pdv_pay(uuid,uuid,uuid,uuid,numeric,uuid,text)', true, ARRAY[
      'p_guest text DEFAULT NULL::text)', 'p_guest text DEFAULT NULL::text, p_extra numeric DEFAULT 0)',
      'IF round(p_amount, 2) > x.total - x.paid THEN',
      'IF x.paid >= x.total OR round(p_amount, 2) > x.total - x.paid + round(greatest(coalesce(p_extra, 0), 0), 2) THEN']),
    ('public.pdv_close_cash(uuid,uuid,numeric,jsonb)', false, ARRAY[
      'p.amount * (t.subtotal - t.discount) / t.total *', 'p.amount * (t.subtotal - t.discount) / greatest(t.paid, t.total) *',
      '''total'', coalesce(sum(total), 0),', '''total'', coalesce(sum(total), 0), ''extra'', coalesce(sum(greatest(paid - total, 0)), 0),'])
  ) AS x(f, recreate, swaps) LOOP
    v_def := pg_get_functiondef(r.f::regprocedure);
    FOR n IN 1 .. array_length(r.swaps, 1) BY 2 LOOP
      IF (length(v_def) - length(replace(v_def, r.swaps[n], ''))) <> length(r.swaps[n]) THEN
        RAISE EXCEPTION '% mudou: confira antes de aplicar (%).', r.f, r.swaps[n];
      END IF;
      v_def := replace(v_def, r.swaps[n], r.swaps[n + 1]);
    END LOOP;
    -- Novo parâmetro muda a assinatura: derruba a antiga para não sobrar sobrecarga ambígua.
    IF r.recreate THEN EXECUTE 'DROP FUNCTION ' || r.f; END IF;
    EXECUTE v_def;
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.pdv_pay(uuid, uuid, uuid, uuid, numeric, uuid, text, numeric), public.pdv_close_cash(uuid, uuid, numeric, jsonb) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_pay(uuid, uuid, uuid, uuid, numeric, uuid, text, numeric), public.pdv_close_cash(uuid, uuid, numeric, jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';

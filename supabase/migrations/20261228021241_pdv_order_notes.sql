-- PDV: observação do pedido inteiro (além da de cada item) e edição pelo garçom até a cozinha marcar pronto.
ALTER TABLE public.pdv_orders ADD COLUMN notes text CHECK (length(notes) BETWEEN 1 AND 200);

-- Uma linha só, sem espaço sobrando: o programa do Windows imprime linha a linha.
CREATE FUNCTION app.pdv_note(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  SELECT nullif(btrim(left(btrim(regexp_replace(p, '\s+', ' ', 'g')), 200)), '');
$function$;
REVOKE EXECUTE ON FUNCTION app.pdv_note(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.pdv_note(text) TO service_role;

-- Troca trechos das funções que estão no ar. Se algum trecho mudou, para tudo em vez de aplicar pela metade.
DO $$
DECLARE r record; v_def text; n int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pdv_add_order(uuid,uuid,text,text,uuid,jsonb,text)', true, ARRAY[
      'p_guest text DEFAULT NULL::text)', 'p_guest text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)',
      'fast, status, guest)', 'fast, status, guest, notes)',
      'app.pdv_guest(p_guest))', 'app.pdv_guest(p_guest), app.pdv_note(p_notes))']),
    ('public.pdv_move_item(uuid,uuid,text,uuid,uuid,uuid,text)', false, ARRAY[
      'print, printer, fast, guest)', 'print, printer, fast, guest, notes)',
      'false, printer, fast, guest', 'false, printer, fast, guest, notes']),
    ('public.pdv_live(uuid,text)', false, ARRAY[
      '''guest'', o.guest,', '''guest'', o.guest, ''notes'', o.notes,']),
    ('app.pdv_tab_json(uuid)', false, ARRAY[
      '''guest'', o.guest,', '''guest'', o.guest, ''notes'', o.notes,',
      'jsonb_build_object(''name'', i.name,', 'jsonb_build_object(''id'', i.id, ''name'', i.name,'])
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
REVOKE EXECUTE ON FUNCTION public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pdv_add_order(uuid, uuid, text, text, uuid, jsonb, text, text) TO service_role;

-- p_items = [{ id: linha do pedido, notes }]: só as observações que mudaram.
CREATE FUNCTION public.pdv_order_notes(p_tenant uuid, p_order uuid, p_notes text, p_items jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
DECLARE o public.pdv_orders;
BEGIN
  PERFORM app.pdv_session(p_tenant); -- trava: caixa → comanda → pedido
  SELECT * INTO o FROM public.pdv_orders WHERE id = p_order AND tenant_id = p_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado.'; END IF;
  PERFORM app.pdv_lock_tab(p_tenant, o.tab_id);
  SELECT * INTO o FROM public.pdv_orders WHERE id = p_order FOR UPDATE; -- de novo, já com a conta travada
  IF o.status NOT IN ('new', 'preparing') THEN
    RAISE EXCEPTION 'A cozinha já terminou este pedido. Fale direto com ela.';
  END IF;
  -- O mesmo pedido pode ter uma comanda por setor: a observação geral vale para todas as que ainda estão na cozinha.
  UPDATE public.pdv_orders SET notes = app.pdv_note(p_notes)
   WHERE tab_id = o.tab_id AND client_key = o.client_key AND status IN ('new', 'preparing');
  UPDATE public.pdv_order_items i SET notes = app.pdv_note(l.notes)
    FROM jsonb_to_recordset(coalesce(p_items, '[]'::jsonb)) AS l(id uuid, notes text)
   WHERE i.id = l.id AND i.order_id = o.id AND i.cancelled_at IS NULL;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.pdv_order_notes(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.pdv_order_notes(uuid, uuid, text, jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';

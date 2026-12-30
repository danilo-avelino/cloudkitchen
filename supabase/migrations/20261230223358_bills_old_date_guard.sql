-- Trava de data em bill_advance: competência ou vencimento de mais de 2 meses antes do envio
-- (quase sempre o ano lido errado na foto), ou emissão no futuro, para em "Revisar".
-- Depois que uma pessoa revisa (reviewed_by), a data vale: ela confirmou no papel.
DO $mig$
DECLARE
  d text := pg_get_functiondef('public.bill_advance(uuid)'::regprocedure);
  alvo text := '  b.competence_date := coalesce(b.competence_date, b.issue_date, b.due_date);';
BEGIN
  IF position('mais de 2 meses' IN d) > 0 THEN RETURN; END IF;
  IF position(alvo IN d) = 0 THEN RAISE EXCEPTION 'bill_advance mudou: trecho não encontrado'; END IF;
  EXECUTE replace(d, alvo, alvo || $novo$
  IF b.reviewed_by IS NULL THEN
    DECLARE
      v_envio date := (b.created_at AT TIME ZONE 'America/Sao_Paulo')::date;
      -- Nota que só trouxe o mês (chave sem o dia lido): conta o último dia dele.
      v_comp date := CASE WHEN b.issue_date IS NULL AND b.nfe_key IS NOT NULL
                          THEN (date_trunc('month', b.competence_date) + interval '1 month - 1 day')::date
                          ELSE b.competence_date END;
    BEGIN
      IF v_comp < v_envio - interval '2 months' THEN
        v_missing := v_missing || format('competência de mais de 2 meses atrás (%s): confira a data no papel', to_char(b.competence_date, 'DD/MM/YYYY'));
      END IF;
      IF b.due_date < v_envio - interval '2 months' THEN
        v_missing := v_missing || format('vencimento de mais de 2 meses atrás (%s): confira a data no papel', to_char(b.due_date, 'DD/MM/YYYY'));
      END IF;
      IF b.issue_date > v_envio THEN
        v_missing := v_missing || format('emissão no futuro (%s): confira a data no papel', to_char(b.issue_date, 'DD/MM/YYYY'));
      END IF;
    END;
  END IF;$novo$);
END $mig$;

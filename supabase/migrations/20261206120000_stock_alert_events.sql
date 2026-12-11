-- Central de alertas do estoque (redesign Estoque, 2026-12-06).
--
-- Antes só existia v_stock_alerts (ESTADO atual: zerado / abaixo do mín).
-- Em unidades em uso há dezenas de itens nesse estado o tempo todo, então o
-- aviso de estado vira ruído. Aqui registramos EVENTOS: o momento em que um
-- insumo PIOROU de estado (ok → abaixo do mín → zerado → negativo), com a
-- causa (movimento, notes, operação, quem) e a hora. O evento se resolve
-- sozinho quando um movimento leva o saldo de volta ao estado "ok"
-- (≥ mínimo; ou > 0 quando o item não tem mínimo).
--
-- Leitura é por usuário: stock_alert_user_state.read_until (marcar todos)
-- + stock_alert_reads (lido um a um). Regras (quais tipos aparecem e quantos
-- dias sem consumo tornam um zerado "parado") ficam em stock_alert_settings;
-- o gatilho grava SEMPRE e o front filtra pela regra — assim religar um tipo
-- mostra o histórico.

-- ── Eventos ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.stock_alert_events (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES public.tenants(id)          ON DELETE CASCADE,
  stock_item_id         uuid NOT NULL REFERENCES public.stock_items(id)      ON DELETE CASCADE,
  kind                  text NOT NULL CHECK (kind IN ('low','zero','neg')),
  qty_before            numeric(14,4) NOT NULL,
  qty_after             numeric(14,4) NOT NULL,
  min_qty               numeric(14,4),
  movement_id           uuid REFERENCES public.stock_movements(id)           ON DELETE SET NULL,
  movement_kind         text,
  reference_type        text,
  reference_id          uuid,
  notes                 text,
  operation_id          uuid REFERENCES public.operations(id)                ON DELETE SET NULL,
  performed_by          uuid REFERENCES auth.users(id)                       ON DELETE SET NULL,
  occurred_at           timestamptz NOT NULL,
  resolved_at           timestamptz,
  resolved_movement_id  uuid REFERENCES public.stock_movements(id)           ON DELETE SET NULL,
  resolved_qty          numeric(14,4),
  resolved_notes        text,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stock_alert_events_tenant_time_idx
  ON public.stock_alert_events (tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS stock_alert_events_open_item_idx
  ON public.stock_alert_events (stock_item_id) WHERE resolved_at IS NULL;

ALTER TABLE public.stock_alert_events ENABLE ROW LEVEL SECURITY;

-- Só leitura para o cliente: quem grava/resolve é o gatilho (SECURITY DEFINER).
DROP POLICY IF EXISTS stock_alert_events_select ON public.stock_alert_events;
CREATE POLICY stock_alert_events_select ON public.stock_alert_events
  FOR SELECT USING (app.is_tenant_member(tenant_id));

REVOKE ALL ON public.stock_alert_events FROM anon, authenticated;
GRANT SELECT ON public.stock_alert_events TO authenticated;
GRANT ALL ON public.stock_alert_events TO service_role;

-- ── Leitura por usuário ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.stock_alert_user_state (
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users(id)     ON DELETE CASCADE,
  read_until  timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

ALTER TABLE public.stock_alert_user_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stock_alert_user_state_own ON public.stock_alert_user_state;
CREATE POLICY stock_alert_user_state_own ON public.stock_alert_user_state
  FOR ALL
  USING      (user_id = auth.uid() AND app.is_tenant_member(tenant_id))
  WITH CHECK (user_id = auth.uid() AND app.is_tenant_member(tenant_id));

REVOKE ALL ON public.stock_alert_user_state FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.stock_alert_user_state TO authenticated;
GRANT ALL ON public.stock_alert_user_state TO service_role;

CREATE TABLE IF NOT EXISTS public.stock_alert_reads (
  event_id   uuid NOT NULL REFERENCES public.stock_alert_events(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users(id)                ON DELETE CASCADE,
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id)            ON DELETE CASCADE,
  read_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, user_id)
);

CREATE INDEX IF NOT EXISTS stock_alert_reads_user_tenant_idx
  ON public.stock_alert_reads (user_id, tenant_id);

ALTER TABLE public.stock_alert_reads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stock_alert_reads_own ON public.stock_alert_reads;
CREATE POLICY stock_alert_reads_own ON public.stock_alert_reads
  FOR ALL
  USING      (user_id = auth.uid() AND app.is_tenant_member(tenant_id))
  WITH CHECK (user_id = auth.uid() AND app.is_tenant_member(tenant_id));

REVOKE ALL ON public.stock_alert_reads FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.stock_alert_reads TO authenticated;
GRANT ALL ON public.stock_alert_reads TO service_role;

-- ── Regras por unidade ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.stock_alert_settings (
  tenant_id    uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  notify_low   boolean NOT NULL DEFAULT true,
  notify_zero  boolean NOT NULL DEFAULT true,
  notify_neg   boolean NOT NULL DEFAULT true,
  idle_days    integer NOT NULL DEFAULT 30 CHECK (idle_days BETWEEN 1 AND 365),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE public.stock_alert_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stock_alert_settings_select ON public.stock_alert_settings;
CREATE POLICY stock_alert_settings_select ON public.stock_alert_settings
  FOR SELECT USING (app.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS stock_alert_settings_write ON public.stock_alert_settings;
CREATE POLICY stock_alert_settings_write ON public.stock_alert_settings
  FOR ALL
  USING      (app.can_access_module(tenant_id, 'stock'))
  WITH CHECK (app.can_access_module(tenant_id, 'stock'));

REVOKE ALL ON public.stock_alert_settings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.stock_alert_settings TO authenticated;
GRANT ALL ON public.stock_alert_settings TO service_role;

-- ── Lógica ──────────────────────────────────────────────────────────────────
-- Gravidade: 0 ok · 1 abaixo do mínimo · 2 zerado · 3 negativo.
CREATE OR REPLACE FUNCTION app.stock_alert_severity(p_qty numeric, p_min numeric)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = 'app', 'public', 'pg_temp'
AS $$
  SELECT CASE
    WHEN p_qty < 0 THEN 3
    WHEN p_qty = 0 THEN 2
    WHEN coalesce(p_min, 0) > 0 AND p_qty < p_min THEN 1
    ELSE 0
  END;
$$;

-- Registra/resolve eventos para UM movimento já aplicado ao saldo.
-- Usado pelo gatilho (SECURITY DEFINER, já roda como dono) e pelo backfill
-- abaixo. SECURITY INVOKER de propósito: chamada direta por um cliente
-- esbarraria na RLS de stock_alert_events (sem INSERT/UPDATE).
CREATE OR REPLACE FUNCTION app.stock_alert_register(
  p_mov    public.stock_movements,
  p_before numeric,
  p_after  numeric,
  p_min    numeric
)
RETURNS void
LANGUAGE plpgsql
SET search_path = 'app', 'public', 'pg_temp'
AS $$
declare
  v_sb   integer := app.stock_alert_severity(p_before, p_min);
  v_sa   integer := app.stock_alert_severity(p_after,  p_min);
  v_kind text;
begin
  if v_sa > v_sb then
    v_kind := case v_sa when 3 then 'neg' when 2 then 'zero' else 'low' end;
    -- Não duplica: já existe evento aberto do mesmo tipo para o item.
    if not exists (
      select 1 from public.stock_alert_events e
       where e.stock_item_id = p_mov.stock_item_id
         and e.kind = v_kind
         and e.resolved_at is null
    ) then
      insert into public.stock_alert_events (
        tenant_id, stock_item_id, kind, qty_before, qty_after, min_qty,
        movement_id, movement_kind, reference_type, reference_id, notes,
        operation_id, performed_by, occurred_at
      ) values (
        p_mov.tenant_id, p_mov.stock_item_id, v_kind, p_before, p_after,
        nullif(p_min, 0),
        p_mov.id, p_mov.kind::text, p_mov.reference_type, p_mov.reference_id,
        p_mov.notes, p_mov.operation_id, p_mov.performed_by, p_mov.performed_at
      );
    end if;
  elsif v_sa = 0 then
    -- Voltou ao normal: resolve tudo que estava aberto para o item.
    update public.stock_alert_events e
       set resolved_at          = p_mov.performed_at,
           resolved_movement_id = p_mov.id,
           resolved_qty         = p_after,
           resolved_notes       = p_mov.notes
     where e.stock_item_id = p_mov.stock_item_id
       and e.resolved_at is null;
  end if;
end;
$$;

REVOKE ALL ON FUNCTION app.stock_alert_register(public.stock_movements, numeric, numeric, numeric)
  FROM PUBLIC, anon, authenticated;

-- Gatilho: roda DEPOIS de tg_stock_movements_apply (ordem alfabética dos
-- AFTER triggers: "tg_stock_movements_apply" < "tg_stock_movements_zalert"),
-- então stock_items.current_qty já inclui este movimento.
CREATE OR REPLACE FUNCTION app.tg_stock_movement_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
declare
  v_after  numeric;
  v_min    numeric;
  v_active boolean;
begin
  select si.current_qty, si.reorder_point, si.is_active
    into v_after, v_min, v_active
    from public.stock_items si
   where si.id = new.stock_item_id;

  if v_after is null or v_active is not true then
    return new;
  end if;

  perform app.stock_alert_register(new, v_after - new.qty, v_after, v_min);
  return new;
end;
$$;

REVOKE ALL ON FUNCTION app.tg_stock_movement_alert() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tg_stock_movements_zalert ON public.stock_movements;
CREATE TRIGGER tg_stock_movements_zalert
  AFTER INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_stock_movement_alert();

-- ── Backfill: últimos 14 dias ──────────────────────────────────────────────
-- Reconstrói o saldo após cada movimento a partir do saldo atual menos os
-- movimentos posteriores (ordem de gravação). O mínimo usado é o ATUAL do
-- item (o histórico do mínimo não é guardado) — aproximação aceitável.
do $$
declare
  r record;
begin
  if exists (select 1 from public.stock_alert_events) then
    return; -- idempotente: não refaz se já houver eventos
  end if;

  for r in
    select sm as mov,
           si.reorder_point as min_qty,
           si.current_qty - coalesce(sum(sm.qty) over (
             partition by sm.stock_item_id
             order by sm.created_at desc, sm.id desc
             rows between unbounded preceding and 1 preceding
           ), 0) as q_after
      from public.stock_movements sm
      join public.stock_items si on si.id = sm.stock_item_id
     where sm.created_at > now() - interval '14 days'
       and si.is_active
     order by sm.stock_item_id, sm.created_at, sm.id
  loop
    perform app.stock_alert_register(r.mov, r.q_after - (r.mov).qty, r.q_after, r.min_qty);
  end loop;
end;
$$;

-- O histórico do backfill nasce LIDO para quem já é membro: só o que
-- acontecer daqui pra frente aparece como novo no sino.
INSERT INTO public.stock_alert_user_state (tenant_id, user_id, read_until)
SELECT tm.tenant_id, tm.user_id, now()
  FROM public.tenant_members tm
ON CONFLICT (tenant_id, user_id) DO NOTHING;

-- ── GRANTs de schema (CLAUDE.md §5.2) ───────────────────────────────────────
grant usage on schema app to authenticated, anon, service_role;
grant execute on all functions in schema app to authenticated, anon, service_role;
alter default privileges in schema app
  grant execute on functions to authenticated, anon, service_role;

-- O grant em massa acima devolve EXECUTE nas funções internas; tira de novo.
REVOKE ALL ON FUNCTION app.stock_alert_register(public.stock_movements, numeric, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app.tg_stock_movement_alert() FROM PUBLIC, anon, authenticated;

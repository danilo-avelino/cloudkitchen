// Central de alertas do estoque (redesign Estoque, 2026-12-06).
//
// Store único compartilhado pelo sino do menu (desktop e celular) e pela
// página Estoque: os eventos vêm de stock_alert_events (gatilho no banco grava
// quando um insumo zera, fica abaixo do mínimo ou negativo, e resolve sozinho
// quando volta ao normal). Leitura é por usuário. Ver lib-supabase.jsx.
//
// Cross-file: tudo é exportado via window no fim do arquivo; quem usa lê
// window.X na hora de renderizar (esbuild trata cada .jsx como módulo).

const _skAlerts = {
  tenantId: null,
  events: [],
  readUntil: null,
  readIds: new Set(),
  settings: { notifyLow: true, notifyZero: true, notifyNeg: true, idleDays: 30 },
  members: {},
  loaded: false,
  loading: null,
  version: 0,
  listeners: new Set(),
  unsub: null,
  timer: null,
};

function _skAlertsEmit() {
  _skAlerts.version += 1;
  _skAlerts.listeners.forEach((fn) => { try { fn(); } catch (e) { console.warn(e); } });
}

function _skAlertsLoad() {
  const S = _skAlerts;
  if (S.loading) return S.loading;
  S.loading = (async () => {
    try {
      if (typeof dbListStockAlerts !== "function") return;
      const ctx = await dbGetCurrentContext();
      const tid = ctx?.tenant?.id || null;
      if (!tid) return;
      if (S.tenantId !== tid) {
        S.tenantId = tid;
        S.members = {};
        if (S.unsub) { try { S.unsub(); } catch {} }
        // Eventos nascem na mesma transação do movimento: escutar
        // stock_movements basta (stock_alert_events não está no realtime).
        S.unsub = typeof dbSubscribeTable === "function"
          ? dbSubscribeTable("stock_movements", tid, () => {
              clearTimeout(S.timer);
              S.timer = setTimeout(() => { _skAlertsLoad(); }, 1500);
            }, "INSERT")
          : null;
      }
      const needMembers = Object.keys(S.members).length === 0 && typeof dbListMembers === "function";
      const [ev, st, mem] = await Promise.all([
        dbListStockAlerts(tid, { days: 30 }),
        dbGetStockAlertSettings(tid),
        needMembers ? dbListMembers(tid) : Promise.resolve(null),
      ]);
      if (ev.data) {
        S.events = ev.data.events;
        S.readUntil = ev.data.readUntil;
        S.readIds = ev.data.readIds;
      } else if (ev.error) {
        console.warn("[alertas] falha ao carregar:", ev.error);
      }
      if (st?.data) S.settings = st.data;
      if (mem?.data) S.members = Object.fromEntries(mem.data.map((m) => [m.userId, m.name]));
      S.loaded = true;
    } finally {
      S.loading = null;
      _skAlertsEmit();
    }
  })();
  return S.loading;
}

async function _skAlertsMarkRead(ids) {
  const S = _skAlerts;
  const fresh = (ids || []).filter((id) => id && !S.readIds.has(id));
  if (!fresh.length || !S.tenantId) return;
  fresh.forEach((id) => S.readIds.add(id));
  _skAlertsEmit();
  const { error } = await dbMarkStockAlertsRead(S.tenantId, fresh);
  if (error) {
    fresh.forEach((id) => S.readIds.delete(id));
    _skAlertsEmit();
  }
}

async function _skAlertsMarkAll() {
  const S = _skAlerts;
  if (!S.tenantId) return;
  const prev = S.readUntil;
  S.readUntil = new Date().toISOString();
  _skAlertsEmit();
  const { data, error } = await dbMarkAllStockAlertsRead(S.tenantId);
  if (error) {
    S.readUntil = prev;
    _skAlertsEmit();
    window.showToast?.(`Erro ao marcar como lidos: ${error.message}`, { tone: "crit", ttl: 4000 });
    return;
  }
  S.readUntil = data;
}

async function _skAlertsSaveSettings(next) {
  const S = _skAlerts;
  if (!S.tenantId) return { error: new Error("Sem unidade") };
  const prev = S.settings;
  S.settings = { ...prev, ...next };
  _skAlertsEmit();
  const { error } = await dbSaveStockAlertSettings(S.tenantId, S.settings);
  if (error) {
    S.settings = prev;
    _skAlertsEmit();
  }
  return { error };
}

// ── Textos ──────────────────────────────────────────────────────────────────
const SK_ALERT_KIND = {
  zero: { v: "zerou", fg: "var(--crit)", bg: "var(--crit-soft)", icon: "M3 12 a9 9 0 1 0 18 0 a9 9 0 1 0 -18 0 M5.6 5.6 L18.4 18.4" },
  low:  { v: "ficou abaixo do mínimo", fg: "var(--warn)", bg: "var(--warn-soft)", icon: "M3 7 L9 13 L13 9 L21 17 M15 17 H21 V11" },
  neg:  { v: "ficou negativo", fg: "var(--crit)", bg: "var(--crit-soft)", icon: "M6 3 H15 L19 7 V21 H6 Z M9 14 H16" },
};
const SK_ALERT_DONE = { fg: "var(--ok)", bg: "var(--ok-soft)", icon: "M5 12 L10 17 L19 7" };
const _SK_WD = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

function skNum(v, dec) {
  const n = Number(v) || 0;
  const d = dec != null ? dec : (Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2);
  return n.toLocaleString("pt-BR", { maximumFractionDigits: d }).replace("-", "−");
}
function skBRL(v) {
  return `R$ ${(Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
const _skPad = (n) => String(n).padStart(2, "0");
const _skHM = (d) => `${_skPad(d.getHours())}:${_skPad(d.getMinutes())}`;
const _skDM = (d) => `${_skPad(d.getDate())}/${_skPad(d.getMonth() + 1)}`;
function _skDayDiff(d) {
  const a = new Date(d); a.setHours(0, 0, 0, 0);
  const b = new Date(); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / 864e5);
}
function skAlertDayKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function skAlertDayLabel(iso) {
  const d = new Date(iso);
  const diff = _skDayDiff(d);
  const wd = _SK_WD[d.getDay()];
  if (diff === 0) return `Hoje · ${wd}, ${_skDM(d)}`;
  if (diff === 1) return `Ontem · ${wd}, ${_skDM(d)}`;
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1)}, ${_skDM(d)}`;
}
// "hoje às 10:42" · "ontem às 22:48" · "sexta às 20:15" · "28/11 às 09:12"
function skAlertWhen(iso) {
  const d = new Date(iso);
  const diff = _skDayDiff(d);
  const day = diff === 0 ? "hoje" : diff === 1 ? "ontem" : diff < 7 ? _SK_WD[d.getDay()] : _skDM(d);
  return `${day} às ${_skHM(d)}`;
}
// Selo curto do painel do sino: "10:42" · "ontem, 22:48" · "sexta, 20:15"
function skAlertStamp(iso) {
  const d = new Date(iso);
  const diff = _skDayDiff(d);
  if (diff === 0) return _skHM(d);
  const day = diff === 1 ? "ontem" : diff < 7 ? _SK_WD[d.getDay()] : _skDM(d);
  return `${day}, ${_skHM(d)}`;
}

function _skNoteCause(n) {
  if (!n) return null;
  if (n.startsWith("inventory:")) return "Ajuste de inventário";
  return n;
}
function skAlertCause(ev) {
  const rt = ev.referenceType;
  const n = ev.notes || "";
  let cause;
  if (rt === "kitchen_request") {
    const m = n.match(/REQ-[A-Z0-9]+/i);
    cause = `Entrega da requisição${m ? " " + m[0] : ""}`;
  } else if (rt === "closing_count") cause = "Ajuste de inventário";
  else if (rt === "waste") cause = ev.movementKind === "expiration" ? "Vencimento" : "Desperdício";
  else if (rt === "production_order") cause = "Produção";
  else if (rt && rt.startsWith("supply_transfer")) cause = "Envio para a rede";
  else cause = _skNoteCause(n) || (ev.movementKind === "adjust" ? "Ajuste manual" : "Saída manual");
  return ev.operationName ? `${cause} · ${ev.operationName}` : cause;
}

// Tudo que a linha do alerta precisa mostrar.
function skAlertDescribe(ev) {
  const K = SK_ALERT_KIND[ev.kind] || SK_ALERT_KIND.zero;
  const done = !!ev.resolvedAt;
  const cause = skAlertCause(ev);
  const l1 = `${skNum(ev.qtyBefore)} → ${skNum(ev.qtyAfter)} ${ev.unit}`
    + (ev.kind === "low" && ev.minQty ? ` · mín ${skNum(ev.minQty)}` : "");
  return {
    title: `${ev.itemName} ${K.v}`,
    kindLabel: K.v,
    kindFg: K.fg,
    icon: done ? SK_ALERT_DONE.icon : K.icon,
    iFg: done ? SK_ALERT_DONE.fg : K.fg,
    iBg: done ? SK_ALERT_DONE.bg : K.bg,
    l1,
    cause,
    l2: ev.who ? `${cause} · por ${ev.who}` : cause,
    res: done
      ? `Resolvido ${skAlertWhen(ev.resolvedAt)}${ev.resolvedNotes ? " · " + (_skNoteCause(ev.resolvedNotes)) : ""}${ev.resolvedQty != null ? ` · agora ${skNum(ev.resolvedQty)} ${ev.unit}` : ""}`
      : "",
    time: _skHM(new Date(ev.occurredAt)),
    stamp: skAlertStamp(ev.occurredAt),
    when: skAlertWhen(ev.occurredAt),
  };
}

// ── Hook ────────────────────────────────────────────────────────────────────
function useStockAlerts() {
  const [, force] = React.useReducer((x) => x + 1, 0);
  useEffect(() => {
    _skAlerts.listeners.add(force);
    if (!_skAlerts.loaded && !_skAlerts.loading) _skAlertsLoad();
    return () => { _skAlerts.listeners.delete(force); };
  }, []);
  const S = _skAlerts;
  const derived = useMemo(() => {
    const st = S.settings;
    const allowed = (k) => (k === "low" ? st.notifyLow : k === "zero" ? st.notifyZero : st.notifyNeg) !== false;
    const ru = S.readUntil ? Date.parse(S.readUntil) : -Infinity;
    const events = S.events
      .filter((e) => allowed(e.kind))
      .map((e) => ({
        ...e,
        who: e.performedBy ? (S.members[e.performedBy] || null) : null,
        unread: Date.parse(e.createdAt) > ru && !S.readIds.has(e.id),
      }));
    // Evento aberto mais recente por insumo (o painel do item mostra "Zerou hoje às…").
    const openByItem = {};
    for (const e of events) {
      if (!e.resolvedAt && !openByItem[e.itemId]) openByItem[e.itemId] = e;
    }
    return { events, openByItem, unreadCount: events.filter((e) => e.unread).length };
  }, [S.version]);
  return {
    ready: S.loaded,
    tenantId: S.tenantId,
    settings: S.settings,
    ...derived,
    markRead: _skAlertsMarkRead,
    markAll: _skAlertsMarkAll,
    saveSettings: _skAlertsSaveSettings,
    reload: _skAlertsLoad,
  };
}

// ── Componentes ─────────────────────────────────────────────────────────────
function SkSeg({ value, onChange, options, size = "md", label }) {
  const h = size === "sm" ? 28 : 30;
  return (
    <div role="tablist" aria-label={label} style={{ display: "inline-flex", gap: 2, padding: 3, background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: size === "sm" ? 10 : 11, flex: "none" }}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button key={o.id} type="button" role="tab" aria-selected={on}
                  className={on ? undefined : "sk-dash-tab"}
                  onClick={() => onChange(o.id)}
                  style={{
                    display: "inline-flex", alignItems: "center", gap: 6, height: h,
                    padding: size === "sm" ? "0 11px" : "0 12px", border: 0, borderRadius: size === "sm" ? 7 : 8,
                    background: on ? "var(--fg-0)" : "transparent", color: on ? "var(--bg-1)" : "var(--fg-2)",
                    fontFamily: "var(--sans)", fontSize: size === "sm" ? 12.5 : 13, fontWeight: 500, whiteSpace: "nowrap", cursor: "pointer",
                  }}>
            {o.label}
            {o.count != null && <span className="tnum" style={{ fontSize: size === "sm" ? 11.5 : 12, fontWeight: 600, opacity: 0.7 }}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

function SkAlertIcon({ d, fg, bg, size = 30 }) {
  return (
    <span style={{ flex: "none", marginTop: 1, width: size, height: size, borderRadius: "50%", background: bg, display: "grid", placeItems: "center" }}>
      <svg width={size > 28 ? 14 : 13} height={size > 28 ? 14 : 13} viewBox="0 0 24 24" aria-hidden="true"
           style={{ fill: "none", stroke: fg, strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" }}>
        <path d={d} />
      </svg>
    </span>
  );
}

// Linha do alerta. variant "feed" (página) ou "bell" (painel do sino, compacta).
function StockAlertRow({ ev, variant = "feed", onOpen }) {
  const d = skAlertDescribe(ev);
  const done = !!ev.resolvedAt;
  const bell = variant === "bell";
  return (
    <button type="button" className="sk-alert-row" onClick={() => onOpen && onOpen(ev)}
            style={{
              display: "flex", alignItems: "flex-start", gap: 12, width: "100%", textAlign: "left",
              padding: "10px 16px", border: 0, borderBottom: "1px solid var(--line-soft)",
              background: "transparent", cursor: "pointer", fontFamily: "var(--sans)", color: "var(--fg-0)",
            }}>
      <SkAlertIcon d={d.icon} fg={d.iFg} bg={d.iBg} size={bell ? 28 : 30} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: bell ? 13 : 13.5, fontWeight: ev.unread ? 600 : 500, color: done ? "var(--fg-2)" : "var(--fg-0)" }}>{d.title}</span>
        {bell ? (
          <span className="tnum" style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{d.l1} · {d.cause}</span>
        ) : (
          <>
            <span className="tnum" style={{ display: "block", fontSize: 12.5, color: "var(--fg-2)" }}>{d.l1}</span>
            <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{d.l2}</span>
            {done && <span className="tnum" style={{ display: "block", marginTop: 2, fontSize: 12, fontWeight: 500, color: "var(--ok)" }}>{d.res}</span>}
          </>
        )}
      </span>
      <span style={{ flex: "none", display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 7 }}>
        <span className="tnum" style={{ fontSize: bell ? 11.5 : 12, color: "var(--fg-3)", whiteSpace: "nowrap" }}>{bell ? d.stamp : d.time}</span>
        {ev.unread && <span role="img" aria-label="Não lido" style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--accent-bright)" }} />}
      </span>
    </button>
  );
}

// Lista agrupada por dia, com cabeçalho do dia grudado no topo ao rolar.
function StockAlertFeed({ events, onOpen, emptyText = "Nenhum alerta aqui.", variant = "feed", loading = false }) {
  const groups = useMemo(() => {
    const out = [];
    const idx = {};
    for (const e of events) {
      const k = skAlertDayKey(e.occurredAt);
      if (idx[k] == null) { idx[k] = out.length; out.push({ key: k, label: skAlertDayLabel(e.occurredAt), items: [] }); }
      out[idx[k]].items.push(e);
    }
    return out;
  }, [events]);
  if (loading && events.length === 0) {
    return <p style={{ margin: 0, padding: "36px 16px", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>Carregando alertas…</p>;
  }
  if (groups.length === 0) {
    return <p style={{ margin: 0, padding: "36px 16px", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>{emptyText}</p>;
  }
  return groups.map((g) => (
    <div key={g.key}>
      <div style={{ position: "sticky", top: 0, zIndex: 1, padding: "6px 16px", background: "var(--bg-2)", borderBottom: "1px solid var(--line-soft)", fontSize: 12, fontWeight: 500, color: "var(--fg-3)" }}>{g.label}</div>
      {g.items.map((e) => <StockAlertRow key={e.id} ev={e} variant={variant} onOpen={onOpen} />)}
    </div>
  ));
}

function SkBellGlyph({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
         style={{ fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" }}>
      <path d="M6 16 V11 a6 6 0 0 1 12 0 V16 L19.5 18 H4.5 Z" /><path d="M10 21 H14" />
    </svg>
  );
}

function SkUnreadBadge({ n }) {
  if (!n) return null;
  return (
    <span className="tnum" style={{
      position: "absolute", top: 1, right: 0, minWidth: 17, height: 17, padding: "0 4px", borderRadius: 9,
      background: "var(--crit)", color: "#fff", fontSize: 10.5, fontWeight: 700, display: "grid", placeItems: "center",
      boxShadow: "0 0 0 2px var(--bg-1)",
    }}>{n > 99 ? "99+" : n}</span>
  );
}

// "Marcar todos como lidos" com guard de duplo clique.
function SkMarkAllButton({ label = "Marcar todos como lidos", disabled }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try { await _skAlertsMarkAll(); } finally { setBusy(false); }
  };
  return (
    <button type="button" className="sk-link" onClick={run} disabled={busy || disabled}
            style={{ border: 0, background: "none", padding: 0, fontFamily: "var(--sans)", fontSize: 12.5, fontWeight: 500, color: "var(--fg-2)", cursor: busy || disabled ? "default" : "pointer", opacity: disabled ? 0.5 : 1 }}>
      {busy ? "Carregando…" : label}
    </button>
  );
}

// Sino do menu lateral + painel. onOpenItem(itemId) leva ao insumo no Estoque.
function StockAlertBell({ onOpenItem }) {
  const A = useStockAlerts();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("unread");
  const [rules, setRules] = useState(false);
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const [pos, setPos] = useState({ left: 250, top: 14 });

  useEffect(() => {
    if (!open) return;
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ left: Math.min(r.right + 10, window.innerWidth - 410), top: Math.max(10, r.top - 6) });
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mousedown", onDown); };
  }, [open]);

  const list = tab === "unread" ? A.events.filter((e) => e.unread) : A.events;
  const openEv = (ev) => {
    A.markRead([ev.id]);
    setOpen(false);
    onOpenItem && onOpenItem(ev.itemId);
  };

  return (
    <>
      <button ref={btnRef} type="button" className="sk-ghost" onClick={() => setOpen((v) => !v)}
              aria-label={`Notificações, ${A.unreadCount} não lidas`} aria-expanded={open}
              style={{
                position: "relative", flex: "none", width: 34, height: 34, borderRadius: 9, border: 0,
                display: "grid", placeItems: "center", color: "var(--fg-2)", cursor: "pointer",
                background: open ? "var(--bg-3)" : "transparent",
              }}>
        <SkBellGlyph />
        <SkUnreadBadge n={A.unreadCount} />
      </button>
      {open && ReactDOM.createPortal(
        <div ref={panelRef} role="dialog" aria-label="Notificações" style={{
          position: "fixed", top: pos.top, left: pos.left, width: 400, maxWidth: "calc(100vw - 20px)", maxHeight: "min(680px, calc(100vh - 28px))",
          background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14,
          boxShadow: "0 24px 60px -20px rgba(22,24,27,.45)", zIndex: 190,
          display: "flex", flexDirection: "column", overflow: "hidden", fontFamily: "var(--sans)",
        }}>
          <div style={{ padding: "14px 14px 10px 16px", display: "flex", alignItems: "center", gap: 10 }}>
            <h2 style={{ flex: 1, margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>Notificações</h2>
            <SkMarkAllButton label="Marcar todas como lidas" disabled={A.unreadCount === 0} />
            <button type="button" className="sk-ghost" aria-label="Fechar notificações" onClick={() => setOpen(false)}
                    style={{ width: 30, height: 30, borderRadius: 8, border: 0, background: "transparent", display: "grid", placeItems: "center", color: "var(--fg-2)", cursor: "pointer" }}>
              <I.X size={15} />
            </button>
          </div>
          <div style={{ padding: "0 16px 10px" }}>
            <SkSeg size="sm" label="Notificações" value={tab} onChange={setTab} options={[
              { id: "unread", label: "Não lidas", count: A.unreadCount },
              { id: "all", label: "Todas", count: A.events.length },
            ]} />
          </div>
          <div style={{ flex: 1, minHeight: 120, overflowY: "auto", borderTop: "1px solid var(--line)" }}>
            <StockAlertFeed events={list} variant="bell" onOpen={openEv} loading={!A.ready}
                            emptyText={tab === "unread" ? "Tudo lido por aqui." : "Nenhum alerta nos últimos 30 dias."} />
          </div>
          <div style={{ padding: "10px 16px", borderTop: "1px solid var(--line)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, fontSize: 12.5 }}>
            <span style={{ color: "var(--fg-3)" }}>Por enquanto só alertas de estoque</span>
            <button type="button" className="sk-link" onClick={() => { setOpen(false); setRules(true); }}
                    style={{ border: 0, background: "none", padding: 0, fontFamily: "var(--sans)", fontSize: 12.5, fontWeight: 600, color: "var(--accent-bright)", cursor: "pointer" }}>
              Regras de alerta
            </button>
          </div>
        </div>,
        document.body,
      )}
      {rules && <StockAlertRulesModal onClose={() => setRules(false)} />}
    </>
  );
}

function SkSwitch({ on, onClick, label, busy }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick} disabled={busy}
            style={{ position: "relative", flex: "none", width: 38, height: 22, borderRadius: 11, border: 0, padding: 0,
                     background: on ? "var(--accent-bright)" : "var(--line-strong)", cursor: busy ? "wait" : "pointer",
                     opacity: busy ? 0.6 : 1, transition: "background 140ms ease" }}>
      <span style={{ position: "absolute", top: 3, left: on ? 19 : 3, width: 16, height: 16, borderRadius: "50%", background: "#fff", boxShadow: "0 1px 2px rgba(0,0,0,.25)", transition: "left 140ms ease" }} />
    </button>
  );
}

// Regras de alerta (por unidade). idleCount = quantos insumos estão parados hoje.
function StockAlertRulesModal({ onClose, idleCount = null }) {
  const A = useStockAlerts();
  const [busyKey, setBusyKey] = useState(null);
  const Modal = window.Modal;
  const RULES = [
    ["notifyZero", "Zerar", "Saldo chega a zero com consumo recente"],
    ["notifyLow", "Ficar abaixo do mínimo", "Só na hora que cruza o mínimo, não todo dia"],
    ["notifyNeg", "Ficar negativo", "Saiu mais do que entrou: falta lançar nota"],
  ];
  const toggle = async (key) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      const { error } = await A.saveSettings({ [key]: !(A.settings[key] !== false) });
      if (error) window.showToast?.(`Não foi possível salvar: ${error.message}`, { tone: "crit", ttl: 4500 });
    } finally {
      setBusyKey(null);
    }
  };
  const h3 = { margin: 0, padding: "14px 0 4px", fontSize: 12.5, fontWeight: 600, color: "var(--fg-3)" };
  const row = { display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--line-soft)" };
  const chip = (txt, on) => (
    <span style={{ display: "inline-flex", alignItems: "center", height: 28, padding: "0 11px", borderRadius: 999, fontSize: 12.5, fontWeight: 600,
                   background: on ? "var(--ok-soft)" : "var(--bg-3)", color: on ? "var(--ok)" : "var(--fg-3)" }}>{txt}</span>
  );
  return (
    <Modal title="Regras de alerta" subtitle="Quando o estoque avisa e quando fica quieto. Vale para toda a unidade."
           width={540} onClose={onClose}
           footer={<button type="button" className="btn" onClick={onClose}>Fechar</button>}>
      <div style={{ padding: "0 22px 8px", fontFamily: "var(--sans)" }}>
        <h3 style={{ ...h3, paddingTop: 8 }}>Avisar quando um insumo</h3>
        {RULES.map(([key, l, s]) => {
          const on = A.settings[key] !== false;
          return (
            <div key={key} style={row}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 13.5, fontWeight: 500, color: "var(--fg-0)" }}>{l}</span>
                <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{busyKey === key ? "Carregando…" : s}</span>
              </span>
              <SkSwitch on={on} label={l} busy={busyKey === key} onClick={() => toggle(key)} />
            </div>
          );
        })}
        {[["Preço de compra subir", "Mais de 5% em relação à compra anterior"], ["Diferença grande no inventário", "Contagem acima de 10% do saldo esperado"]].map(([l, s]) => (
          <div key={l} style={row}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 13.5, fontWeight: 500, color: "var(--fg-2)" }}>{l}</span>
              <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{s}</span>
            </span>
            <span style={{ flex: "none", height: 22, padding: "0 9px", borderRadius: 999, background: "var(--bg-3)", color: "var(--fg-3)", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center" }}>em breve</span>
          </div>
        ))}
        <h3 style={h3}>Não avisar</h3>
        <div style={{ ...row, display: "block", fontSize: 13, color: "var(--fg-2)", lineHeight: 1.5 }}>
          Insumos <strong style={{ fontWeight: 600, color: "var(--fg-0)" }}>parados</strong>: zerados e sem consumo há {A.settings.idleDays || 30} dias ou mais.
          {idleCount != null && <> Hoje são {idleCount}.</>}
        </div>
        <h3 style={h3}>Resolver sozinho</h3>
        <div style={{ ...row, display: "block", fontSize: 13, color: "var(--fg-2)", lineHeight: 1.5 }}>
          Quando uma entrada põe o saldo de volta acima do mínimo, o alerta fecha e mostra o que resolveu.
        </div>
        <h3 style={h3}>Onde avisar</h3>
        <div style={{ ...row, display: "flex", flexWrap: "wrap", gap: 8 }}>
          {chip("No app · ativo", true)}
          {chip("WhatsApp · em breve", false)}
          {chip("E-mail · em breve", false)}
        </div>
      </div>
    </Modal>
  );
}

// Filtro Abertos / Resolvidos / Todos (página Estoque e tela cheia do celular).
function skAlertTabs(events, value, onChange, size) {
  const nOpen = events.filter((e) => !e.resolvedAt).length;
  return {
    list: value === "open" ? events.filter((e) => !e.resolvedAt)
        : value === "resolved" ? events.filter((e) => e.resolvedAt) : events,
    seg: (
      <SkSeg size={size} label="Situação do alerta" value={value} onChange={onChange} options={[
        { id: "open", label: "Abertos", count: nOpen },
        { id: "resolved", label: "Resolvidos", count: events.length - nOpen },
        { id: "all", label: "Todos", count: events.length },
      ]} />
    ),
  };
}

// Celular · botão do sino no topo (abre a tela cheia).
function StockAlertBellMobile({ onOpenItem }) {
  const A = useStockAlerts();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`Notificações, ${A.unreadCount} não lidas`} style={{
        position: "relative", width: 40, height: 40, borderRadius: 10, flexShrink: 0,
        background: "var(--bg-1)", border: "1px solid var(--line)", color: "var(--fg-2)",
        display: "grid", placeItems: "center",
      }}>
        <SkBellGlyph />
        <SkUnreadBadge n={A.unreadCount} />
      </button>
      {open && <StockAlertsSheet onClose={() => setOpen(false)}
                                 onOpenItem={(id) => { setOpen(false); onOpenItem && onOpenItem(id); }} />}
    </>
  );
}

// Celular · notificações em tela cheia.
function StockAlertsSheet({ onClose, onOpenItem }) {
  const A = useStockAlerts();
  const [tab, setTab] = useState("open");
  const [rules, setRules] = useState(false);
  const t = skAlertTabs(A.events, tab, setTab, "sm");
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !rules) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, rules]);
  const openEv = (ev) => { A.markRead([ev.id]); onOpenItem && onOpenItem(ev.itemId); };
  const iconBtn = { flex: "none", width: 40, height: 40, borderRadius: 10, border: 0, background: "transparent", display: "grid", placeItems: "center", color: "var(--fg-2)" };
  return ReactDOM.createPortal(
    <div role="dialog" aria-modal="true" aria-label="Notificações" style={{ position: "fixed", inset: 0, zIndex: 450, background: "var(--bg-0)", display: "flex", flexDirection: "column", fontFamily: "var(--sans)" }}>
      <header style={{ flex: "none", minHeight: 56, display: "flex", alignItems: "center", gap: 6, padding: "calc(8px + env(safe-area-inset-top)) 6px 8px 16px", borderBottom: "1px solid var(--line)" }}>
        <h2 style={{ flex: 1, margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--fg-0)" }}>Notificações</h2>
        <button type="button" aria-label="Regras de alerta" onClick={() => setRules(true)} style={iconBtn}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }}><path d="M4 7 H14 M18 7 H20 M4 17 H6 M10 17 H20 M16 5 V9 M8 15 V19" /></svg>
        </button>
        <button type="button" aria-label="Fechar" onClick={onClose} style={iconBtn}><I.X size={18} /></button>
      </header>
      <div style={{ flex: "none", padding: "10px 14px", display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid var(--line)" }}>
        {t.seg}
        <span style={{ flex: 1 }} />
        <SkMarkAllButton label="Ler todas" disabled={A.unreadCount === 0} />
      </div>
      <div style={{ flex: 1, overflowY: "auto", WebkitOverflowScrolling: "touch", background: "var(--bg-1)" }}>
        <StockAlertFeed events={t.list} onOpen={openEv} loading={!A.ready} />
        <p style={{ margin: 0, padding: "14px 16px 24px", textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>
          Avisa quando um insumo zera, fica abaixo do mínimo ou negativo. Parados não avisam.
        </p>
      </div>
      {rules && <StockAlertRulesModal onClose={() => setRules(false)} />}
    </div>,
    document.body,
  );
}

// Leva ao insumo na página Estoque (abre o detalhe quando a lista carregar).
function skOpenStockItem(itemId, setPage) {
  window.__skOpenStockItem = itemId;
  window.dispatchEvent(new CustomEvent("sk:open-stock-item", { detail: itemId }));
  setPage && setPage("stock");
}

Object.assign(window, {
  useStockAlerts, skAlertDescribe, skAlertWhen, skAlertCause, skNum, skBRL, skAlertTabs, skOpenStockItem,
  SK_ALERT_KIND, SkSeg, SkSwitch, SkBellGlyph, SkUnreadBadge, SkMarkAllButton,
  StockAlertRow, StockAlertFeed, StockAlertBell, StockAlertBellMobile, StockAlertsSheet, StockAlertRulesModal,
});

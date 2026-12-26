// Bônus CMV · Nippon — tela de TV da cozinha para a equipe de sushimans (rota #/bonus-nippon,
// tela cheia, sem o shell). Mostra o CMV das últimas 4 semanas fechadas do Nippon, a régua
// (ponto de partida ajustado pelo preço do salmão → alvo 32%), o bônus por sushiman e o
// gráfico das últimas 8 semanas + a semana em andamento (parcial, fora do cálculo).
//
// CMV = mesma fonte e mesmo cálculo da aba Semanal de "CMV & margem" (window.buildWeeklyRows,
// filtrado pela operação Nippon com rateio de uso compartilhado). Regras do bônus em
// lib-bonus-nippon.js. Parâmetros e trava ficam no navegador (localStorage, por unidade),
// decisão do usuário em 2026-12-17: configurar na própria TV.
//
// Com `tvKey` (link #/bonus-nippon?k=<chave>) abre sem login: os totais vêm prontos da edge
// function bonus-tv, que confere a chave.

import {
  BONUS_DEFAULTS, computeBonus, salmonAvgPrice, lastClosedWeeks,
} from "./lib-bonus-nippon.js";

const NIPPON_OP_ID = "acebeb92-0e47-423b-a0a0-ee2d50746145";
const BN_REFRESH_MS = 5 * 60 * 1000;
const BN_LOCK_REASONS = [
  "Gramagem abaixo da ficha técnica",
  "Meta de detratoras não batida",
];

// Paleta fixa escura (TV): legível de longe, independe do tema do app.
const BN = {
  bg: "#0b0f14", card: "#131a22", line: "#243041", fg0: "#f4f7fb", fg1: "#c9d3df", fg2: "#8b99ab",
  ok: "#34d399", okSoft: "rgba(52,211,153,0.14)", warn: "#fbbf24", crit: "#f87171", critSoft: "rgba(248,113,113,0.14)",
  accent: "#60a5fa",
};

const _bnYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const _bnAddDays = (iso, n) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return _bnYmd(d); };
const _bnDM = (iso) => { const [, m, d] = iso.split("-"); return `${d}/${m}`; };
const _bnBRL = (v) => "R$ " + Math.round(v || 0).toLocaleString("pt-BR");
const _bnPct = (v, dec = 1) => v == null ? "—" : v.toLocaleString("pt-BR", { minimumFractionDigits: dec, maximumFractionDigits: dec }) + "%";
const _bnNum = (s) => { const n = Number(String(s ?? "").trim().replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };

function _bnStoreKey(tenantId) { return `ck.bonusNippon.v1.${tenantId || "anon"}`; }
function _bnLoadSettings(tenantId) {
  try {
    const raw = JSON.parse(localStorage.getItem(_bnStoreKey(tenantId)) || "{}");
    return { params: { ...BONUS_DEFAULTS, ...(raw.params || {}) }, lock: raw.lock || null };
  } catch { return { params: { ...BONUS_DEFAULTS }, lock: null }; }
}

async function _bnLoadTv(tvKey) {
  const { supabaseUrl, supabaseAnonKey } = window.SK_CONFIG;
  const res = await fetch(supabaseUrl + "/functions/v1/bonus-tv", {
    method: "POST",
    headers: { "content-type": "application/json", apikey: supabaseAnonKey },
    body: JSON.stringify({ k: tvKey }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "Falha ao carregar.");
  return body;
}

// Carrega a janela (8 semanas fechadas + semana atual) e o salmão das 4 semanas fechadas.
function useBonusNipponData(tvKey) {
  const [state, setState] = useState({ loading: true, error: null, tenantId: null, opSlug: null, weeks: [], salmon: null, updatedAt: null });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), BN_REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (tvKey) {
          const tv = await _bnLoadTv(tvKey);
          if (!cancelled) setState({ loading: false, error: null, tenantId: tv.tenantId, opSlug: null, weeks: tv.weeks, salmon: tv.salmon, updatedAt: new Date() });
          return;
        }
        const ctx = await window.dbGetCurrentContext?.();
        const tid = ctx?.tenant?.id;
        if (!tid) throw new Error("Sem unidade ativa.");
        const op = (window.MOCK?.OPERATIONS || []).find((o) => o.id === NIPPON_OP_ID);
        if (!op) { if (!cancelled) setState((s) => ({ ...s, loading: false, tenantId: tid, error: "A operação Nippon não existe nesta unidade." })); return; }

        const curMon = window.cmvWeekMonday(_bnYmd(new Date()));
        const fromDate = _bnAddDays(curMon, -7 * 8);
        const toDate = _bnYmd(new Date());
        const fromIso = new Date(fromDate + "T00:00:00").toISOString();
        const toEnd = new Date(toDate + "T23:59:59.999").toISOString();
        const periodFromIso = new Date(_bnAddDays(curMon, -28) + "T00:00:00").toISOString();
        const periodToIso = new Date(curMon + "T00:00:00").toISOString();

        const [revRes, movRes, salRes] = await Promise.all([
          window.dbRevenueDaily(tid, fromDate, toDate),
          window.dbStockSummary(tid, fromIso, toEnd, "week"),
          window.dbListSalmonRequested(tid, periodFromIso, periodToIso),
        ]);
        const err = revRes.error || movRes.error || salRes.error;
        if (err) throw err;
        const movs = movRes.data || [];
        const splits = {};
        for (const [rid, arr] of Object.entries(movRes.splits || {})) {
          splits[rid] = arr.map((s) => ({ slug: window.MOCK.opById(s.op)?.slug || s.op, pct: s.pct }));
        }
        const weeks = window.buildWeeklyRows(revRes.data || [], movs, splits, op.slug);
        if (cancelled) return;
        setState({ loading: false, error: null, tenantId: tid, opSlug: op.slug, weeks, salmon: salmonAvgPrice(salRes.data), updatedAt: new Date() });
      } catch (e) {
        if (!cancelled) setState((s) => ({ ...s, loading: false, error: e?.message || "Falha ao carregar." }));
      }
    })();
    return () => { cancelled = true; };
  }, [tick, tvKey]);

  return [state, () => setTick((t) => t + 1)];
}

function BonusNippon({ tvKey = null }) {
  const isMobile = typeof window.useIsMobile === "function" ? window.useIsMobile() : false;
  const [data, reload] = useBonusNipponData(tvKey);
  const [settings, setSettings] = useState(() => _bnLoadSettings(null));
  const [editing, setEditing] = useState(false);

  useEffect(() => { if (data.tenantId) setSettings(_bnLoadSettings(data.tenantId)); }, [data.tenantId]);

  const curMon = window.cmvWeekMonday(_bnYmd(new Date()));
  const periodWeeks = useMemo(() => lastClosedWeeks(data.weeks, curMon, 4), [data.weeks, curMon]);
  const periodKey = periodWeeks.length ? periodWeeks[periodWeeks.length - 1].week : null;
  const periodFrom = _bnAddDays(curMon, -28);
  const periodTo = _bnAddDays(curMon, -1);
  const lock = settings.lock && settings.lock.active && settings.lock.period === periodKey ? settings.lock : null;

  const totals = useMemo(() => periodWeeks.reduce((a, w) => ({ revenue: a.revenue + w.revenue, cogs: a.cogs + w.cogs }), { revenue: 0, cogs: 0 }), [periodWeeks]);
  const r = computeBonus({ revenue: totals.revenue, cogs: totals.cogs, salmonPrice: data.salmon, locked: !!lock }, settings.params);
  const current = data.weeks.find((w) => w.week === curMon) || null;
  const chartWeeks = useMemo(() => {
    const out = [];
    for (let i = 8; i >= 0; i--) {
      const wk = _bnAddDays(curMon, -7 * i);
      const w = data.weeks.find((x) => x.week === wk);
      out.push({ week: wk, cmv: w?.cmv ?? null, partial: i === 0, inPeriod: i >= 1 && i <= 4 });
    }
    return out;
  }, [data.weeks, curMon]);

  const saveSettings = (next) => {
    try { localStorage.setItem(_bnStoreKey(data.tenantId), JSON.stringify(next)); } catch {}
    setSettings(next);
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };

  const vw = (n) => isMobile ? `${n * 2.4}vw` : `clamp(${Math.round(n * 8)}px, min(${n}vw, ${(n * 1.75).toFixed(2)}vh), ${Math.round(n * 22)}px)`;
  const card = { background: BN.card, border: `1px solid ${BN.line}`, borderRadius: 18, padding: isMobile ? 16 : "min(1.6vw, 2.2vh)" };
  const label = { fontSize: vw(1.05), color: BN.fg2, fontWeight: 500 };

  return (
    <div style={{ height: "100vh", overflow: isMobile ? "auto" : "hidden", background: BN.bg, color: BN.fg0, padding: isMobile ? 14 : "min(1.8vw, 2.4vh) 2.2vw", display: "flex", flexDirection: "column", gap: isMobile ? 12 : "min(1.2vw, 1.6vh)", fontFamily: "inherit", boxSizing: "border-box" }}>
      {/* Cabeçalho */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: vw(2.1), fontWeight: 700, letterSpacing: "-0.01em" }}>Bônus CMV · Nippon</div>
          <div style={{ fontSize: vw(1.05), color: BN.fg2, marginTop: 2 }}>
            Últimas 4 semanas fechadas · {_bnDM(periodFrom)} a {_bnDM(periodTo)}
            {data.updatedAt && ` · atualizado às ${data.updatedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <BnButton onClick={reload} disabled={data.loading}>Atualizar</BnButton>
          {!isMobile && <BnButton onClick={toggleFullscreen}>Tela cheia</BnButton>}
          <BnButton onClick={() => setEditing(true)} disabled={!data.tenantId}>Ajustes</BnButton>
          {!tvKey && <BnButton onClick={() => { window.location.hash = "/cmv"; }}>Sair</BnButton>}
        </div>
      </div>

      {data.error && <div style={{ ...card, color: BN.crit, fontSize: vw(1.2) }}>{data.error}</div>}
      {data.loading && !data.updatedAt && !data.error && <div style={{ ...card, color: BN.fg2, fontSize: vw(1.2) }}>Carregando…</div>}

      {data.updatedAt && !data.error && (
        <>
          {lock && (
            <div style={{ ...card, background: BN.critSoft, borderColor: BN.crit, color: BN.crit, fontSize: vw(1.5), fontWeight: 600 }}>
              Trava ativa neste período: {lock.reason || "definida pela gestão"}. Bônus zerado.
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.15fr 1fr", gap: isMobile ? 12 : "min(1.2vw, 1.6vh)" }}>
            {/* Número principal */}
            <div style={{ ...card, display: "flex", flexDirection: "column", justifyContent: "center", gap: "0.6vw", background: lock ? BN.card : `linear-gradient(160deg, ${BN.okSoft}, ${BN.card} 70%)` }}>
              <div style={label}>Bônus por sushiman</div>
              <div style={{ fontSize: isMobile ? "16vw" : "clamp(48px, min(7.5vw, 12vh), 220px)", fontWeight: 800, lineHeight: 1, color: r.perChef > 0 ? BN.ok : BN.fg1, letterSpacing: "-0.03em" }}>
                {_bnBRL(r.perChef)}
              </div>
              <div style={{ fontSize: vw(1.4), color: BN.fg1 }}>
                Equipe: <b>{_bnBRL(r.team)}</b> · {settings.params.chefs} sushimans · {settings.params.teamPct}% da economia
              </div>
              {r.next && !lock && (
                <div style={{ marginTop: "0.8vw", fontSize: vw(1.45), color: BN.warn, fontWeight: 600 }}>
                  Faltam {_bnPct(r.next.missing, 1).replace("%", "")} ponto{r.next.missing >= 2 ? "s" : ""} de CMV para mais {_bnBRL(r.next.gainPerChef)} por sushiman
                </div>
              )}
              {!r.next && r.level === settings.params.target && !lock && (
                <div style={{ marginTop: "0.8vw", fontSize: vw(1.45), color: BN.ok, fontWeight: 600 }}>Alvo final de {settings.params.target}% alcançado!</div>
              )}
            </div>

            {/* KPIs */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: isMobile ? 12 : "min(1.2vw, 1.6vh)" }}>
              <BnKpi card={card} label="CMV · 4 semanas" value={_bnPct(r.cmv)} sub={r.level != null ? `nível ${r.level}%` : ""} vw={vw} color={r.cmv != null && r.cmv < r.start ? BN.ok : BN.crit} />
              <BnKpi card={card} label="Ponto de partida" value={`${r.start}%`} sub={data.salmon != null ? `salmão a R$ ${data.salmon.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/kg` : "sem salmão no período"} vw={vw} />
              <BnKpi card={card} label="Pontos economizados" value={String(r.points)} sub={r.points === 1 ? "ponto de CMV" : "pontos de CMV"} vw={vw} color={r.points > 0 ? BN.ok : BN.fg1} />
              <BnKpi card={card} label="Salmão economizado" value={`${(r.economy / (data.salmon || settings.params.salmonRef)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} kg`} sub="nas 4 semanas" vw={vw} />
            </div>
          </div>

          <BnRuler card={card} vw={vw} start={r.start} target={settings.params.target} cmv={r.cmv} level={r.level} />
          <BnChart card={card} vw={vw} weeks={chartWeeks} start={r.start} isMobile={isMobile} current={current} />
        </>
      )}

      {editing && (
        <BnSettingsModal
          settings={settings} periodKey={periodKey} periodLabel={`${_bnDM(periodFrom)} a ${_bnDM(periodTo)}`}
          onClose={() => setEditing(false)}
          onSave={(next) => { saveSettings(next); setEditing(false); }}
        />
      )}
    </div>
  );
}

function BnButton({ children, ...rest }) {
  return (
    <button {...rest} style={{
      background: "transparent", color: BN.fg2, border: `1px solid ${BN.line}`, borderRadius: 10,
      padding: "8px 14px", fontSize: 13, fontWeight: 500, cursor: rest.disabled ? "default" : "pointer", opacity: rest.disabled ? 0.5 : 1,
    }}>{children}</button>
  );
}

function BnKpi({ card, label, value, sub, vw, color }) {
  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: "0.3vw", justifyContent: "center" }}>
      <div style={{ fontSize: vw(1.05), color: BN.fg2, fontWeight: 500 }}>{label}</div>
      <div style={{ fontSize: vw(3.2), fontWeight: 750, lineHeight: 1.05, color: color || BN.fg0 }}>{value}</div>
      <div style={{ fontSize: vw(1), color: BN.fg2 }}>{sub}</div>
    </div>
  );
}

// Régua horizontal do ponto de partida (esquerda) até o alvo final (direita), de 1 em 1 ponto.
function BnRuler({ card, vw, start, target, cmv, level }) {
  const hi = Math.max(start, target + 1);
  const levels = [];
  for (let l = hi; l >= target; l--) levels.push(l);
  const span = hi - target;
  const pos = cmv == null ? null : Math.max(0, Math.min(1, (hi - cmv) / span));
  return (
    <div style={card}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: vw(1.05), color: BN.fg2, marginBottom: "min(1.4vw, 1.8vh)" }}>
        <span>Régua · quanto menor o CMV, maior o bônus</span>
        <span>{cmv != null && cmv > start ? `CMV acima do ponto de partida (${start}%)` : ""}</span>
      </div>
      <div style={{ position: "relative", height: "min(4.2vw, 6vh)", minHeight: 44 }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: "40%", height: 10, borderRadius: 5, background: BN.line }} />
        {pos != null && (
          <div style={{ position: "absolute", left: 0, width: `${pos * 100}%`, top: "40%", height: 10, borderRadius: 5, background: BN.ok }} />
        )}
        {levels.map((l) => {
          const x = (hi - l) / span;
          const reached = level != null && l >= level && l < start;
          return (
            <div key={l} style={{ position: "absolute", left: `${x * 100}%`, top: 0, transform: "translateX(-50%)", display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
              <div style={{ width: 2, height: "1.2vw", minHeight: 12, background: reached ? BN.ok : BN.fg2, opacity: 0.8 }} />
              <div style={{ marginTop: "1.2vw", fontSize: vw(1.05), fontWeight: l === level ? 800 : 500, color: l === level ? BN.fg0 : reached ? BN.ok : BN.fg2 }}>{l}%</div>
            </div>
          );
        })}
        {pos != null && (
          <div style={{ position: "absolute", left: `${pos * 100}%`, top: "calc(40% - 9px)", transform: "translateX(-50%)", width: 28, height: 28, borderRadius: "50%", background: BN.fg0, border: `5px solid ${BN.ok}`, boxSizing: "border-box" }} title={_bnPct(cmv)} />
        )}
      </div>
    </div>
  );
}

// Barras do CMV das últimas 8 semanas + semana atual (parcial). As 4 do período em destaque.
function BnChart({ card, vw, weeks, start, isMobile, current }) {
  const vals = weeks.map((w) => w.cmv).filter((v) => v != null);
  const max = Math.max(start + 4, ...vals, 10);
  const min = 0;
  const H = 100;
  const y = (v) => H - ((v - min) / (max - min)) * H;
  return (
    <div style={{ ...card, flex: 1, display: "flex", flexDirection: "column", minHeight: isMobile ? 240 : "28vh" }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: vw(1.05), color: BN.fg2, marginBottom: "0.8vw", gap: 12, flexWrap: "wrap" }}>
        <span>CMV por semana · as 4 em destaque contam para o bônus</span>
        <span>Semana atual (parcial, fora do cálculo): <b style={{ color: BN.fg0 }}>{_bnPct(current?.cmv ?? null)}</b></span>
      </div>
      <div style={{ position: "relative", flex: 1, display: "flex", alignItems: "stretch", gap: "1vw", marginTop: "2em" }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: `${y(start)}%`, borderTop: `2px dashed ${BN.warn}`, opacity: 0.7 }}>
          <span style={{ position: "absolute", left: 0, top: 4, fontSize: vw(0.9), color: BN.warn, background: BN.card, padding: "0 6px", borderRadius: 4, zIndex: 1 }}>partida {start}%</span>
        </div>
        {weeks.map((w) => {
          const h = w.cmv == null ? 0 : 100 - y(w.cmv);
          const color = w.partial ? BN.accent : w.cmv == null ? BN.line : w.cmv < start ? BN.ok : BN.crit;
          return (
            <div key={w.week} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", minWidth: 0 }}>
              <div style={{ position: "relative", flex: 1, width: "100%", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                <div style={{
                  width: "70%", height: `${h}%`, borderRadius: "8px 8px 0 0", background: color,
                  opacity: w.inPeriod || w.partial ? 1 : 0.35,
                  backgroundImage: w.partial ? "repeating-linear-gradient(45deg, rgba(255,255,255,0.18) 0 6px, transparent 6px 12px)" : undefined,
                  position: "relative",
                }}>
                  <div style={{ position: "absolute", top: "-1.6em", left: 0, right: 0, textAlign: "center", fontSize: vw(1), fontWeight: 700, color: BN.fg0 }}>
                    {w.cmv == null ? "—" : _bnPct(w.cmv, 1)}
                  </div>
                </div>
              </div>
              <div style={{ marginTop: 6, fontSize: vw(0.9), color: w.inPeriod ? BN.fg0 : BN.fg2, fontWeight: w.inPeriod ? 600 : 400, whiteSpace: "nowrap" }}>
                {w.partial ? "atual" : _bnDM(w.week)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Ajustes: parâmetros da régua + trava do período. Fecha só por X, Cancelar ou Esc.
function BnSettingsModal({ settings, periodKey, periodLabel, onClose, onSave }) {
  const p = settings.params;
  const lockNow = settings.lock && settings.lock.period === periodKey ? settings.lock : null;
  const [form, setForm] = useState({
    startBase: String(p.startBase), salmonRef: String(p.salmonRef).replace(".", ","), salmonStep: String(p.salmonStep).replace(".", ","),
    teamPct: String(p.teamPct).replace(".", ","), chefs: String(p.chefs), target: String(p.target),
    lockActive: !!lockNow?.active, lockReason: lockNow?.reason || BN_LOCK_REASONS[0],
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));

  const submit = () => {
    if (saving) return;
    const params = {
      startBase: _bnNum(form.startBase), salmonRef: _bnNum(form.salmonRef), salmonStep: _bnNum(form.salmonStep),
      teamPct: _bnNum(form.teamPct), chefs: _bnNum(form.chefs), target: _bnNum(form.target),
    };
    if (Object.values(params).some((v) => v == null)) { setError("Preencha todos os campos com números."); return; }
    if (!Number.isInteger(params.startBase) || !Number.isInteger(params.target)) { setError("Ponto de partida e alvo final precisam ser inteiros."); return; }
    if (params.target >= params.startBase) { setError("O alvo final precisa ser menor que o ponto de partida."); return; }
    if (params.salmonStep <= 0 || params.chefs <= 0 || !Number.isInteger(params.chefs)) { setError("Faixa do salmão e nº de sushimans precisam ser maiores que zero."); return; }
    if (form.lockActive && !String(form.lockReason || "").trim()) { setError("Informe o motivo da trava."); return; }
    setSaving(true);
    onSave({
      params,
      lock: form.lockActive ? { active: true, reason: String(form.lockReason).trim(), period: periodKey } : null,
    });
  };

  const inp = { width: "100%", boxSizing: "border-box", background: "var(--bg-0)", color: "var(--fg-0)", border: "1px solid var(--line)", borderRadius: 8, padding: "9px 10px", fontSize: 14 };
  const Field = ({ k, label, hint }) => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: "var(--fg-2)" }}>
      {label}
      <input style={inp} inputMode="decimal" value={form[k]} onChange={set(k)} />
      {hint && <span style={{ fontSize: 11.5, color: "var(--fg-3)" }}>{hint}</span>}
    </label>
  );

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", display: "grid", placeItems: "center", zIndex: 500, padding: 16 }}>
      <div role="dialog" aria-label="Ajustes do bônus" style={{ width: "100%", maxWidth: 520, maxHeight: "92vh", overflow: "auto", background: "var(--bg-1)", color: "var(--fg-0)", border: "1px solid var(--line)", borderRadius: 14, padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          <div style={{ flex: 1, fontSize: 16, fontWeight: 600 }}>Ajustes do bônus</div>
          <button onClick={onClose} aria-label="Fechar" style={{ background: "transparent", border: "none", color: "var(--fg-2)", fontSize: 20, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Ficam salvos só neste navegador.</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          {Field({ k: "startBase", label: "Ponto de partida (%)", hint: "com o salmão no preço de referência" })}
          {Field({ k: "target", label: "Alvo final (%)" })}
          {Field({ k: "salmonRef", label: "Preço de referência do salmão (R$/kg)" })}
          {Field({ k: "salmonStep", label: "Faixa do gatilho (R$/kg = 1 ponto)" })}
          {Field({ k: "teamPct", label: "Percentual da equipe (%)" })}
          {Field({ k: "chefs", label: "Número de sushimans" })}
        </div>
        <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 500 }}>
            <input type="checkbox" checked={form.lockActive} onChange={set("lockActive")} />
            Trava ativa no período {periodLabel}
          </label>
          {form.lockActive && (
            <>
              <select style={inp} value={BN_LOCK_REASONS.includes(form.lockReason) ? form.lockReason : "__other"} onChange={(e) => setForm((f) => ({ ...f, lockReason: e.target.value === "__other" ? "" : e.target.value }))}>
                {BN_LOCK_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                <option value="__other">Outro motivo…</option>
              </select>
              {!BN_LOCK_REASONS.includes(form.lockReason) && (
                <input style={inp} placeholder="Motivo da trava" value={form.lockReason} onChange={set("lockReason")} />
              )}
              <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Com trava ativa o bônus fica zerado e a TV mostra o motivo. Vale só para este período.</div>
            </>
          )}
        </div>
        {error && <div style={{ fontSize: 13, color: "var(--crit)" }}>{error}</div>}
        <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
          <button onClick={() => setForm((f) => ({ ...f, ...Object.fromEntries(Object.entries(BONUS_DEFAULTS).map(([k, v]) => [k, String(v).replace(".", ",")])) }))}
            style={{ background: "transparent", border: "none", color: "var(--fg-2)", fontSize: 13, cursor: "pointer" }}>Restaurar padrão</button>
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={onClose} style={{ background: "var(--bg-2)", color: "var(--fg-1)", border: "1px solid var(--line)", borderRadius: 8, padding: "9px 14px", fontSize: 14, cursor: "pointer" }}>Cancelar</button>
            <button onClick={submit} disabled={saving} style={{ background: "var(--accent)", color: "#fff", border: "none", borderRadius: 8, padding: "9px 16px", fontSize: 14, fontWeight: 600, cursor: saving ? "default" : "pointer", opacity: saving ? 0.7 : 1 }}>
              {saving ? "Salvando…" : "Salvar"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { BonusNippon, NIPPON_OP_ID });

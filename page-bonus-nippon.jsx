// Bônus CMV · Nippon — tela de TV da cozinha para a equipe de sushimans (rota #/bonus-nippon,
// tela cheia, sem o shell). Mostra o CMV das últimas 4 semanas fechadas do Nippon e o bônus por
// sushiman, os 5 insumos que mais pesaram na semana atual, a meta de salmão em kg e os cards de
// orientação (bonus-nippon-cards.jsx). Desenho aprovado no canvas "Bônus Nippon · TV", versão 4.
//
// CMV = mesma fonte e mesmo cálculo da aba Semanal de "CMV & margem" (window.buildWeeklyRows,
// filtrado pela operação Nippon com rateio de uso compartilhado). Regras do bônus em
// lib-bonus-nippon.js. Parâmetros, gramas dos cards e trava ficam no navegador (localStorage, por unidade),
// decisão do usuário em 2026-12-17: configurar na própria TV.
//
// Com `tvKey` (link #/bonus-nippon?k=<chave>) abre sem login: os totais vêm prontos da edge
// function bonus-tv, que confere a chave.

import {
  BONUS_DEFAULTS, computeBonus, salmonAvgPrice, lastClosedWeeks,
} from "./lib-bonus-nippon.js";
import { weekReport } from "./supabase/functions/bonus-tv/resumo.js";
import { SALMON_CARDS, SalmonCards } from "./bonus-nippon-cards.jsx";

const NIPPON_OP_ID = "acebeb92-0e47-423b-a0a0-ee2d50746145";
const BN_REFRESH_MS = 5 * 60 * 1000;
const BN_LOCK_REASONS = [
  "Gramagem abaixo da ficha técnica",
  "Meta de detratoras não batida",
];

// Paleta fixa: cores do sistema no tema claro, independe do tema do app.
const BN = {
  bg: "#f3f1ec", card: "#ffffff", paper: "#faf9f6", line: "#e5e1d9", strong: "#d2cdc3", fg0: "#16181b", fg2: "#474c53", fg3: "#646973",
  accent: "#0b5670", blue: "#0f6c8c", blueSoft: "#9cc0cd", ok: "#1e7a4c", crit: "#b42318",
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
    return { params: { ...BONUS_DEFAULTS, ...(raw.params || {}) }, grams: raw.grams || {}, lock: raw.lock || null };
  } catch { return { params: { ...BONUS_DEFAULTS }, grams: {}, lock: null }; }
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

// Carrega a janela (4 semanas fechadas + semana atual) e o salmão das 4 semanas fechadas.
function useBonusNipponData(tvKey) {
  const [state, setState] = useState({ loading: true, error: null, tenantId: null, weeks: [], salmon: null, report: null, updatedAt: null });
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
          if (!cancelled) setState({ loading: false, error: null, tenantId: tv.tenantId, weeks: tv.weeks, salmon: tv.salmon, report: tv.report, updatedAt: new Date() });
          return;
        }
        const ctx = await window.dbGetCurrentContext?.();
        const tid = ctx?.tenant?.id;
        if (!tid) throw new Error("Sem unidade ativa.");
        const op = (window.MOCK?.OPERATIONS || []).find((o) => o.id === NIPPON_OP_ID);
        if (!op) { if (!cancelled) setState((s) => ({ ...s, loading: false, tenantId: tid, error: "A operação Nippon não existe nesta unidade." })); return; }

        const curMon = window.cmvWeekMonday(_bnYmd(new Date()));
        const fromDate = _bnAddDays(curMon, -28);
        const toDate = _bnYmd(new Date());
        const fromIso = new Date(fromDate + "T00:00:00").toISOString();
        const toEnd = new Date(toDate + "T23:59:59.999").toISOString();
        const periodToIso = new Date(curMon + "T00:00:00").toISOString();

        const [revRes, movRes, salRes] = await Promise.all([
          window.dbRevenueDaily(tid, fromDate, toDate),
          window.dbStockSummary(tid, fromIso, toEnd, "day"),
          window.dbListSalmonRequested(tid, fromIso, periodToIso),
        ]);
        const err = revRes.error || movRes.error || salRes.error;
        if (err) throw err;
        const movs = movRes.data || [];
        const splits = {};
        for (const [rid, arr] of Object.entries(movRes.splits || {})) {
          splits[rid] = arr.map((s) => ({ slug: window.MOCK.opById(s.op)?.slug || s.op, pct: s.pct }));
        }
        const weeks = window.buildWeeklyRows(revRes.data || [], movs, splits, op.slug);
        const revenueByDay = {};
        for (const x of revRes.data || []) if (x.op === op.slug) revenueByDay[x.date] = (revenueByDay[x.date] || 0) + x.revenue;
        const days = new Set(Array.from({ length: 35 }, (_, i) => _bnAddDays(fromDate, i)));
        const items = window.buildItemByPeriod(movs, splits, op.slug, (d) => d, days);
        const report = weekReport({ revenueByDay, items, today: toDate, curMon });
        if (cancelled) return;
        setState({ loading: false, error: null, tenantId: tid, weeks, salmon: salmonAvgPrice(salRes.data), report, updatedAt: new Date() });
      } catch (e) {
        if (!cancelled) setState((s) => ({ ...s, loading: false, error: e?.message || "Falha ao carregar." }));
      }
    })();
    return () => { cancelled = true; };
  }, [tick, tvKey]);

  return [state, () => { setState((s) => ({ ...s, loading: true })); setTick((t) => t + 1); }];
}

function BonusNippon({ tvKey = null }) {
  const stacked = useBnStacked();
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
  const report = data.report;
  const bars = [4, 3, 2, 1].map((i) => {
    const week = _bnAddDays(curMon, -7 * i);
    return { label: _bnDM(week), cmv: data.weeks.find((w) => w.week === week)?.cmv ?? null };
  });
  bars.push({ label: "atual", cmv: report?.isCurrent ? report.cmv : null, partial: true });

  const saveSettings = (next) => {
    try { localStorage.setItem(_bnStoreKey(data.tenantId), JSON.stringify(next)); } catch {}
    setSettings(next);
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };

  // Tamanho na TV (escala da tela inteira, base 1920 × 1080) ou, empilhado, no celular (px).
  const s = (tv, phone) => stacked ? phone : `calc(${tv} * var(--u))`;
  const card = { background: BN.card, border: `1px solid ${BN.line}`, borderRadius: 16, boxSizing: "border-box" };
  const gap = s(20, 14);

  const buttons = (
    <>
      <BnButton s={s} onClick={reload} disabled={data.loading}>{data.loading ? "Carregando…" : "Atualizar"}</BnButton>
      {!stacked && <BnButton s={s} onClick={toggleFullscreen}>Tela cheia</BnButton>}
      <BnButton s={s} onClick={() => setEditing(true)} disabled={!data.tenantId}>Ajustes</BnButton>
      {!tvKey && <BnButton s={s} onClick={() => { window.location.hash = "/cmv"; }}>Sair</BnButton>}
    </>
  );
  const header = (
    <div style={{ display: "flex", alignItems: "center", gap: s(20, 8), flexWrap: stacked ? "wrap" : "nowrap" }}>
      <img src={(import.meta.env.BASE_URL || "/") + "icon.png"} alt="Cloud Kitchen" style={{ width: s(124, 62), height: s(104, 52), objectFit: "contain", flex: "none" }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: s(40, 20), fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.025em" }}>Bônus CMV · Nippon</h1>
        {!stacked && <div style={{ fontSize: s(21), color: BN.fg2 }}>Onde o CMV está subindo e o que fazer no balcão</div>}
      </div>
      {!stacked && data.updatedAt && stats()}
      {stacked && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", width: "100%" }}>{buttons}</div>}
    </div>
  );
  function stats() {
    return (
      <>
        <BnStat s={s} card={card} label={stacked ? "CMV · 4 semanas" : "CMV · 4 semanas completas"} value={_bnPct(r.cmv)} sub={`bônus começa em ${r.start - 1}%`} />
        <BnStat s={s} card={card} label="Bônus por sushiman" value={_bnBRL(r.perChef)} />
      </>
    );
  }

  const ready = data.updatedAt && !data.error && report;
  const goal = ready && (lock ? <BnLock s={s} lock={lock} /> : <BnGoal s={s} r={r} totals={totals} report={report} />);
  const cards = ready && (
    <div style={{ ...card, flex: 1, minHeight: 0, padding: stacked ? "18px 16px 14px" : `${s(20)} ${s(28)} ${s(16)}` }}>
      <SalmonCards grams={settings.grams} fontSize={s(25, 16)} minHeight={stacked ? 440 : 0} />
    </div>
  );
  const items = ready && <BnItems s={s} card={card} stacked={stacked} report={report} />;
  const chart = ready && <BnChart s={s} card={card} stacked={stacked} bars={bars} start={r.start} />;
  const footer = data.updatedAt && (
    <span>Até o último dia fechado com faturamento lançado · atualizado às {data.updatedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
  );
  const status = (
    <>
      {data.error && <div style={{ ...card, padding: s(28, 16), color: BN.crit, fontSize: s(24, 16) }}>{data.error}</div>}
      {data.loading && !data.updatedAt && !data.error && <div style={{ ...card, padding: s(28, 16), color: BN.fg2, fontSize: s(24, 16) }}>Carregando…</div>}
    </>
  );

  return (
    <div style={{
      "--u": "min(calc(100vw / 1920), calc(100vh / 1080))",
      height: "100vh", overflow: stacked ? "auto" : "hidden", boxSizing: "border-box", background: BN.bg, color: BN.fg0,
      fontFamily: "var(--sans)", fontVariantNumeric: "tabular-nums", padding: stacked ? "16px 16px 24px" : `${s(28)} ${s(40)}`,
    }}>
      {stacked ? (
        <div style={{ display: "flex", flexDirection: "column", gap, maxWidth: 560, margin: "0 auto" }}>
          {header}{status}
          {ready && <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>{stats()}</div>}
          {goal}{cards}{items}{chart}
          <div style={{ fontSize: 14, lineHeight: 1.4, color: BN.fg2 }}>{footer}</div>
        </div>
      ) : (
        <div style={{ height: "100%", display: "flex", flexDirection: "column", gap }}>
          {header}{status}
          <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: `minmax(0, 1fr) ${s(610)}`, gap }}>
            <div style={{ display: "flex", flexDirection: "column", gap, minHeight: 0 }}>
              {items}{chart}
              <div style={{ marginTop: "auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, fontSize: s(19), color: BN.fg2 }}>
                <span>{footer}</span>
                <span style={{ display: "flex", gap: 8 }}>{buttons}</span>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap, minHeight: 0 }}>{goal}{cards}</div>
          </div>
        </div>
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

// Celular e telas estreitas: tudo numa coluna. A TV usa o quadro 16:9 escalado.
function useBnStacked() {
  const q = "(max-width: 899px)";
  const [v, setV] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setV(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return v;
}

function BnButton({ s, children, ...rest }) {
  return (
    <button type="button" {...rest} style={{
      minHeight: s(44, 44), padding: `0 ${s(14, "14px")}`, background: BN.card, color: BN.fg0, border: `1px solid ${BN.strong}`, borderRadius: 10,
      fontFamily: "inherit", fontSize: s(17, 14), fontWeight: 500, whiteSpace: "nowrap", cursor: rest.disabled ? "default" : "pointer", opacity: rest.disabled ? 0.6 : 1,
    }}>{children}</button>
  );
}

function BnStat({ s, card, label, value, sub }) {
  return (
    <div style={{ ...card, padding: `${s(12, "12px")} ${s(24, "12px")}` }}>
      <div style={{ fontSize: s(20, 14), color: BN.fg2 }}>{label}</div>
      <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", columnGap: s(14, 10) }}>
        <span style={{ fontSize: s(42, 30), fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.025em", whiteSpace: "nowrap" }}>{value}</span>
        {sub && <span style={{ fontSize: s(20, 14), fontWeight: 500, color: BN.blue }}>{sub}</span>}
      </div>
    </div>
  );
}

const _bnPanel = (s, bg) => ({ padding: `${s(24, "18px")} ${s(28, "18px")}`, background: bg, borderRadius: 16, color: "#fff" });
const _bnPanelTitle = (s) => ({ margin: 0, fontSize: s(36, 27), fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.025em", textWrap: "balance" });

function BnLock({ s, lock }) {
  return (
    <div style={_bnPanel(s, BN.crit)}>
      <h2 style={_bnPanelTitle(s)}>Trava ativa: bônus zerado neste período</h2>
      <div style={{ marginTop: s(10, 8), fontSize: s(22, 16), lineHeight: 1.3 }}>{lock.reason || "Definida pela gestão."}</div>
    </div>
  );
}

// Meta em kg de salmão por semana, com o mesmo faturamento e o resto do custo igual: quanto
// cortar para o bônus começar ou, já com bônus, até quanto dá para usar sem perder o nível.
function BnGoal({ s, r, totals, report }) {
  const sal = report.salmon;
  if (r.cmv == null || !sal) return null;
  const won = r.points > 0;
  const limitCmv = won ? r.level : r.start - 1;
  const slackKg = ((limitCmv / 100) * totals.revenue - totals.cogs) / 4 / sal.price;
  const avg = Math.round(sal.weekKg);
  const target = Math.floor(sal.weekKg + slackKg + 1e-9);
  if (target <= 0) return null;
  const cut = avg - target;
  const perDay = (cut / 7).toLocaleString("pt-BR", { maximumFractionDigits: cut < 14 ? 1 : 0 });
  const now = Math.round(sal.nowKg);
  return (
    <div style={_bnPanel(s, BN.accent)}>
      <h2 style={_bnPanelTitle(s)}>
        {won ? `Até ${target} kg de salmão por semana mantém o bônus` : `${cut} kg a menos de salmão por semana já liberam o bônus`}
      </h2>
      <div style={{ marginTop: s(10, 8), fontSize: s(22, 16), lineHeight: 1.3 }}>
        {won ? `A média das 4 semanas foi ${avg} kg, com o mesmo faturamento.` : `De ${avg} para ${target} kg, com o mesmo faturamento. São\u00a0${perDay}\u00a0kg\u00a0por\u00a0dia.`}
      </div>
      <div style={{ marginTop: 12, height: s(12, 12), borderRadius: 6, background: "#3c7889", overflow: "hidden" }}>
        <div style={{ width: `${Math.min(100, (now / target) * 100)}%`, height: "100%", background: "#fff" }} />
      </div>
      <div style={{ marginTop: 6, fontSize: s(20, 15), fontWeight: 500 }}>
        {report.isCurrent ? "Nesta semana" : "Na semana passada"}: {now} de {target} kg até {_bnDM(report.to)}
      </div>
    </div>
  );
}

// "CAMARÃO  COM CASCA ( 1 KG)" → "Camarão com casca"
const _bnItemName = (name) => {
  const t = String(name).replace(/\(.*?\)/g, " ").replace(/\s-\s+NIPPON.*$/i, " ").replace(/\s+/g, " ").trim().toLocaleLowerCase("pt-BR");
  return t.charAt(0).toLocaleUpperCase("pt-BR") + t.slice(1);
};
// Pacote de 1 kg é contado em kg.
const _bnItemUnit = (it) => (it.unit === "kg" || /\(\s*1\s*KG\b/i.test(it.name) ? "kg" : "un");
const BN_TIPS = [
  [/^SALM[ÃA]O/i, "Siga o peso dos cards ao lado"],
  [/CAMAR[ÃA]O/i, "Conte as peças por prato"],
  [/ATUM/i, "Corte no peso da ficha"],
  [/ARROZ/i, "Pese o bolinho do niguiri"],
  [/CREAM CHEESE/i, "Bico fino, mesmo peso por rolo"],
];
function _bnItemNote(it) {
  const tip = BN_TIPS.find(([re]) => re.test(it.name))?.[1] || "Confira a porção na ficha técnica";
  if (!(it.prevQty > 0) || !(it.qty > 0)) return tip;
  const price = Math.round(((it.cost / it.qty) / (it.prevCost / it.prevQty) - 1) * 100);
  return Math.abs(price) >= 3 ? `Preço por ${_bnItemUnit(it)} ${price > 0 ? "subiu" : "caiu"} ${Math.abs(price)}%` : tip;
}
const _bnQty = (v) => v.toLocaleString("pt-BR", { maximumFractionDigits: v < 10 ? 1 : 0 });

function BnItems({ s, card, stacked, report }) {
  const { top, cmv, prevCmv, driver, isCurrent } = report;
  const week = isCurrent ? "nesta semana" : "na semana passada";
  const up = cmv != null && prevCmv != null && cmv > prevCmv;
  const title = cmv == null || prevCmv == null || cmv === prevCmv ? `Os itens que mais pesaram ${week}`
    : driver ? `${_bnItemName(driver)} puxou a ${up ? "alta" : "queda"} do CMV ${week}`
    : `CMV ${up ? "subiu" : "caiu"} de ${_bnPct(prevCmv)} para ${_bnPct(cmv)} ${week}`;
  const range = `${_bnDM(report.from)} a ${_bnDM(report.to)} comparado com ${_bnDM(report.prevFrom)} a ${_bnDM(report.prevTo)}`;
  const max = top[0]?.cost || 1;

  const cmvBox = (
    <div style={{ flex: "none", textAlign: stacked ? "left" : "right" }}>
      <div style={{ fontSize: s(20, 14), lineHeight: 1.3, color: BN.fg2 }}>{isCurrent ? `CMV da semana · parcial, até ${_bnDM(report.to)}` : "CMV da semana passada"}</div>
      <div style={{ fontSize: s(42, 28), fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.025em" }}>{_bnPct(cmv)}</div>
    </div>
  );
  return (
    <div style={{ ...card, flex: 1, minHeight: 0, padding: stacked ? "18px 16px 14px" : `${s(22)} ${s(28)} ${s(6)}`, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", flexDirection: stacked ? "column" : "row", justifyContent: "space-between", gap: s(24, 12), marginBottom: s(14, 12) }}>
        <div>
          <h2 style={{ margin: 0, fontSize: s(36, 22), fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.025em", textWrap: "balance" }}>{title}</h2>
          <div style={{ marginTop: 6, fontSize: s(21, 14), lineHeight: 1.3, color: BN.fg2 }}>{top.length} itens que mais pesaram · {range}</div>
        </div>
        {cmvBox}
      </div>
      {top.map((it, n) => {
        const name = <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: s(n ? 27 : 32, 17), fontWeight: 600, lineHeight: 1.2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{_bnItemName(it.name)}</div>
          <div style={{ fontSize: s(20, 14), lineHeight: 1.3, color: BN.fg2, whiteSpace: stacked ? "normal" : "nowrap" }}>{_bnItemNote(it)}</div>
        </div>;
        const bar = <div style={{ display: "flex", alignItems: "center", gap: s(14, 8), minWidth: 0 }}>
          <div style={{ width: `${(it.cost / max) * (stacked ? 52 : 60)}%`, height: stacked ? 14 : s(n ? 22 : 36), flex: "none", borderRadius: 4, background: n ? BN.blueSoft : BN.blue }} />
          <span style={{ fontSize: s(n ? 25 : 30, 15), fontWeight: 600, whiteSpace: "nowrap" }}>{_bnBRL(it.cost)}</span>
        </div>;
        const qty = <div style={{ fontSize: s(23, 14), fontWeight: 500, textAlign: "right", whiteSpace: "nowrap" }}>
          <span style={{ color: BN.fg3 }}>{_bnQty(it.prevQty)} →</span> {_bnQty(it.qty)} {_bnItemUnit(it)}
        </div>;
        const line = { borderTop: `1px solid ${BN.line}`, display: "grid", alignItems: "center" };
        return stacked ? (
          <div key={it.name} style={{ ...line, padding: "11px 0", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "4px 10px" }}>{name}<BnChange s={s} it={it} />{bar}{qty}</div>
        ) : (
          <div key={it.name} style={{ ...line, flex: 1, minHeight: 0, gridTemplateColumns: `${s(350)} minmax(0, 1fr) ${s(190)} ${s(136)}`, gap: s(22) }}>{name}{bar}{qty}<BnChange s={s} it={it} /></div>
        );
      })}
    </div>
  );
}

// Variação da quantidade usada em relação aos mesmos dias da semana anterior.
function BnChange({ s, it }) {
  const pct = it.prevQty > 0 ? Math.round((it.qty / it.prevQty - 1) * 100) : null;
  const bad = pct == null || pct > 0;
  const [color, bg, line] = pct === 0 ? [BN.fg2, BN.paper, BN.line] : bad ? [BN.crit, "#f9edec", "#eac1bd"] : [BN.ok, "#e9f2ed", "#c0dacd"];
  return (
    <span style={{ justifySelf: "end", boxSizing: "border-box", minWidth: s(130, 83), padding: `${s(6, "4px")} ${s(8, "6px")}`, background: bg, border: `1px solid ${line}`, borderRadius: 8, textAlign: "center", fontSize: s(25, 16), fontWeight: 700, whiteSpace: "nowrap", color }}>
      {pct == null ? "novo" : pct === 0 ? "igual" : `${pct > 0 ? "▲" : "▼"} ${Math.abs(pct)}%`}
    </span>
  );
}

// CMV das 4 semanas fechadas (as que contam para o bônus) + a atual, parcial e tracejada.
function BnChart({ s, card, stacked, bars, start }) {
  const max = Math.max(start, ...bars.map((b) => b.cmv || 0)) * 1.1;
  const cols = { display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: s(16, 8) };
  return (
    <div style={{ ...card, padding: stacked ? "18px 16px 14px" : `${s(18)} ${s(28)} ${s(16)}` }}>
      <div style={{ display: "flex", flexDirection: stacked ? "column" : "row", alignItems: stacked ? "flex-start" : "baseline", justifyContent: "space-between", gap: 6, marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: s(28, 20), fontWeight: 600, letterSpacing: "-0.02em" }}>CMV das últimas 4 semanas</h2>
        <span style={{ fontSize: s(20, 14), color: BN.fg2 }}>Bônus começa em {start - 1}% · linha vermelha: partida de {start}%</span>
      </div>
      <div style={{ ...cols, position: "relative", height: s(160, 130), alignItems: "end" }}>
        {bars.map((b) => {
          const good = b.cmv != null && b.cmv <= start - 1;
          const look = b.partial
            ? { background: "#e7f0f4", border: `2px dashed ${BN.blue}`, borderBottom: 0, color: BN.accent }
            : { background: good ? BN.ok : "#c9c4ba", color: good ? "#fff" : BN.fg0 };
          return b.cmv == null
            ? <div key={b.label} style={{ textAlign: "center", fontSize: s(27, 15), color: BN.fg3 }}>—</div>
            : <div key={b.label} style={{ ...look, height: `${(b.cmv / max) * 100}%`, boxSizing: "border-box", paddingBottom: 8, borderRadius: "8px 8px 0 0", display: "flex", alignItems: "flex-end", justifyContent: "center", fontSize: s(27, 15), fontWeight: 600, whiteSpace: "nowrap" }}>{_bnPct(b.cmv)}</div>;
        })}
        <div aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, bottom: `${(start / max) * 100}%`, borderTop: `3px dashed ${BN.crit}` }} />
      </div>
      <div style={{ ...cols, marginTop: 6, textAlign: "center", fontSize: s(20, 14), fontWeight: 500, color: BN.fg2 }}>
        {bars.map((b) => <div key={b.label}>{b.label}</div>)}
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
    grams: settings.grams,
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
      grams: Object.fromEntries(Object.entries(form.grams).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)),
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
          <div style={{ fontSize: 14, fontWeight: 500 }}>Gramas dos cards</div>
          <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Em branco, o card mostra "___ g".</div>
          {SALMON_CARDS.map((c) => (
            <label key={c.id} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 84px 12px", alignItems: "center", gap: 8, fontSize: 13, color: "var(--fg-2)" }}>
              <span><b style={{ color: "var(--fg-0)", fontWeight: 500 }}>{c.title}</b><br />{c.field}</span>
              <input style={inp} inputMode="decimal" maxLength={7} value={form.grams[c.id] || ""} onChange={(e) => { const v = e.target.value; setForm((f) => ({ ...f, grams: { ...f.grams, [c.id]: v } })); }} />
              g
            </label>
          ))}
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

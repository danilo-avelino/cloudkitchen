// Faturamento — registro de receita por operação × dia × método de pagamento
// Métodos: Dinheiro · Débito · Crédito · Pix · Online · Voucher
// Cada lançamento contém o número de pedidos e a receita por método.

const _fmtBRL      = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _fmtBRLShort = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const _isoToBR     = (iso) => { if (!iso) return "—"; const [y, m, d] = iso.split("-"); return `${d}/${m}`; };
const _isoToBRFull = (iso) => {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
};
const _todayISO    = () => {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
};
const _addDaysISO  = (iso, n) => {
  const d = new Date(String(iso) + "T12:00:00");
  d.setDate(d.getDate() + n);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
};
const _dayName = (iso) => {
  if (!iso) return "";
  const d = new Date(iso + "T12:00:00");
  return ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"][d.getDay()];
};
// Parse "68,31" → 68.31, "68.31" → 68.31, "1.234,56" → 1234.56, "1,234.56" → 1234.56.
// O ÚLTIMO `.` ou `,` é o decimal; o resto são milhares (descartados).
// Antes era replace(/\./g, "") cego — virava bug quando o teclado físico mandava
// ponto (ex.: "68.31" → 6831). Ver feedback_brl_number_parse.
const _parseNum = (raw) => {
  if (raw === "" || raw === null || raw === undefined) return 0;
  let s = String(raw).replace(/\s+/g, "");
  if (!s) return 0;
  const decPos = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (decPos >= 0) {
    s = s.slice(0, decPos).replace(/[.,]/g, "") + "." + s.slice(decPos + 1);
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};

// ============= Redesign 2026-12 · período, comparação e visão geral =============
// Usado também pelo celular (page-mobile-revenue.jsx lê via window).

const RV_MONTHS_LONG = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const RV_DOW_LONG = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
// revenue_entries.source → rótulo do canal
const RV_SOURCE_LABEL = {
  ifood: "iFood", rappi: "Rappi", anota_ai: "Anota AI", beefood: "BeeFood",
  pdv: "PDV", balcao: "Balcão", manual: "Manual", outro: "Outros",
};
const RV_SOURCE_COLORS = ["var(--accent-bright)", "#F47230", "#00B894", "#F2A600", "#7A5AF8", "#9A968E"];

const _rvIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const _rvDate = (iso) => new Date(String(iso).slice(0, 10) + "T12:00:00");
// Mesma data no mês anterior (31/03 → 28 ou 29/02).
const _rvPrevMonthIso = (iso) => {
  const d = _rvDate(iso);
  const day = d.getDate();
  const last = new Date(d.getFullYear(), d.getMonth(), 0).getDate();
  return _rvIso(new Date(d.getFullYear(), d.getMonth() - 1, Math.min(day, last), 12));
};

// period: "7d" | "mtd" | "lm" | "YYYY-MM". Comparação = mesmas datas no mês anterior.
function revenueRange(period, now = new Date()) {
  const today = _rvIso(now);
  let from, to;
  if (period === "7d") { const d = new Date(now); d.setDate(d.getDate() - 6); from = _rvIso(d); to = today; }
  else if (period === "mtd") { from = today.slice(0, 8) + "01"; to = today; }
  else {
    const ym = period === "lm" ? _rvIso(new Date(now.getFullYear(), now.getMonth() - 1, 1, 12)).slice(0, 7) : period;
    const [y, m] = ym.split("-").map(Number);
    from = `${ym}-01`; to = _rvIso(new Date(y, m, 0, 12));
  }
  const days = [];
  for (let d = _rvDate(from); _rvIso(d) <= to; d.setDate(d.getDate() + 1)) days.push(_rvIso(d));
  const cmpFrom = _rvPrevMonthIso(from);
  // Mês fechado compara com o mês anterior inteiro.
  const fullMonth = period !== "7d" && period !== "mtd";
  const cmpTo = fullMonth ? _rvIso(new Date(_rvDate(from).getFullYear(), _rvDate(from).getMonth(), 0, 12)) : _rvPrevMonthIso(to);
  return { from, to, days, cmpFrom, cmpTo, isMtd: period === "mtd" };
}

// "1–18 dez" / "25 nov – 1 dez"
function revenueRangeLabel(from, to) {
  const a = _rvDate(from), b = _rvDate(to);
  const mon = (d) => RV_MONTHS_LONG[d.getMonth()].slice(0, 3);
  if (from === to) return `${a.getDate()} ${mon(a)}`;
  if (a.getMonth() === b.getMonth()) return `${a.getDate()}–${b.getDate()} ${mon(b)}`;
  return `${a.getDate()} ${mon(a)} – ${b.getDate()} ${mon(b)}`;
}

function revenueOverview(entries, period, methods = []) {
  const r = revenueRange(period);
  const inR = (e, a, b) => { const d = String(e.date || "").slice(0, 10); return d >= a && d <= b; };
  const cur = entries.filter((e) => inR(e, r.from, r.to));
  const prev = entries.filter((e) => inR(e, r.cmpFrom, r.cmpTo));
  const sum = (arr, k) => arr.reduce((s, e) => s + (Number(e[k]) || 0), 0);
  const total = sum(cur, "revenue"), orders = sum(cur, "orders");
  const pTotal = sum(prev, "revenue"), pOrders = sum(prev, "orders");
  const ticket = orders > 0 ? total / orders : 0;
  const pTicket = pOrders > 0 ? pTotal / pOrders : 0;
  const pct = (a, b) => (b > 0 ? (a / b - 1) * 100 : null);

  const byDate = {};
  cur.forEach((e) => { const k = String(e.date).slice(0, 10); const x = byDate[k] || (byDate[k] = { v: 0, o: 0 }); x.v += e.revenue || 0; x.o += e.orders || 0; });
  const pByDate = {};
  prev.forEach((e) => { const k = String(e.date).slice(0, 10); pByDate[k] = (pByDate[k] || 0) + (e.revenue || 0); });
  const days = r.days.map((iso) => {
    const p = _rvPrevMonthIso(iso);
    return { iso, v: byDate[iso]?.v || 0, o: byDate[iso]?.o || 0, pIso: p, pv: pByDate[p] || 0 };
  });
  const daysElapsed = r.days.length;
  const avgDay = daysElapsed > 0 ? total / daysElapsed : 0;
  let projection = null;
  if (r.isMtd && daysElapsed > 0 && total > 0) {
    const d = _rvDate(r.to);
    const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const prevMonthTotal = entries.filter((e) => inR(e, _rvPrevMonthIso(r.from), _rvIso(new Date(d.getFullYear(), d.getMonth(), 0, 12)))).reduce((s, e) => s + (e.revenue || 0), 0);
    projection = { v: avgDay * dim, vsPrev: pct(avgDay * dim, prevMonthTotal) };
  }

  const group = (arr, keyFn) => { const g = {}; arr.forEach((e) => { const k = keyFn(e); const x = g[k] || (g[k] = { v: 0, o: 0 }); x.v += e.revenue || 0; x.o += e.orders || 0; }); return g; };
  const sCur = group(cur, (e) => e.source || "outro"), sPrev = group(prev, (e) => e.source || "outro");
  const channels = Object.entries(sCur).sort((a, b) => b[1].v - a[1].v).map(([k, x], i) => ({
    id: k, label: RV_SOURCE_LABEL[k] || k, color: RV_SOURCE_COLORS[Math.min(i, RV_SOURCE_COLORS.length - 1)],
    v: x.v, o: x.o, share: total > 0 ? x.v / total * 100 : 0, delta: pct(x.v, sPrev[k]?.v || 0),
  }));
  const oCur = group(cur, (e) => e.op), oPrev = group(prev, (e) => e.op);
  const ops = Object.entries(oCur).sort((a, b) => b[1].v - a[1].v).map(([k, x]) => {
    const op = (typeof MOCK !== "undefined" && MOCK.opById?.(k)) || {};
    return { id: k, name: op.name || k, color: op.color || "var(--fg-3)", v: x.v, o: x.o, ticket: x.o > 0 ? x.v / x.o : 0, delta: pct(x.v, oPrev[k]?.v || 0) };
  });
  const byMethod = methods.map((m) => {
    const v = cur.reduce((s, e) => s + (e.methods?.[m.id] || 0), 0);
    return { id: m.id, label: m.label, color: m.color, v, share: total > 0 ? v / total * 100 : 0 };
  }).filter((m) => m.v > 0).sort((a, b) => b.v - a.v);

  return {
    range: r, label: revenueRangeLabel(r.from, r.to), cmpLabel: revenueRangeLabel(r.cmpFrom, r.cmpTo),
    total, orders, ticket, pTotal, avgDay, projection, entriesCount: cur.length,
    dTotal: pct(total, pTotal), dOrders: pct(orders, pOrders), dTicket: pct(ticket, pTicket),
    days, channels, ops, byMethod,
  };
}

// Escala "bonita" para o eixo (1-2-5).
function _rvNiceMax(v) {
  if (!(v > 0)) return 1000;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.6, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const _rvAxis = (v) => v >= 1000 ? `${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : String(Math.round(v));

// Detalhe do dia clicado no gráfico.
function revenueDayDetail(d) {
  const dt = _rvDate(d.iso);
  const dPct = d.pv > 0 ? (d.v / d.pv - 1) * 100 : null;
  return {
    title: `${RV_DOW_LONG[dt.getDay()].slice(0, 3)}, ${dt.getDate()} de ${RV_MONTHS_LONG[dt.getMonth()]}`,
    v: _fmtBRLShort(d.v), ped: `${d.o.toLocaleString("pt-BR")} pedidos`, tk: d.o > 0 ? `ticket ${_fmtBRL(d.v / d.o)}` : "sem pedidos",
    dTxt: dPct == null ? "sem lançamento no mesmo dia do mês anterior" : `${ckDeltaText(dPct)} vs ${_isoToBR(d.pIso)}`,
    dFg: dPct == null ? "var(--fg-3)" : dPct >= 0 ? "var(--ok)" : "var(--crit)",
  };
}

// Opções de período: 7 dias, este mês, mês anterior e meses com lançamento.
function revenuePeriodOptions(entries, now = new Date()) {
  const lmDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const seg = [
    { id: "7d", label: "7 dias" },
    { id: "mtd", label: "Este mês" },
    { id: "lm", label: RV_MONTHS_LONG[lmDate.getMonth()][0].toUpperCase() + RV_MONTHS_LONG[lmDate.getMonth()].slice(1) },
  ];
  const skip = new Set([_rvIso(now).slice(0, 7), _rvIso(lmDate).slice(0, 7)]);
  const months = [...new Set(entries.map((e) => String(e.date || "").slice(0, 7)).filter((m) => m.length === 7 && !skip.has(m)))]
    .sort().reverse()
    .map((m) => ({ id: m, label: `${RV_MONTHS_LONG[Number(m.slice(5, 7)) - 1]} de ${m.slice(0, 4)}` }));
  return { seg, months };
}

function RevenueDailyChart({ days, selected, onPick, height = 200, compact }) {
  const max = _rvNiceMax(Math.max(...days.map((d) => Math.max(d.v, d.pv)), 0));
  const ticks = [1, 0.75, 0.5, 0.25, 0].map((f) => max * f);
  const gap = days.length > 20 ? 3 : 6;
  const bars = (
    <div role="img" aria-label="Faturamento por dia no período, com o mesmo dia do mês anterior marcado" style={{
      position: "relative", height, display: "flex", alignItems: "flex-end", gap, borderBottom: "1px solid var(--line)",
      background: compact ? undefined : `repeating-linear-gradient(to top, transparent 0, transparent ${height / 4 - 1}px, var(--line-soft) ${height / 4 - 1}px, var(--line-soft) ${height / 4}px)`,
    }}>
      {days.map((d) => {
        const on = selected === d.iso;
        return (
          <button key={d.iso} type="button" title={`${_isoToBR(d.iso)} · ${_fmtBRLShort(d.v)}`} aria-label={`${_isoToBR(d.iso)} · ${_fmtBRLShort(d.v)}`}
            onClick={() => onPick(on ? null : d.iso)} className="rv-bar"
            style={{ position: "relative", flex: 1, height: "100%", display: "flex", alignItems: "flex-end", background: "none", border: 0, padding: 0, cursor: "pointer" }}>
            <span style={{ display: "block", width: "100%", height: `${(d.v / max * 100).toFixed(1)}%`, background: on ? "var(--fg-0)" : "var(--accent-bright)", borderRadius: compact ? "3px 3px 0 0" : "4px 4px 0 0" }} />
            {!compact && d.pv > 0 && <span style={{ position: "absolute", left: -2, right: -2, bottom: `${(d.pv / max * 100).toFixed(1)}%`, height: 2, background: "var(--fg-0)" }} />}
          </button>
        );
      })}
    </div>
  );
  if (compact) return bars;
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "44px minmax(0,1fr)", gap: 8 }}>
        <div className="tnum" aria-hidden="true" style={{ height, display: "flex", flexDirection: "column", justifyContent: "space-between", fontSize: 11, color: "var(--fg-3)", textAlign: "right" }}>
          {ticks.map((t, i) => <span key={i}>{_rvAxis(t)}</span>)}
        </div>
        {bars}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "44px minmax(0,1fr)", gap: 8, marginTop: -6 }}>
        <span />
        <div style={{ display: "flex", gap }}>
          {days.map((d, i) => (
            <span key={d.iso} className="tnum" style={{ flex: 1, textAlign: "center", fontSize: 11, color: selected === d.iso ? "var(--fg-0)" : "var(--fg-3)", visibility: days.length > 20 && i % 2 ? "hidden" : "visible" }}>
              {_rvDate(d.iso).getDate()}
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

// Linha de barra de participação dentro das tabelas.
function _RvShareBar({ w, color }) {
  return (
    <span style={{ display: "block", marginTop: 5, height: 4, background: "var(--bg-3)", borderRadius: 2, overflow: "hidden" }}>
      <span style={{ display: "block", height: "100%", width: `${Math.max(0, Math.min(100, w)).toFixed(1)}%`, background: color }} />
    </span>
  );
}

function RevenueOverview({ ov, prevMonthName }) {
  const [day, setDay] = useState(null);
  useEffect(() => { setDay(null); }, [ov.range.from, ov.range.to]);
  const dd = day ? ov.days.find((d) => d.iso === day) : null;
  const det = dd ? revenueDayDetail(dd) : null;
  const opMax = ov.ops[0]?.v || 0;
  const th = { fontSize: 12, color: "var(--fg-3)", fontWeight: 400 };
  const gridHead = { display: "grid", gap: 10, padding: "8px 20px", background: "var(--bg-2)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)" };
  const gridRow = { display: "grid", gap: 10, alignItems: "center", padding: "11px 20px", borderBottom: "1px solid var(--line-soft)", fontSize: 13 };
  const kv = (label, value, extra) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
      <span style={{ color: "var(--fg-2)" }}>{label}</span>
      <span className="tnum">{value}{extra}</span>
    </div>
  );
  const dl = (p) => p == null ? null : <span style={{ color: p >= 0 ? "var(--ok)" : "var(--crit)" }}> {ckDeltaText(p)}</span>;

  return (
    <>
      <div className="rv-grid-2" style={{ padding: "20px 32px 0", display: "grid", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,1fr)", gap: 16, alignItems: "stretch" }}>
        <CkCard title="Faturamento por dia"
          sub={`Barra = ${ov.label} · traço = mesmo dia em ${prevMonthName} · clique num dia`}
          right={<span style={{ display: "flex", gap: 12, fontSize: 12, color: "var(--fg-2)", flexShrink: 0 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "var(--accent-bright)" }} />Período</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 2, background: "var(--fg-0)" }} />{prevMonthName}</span>
          </span>}
          bodyStyle={{ gap: 12 }}>
          <RevenueDailyChart days={ov.days} selected={day} onPick={setDay} />
          {det && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14, padding: "10px 14px", borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", fontSize: 13 }}>
              <strong style={{ fontWeight: 600 }}>{det.title}</strong>
              <span className="tnum" style={{ fontWeight: 600 }}>{det.v}</span>
              <span className="tnum" style={{ color: "var(--fg-2)" }}>{det.ped} · {det.tk}</span>
              <span className="tnum" style={{ fontWeight: 600, color: det.dFg }}>{det.dTxt}</span>
              <button type="button" className="btn" data-variant="ghost" data-size="sm" aria-label="Fechar" onClick={() => setDay(null)} style={{ marginLeft: "auto", padding: "3px 7px" }}><I.X size={13} /></button>
            </div>
          )}
        </CkCard>

        <CkCard title="Faturamento bruto" right={<span style={{ fontSize: 12, color: "var(--fg-3)" }}>{ov.label}</span>} bodyStyle={{ gap: 14 }}>
          <div>
            <span className="tnum" style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: "var(--fg-0)" }}>{_fmtBRLShort(ov.total)}</span>
            <div style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {ov.dTotal != null && <CkPill tone={ckDeltaTone(ov.dTotal)}>{ckDeltaText(ov.dTotal)}</CkPill>}
              <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>vs {ov.cmpLabel} · {_fmtBRLShort(ov.pTotal)}</span>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 9, paddingTop: 12, borderTop: "1px solid var(--line)", fontSize: 13 }}>
            {kv("Pedidos", <strong style={{ fontWeight: 600 }}>{ov.orders.toLocaleString("pt-BR")}</strong>, dl(ov.dOrders))}
            {kv("Ticket médio", <strong style={{ fontWeight: 600 }}>{_fmtBRL(ov.ticket)}</strong>, dl(ov.dTicket))}
            {kv("Média por dia", <strong style={{ fontWeight: 600 }}>{_fmtBRLShort(ov.avgDay)}</strong>)}
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
              <span style={{ color: "var(--fg-2)" }}>Taxas dos canais</span>
              <CkPill tone="neutral">em breve</CkPill>
            </div>
          </div>
          {ov.projection && (
            <div style={{ marginTop: "auto", padding: "10px 12px", background: "var(--bg-2)", borderRadius: 10, fontSize: 12.5, color: "var(--fg-2)" }}>
              Projeção do mês <strong className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{_fmtBRLShort(ov.projection.v)}</strong>
              {ov.projection.vsPrev != null && <> · {ckDeltaText(ov.projection.vsPrev)} sobre {prevMonthName}</>}
            </div>
          )}
        </CkCard>
      </div>

      <div className="rv-grid-2" style={{ padding: "16px 32px 0", display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", gap: 16, alignItems: "stretch" }}>
        <CkCard title="Por canal" sub="Origem do lançamento (integração ou manual)" flush>
          <div style={{ ...gridHead, gridTemplateColumns: "minmax(0,1fr) 100px 70px 64px" }}>
            <span style={th}>Canal</span><span style={{ ...th, textAlign: "right" }}>Bruto</span><span style={{ ...th, textAlign: "right" }}>Pedidos</span><span style={{ ...th, textAlign: "right" }}>vs ant.</span>
          </div>
          {ov.channels.length === 0 && <div style={{ padding: 20, fontSize: 12.5, color: "var(--fg-3)" }}>Sem lançamentos no período.</div>}
          {ov.channels.map((c) => (
            <div key={c.id} style={{ ...gridRow, gridTemplateColumns: "minmax(0,1fr) 100px 70px 64px" }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 500 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: c.color }} />{c.label}
                  <span className="tnum" style={{ fontWeight: 400, color: "var(--fg-3)" }}>{c.share.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span>
                </span>
                <_RvShareBar w={c.share} color={c.color} />
              </span>
              <span className="tnum" style={{ textAlign: "right", fontWeight: 600 }}>{_fmtBRLShort(c.v)}</span>
              <span className="tnum" style={{ textAlign: "right", color: "var(--fg-2)" }}>{c.o.toLocaleString("pt-BR")}</span>
              <span className="tnum" style={{ textAlign: "right", fontWeight: 600, color: c.delta == null ? "var(--fg-3)" : c.delta >= 0 ? "var(--ok)" : "var(--crit)" }}>{ckDeltaText(c.delta)}</span>
            </div>
          ))}
        </CkCard>

        <CkCard title="Por operação" sub={`Variação contra ${ov.cmpLabel}`} flush>
          <div style={{ ...gridHead, gridTemplateColumns: "minmax(0,1fr) 96px 64px 80px 64px" }}>
            <span style={th}>Operação</span><span style={{ ...th, textAlign: "right" }}>Bruto</span><span style={{ ...th, textAlign: "right" }}>Pedidos</span><span style={{ ...th, textAlign: "right" }}>Ticket</span><span style={{ ...th, textAlign: "right" }}>vs ant.</span>
          </div>
          {ov.ops.length === 0 && <div style={{ padding: 20, fontSize: 12.5, color: "var(--fg-3)" }}>Sem lançamentos no período.</div>}
          {ov.ops.map((o) => (
            <div key={o.id} style={{ ...gridRow, gridTemplateColumns: "minmax(0,1fr) 96px 64px 80px 64px" }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 500 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: o.color }} />{o.name}</span>
                <_RvShareBar w={opMax > 0 ? o.v / opMax * 100 : 0} color={o.color} />
              </span>
              <span className="tnum" style={{ textAlign: "right", fontWeight: 600 }}>{_fmtBRLShort(o.v)}</span>
              <span className="tnum" style={{ textAlign: "right", color: "var(--fg-2)" }}>{o.o.toLocaleString("pt-BR")}</span>
              <span className="tnum" style={{ textAlign: "right", color: "var(--fg-2)" }}>{_fmtBRL(o.ticket)}</span>
              <span className="tnum" style={{ textAlign: "right", fontWeight: 600, color: o.delta == null ? "var(--fg-3)" : o.delta >= 0 ? "var(--ok)" : "var(--crit)" }}>{ckDeltaText(o.delta)}</span>
            </div>
          ))}
        </CkCard>
      </div>

      <div style={{ padding: "16px 32px 28px" }}>
        <CkCard title="Por forma de pagamento" sub={`${ov.label} · soma dos fechamentos`}>
          {ov.byMethod.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Sem lançamentos no período.</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>
              {ov.byMethod.map((m) => (
                <div key={m.id} style={{ padding: "12px 14px", border: "1px solid var(--line)", borderRadius: 12, display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)", display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: m.color || "var(--fg-3)" }} />{m.share.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%
                  </span>
                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>{m.label}</span>
                  <span className="tnum" style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-0.01em" }}>{_fmtBRLShort(m.v)}</span>
                </div>
              ))}
            </div>
          )}
        </CkCard>
      </div>
    </>
  );
}

function Revenue({ scope }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  // Quando online, começa vazio pra evitar flash de MOCK; offline usa MOCK
  const [entries,   setEntries]   = useState(() =>
    dbStatus.isOnline ? [] : MOCK.REVENUE_ENTRIES.map((e) => ({ ...e }))
  );
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource]     = useState(dbStatus.isOnline ? "db" : "mock");
  const [methodsState, setMethodsState] = useState(
    dbStatus.isOnline ? [] : MOCK.PAYMENT_METHODS
  );
  const [pageLoading, setPageLoading] = useState(true);
  const [view,      setView]      = useState("geral"); // geral | daily | byop | list
  const [period,    setPeriod]    = useState("mtd");   // 7d | mtd | lm | YYYY-MM
  const [editing,   setEditing]   = useState(null);    // entry sendo editada
  const [creating,  setCreating]  = useState(false);
  const [shifts,    setShifts]    = useState([]);      // turnos de todas as operações do tenant

  // Carrega faturamento + métodos de pagamento do DB
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setPageLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        if (cancelled) return;
        const tid = ctx?.tenant?.id;
        setTenantId(tid || null);
        if (!tid) return;
        const [entriesRes, methodsRes, shiftsRes] = await Promise.all([
          dbListRevenueEntries(tid),
          dbListPaymentMethods(tid),
          typeof dbListOperationShifts === "function" ? dbListOperationShifts(tid) : Promise.resolve({ data: [] }),
        ]);
        if (cancelled) return;
        if (entriesRes.source === "db") {
          setEntries(entriesRes.data || []);
          setSource("db");
        }
        if (shiftsRes?.data) setShifts(shiftsRes.data);
        if (methodsRes.data && methodsRes.data.length > 0) {
          setMethodsState(methodsRes.data.map((m) => ({ id: m.slug, label: m.label, short: m.short_label, color: m.color })));
        } else if (methodsRes.source === "db") {
          // Sem métodos cadastrados no tenant — usa default mínimo
          setMethodsState([
            { id: "dinheiro", label: "Dinheiro", short: "DIN", color: "#9ca3af" },
            { id: "debito",   label: "Débito",   short: "DEB", color: "#60a5fa" },
            { id: "credito",  label: "Crédito",  short: "CRE", color: "#a78bfa" },
            { id: "pix",      label: "Pix",      short: "PIX", color: "#34d399" },
          ]);
        }
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const ops = MOCK.OPERATIONS.filter((o) => o.id !== "all");
  const methods = methodsState;

  // Escopo (operação) + período. A visão geral compara com as mesmas datas do mês anterior.
  const scoped = useMemo(() => scope === "all" ? entries : entries.filter((e) => e.op === scope), [entries, scope]);
  const range = useMemo(() => revenueRange(period), [period]);
  const visible = useMemo(() => scoped.filter((e) => { const d = String(e.date || "").slice(0, 10); return d >= range.from && d <= range.to; }), [scoped, range]);
  const ov = useMemo(() => revenueOverview(scoped, period, methods), [scoped, period, methods]);
  const periodOpts = useMemo(() => revenuePeriodOptions(entries), [entries]);
  const prevMonthName = RV_MONTHS_LONG[_rvDate(range.cmpFrom).getMonth()];
  const opsCount = new Set(visible.map((e) => e.op)).size;

  const upsert = async (draft) => {
    const revenue = methods.reduce((s, m) => s + (Number(draft.methods[m.id]) || 0), 0);
    const orders  = Number(draft.orders) || 0;
    // COGS real é calculado pelo backend a partir das saídas de estoque do período;
    // gravar revenue*0.31 aqui mascarava o CMV real (todas operações virando 31%).
    const cogs    = 0;

    // DB path
    if (source === "db" && tenantId) {
      const isUpdate = draft.id && entries.find((e) => e.id === draft.id);
      if (isUpdate) {
        // Resolve a operação para UUID (draft.op pode vir como slug) e persiste —
        // sem isso a troca de operação na edição era descartada, deixando shift_id
        // de uma operação e operation_id de outra (trigger rejeita).
        const operationId = ops.find((o) => o.id === draft.op || o.slug === draft.op)?.id || draft.op;
        const { error } = await dbUpdateRevenueEntry(draft.id, {
          cogs,
          operationId,
          ordersCount: orders,
          status:      draft.status,
          date:        draft.date,
          source:      draft.source,
          notes:       draft.notes,
          breakdown:   draft.methods,
          shiftId:     draft.shiftId,
        });
        if (error) { window.showToast(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
        // Recarrega do banco para garantir consistência (breakdown, totais, etc.)
        const { data: refreshed } = await dbListRevenueEntries(tenantId);
        if (refreshed) setEntries(refreshed);
        window.showToast(`Lançamento ${_isoToBR(draft.date)} atualizado no Supabase`, { tone: "ok" });
      } else {
        const { data, error } = await dbInsertRevenueEntry(tenantId, {
          op:           draft.op,
          date:         draft.date,
          source:       draft.source || "balcao",
          ordersCount:  orders,
          cogs,
          status:       draft.status || "pending",
          notes:        draft.notes,
          breakdown:    draft.methods,
          shiftId:      draft.shiftId,
        });
        if (error) { window.showToast(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
        // Recarrega a lista
        const { data: refreshed } = await dbListRevenueEntries(tenantId);
        if (refreshed) setEntries(refreshed);
        window.showToast(`Faturamento de ${_isoToBR(draft.date)} lançado · ${_fmtBRL(revenue)}`, { tone: "ok" });
      }
      // keepOpen: mantém o modal aberto para lançar o próximo dia (mesma operação/turno)
      if (!draft.keepOpen) { setEditing(null); setCreating(false); }
      return true;
    }

    // Fallback MOCK
    if (draft.id && entries.find((e) => e.id === draft.id)) {
      setEntries(entries.map((e) => e.id === draft.id ? { ...e, ...draft, revenue, orders, cogs } : e));
      window.showToast(`Lançamento ${draft.date} · ${MOCK.opById(draft.op).name} atualizado (mock)`, { tone: "warn" });
    } else {
      const id = entries.length ? Math.max(...entries.map((e) => e.id)) + 1 : 1;
      setEntries([{ ...draft, id, revenue, orders, cogs }, ...entries]);
      window.showToast(`Faturamento de ${_isoToBR(draft.date)} lançado (mock) · ${_fmtBRL(revenue)}`, { tone: "warn" });
    }
    if (!draft.keepOpen) { setEditing(null); setCreating(false); }
    return true;
  };

  const remove = async (id) => {
    if (source === "db") {
      const { error } = await dbDeleteRevenueEntry(id);
      if (error) { window.showToast(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
    }
    setEntries(entries.filter((e) => e.id !== id));
    setEditing(null);
    window.showToast("Lançamento removido", { tone: "warn" });
  };

  const exportCsv = () => {
    const head = ["Data", "Operação", "Origem", "Turno", ...methods.map((m) => m.label), "Pedidos", "Total"];
    const num = (v) => (Number(v) || 0).toFixed(2).replace(".", ",");
    const rows = [...visible].sort((a, b) => a.date.localeCompare(b.date)).map((e) => [
      _isoToBRFull(e.date), MOCK.opById(e.op)?.name || "", RV_SOURCE_LABEL[e.source] || e.source || "", e.shiftName || "",
      ...methods.map((m) => num(e.methods?.[m.id])), e.orders || 0, num(e.revenue),
    ]);
    ckDownloadCsv(`faturamento-${range.from}-a-${range.to}.csv`, head, rows);
    window.showToast?.("Faturamento exportado.", { tone: "ok" });
  };

  if (pageLoading) return <PageLoading label="Carregando faturamento…" variant="table" />;

  const isMonthPick = /^\d{4}-\d{2}$/.test(period);
  return (
    <div style={{ height: "100%", overflow: "auto" }}>
      <CkPageHead
        eyebrow={`${ov.label} · comparado a ${ov.cmpLabel} · ${scope === "all" ? `${opsCount} ${opsCount === 1 ? "operação" : "operações"}` : MOCK.opById(scope).name}`}
        title="Faturamento"
        actions={<>
          <CkSeg ariaLabel="Período" options={periodOpts.seg} value={isMonthPick ? null : period} onChange={setPeriod} />
          {periodOpts.months.length > 0 && (
            <select className="select" aria-label="Outro mês" value={isMonthPick ? period : ""} onChange={(e) => e.target.value && setPeriod(e.target.value)}
              style={{ height: 38, borderRadius: 10, fontSize: 13, background: isMonthPick ? "var(--fg-0)" : undefined, color: isMonthPick ? "var(--bg-1)" : undefined }}>
              <option value="">Outro mês…</option>
              {periodOpts.months.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          )}
          <CkBusyButton onClick={exportCsv} disabled={visible.length === 0} style={{ height: 38, borderRadius: 10 }}>Exportar</CkBusyButton>
          <button className="btn" data-variant="primary" onClick={() => setCreating(true)} style={{ height: 38, borderRadius: 10 }}>
            <I.Plus size={14} />Lançar venda
          </button>
        </>}
      />
      <CkTabs value={view} onChange={setView} tabs={[
        { id: "geral", label: "Visão geral" },
        { id: "daily", label: "Por dia" },
        { id: "byop",  label: "Por operação" },
        { id: "list",  label: "Lançamentos", count: visible.length },
      ]} />

      {view === "geral" ? (
        <RevenueOverview ov={ov} prevMonthName={prevMonthName} />
      ) : visible.length === 0 ? (
        <RevenueEmpty onCreate={() => setCreating(true)} />
      ) : (
        <div style={{ paddingBottom: 28 }}>
          {view === "daily" ? (
            <ByDayView entries={visible} range={range} />
          ) : view === "byop" ? (
            <ByOpView entries={visible} />
          ) : (
            <FlatView entries={visible} methods={methods} onEdit={setEditing} />
          )}
        </div>
      )}

      {(creating || editing) && (
        <RevenueModal
          initial={editing}
          methods={methods}
          ops={ops}
          shifts={shifts}
          entries={entries}
          defaultOp={!editing && scope !== "all" ? scope : null}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSave={upsert}
          onDelete={editing ? () => remove(editing.id) : null}
        />
      )}
    </div>
  );
}

// ===== Empty state =====
function RevenueEmpty({ onCreate }) {
  return (
    <div style={{ display: "grid", placeItems: "center", padding: 48 }}>
      <div style={{ textAlign: "center", maxWidth: 360 }}>
        <div className="h-eyebrow" style={{ marginBottom: 8 }}>Sem lançamentos no período</div>
        <div style={{ fontSize: 13, color: "var(--fg-2)", marginBottom: 16 }}>
          Lance o fechamento de caixa do dia para acompanhar receita por método de pagamento.
        </div>
        <button className="btn" data-variant="primary" data-size="sm" onClick={onCreate}>
          <I.Plus size={13} />Lançar venda
        </button>
      </div>
    </div>
  );
}

// ===== Por dia · dia × operação =====
const _rvShort = (v) => _fmtBRLShort(v);
function _rvOpsOf(entries) {
  return [...new Set(entries.map((e) => e.op))].map((id) => {
    const o = MOCK.opById(id) || {};
    return { id, name: o.name || String(id), color: o.color };
  });
}

// Dados do "Por dia": todos os dias do período até hoje (mais recente primeiro).
function revenueByDay(entries, range) {
  const today = _todayISO();
  const last = range.to < today ? range.to : today;
  const days = [];
  for (let d = last; d >= range.from; d = _addDaysISO(d, -1)) days.push(d);
  const rows = days.map((d) => {
    const es = entries.filter((e) => e.date === d);
    const byOp = {};
    es.forEach((e) => { byOp[e.op] = (byOp[e.op] || 0) + (e.revenue || 0); });
    const tot = es.reduce((s, e) => s + (e.revenue || 0), 0);
    const ped = es.reduce((s, e) => s + (e.orders || 0), 0);
    return { d, byOp, tot, ped, dow: _rvDate(d).getDay() };
  });
  const withSales = rows.filter((r) => r.tot > 0);
  const total = rows.reduce((s, r) => s + r.tot, 0);
  const orders = rows.reduce((s, r) => s + r.ped, 0);
  const best = withSales.reduce((a, r) => (!a || r.tot > a.tot ? r : a), null);
  const worst = withSales.reduce((a, r) => (!a || r.tot < a.tot ? r : a), null);
  const dayLbl = (r) => r ? `${_dayName(r.d).toLowerCase()}, ${_isoToBR(r.d)}` : "—";
  const n = days.length;
  return {
    rows, total, orders, ops: _rvOpsOf(entries),
    kpis: [
      { label: "Média por dia", value: _rvShort(n ? total / n : 0), sub: `${n} ${n === 1 ? "dia" : "dias"}` },
      { label: "Melhor dia", value: best ? _rvShort(best.tot) : "—", sub: dayLbl(best) },
      { label: "Pior dia", value: worst ? _rvShort(worst.tot) : "—", sub: dayLbl(worst) },
      { label: "Pedidos", value: orders.toLocaleString("pt-BR"), sub: `${n ? Math.round(orders / n) : 0} por dia` },
    ],
  };
}

function ByDayView({ entries, range }) {
  const { rows, total, orders, ops, kpis } = revenueByDay(entries, range);
  const cols = `90px repeat(${ops.length}, minmax(0, 1fr)) 110px 80px`;
  return (
    <>
      <CkKpiRow items={kpis} />
      <CkTableCard
        title="Faturamento por dia"
        sub="Fim de semana em cinza · valores brutos"
        cols={cols}
        minWidth={300 + ops.length * 110}
        head={[{ label: "Dia" }, ...ops.map((o) => ({ label: o.name, align: "right" })), { label: "Total", align: "right" }, { label: "Pedidos", align: "right" }]}
        rows={rows.map((r) => ({
          key: r.d,
          bg: r.dow === 0 || r.dow === 6 ? "var(--bg-2)" : undefined,
          cells: [
            <CkCell2 main={_isoToBR(r.d)} sub={_dayName(r.d)} tnum />,
            ...ops.map((o) => <span className="tnum" style={{ color: r.byOp[o.id] ? "var(--fg-1)" : "var(--fg-4)" }}>{r.byOp[o.id] ? _rvShort(r.byOp[o.id]) : "—"}</span>),
            <span className="tnum" style={{ fontWeight: 600 }}>{r.tot ? _rvShort(r.tot) : "—"}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{r.ped || "—"}</span>,
          ],
        }))}
        footer={`Total do período ${_rvShort(total)} · ${orders.toLocaleString("pt-BR")} pedidos`}
      />
      <div style={{ height: 28 }} />
    </>
  );
}

// ===== Por operação · participação + turnos =====
// Dados do "Por operação": totais por operação e por operação × turno.
function revenueByOp(entries) {
  const ops = _rvOpsOf(entries);
  const total = entries.reduce((s, e) => s + (e.revenue || 0), 0);
  const orders = entries.reduce((s, e) => s + (e.orders || 0), 0);
  const opRows = ops.map((o) => {
    const es = entries.filter((e) => e.op === o.id);
    const tot = es.reduce((s, e) => s + (e.revenue || 0), 0);
    const ped = es.reduce((s, e) => s + (e.orders || 0), 0);
    return { ...o, tot, ped, share: total > 0 ? (tot / total) * 100 : 0 };
  }).sort((a, b) => b.tot - a.tot);
  const shiftNames = [...new Set(entries.map((e) => e.shiftName || "Sem turno"))];
  const turnRows = [];
  opRows.forEach((o) => {
    shiftNames.forEach((sn) => {
      const es = entries.filter((e) => e.op === o.id && (e.shiftName || "Sem turno") === sn);
      if (!es.length) return;
      turnRows.push({
        key: o.id + "|" + sn, o, sn,
        tot: es.reduce((s, e) => s + (e.revenue || 0), 0),
        ped: es.reduce((s, e) => s + (e.orders || 0), 0),
      });
    });
  });
  return { total, orders, opRows, shiftNames, turnRows };
}

function ByOpView({ entries }) {
  const [shiftF, setShiftF] = useState("all");
  const { total, orders, opRows, shiftNames, turnRows } = revenueByOp(entries);
  const turnVisible = shiftF === "all" ? turnRows : turnRows.filter((r) => r.sn === shiftF);
  const tk = (t, p) => p > 0 ? _fmtBRL(t / p) : "—";
  return (
    <>
      <CkTableCard
        title="Por operação"
        sub="Participação no faturamento bruto"
        cols="minmax(0, 1.4fr) 120px 90px 100px minmax(160px, 1fr)"
        minWidth={640}
        head={[{ label: "Operação" }, { label: "Total", align: "right" }, { label: "Pedidos", align: "right" }, { label: "Ticket", align: "right" }, { label: "Participação", align: "right" }]}
        rows={opRows.map((o) => ({
          key: o.id,
          cells: [
            <CkDotName color={o.color} name={o.name} />,
            <span className="tnum" style={{ fontWeight: 600 }}>{_rvShort(o.tot)}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{o.ped.toLocaleString("pt-BR")}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{tk(o.tot, o.ped)}</span>,
            <CkShare pct={o.share} color={o.color} />,
          ],
        }))}
        footer={`Total ${_rvShort(total)} · ${orders.toLocaleString("pt-BR")} pedidos · ticket médio ${tk(total, orders)}`}
      />
      <CkTableCard
        title="Por turno"
        sub="Mesma divisão, separada por turno"
        right={shiftNames.length > 1 && (
          <CkSeg ariaLabel="Turno" value={shiftF} onChange={setShiftF}
            options={[{ id: "all", label: "Todos" }, ...shiftNames.map((n) => ({ id: n, label: n }))]} />
        )}
        cols="minmax(0, 1.4fr) minmax(0, 1fr) 120px 90px 100px"
        minWidth={600}
        head={[{ label: "Operação" }, { label: "Turno" }, { label: "Total", align: "right" }, { label: "Pedidos", align: "right" }, { label: "Ticket", align: "right" }]}
        rows={turnVisible.map((r) => ({
          key: r.key,
          cells: [
            <CkDotName color={r.o.color} name={r.o.name} />,
            <span style={{ color: "var(--fg-2)" }}>{r.sn}</span>,
            <span className="tnum" style={{ fontWeight: 600 }}>{_rvShort(r.tot)}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{r.ped.toLocaleString("pt-BR")}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{tk(r.tot, r.ped)}</span>,
          ],
        }))}
      />
      <div style={{ height: 28 }} />
    </>
  );
}

// ===== Lançamentos =====
function revenuePayLabel(e, methods) {
  const used = methods.filter((m) => (e.methods?.[m.id] || 0) > 0);
  if (used.length === 0) return "—";
  if (used.length <= 2) return used.map((m) => m.label).join(" + ");
  return `${used.length} formas`;
}

function FlatView({ entries, methods, onEdit }) {
  const [src, setSrc] = useState("all");
  const [q, setQ] = useState("");
  const sources = [...new Set(entries.map((e) => e.source || "outro"))];
  const norm = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const nq = norm(q.trim());
  const rows = [...entries]
    .filter((e) => src === "all" || (e.source || "outro") === src)
    .filter((e) => !nq || norm(MOCK.opById(e.op)?.name).includes(nq) || norm(RV_SOURCE_LABEL[e.source] || e.source).includes(nq))
    .sort((a, b) => b.date.localeCompare(a.date));
  return (
    <CkTableCard
      title="Lançamentos de venda"
      sub="Clique em Editar para corrigir valor, canal ou turno"
      right={<>
        {sources.length > 1 && (
          <CkSeg ariaLabel="Origem" value={src} onChange={setSrc}
            options={[{ id: "all", label: "Todos" }, ...sources.map((s) => ({ id: s, label: RV_SOURCE_LABEL[s] || s }))]} />
        )}
        <CkSearch value={q} onChange={setQ} placeholder="Buscar operação ou canal" />
      </>}
      cols="80px minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr) 70px 110px 90px"
      minWidth={900}
      head={[{ label: "Data" }, { label: "Operação" }, { label: "Origem / canal" }, { label: "Pagamento" }, { label: "Pedidos", align: "right" }, { label: "Valor", align: "right" }, { label: "", align: "right" }]}
      rows={rows.map((e) => {
        const op = MOCK.opById(e.op);
        return {
          key: e.id,
          cells: [
            <CkCell2 main={_isoToBR(e.date)} sub={_dayName(e.date)} tnum />,
            <CkDotName color={op?.color} name={op?.name || "—"} />,
            <CkCell2 main={RV_SOURCE_LABEL[e.source] || e.source || "—"} sub={e.shiftName || ""} />,
            <span style={{ color: "var(--fg-2)" }}>{revenuePayLabel(e, methods)}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{e.orders || 0}</span>,
            <span className="tnum" style={{ fontWeight: 600 }}>{_fmtBRL(e.revenue)}</span>,
            <button className="btn" data-size="sm" onClick={() => onEdit(e)} style={{ borderRadius: 8 }}>Editar</button>,
          ],
        };
      })}
    />
  );
}

// ===== Modal de criação/edição =====
function RevenueModal({ initial, methods, ops, shifts = [], entries = [], defaultOp, onClose, onSave, onDelete }) {
  // Aceita tanto MOCK (orders, methods) quanto DB-mapped (ordersCount, breakdown)
  const initialOrders = initial?.orders ?? initial?.ordersCount ?? "";
  const initialMethods = initial?.methods ?? initial?.breakdown ?? null;
  // Ao lançar (sem initial e sem escopo), começa vazio para forçar a escolha da operação.
  const [op,      setOp]      = useState(initial?.op     || defaultOp || "");
  const [date,    setDate]    = useState(initial?.date   || _todayISO());
  const [orders,  setOrders]  = useState(initialOrders);
  const [status,  setStatus]  = useState(initial?.status || "confirmed");
  const [shiftId, setShiftId] = useState(initial?.shiftId || "");
  const [confirmDup, setConfirmDup] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Guard contra duplo clique no "Salvar" — onSave (upsert) é async e o modal fica
  // montado durante o insert; sem isso, o 2º clique lança o faturamento em dobro
  // (a checagem hasDuplicate não pega porque entries ainda não refez o fetch).
  const [saving, setSaving] = useState(false);
  // Diferencia o spinner do botão "Lançar próximo dia" do "Salvar" normal
  const [savingNext, setSavingNext] = useState(false);
  const savingRef = useRef(false);
  // Se o usuário mudar op/data depois de confirmar, exigir nova confirmação
  useEffect(() => { setConfirmDup(false); }, [op, date]);
  // Ao trocar de operação, descarta o turno se ele não pertencer à operação selecionada
  // (turno é por operação). Vale também na edição: trocar a operação invalida o turno antigo.
  useEffect(() => {
    setShiftId((cur) => (cur && shifts.some((s) => s.id === cur && s.operation_id === op) ? cur : ""));
  }, [op]);
  const [methodVals, setMethodVals] = useState(() => {
    const init = {};
    methods.forEach((m) => { init[m.id] = initialMethods?.[m.id] ?? ""; });
    return init;
  });

  // Ao colar de fonte externa vem "R$ 1.924,90"; mantém apenas dígitos e vírgula
  const _sanitizeMoney = (raw) => String(raw ?? "").replace(/[^\d,]/g, "");
  const setMethodValue = (id, raw) => setMethodVals((cur) => ({ ...cur, [id]: _sanitizeMoney(raw) }));

  // Turnos disponíveis para a operação selecionada
  const opShifts = shifts.filter((s) => s.operation_id === op);
  const requiresShift = opShifts.length > 0;
  const shiftError = requiresShift && !shiftId;

  const total = methods.reduce((s, m) => s + _parseNum(methodVals[m.id]), 0);
  // Total de pedidos é obrigatório para lançar o faturamento.
  const ordersNum = orders === "" ? NaN : Number(orders);
  const validOrders = Number.isFinite(ordersNum) && ordersNum > 0;
  const valid = op && date && validOrders && total > 0 && !shiftError;
  const ordersError = !validOrders;
  const opError = !op;

  // Detecta lançamento já existente para mesma operação × data × turno
  // (com turnos, almoço e jantar são lançamentos distintos)
  const duplicates = entries.filter((e) =>
    e.op === op && e.date === date && (e.shiftId || null) === (shiftId || null)
    && (!initial || e.id !== initial.id)
  );
  const hasDuplicate = duplicates.length > 0;

  const submit = async ({ keepOpen = false } = {}) => {
    if (savingRef.current) return false;
    if (!valid) {
      const reasons = [];
      if (!op) reasons.push("operação");
      if (!date) reasons.push("data");
      if (!validOrders) reasons.push("total de pedidos");
      if (!(total > 0)) reasons.push("ao menos 1 método > 0");
      if (shiftError) reasons.push("turno");
      window.showToast?.(`Faltam campos: ${reasons.join(", ")}`, { tone: "warn", ttl: 4000 });
      return false;
    }
    if (hasDuplicate && !confirmDup) {
      setConfirmDup(true);
      return false;
    }
    const cleanMethods = {};
    methods.forEach((m) => { cleanMethods[m.id] = _parseNum(methodVals[m.id]); });
    savingRef.current = true;
    setSaving(true);
    if (keepOpen) setSavingNext(true);
    try {
      const ok = await onSave({
        id: initial?.id,
        op, date,
        orders: ordersNum,
        status,
        methods: cleanMethods,
        source: initial?.source || "manual",
        shiftId: shiftId || null,
        keepOpen,
      });
      return ok !== false;
    } catch (e) {
      console.error("[revenue] onSave threw:", e);
      window.showToast?.(`Erro ao salvar: ${e?.message || e}`, { tone: "crit", ttl: 5000 });
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
      setSavingNext(false);
    }
  };

  // Salva o lançamento atual e prepara o formulário para o próximo dia,
  // repetindo operação/turno/status e avançando a data em 1 dia.
  const submitAndNextDay = async () => {
    const ok = await submit({ keepOpen: true });
    if (!ok) return;
    setDate((cur) => _addDaysISO(cur, 1));
    setOrders("");
    setConfirmDup(false);
    const empty = {};
    methods.forEach((m) => { empty[m.id] = ""; });
    setMethodVals(empty);
  };

  // Ctrl/Cmd+Enter para salvar
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && valid) {
        e.preventDefault();
        submit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const opObj = MOCK.opById(op);

  return (
    <Modal
      title={initial ? "Editar lançamento" : "Lançar venda"}
      subtitle="Fechamento de caixa por dia × operação. A soma dos métodos é o faturamento bruto."
      onClose={onClose}
      width={620}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 12 }}>
          <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)" }}>⌘ + ↵ para salvar</span>
          <div style={{ display: "flex", gap: 8 }}>
            {onDelete && (
              <button
                className="btn"
                data-variant="danger"
                data-size="sm"
                onClick={() => setConfirmDelete(true)}
              >
                Excluir
              </button>
            )}
            {!initial && (
              <button
                className="btn"
                data-size="sm"
                onClick={submitAndNextDay}
                disabled={!valid || saving}
                title="Salva este lançamento e abre o próximo dia com a mesma operação e turno"
              >
                {savingNext ? "Salvando…" : "Lançar próximo dia"}
              </button>
            )}
            <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
            <button className="btn" data-variant="primary" data-size="sm" onClick={() => submit()} disabled={!valid || saving}>
              {saving && !savingNext ? "Salvando…" : initial ? "Salvar alterações" : "Salvar lançamento"}
            </button>
          </div>
        </div>
      }
    >
      {/* Cabeçalho do formulário: operação · data · turno · pedidos */}
      <div style={{ display: "grid", gridTemplateColumns: requiresShift ? "minmax(0,1.3fr) minmax(0,0.7fr) minmax(0,1fr) minmax(0,0.7fr)" : "minmax(0,1.4fr) minmax(0,0.7fr) minmax(0,0.7fr)", gap: 12, marginBottom: 16 }}>
        <FormRow label="Operação" hint={opError ? "Selecione a operação" : null}>
          <select
            className="select"
            value={op}
            onChange={(e) => setOp(e.target.value)}
            style={opError ? {
              borderColor: "var(--crit)",
              boxShadow: "0 0 0 1px var(--crit-line) inset",
              color: "var(--crit)",
            } : null}
          >
            <option value="">— Selecione —</option>
            {ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          {op && opObj && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
              <span style={{ width: 6, height: 6, borderRadius: 50, background: opObj.color }} />
              <span className="mono" style={{ fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.06em", textTransform: "uppercase" }}>
                {opObj.short}{opObj.iFood ? ` · ${opObj.iFood}` : ""}
              </span>
            </div>
          )}
        </FormRow>
        <FormRow label="Data">
          <input
            className="input mono"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </FormRow>
        {requiresShift && (
          <FormRow label="Turno" hint={shiftError ? "Selecione o turno" : null}>
            <select
              className="select"
              value={shiftId}
              onChange={(e) => setShiftId(e.target.value)}
              style={shiftError ? {
                borderColor: "var(--crit)",
                boxShadow: "0 0 0 1px var(--crit-line) inset",
                color: "var(--crit)",
              } : null}
            >
              <option value="">— Selecione —</option>
              {opShifts.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </FormRow>
        )}
        <FormRow label="Pedidos" hint={ordersError ? "Obrigatório · informe ao menos 1 pedido" : null}>
          <input
            className="input mono"
            type="number"
            min="1"
            inputMode="numeric"
            value={orders}
            onChange={(e) => setOrders(e.target.value)}
            placeholder="0"
            style={ordersError ? {
              borderColor: "var(--crit)",
              boxShadow: "0 0 0 1px var(--crit-line) inset",
            } : null}
          />
        </FormRow>
      </div>

      {/* Breakdown por método de pagamento */}
      <div className="h-eyebrow" style={{ marginBottom: 10 }}>Receita por método de pagamento</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {methods.map((m) => {
          const v = _parseNum(methodVals[m.id]);
          const pct = total > 0 ? (v / total) * 100 : 0;
          return (
            <div key={m.id} style={{ background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4, padding: "10px 12px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <span style={{ width: 6, height: 6, borderRadius: 50, background: m.color }} />
                <span style={{ fontSize: 12, color: "var(--fg-1)", fontWeight: 500 }}>{m.label}</span>
                <span style={{ flex: 1 }} />
                <span className="mono" style={{ fontSize: 10, color: "var(--fg-3)" }}>{pct.toFixed(1)}%</span>
              </div>
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", fontFamily: "var(--mono)", fontSize: 11, color: "var(--fg-3)" }}>R$</span>
                <input
                  className="input mono"
                  style={{ paddingLeft: 32, fontSize: 13, fontWeight: 500, color: "var(--fg-0)", textAlign: "right", width: "100%" }}
                  type="text"
                  inputMode="decimal"
                  value={methodVals[m.id]}
                  placeholder="0,00"
                  onChange={(e) => setMethodValue(m.id, e.target.value)}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Total ao vivo */}
      <div style={{
        marginTop: 16, padding: "14px 16px",
        background: "linear-gradient(180deg, rgba(45,140,102,0.08), transparent)",
        border: "1px solid var(--accent-line)", borderRadius: 4,
        display: "flex", justifyContent: "space-between", alignItems: "center",
      }}>
        <div>
          <div style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--fg-3)", letterSpacing: "0.08em", textTransform: "uppercase" }}>Σ Total faturado</div>
          <div style={{ fontSize: 11.5, color: "var(--fg-2)", marginTop: 2 }}>
            {Number(orders) > 0
              ? `${orders} pedidos · ticket médio ${_fmtBRL(total / Number(orders))}`
              : "soma automática · entra na DRE como receita bruta"}
          </div>
        </div>
        <span className="mono" style={{ fontSize: 22, fontWeight: 500, color: "var(--accent-bright)", letterSpacing: "-0.022em" }}>{_fmtBRL(total)}</span>
      </div>

      {/* Status do lançamento */}
      <div style={{ marginTop: 14 }}>
        <FormRow label="Status">
          <div style={{ display: "flex", gap: 6 }}>
            {[["confirmed", "Confirmado"], ["pending", "Pendente"]].map(([id, lbl]) => (
              <button
                key={id} type="button" className="btn" data-size="sm"
                onClick={() => setStatus(id)}
                style={{
                  background:   status === id ? "var(--accent-soft)" : "var(--bg-2)",
                  borderColor:  status === id ? "var(--accent-line)" : "var(--line)",
                  color:        status === id ? "var(--accent-bright)" : "var(--fg-1)",
                }}
              >{lbl}</button>
            ))}
          </div>
        </FormRow>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        tone="danger"
        title="Excluir lançamento de faturamento?"
        message={
          <>
            Esta ação remove o lançamento de{" "}
            <strong style={{ color: "var(--fg-0)" }}>
              {MOCK.opById(op)?.name || op}
            </strong>{" "}
            em{" "}
            <strong style={{ color: "var(--fg-0)" }}>
              {_isoToBRFull(date)}
            </strong>
            {Number(initial?.revenue) > 0 && (
              <> no valor de <strong style={{ color: "var(--fg-0)" }}>{_fmtBRL(initial.revenue)}</strong></>
            )}
            . A exclusão não pode ser desfeita.
          </>
        }
        confirmLabel="Excluir lançamento"
        cancelLabel="Manter"
        busy={deleting}
        onCancel={() => { if (!deleting) setConfirmDelete(false); }}
        onConfirm={async () => {
          if (deleting) return;
          setDeleting(true);
          try {
            await onDelete();
            setConfirmDelete(false);
          } catch (e) {
            console.error("[revenue] onDelete threw:", e);
            window.showToast?.(`Erro ao excluir: ${e?.message || e}`, { tone: "crit", ttl: 5000 });
          } finally {
            setDeleting(false);
          }
        }}
      />

      {confirmDup && hasDuplicate && (
        <Modal
          title="Já existe um lançamento"
          subtitle={`${MOCK.opById(op)?.name || op} · ${_isoToBRFull(date)}`}
          width={460}
          onClose={() => setConfirmDup(false)}
          footer={<>
            <button className="btn" data-size="sm" onClick={() => setConfirmDup(false)} disabled={saving}>Cancelar</button>
            <button className="btn" data-variant="primary" data-size="sm" onClick={() => submit()} disabled={saving}>
              {saving ? "Salvando…" : "Adicionar mesmo assim"}
            </button>
          </>}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 13, color: "var(--fg-1)", lineHeight: 1.5 }}>
              Já existe{duplicates.length > 1 ? "m" : ""} <strong style={{ color: "var(--fg-0)" }}>{duplicates.length}</strong> lançamento{duplicates.length > 1 ? "s" : ""} desta operação nesta data:
            </div>
            <div style={{
              background: "var(--bg-2)", border: "1px solid var(--line)",
              borderRadius: 4, padding: "8px 10px", display: "flex",
              flexDirection: "column", gap: 6, fontSize: 12,
            }}>
              {duplicates.map((d) => (
                <div key={d.id} style={{ display: "flex", justifyContent: "space-between", color: "var(--fg-1)" }}>
                  <span className="mono" style={{ color: "var(--fg-3)" }}>#{d.id}</span>
                  <span>{(d.orders || 0)} pedidos</span>
                  <span className="mono">{_fmtBRL(d.revenue || 0)}</span>
                </div>
              ))}
            </div>
            <div style={{
              padding: "10px 12px", background: "var(--warn-soft)",
              border: "1px solid var(--warn-line)", borderRadius: 4,
              display: "flex", alignItems: "center", gap: 10,
              fontSize: 11.5, color: "var(--warn)",
            }}>
              <I.AlertTriangle size={12} />
              <span>Deseja realmente adicionar <strong>outro</strong> faturamento para o mesmo dia/operação?</span>
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

Object.assign(window, {
  Revenue, revenueRange, revenueOverview, revenuePeriodOptions, revenueDayDetail, RevenueDailyChart,
  RV_MONTHS_LONG, RV_SOURCE_LABEL, revenueByDay, revenueByOp, revenuePayLabel,
});

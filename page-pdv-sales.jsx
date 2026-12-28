// page-pdv-sales.jsx — aba Vendas do PDV: o que vendeu, curva ABC, crescimento, horários, combos,
// equipe e cancelados. Só para administradores (pdvTabsOf). Desktop e celular (mobile) no mesmo arquivo.
import { pdvSales, pdvSalesRange, pdvSalesDay, pdvAbc } from "./lib-pdv-sales.js";
import { PdvIc, PdvH2, PdvDialog, _pdvCard, _pdvBRL } from "./page-pdv.jsx";

const PDV_SALES_WINDOW = 60; // dias sempre carregados: 30 e os 30 anteriores
const PDV_BAR = "var(--pw-chart)";
const PDV_CLASS = {
  A: { bg: "var(--accent-bright)", fg: "var(--accent-fg)", text: "Não podem faltar" },
  B: { bg: "#d98a4a", fg: "#1d1d1b", text: "Têm espaço para crescer" },
  C: { bg: "var(--pw-mute)", fg: "#fff6ea", text: "Reveja preço, foto ou se ficam" },
};
const PDV_FROM = { waiter: ["Garçom", "var(--accent-bright)"], qr: ["QR code da mesa", "#d98a4a"], online: ["Cardápio digital", "#a5c715"], cashier: ["Caixa", "var(--pw-other)"] };
const PDV_WEEK = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

const _n0 = (v) => Math.round(v).toLocaleString("pt-BR");
const _rs = (v) => `R$ ${_n0(v)}`;
const _pc = (v) => `${(v * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
const _pc0 = (v) => `${Math.round(v * 100)}%`;
const _qty = (n, one, many) => `${_n0(n)} ${n === 1 ? one : many}`;
const _norm = (t) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const _date = (s) => s.split("-").reverse().join("/");
const _line = "1px solid var(--line)";
const _strong = { fontWeight: 600, color: "var(--fg-0)" };

// Quanto mudou. units: com poucas vendas antes a porcentagem engana, então mostra a diferença em unidades.
function PdvDelta({ now, old, units, size = 14 }) {
  if (now == null || old == null || (!old && !units)) return <span style={{ fontSize: size, color: "var(--fg-3)" }}>–</span>;
  const d = now - old, text = units && old < 10 ? `${_n0(Math.abs(d))} un` : _pc0(Math.abs(d) / old);
  const same = text === "0%" || text === "0 un";
  return (
    <span className="tnum" role="img" aria-label={same ? "igual" : `${d > 0 ? "subiu" : "caiu"} ${text}`} style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: size, fontWeight: 600, whiteSpace: "nowrap", color: same ? "var(--fg-3)" : d > 0 ? "var(--pw-up)" : "var(--warn)" }}>
      {same ? "=" : <><PdvIc d={d > 0 ? "up" : "fall"} size={14} w={2.6} /></>}{text}
    </span>
  );
}

const PdvBar = ({ w, color = PDV_BAR, height = 8 }) => (
  <span aria-hidden="true" style={{ display: "block", height, borderRadius: 99, background: "var(--bg-2)", overflow: "hidden" }}><span style={{ display: "block", height: "100%", width: `${Math.min(100, Math.max(0, w * 100))}%`, borderRadius: 99, background: color }} /></span>
);
const PdvClass = ({ cls, size = 28 }) => <span aria-label={`Classe ${cls}`} style={{ flex: "none", display: "inline-grid", placeItems: "center", width: size, height: size, borderRadius: size / 3, fontSize: size / 2, fontWeight: 800, background: PDV_CLASS[cls].bg, color: PDV_CLASS[cls].fg }}>{cls}</span>;
const PdvNone = ({ children }) => <p style={{ margin: 0, fontSize: 14.5, lineHeight: 1.45, color: "var(--fg-3)" }}>{children}</p>;

// Escolha única, com alvo de toque de 44 px.
function PdvPick({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} style={{ display: "flex", gap: 2, padding: 3, borderRadius: 14, background: "var(--bg-2)", border: _line }}>
      {options.map(([id, text]) => { const on = id === value; return (
        <button key={id} type="button" aria-pressed={on} onClick={() => onChange(id)} style={{ minHeight: 44, padding: "0 14px", border: 0, borderRadius: 11, fontFamily: "inherit", fontSize: 14.5, whiteSpace: "nowrap", cursor: "pointer", fontWeight: on ? 700 : 500, background: on ? "var(--fg-0)" : "transparent", color: on ? "var(--bg-1)" : "var(--fg-3)" }}>{text}</button>); })}
    </div>
  );
}

function PdvDates({ mobile, value, onClose, onApply }) {
  const today = pdvSalesDay(new Date());
  const [f, setF] = useState(value || { from: today.slice(0, 8) + "01", to: today });
  const days = Math.round((new Date(f.to) - new Date(f.from)) / 86400000) + 1;
  const bad = !f.from || !f.to ? "Escolha as duas datas." : f.to > today ? "A data final não pode passar de hoje." : days < 1 ? "A data final vem antes da inicial." : days > 366 ? "Escolha no máximo um ano." : null;
  return (
    <PdvDialog mobile={mobile} title="Escolher datas" subtitle="Compara com a mesma quantidade de dias logo antes." onClose={onClose} width={420} footer={<>
      <button className="btn" onClick={onClose} style={{ height: 44 }}>Cancelar</button>
      <button className="btn" data-variant="primary" disabled={!!bad} onClick={() => onApply(f)} style={{ height: 44 }}>Ver vendas</button>
    </>}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {[["from", "De"], ["to", "Até"]].map(([k, label]) => <FormRow key={k} label={label}><input className="input" type="date" max={today} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} style={{ height: 46, fontSize: 15, width: "100%", minWidth: 0 }} /></FormRow>)}
      </div>
      <div role="status" style={{ minHeight: 20, marginTop: 10, fontSize: 13.5, color: bad ? "var(--warn)" : "var(--fg-3)" }}>{bad || _qty(days, "dia", "dias")}</div>
    </PdvDialog>
  );
}

function PdvSales({ d, mobile, onMenu }) {
  const [sec, setSec] = useState("sum");
  const [per, setPer] = useState("30"); // "1" | "7" | "30" | { from, to }
  const [pick, setPick] = useState(false);
  const [base, setBase] = useState("v");
  const [cls, setCls] = useState(null);
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [got, setGot] = useState(null); // { orders, catalog, at, since }
  const [failed, setFailed] = useState(null);
  const [again, setAgain] = useState(0);

  // Recarrega quando entra, sai ou fica pronto algum item no caixa aberto.
  const moved = d.tabs.reduce((s, t) => s + t.orders.reduce((n, o) => n + o.items.length + o.items.filter((i) => i.cancelled_at).length * 1000 + (o.ready_at ? 1e6 : 0), 0) + (t.people || 0) * 1e8, 0);
  const custom = typeof per === "object";
  const since = Math.min(+pdvSalesRange("30").prevFrom, +pdvSalesRange(per).prevFrom);
  const wide = custom ? `${per.from}|${per.to}` : "";
  const enough = got && got.since <= since;
  useEffect(() => {
    let cancelled = false;
    dbPdvSales(d.tid, new Date(since).toISOString()).then(({ data, error }) => {
      if (cancelled) return;
      setFailed(error || null);
      if (!error) setGot({ ...data, at: new Date(), since });
    });
    return () => { cancelled = true; };
  }, [d.tid, wide, moved, again]);

  const s = useMemo(() => {
    if (!enough) return null;
    const range = pdvSalesRange(per, got.at);
    const r = pdvSales({ ...got, range, now: got.at });
    const byKey = Object.fromEntries(pdvAbc(r.items, "v").map((x) => [x.key, x.cls]));
    return { ...r, vs: range.vs, clsOf: (x) => byKey[x.key] || "C" };
  }, [got, enough, wide, per]);
  const abc = useMemo(() => (s ? pdvAbc(s.abcItems, base) : []), [s, base]);

  const pad = mobile ? 16 : 22;
  const box = (children, style) => <section style={{ ..._pdvCard, borderRadius: 18, padding: pad, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 16, alignContent: "start", ...style }}>{children}</section>;
  const cols = (template, ...children) => <div style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : template, gap: mobile ? 14 : 18, alignItems: "stretch" }}>{children.map((c, i) => <React.Fragment key={i}>{c}</React.Fragment>)}</div>;
  const title = (t, sub) => <div><PdvH2 style={{ fontSize: 17, fontWeight: 700 }}>{t}</PdvH2>{sub && <p style={{ margin: "2px 0 0", fontSize: 14, color: "var(--fg-3)" }}>{sub}</p>}</div>;
  const go = (id) => { setSec(id); };
  const sales = _rs(s?.now.value || 0);

  const bodies = {
    sum: () => {
      const max = Math.max(1, ...s.chart.map((c) => Math.max(c.v, c.pv))), best = s.chart.reduce((m, c) => (c.v > (m?.v || 0) ? c : m), null);
      const step = Math.ceil(s.chart.length / (mobile ? 8 : 16)), last = s.chart.length - 1;
      const name = (c) => (s.hourly ? `${c.at}h` : s.chart.length <= 7 ? `${c.at.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "")} ${c.at.getDate()}` : String(c.at.getDate()));
      const full = (c) => (s.hourly ? `${c.at}h` : c.at.toLocaleDateString("pt-BR"));
      const kpis = [["Vendas", sales, s.now.value, s.before.value], ["Itens vendidos", _n0(s.now.qty), s.now.qty, s.before.qty], ["Média por mesa", s.now.perTab == null ? "–" : _pdvBRL(s.now.perTab), s.now.perTab, s.before.perTab], ["Média por pessoa", s.now.perPerson == null ? "–" : _pdvBRL(s.now.perPerson), s.now.perPerson, s.before.perPerson]];
      const fall = s.hasPrev && s.downs.find((x) => s.clsOf(x) === "A"), sweet = s.team.filter((w) => w.dessert > 0).sort((a, b) => b.dessert - a.dessert)[0];
      const alerts = [
        fall && [`${fall.name} vendeu ${_rs(-fall.diff)} a menos`, `Item da classe A. Foram ${_n0(fall.q)}, contra ${_n0(fall.pq)} antes.`, "Ver crescimento", "grow"],
        s.dessert != null && s.now.tabs >= 10 && [`De cada 100 mesas, ${Math.round(s.dessert * 100)} pediram sobremesa`, sweet ? `Quem mais vende sobremesa na equipe: ${sweet.name}.` : "Vale oferecer na hora de fechar a conta.", "Ver equipe", "team"],
        s.gone.q > 0 && [`${_qty(s.gone.q, "item cancelado", "itens cancelados")}, ${_rs(s.gone.v)} a menos`, s.gone.why[0].name === "Outro motivo" ? "Veja os itens e os motivos." : `Motivo mais comum: ${s.gone.why[0].name.toLowerCase()}.`, "Ver cancelados", "gone"],
      ].filter(Boolean);
      const top = pdvAbc(s.items, "v").slice(0, 5), cm = Math.max(1, ...s.cats.map((c) => c.v));
      return <>
        {box(<>
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${mobile ? 2 : 4}, minmax(0, 1fr))`, gap: "18px 14px" }}>
            {kpis.map(([l, v, a, b]) => <div key={l} style={{ minWidth: 0 }}><span style={{ fontSize: 14.5, color: "var(--fg-3)" }}>{l}</span><b className="tnum" style={{ display: "block", margin: "2px 0 4px", fontSize: mobile ? 25 : 31, fontWeight: 800, lineHeight: 1.15, letterSpacing: "-0.04em", color: "var(--fg-0)" }}>{v}</b><PdvDelta now={a} old={s.hasPrev ? b : null} /></div>)}
          </div>
          <PdvNone>{s.hasPrev ? `Setas: comparação com ${s.vs}.` : "Ainda não há um período anterior completo para comparar."} Só itens das mesas, sem taxa de serviço, desconto e delivery.</PdvNone>
        </>)}
        {box(<>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "8px 16px" }}>{title(s.hourly ? "Vendas por hora" : "Vendas por dia")}
            {best && <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", fontSize: 13.5, color: "var(--fg-3)" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: "var(--accent-bright)" }} />Melhor: {full(best)}, {_rs(best.v)}</span>
              {s.hasPrev && <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}><span style={{ width: 16, height: 2, background: "var(--fg-0)" }} />{s.vs}</span>}
            </div>}
          </div>
          {best ? <div role="img" aria-label={`Vendas ${s.hourly ? "por hora" : "por dia"}. Melhor: ${full(best)}, ${_rs(best.v)}.`} style={{ display: "flex", alignItems: "flex-end", gap: s.chart.length > 60 ? 0 : mobile ? 2 : 5 }}>
            {s.chart.map((c, i) => (
              <span key={i} title={`${full(c)}: ${_rs(c.v)}${s.hasPrev ? ` (antes ${_rs(c.pv)})` : ""}`} style={{ flex: "1 1 0", minWidth: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 7 }}>
                <span style={{ position: "relative", display: "block", height: mobile ? 150 : 210 }}>
                  <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: `${(c.v / max) * 100}%`, borderRadius: "5px 5px 0 0", background: c === best ? "var(--accent-bright)" : PDV_BAR }} />
                  {s.hasPrev && <span style={{ position: "absolute", left: 0, right: 0, bottom: `${(c.pv / max) * 100}%`, height: 2, background: "var(--fg-0)", opacity: 0.75 }} />}
                </span>
                <span className="tnum" style={{ height: 18, display: "flex", justifyContent: "center", fontSize: 12.5, whiteSpace: "nowrap", color: "var(--fg-3)" }}>{(last - i) % step === 0 ? name(c) : ""}</span>
              </span>
            ))}
          </div> : <PdvNone>Nenhuma venda neste período.</PdvNone>}
        </>)}
        {cols("minmax(0, 1.15fr) minmax(0, 1fr)",
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: mobile ? 14 : 18, alignContent: "start" }}>
            {box(<>{title("Para olhar agora")}{alerts.length ? <div>{alerts.map(([t, sub, act, to]) => (
              <div key={to} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 18px", padding: "12px 0", borderTop: _line }}>
                <span style={{ flex: `1 1 ${mobile ? 200 : 240}px`, minWidth: 0, lineHeight: 1.4, color: "var(--fg-3)" }}><b style={{ ..._strong, display: "block", fontSize: 15.5 }}>{t}</b><span style={{ fontSize: 14 }}>{sub}</span></span>
                <button type="button" onClick={() => go(to)} style={{ display: "inline-flex", alignItems: "center", gap: 4, minHeight: 44, padding: 0, border: 0, background: "transparent", fontFamily: "inherit", fontSize: 14.5, fontWeight: 600, color: "var(--accent-bright)", cursor: "pointer" }}>{act}<PdvIc d="go" size={16} w={2.4} /></button>
              </div>))}</div> : <PdvNone>Nada pede atenção neste período.</PdvNone>}</>)}
            {box(<>{title("Mais vendidos")}{top.length ? <ol style={{ margin: 0, padding: 0, listStyle: "none" }}>{top.map((x, i) => (
              <li key={x.key} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 58, padding: "7px 0", borderTop: _line }}>
                <b className="tnum" style={{ width: 20, fontSize: 15, color: "var(--fg-3)" }}>{i + 1}</b>
                <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}><b style={{ ..._strong, display: "block", fontSize: 15 }}>{x.name}</b><span className="tnum" style={{ fontSize: 13.5, color: "var(--fg-3)" }}>{_qty(x.q, "vendido", "vendidos")}</span></span>
                <b className="tnum" style={{ fontSize: 15, fontWeight: 700, color: "var(--fg-0)" }}>{_rs(x.v)}</b>
              </li>))}</ol> : <PdvNone>Nenhuma venda neste período.</PdvNone>}</>)}
          </div>,
          box(<>{title("Categorias")}{s.cats.length ? <div style={{ display: "grid", gap: 14 }}>{s.cats.map((c) => (
            <div key={c.name} style={{ display: "grid", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14.5, color: "var(--fg-0)" }}><span style={{ flex: 1, minWidth: 0 }}>{c.name}</span><span className="tnum" style={{ fontWeight: 600 }}>{_rs(c.v)}</span><span style={{ minWidth: 52, display: "flex", justifyContent: "flex-end" }}><PdvDelta now={c.v} old={s.hasPrev ? c.pv : null} size={13.5} /></span></div>
              <PdvBar w={c.v / cm} />
            </div>))}</div> : <PdvNone>Nenhuma venda neste período.</PdvNone>}</>))}
      </>;
    },

    abc: () => {
      if (!abc.length) return box(<PdvNone>Nenhuma venda neste período.</PdvNone>);
      const found = abc.filter((x) => (!cls || x.cls === cls) && _norm(`${x.name} ${x.category}`).includes(_norm(q.trim()))), rows = all ? found : found.slice(0, 10);
      const sheet = () => ckDownloadCsv(`curva-abc-${pdvSalesDay(got.at)}.csv`, ["Item", "Categoria", "Classe", "Vendidos", "Vendidos antes", "Vendas (R$)", "Vendas antes (R$)", "Parte (%)", "Somado (%)"],
        found.map((x) => [x.name, x.category, x.cls, x.q, x.pq, x.v.toFixed(2).replace(".", ","), x.pv.toFixed(2).replace(".", ","), (x.share * 100).toFixed(1).replace(".", ","), (x.cum * 100).toFixed(1).replace(".", ",")]));
      const old = (x) => (s.hasPrev ? x.pq : null);
      const th = (t, w, left) => <th key={t} scope="col" style={{ width: `${w}%`, padding: "0 10px 10px", fontSize: 13.5, fontWeight: 600, textAlign: left ? "left" : "right", color: "var(--fg-3)" }}>{t}</th>;
      const td = { padding: "0 10px", height: 56, textAlign: "right", borderTop: _line };
      return <>
        {box(<>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>{title("Classes", "Toque em uma classe para filtrar.")}<PdvPick label="Medir a curva" options={[["v", "Em reais"], ["q", "Em quantidade"]]} value={base} onChange={(v) => { setBase(v); setCls(null); setAll(false); }} /></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: mobile ? 8 : 12 }}>{["A", "B", "C"].map((k) => { const l = abc.filter((x) => x.cls === k), on = cls === k; return (
            <button key={k} type="button" aria-pressed={on} onClick={() => { setCls(on ? null : k); setAll(false); }} style={{ display: "grid", alignContent: "start", gap: mobile ? 8 : 10, minWidth: 0, padding: mobile ? 12 : 16, borderRadius: 16, border: `1.5px solid ${on ? "var(--accent-bright)" : "var(--line)"}`, background: "var(--bg-2)", fontFamily: "inherit", fontSize: mobile ? 13.5 : 14.5, lineHeight: 1.35, textAlign: "left", color: "var(--fg-3)", cursor: "pointer" }}>
              <span style={{ display: "flex", alignItems: "center", gap: mobile ? 6 : 10 }}><PdvClass cls={k} size={mobile ? 28 : 34} /><b className="tnum" style={{ fontSize: mobile ? 18 : 24, fontWeight: 800, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>{_pc0(l.reduce((n, x) => n + x.share, 0))}</b></span>
              <span><b style={{ ..._strong, display: "block" }}>{_qty(l.length, "item", "itens")}</b>{PDV_CLASS[k].text}</span>
            </button>); })}</div>
          <div style={{ paddingLeft: 38 }}>
            <div role="img" aria-label="Curva ABC: soma das vendas, do item que mais vende ao que menos vende" style={{ position: "relative", height: mobile ? 170 : 230, borderBottom: "1px solid var(--line-strong)" }}>
              {[80, 95].map((v) => <React.Fragment key={v}><span style={{ position: "absolute", left: 0, right: 0, bottom: `${v}%`, borderTop: "1px dashed var(--line-strong)" }} /><span className="tnum" style={{ position: "absolute", right: "100%", marginRight: 8, bottom: `${v}%`, transform: "translateY(50%)", fontSize: 12.5, color: "var(--fg-3)" }}>{v}%</span></React.Fragment>)}
              <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "flex-end", gap: abc.length > 40 || mobile ? 1 : 3 }}>{abc.map((x) => (
                <span key={x.key} title={`${x.name}: ${_pc(x.share)}, somado ${_pc(x.cum)}`} style={{ flex: "1 1 0", minWidth: 0, height: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", opacity: !cls || cls === x.cls ? 1 : 0.25 }}>
                  <span style={{ height: `${x.share * 100}%`, minHeight: 3, background: PDV_CLASS[x.cls].bg, borderRadius: "3px 3px 0 0" }} /><span style={{ height: `${x.before * 100}%`, background: PDV_CLASS[x.cls].bg, opacity: 0.22 }} />
                </span>))}</div>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontSize: 13, color: "var(--fg-3)" }}><span>Vende mais</span><span>Vende menos</span></div>
          </div>
        </>)}
        {box(<>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 14px" }}>
            <div style={{ marginRight: "auto" }}>{title("Todos os itens")}</div>
            <input type="search" className="input" aria-label="Buscar item ou categoria" placeholder="Buscar item ou categoria" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "1 1 200px", minWidth: 0, maxWidth: mobile ? undefined : 300, height: 46, borderRadius: 12, fontSize: 16 }} />
            <CkBusyButton style={{ height: 46, fontWeight: 600 }} disabled={!found.length} onClick={sheet}><PdvIc d="download" size={16} w={2} /> Baixar planilha</CkBusyButton>
          </div>
          {mobile ? <div>{rows.map((x) => (
            <div key={x.key} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 66, padding: "8px 0", borderTop: _line, color: "var(--fg-3)" }}>
              <PdvClass cls={x.cls} />
              <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}><b style={{ ..._strong, display: "block", fontSize: 15 }}>{x.name}</b><span className="tnum" style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", fontSize: 13.5 }}><span>{_n0(x.q)} un</span><PdvDelta now={x.q} old={old(x)} units size={13.5} /></span></span>
              <span className="tnum" style={{ flex: "none", textAlign: "right", lineHeight: 1.35 }}><b style={{ display: "block", fontSize: 15, fontWeight: 700, color: "var(--fg-0)" }}>{_rs(x.v)}</b><span style={{ fontSize: 13.5 }}>{_pc(x.share)}</span></span>
            </div>))}</div>
            : rows.length > 0 && <table style={{ width: "100%", tableLayout: "fixed", borderCollapse: "separate", borderSpacing: 0, fontSize: 15 }}>
              <thead><tr>{th("Item", 38, true)}{th("Classe", 9)}{th("Vendidos", 11)}{th("Mudou", 11)}{th("Vendas", 12)}{th("Parte", 9)}{th("Somado", 10)}</tr></thead>
              <tbody className="tnum">{rows.map((x) => (
                <tr key={x.key} style={{ color: "var(--fg-3)" }}>
                  <th scope="row" style={{ ...td, textAlign: "left", fontWeight: 400, lineHeight: 1.35 }}><b title={x.name} style={{ ..._strong, display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.name}</b><span style={{ fontSize: 13.5 }}>{x.category}</span></th>
                  <td style={td}><PdvClass cls={x.cls} /></td><td style={{ ...td, color: "var(--fg-0)" }}>{_n0(x.q)}</td><td style={td}><PdvDelta now={x.q} old={old(x)} units /></td>
                  <td style={{ ...td, fontWeight: 700, color: "var(--fg-0)" }}>{_rs(x.v)}</td><td style={td}>{_pc(x.share)}</td><td style={td}>{_pc(x.cum)}</td>
                </tr>))}</tbody>
            </table>}
          {!found.length && <PdvNone>Nenhum item com esse nome.</PdvNone>}
          {found.length > 10 && <div><button type="button" className="btn" style={{ height: 46, fontWeight: 600 }} onClick={() => setAll(!all)}>{all ? "Mostrar só 10" : `Ver os ${found.length} itens`}</button></div>}
        </>)}
      </>;
    },

    grow: () => {
      const max = Math.max(1, ...s.ups.slice(0, 1).map((x) => x.diff), ...s.downs.slice(0, 1).map((x) => -x.diff));
      const side = (t, list, up) => { const color = up ? "var(--pw-up)" : "var(--warn)"; return box(<>
        <div style={{ display: "flex", alignItems: "center", gap: 10, color }}><PdvIc d={up ? "up" : "fall"} size={20} w={2.4} /><PdvH2 style={{ fontSize: 17, fontWeight: 700 }}>{t}</PdvH2></div>
        {list.length ? <div>{list.slice(0, 6).map((x) => (
          <div key={x.key} style={{ display: "grid", gap: 7, padding: "12px 0", borderTop: _line }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}><b style={{ ..._strong, flex: 1, minWidth: 0, fontSize: 15 }}>{x.name}</b><b className="tnum" style={{ fontSize: 15, fontWeight: 700, whiteSpace: "nowrap", color }}>{up ? "+" : "−"} {_rs(Math.abs(x.diff))}</b></div>
            <PdvBar w={Math.abs(x.diff) / max} color={up ? "var(--ok)" : "var(--warn)"} />
            <span className="tnum" style={{ fontSize: 13.5, color: "var(--fg-3)" }}>{_n0(x.pq)} → {_n0(x.q)} un{x.q ? ` · classe ${s.clsOf(x)}` : ""}</span>
          </div>))}</div> : <PdvNone>{up ? "Nenhum item subiu." : "Nenhum item caiu."}</PdvNone>}
      </>); };
      const rows = (t, sub, list, text, none, extra) => box(<>{title(t, sub)}{list.length ? <div>{list.map((x) => (
        <div key={x.name} style={{ display: "flex", alignItems: "center", gap: 14, minHeight: 56, padding: "6px 0", borderTop: _line }}><b style={{ ..._strong, flex: 1, minWidth: 0, fontSize: 15, lineHeight: 1.3 }}>{x.name}</b><span className="tnum" style={{ fontSize: 14, textAlign: "right", color: "var(--fg-3)" }}>{text(x)}</span></div>))}</div> : <PdvNone>{none}</PdvNone>}{list.length > 0 && extra}</>);
      return <>
        {s.hasPrev ? cols("repeat(2, minmax(0, 1fr))", side("Subindo", s.ups, true), side("Caindo", s.downs, false)) : box(<PdvNone>Ainda não há um período anterior completo para comparar. Assim que houver, os itens que sobem e caem aparecem aqui.</PdvNone>)}
        {cols("repeat(2, minmax(0, 1fr))",
          rows("Novos no cardápio", "Entraram nos últimos 30 dias.", s.fresh.slice(0, 10), (x) => `${_qty(x.q, "vendido", "vendidos")} em ${_qty(Math.max(1, x.days), "dia", "dias")}`, "Nenhum item novo."),
          rows("Parados", s.idle.length > 10 ? `Sem nenhuma venda há mais de 30 dias: ${s.idle.length} itens.` : "Sem nenhuma venda há mais de 30 dias.", s.idle.slice(0, 10), (x) => (x.last == null ? `mais de ${PDV_SALES_WINDOW} dias` : `${x.last} dias`), "Nenhum item parado. Um item só entra aqui depois de 30 dias no cardápio.",
            <div><button type="button" className="btn" style={{ height: 46, fontWeight: 600 }} onClick={onMenu}>Rever no cardápio</button></div>))}
      </>;
    },

    hours: () => {
      if (!s.hours.length) return box(<PdvNone>Nenhum pedido neste período.</PdvNone>);
      const wood = document.documentElement.dataset.pdv === "wood"; // no navegador o fundo fica fraco, para o número ler bem nos dois temas
      const max = Math.max(...s.heat.flatMap((r) => r.cells)), slow = Math.max(0, ...s.prep.map((p) => p.min)), avg = s.heat.length > 0 && !s.hourly;
      const grid = { display: "grid", gridTemplateColumns: `${mobile ? 40 : 92}px repeat(${s.hours.length}, minmax(${mobile ? 40 : 34}px, 1fr))`, gap: mobile ? 4 : 6, alignItems: "center" };
      return cols(s.hours.length > 9 ? "minmax(0, 1fr)" : "minmax(0, 1.7fr) minmax(0, 1fr)", // muitas horas: o mapa usa a largura toda
       
        box(<>{title("Pedidos por hora", avg ? "Média dos dias com venda. Quanto mais forte a cor, mais movimento." : "Quanto mais forte a cor, mais movimento.")}
          <div style={{ overflowX: "auto", display: "grid", gap: mobile ? 4 : 6 }}>
            <div style={{ ...grid, fontSize: 13.5, textAlign: "center", color: "var(--fg-3)" }}><span />{s.hours.map((h) => <span key={h} className="tnum">{h}h</span>)}</div>
            {s.heat.map((r) => <div key={r.weekday} style={grid}><b style={{ ..._strong, fontSize: 14 }}>{mobile ? PDV_WEEK[r.weekday].slice(0, 3) : PDV_WEEK[r.weekday]}</b>{r.cells.map((v, i) => { const a = v / max, t = v.toLocaleString("pt-BR", { maximumFractionDigits: 1 }); return (
              <span key={i} className="tnum" aria-label={`${PDV_WEEK[r.weekday]}, ${s.hours[i]}h: ${t} pedidos`} style={{ display: "grid", placeItems: "center", height: mobile ? 44 : 50, borderRadius: 10, fontSize: 15, fontWeight: 700, background: `color-mix(in srgb, var(--accent-bright) ${((0.06 + a * 0.94) * (wood ? 100 : 55)).toFixed(0)}%, transparent)`, color: wood && a > 0.47 ? "#1d1d1b" : "var(--fg-0)" }}>{t}</span>); })}</div>)}
          </div></>),
        box(<>{title("Tempo de preparo", "Da cozinha começar até ficar pronto.")}{s.prep.length ? <div style={{ display: "grid", gap: 14 }}>{s.prep.map((p) => (
          <div key={p.hour} style={{ display: "grid", gridTemplateColumns: "38px minmax(0, 1fr) 62px", gap: 12, alignItems: "center", minHeight: 30, fontSize: 14.5, color: "var(--fg-0)" }}><b className="tnum" style={{ fontWeight: 600 }}>{p.hour}h</b><PdvBar w={slow ? p.min / slow : 0} height={12} color={p.min === slow ? "var(--warn)" : PDV_BAR} /><span className="tnum" style={{ textAlign: "right" }}>{p.min} min</span></div>))}</div>
          : <PdvNone>Só aparece quando a cozinha marca os pedidos como prontos.</PdvNone>}</>));
    },

    pairs: () => box(<>{title("O que sai na mesma mesa", "De cada mesa que pediu o primeiro item, quantas levaram também o segundo.")}
      {s.pairs.length ? <div>{s.pairs.map((p) => (
        <div key={p.a + p.b} style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "minmax(0, 1.6fr) minmax(0, 1fr) 130px", gap: mobile ? 10 : 24, alignItems: "center", padding: "16px 0", borderTop: _line, fontSize: 14, color: "var(--fg-3)" }}>
          <div style={{ ..._strong, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 10px", fontSize: 15.5, lineHeight: 1.35 }}><span>{p.a}</span><span style={{ display: "inline-flex", color: "var(--accent-bright)" }}><PdvIc d="plus" size={15} w={2.6} /></span><span>{p.b}</span></div>
          <div style={{ display: "grid", gap: 7 }}><span className="tnum"><b style={{ fontSize: 17, fontWeight: 800, color: "var(--fg-0)" }}>{_pc0(p.pct)}</b> · {p.both} de {_qty(p.base, "mesa", "mesas")}</span><PdvBar w={p.pct} color="var(--accent-bright)" /></div>
          <span className="tnum" style={{ textAlign: mobile ? undefined : "right" }}>Juntos custam <b style={{ display: mobile ? undefined : "block", fontSize: 15.5, fontWeight: 700, color: "var(--fg-0)" }}>{_pdvBRL(p.price)}</b></span>
        </div>))}</div> : <PdvNone>Ainda são poucas vendas para mostrar combinações. Um par aparece quando sai em pelo menos 3 mesas.</PdvNone>}</>),

    team: () => {
      const max = Math.max(1, ...s.team.map((w) => w.v)), stat = (l, v) => <span key={l} style={{ lineHeight: 1.35, color: "var(--fg-3)" }}><span style={{ display: "block", fontSize: 13.5 }}>{l}</span><b className="tnum" style={{ fontSize: 15.5, fontWeight: 700, color: "var(--fg-0)" }}>{v}</b></span>;
      return cols("minmax(0, 1.5fr) minmax(0, 1fr)",
        box(<>{title("Garçons", "Só o que cada um lançou no celular.")}{s.team.length ? <div>{s.team.map((w) => (
          <div key={w.name} style={{ display: "grid", gap: 12, padding: "16px 0", borderTop: _line }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span aria-hidden="true" style={{ flex: "none", display: "grid", placeItems: "center", width: 42, height: 42, borderRadius: "50%", background: "var(--pw-cream)", color: "#1d1d1b", fontSize: 14, fontWeight: 800 }}>{w.name.slice(0, 2).toUpperCase()}</span>
              <span style={{ flex: 1, minWidth: 0, display: "grid", gap: 7, fontSize: 16, color: "var(--fg-0)" }}><span style={{ display: "flex", justifyContent: "space-between", gap: 10 }}><b style={{ fontWeight: 600 }}>{w.name}</b><b className="tnum" style={{ fontWeight: 700 }}>{_rs(w.v)}</b></span><PdvBar w={w.v / max} color="var(--accent-bright)" /></span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, paddingLeft: mobile ? 0 : 54 }}>{stat("Mesas", _n0(w.tabs))}{stat("Média por mesa", _pdvBRL(w.perTab))}{w.dessert != null && stat("Com sobremesa", _pc0(w.dessert))}</div>
          </div>))}</div> : <PdvNone>Nenhum pedido lançado por garçom neste período.</PdvNone>}</>),
        box(<>{title("Por onde o pedido entrou")}{s.origins.length ? <>
          <div aria-hidden="true" style={{ display: "flex", gap: 3, height: 26 }}>{s.origins.map((o) => <span key={o.id} style={{ width: `${o.share * 100}%`, borderRadius: 7, background: PDV_FROM[o.id][1] }} />)}</div>
          <div>{s.origins.map((o) => <div key={o.id} style={{ display: "flex", alignItems: "center", gap: 11, minHeight: 50, borderTop: _line, fontSize: 15, color: "var(--fg-0)" }}><span style={{ width: 12, height: 12, borderRadius: 4, background: PDV_FROM[o.id][1] }} /><span style={{ flex: 1 }}>{PDV_FROM[o.id][0]}</span><span className="tnum" style={{ fontSize: 14, color: "var(--fg-3)" }}>{_rs(o.v)}</span><b className="tnum" style={{ width: 46, textAlign: "right", fontWeight: 700 }}>{_pc0(o.share)}</b></div>)}</div>
        </> : <PdvNone>Nenhum pedido neste período.</PdvNone>}</>));
    },

    gone: () => {
      const g = s.gone, max = Math.max(1, ...g.why.map((x) => x.q));
      return <>
        {box(<>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 14 }}>{[["Itens", _n0(g.q)], [mobile ? "Valor" : "Deixou de vender", _pdvBRL(g.v)], [mobile ? "Parte" : "Parte das vendas", _pc(g.share)]].map(([l, v]) => <div key={l} style={{ minWidth: 0 }}><span style={{ fontSize: 14.5, color: "var(--fg-3)" }}>{l}</span><b className="tnum" style={{ display: "block", marginTop: 2, fontSize: mobile ? 21 : 30, fontWeight: 800, lineHeight: 1.15, letterSpacing: "-0.04em", color: "var(--fg-0)" }}>{v}</b></div>)}</div>
          <PdvNone>Item transferido de mesa não conta como cancelado.</PdvNone>
        </>)}
        {g.q > 0 && cols("repeat(2, minmax(0, 1fr))",
          box(<>{title("Motivos")}<div style={{ display: "grid", gap: 16 }}>{g.why.map((x) => <div key={x.name} style={{ display: "grid", gap: 7 }}><div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 15, color: "var(--fg-0)" }}><span>{x.name}</span><b className="tnum">{_n0(x.q)}</b></div><PdvBar w={x.q / max} color="var(--warn)" /></div>)}</div>
            {g.others.length > 0 && <PdvNone>Escritos em outro motivo: {g.others.slice(0, 5).join("; ")}{g.others.length > 5 ? "…" : "."}</PdvNone>}</>),
          box(<>{title("Itens cancelados")}<div>{g.items.slice(0, 10).map((x) => <div key={x.name} style={{ display: "flex", alignItems: "center", gap: 14, minHeight: 52, padding: "6px 0", borderTop: _line }}><b style={{ ..._strong, flex: 1, minWidth: 0, fontSize: 15, lineHeight: 1.3 }}>{x.name}</b><span className="tnum" style={{ fontSize: 14, color: "var(--fg-3)" }}>{_n0(x.q)} un</span><b className="tnum" style={{ minWidth: 84, textAlign: "right", fontSize: 15, fontWeight: 700, color: "var(--fg-0)" }}>{_pdvBRL(x.v)}</b></div>)}</div></>))}
      </>;
    },
  };

  const nA = s ? pdvAbc(s.abcItems, "v").filter((x) => x.cls === "A").length : 0;
  const sections = [
    ["sum", "chart", "Resumo", s && `${sales} em vendas`, "Como a loja vendeu e o que pede atenção."],
    ["abc", "abc", "Curva ABC", s && `${_qty(nA, "item", "itens")} na classe A`, "Quais itens sustentam as vendas da loja."],
    ["grow", "grow", "Crescimento", s && (s.hasPrev ? `${s.ups.length} subindo, ${s.downs.length} caindo` : "Sem comparação ainda"), `O que mudou em reais, em comparação com ${s?.vs || "o período anterior"}.`],
    ["hours", "clock", "Horários", s && (s.peak == null ? "Sem pedidos" : `Pico às ${s.peak}h`), "Quando os pedidos chegam e quanto a cozinha demora."],
    ["pairs", "join", "Pedidos juntos", "Ideias de combo", "Itens que saem na mesma mesa."],
    ["team", "people", "Equipe e origem", s && _qty(s.team.length, "garçom", "garçons"), "Quem vendeu e por onde o pedido entrou."],
    ["gone", "ban", "Cancelados", s && _qty(s.gone.q, "item", "itens"), "O que foi cancelado, por quê e quanto custou."],
  ];
  const [, , label, , about] = sections.find((x) => x[0] === sec);
  const period = (
    <div style={{ display: "flex", gap: 8 }}>
      <PdvPick label="Período" options={[["1", "Hoje"], ["7", "7 dias"], ["30", "30 dias"]]} value={per} onChange={(v) => { setPer(v); setAll(false); }} />
      <button type="button" className="btn" aria-label="Escolher datas" onClick={() => setPick(true)} style={{ flex: "none", height: 52, minWidth: 52, padding: mobile ? 0 : "0 16px", justifyContent: "center", borderRadius: 14, fontWeight: 600, ...(custom ? { borderColor: "var(--accent-bright)" } : {}) }}><PdvIc d="cal" />{!mobile && (custom ? `${_date(per.from)} a ${_date(per.to)}` : "Escolher datas")}</button>
    </div>
  );
  const body = failed && !enough
    ? box(<><PdvNone>Não deu para carregar as vendas. Confira a internet e tente de novo.</PdvNone><div><CkBusyButton style={{ height: 46 }} onClick={() => { setAgain(again + 1); return new Promise((r) => setTimeout(r, 1500)); }}>Tentar de novo</CkBusyButton></div></>)
    : s ? <div key={sec} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: mobile ? 14 : 18 }}>{bodies[sec]()}</div>
      : <div role="status" style={{ padding: "48px 0", textAlign: "center", fontSize: 15, color: "var(--fg-3)" }}>Carregando…</div>;
  const dates = pick && <PdvDates mobile={mobile} value={custom ? per : null} onClose={() => setPick(false)} onApply={(v) => { setPer(v); setAll(false); setPick(false); }} />;

  if (mobile) return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
      <nav aria-label="Assuntos" style={{ display: "flex", gap: 8, margin: "0 -14px", padding: "0 14px", overflowX: "auto", scrollbarWidth: "none" }}>{sections.map(([id, , t]) => { const on = id === sec; return (
        <button key={id} type="button" aria-current={on ? "page" : undefined} onClick={(e) => { go(id); e.currentTarget.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" }); }} style={{ flex: "none", minHeight: 44, padding: "0 16px", border: 0, borderRadius: 99, fontFamily: "inherit", fontSize: 15, fontWeight: on ? 700 : 600, whiteSpace: "nowrap", cursor: "pointer", background: on ? "var(--accent-bright)" : "var(--bg-2)", color: on ? "var(--accent-fg)" : "var(--fg-0)" }}>{t}</button>); })}</nav>
      {period}
      {custom && <span className="tnum" style={{ ..._strong, fontSize: 15 }}>{_date(per.from)} a {_date(per.to)}</span>}
      <PdvNone>{about}</PdvNone>
      {body}{dates}
    </div>
  );
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 28 }}>
      <nav aria-label="Assuntos" style={{ flex: "0 0 250px", display: "grid", gap: 4, position: "sticky", top: 0 }}>{sections.map(([id, icon, t, now]) => { const on = id === sec; return (
        <button key={id} type="button" aria-current={on ? "page" : undefined} onClick={() => go(id)} style={{ width: "100%", display: "flex", alignItems: "center", gap: 13, minHeight: 64, padding: "8px 14px", border: 0, borderRadius: 16, fontFamily: "inherit", textAlign: "left", cursor: "pointer", background: on ? "var(--accent-bright)" : "transparent", color: on ? "var(--accent-fg)" : "var(--fg-0)" }}>
          <PdvIc d={icon} size={20} w={2} />
          <span style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}><b style={{ display: "block", fontSize: 15.5, fontWeight: on ? 700 : 600 }}>{t}</b><span className="tnum" style={{ fontSize: 13.5, color: on ? "inherit" : "var(--fg-3)" }}>{now || "Carregando…"}</span></span>
        </button>); })}</nav>
      <div style={{ flex: "999 1 560px", minWidth: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 18 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: "14px 20px" }}>
          <div style={{ flex: "1 1 240px", minWidth: 0 }}><h2 style={{ margin: 0, fontSize: 30, fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1.1, color: "var(--fg-0)" }}>{label}</h2><p style={{ margin: "5px 0 0", fontSize: 15, color: "var(--fg-3)" }}>{about}</p></div>
          {period}
        </div>
        {body}
      </div>
      {dates}
    </div>
  );
}

window.PdvSales = PdvSales;

// DRE & Fechamento — visão contábil + validação de fechamento mensal +
// comparativo anual da DRE mês a mês.
//
// Este módulo foi destacado do antigo "Financeiro & DRE" para separar a parte
// de gestão de caixa (Lançamentos + Checklist em page-finance.jsx) da parte
// contábil (DRE estruturada + auditoria de fechamento).
//
// Helpers compartilhados (fmt, monthOf, findCategory, etc.) ficam no
// page-finance.jsx e são consumidos via globais (window.*) — page-finance.jsx
// é importado antes deste arquivo em src/main.jsx.

// ---------- Helpers locais ao DRE ----------

const MONTH_LABELS_PT_DRE = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const MONTH_NAMES_PT_DRE = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

function dre_periodRange(period) {
  const [y, m] = period.split("-").map(Number);
  if (!y || !m) return null;
  const start = `${period}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const end = `${period}-${String(lastDay).padStart(2, "0")}`;
  return { start, end };
}

function isPeriodClosed(closedPeriods, period) {
  return (closedPeriods || []).some((c) => c.period === period);
}

// Auto-feed do Ajuste de estoque · entries sintéticos vindos de inventários.
// Só é gerado em modo MOCK; em DB online, vem dos inventários reais.
function buildStockAdjustEntries(period) {
  if (typeof isDbOnline === "function" && isDbOnline()) return [];
  const list = MOCK.INVENTORIES || [];
  const out = [];
  list.forEach((inv) => {
    if (inv.status !== "finalized") return;
    if ((inv.finished_at || "").slice(0, 7) !== period) return;
    const counted = (inv.items || []).filter((it) => it.counted != null);
    if (counted.length === 0) return;
    const impact = counted.reduce((s, it) => s + ((it.counted - it.expected) * (it.cost || 0)), 0);
    if (Math.abs(impact) < 0.01) return;
    out.push({
      id:    `AUTO-INV-${inv.id}`,
      cat:   "cat-29",
      desc:  `Inventário ${inv.id} · ${inv.responsible || "—"}`,
      value: -impact,
      comp:  inv.finished_at ? inv.finished_at.slice(0, 10) : null,
      paid:  inv.finished_at ? inv.finished_at.slice(0, 10) : null,
      status: "auto",
      auto:  "stock-adjust",
    });
  });
  return out;
}

// Mapeia o enum revenue_entries.source → nome da subcategoria DRE esperada.
const REVENUE_SOURCE_TO_SUB = {
  ifood:  ["Delivery", "iFood"],
  rappi:  ["Delivery", "Rappi"],
  pdv:    ["Salão", "PDV", "Balcão"],
  balcao: ["Salão", "Balcão"],
  manual: ["Delivery", "Manual"],
  outro:  [],
};

function resolveRevenueSubId(source, subcategories, revenueCats) {
  const candidates = REVENUE_SOURCE_TO_SUB[source] || [];
  const revSubs = subcategories.filter((s) => revenueCats.includes(s.category));
  for (const want of candidates) {
    const match = revSubs.find((s) => (s.name || s.label || "").toLowerCase() === want.toLowerCase());
    if (match) return match.id;
  }
  return revSubs[0]?.id || null;
}

// Pure helper · agrega entries+revenue+snapshot num único summary da DRE.
function computeDreSummary({ entries, categories, subcategories, period, stockSnapshot = { initial: 0, final: 0 }, revenueEntries = [], source = "mock" }) {
  const monthOf = window.monthOf;
  const findCategory = window.findCategory;
  const findSubcategory = window.findSubcategory;

  const byCat = {};
  categories.forEach((c) => { byCat[c.id] = { total: 0, bySub: {} }; });
  entries.forEach((e) => {
    const sub = findSubcategory(subcategories, e.cat);
    if (!sub) return;
    // Lançamentos em subs autofeed são ignorados: a linha "Ajuste de estoque"
    // é calculada abaixo como EI − EF (método contábil). Cobre o mock e os
    // lançamentos legados do trigger de inventário (lançava sobra como custo).
    if (sub.autofeed) return;
    if (!byCat[sub.category]) return;
    const cat = findCategory(categories, sub.category);
    if (cat?.kind === "revenue") return;
    byCat[sub.category].total += e.value;
    byCat[sub.category].bySub[sub.id] = (byCat[sub.category].bySub[sub.id] || 0) + e.value;
  });

  // Garante que subcategorias autofeed sempre apareçam, mesmo sem dados no período.
  subcategories.forEach((sub) => {
    if (!sub.autofeed) return;
    if (!byCat[sub.category]) return;
    if (!(sub.id in byCat[sub.category].bySub)) {
      byCat[sub.category].bySub[sub.id] = 0;
    }
  });

  // Receita
  const revBySub = {};
  const revenueCatIds = categories.filter((c) => c.kind === "revenue").map((c) => c.id);
  const revSource = source === "db" ? revenueEntries : MOCK.REVENUE_ENTRIES;
  revSource.forEach((e) => {
    if (monthOf(e.date) !== period) return;
    const subId = source === "db"
      ? resolveRevenueSubId(e.source, subcategories, revenueCatIds)
      : (e.source === "ifood" ? "cat-01" : e.source === "rappi" ? "cat-02" : "cat-03");
    if (!subId) return;
    revBySub[subId] = (revBySub[subId] || 0) + (Number(e.revenue) || 0);
  });
  const revenueTotal = Object.values(revBySub).reduce((s, v) => s + v, 0);
  const revenueCatKey = revenueCatIds[0] || "receita";
  byCat[revenueCatKey] = { total: revenueTotal, bySub: revBySub };

  // CMV real (contábil) = EI + Compras − EF.
  const dbOn = typeof isDbOnline === "function" && isDbOnline();
  const ei = dbOn ? (stockSnapshot.initial || 0) : (MOCK.STOCK_BALANCE?.initial?.value || 0);
  const ef = ei > 0
    ? (dbOn ? (stockSnapshot.final || 0) : (MOCK.STOCK_BALANCE?.final?.value || 0))
    : 0;
  const cmvCatIds = categories
    .filter((c) => c.kind === "cogs" || c.groupSlug === "cmv" || c.id === "cmv")
    .map((c) => c.id);
  // Cada sub é lida no bucket da PRÓPRIA categoria — antes lia sempre o da 1ª
  // categoria CMV, e compras de uma 2ª categoria CMV ficavam fora do CMV real.
  const comprasTotal = subcategories
    .filter((s) => cmvCatIds.includes(s.category) && !s.autofeed)
    .reduce((acc, sub) => acc + (byCat[sub.category]?.bySub?.[sub.id] || 0), 0);
  const cmvReal = ei + comprasTotal - ef;

  // Linha autofeed "Ajuste de estoque" = variação do estoque (EI − EF).
  // Com ela, o Custo de Mercadoria da tabela fecha exato com o CMV real do
  // quadro contábil: compras + (EI − EF) = EI + compras − EF.
  const stockDelta = ei > 0 ? ei - ef : 0;
  const adjustSub = subcategories.find((s) => s.autofeed && cmvCatIds.includes(s.category));
  if (adjustSub && byCat[adjustSub.category]) {
    byCat[adjustSub.category].bySub[adjustSub.id] = stockDelta;
    byCat[adjustSub.category].total += stockDelta;
  }

  const sumByKind = (kinds) => categories
    .filter((c) => kinds.includes(c.kind))
    .reduce((s, c) => s + (byCat[c.id]?.total || 0), 0);

  const receita    = byCat[revenueCatKey]?.total || 0;
  const deducoes   = sumByKind(["deduction"]);
  const receitaLiq = receita - deducoes;
  const cogs       = sumByKind(["cogs"]);
  const lucroBruto = receitaLiq - cogs;
  const opexExpense   = sumByKind(["expense"]);
  const opexFinancial = sumByKind(["financial"]);
  const opex       = opexExpense + opexFinancial;
  const lucroLiq   = lucroBruto - opex;

  return {
    byCat, revenueCatKey,
    receita, deducoes, receitaLiq, cogs, lucroBruto,
    opex, opexExpense, opexFinancial, lucroLiq,
    ei, ef, comprasTotal, cmvReal,
  };
}

// ---------- Exportar DRE (PDF via diálogo de impressão) ----------
// Monta um documento A4 standalone e abre em nova janela com window.print() —
// o usuário salva como PDF. Documento separado de propósito: o CSS de
// impressão do app (styles.css) é para cupom térmico 80mm e quebraria a DRE.
function buildDreExportHtml({ summary, categories, subcategories, periodLabel, period, entryCount, tenantName, stockSnapshot }) {
  const fmt = window.fmt;
  const fmtDate = window.fmtDate;
  const { byCat, receita, receitaLiq, lucroBruto, lucroLiq, ei, ef, comprasTotal, cmvReal } = summary;
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const pct = (v) => receita > 0 ? ((v / receita) * 100).toFixed(1) + "%" : "—";

  const sorted = [...categories].sort((a, b) => a.order - b.order);
  const above  = sorted.filter((c) => ["revenue", "deduction", "cogs"].includes(c.kind));
  const below  = sorted.filter((c) => ["expense", "financial"].includes(c.kind));

  // Mesma lógica de exibição do DreRow: sinal na frente, valor sempre absoluto.
  const catRows = (cats) => cats.map((c) => {
    const sign = c.kind === "revenue" ? "+" : "−";
    const value = byCat[c.id]?.total || 0;
    const display = sign === "−" && value > 0 ? `−${fmt(value)}` : value < 0 ? `+${fmt(-value)}` : fmt(value);
    const subRows = Object.entries(byCat[c.id]?.bySub || {})
      .filter(([, v]) => Math.abs(v) > 0.005)
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .map(([subId, val]) => {
        const sub = subcategories.find((s) => s.id === subId);
        if (!sub) return "";
        return `<tr class="sub"><td>${esc(sub.name)}</td><td class="num">${val < 0 ? "+" : ""}${fmt(Math.abs(val))}</td><td class="num">${pct(Math.abs(val))}</td></tr>`;
      }).join("");
    return `<tr class="cat"><td>${sign === "−" ? "(−) " : ""}${esc(c.name)}</td><td class="num">${display}</td><td class="num">${pct(value)}</td></tr>${subRows}`;
  }).join("");

  const totalRow = (label, value, grand) =>
    `<tr class="total${grand ? " grand" : ""}${value < 0 ? " neg" : ""}"><td>= ${label}</td><td class="num">${fmt(value)}</td><td class="num">${pct(value)}</td></tr>`;

  const now = new Date();
  const genAt = `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

  // EI/EF rotulados pelas fronteiras contábeis do mês (dia 1 / último dia), não pelo
  // snapshot_at do cron — mesma regra do DREView.
  const [_py, _pm] = String(period || "").split("-").map(Number);
  const eiDate = period ? `${period}-01` : null;
  const efDate = period ? `${period}-${String(new Date(_py, _pm, 0).getDate()).padStart(2, "0")}` : null;
  const cmvCells = ei > 0
    ? `<div><span>EI${stockSnapshot?.initialAt && eiDate ? ` · ${fmtDate(eiDate)}` : ""}</span><b>${fmt(ei)}</b></div>
       <div><span>(+) Compras</span><b>${fmt(comprasTotal)}</b></div>
       <div><span>EF${stockSnapshot?.finalAt && efDate ? ` · ${fmtDate(efDate)}` : ""}</span><b>${fmt(ef)}</b></div>`
    : `<div><span>(+) Compras · sem inventário inicial</span><b>${fmt(comprasTotal)}</b></div>`;

  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>DRE ${esc(periodLabel)}${tenantName ? ` · ${esc(tenantName)}` : ""}</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 11px/1.45 "Helvetica Neue", Helvetica, Arial, sans-serif; color: #16181c; background: #fff; }
  .toolbar { display: flex; align-items: center; gap: 12px; padding: 10px 16px; background: #f3f4f6; border-bottom: 1px solid #dfe2e6; }
  .toolbar button { font: 600 12px/1 inherit; padding: 8px 16px; border: 0; border-radius: 5px; background: #1a6d4a; color: #fff; cursor: pointer; }
  .toolbar span { font-size: 11px; color: #6a7077; }
  /* largura fixa = área útil do A4 (210 − 2×10mm) p/ a medição de altura no
     load valer também na impressão · o zoom de auto-ajuste escala a partir dela */
  main { width: 190mm; margin: 0 auto; padding: 16px 0 0; }
  h1 { font-size: 19px; margin: 0; letter-spacing: -0.01em; }
  .meta { font-size: 10.5px; color: #6a7077; margin-top: 4px; }
  .cmv { display: flex; gap: 24px; align-items: flex-end; border: 1px solid #dfe2e6; border-radius: 5px; padding: 10px 14px; margin: 16px 0 18px; }
  .cmv .formula { flex: 1; }
  .cmv .formula em { font-style: normal; font-size: 9px; color: #6a7077; text-transform: uppercase; letter-spacing: 0.06em; display: block; }
  .cmv .formula b { font-size: 11px; font-weight: 500; }
  .cmv > div:not(.formula) span { display: block; font-size: 8.5px; color: #6a7077; text-transform: uppercase; letter-spacing: 0.05em; }
  .cmv > div:not(.formula) b { font-size: 12.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .cmv .res b { color: #1a6d4a; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 8.5px; color: #6a7077; text-transform: uppercase; letter-spacing: 0.07em; font-weight: 600; padding: 6px 8px; border-bottom: 1.5px solid #16181c; }
  td { padding: 4px 8px; border-bottom: 1px solid #eceef0; vertical-align: baseline; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.cat td:first-child { font-weight: 600; }
  tr.sub td:first-child { padding-left: 26px; color: #555b62; font-size: 10.5px; }
  tr.sub td { border-bottom: 1px dotted #eceef0; color: #555b62; }
  tr.total td { font-weight: 600; background: #f5f6f7; border-bottom: 1px solid #dfe2e6; }
  tr.total.grand td { font-size: 12px; border-top: 1.5px solid #16181c; border-bottom: 0; background: #eef5f1; }
  tr.total.neg td { color: #963535; }
  tr { break-inside: avoid; }
  footer { margin-top: 12px; font-size: 9.5px; color: #9aa0a6; display: flex; justify-content: space-between; }
  @media print { .toolbar { display: none; } main { padding: 0; } }
</style>
</head>
<body>
<div class="toolbar">
  <button onclick="window.print()">Imprimir / Salvar PDF</button>
  <span>No diálogo de impressão, escolha o destino "Salvar como PDF".</span>
</div>
<main>
  <h1>DRE — Demonstração do Resultado</h1>
  <div class="meta">${tenantName ? `${esc(tenantName)} · ` : ""}Competência ${esc(periodLabel)} · ${entryCount} lançamentos · por data de competência</div>
  <div class="cmv">
    <div class="formula">
      <em>CMV real · método contábil</em>
      <b>${ei > 0 ? "Estoque inicial + Compras − Estoque final" : "Compras (sem inventário inicial)"}</b>
    </div>
    ${cmvCells}
    <div class="res"><span>= CMV real</span><b>${fmt(cmvReal)}</b></div>
  </div>
  <table>
    <thead><tr><th>Conta</th><th class="num">Valor</th><th class="num">% receita</th></tr></thead>
    <tbody>
      ${catRows(above)}
      ${totalRow("Receita líquida", receitaLiq)}
      ${totalRow("Lucro bruto", lucroBruto)}
      ${catRows(below)}
      ${totalRow("Lucro líquido", lucroLiq, true)}
    </tbody>
  </table>
  <footer><span>Gerado pelo Cloud Kitchen</span><span>${genAt}</span></footer>
</main>
<script>
// Auto-ajuste: se o conteúdo passar da altura útil do A4, encolhe via zoom
// proporcional para caber em UMA página (piso de 0.5 p/ manter legível).
window.addEventListener("load", function () {
  var main = document.querySelector("main");
  var availPx = (297 - 20) * 96 / 25.4; // altura útil do A4 (margens de 10mm) em px CSS
  var needPx = main.scrollHeight;
  if (needPx > availPx) main.style.zoom = Math.max(0.5, (availPx / needPx).toFixed(3));
  setTimeout(function () { window.print(); }, 300);
});
</script>
</body>
</html>`;
}

// Carrega DRE de todos os 12 meses de um ano (paralelo).
async function loadYearSummaries({ year, tenantId, categories, subcategories, source }) {
  const monthOf = window.monthOf;
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const dbOn = source === "db" && tenantId && typeof dbListFinanceEntries === "function";

  if (dbOn) {
    const fetches = months.map(async (period) => {
      const range = dre_periodRange(period);
      const [entriesRes, revRes, snapRes] = await Promise.all([
        dbListFinanceEntries(tenantId, period),
        dbListRevenueEntries(tenantId, range.start, range.end),
        dbGetStockValueSnapshots(tenantId, period),
      ]);
      const summary = computeDreSummary({
        entries: entriesRes?.data || [],
        revenueEntries: revRes?.data || [],
        stockSnapshot: snapRes?.data || { initial: 0, final: 0 },
        categories, subcategories, period, source: "db",
      });
      return [period, summary];
    });
    const results = await Promise.all(fetches);
    return Object.fromEntries(results);
  }

  const allEntries = MOCK.ENTRIES || [];
  const allRevenue = MOCK.REVENUE_ENTRIES || [];
  const result = {};
  months.forEach((period) => {
    const entries = allEntries.filter((e) => monthOf(e.comp) === period);
    const summary = computeDreSummary({
      entries, revenueEntries: allRevenue,
      stockSnapshot: { initial: 0, final: 0 },
      categories, subcategories, period, source: "mock",
    });
    result[period] = summary;
  });
  return result;
}

// ---------- Componente principal ----------

function Dre() {
  const fmt        = window.fmt;
  const fmtDate    = window.fmtDate;
  const findSubcategory = window.findSubcategory;
  const findCategory    = window.findCategory;
  const monthOf    = window.monthOf;
  const subsByCategory  = window.subsByCategory;
  const DRE_SUB_COLORS  = window.DRE_SUB_COLORS;

  const [tab, setTab] = useState("dre");
  const [period, setPeriod] = useState(() => window.currentPeriod());
  const periodOptions = useMemo(() => window.buildPeriodOptions(), []);
  const [entries, setEntries] = useState(MOCK.ENTRIES);
  const [categories,    setCategories]    = useState(MOCK.DRE_CATEGORIES);
  const [subcategories, setSubcategories] = useState(MOCK.DRE_SUBCATEGORIES);
  const [checklist, setChecklist] = useState(MOCK.CLOSING_CHECKLIST);
  const [revenueEntries, setRevenueEntries] = useState([]);
  const [stockSnapshot, setStockSnapshot] = useState({ initial: 0, final: 0, initialAt: null, finalAt: null });
  const [closedPeriods, setClosedPeriods] = useState([]);
  // Mês anterior · só para a coluna "vs mês anterior" da DRE.
  const [prevData, setPrevData] = useState(null);
  const [viewingSub, setViewingSub] = useState(null);
  const [editingEntry, setEditingEntry] = useState(null);
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState(null);
  const [confirmClosePeriod, setConfirmClosePeriod] = useState(null);
  const [confirmReopenPeriod, setConfirmReopenPeriod] = useState(null);
  const [showStructure, setShowStructure] = useState(false);
  const [exporting, setExporting] = useState(false);

  const dbStatus = useDbStatus?.() || { isOnline: false, state: "offline" };
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState("mock");
  const [pageLoading, setPageLoading] = useState(true);

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setPageLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext?.();
        const tid = ctx?.tenant?.id;
        if (cancelled || !tid) return;
        setTenantId(tid);
        const [yy, mm] = period.split("-").map(Number);
        const rangeStart = `${period}-01`;
        const rangeEnd = `${period}-${String(new Date(yy, mm, 0).getDate()).padStart(2, "0")}`;

        const [catsRes, subsRes, entriesRes, checkRes, snapRes, revRes, closedRes] = await Promise.all([
          dbListDreCategories?.(tid) || { data: null },
          dbListDreSubcategories?.(tid) || { data: null },
          dbListFinanceEntries?.(tid, period) || { data: null },
          dbListClosingChecklist?.(tid, period) || { data: null },
          dbGetStockValueSnapshots?.(tid, period) || { data: null },
          dbListRevenueEntries?.(tid, rangeStart, rangeEnd) || { data: null },
          dbListClosedPeriods?.(tid) || { data: null },
        ]);
        if (cancelled) return;
        if (catsRes.data) { setCategories(catsRes.data); setSource("db"); }
        if (subsRes.data) setSubcategories(subsRes.data);
        if (entriesRes.data) setEntries(entriesRes.data);
        if (checkRes.data) setChecklist(checkRes.data);
        if (snapRes.data) setStockSnapshot(snapRes.data);
        if (revRes.data)  setRevenueEntries(revRes.data);
        if (closedRes.data) setClosedPeriods(closedRes.data);

        // Mês anterior (comparação) · carregado depois para não atrasar a tela.
        const pd = new Date(yy, mm - 2, 1);
        const prevP = `${pd.getFullYear()}-${String(pd.getMonth() + 1).padStart(2, "0")}`;
        const prevEnd = `${prevP}-${String(new Date(pd.getFullYear(), pd.getMonth() + 1, 0).getDate()).padStart(2, "0")}`;
        setPrevData(null);
        Promise.all([
          dbListFinanceEntries?.(tid, prevP) || { data: null },
          dbGetStockValueSnapshots?.(tid, prevP) || { data: null },
          dbListRevenueEntries?.(tid, `${prevP}-01`, prevEnd) || { data: null },
        ]).then(([pe, ps, pr]) => {
          if (cancelled) return;
          setPrevData({ period: prevP, entries: pe.data || [], stockSnapshot: ps.data || { initial: 0, final: 0 }, revenueEntries: pr.data || [] });
        });
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline, period]);

  // Auto-feed do ajuste de estoque (só em mock)
  const autoEntries = useMemo(() => buildStockAdjustEntries(period), [period]);
  const allEntries  = useMemo(() => [...entries, ...autoEntries], [entries, autoEntries]);
  const inPeriod    = useMemo(() =>
    allEntries.filter((e) => monthOf(e.comp) === period),
  [allEntries, period, monthOf]);

  // Status do checklist derivado por competência (mesma regra do Financeiro).
  const checklistForPeriod = useMemo(() => {
    const visible = checklist.filter((c) => !c.startPeriod || c.startPeriod <= period);
    return visible.map((c) => {
      const linked = inPeriod.filter((e) => e.checklistItemId === c.id);
      if (linked.length > 0) {
        const total = linked.reduce((s, e) => s + (Number(e.value) || 0), 0);
        return { ...c, status: "filled", actual: total, entryIds: linked.map((e) => e.id) };
      }
      if (c.status === "filled" && (!c.entryIds || c.entryIds.length === 0)) {
        const fallback = c.expected > 0 ? "estimated" : "pending";
        return { ...c, status: fallback, actual: null, entryIds: [] };
      }
      return c;
    });
  }, [checklist, inPeriod, period]);

  // CRUD de lançamentos (necessário pra editar a partir do SubEntriesModal)
  const updateEntry = async (id, patch) => {
    if (dbStatus.isOnline && tenantId && typeof dbUpdateFinanceEntry === "function") {
      const { error } = await dbUpdateFinanceEntry(id, patch);
      if (error) {
        window.showToast?.(`Erro ao atualizar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return false;
      }
      const refreshed = await dbListFinanceEntries?.(tenantId, period);
      if (refreshed?.data) setEntries(refreshed.data);
      setEditingEntry(null);
      window.toastSavedEntry("Lançamento atualizado", patch.comp, period);
      return true;
    }
    setEntries(entries.map((x) => x.id === id ? { ...x, ...patch } : x));
    setEditingEntry(null);
    window.showToast?.("Lançamento atualizado (offline)", { tone: "warn" });
    return true;
  };

  const deleteEntry = async (id) => {
    if (dbStatus.isOnline && tenantId && typeof dbDeleteFinanceEntry === "function") {
      const { error } = await dbDeleteFinanceEntry(id);
      if (error) {
        window.showToast?.(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
        return false;
      }
      const refreshed = await dbListFinanceEntries?.(tenantId, period);
      if (refreshed?.data) setEntries(refreshed.data);
      setConfirmDeleteEntry(null);
      setEditingEntry(null);
      window.showToast?.("Lançamento excluído", { tone: "warn" });
      return true;
    }
    setEntries(entries.filter((x) => x.id !== id));
    setConfirmDeleteEntry(null);
    setEditingEntry(null);
    window.showToast?.("Lançamento excluído (offline)", { tone: "warn" });
    return true;
  };

  // Fechamento mensal
  const closePeriod = async (p) => {
    if (dbStatus.isOnline && tenantId && typeof dbClosePeriod === "function") {
      const { data, error } = await dbClosePeriod(tenantId, p);
      if (error) {
        window.showToast?.(`Erro ao fechar mês: ${error.message}`, { tone: "crit", ttl: 4500 });
        return false;
      }
      const refreshed = await dbListClosedPeriods?.(tenantId);
      if (refreshed?.data) setClosedPeriods(refreshed.data);
      else if (data)       setClosedPeriods([data, ...closedPeriods]);
      setConfirmClosePeriod(null);
      window.showToast?.(`Mês ${p.replace("-", "/")} fechado`, { tone: "ok" });
      return true;
    }
    setClosedPeriods([{ period: p, closed_at: new Date().toISOString(), closed_by: null, notes: null }, ...closedPeriods]);
    setConfirmClosePeriod(null);
    window.showToast?.(`Mês ${p.replace("-", "/")} fechado (offline)`, { tone: "warn" });
    return true;
  };

  const reopenPeriod = async (p) => {
    if (dbStatus.isOnline && tenantId && typeof dbReopenPeriod === "function") {
      const { error } = await dbReopenPeriod(tenantId, p);
      if (error) {
        window.showToast?.(`Erro ao reabrir mês: ${error.message}`, { tone: "crit", ttl: 4500 });
        return false;
      }
      const refreshed = await dbListClosedPeriods?.(tenantId);
      if (refreshed?.data) setClosedPeriods(refreshed.data);
      setConfirmReopenPeriod(null);
      window.showToast?.(`Mês ${p.replace("-", "/")} reaberto`, { tone: "warn" });
      return true;
    }
    setClosedPeriods(closedPeriods.filter((c) => c.period !== p));
    setConfirmReopenPeriod(null);
    window.showToast?.(`Mês ${p.replace("-", "/")} reaberto (offline)`, { tone: "warn" });
    return true;
  };

  // CRUD da estrutura DRE
  // Caminho DB (online) persiste em dre_categories/dre_subcategories e refaz
  // a lista a partir do Supabase pra manter o front em sync com o mapping
  // (group→kind/groupSlug/order) feito em dbListDre*. Caminho mock mantém o
  // comportamento antigo só em memória.
  const dbOn = dbStatus.isOnline && !!tenantId;
  const refreshCategories = async () => {
    if (!tenantId) return;
    const { data } = await dbListDreCategories(tenantId);
    if (data) setCategories(data);
  };
  const refreshSubcategories = async () => {
    if (!tenantId) return;
    const { data } = await dbListDreSubcategories(tenantId);
    if (data) setSubcategories(data);
  };

  const createCategory = async (data) => {
    if (dbOn && typeof dbInsertDreCategory === "function") {
      const order = categories.length > 0 ? Math.max(...categories.map((c) => c.order || 0)) + 1 : 1;
      const { error } = await dbInsertDreCategory(tenantId, { name: data.name, kind: data.kind, sort_order: order });
      if (error) { window.showToast(`Erro ao criar categoria: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshCategories();
      window.showToast(`Categoria "${data.name}" criada`, { tone: "ok" });
      return;
    }
    const slug = String(data.name || "")
      .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const id = `usr-${slug}-${Date.now().toString(36).slice(-4)}`;
    const order = categories.length > 0 ? Math.max(...categories.map((c) => c.order)) + 1 : 1;
    setCategories([...categories, { id, name: data.name.trim(), kind: data.kind, order, locked: false }]);
    window.showToast(`Categoria "${data.name}" criada (offline)`, { tone: "warn" });
  };
  const renameCategory = async (id, newName) => {
    if (dbOn && typeof dbUpdateDreCategory === "function") {
      const { error } = await dbUpdateDreCategory(id, { name: newName });
      if (error) { window.showToast(`Erro ao renomear: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshCategories();
      return;
    }
    setCategories(categories.map((c) => c.id === id ? { ...c, name: newName.trim() } : c));
  };
  const deleteCategory = async (id) => {
    const cat = categories.find((c) => c.id === id);
    if (!cat || cat.locked) return;
    const subsCount = subcategories.filter((s) => s.category === id).length;
    if (subsCount > 0) {
      window.showToast(`Mova as ${subsCount} subcategoria(s) antes de excluir`, { tone: "warn", ttl: 4500 });
      return;
    }
    if (dbOn && typeof dbDeleteDreCategory === "function") {
      const { error } = await dbDeleteDreCategory(id);
      if (error) { window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshCategories();
      window.showToast(`Categoria "${cat.name}" excluída`, { tone: "warn" });
      return;
    }
    setCategories(categories.filter((c) => c.id !== id));
    window.showToast(`Categoria "${cat.name}" excluída (offline)`, { tone: "warn" });
  };
  const moveCategory = async (id, dir) => {
    const sorted = [...categories].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
    const idx = sorted.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const target = dir === "up" ? idx - 1 : idx + 1;
    if (target < 0 || target >= sorted.length) return;
    const a = sorted[idx], b = sorted[target];
    if (dbOn && typeof dbUpdateDreCategory === "function") {
      const [resA, resB] = await Promise.all([
        dbUpdateDreCategory(a.id, { sort_order: b.order ?? 99 }),
        dbUpdateDreCategory(b.id, { sort_order: a.order ?? 99 }),
      ]);
      if (resA.error || resB.error) {
        window.showToast(`Erro ao reordenar: ${(resA.error || resB.error).message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      await refreshCategories();
      return;
    }
    const next = [...categories];
    const ai = next.findIndex((c) => c.id === a.id);
    const bi = next.findIndex((c) => c.id === b.id);
    [next[ai].order, next[bi].order] = [next[bi].order, next[ai].order];
    setCategories(next);
  };
  const createSubcategory = async (data) => {
    const color = data.color || DRE_SUB_COLORS[(subcategories.length) % DRE_SUB_COLORS.length];
    if (dbOn && typeof dbInsertDreSubcategory === "function") {
      const siblings = subcategories.filter((s) => s.category === data.category);
      const order = siblings.length > 0 ? Math.max(...siblings.map((s) => s.order || 0)) + 1 : 1;
      const { error } = await dbInsertDreSubcategory(tenantId, {
        categoryId: data.category, name: data.name, color, sort_order: order,
      });
      if (error) { window.showToast(`Erro ao criar subcategoria: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshSubcategories();
      window.showToast(`Subcategoria "${data.name}" criada`, { tone: "ok" });
      return;
    }
    const slug = String(data.name || "")
      .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const id = `usr-sub-${slug}-${Date.now().toString(36).slice(-4)}`;
    setSubcategories([...subcategories, { id, name: data.name.trim(), category: data.category, color, locked: false }]);
    window.showToast(`Subcategoria "${data.name}" criada (offline)`, { tone: "warn" });
  };
  const renameSubcategory = async (id, newName) => {
    if (dbOn && typeof dbUpdateDreSubcategory === "function") {
      const { error } = await dbUpdateDreSubcategory(id, { name: newName });
      if (error) { window.showToast(`Erro ao renomear: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshSubcategories();
      return;
    }
    setSubcategories(subcategories.map((s) => s.id === id ? { ...s, name: newName.trim() } : s));
  };
  const recolorSubcategory = async (id, color) => {
    if (dbOn && typeof dbUpdateDreSubcategory === "function") {
      const { error } = await dbUpdateDreSubcategory(id, { color });
      if (error) { window.showToast(`Erro ao trocar cor: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshSubcategories();
      return;
    }
    setSubcategories(subcategories.map((s) => s.id === id ? { ...s, color } : s));
  };
  const deleteSubcategory = async (id) => {
    const sub = subcategories.find((s) => s.id === id);
    if (!sub || sub.locked) return;
    const usage = entries.filter((e) => e.cat === id).length;
    if (usage > 0) {
      window.showToast(`Há ${usage} lançamento(s) nessa subcategoria · migre antes`, { tone: "warn", ttl: 4500 });
      return;
    }
    if (dbOn && typeof dbDeleteDreSubcategory === "function") {
      const { error } = await dbDeleteDreSubcategory(id);
      if (error) { window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refreshSubcategories();
      window.showToast(`Subcategoria "${sub.name}" excluída`, { tone: "warn" });
      return;
    }
    setSubcategories(subcategories.filter((s) => s.id !== id));
    window.showToast(`Subcategoria "${sub.name}" excluída (offline)`, { tone: "warn" });
  };

  const exportDre = () => {
    if (exporting) return;
    setExporting(true);
    try {
      const summary = computeDreSummary({ entries: inPeriod, categories, subcategories, period, stockSnapshot, revenueEntries, source });
      const periodLabel = periodOptions.find((o) => o.value === period)?.label || period.replace("-", "/");
      const tenantName = (typeof getSession === "function" && getSession()?.tenantName) || null;
      const html = buildDreExportHtml({
        summary, categories, subcategories, periodLabel, period,
        entryCount: inPeriod.length, tenantName, stockSnapshot,
      });
      const w = window.open("", "_blank");
      if (!w) {
        window.showToast("Pop-up bloqueado pelo navegador · permita pop-ups para exportar", { tone: "warn", ttl: 4500 });
        return;
      }
      w.document.open();
      w.document.write(html);
      w.document.close();
    } finally {
      // janela de impressão já aberta · solta o guard depois de um respiro
      setTimeout(() => setExporting(false), 800);
    }
  };

  if (pageLoading) return <PageLoading label="Carregando DRE…" variant="table" />;

  const ConfirmDialog = window.ConfirmDialog;
  const EntryDraft    = window.EntryDraft;

  const required  = checklistForPeriod.filter((c) => c.required);
  const pendReq   = required.filter((c) => c.status !== "filled");
  const jaFechado = isPeriodClosed(closedPeriods, period);
  const pLabel    = periodOptions.find((o) => o.value === period)?.label || period.replace("-", "/");
  const prevSummary = prevData && prevData.period !== period
    ? computeDreSummary({ entries: prevData.entries.filter((e) => monthOf(e.comp) === prevData.period), categories, subcategories, period: prevData.period, stockSnapshot: prevData.stockSnapshot, revenueEntries: prevData.revenueEntries, source })
    : null;

  return (
    <div style={{ height: "100%", overflow: "auto" }}>
      <CkPageHead
        eyebrow={`${pLabel} · ${jaFechado ? "mês fechado" : required.length ? `fechamento: ${required.length - pendReq.length} de ${required.length} impeditivos` : "sem impeditivos no checklist"}`}
        title="DRE & Fechamento"
        actions={<>
          <select className="select" aria-label="Competência" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ height: 38, borderRadius: 10, fontSize: 13 }}>
            {periodOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {tab === "fechamento" && (jaFechado ? (
            <button className="btn" onClick={() => setConfirmReopenPeriod({ period })} style={{ height: 38, borderRadius: 10, color: "var(--warn)" }}>
              <I.Edit size={13} />Reabrir {pLabel.split(/[\/ ]/)[0].toLowerCase()}
            </button>
          ) : (
            <button className="btn" data-variant="primary" onClick={() => setConfirmClosePeriod({ period })} disabled={pendReq.length > 0}
                    title={pendReq.length ? `Resolva ${pendReq.length} impeditivo(s) antes de fechar` : undefined} style={{ height: 38, borderRadius: 10 }}>
              <I.Lock size={13} />Fechar {pLabel.split(/[\/ ]/)[0].toLowerCase()}
            </button>
          ))}
          {tab === "dre" && (
            <>
              <button className="btn" onClick={() => setShowStructure(true)} style={{ height: 38, borderRadius: 10 }}>
                <I.Edit size={13} />Editar estrutura
              </button>
              <button className="btn" onClick={exportDre} disabled={exporting} style={{ height: 38, borderRadius: 10 }}>
                <I.ArrowDown size={13} />{exporting ? "Carregando…" : "Exportar PDF"}
              </button>
            </>
          )}
        </>}
      />
      <CkTabs value={tab} onChange={setTab} tabs={[
        { id: "dre", label: "DRE" },
        { id: "fechamento", label: jaFechado ? "Fechamento · fechado" : "Fechamento", count: !jaFechado && pendReq.length ? pendReq.length : undefined, tone: "crit" },
      ]} />

      <div>
        {tab === "dre" && (
          <DREView entries={inPeriod} categories={categories} subcategories={subcategories}
                   period={period} stockSnapshot={stockSnapshot} revenueEntries={revenueEntries}
                   source={source} onViewSub={setViewingSub}
                   prevSummary={prevSummary} prevLabel={prevData ? (periodOptions.find((o) => o.value === prevData.period)?.label || prevData.period) : null}
                   closing={{ required, pendReq, jaFechado, label: pLabel,
                     onClose: () => setConfirmClosePeriod({ period }),
                     onReopen: () => setConfirmReopenPeriod({ period }),
                     onGoClosing: () => setTab("fechamento") }} />
        )}
        {tab === "fechamento" && (
          <ClosingView
            period={period}
            categories={categories}
            subcategories={subcategories}
            checklistForPeriod={checklistForPeriod}
            closedPeriods={closedPeriods}
            tenantId={tenantId}
            source={source}
            entries={entries}
            revenueEntries={revenueEntries}
            stockSnapshot={stockSnapshot}
            onGoToChecklist={() => { window.location.hash = "#/financeiro"; }}
            onRequestReopen={(p) => setConfirmReopenPeriod({ period: p })}
            onSelectPeriod={setPeriod}
          />
        )}
      </div>

      {viewingSub && (
        <SubEntriesModal
          sub={viewingSub}
          categories={categories}
          subcategories={subcategories}
          entries={inPeriod}
          period={period}
          onClose={() => setViewingSub(null)}
          onEdit={(entry) => { setViewingSub(null); setEditingEntry(entry); }}
          onDelete={(entry) => setConfirmDeleteEntry(entry)}
        />
      )}
      {editingEntry && EntryDraft && (
        <EntryDraft
          categories={categories}
          subcategories={subcategories}
          initial={editingEntry}
          period={period}
          onClose={() => setEditingEntry(null)}
          onSave={(draft) => updateEntry(editingEntry.id, draft)}
          onDelete={() => setConfirmDeleteEntry(editingEntry)}
        />
      )}
      {confirmDeleteEntry && ConfirmDialog && (
        <ConfirmDialog
          open={!!confirmDeleteEntry}
          tone="danger"
          title="Excluir lançamento?"
          message={
            <>
              Esta ação remove <strong style={{ color: "var(--fg-0)" }}>{confirmDeleteEntry.desc || "este lançamento"}</strong>
              {Number(confirmDeleteEntry.value) > 0 && <> no valor de <strong style={{ color: "var(--fg-0)" }}>{fmt(confirmDeleteEntry.value)}</strong></>}
              . A exclusão não pode ser desfeita.
            </>
          }
          confirmLabel="Excluir"
          cancelLabel="Cancelar"
          onCancel={() => setConfirmDeleteEntry(null)}
          onConfirm={() => deleteEntry(confirmDeleteEntry.id)}
        />
      )}
      {confirmClosePeriod && ConfirmDialog && (
        <ConfirmDialog
          open={!!confirmClosePeriod}
          tone="ok"
          title={`Fechar mês ${confirmClosePeriod.period.replace("-", "/")}?`}
          message={
            <>
              Esta ação registra o mês como <strong style={{ color: "var(--fg-0)" }}>formalmente fechado</strong>. Lançamentos posteriores ainda podem ser feitos, mas o mês fica marcado como conferido na auditoria.
              {" "}Você pode reabrir o mês depois.
            </>
          }
          confirmLabel="Fechar mês"
          cancelLabel="Cancelar"
          onCancel={() => setConfirmClosePeriod(null)}
          onConfirm={() => closePeriod(confirmClosePeriod.period)}
        />
      )}
      {confirmReopenPeriod && ConfirmDialog && (
        <ConfirmDialog
          open={!!confirmReopenPeriod}
          tone="warn"
          title={`Reabrir mês ${confirmReopenPeriod.period.replace("-", "/")}?`}
          message={
            <>
              O mês deixa de constar como fechado. Use quando precisar corrigir lançamentos retroativos. A ação fica registrada na auditoria.
            </>
          }
          confirmLabel="Reabrir mês"
          cancelLabel="Cancelar"
          onCancel={() => setConfirmReopenPeriod(null)}
          onConfirm={() => reopenPeriod(confirmReopenPeriod.period)}
        />
      )}
      {showStructure && (
        <CategoryStructureModal
          categories={categories}
          subcategories={subcategories}
          entries={entries}
          onClose={() => setShowStructure(false)}
          handlers={{
            createCategory, renameCategory, deleteCategory, moveCategory,
            createSubcategory, renameSubcategory, recolorSubcategory, deleteSubcategory,
          }}
        />
      )}
    </div>
  );
}

// ---------- DRE ----------
function DREView({ entries, categories, subcategories, period, stockSnapshot = { initial: 0, final: 0 }, revenueEntries = [], source = "mock", onViewSub, prevSummary = null, prevLabel = null, closing = null }) {
  const fmt = window.fmt;
  const fmtDate = window.fmtDate;
  const summary = computeDreSummary({ entries, categories, subcategories, period, stockSnapshot, revenueEntries, source });
  const { byCat, receita, receitaLiq, lucroBruto, lucroLiq, ei, ef, comprasTotal, cmvReal } = summary;
  const pv = prevSummary;

  const pct = (v) => receita > 0 ? ((v / receita) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%" : "—";

  const sorted = [...categories].sort((a, b) => a.order - b.order);
  const aboveLucroBruto  = sorted.filter((c) => ["revenue", "deduction", "cogs"].includes(c.kind));
  const belowLucroBruto  = sorted.filter((c) => ["expense", "financial"].includes(c.kind));

  // EI/EF são fronteiras contábeis do mês: EI = abertura do dia 1, EF = fechamento do
  // último dia. O snapshot_at grava o horário do cron (dia 2 na virada, dia 1 do mês
  // seguinte às 23:59 SP), então rotulamos pelas datas de fronteira, não pelo snapshot_at.
  const [_py, _pm] = period.split("-").map(Number);
  const eiDate = `${period}-01`;
  const efDate = `${period}-${String(new Date(_py, _pm, 0).getDate()).padStart(2, "0")}`;

  // Visão gerencial da central de distribuição (decisão do PRD §12.4): total
  // repassado à rede no mês. Fonte: lançamentos automáticos na subcategoria
  // "Repasses à rede (−)" (valores negativos — aqui exibidos em absoluto).
  // Só aparece quando há repasses, então não polui a DRE de tenants comuns.
  const repassesSub = subcategories.find((s) => (s.name || s.label || "") === "Repasses à rede (−)");
  const repassesMes = repassesSub
    ? Math.abs(entries.filter((e) => e.cat === repassesSub.id)
        .reduce((s, e) => s + (Number(e.value) || 0), 0))
    : 0;

  const prevShort = prevLabel ? prevLabel.split(" ")[0].slice(0, 3).toLowerCase() : "ant.";
  const th = { fontSize: 12, color: "var(--fg-3)", fontWeight: 400, textAlign: "right", padding: "8px 16px", background: "transparent", textTransform: "none", letterSpacing: 0, fontFamily: "inherit" };

  return (
    <div className="rv-grid-2" style={{ padding: "20px 32px 28px", display: "grid", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,1fr)", gap: 16, alignItems: "start" }}>
      <CkCard flush title={`DRE · ${period.replace("-", "/")}`}
        sub={`Competência · ${entries.length} lançamentos${pv ? ` · comparado a ${prevLabel}` : ""} · clique numa linha para abrir`}>
        <table className="table dre-table" style={{ borderTop: "1px solid var(--line)" }}>
          <thead>
            <tr>
              <th style={{ ...th, textAlign: "left", width: "48%" }}>Linha</th>
              <th style={th}>Valor</th>
              <th style={th}>% receita</th>
              <th style={th}>vs {prevShort}</th>
            </tr>
          </thead>
          <tbody>
            {aboveLucroBruto.map((c) => {
              const sign = c.kind === "revenue" ? "+" : "−";
              const note = c.kind === "revenue"
                ? "vem de Faturamento"
                : c.id === "cmv"
                  ? "compras + ajuste de estoque automático"
                  : null;
              return (
                <DreRow key={c.id}
                  label={`${sign === "−" ? "(−) " : ""}${c.name}`}
                  value={byCat[c.id]?.total || 0}
                  prev={pv ? (pv.byCat[c.id]?.total || 0) : null}
                  cost={c.kind !== "revenue"}
                  pct={pct(byCat[c.id]?.total || 0)}
                  sign={sign}
                  strong={c.kind === "revenue"}
                  byCat={byCat[c.id]?.bySub || {}}
                  subcategories={subcategories}
                  note={note}
                  onViewSub={c.kind === "revenue" ? null : onViewSub}
                />
              );
            })}
            <DreSub label="= Receita líquida" value={receitaLiq} prev={pv?.receitaLiq} pct={pct(receitaLiq)} />
            <DreSub label="= Lucro bruto" value={lucroBruto} prev={pv?.lucroBruto} pct={pct(lucroBruto)} tone={lucroBruto > 0 ? "ok" : "crit"} />

            {belowLucroBruto.map((c) => (
              <DreRow key={c.id}
                label={`(−) ${c.name}`}
                value={byCat[c.id]?.total || 0}
                prev={pv ? (pv.byCat[c.id]?.total || 0) : null}
                cost
                pct={pct(byCat[c.id]?.total || 0)}
                sign="−"
                byCat={byCat[c.id]?.bySub || {}}
                subcategories={subcategories}
                onViewSub={onViewSub}
              />
            ))}

            <DreSub label="= Lucro líquido" value={lucroLiq} prev={pv?.lucroLiq} pct={pct(lucroLiq)} tone={lucroLiq > 0 ? "ok" : "crit"} bold />
          </tbody>
        </table>
        <div style={{ padding: "10px 16px", borderTop: "1px solid var(--line-soft)", fontSize: 12, color: "var(--fg-3)" }}>
          EF projetado até o inventário do mês ser finalizado em Estoque › Inventário.
        </div>
      </CkCard>

      <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
        {closing && <DreClosingCard closing={closing} />}

        <CkCard bodyStyle={{ padding: "16px 20px", gap: 4 }}>
          <h2 style={{ margin: 0, fontSize: 12.5, fontWeight: 500, color: "var(--fg-3)" }}>Lucro líquido · {period.replace("-", "/")}</h2>
          <span style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
            <span className="tnum" style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.03em", color: lucroLiq >= 0 ? "var(--fg-0)" : "var(--crit)" }}>{fmt(lucroLiq)}</span>
            {receita > 0 && <span className="tnum" style={{ fontSize: 13, fontWeight: 600, color: lucroLiq >= 0 ? "var(--ok)" : "var(--crit)" }}>{pct(lucroLiq)} da receita</span>}
          </span>
          {pv && <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{prevLabel}: {fmt(pv.lucroLiq)}</span>}
        </CkCard>

        <CkCard title="CMV real · método contábil" sub={ei > 0 ? "Estoque inicial + compras − estoque final" : "Compras (sem inventário inicial)"} bodyStyle={{ gap: 8, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "var(--fg-2)" }}>EI{stockSnapshot.initialAt ? ` · ${fmtDate(eiDate)}` : ""}</span><span className="tnum">{fmt(ei)}</span></div>
          <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "var(--fg-2)" }}>(+) Compras</span><span className="tnum">{fmt(comprasTotal)}</span></div>
          {ei > 0 && <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "var(--fg-2)" }}>(−) EF{stockSnapshot.finalAt ? ` · ${fmtDate(efDate)}` : ""}</span><span className="tnum">{fmt(ef)}</span></div>}
          <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 8, borderTop: "1px solid var(--line)" }}>
            <strong style={{ fontWeight: 600 }}>= CMV real</strong>
            <span className="tnum" style={{ fontWeight: 600 }}>{fmt(cmvReal)}{receita ? <span style={{ color: "var(--fg-3)", fontWeight: 400 }}> · {pct(cmvReal)}</span> : null}</span>
          </div>
        </CkCard>

        {repassesMes > 0 && (
          <CkCard title="Repasses à rede no mês" sub="Valor repassado (a custo) às unidades. Já abatido das compras: o CMV real mede só o consumo próprio.">
            <span className="tnum" style={{ fontSize: 20, fontWeight: 600 }}>{fmt(repassesMes)}</span>
          </CkCard>
        )}
      </div>
    </div>
  );
}

// Cartão lateral · impeditivos do fechamento (itens obrigatórios das contas do mês).
function DreClosingCard({ closing }) {
  const { required, pendReq, jaFechado, label, onClose, onReopen, onGoClosing } = closing;
  const done = required.length - pendReq.length;
  const w = required.length ? done / required.length * 100 : 100;
  const list = [...pendReq, ...required.filter((c) => c.status === "filled")].slice(0, 6);
  const [busy, setBusy] = useState(false);
  const act = (fn) => { if (busy) return; setBusy(true); try { fn(); } finally { setTimeout(() => setBusy(false), 600); } };
  return (
    <CkCard title={`Fechamento · ${label}`} right={<span className="tnum" style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg-2)", flexShrink: 0 }}>{jaFechado ? "fechado" : `${done} de ${required.length}`}</span>} bodyStyle={{ gap: 12 }}>
      <span style={{ height: 8, background: "var(--bg-3)", borderRadius: 4, overflow: "hidden" }}>
        <span style={{ display: "block", height: "100%", width: `${jaFechado ? 100 : w}%`, background: "var(--ok)", borderRadius: 4 }} />
      </span>
      {required.length === 0 && <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Nenhuma conta obrigatória no checklist deste mês.</span>}
      <div>
        {list.map((c) => {
          const on = c.status === "filled";
          return (
            <div key={c.id} style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "8px 2px" }}>
              <span aria-hidden="true" style={{ flex: "none", marginTop: 1, width: 20, height: 20, borderRadius: 6, border: `1.5px solid ${on ? "var(--ok)" : "var(--line-strong)"}`, background: on ? "var(--ok)" : "transparent", display: "grid", placeItems: "center", color: "#fff" }}>
                {on && <I.Check size={12} />}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 13.5, fontWeight: 500, color: on ? "var(--fg-2)" : "var(--fg-0)" }}>{c.label}</span>
                <span style={{ fontSize: 12, color: "var(--fg-3)" }}>{on ? `lançado · ${window.fmt(c.actual || 0)}` : c.due ? `vence dia ${c.due}` : "sem lançamento"}</span>
              </span>
            </div>
          );
        })}
        {required.length > list.length && (
          <button type="button" onClick={onGoClosing} style={{ background: "none", border: 0, padding: "4px 2px", fontSize: 12.5, color: "var(--accent-bright)", cursor: "pointer", fontFamily: "inherit" }}>
            Ver todos os {required.length} itens
          </button>
        )}
      </div>
      {jaFechado ? (
        <button className="btn" onClick={() => act(onReopen)} disabled={busy} style={{ height: 40, borderRadius: 10, justifyContent: "center", color: "var(--warn)" }}>
          {busy ? "Carregando…" : "Reabrir mês"}
        </button>
      ) : (
        <button className="btn" data-variant="primary" onClick={() => act(pendReq.length ? onGoClosing : onClose)} disabled={busy} style={{ height: 40, borderRadius: 10, justifyContent: "center" }}>
          {busy ? "Carregando…" : pendReq.length ? `Faltam ${pendReq.length} para fechar` : `Fechar ${label.split(" ")[0].toLowerCase()}`}
        </button>
      )}
      <p style={{ margin: 0, fontSize: 12, color: "var(--fg-3)" }}>Fechar marca o mês como conferido. Dá para reabrir depois para corrigir lançamentos.</p>
    </CkCard>
  );
}

// Coluna "vs mês anterior" · variação do valor; custo que sobe é ruim.
function DreDelta({ value, prev, cost }) {
  if (prev == null) return <span style={{ color: "var(--fg-4)" }}>—</span>;
  const a = Math.abs(value), b = Math.abs(prev);
  if (b < 0.005) return <span style={{ color: "var(--fg-4)" }}>{a < 0.005 ? "—" : "novo"}</span>;
  // Custo compara em módulo; resultado (pode ser negativo) compara com sinal.
  const d = cost ? (a / b - 1) * 100 : (value - prev) / b * 100;
  const good = cost ? d <= 0 : d >= 0;
  const c = Math.abs(d) < 0.5 ? "var(--fg-3)" : good ? "var(--ok)" : "var(--crit)";
  return <span style={{ fontSize: 12.5, fontWeight: 500, color: c }}>{ckDeltaText(d)}</span>;
}

function DreStat({ label, value, accent, sub }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <span style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--fg-3)", letterSpacing: "0.06em", textTransform: "uppercase" }}>{label}</span>
      <span className="mono" style={{ fontSize: 18, fontWeight: 500, color: accent ? "var(--accent-bright)" : "var(--fg-0)", letterSpacing: "-0.018em" }}>{value}</span>
      {sub && <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)" }}>{sub}</span>}
    </div>
  );
}

function DreRow({ label, value, prev, cost, pct, sign, byCat, subcategories, strong, faded, note, onViewSub }) {
  const fmt = window.fmt;
  const [open, setOpen] = useState(false);
  const subs = byCat ? Object.entries(byCat).filter(([id, v]) => {
    if (Math.abs(v) > 0.001) return true;
    const sub = subcategories?.find((s) => s.id === id);
    return !!sub?.autofeed;
  }) : [];
  const hasDetail = subs.length > 0;
  const display = sign === "−" && value > 0 ? `−${fmt(value)}` : value < 0 ? `+${fmt(-value)}` : fmt(value);
  return (
    <>
      <tr style={{ cursor: hasDetail ? "pointer" : "default", opacity: faded ? 0.65 : 1 }} onClick={() => hasDetail && setOpen(!open)}>
        <td>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, color: strong ? "var(--fg-0)" : "var(--fg-1)", fontWeight: strong ? 500 : 400 }}>
            {hasDetail && <I.Chevron size={11} style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform 120ms", color: "var(--fg-3)" }} />}
            {!hasDetail && <span style={{ width: 11 }} />}
            {label}
            {note && <span style={{ fontSize: 11.5, color: "var(--fg-3)", marginLeft: 6 }}>{note}</span>}
          </span>
        </td>
        <td className="num">{display}</td>
        <td className="num" style={{ color: "var(--fg-3)" }}>{pct}</td>
        <td className="num"><DreDelta value={value} prev={prev} cost={cost} /></td>
      </tr>
      {open && subs.map(([subId, val]) => {
        const sub = subcategories.find((s) => s.id === subId);
        if (!sub) return null;
        const total = value || 1;
        const sharePct = total !== 0 ? (val / total) * 100 : 0;
        const canView = !!onViewSub && !sub.autofeed;
        return (
          <tr key={subId} style={{ background: "var(--bg-2)", cursor: canView ? "pointer" : "default" }}
              onClick={() => canView && onViewSub(sub)}
              title={canView ? "Ver e editar lançamentos desta subcategoria" : undefined}>
            <td style={{ paddingLeft: 36 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--fg-1)" }}>
                <span style={{ width: 4, height: 4, borderRadius: 50, background: sub.color }} />
                {sub.name}
                {sub.autofeed && (
                  <span style={{
                    fontFamily: "var(--mono)", fontSize: 9, color: "var(--accent-bright)",
                    letterSpacing: "0.06em", textTransform: "uppercase", padding: "1px 6px",
                    background: "var(--accent-soft)", border: "1px solid var(--accent-line)", borderRadius: 99,
                    display: "inline-flex", alignItems: "center", gap: 3,
                  }} title="Calculado automaticamente">
                    <I.Bell size={9} />auto
                  </span>
                )}
              </span>
            </td>
            <td className="num" style={{ color: "var(--fg-1)" }}>
              {val < 0 ? "+" : ""}{fmt(Math.abs(val))}
            </td>
            <td className="num" style={{ color: "var(--fg-3)" }}>{Math.abs(sharePct).toFixed(1)}%</td>
            <td className="dim num" style={{ fontSize: 11 }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8, justifyContent: "flex-end" }}>
                <span style={{ display: "inline-block", width: 60, height: 3, background: "var(--bg-3)", borderRadius: 1, overflow: "hidden" }}>
                  <span style={{ display: "block", width: `${Math.min(100, Math.abs(sharePct))}%`, height: "100%", background: sub.color }} />
                </span>
                {canView && (
                  <span style={{ fontSize: 11.5, color: "var(--accent-bright)" }}>editar</span>
                )}
              </span>
            </td>
          </tr>
        );
      })}
    </>
  );
}

function DreSub({ label, value, prev, pct, tone, bold }) {
  const fmt = window.fmt;
  const color = tone === "ok" ? "var(--ok)" : tone === "crit" ? "var(--crit)" : "var(--fg-0)";
  return (
    <tr style={{ background: "var(--bg-2)" }}>
      <td style={{ borderTop: "1px solid var(--line-strong)", borderBottom: "1px solid var(--line-strong)" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: bold ? 14 : 13, color: "var(--fg-0)", fontWeight: 500, letterSpacing: "-0.005em" }}>
          <span style={{ width: 11 }} />
          {label}
        </span>
      </td>
      <td className="num" style={{ borderTop: "1px solid var(--line-strong)", borderBottom: "1px solid var(--line-strong)", fontSize: bold ? 15 : 13, color, fontWeight: 500 }}>{fmt(value)}</td>
      <td className="num" style={{ borderTop: "1px solid var(--line-strong)", borderBottom: "1px solid var(--line-strong)", color: "var(--fg-2)" }}>{pct}</td>
      <td className="num" style={{ borderTop: "1px solid var(--line-strong)", borderBottom: "1px solid var(--line-strong)" }}><DreDelta value={value} prev={prev} /></td>
    </tr>
  );
}

// ---------- Fechamento ----------
function ClosingView({
  period, categories, subcategories, checklistForPeriod, closedPeriods,
  tenantId, source, entries, revenueEntries, stockSnapshot,
  onGoToChecklist, onRequestReopen, onSelectPeriod,
}) {
  const [year, setYear] = useState(period.slice(0, 4));
  const [yearData, setYearData] = useState({});
  const [loading, setLoading] = useState(true);
  const [collapsed, setCollapsed] = useState({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadYearSummaries({ year, tenantId, categories, subcategories, source })
      .then((data) => { if (!cancelled) { setYearData(data); setLoading(false); } })
      .catch(() => { if (!cancelled) { setYearData({}); setLoading(false); } });
    return () => { cancelled = true; };
  }, [year, tenantId, categories, subcategories, source]);

  const jaFechado  = isPeriodClosed(closedPeriods, period);

  const yearsAvailable = useMemo(() => {
    const now = new Date().getFullYear();
    const set = new Set([now - 1, now, now + 1, Number(period.slice(0, 4))]);
    (closedPeriods || []).forEach((c) => { if (c.period) set.add(Number(c.period.slice(0, 4))); });
    return Array.from(set).filter((y) => Number.isFinite(y)).sort((a, b) => b - a);
  }, [closedPeriods, period]);

  const data = dreClosingData({ checklistForPeriod, closedPeriods, yearData, year, period });
  const [f0, setF0] = useState("all");
  const impRows = data.imp.filter((r) => f0 === "all" || r.f === f0);
  const monthName = MONTH_NAMES_PT_DRE[Number(period.slice(5, 7)) - 1].toLowerCase();

  return (
    <div style={{ paddingBottom: 32 }}>
      <CkKpiRow items={data.kpis} />
      <CkTableCard
        title={`Impeditivos de ${monthName}`}
        sub={jaFechado ? "Mês fechado · reabra para corrigir lançamentos retroativos" : "O mês só fecha quando todos estiverem resolvidos"}
        right={<CkSeg value={f0} onChange={setF0} options={[
          { id: "all", label: "Todos", count: data.imp.length },
          { id: "open", label: "Pendentes", count: data.imp.filter((r) => r.f === "open").length },
          { id: "ok", label: "Resolvidos", count: data.imp.filter((r) => r.f === "ok").length },
        ]} />}
        cols="minmax(0,2fr) minmax(0,1.2fr) 130px 120px"
        head={[{ label: "Etapa" }, { label: "Onde resolver" }, { label: "Situação" }, { label: "" }]}
        empty={data.imp.length ? "Nada encontrado." : "Nenhum impeditivo marcado no checklist do Financeiro."}
        rows={impRows.map((r) => ({
          key: r.id,
          bg: r.late ? "var(--crit-soft)" : undefined,
          cells: [
            <CkCell2 main={r.label} sub={r.sub} strong />,
            <span style={{ color: "var(--fg-2)" }}>Financeiro › Contas do mês</span>,
            <CkPill tone={r.f === "ok" ? "ok" : "crit"}>{r.f === "ok" ? "Resolvido" : "Impeditivo"}</CkPill>,
            <span style={{ display: "flex", justifyContent: "flex-end" }}>
              {r.f === "open" && <button className="btn" data-size="sm" onClick={onGoToChecklist}>Resolver</button>}
            </span>,
          ],
        }))}
      />
      <CkTableCard
        title={`Comparativo anual · ${year}`}
        sub="Só meses fechados entram no acumulado · meses abertos em cinza (dados parciais)"
        right={<select className="select" aria-label="Ano" value={year} onChange={(e) => setYear(e.target.value)} style={{ width: 100 }}>
          {yearsAvailable.map((y) => <option key={y} value={String(y)}>{y}</option>)}
        </select>}
        cols="minmax(0,1.1fr) 1fr 90px 1fr minmax(0,1.2fr) 110px 110px"
        head={[{ label: "Mês" }, { label: "Receita", align: "right" }, { label: "CMV", align: "right" }, { label: "Lucro líquido", align: "right" }, { label: "Margem" }, { label: "Situação" }, { label: "" }]}
        empty={loading ? "Carregando dados do ano…" : "Nenhum mês com dados neste ano."}
        rows={loading ? [] : data.months.map((m) => {
          const dim = m.closed ? "var(--fg-0)" : "var(--fg-3)";
          const pct = m.receita > 0 ? (m.lucroLiq / m.receita) * 100 : null;
          return {
            key: m.period,
            bg: m.period === period ? "var(--accent-soft)" : undefined,
            cells: [
              <button type="button" onClick={() => onSelectPeriod?.(m.period)} title="Abrir este mês" style={{ background: "none", border: 0, padding: 0, cursor: "pointer", color: "var(--fg-0)", fontWeight: 600, fontSize: 13.5 }}>{m.name}</button>,
              <span className="tnum" style={{ display: "block", textAlign: "right", color: dim }}>{m.receita ? window.fmtShort(m.receita) : "—"}</span>,
              <span className="tnum" style={{ display: "block", textAlign: "right", color: dim }}>{m.receita > 0 ? `${((m.cogs / m.receita) * 100).toFixed(1).replace(".", ",")}%` : "—"}</span>,
              <span className="tnum" style={{ display: "block", textAlign: "right", color: m.lucroLiq < 0 ? "var(--crit)" : dim, fontWeight: 600 }}>{m.receita || m.lucroLiq ? (m.lucroLiq < 0 ? "−" : "") + window.fmtShort(Math.abs(m.lucroLiq)) : "—"}</span>,
              pct == null ? <span style={{ color: "var(--fg-3)" }}>—</span> : <CkShare pct={Math.max(0, Math.min(100, pct * 5))} color={!m.closed ? "var(--fg-4)" : pct < 0 ? "var(--crit)" : pct < 15 ? "var(--warn)" : "var(--ok)"} label={`${pct.toFixed(1).replace(".", ",")}%`} />,
              <CkPill tone={m.closed ? "ok" : "warn"}>{m.closed ? "Fechado" : "Aberto"}</CkPill>,
              <span style={{ display: "flex", justifyContent: "flex-end" }}>
                {m.closed && <button className="btn" data-size="sm" data-variant="ghost" style={{ color: "var(--warn)" }} onClick={() => onRequestReopen(m.period)}>Reabrir</button>}
              </span>,
            ],
          };
        })}
      />
      <div style={{ padding: "16px 32px 0" }}>
        <YearComparisonCard
          year={year}
          yearsAvailable={yearsAvailable}
          onYearChange={setYear}
          yearData={yearData}
          loading={loading}
          categories={categories}
          subcategories={subcategories}
          closedPeriods={closedPeriods}
          currentPeriod={period}
          collapsed={collapsed}
          onToggleCollapse={(catId) => setCollapsed((c) => ({ ...c, [catId]: !c[catId] }))}
        />
      </div>
    </div>
  );
}

// Dados da aba Fechamento (desktop + celular): impeditivos do checklist do
// mês + linha por mês do ano. Acumulado do ano só conta meses fechados.
function dreClosingData({ checklistForPeriod, closedPeriods, yearData, year, period }) {
  const required = (checklistForPeriod || []).filter((c) => c.required);
  const urgOf = window.getChecklistUrgency;
  const imp = required.map((c) => {
    const ok = c.status === "filled";
    const urg = !ok && urgOf ? urgOf(c, period) : null;
    const late = urg?.level === "overdue";
    const bits = [];
    if (c.due) bits.push(`vence dia ${String(c.due).padStart(2, "0")}`);
    if (late && urg.daysLeft != null) bits.push(`vencido há ${Math.abs(urg.daysLeft)}d`);
    if (ok && c.actual != null) bits.push(`lançado ${window.fmt(c.actual)}`);
    else if (c.expected) bits.push(`esperado ${window.fmt(c.expected)}`);
    if (c.owner) bits.push(c.owner);
    return { id: c.id, label: c.label, sub: bits.join(" · "), f: ok ? "ok" : "open", late };
  });
  const done = imp.filter((r) => r.f === "ok").length;

  const now = new Date();
  const lastM = Number(year) < now.getFullYear() ? 12 : Number(year) > now.getFullYear() ? 0 : now.getMonth() + 1;
  const months = [];
  for (let i = 0; i < 12; i++) {
    const p = `${year}-${String(i + 1).padStart(2, "0")}`;
    const closed = isPeriodClosed(closedPeriods, p);
    const s = yearData?.[p];
    if (i + 1 > lastM && !closed) continue;
    months.push({ period: p, name: MONTH_NAMES_PT_DRE[i], closed, receita: s?.receita || 0, cogs: s?.cogs || 0, lucroLiq: s?.lucroLiq || 0 });
  }
  months.reverse();
  const closedM = months.filter((m) => m.closed);
  const recAno = closedM.reduce((a, m) => a + m.receita, 0);
  const lucAno = closedM.reduce((a, m) => a + m.lucroLiq, 0);
  const rangeTxt = closedM.length
    ? `${closedM[closedM.length - 1].name.slice(0, 3).toLowerCase()} a ${closedM[0].name.slice(0, 3).toLowerCase()}`
    : "nenhum mês fechado";
  const kpis = [
    { label: "Progresso", value: required.length ? `${done} de ${required.length}` : "—", sub: required.length ? "impeditivos resolvidos" : "sem impeditivos no checklist", tone: required.length && done < required.length ? "crit" : undefined },
    { label: `Receita de ${year}`, value: window.fmtShort(recAno), sub: rangeTxt },
    { label: `Lucro líquido de ${year}`, value: (lucAno < 0 ? "−" : "") + window.fmtShort(Math.abs(lucAno)), sub: recAno > 0 ? `${((lucAno / recAno) * 100).toFixed(1).replace(".", ",")}% da receita` : "só meses fechados", tone: lucAno < 0 ? "crit" : undefined },
    { label: "Meses fechados", value: String(closedM.length), sub: rangeTxt },
  ];
  return { imp, done, total: required.length, months, kpis };
}

function YearComparisonCard({ year, yearsAvailable, onYearChange, yearData, loading, categories, subcategories, closedPeriods, currentPeriod, collapsed, onToggleCollapse }) {
  const fmtShort = window.fmtShort;
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const sortedCats = [...categories].sort((a, b) => (a.order || 99) - (b.order || 99));
  const aboveLB = sortedCats.filter((c) => ["revenue", "deduction", "cogs"].includes(c.kind));
  const belowLB = sortedCats.filter((c) => ["expense", "financial"].includes(c.kind));

  // Só meses oficialmente fechados exibem valores no comparativo —
  // dados parciais (checklist incompleto) ficam ocultos.
  const dataByPeriod = useMemo(() => {
    const out = {};
    months.forEach((period) => {
      if (isPeriodClosed(closedPeriods, period) && yearData[period]) {
        out[period] = yearData[period];
      }
    });
    return out;
  }, [months, yearData, closedPeriods]);

  const sumMonth = (period, fn) => {
    const s = dataByPeriod[period];
    if (!s) return 0;
    return fn(s);
  };
  const totalRow = (fn) => months.reduce((acc, p) => acc + sumMonth(p, fn), 0);

  const renderCategoryRow = (cat) => {
    const subs = subcategories.filter((s) => s.category === cat.id);
    const isCollapsed = !!collapsed[cat.id];
    const isRevenue = cat.kind === "revenue";
    const sign = isRevenue ? "+" : "−";
    const getCatTotal = (period) => dataByPeriod[period]?.byCat?.[cat.id]?.total || 0;
    const catYearTotal = months.reduce((acc, p) => acc + getCatTotal(p), 0);

    return (
      <React.Fragment key={cat.id}>
        <tr style={{ cursor: subs.length > 0 ? "pointer" : "default" }}
            onClick={() => subs.length > 0 && onToggleCollapse(cat.id)}>
          <td style={{ position: "sticky", left: 0, background: "var(--bg-1)", zIndex: 2, borderRight: "1px solid var(--line)" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 500, color: "var(--fg-0)" }}>
              {subs.length > 0
                ? <I.Chevron size={10} style={{ transform: isCollapsed ? "rotate(-90deg)" : "none", transition: "transform 120ms", color: "var(--fg-3)" }} />
                : <span style={{ width: 10 }} />}
              {isRevenue ? "" : "(−) "}{cat.name}
            </span>
          </td>
          {months.map((period) => {
            const v = getCatTotal(period);
            const closed = isPeriodClosed(closedPeriods, period);
            return (
              <td key={period} className="num" style={{
                color: "var(--fg-0)", fontWeight: 500,
                background: period === currentPeriod ? "var(--accent-soft)" : closed ? "rgba(45,140,102,0.04)" : "transparent",
              }}>
                {v ? (sign === "−" ? "−" : "") + fmtShort(Math.abs(v)) : "—"}
              </td>
            );
          })}
          <td className="num" style={{ color: "var(--fg-0)", fontWeight: 500, background: "var(--bg-2)", borderLeft: "1px solid var(--line-strong)" }}>
            {catYearTotal ? (sign === "−" ? "−" : "") + fmtShort(Math.abs(catYearTotal)) : "—"}
          </td>
        </tr>

        {!isCollapsed && subs.map((sub) => {
          const getSubTotal = (period) => dataByPeriod[period]?.byCat?.[cat.id]?.bySub?.[sub.id] || 0;
          const subYearTotal = months.reduce((acc, p) => acc + getSubTotal(p), 0);
          const hasAnyValue = months.some((p) => Math.abs(getSubTotal(p)) > 0.001) || Math.abs(subYearTotal) > 0.001 || sub.autofeed;
          if (!hasAnyValue) return null;
          return (
            <tr key={sub.id} style={{ background: "var(--bg-2)" }}>
              <td style={{ position: "sticky", left: 0, background: "var(--bg-2)", zIndex: 2, borderRight: "1px solid var(--line)", paddingLeft: 26 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--fg-1)" }}>
                  <span style={{ width: 4, height: 4, borderRadius: 50, background: sub.color || "#888" }} />
                  {sub.name}
                </span>
              </td>
              {months.map((period) => {
                const v = getSubTotal(period);
                return (
                  <td key={period} className="num" style={{
                    color: "var(--fg-1)", fontSize: 11.5,
                    background: period === currentPeriod ? "var(--accent-soft)" : "transparent",
                  }}>
                    {Math.abs(v) > 0.001 ? (sign === "−" ? "−" : "") + fmtShort(Math.abs(v)) : "—"}
                  </td>
                );
              })}
              <td className="num" style={{ color: "var(--fg-1)", fontSize: 11.5, background: "var(--bg-3)", borderLeft: "1px solid var(--line-strong)" }}>
                {Math.abs(subYearTotal) > 0.001 ? (sign === "−" ? "−" : "") + fmtShort(Math.abs(subYearTotal)) : "—"}
              </td>
            </tr>
          );
        })}
      </React.Fragment>
    );
  };

  const renderSubtotalRow = (label, fn, opts = {}) => {
    const yearTotal = totalRow(fn);
    return (
      <tr style={{ background: "var(--bg-2)", borderTop: "1px solid var(--line-strong)", borderBottom: "1px solid var(--line-strong)" }}>
        <td style={{ position: "sticky", left: 0, background: "var(--bg-2)", zIndex: 2, borderRight: "1px solid var(--line)", borderTop: "1px solid var(--line-strong)", borderBottom: "1px solid var(--line-strong)" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: opts.bold ? 13 : 12.5, fontWeight: 500, color: "var(--fg-0)" }}>
            <span style={{ width: 10 }} />
            {label}
          </span>
        </td>
        {months.map((period) => {
          const v = sumMonth(period, fn);
          const tone = opts.colored ? (v > 0 ? "var(--ok)" : v < 0 ? "var(--crit)" : "var(--fg-1)") : "var(--fg-0)";
          return (
            <td key={period} className="num" style={{
              color: tone, fontWeight: 500, fontSize: opts.bold ? 13 : 12.5,
              background: period === currentPeriod ? "var(--accent-soft)" : "transparent",
            }}>
              {v ? (v < 0 ? "−" : "") + fmtShort(Math.abs(v)) : "—"}
            </td>
          );
        })}
        <td className="num" style={{
          color: opts.colored ? (yearTotal > 0 ? "var(--ok)" : yearTotal < 0 ? "var(--crit)" : "var(--fg-0)") : "var(--fg-0)",
          fontWeight: 500, fontSize: opts.bold ? 13 : 12.5,
          background: "var(--bg-3)", borderLeft: "1px solid var(--line-strong)",
        }}>
          {yearTotal ? (yearTotal < 0 ? "−" : "") + fmtShort(Math.abs(yearTotal)) : "—"}
        </td>
      </tr>
    );
  };

  return (
    <div className="card">
      <div className="card-header" style={{ alignItems: "center" }}>
        <div>
          <h3 className="card-title">Comparativo por conta · {year}</h3>
          <span className="card-sub" style={{ display: "block", marginTop: 4 }}>
            Apenas meses formalmente fechados exibem valores · meses em aberto aparecem como "—" para evitar comparação com dados parciais · clique numa categoria para recolher/expandir
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.06em", textTransform: "uppercase" }}>Ano</span>
          <select className="select" value={year} onChange={(e) => onYearChange(e.target.value)} style={{ width: 100 }}>
            {yearsAvailable.map((y) => <option key={y} value={String(y)}>{y}</option>)}
          </select>
        </div>
      </div>

      {loading ? (
        <div style={{ padding: 48, textAlign: "center", color: "var(--fg-3)", fontSize: 12 }}>
          Carregando dados do ano…
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="table" style={{ minWidth: 1100 }}>
            <thead>
              <tr>
                <th style={{ position: "sticky", left: 0, background: "var(--bg-1)", zIndex: 3, borderRight: "1px solid var(--line)", minWidth: 220 }}>
                  Conta
                </th>
                {months.map((period, i) => {
                  const closed = isPeriodClosed(closedPeriods, period);
                  const isCurrent = period === currentPeriod;
                  return (
                    <th key={period} className="num" style={{
                      background: isCurrent ? "var(--accent-soft)" : closed ? "rgba(45,140,102,0.06)" : "transparent",
                      minWidth: 76,
                    }} title={closed ? "Mês fechado" : ""}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                        {MONTH_LABELS_PT_DRE[i]}
                        {closed && <I.Lock size={9} style={{ color: "var(--ok)" }} />}
                      </span>
                    </th>
                  );
                })}
                <th className="num" style={{ background: "var(--bg-2)", borderLeft: "1px solid var(--line-strong)", minWidth: 90 }}>
                  Acum. ano
                </th>
              </tr>
            </thead>
            <tbody>
              {aboveLB.map(renderCategoryRow)}
              {renderSubtotalRow("= Receita líquida", (s) => s.receitaLiq)}
              {renderSubtotalRow("= Lucro bruto", (s) => s.lucroBruto, { colored: true })}
              {belowLB.map(renderCategoryRow)}
              {renderSubtotalRow("= Lucro líquido", (s) => s.lucroLiq, { colored: true, bold: true })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------- Modal · Drill-down de subcategoria ----------
function SubEntriesModal({ sub, categories, subcategories, entries, period, onClose, onEdit, onDelete }) {
  const fmt = window.fmt;
  const fmtDate = window.fmtDate;
  const findCategory = window.findCategory;
  const ModalShell   = window.ModalShell;

  const cat = sub ? findCategory(categories, sub.category) : null;
  const subEntries = entries
    .filter((e) => e.cat === sub.id && !e.auto)
    .sort((a, b) => (b.comp || "").localeCompare(a.comp || ""));
  const total = subEntries.reduce((s, e) => s + (Number(e.value) || 0), 0);

  return (
    <ModalShell
      title={`${sub.name}`}
      subtitle={`${cat?.name || "—"} · ${period.replace("-", "/")} · ${subEntries.length} lançamento(s)`}
      onClose={onClose}
      width={780}
      footer={<button className="btn" data-variant="primary" data-size="sm" onClick={onClose}>Fechar</button>}
    >
      <div style={{
        padding: "10px 14px", marginBottom: 14,
        background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4,
        display: "flex", justifyContent: "space-between", alignItems: "center",
      }}>
        <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.06em", textTransform: "uppercase" }}>
          Σ Total da subcategoria
        </span>
        <span className="mono" style={{ fontSize: 16, fontWeight: 500, color: "var(--fg-0)" }}>
          {fmt(total)}
        </span>
      </div>

      {subEntries.length === 0 ? (
        <div style={{ padding: 32, textAlign: "center", color: "var(--fg-3)", fontSize: 12 }}>
          Sem lançamentos nesta subcategoria neste período.
        </div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Descrição</th>
              <th>Competência</th>
              <th>Pagamento</th>
              <th>Status</th>
              <th className="num">Valor</th>
              <th style={{ width: 90 }}></th>
            </tr>
          </thead>
          <tbody>
            {subEntries.map((e) => {
              const tone = e.status === "paid" ? "ok" : e.status === "scheduled" ? "info" : "warn";
              const lbl  = e.status === "paid" ? "Pago" : e.status === "scheduled" ? "Agendado" : "Pendente";
              return (
                <tr key={e.id} style={{ cursor: "pointer" }} onClick={() => onEdit?.(e)}>
                  <td className="row-strong">{e.desc}</td>
                  <td className="mono" style={{ fontSize: 11.5, color: "var(--fg-1)" }}>{fmtDate(e.comp)}</td>
                  <td className="mono" style={{ fontSize: 11.5, color: "var(--fg-2)" }}>{fmtDate(e.paid)}</td>
                  <td><span className="badge" data-tone={tone}>{lbl}</span></td>
                  <td className="num" style={{ color: "var(--fg-0)" }}>−{fmt(e.value)}</td>
                  <td onClick={(ev) => ev.stopPropagation()}>
                    <div style={{ display: "inline-flex", gap: 4 }}>
                      <button className="btn" data-variant="ghost" data-size="sm" title="Editar"
                              onClick={() => onEdit?.(e)} style={{ padding: "3px 6px" }}>
                        <I.Edit size={11} />
                      </button>
                      <button className="btn" data-variant="ghost" data-size="sm" title="Excluir"
                              onClick={() => onDelete?.(e)} style={{ padding: "3px 6px", color: "var(--crit)" }}>
                        <I.Trash size={11} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </ModalShell>
  );
}

// ---------- Modal · Estrutura da DRE (CRUD) ----------
function CategoryStructureModal({ categories, subcategories, entries, onClose, handlers }) {
  const subsByCategory = window.subsByCategory;
  const ModalShell     = window.ModalShell;

  const [creatingCat, setCreatingCat] = useState(false);
  const [creatingSubFor, setCreatingSubFor] = useState(null);
  const [editing, setEditing] = useState(null);

  const entryCount = (subId) => entries.filter((e) => e.cat === subId).length;
  const sortedCats = [...categories].sort((a, b) => a.order - b.order);

  const startEdit = (type, id, value) => setEditing({ type, id, value });
  const cancelEdit = () => setEditing(null);
  const saveEdit = () => {
    if (!editing) return;
    const v = String(editing.value || "").trim();
    if (!v) { cancelEdit(); return; }
    if (editing.type === "cat") handlers.renameCategory(editing.id, v);
    else                        handlers.renameSubcategory(editing.id, v);
    cancelEdit();
  };

  return (
    <ModalShell
      title="Estrutura da DRE"
      subtitle="Categorias, subcategorias e auto-feeds. Itens travados são essenciais para o fechamento."
      onClose={onClose}
      width={760}
      footer={
        <button className="btn" data-variant="primary" data-size="sm" onClick={onClose}>Concluir</button>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {creatingCat ? (
          <NewCategoryRow
            onCancel={() => setCreatingCat(false)}
            onSave={(data) => { handlers.createCategory(data); setCreatingCat(false); }}
          />
        ) : (
          <button className="btn" data-variant="ghost" data-size="sm"
                  onClick={() => setCreatingCat(true)}
                  style={{ alignSelf: "flex-start" }}>
            <I.Plus size={11} />Nova categoria
          </button>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {sortedCats.map((cat, idx) => {
            const subs = subsByCategory(subcategories, cat.id);
            const isEditing = editing?.type === "cat" && editing.id === cat.id;
            const kindLabel = {
              revenue: "Receita", deduction: "Dedução", cogs: "CMV (custos)",
              expense: "Despesa", financial: "Financeiro",
            }[cat.kind] || cat.kind;
            return (
              <div key={cat.id} className="card" style={{ overflow: "hidden" }}>
                <div className="card-header" style={{ alignItems: "center" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                      <button type="button" className="btn" data-variant="ghost" data-size="sm"
                              onClick={() => handlers.moveCategory(cat.id, "up")}
                              disabled={idx === 0}
                              style={{ padding: "1px 4px" }} title="Mover para cima">
                        <I.ArrowUp size={9} />
                      </button>
                      <button type="button" className="btn" data-variant="ghost" data-size="sm"
                              onClick={() => handlers.moveCategory(cat.id, "down")}
                              disabled={idx === sortedCats.length - 1}
                              style={{ padding: "1px 4px" }} title="Mover para baixo">
                        <I.ArrowDown size={9} />
                      </button>
                    </div>
                    <span style={{
                      fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)",
                      letterSpacing: "0.04em", padding: "2px 6px",
                      background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 3,
                    }}>{idx + 1}</span>
                    {isEditing ? (
                      <input className="input" autoFocus value={editing.value}
                             onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                             onKeyDown={(e) => {
                               if (e.key === "Enter") saveEdit();
                               if (e.key === "Escape") cancelEdit();
                             }}
                             style={{ flex: 1, minWidth: 0 }} />
                    ) : (
                      <h3 className="card-title" style={{ display: "inline-flex", alignItems: "center", gap: 8, flex: 1 }}>
                        {cat.name}
                        {cat.locked && <I.Lock size={10} style={{ color: "var(--fg-3)" }} />}
                      </h3>
                    )}
                    <span style={{
                      fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)",
                      letterSpacing: "0.04em", textTransform: "uppercase",
                      padding: "2px 6px", border: "1px solid var(--line)", borderRadius: 3,
                    }}>
                      {kindLabel}
                    </span>
                    <span style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-3)" }}>
                      {subs.length} {subs.length === 1 ? "subcategoria" : "subcategorias"}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 4 }}>
                    {isEditing ? (
                      <>
                        <button className="btn" data-size="sm" onClick={cancelEdit}>Cancelar</button>
                        <button className="btn" data-variant="primary" data-size="sm" onClick={saveEdit}>Salvar</button>
                      </>
                    ) : (
                      <>
                        <button className="btn" data-variant="ghost" data-size="sm"
                                onClick={() => startEdit("cat", cat.id, cat.name)}
                                disabled={cat.locked}>
                          <I.Edit size={11} />Renomear
                        </button>
                        <button className="btn" data-variant="ghost" data-size="sm"
                                onClick={() => handlers.deleteCategory(cat.id)}
                                disabled={cat.locked || subs.length > 0}
                                title={cat.locked ? "Categoria essencial · não pode ser excluída"
                                                  : subs.length > 0 ? "Mova as subcategorias antes" : "Excluir categoria"}
                                style={{ color: cat.locked || subs.length > 0 ? "var(--fg-3)" : "var(--crit)" }}>
                          <I.Trash size={11} />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div style={{ padding: "8px 16px 12px" }}>
                  {subs.length === 0 ? (
                    <div style={{
                      padding: "10px 12px", fontSize: 11.5, color: "var(--fg-3)",
                      background: "var(--bg-2)", border: "1px dashed var(--line)", borderRadius: 4, textAlign: "center",
                    }}>
                      Sem subcategorias
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {subs.map((sub) => {
                        const isSubEditing = editing?.type === "sub" && editing.id === sub.id;
                        const usage = entryCount(sub.id);
                        return (
                          <div key={sub.id} style={{
                            display: "grid",
                            gridTemplateColumns: "20px 1fr 70px 100px",
                            gap: 8, alignItems: "center",
                            padding: "6px 10px",
                            background: "var(--bg-2)", borderRadius: 3,
                            border: "1px solid var(--line)",
                          }}>
                            <input type="color" value={sub.color}
                                   onChange={(e) => handlers.recolorSubcategory(sub.id, e.target.value)}
                                   disabled={sub.locked}
                                   style={{ width: 16, height: 16, padding: 0, border: "none", background: "transparent", cursor: sub.locked ? "not-allowed" : "pointer" }} />
                            {isSubEditing ? (
                              <input className="input" autoFocus value={editing.value}
                                     onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                                     onKeyDown={(e) => {
                                       if (e.key === "Enter") saveEdit();
                                       if (e.key === "Escape") cancelEdit();
                                     }} />
                            ) : (
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--fg-0)", minWidth: 0 }}>
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {sub.name}
                                </span>
                                {sub.locked && <I.Lock size={9} style={{ color: "var(--fg-3)", flexShrink: 0 }} />}
                                {sub.autofeed && (
                                  <span style={{
                                    fontFamily: "var(--mono)", fontSize: 9, color: "var(--accent-bright)",
                                    letterSpacing: "0.06em", textTransform: "uppercase", padding: "1px 5px",
                                    background: "var(--accent-soft)", border: "1px solid var(--accent-line)", borderRadius: 99,
                                    display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0,
                                  }} title={
                                    sub.autofeed === "stock-adjust"
                                      ? "Auto-feed: vem do impacto financeiro dos inventários"
                                      : "Auto-feed: alimentado automaticamente"
                                  }>
                                    <I.Bell size={9} />auto
                                  </span>
                                )}
                              </span>
                            )}
                            <span className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)", letterSpacing: "0.04em", textAlign: "right" }}>
                              {usage} {usage === 1 ? "lanç." : "lançs."}
                            </span>
                            <div style={{ display: "flex", gap: 3, justifyContent: "flex-end" }}>
                              {isSubEditing ? (
                                <>
                                  <button className="btn" data-size="sm" onClick={cancelEdit}>×</button>
                                  <button className="btn" data-variant="primary" data-size="sm" onClick={saveEdit}>Salvar</button>
                                </>
                              ) : (
                                <>
                                  <button className="btn" data-variant="ghost" data-size="sm"
                                          onClick={() => startEdit("sub", sub.id, sub.name)}
                                          disabled={sub.locked}
                                          style={{ padding: "3px 6px" }}>
                                    <I.Edit size={10} />
                                  </button>
                                  <button className="btn" data-variant="ghost" data-size="sm"
                                          onClick={() => handlers.deleteSubcategory(sub.id)}
                                          disabled={sub.locked || usage > 0}
                                          title={sub.locked ? "Subcategoria essencial · não pode ser excluída"
                                                            : usage > 0 ? `Há ${usage} lançamento(s) · migre antes` : "Excluir"}
                                          style={{ padding: "3px 6px", color: sub.locked || usage > 0 ? "var(--fg-3)" : "var(--crit)" }}>
                                    <I.Trash size={10} />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {creatingSubFor === cat.id ? (
                    <NewSubcategoryRow
                      categoryId={cat.id}
                      onCancel={() => setCreatingSubFor(null)}
                      onSave={(data) => { handlers.createSubcategory(data); setCreatingSubFor(null); }}
                    />
                  ) : (
                    <button className="btn" data-variant="ghost" data-size="sm"
                            onClick={() => setCreatingSubFor(cat.id)}
                            style={{ alignSelf: "flex-start", marginTop: 8 }}>
                      <I.Plus size={10} />Nova subcategoria
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{
          padding: "10px 12px",
          background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4,
          display: "flex", alignItems: "flex-start", gap: 10,
          fontSize: 11.5, color: "var(--fg-2)",
        }}>
          <I.AlertTriangle size={12} style={{ color: "var(--fg-3)", marginTop: 2, flexShrink: 0 }} />
          <span>
            <strong style={{ color: "var(--fg-0)" }}>Receita</strong>, <strong style={{ color: "var(--fg-0)" }}>Deduções</strong> e <strong style={{ color: "var(--fg-0)" }}>CMV</strong> são travadas porque alimentam fórmulas do fechamento contábil.{" "}
            <strong style={{ color: "var(--fg-0)" }}>Ajuste de estoque</strong> é calculado automaticamente como a variação do estoque no mês (estoque inicial − estoque final, dos snapshots) — é o que faz o Custo de Mercadoria bater com o CMV real contábil.
          </span>
        </div>
      </div>
    </ModalShell>
  );
}

function NewCategoryRow({ onCancel, onSave }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState("expense");
  // Guard síncrono contra duplo clique — onSave dispara insert no banco e a linha
  // fecha logo após; sem isso, 2 cliques no mesmo tick criam categorias duplicadas.
  const submittedRef = useRef(false);
  const submit = () => {
    if (!name.trim() || submittedRef.current) return;
    submittedRef.current = true;
    onSave({ name, kind });
  };
  return (
    <div className="card" style={{ padding: "10px 14px", display: "flex", alignItems: "center", gap: 8, background: "var(--bg-2)" }}>
      <input className="input" autoFocus value={name}
             placeholder="Nome da categoria"
             onChange={(e) => setName(e.target.value)}
             onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") onCancel(); }}
             style={{ flex: 1 }} />
      <select className="select" value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 160 }}>
        <option value="expense">Despesa</option>
        <option value="financial">Financeira</option>
        <option value="deduction">Dedução</option>
      </select>
      <button className="btn" data-size="sm" onClick={onCancel}>Cancelar</button>
      <button className="btn" data-variant="primary" data-size="sm"
              disabled={!name.trim()}
              onClick={submit}>
        <I.Check size={11} />Criar
      </button>
    </div>
  );
}

function NewSubcategoryRow({ categoryId, onCancel, onSave }) {
  const DRE_SUB_COLORS = window.DRE_SUB_COLORS;
  const [name, setName] = useState("");
  const [color, setColor] = useState(DRE_SUB_COLORS?.[0] || "#2d8c66");
  // Guard síncrono contra duplo clique — onSave dispara insert no banco e a linha
  // fecha logo após; sem isso, 2 cliques no mesmo tick criam subcategorias duplicadas.
  const submittedRef = useRef(false);
  const submit = () => {
    if (!name.trim() || submittedRef.current) return;
    submittedRef.current = true;
    onSave({ name, category: categoryId, color });
  };
  return (
    <div style={{
      marginTop: 8, padding: "8px 10px",
      background: "var(--bg-3)", border: "1px solid var(--line-strong)", borderRadius: 4,
      display: "flex", alignItems: "center", gap: 8,
    }}>
      <input type="color" value={color} onChange={(e) => setColor(e.target.value)}
             style={{ width: 20, height: 20, padding: 0, border: "none", background: "transparent", cursor: "pointer" }} />
      <input className="input" autoFocus value={name}
             placeholder="Nome da subcategoria"
             onChange={(e) => setName(e.target.value)}
             onKeyDown={(e) => { if (e.key === "Enter") submit(); if (e.key === "Escape") onCancel(); }}
             style={{ flex: 1 }} />
      <button className="btn" data-size="sm" onClick={onCancel}>Cancelar</button>
      <button className="btn" data-variant="primary" data-size="sm"
              disabled={!name.trim()}
              onClick={submit}>
        <I.Check size={11} />Criar
      </button>
    </div>
  );
}

window.Dre = Dre;
window.dreClosingData = dreClosingData;
window.loadYearSummaries = loadYearSummaries;
window.computeDreSummary = computeDreSummary; // reusado pela versão mobile (MobileDre)
// DreStat é usado também pelo Checklist de fechamento do Financeiro (page-finance.jsx).
window.DreStat = DreStat;

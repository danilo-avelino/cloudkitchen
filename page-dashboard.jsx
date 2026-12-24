// Dashboard page — visão consolidada operacional · puxa de TODOS os módulos

// segundos → "Xm YYs" — formata os tempos gerais de delivery no dashboard
function _fmtDeliverDur(s) {
  if (s == null) return "—";
  const n = Math.round(Number(s));
  const m = Math.floor(n / 60), sec = n % 60;
  return m === 0 ? `${sec}s` : `${m}m ${String(sec).padStart(2, "0")}s`;
}

// [fromYMD, toYMD] do período do header — mesmo critério das taxas de entrega
function _dashRangeYMD(period) {
  const from = new Date();
  let to = null;
  if (period === "1d") { from.setHours(0, 0, 0, 0); }
  else if (period === "yesterday") { from.setDate(from.getDate() - 1); from.setHours(0, 0, 0, 0); to = new Date(from); to.setHours(23, 59, 59, 999); }
  else if (period === "7d") { from.setDate(from.getDate() - 6); from.setHours(0, 0, 0, 0); }
  else if (period === "30d") { from.setDate(from.getDate() - 29); from.setHours(0, 0, 0, 0); }
  else if (period === "lastmonth") { from.setDate(1); from.setMonth(from.getMonth() - 1); from.setHours(0, 0, 0, 0); to = new Date(from.getFullYear(), from.getMonth() + 1, 0, 23, 59, 59, 999); }
  else { from.setDate(1); from.setHours(0, 0, 0, 0); }
  return [from.toISOString().slice(0, 10), (to || new Date()).toISOString().slice(0, 10)];
}

// Compras do mês do filtro · soma das subcategorias do grupo CMV (exclui autofeed
// "Ajuste de estoque"). Mesma fórmula do `comprasTotal` da DRE em page-finance.
function computeComprasMes({ dreCategories = [], dreSubcategories = [], financeEntries = [] }) {
  const cmvCatIds = new Set(
    dreCategories.filter((c) => c.kind === "cogs" || c.groupSlug === "cmv" || c.id === "cmv").map((c) => c.id),
  );
  const cmvSubIds = new Set(
    dreSubcategories.filter((s) => cmvCatIds.has(s.category) && !s.autofeed).map((s) => s.id),
  );
  return financeEntries
    .filter((e) => cmvSubIds.has(e.cat))
    .reduce((acc, e) => acc + (Number(e.value) || 0), 0);
}

// Range ISO do período do header (from/to) + período anterior de mesmo tamanho.
// Função pura extraída do useEffect do Dashboard para ser reaproveitada pela
// versão mobile (MobileDashboard) — mesma semântica de dia civil.
function dashPeriodRange(period) {
  // Range começa em 00:00 do dia inicial — evita vazar movimentações de "ontem 23:xx"
  // no filtro "Hoje" e dá semântica de dia civil em todas as opções.
  const fromDate = new Date();
  // toDate limita o range superior (null = sem limite = até agora).
  // "Ontem"/"Mês passado" são os únicos com limite superior explícito.
  let toDate = null;
  if (period === "1d") {
    fromDate.setHours(0, 0, 0, 0);
  } else if (period === "yesterday") {
    fromDate.setDate(fromDate.getDate() - 1);
    fromDate.setHours(0, 0, 0, 0);
    toDate = new Date(fromDate);
    toDate.setHours(23, 59, 59, 999);
  } else if (period === "7d") {
    fromDate.setDate(fromDate.getDate() - 6); // 7 dias incluindo hoje
    fromDate.setHours(0, 0, 0, 0);
  } else if (period === "30d") {
    fromDate.setDate(fromDate.getDate() - 29); // 30 dias incluindo hoje
    fromDate.setHours(0, 0, 0, 0);
  } else if (period === "lastmonth") {
    fromDate.setDate(1);
    fromDate.setMonth(fromDate.getMonth() - 1);
    fromDate.setHours(0, 0, 0, 0);
    toDate = new Date(fromDate.getFullYear(), fromDate.getMonth() + 1, 0, 23, 59, 59, 999);
  } else { // mtd: dia 1 do mês corrente até agora
    fromDate.setDate(1);
    fromDate.setHours(0, 0, 0, 0);
  }
  const fromISO = fromDate.toISOString();
  const toISO   = toDate ? toDate.toISOString() : new Date().toISOString();
  // Período anterior: mesmo tamanho, terminando no início do período atual.
  const prevToISO = fromDate.toISOString();
  const prevFromDate = new Date(fromDate);
  if (period === "1d")             prevFromDate.setDate(prevFromDate.getDate() - 1);
  else if (period === "yesterday") prevFromDate.setDate(prevFromDate.getDate() - 1);
  else if (period === "7d")        prevFromDate.setDate(prevFromDate.getDate() - 7);
  else if (period === "30d")       prevFromDate.setDate(prevFromDate.getDate() - 30);
  else                             prevFromDate.setMonth(prevFromDate.getMonth() - 1);
  const prevFromISO = prevFromDate.toISOString();
  return { fromDate, toDate, fromISO, toISO, prevFromISO, prevToISO };
}

function Dashboard({ scope, setPage }) {
  const op = MOCK.opById(scope);
  const isConsolidated = scope === "all";
  const [period, setPeriod] = useState("mtd");
  const periodLabel = { "1d": "Hoje", "yesterday": "Ontem", "7d": "Últimos 7 dias", "30d": "Últimos 30 dias", "mtd": "Mês atual", "lastmonth": "Mês passado" }[period];
  const sess = (typeof useSession === "function") ? useSession() : null;
  const [tenantNameLive, setTenantNameLive] = useState(sess?.tenantName || null);
  useEffect(() => {
    if (tenantNameLive || !sess?.tenantId) return;
    (async () => {
      const ctx = await dbGetCurrentContext?.();
      const name = ctx?.tenant?.name;
      if (!name) return;
      setTenantNameLive(name);
      try {
        const s = JSON.parse(localStorage.getItem("stockkitchen.session.v1") || "null");
        if (s) localStorage.setItem("stockkitchen.session.v1", JSON.stringify({ ...s, tenantName: name }));
      } catch {}
    })();
  }, [sess?.tenantId]);
  const headerTitle = isConsolidated
    ? (tenantNameLive || sess?.tenantName || "Visão consolidada")
    : op.name;
  const opsCount = (MOCK.OPERATIONS || []).filter((o) => o.id !== "all").length;

  // DB data
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [pageLoading, setPageLoading] = useState(true);
  // periodLoading: re-fetch disparado por troca de filtro de período. Mantém os KPIs
  // afetados em skeleton em vez de exibir o valor do filtro anterior.
  const [periodLoading, setPeriodLoading] = useState(false);
  const [dbData, setDbData] = useState({
    revenue: [],
    revenuePrev: [],        // mesmo length de período, deslocado para o anterior
    stock: [],
    inventories: [],
    cmvDaily: [],
    sharedSplits: {}, // { [requestId]: [{op, pct}] } · rateio das requisições de uso compartilhado
    periodMovements: [], // movimentações dentro do range do filtro de período (entradas/saídas KPIs)
    dreCategories: [],
    dreSubcategories: [],
    financeEntries: [], // do mês do filtro, p/ KPI "Compras do mês"
    fees: null,         // taxas de entrega (Agilizone) no período · { total, byOperation }
  });

  // Tempos gerais de delivery (Agilizone) · summary do período + operação do header
  const [deliveryTimes, setDeliveryTimes] = useState(null);
  const [deliveryTimesLoading, setDeliveryTimesLoading] = useState(false);
  const [timesModal, setTimesModal] = useState(null); // null | "avgPrep" | "avgCollect" | "avgDeliver" | "avgTotal"

  // Carrega dados do DB + assina realtime (faturamento/saída atualizam o ranking ao vivo)
  useEffect(() => {
    if (dbStatus.state === "checking") return; // aguarda saber o status
    if (!dbStatus.isOnline) { setPageLoading(false); return; }
    const sess = (() => { try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1")); } catch { return null; } })();
    const tid = sess?.tenantId;
    if (!tid) { setPageLoading(false); return; }

    let cancelled = false;
    let reloadTimer = null;
    // Skeleton nos KPIs dependentes do período (sem afetar carga inicial coberta por PageLoading)
    setPeriodLoading(true);

    const load = async () => {
      // Range do período (from/to + período anterior) — função pura compartilhada
      // com a versão mobile (MobileDashboard).
      const { fromDate, toDate, fromISO, toISO, prevFromISO, prevToISO } = dashPeriodRange(period);

      // Compras do mês (DRE) segue o filtro: usa a competência do mês inicial do período.
      const financePeriod = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, "0")}`;
      // Taxas de entrega: o RPC filtra por business_date (data civil) no período do header.
      const feesFromYMD = fromDate.toISOString().slice(0, 10);
      const feesToYMD   = (toDate || new Date()).toISOString().slice(0, 10);

      // Faturamento do período anterior até o fim do atual, numa consulta só.
      const fromYMD = fromISO.slice(0, 10), toYMD = toDate ? toISO.slice(0, 10) : "9999-12-31";
      const prevFromYMD = prevFromISO.slice(0, 10), prevToYMD = prevToISO.slice(0, 10);

      const [, revRes, stockRes, invRes, movRes, dreCatRes, dreSubRes, finRes, feesRes] = await Promise.all([
        dbGetCurrentContext?.(),
        dbRevenueDaily(tid, prevFromYMD, toDate ? toYMD : null),
        dbListStockItems(tid),
        dbListInventories(tid, { last: true }),
        // Totais do período por insumo × operação (KPIs de fluxo + cards CMV/Ranking).
        dbStockSummary(tid, fromISO, toISO, "all"),
        dbListDreCategories?.(tid) || { data: null },
        dbListDreSubcategories?.(tid) || { data: null },
        dbListFinanceEntries?.(tid, financePeriod) || { data: null },
        dbDeliveryFees?.(tid, feesFromYMD, feesToYMD) || { data: null },
      ]);
      if (cancelled) return;
      const revBetween = (a, b) => (revRes.data || []).filter((r) => r.date >= a && r.date <= b);
      setDbData({
        revenue:          revBetween(fromYMD, toYMD),
        revenuePrev:      revBetween(prevFromYMD, prevToYMD),
        stock:            stockRes.data || [],
        inventories:      invRes.data || [],
        cmvDaily:         revBetween(feesFromYMD, feesToYMD),
        sharedSplits:     movRes.splits || {},
        periodMovements:  movRes.data || [],
        dreCategories:    dreCatRes.data || [],
        dreSubcategories: dreSubRes.data || [],
        financeEntries:   finRes.data || [],
        fees:             feesRes.data || null,
      });
      setPageLoading(false);
      setPeriodLoading(false);
    };

    // Debounce — várias mudanças em sequência viram um único reload
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { if (!cancelled) load(); }, 400);
    };

    load();

    const unsubs = [
      dbSubscribeTable?.("revenue_entries",  tid, scheduleReload),
      dbSubscribeTable?.("stock_movements",  tid, scheduleReload),
      dbSubscribeTable?.("goods_receipts",   tid, scheduleReload),
      dbSubscribeTable?.("finance_entries",  tid, scheduleReload),
    ].filter(Boolean);

    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      unsubs.forEach((u) => { try { u(); } catch {} });
    };
  }, [dbStatus.state, dbStatus.isOnline, period]);

  // Tempos gerais de delivery · refetch independente p/ responder à troca de operação
  // (scope) sem re-carregar os KPIs financeiros. Respeita o período do header.
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setDeliveryTimes(null); return; }
    const sess = (() => { try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1")); } catch { return null; } })();
    const tid = sess?.tenantId;
    if (!tid) { setDeliveryTimes(null); return; }
    let cancelled = false;
    setDeliveryTimesLoading(true);
    (async () => {
      const [fromYMD, toYMD] = _dashRangeYMD(period);
      const res = (await dbDeliveryTimeseries?.(tid, fromYMD, toYMD, scope === "all" ? null : scope, null, null)) || { data: null };
      if (cancelled) return;
      setDeliveryTimes(res.data?.summary || null);
      setDeliveryTimesLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline, period, scope]);

  // Drill-down dos KPIs de entrada/saída — abre modal com o histórico filtrado.
  const [flowDetail, setFlowDetail] = useState(null); // null | "in" | "out"
  const [showStockValueModal, setShowStockValueModal] = useState(false);

  // Métricas dos novos módulos (Inventário)
  const moduleMetrics = useMemo(() => computeDashboardMetrics(scope, period, dbData, dbStatus.isOnline), [scope, period, dbData, dbStatus.isOnline]);

  // Mês (competência) do filtro, p/ o KPI "Compras do mês" — deriva do início do período.
  const financeMonthLabel = useMemo(
    () => new Date(`${_dashRangeYMD(period)[0].slice(0, 7)}-01T00:00:00`).toLocaleDateString("pt-BR", { month: "long" }),
    [period],
  );

  const comprasMes = useMemo(() => computeComprasMes(dbData), [dbData.dreCategories, dbData.dreSubcategories, dbData.financeEntries]);

  // Totais de entradas e saídas de estoque no período selecionado (R$) · |qty| × custo unit.
  const stockFlows = useMemo(() => {
    let entradas = 0, saidas = 0;
    for (const mv of (dbData.periodMovements || [])) {
      const value = Math.abs(mv.delta || 0) * (mv.unitCost || 0);
      if (mv.kind === "in")  entradas += value;
      else if (mv.kind === "out" || mv.kind === "loss" || mv.kind === "expiration") saidas += value;
      else if (mv.kind === "adjust") {
        // adjust preserva sinal: sobra (delta>0) entra como entrada, falta (delta<0) como saída
        if ((mv.delta || 0) > 0) entradas += value;
        else if ((mv.delta || 0) < 0) saidas += value;
      }
    }
    return { entradas, saidas };
  }, [dbData.periodMovements]);

  // Taxas de entrega no período · consolidado usa o total; operação usa a quebra por op.
  const feesData = dbData.fees;
  const feesForScope = !feesData ? null
    : (isConsolidated ? feesData.total : (feesData.byOperation?.[scope] || { clientCollected: 0, deliverymanPaid: 0, storeDiscount: 0, ifoodDiscount: 0 }));
  const hasFees = !!feesData && ((Number(feesData.total?.clientCollected) || 0) + (Number(feesData.total?.deliverymanPaid) || 0)) > 0;
  const hasDiscounts = !!feesData && ((Number(feesData.total?.storeDiscount) || 0) + (Number(feesData.total?.ifoodDiscount) || 0)) > 0;

  // Tempos gerais de delivery no período/operação do header.
  const dt = deliveryTimes;
  const hasDeliveryTimes = !!dt && (Number(dt.orders) || 0) > 0;

  // Layout novo · faturamento×custo por operação, saúde financeira e série anual
  const yearData = useRevenueYearRows();
  const opRows = useMemo(
    () => computeOpBreakdown(dbData.cmvDaily, dbData.periodMovements, dbData.sharedSplits),
    [dbData.cmvDaily, dbData.periodMovements, dbData.sharedSplits],
  );
  const health = useMemo(
    () => computeDashHealth(scope, period, dbData, opRows, yearData.rows),
    [scope, period, dbData, opRows, yearData.rows],
  );

  if (pageLoading) return <PageLoading label="Carregando dashboard…" variant="dashboard" />;

  const showLogistics = hasDeliveryTimes || hasFees || hasDiscounts;
  const row = { display: "flex", flexWrap: "wrap", gap: 18, alignItems: "stretch" };

  return (
    <div style={{ padding: "28px 32px 36px", display: "flex", flexDirection: "column", gap: 18 }} className="stagger">
      <header style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <span className="h-eyebrow">
            {isConsolidated ? `Visão consolidada · ${opsCount} ${opsCount === 1 ? "operação" : "operações"}` : `Operação · ${op.name}`}
          </span>
          <h1 className="h-title" style={{ margin: 0 }}>{headerTitle}</h1>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button className="btn" onClick={() => notImplemented("Exportar dashboard")}>Exportar</button>
          <button className="btn" data-variant="primary" onClick={() => setPage("requests")}>
            <I.Plus size={14} />Nova requisição
          </button>
        </div>
      </header>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <DashSegTabs value={period} onChange={setPeriod} />
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--fg-2)" }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: dbStatus.isOnline ? "var(--ok)" : "var(--fg-4)", boxShadow: dbStatus.isOnline ? "0 0 0 3px var(--ok-soft)" : "none" }} />
          <span>{dbStatus.isOnline ? "Ao vivo" : "Sem conexão"} · {health.rangeLabel}</span>
        </div>
      </div>

      <DashHealthCard h={health} period={period} scope={scope} loading={periodLoading}
        yearRows={yearData.rows} yearLoading={yearData.loading} onOpen={setPage} />

      <div style={row}>
        <DashOpsCard style={{ flex: "1.6 1 600px" }} rows={opRows} loading={periodLoading} dbOnline={dbStatus.isOnline} onOpenCmv={() => setPage("cmv")} />
        <DashStockCard style={{ flex: "1 1 340px" }} stock={dbData.stock || []} flows={stockFlows} comprasMes={comprasMes}
          financeMonthLabel={financeMonthLabel} inv={moduleMetrics.inv} alerts={moduleMetrics.alerts} loading={periodLoading}
          onOpen={setPage} onOpenTop={() => setShowStockValueModal(true)} onOpenFlow={setFlowDetail} />
      </div>

      <div style={row}>
        <div style={{ flex: "1.6 1 600px", minWidth: 0, display: "flex", flexDirection: "column" }}>
          <RevenueMonthlyCard data={yearData} style={{ flex: 1 }} />
        </div>
        {showLogistics && (
          <DashLogisticsCard style={{ flex: "1 1 340px" }} dt={dt} fees={feesForScope} loading={deliveryTimesLoading}
            onOpenTimes={setTimesModal} onOpen={setPage} />
        )}
      </div>

      <div style={row}>
        <div style={{ flex: "1.6 1 600px", minWidth: 0 }}><MonthlyConsumptionCard /></div>
        <div style={{ flex: "1 1 340px", minWidth: 0, display: "flex", flexDirection: "column" }}>
          <StockByCategoryCard stock={dbData.stock} onClick={() => setPage("stock")} style={{ flex: 1 }} />
        </div>
      </div>

      {flowDetail && (
        <StockFlowDetailModal
          direction={flowDetail}
          periodLabel={periodLabel}
          from={dashPeriodRange(period).fromISO}
          to={dashPeriodRange(period).toISO}
          onClose={() => setFlowDetail(null)}
        />
      )}

      {showStockValueModal && window.StockTopValueModal && (
        <window.StockTopValueModal
          items={dbData.stock || []}
          onClose={() => setShowStockValueModal(false)}
        />
      )}

      {timesModal && (
        <DeliveryTimesModal
          metricKey={timesModal}
          scope={scope}
          period={period}
          periodLabel={periodLabel}
          onClose={() => setTimesModal(null)}
        />
      )}
    </div>
  );
}

// ============= Dashboard · layout novo (redesign dez/2026) =============
// Blocos: Saúde financeira (faturamento acumulado + CMV + margem + ticket), Por operação,
// Estoque, Faturamento mês a mês, Logística. Mesmas fontes e fórmulas do layout anterior;
// desktop e celular usam os mesmos componentes (`compact` no celular).

const _DASH_PERIODS = [
  { id: "1d",        label: "Hoje" },
  { id: "yesterday", label: "Ontem" },
  { id: "7d",        label: "7 dias" },
  { id: "30d",       label: "30 dias" },
  { id: "mtd",       label: "Mês atual" },
  { id: "lastmonth", label: "Mês passado" },
];
const _DASH_MON = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const _DASH_MONTH = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

const _dashBRL0 = (v) => "R$ " + Math.round(Number(v) || 0).toLocaleString("pt-BR");
const _dashBRL2 = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// "317,4 mil" · "1,25 mi" — eixos e rótulos de gráfico
const _dashMil = (v) => {
  const n = Number(v) || 0, a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(".", ",")} mi`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(".", ",")} mil`;
  return `${Math.round(n)}`;
};
const _dashPct = (v, d = 1) => `${(Number(v) || 0).toFixed(d).replace(".", ",")}%`;
const _dashYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const _dashAddDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const _dashDayLabel = (d) => `${d.getDate()} ${_DASH_MON[d.getMonth()]}`;

// Faixas absolutas de CMV (as mesmas do módulo CMV)
function _dashCmvTone(pct) {
  if (pct < 30) return { tone: "ok",   label: "Ótimo" };
  if (pct < 35) return { tone: "ok",   label: "Saudável" };
  if (pct < 40) return { tone: "warn", label: "Atenção" };
  return              { tone: "crit", label: "Crítico" };
}

// Escala "redonda" p/ eixo Y · ~3–4 linhas de grade
function _dashNiceScale(maxV, target = 3) {
  const raw = Math.max(1, maxV) / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
  const yMax = step * Math.ceil(Math.max(1, maxV) / step);
  const ticks = [];
  for (let v = 0; v <= yMax + 1e-6; v += step) ticks.push(v);
  return { yMax, ticks };
}

// Escopo do header: revenue traz operation_id (uuid) e slug; cmvDaily só o slug.
function _dashScopeMatcher(scope) {
  if (scope === "all") return () => true;
  const op = MOCK.opById(scope);
  return (idOrSlug) => !!idOrSlug && (idOrSlug === scope || idOrSlug === op.id || (!!op.slug && idOrSlug === op.slug));
}

// Faturamento × custo por operação no período. COGS recalculado das saídas de estoque
// (revenue_entries.cogs é placeholder): out + loss/expiration COM operação, sem
// compose_cmv=false; uso compartilhado rateado pelos splits; ajustes (só perdas) e
// desperdício sem operação rateados pelo faturamento. Mesma fórmula do módulo CMV.
function computeOpBreakdown(cmvDaily = [], movements = [], sharedSplits = {}) {
  const m = {};
  const ensure = (key) => (m[key] || (m[key] = { op: key, revenue: 0, cogs: 0 }));
  for (const row of cmvDaily) {
    if (!row.op) continue;
    ensure(row.op).revenue += row.revenue || 0;
  }
  for (const mv of movements) {
    if (mv.kind !== "out" && mv.kind !== "loss" && mv.kind !== "expiration") continue;
    if (mv.composeCmv === false) continue;
    if (isNonCmvMovement(mv)) continue;
    const cost = Math.abs(mv.delta || 0) * (mv.unitCost || 0);
    if (!cost) continue;
    const splits = mv.referenceId ? sharedSplits[mv.referenceId] : null;
    if (splits && splits.length > 0) {
      const totalPct = splits.reduce((s, x) => s + (x.pct || 0), 0) || 1;
      for (const sp of splits) {
        const slug = MOCK.opById(sp.op)?.slug || sp.op;
        if (!slug || slug === "—") continue;
        ensure(slug).cogs += cost * ((sp.pct || 0) / totalPct);
      }
    } else {
      if (!mv.op || mv.op === "—") continue;
      ensure(mv.op).cogs += cost;
    }
  }
  let sharedCost = 0;
  for (const mv of movements) {
    if (mv.composeCmv === false) continue;
    if (mv.kind === "adjust") {
      if (Number(mv.delta || 0) >= 0) continue; // sobras não compõem CMV
      sharedCost += Math.abs(Number(mv.delta || 0)) * Number(mv.unitCost || 0);
    } else if ((mv.kind === "loss" || mv.kind === "expiration") && (!mv.op || mv.op === "—")) {
      sharedCost += Math.abs(Number(mv.delta) || 0) * Number(mv.unitCost || 0);
    }
  }
  const totalRev = Object.values(m).reduce((s, r) => s + r.revenue, 0);
  if (totalRev > 0 && sharedCost !== 0) {
    for (const r of Object.values(m)) r.cogs += sharedCost * (r.revenue / totalRev);
  }
  return Object.values(m).filter((r) => r.revenue > 0 || r.cogs > 0);
}

// Eixo de dias do período e o período anterior, alinhados dia a dia (dia 1 com dia 1).
function _dashAxis(period) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  if (period === "1d" || period === "yesterday") {
    const start = period === "1d" ? today : _dashAddDays(today, -1);
    return { single: true, monthly: false, start, n: 1, elapsed: 1, prevStart: _dashAddDays(start, -1), prevN: 1 };
  }
  if (period === "mtd" || period === "lastmonth") {
    const start = new Date(today.getFullYear(), today.getMonth() - (period === "lastmonth" ? 1 : 0), 1);
    const n = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
    const prevStart = new Date(start.getFullYear(), start.getMonth() - 1, 1);
    return {
      single: false, monthly: true, start, n,
      elapsed: period === "mtd" ? today.getDate() : n,
      prevStart, prevN: new Date(prevStart.getFullYear(), prevStart.getMonth() + 1, 0).getDate(),
    };
  }
  const n = period === "7d" ? 7 : 30;
  const start = _dashAddDays(today, -(n - 1));
  return { single: false, monthly: false, start, n, elapsed: n, prevStart: _dashAddDays(start, -n), prevN: n };
}

// Números da "Saúde financeira" do escopo/período. Comparativos usam os MESMOS dias do
// período anterior (1–18 dez vs 1–18 nov), não o período anterior inteiro.
function computeDashHealth(scope, period, dbData = {}, opRows = [], yearRows = []) {
  const match = _dashScopeMatcher(scope);
  const inScope = (r) => match(r.operationId) || match(r.op);
  const axis = _dashAxis(period);
  const byDay = (rows, field) => {
    const m = {};
    for (const r of rows) {
      if (!inScope(r)) continue;
      const k = String(r.date).slice(0, 10);
      m[k] = (m[k] || 0) + (Number(r[field]) || 0);
    }
    return m;
  };
  const curRev = byDay(dbData.revenue || [], "revenue");
  const curOrd = byDay(dbData.revenue || [], "ordersCount");
  const prevRev = byDay(dbData.revenuePrev || [], "revenue");
  const prevOrd = byDay(dbData.revenuePrev || [], "ordersCount");

  const curCum = [], curDay = [], prevCum = [];
  let revenue = 0, orders = 0;
  for (let i = 0; i < axis.elapsed; i++) {
    const k = _dashYmd(_dashAddDays(axis.start, i));
    revenue += curRev[k] || 0;
    orders += curOrd[k] || 0;
    curCum.push(revenue);
    curDay.push(curRev[k] || 0);
  }
  const sameDays = Math.min(axis.elapsed, axis.prevN);
  let prevTotal = 0, prevSame = 0, prevOrdersSame = 0;
  for (let i = 0; i < axis.prevN; i++) {
    const k = _dashYmd(_dashAddDays(axis.prevStart, i));
    prevTotal += prevRev[k] || 0;
    if (i < sameDays) { prevSame += prevRev[k] || 0; prevOrdersSame += prevOrd[k] || 0; }
    if (i < axis.n) prevCum.push(prevTotal);
  }
  const deltaPct = prevSame > 0 ? ((revenue - prevSame) / prevSame) * 100 : null;

  // Projeção do mês corrente · média por dia da semana das últimas 8 semanas (mesma do mês a mês)
  let proj = null;
  if (period === "mtd" && yearRows.length) {
    const yd = {};
    for (const r of yearRows) if (inScope(r)) yd[r.date] = (yd[r.date] || 0) + (r.revenue || 0);
    const p = _rmProjection(yd, axis.start.getFullYear(), axis.start.getMonth(), axis.elapsed);
    if (p) proj = { total: Math.max(p.cur, revenue), days: p.days };
  }

  // CMV e margem · consolidado soma as operações; operação usa a própria linha.
  const rows = scope === "all" ? opRows : opRows.filter((r) => match(r.op));
  const cogs = rows.reduce((s, r) => s + r.cogs, 0);
  const cmvPct = revenue > 0 ? (cogs / revenue) * 100 : null;
  const margin = revenue - cogs;
  const marginPct = revenue > 0 ? (margin / revenue) * 100 : null;
  const goals = scope === "all"
    ? (MOCK.OPERATIONS || []).filter((o) => o.id !== "all" && o.cmvGoal != null).map((o) => Number(o.cmvGoal))
    : [MOCK.opById(scope)?.cmvGoal].filter((g) => g != null).map(Number);
  const goal = goals.length ? goals.reduce((s, g) => s + g, 0) / goals.length : null;

  // Rótulos
  const end = _dashAddDays(axis.start, axis.elapsed - 1);
  const yr = axis.start.getFullYear();
  const rangeLabel = axis.single ? `${_dashDayLabel(axis.start)} ${yr}`
    : axis.monthly ? `${axis.start.getDate()}–${end.getDate()} ${_DASH_MON[end.getMonth()]} ${yr}`
    : `${_dashDayLabel(axis.start)} – ${_dashDayLabel(end)}`;
  const prevEndSame = _dashAddDays(axis.prevStart, sameDays - 1);
  const prevLabel = period === "1d" ? "vs ontem"
    : period === "yesterday" ? "vs anteontem"
    : axis.monthly ? (sameDays === axis.prevN ? `vs ${_DASH_MONTH[axis.prevStart.getMonth()].toLowerCase()}` : `vs 1–${prevEndSame.getDate()} ${_DASH_MON[prevEndSame.getMonth()]}`)
    : `vs ${axis.n} dias anteriores`;

  return {
    axis, curCum, curDay, prevCum, revenue, orders, prevTotal, prevSame, prevOrdersSame, sameDays, deltaPct,
    avgDay: axis.elapsed > 0 ? revenue / axis.elapsed : 0,
    prevAvgDay: sameDays > 0 ? prevSame / sameDays : 0,
    ticket: orders > 0 ? revenue / orders : null,
    prevTicket: prevOrdersSame > 0 ? prevSame / prevOrdersSame : null,
    proj, cogs, cmvPct, margin, marginPct, goal,
    rangeLabel, prevLabel,
    curName: axis.monthly ? _DASH_MONTH[axis.start.getMonth()] : "Período atual",
    prevName: axis.monthly ? _DASH_MONTH[axis.prevStart.getMonth()] : "Período anterior",
  };
}

// Faturamento diário × operação de jan/ano anterior a dez/ano corrente.
// Alimenta a projeção (Saúde financeira), o mês a mês e o gráfico de dia único.
function useRevenueYearRows(enabled = true) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const year = new Date().getFullYear();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setLoading(false); return; }
    const sess = (() => { try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1")); } catch { return null; } })();
    const tid = sess?.tenantId;
    if (!tid) { setLoading(false); return; }
    let cancelled = false, reloadTimer = null;
    const load = async () => {
      const res = await dbRevenueMonthly(tid, `${year - 1}-01-01`, `${year}-12-31`);
      if (cancelled) return;
      setRows(res.data || []);
      setLoading(false);
    };
    load();
    const unsub = dbSubscribeTable?.("revenue_entries", tid, () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { if (!cancelled) load(); }, 400);
    });
    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      try { unsub?.(); } catch {}
    };
  }, [enabled, dbStatus.state, dbStatus.isOnline, year]);
  return { rows, loading, online: !!dbStatus.isOnline };
}

// ---------- peças visuais ----------

function DashPill({ tone = "neutral", icon, children, size = "md", title }) {
  const fg = tone === "ok" ? "var(--ok)" : tone === "warn" ? "var(--warn)" : tone === "crit" ? "var(--crit)" : tone === "accent" ? "var(--accent-bright)" : "var(--fg-2)";
  const bg = tone === "ok" ? "var(--ok-soft)" : tone === "warn" ? "var(--warn-soft)" : tone === "crit" ? "var(--crit-soft)" : tone === "accent" ? "var(--accent-soft)" : "var(--bg-3)";
  return (
    <span title={title} style={{
      display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0,
      height: size === "sm" ? 22 : 24, padding: icon ? "0 9px 0 7px" : "0 9px", borderRadius: 999,
      background: bg, color: fg, fontSize: size === "sm" ? 12 : 12.5, fontWeight: 600, whiteSpace: "nowrap",
    }}>{icon}{children}</span>
  );
}

// Variação % com seta · `goodWhenUp` define a cor (faturamento: subir é bom; custo: cair é bom)
function DashDelta({ pct, goodWhenUp = true, pill = false, suffix = "%", digits = 1 }) {
  if (pct == null || !isFinite(pct)) return null;
  const flat = Math.abs(pct) < 0.05;
  const up = pct > 0;
  const tone = flat ? "neutral" : (up === goodWhenUp ? "ok" : "crit");
  const icon = flat ? null : up ? <I.ArrowUp size={12} /> : <I.ArrowDown size={12} />;
  const txt = `${Math.abs(pct).toFixed(digits).replace(".", ",")}${suffix}`;
  if (pill) return <DashPill tone={tone} icon={icon}>{txt}</DashPill>;
  const color = tone === "ok" ? "var(--ok)" : tone === "crit" ? "var(--crit)" : "var(--fg-2)";
  return <span className="tnum" style={{ display: "inline-flex", alignItems: "center", gap: 3, color, fontWeight: 600, whiteSpace: "nowrap" }}>{icon}{txt}</span>;
}

function DashLink({ onClick, children }) {
  return (
    <button type="button" className="sk-dash-link" onClick={onClick}>
      {children}<I.ArrowRight size={13} />
    </button>
  );
}

function DashSection({ title, sub, action, children, style, padded = true, compact = false }) {
  return (
    <section style={{
      background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)",
      minWidth: 0, display: "flex", flexDirection: "column", overflow: "hidden", ...style,
    }}>
      {(title || action) && (
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: compact ? "16px 16px 12px" : "20px 20px 14px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>{title}</h2>
            {sub && <p style={{ margin: 0, fontSize: 12.5, color: "var(--fg-3)" }}>{sub}</p>}
          </div>
          {action}
        </div>
      )}
      <div style={padded ? { padding: compact ? "0 16px 16px" : "0 20px 20px", display: "flex", flexDirection: "column", gap: 16, flex: 1 } : { flex: 1, display: "flex", flexDirection: "column" }}>
        {children}
      </div>
    </section>
  );
}

// Grade 2×1 de métricas pequenas com divisória de 1px (projeção/média, compras/precisão)
function DashMiniGrid({ items }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 1, background: "var(--line)", border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
      {items.map((it, i) => {
        const Tag = it.onClick ? "button" : "div";
        return (
          <Tag key={i} type={it.onClick ? "button" : undefined} onClick={it.onClick}
            className={it.onClick ? "sk-dash-cell" : undefined}
            style={{ background: "var(--bg-1)", padding: "11px 14px", display: "flex", flexDirection: "column", gap: 3, textAlign: "left", border: 0, minWidth: 0, cursor: it.onClick ? "pointer" : "default", fontFamily: "inherit", color: "inherit" }}>
            <span style={{ fontSize: 12, color: "var(--fg-3)" }}>{it.label}</span>
            <span className="tnum" style={{ fontSize: it.big ? 19 : 16, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.value}</span>
            {it.sub && <span style={{ fontSize: 12, color: "var(--fg-3)", display: "inline-flex", alignItems: "center", gap: 4, flexWrap: "wrap" }}>{it.sub}</span>}
          </Tag>
        );
      })}
    </div>
  );
}

function DashSegTabs({ value, onChange }) {
  return (
    <div role="tablist" aria-label="Período" style={{ display: "flex", gap: 2, padding: 3, background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 11, flexWrap: "wrap" }}>
      {_DASH_PERIODS.map((p) => {
        const on = p.id === value;
        return (
          <button key={p.id} type="button" role="tab" aria-selected={on} onClick={() => onChange(p.id)}
            className={on ? undefined : "sk-dash-tab"}
            style={{
              height: 30, padding: "0 12px", borderRadius: 8, border: 0, cursor: "pointer",
              fontSize: 13, fontWeight: 500, fontFamily: "inherit",
              background: on ? "var(--fg-0)" : "transparent", color: on ? "var(--bg-1)" : "var(--fg-2)",
            }}>{p.label}</button>
        );
      })}
    </div>
  );
}

// ---------- Saúde financeira ----------

// Curva de faturamento acumulado · atual (área), período anterior (cinza), projeção (tracejada)
function DashCumChart({ h, compact = false }) {
  const { axis, curCum, curDay, prevCum, proj } = h;
  const [hover, setHover] = useState(null);
  const n = axis.n;
  const last = curCum.length - 1;
  const curEnd = last >= 0 ? curCum[last] : 0;
  const prevEnd = prevCum.length ? prevCum[prevCum.length - 1] : 0;
  const projEnd = proj ? proj.total : null;
  const { yMax, ticks } = _dashNiceScale(Math.max(curEnd, prevEnd, projEnd || 0), compact ? 2 : 3);
  const xp = (i) => (n <= 1 ? 50 : (i / (n - 1)) * 100);
  const yp = (v) => (1 - v / yMax) * 100;
  const P = (i, v) => `${(xp(i) * 6).toFixed(2)},${(yp(v) * 2).toFixed(2)}`;
  const line = (arr) => arr.map((v, i) => `${i ? "L" : "M"}${P(i, v)}`).join(" ");
  const curPath = line(curCum);
  const curArea = curCum.length ? `${curPath} L${P(last, 0)} L${P(0, 0)} Z` : "";
  const prevPath = line(prevCum);
  const showProj = projEnd != null && last < n - 1;
  const projPath = showProj ? `M${P(last, curEnd)} L${P(n - 1, projEnd)}` : "";
  const projAt = (i) => (showProj && i > last ? curEnd + (projEnd - curEnd) * ((i - last) / (n - 1 - last)) : null);

  // Rótulos à direita · afasta se colidirem
  const endLabels = [];
  if (showProj) endLabels.push({ y: yp(projEnd), txt: _dashMil(projEnd), color: "var(--accent-bright)", weight: 600 });
  else if (last === n - 1) endLabels.push({ y: yp(curEnd), txt: _dashMil(curEnd), color: "var(--accent-bright)", weight: 600 });
  if (prevCum.length) endLabels.push({ y: yp(prevEnd), txt: _dashMil(prevEnd), color: "var(--fg-3)", weight: 500 });
  if (endLabels.length === 2 && Math.abs(endLabels[0].y - endLabels[1].y) < 9) {
    const up = endLabels[0].y <= endLabels[1].y ? 0 : 1;
    endLabels[up].y -= 4.5; endLabels[1 - up].y += 4.5;
  }

  const xTicks = axis.monthly
    ? [0, 7, 14, 21, n - 1]
    : n <= 7 ? Array.from({ length: n }, (_, i) => i).filter((i) => !compact || i % 2 === 0) : [0, 7, 14, 21, n - 1];
  const dateAt = (i) => _dashAddDays(axis.start, i);
  const gutterL = compact ? 40 : 48, gutterR = compact ? 56 : 72;

  const hv = hover != null ? {
    i: hover, left: xp(hover),
    cur: hover <= last ? curCum[hover] : null,
    proj: projAt(hover),
    prev: hover < prevCum.length ? prevCum[hover] : null,
    day: hover <= last ? curDay[hover] : null,
  } : null;

  return (
    <div style={{ position: "relative", height: compact ? 170 : 244 }}>
      <div className="tnum" aria-hidden="true" style={{ position: "absolute", left: 0, top: 8, bottom: 26, width: gutterL - 4, fontSize: 10.5, color: "var(--fg-3)" }}>
        {ticks.map((t) => (
          <span key={t} style={{ position: "absolute", right: 6, top: `${yp(t)}%`, transform: "translateY(-50%)", whiteSpace: "nowrap" }}>{_dashMil(t)}</span>
        ))}
      </div>
      <div role="img"
        aria-label={`Faturamento acumulado: ${_dashBRL0(curEnd)} até ${_dashDayLabel(dateAt(last))}${showProj ? `, projeção de ${_dashBRL0(projEnd)} no fim do mês` : ""}; período anterior ${_dashBRL0(prevEnd)}.`}
        onMouseLeave={() => setHover(null)}
        style={{ position: "absolute", left: gutterL, right: gutterR, top: 8, bottom: 26 }}>
        {ticks.map((t) => (
          <div key={t} style={{ position: "absolute", left: 0, right: 0, top: `${yp(t)}%`, borderTop: `1px solid ${t === 0 ? "var(--line-strong)" : "var(--chart-grid)"}` }} />
        ))}
        <svg viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", overflow: "visible" }}>
          {prevPath && <path d={prevPath} fill="none" stroke="var(--chart-prev)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />}
          {curArea && <path d={curArea} fill="var(--accent-bright)" fillOpacity="0.1" stroke="none" />}
          {projPath && <path d={projPath} fill="none" stroke="var(--accent-bright)" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" strokeLinecap="round" />}
          {curPath && <path d={curPath} fill="none" stroke="var(--accent-bright)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />}
        </svg>
        {endLabels.map((l, i) => (
          <div key={i} className="tnum" aria-hidden="true" style={{ position: "absolute", left: "100%", marginLeft: 10, top: `${l.y}%`, transform: "translateY(-50%)", fontSize: 11, fontWeight: l.weight, color: l.color, whiteSpace: "nowrap" }}>{l.txt}</div>
        ))}
        {showProj && last >= 0 && !hv && (
          <>
            <div style={{ position: "absolute", left: `${xp(last)}%`, top: `${yp(curEnd)}%`, width: 10, height: 10, margin: "-5px 0 0 -5px", borderRadius: "50%", background: "var(--accent-bright)", boxShadow: "0 0 0 2px var(--bg-1)" }} />
            <div style={{ position: "absolute", left: `${xp(last)}%`, top: `${yp(curEnd)}%`, transform: "translate(calc(-100% - 10px), calc(-100% - 6px))", fontSize: 11.5, fontWeight: 600, color: "var(--fg-0)", whiteSpace: "nowrap" }}>Hoje · R$ {_dashMil(curEnd)}</div>
          </>
        )}
        <div className="tnum" aria-hidden="true" style={{ position: "absolute", left: 0, right: 0, top: "100%", marginTop: 8, fontSize: 10.5, color: "var(--fg-3)" }}>
          {xTicks.filter((i) => i >= 0 && i < n).map((i, k) => (
            <span key={i} style={{ position: "absolute", left: `${xp(i)}%`, transform: "translateX(-50%)", whiteSpace: "nowrap" }}>
              {k === 0 || !axis.monthly ? _dashDayLabel(dateAt(i)) : dateAt(i).getDate()}
            </span>
          ))}
        </div>
        {hv && (
          <>
            <div style={{ position: "absolute", top: 0, bottom: 0, left: `${hv.left}%`, width: 1, background: "var(--line-strong)", pointerEvents: "none" }} />
            {hv.prev != null && <div style={{ position: "absolute", left: `${hv.left}%`, top: `${yp(hv.prev)}%`, width: 9, height: 9, margin: "-4.5px 0 0 -4.5px", borderRadius: "50%", background: "var(--chart-prev)", boxShadow: "0 0 0 2px var(--bg-1)", pointerEvents: "none" }} />}
            {(hv.cur != null || hv.proj != null) && <div style={{ position: "absolute", left: `${hv.left}%`, top: `${yp(hv.cur ?? hv.proj)}%`, width: 10, height: 10, margin: "-5px 0 0 -5px", borderRadius: "50%", background: "var(--accent-bright)", boxShadow: "0 0 0 2px var(--bg-1)", pointerEvents: "none" }} />}
            <div style={{
              position: "absolute", top: -6, left: `${hv.left}%`, transform: `translateX(${hv.left > 60 ? "calc(-100% - 12px)" : "12px"})`,
              minWidth: 196, padding: "10px 12px", background: "var(--tip-bg)", color: "var(--tip-fg)", borderRadius: 10,
              fontSize: 12, lineHeight: 1.5, pointerEvents: "none", boxShadow: "var(--shadow-float)", zIndex: 2,
            }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{_dashDayLabel(dateAt(hv.i))}</div>
              {hv.cur != null && <_DashTipRow label={`${h.curName} acumulado`} value={_dashBRL0(hv.cur)} strong />}
              {hv.cur == null && hv.proj != null && <_DashTipRow label="Projeção acumulada" value={`≈ ${_dashBRL0(hv.proj)}`} strong />}
              {hv.prev != null && <_DashTipRow label={`${h.prevName} acumulado`} value={_dashBRL0(hv.prev)} />}
              {hv.day != null && <_DashTipRow label="Vendido no dia" value={_dashBRL0(hv.day)} />}
            </div>
          </>
        )}
        <div style={{ position: "absolute", inset: 0, display: "flex" }}>
          {Array.from({ length: n }, (_, i) => (
            <div key={i} onMouseEnter={() => setHover(i)} onClick={() => setHover((c) => (c === i ? null : i))} style={{ flex: 1, height: "100%" }} />
          ))}
        </div>
      </div>
    </div>
  );
}

function _DashTipRow({ label, value, strong }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
      <span style={{ opacity: 0.75 }}>{label}</span>
      <span className="tnum" style={{ fontWeight: strong ? 600 : 500 }}>{value}</span>
    </div>
  );
}

// Dia único (Hoje/Ontem) · barras dos últimos 14 dias com o dia escolhido em destaque
function DashDailyBars({ day, yearRows, scope, loading, compact = false }) {
  const [hover, setHover] = useState(null);
  const days = useMemo(() => {
    const match = _dashScopeMatcher(scope);
    const m = {};
    for (const r of yearRows || []) if (match(r.operationId)) m[r.date] = (m[r.date] || 0) + (r.revenue || 0);
    return Array.from({ length: 14 }, (_, k) => {
      const d = _dashAddDays(day, k - 13);
      const wk = _dashAddDays(d, -7);
      return { d, v: m[_dashYmd(d)] || 0, wk: m[_dashYmd(wk)] || 0 };
    });
  }, [yearRows, scope, day]);
  if (loading) return <div className="skel" style={{ height: compact ? 170 : 244, borderRadius: 12 }} />;
  const { yMax, ticks } = _dashNiceScale(Math.max(...days.map((x) => x.v)), compact ? 2 : 3);
  const hv = hover != null ? days[hover] : null;
  const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  return (
    <div style={{ position: "relative", height: compact ? 170 : 244 }}>
      <div className="tnum" aria-hidden="true" style={{ position: "absolute", left: 0, top: 8, bottom: 26, width: 44, fontSize: 10.5, color: "var(--fg-3)" }}>
        {ticks.map((t) => <span key={t} style={{ position: "absolute", right: 6, top: `${(1 - t / yMax) * 100}%`, transform: "translateY(-50%)" }}>{_dashMil(t)}</span>)}
      </div>
      <div role="img" aria-label={`Faturamento dos últimos 14 dias até ${_dashDayLabel(day)}`} onMouseLeave={() => setHover(null)}
        style={{ position: "absolute", left: 48, right: 0, top: 8, bottom: 26 }}>
        {ticks.map((t) => <div key={t} style={{ position: "absolute", left: 0, right: 0, top: `${(1 - t / yMax) * 100}%`, borderTop: `1px solid ${t === 0 ? "var(--line-strong)" : "var(--chart-grid)"}` }} />)}
        <div style={{ position: "absolute", inset: 0, display: "flex" }}>
          {days.map((x, i) => {
            const sel = i === days.length - 1;
            return (
              <div key={i} onMouseEnter={() => setHover(i)} onClick={() => setHover((c) => (c === i ? null : i))}
                style={{ position: "relative", flex: 1, height: "100%", display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                {hover === i && <div style={{ position: "absolute", inset: "0 2px", background: "var(--bg-2)", borderRadius: 6 }} />}
                <div style={{ position: "relative", width: "58%", maxWidth: 22, height: `${x.v > 0 ? Math.max(1.5, (x.v / yMax) * 100) : 0}%`, background: sel ? "var(--accent-bright)" : "var(--band-3)", borderRadius: "4px 4px 0 0" }} />
                {(sel || i % 2 === 1) && (
                  <span className="tnum" style={{ position: "absolute", top: "100%", marginTop: 7, fontSize: 10.5, color: sel ? "var(--fg-0)" : "var(--fg-3)", fontWeight: sel ? 600 : 400, whiteSpace: "nowrap" }}>{x.d.getDate()}</span>
                )}
              </div>
            );
          })}
        </div>
        {hv && (
          <div style={{
            position: "absolute", top: -6, left: `${((hover + 0.5) / days.length) * 100}%`, transform: `translateX(${hover > 8 ? "calc(-100% - 12px)" : "12px"})`,
            minWidth: 180, padding: "10px 12px", background: "var(--tip-bg)", color: "var(--tip-fg)", borderRadius: 10,
            fontSize: 12, lineHeight: 1.5, pointerEvents: "none", boxShadow: "var(--shadow-float)", zIndex: 2,
          }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{WD[hv.d.getDay()]}, {_dashDayLabel(hv.d)}</div>
            <_DashTipRow label="Faturamento" value={_dashBRL0(hv.v)} strong />
            <_DashTipRow label={`${WD[hv.d.getDay()]} anterior`} value={_dashBRL0(hv.wk)} />
            {hv.wk > 0 && <_DashTipRow label="Variação" value={`${hv.v >= hv.wk ? "+" : "−"}${_dashPct(Math.abs(((hv.v - hv.wk) / hv.wk) * 100))}`} />}
          </div>
        )}
      </div>
    </div>
  );
}

function DashHealthCard({ h, period, scope, loading, yearRows, yearLoading, onOpen, compact = false }) {
  const tone = h.cmvPct != null ? _dashCmvTone(h.cmvPct) : null;
  const headLabel = { "1d": "Faturamento de hoje", "yesterday": "Faturamento de ontem", "7d": "Faturamento em 7 dias", "30d": "Faturamento em 30 dias", "mtd": "Faturamento do mês", "lastmonth": "Faturamento do mês passado" }[period];
  const chartTitle = h.axis.single ? "Últimos 14 dias" : h.axis.monthly ? "Faturamento acumulado no mês" : "Faturamento acumulado no período";
  const pad = compact ? "18px 16px" : "24px 24px 22px";

  // Bullet do CMV · escala 0–45%
  const SCALE = 45;
  const pos = (v) => `${Math.min(100, Math.max(0, (v / SCALE) * 100))}%`;

  const mini = period === "mtd"
    ? [
        { label: "Projeção do mês", value: yearLoading ? "…" : h.proj ? `R$ ${_dashMil(h.proj.total)}` : "—", big: true,
          sub: h.proj && h.prevTotal > 0 ? <><DashDelta pct={((h.proj.total - h.prevTotal) / h.prevTotal) * 100} /><span>vs {h.prevName.toLowerCase()}</span></> : (h.proj ? null : "precisa de 1 semana de histórico") },
        { label: "Média por dia", value: _dashBRL0(h.avgDay), big: true, sub: h.prevAvgDay > 0 ? `${_DASH_MON[h.axis.prevStart.getMonth()]}: ${_dashBRL0(h.prevAvgDay)} por dia` : null },
      ]
    : [
        { label: h.axis.single ? "Pedidos" : "Média por dia", value: h.axis.single ? h.orders.toLocaleString("pt-BR") : _dashBRL0(h.avgDay), big: true,
          sub: h.axis.single ? (h.prevOrdersSame > 0 ? <><DashDelta pct={((h.orders - h.prevOrdersSame) / h.prevOrdersSame) * 100} /><span>{h.prevLabel}</span></> : null) : (h.prevAvgDay > 0 ? `antes: ${_dashBRL0(h.prevAvgDay)} por dia` : null) },
        { label: "Período anterior", value: _dashBRL0(h.prevSame), big: true, sub: h.prevLabel.replace(/^vs /, "") },
      ];

  return (
    <section aria-label="Saúde financeira" style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", overflow: "hidden", minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: compact ? 20 : 32, padding: pad }}>
        <div style={{ flex: "1 1 300px", maxWidth: compact ? "none" : 390, display: "flex", flexDirection: "column", gap: compact ? 16 : 20, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>Saúde financeira</h2>
            <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{h.rangeLabel}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 13, color: "var(--fg-2)" }}>{headLabel}</span>
            {loading ? <div className="skel" style={{ height: compact ? 40 : 58, width: "80%" }} /> : (
              <button type="button" className="sk-dash-plain" onClick={() => onOpen("revenue")} title="Abrir faturamento"
                style={{ fontSize: compact ? 40 : 58, fontWeight: 600, letterSpacing: "-0.045em", lineHeight: 1, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                <span className="tnum">{_dashBRL0(h.revenue)}</span>
              </button>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 6 }}>
              {h.deltaPct != null ? <DashDelta pct={h.deltaPct} pill /> : <DashPill>{h.revenue > 0 ? "sem histórico" : "sem vendas"}</DashPill>}
              <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{h.prevLabel} · {_dashBRL0(h.prevSame)}</span>
            </div>
          </div>
          <DashMiniGrid items={mini} />
        </div>

        <div style={{ flex: "3 1 480px", minWidth: 0, display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-2)" }}>{chartTitle}</span>
            {!h.axis.single && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: 12, color: "var(--fg-2)" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 16, height: 3, borderRadius: 2, background: "var(--accent-bright)" }} />{h.curName}</span>
                {h.proj && <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 16, borderTop: "2px dashed var(--accent-bright)" }} />Projeção</span>}
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 16, height: 2, borderRadius: 2, background: "var(--chart-prev)" }} />{h.prevName}</span>
              </div>
            )}
          </div>
          {loading ? <div className="skel" style={{ height: compact ? 170 : 244, borderRadius: 12 }} />
            : h.axis.single ? <DashDailyBars day={h.axis.start} yearRows={yearRows} scope={scope} loading={yearLoading} compact={compact} />
            : <DashCumChart h={h} compact={compact} />}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))", gap: 1, background: "var(--line)", borderTop: "1px solid var(--line)" }}>
        {/* CMV */}
        <button type="button" className="sk-dash-tile" onClick={() => onOpen("cmv")} title="Abrir CMV" style={{ padding: compact ? "16px" : "20px 24px 22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-2)" }}>CMV do estoque</span>
            {tone && <DashPill size="sm" tone={tone.tone} icon={tone.tone === "ok" ? <I.Check size={12} /> : <I.AlertTriangle size={12} />}>{tone.label}</DashPill>}
          </div>
          <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
            <span className="tnum" style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.035em", lineHeight: 1 }}>{loading ? "…" : h.cmvPct != null ? _dashPct(h.cmvPct) : "—"}</span>
            <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{_dashBRL0(h.cogs)} de custo</span>
          </div>
          <div role="img" aria-label={`CMV de ${h.cmvPct != null ? _dashPct(h.cmvPct) : "—"}${h.goal != null ? ` com meta de ${_dashPct(h.goal)}` : ""}. Faixas: até 30% ótimo, até 35% saudável, até 40% atenção, acima disso crítico.`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ position: "relative", height: 20 }}>
              <div style={{ position: "absolute", left: 0, right: 0, top: 5, height: 10, display: "flex", gap: 2 }}>
                <div style={{ flex: 30, background: "var(--band-0)", borderRadius: "5px 0 0 5px" }} />
                <div style={{ flex: 5, background: "var(--band-1)" }} />
                <div style={{ flex: 5, background: "var(--band-2)" }} />
                <div style={{ flex: 5, background: "var(--band-3)", borderRadius: "0 5px 5px 0" }} />
              </div>
              {h.cmvPct != null && <div style={{ position: "absolute", left: 0, top: 7, height: 6, width: pos(h.cmvPct), background: "var(--accent-bright)", borderRadius: "0 3px 3px 0" }} />}
              {h.goal != null && <div style={{ position: "absolute", left: pos(h.goal), top: 1, width: 2, height: 18, marginLeft: -1, background: "var(--fg-0)", borderRadius: 1, boxShadow: "0 0 0 2px var(--bg-1)" }} />}
            </div>
            <div className="tnum" aria-hidden="true" style={{ position: "relative", height: 14, fontSize: 10.5, color: "var(--fg-3)" }}>
              <span style={{ position: "absolute", left: 0 }}>0</span>
              {[30, 35, 40].map((t) => <span key={t} style={{ position: "absolute", left: pos(t), transform: "translateX(-50%)" }}>{t}</span>)}
              <span style={{ position: "absolute", right: 0 }}>45%</span>
            </div>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, fontSize: 12, color: "var(--fg-2)" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 2, height: 12, background: "var(--fg-0)", borderRadius: 1 }} />
              {h.goal != null ? <>{scope === "all" ? "Meta média" : "Meta"} <b className="tnum" style={{ color: "var(--fg-0)", fontWeight: 600 }}>{_dashPct(h.goal)}</b></> : "Sem meta definida"}
            </span>
            {h.goal != null && h.cmvPct != null && (
              <DashDelta pct={h.cmvPct - h.goal} goodWhenUp={false} suffix=" p.p. da meta" />
            )}
          </div>
        </button>

        {/* Margem */}
        <button type="button" className="sk-dash-tile" onClick={() => onOpen("dre")} title="Abrir DRE" style={{ padding: compact ? "16px" : "20px 24px 22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-2)" }}>Margem de contribuição</span>
            <span style={{ fontSize: 12, color: "var(--fg-3)" }}>faturamento − CMV</span>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
            <span className="tnum" style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.035em", lineHeight: 1 }}>{loading ? "…" : _dashBRL0(h.margin)}</span>
            {h.marginPct != null && <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{_dashPct(h.marginPct)} do faturamento</span>}
          </div>
          {h.marginPct != null && (
            <div role="img" aria-label={`Do faturamento, ${_dashPct(h.cmvPct)} foi CMV e ${_dashPct(h.marginPct)} ficou como margem de contribuição.`} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 2, height: 10, margin: "5px 0" }}>
                <div style={{ flex: Math.max(0, h.cmvPct), background: "var(--band-3)", borderRadius: "5px 0 0 5px" }} />
                <div style={{ flex: Math.max(0, h.marginPct), background: "var(--accent-bright)", borderRadius: "0 5px 5px 0" }} />
              </div>
              <div className="tnum" style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--fg-3)" }}>
                <span>CMV {_dashPct(h.cmvPct)}</span><span>Margem {_dashPct(h.marginPct)}</span>
              </div>
            </div>
          )}
          <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Antes de despesas fixas, taxas e impostos — o resultado está na DRE.</div>
        </button>

        {/* Ticket médio */}
        <button type="button" className="sk-dash-tile" onClick={() => onOpen("revenue")} title="Abrir faturamento" style={{ padding: compact ? "16px" : "20px 24px 22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-2)" }}>Ticket médio</span>
            <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{h.orders.toLocaleString("pt-BR")} {h.orders === 1 ? "pedido" : "pedidos"}</span>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
            <span className="tnum" style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.035em", lineHeight: 1 }}>{loading ? "…" : h.ticket != null ? _dashBRL2(h.ticket) : "—"}</span>
            <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{h.ticket != null ? "por pedido" : "sem pedidos lançados"}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, paddingBottom: 6, borderBottom: "1px solid var(--line)" }}>
              <span className="tnum" style={{ color: "var(--fg-2)" }}>Ticket {h.prevLabel}{h.prevTicket != null ? ` · ${_dashBRL2(h.prevTicket)}` : ""}</span>
              {h.ticket != null && h.prevTicket != null ? <DashDelta pct={((h.ticket - h.prevTicket) / h.prevTicket) * 100} /> : <span style={{ color: "var(--fg-3)" }}>—</span>}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span className="tnum" style={{ color: "var(--fg-2)" }}>Pedidos {h.prevLabel} · {h.prevOrdersSame.toLocaleString("pt-BR")}</span>
              {h.prevOrdersSame > 0 ? <DashDelta pct={((h.orders - h.prevOrdersSame) / h.prevOrdersSame) * 100} /> : <span style={{ color: "var(--fg-3)" }}>—</span>}
            </div>
          </div>
        </button>
      </div>
    </section>
  );
}

// ---------- Por operação ----------

function DashOpsCard({ rows = [], loading, dbOnline, onOpenCmv, compact = false, style }) {
  const data = useMemo(() => {
    const totRev = rows.reduce((s, r) => s + r.revenue, 0);
    const totCogs = rows.reduce((s, r) => s + r.cogs, 0);
    const list = rows
      .map((r) => {
        const op = MOCK.opById(r.op);
        const cmv = r.revenue > 0 ? (r.cogs / r.revenue) * 100 : null;
        const goal = op.cmvGoal != null ? Number(op.cmvGoal) : null;
        return {
          key: r.op, name: op.name, color: op.color, revenue: r.revenue, cogs: r.cogs,
          share: totRev > 0 ? (r.revenue / totRev) * 100 : 0, cmv, goal,
          margin: r.revenue - r.cogs, marginPct: r.revenue > 0 ? ((r.revenue - r.cogs) / r.revenue) * 100 : null,
        };
      })
      .sort((a, b) => b.revenue - a.revenue);
    const goals = list.map((x) => x.goal).filter((g) => g != null);
    return {
      list, totRev, totCogs,
      totCmv: totRev > 0 ? (totCogs / totRev) * 100 : null,
      avgGoal: goals.length ? goals.reduce((s, g) => s + g, 0) / goals.length : null,
    };
  }, [rows]);

  const metaPill = (x) => {
    if (x.cmv == null) return <span style={{ fontSize: 12, color: "var(--fg-3)" }}>sem vendas</span>;
    if (x.goal == null) return <DashPill size="sm">sem meta</DashPill>;
    const over = x.cmv - x.goal;
    return over <= 0
      ? <DashPill size="sm" tone="ok" icon={<I.Check size={12} />}>dentro · meta {_dashPct(x.goal, 0)}</DashPill>
      : <DashPill size="sm" tone={over > 5 ? "crit" : "warn"} icon={<I.AlertTriangle size={12} />}>+{_dashPct(over).replace("%", "")} p.p. · meta {_dashPct(x.goal, 0)}</DashPill>;
  };

  const COLS = "minmax(140px,1.3fr) minmax(92px,1fr) minmax(120px,1.2fr) minmax(60px,.7fr) minmax(150px,1.2fr) minmax(104px,1fr)";
  const empty = !loading && data.list.length === 0;

  return (
    <DashSection compact={compact} style={style} padded={false}
      title="Por operação" sub="Faturamento, CMV real e margem de contribuição de cada marca"
      action={<DashLink onClick={onOpenCmv}>Abrir CMV</DashLink>}>
      {loading ? (
        <div style={{ padding: compact ? "0 16px 16px" : "0 20px 20px" }}><div className="skel" style={{ height: 180, borderRadius: 12 }} /></div>
      ) : empty ? (
        <div style={{ padding: "28px 20px", textAlign: "center", fontSize: 13, color: "var(--fg-3)", borderTop: "1px solid var(--line)" }}>
          {dbOnline ? "Sem faturamento registrado no período." : "Sem conexão com o banco."}
        </div>
      ) : compact ? (
        <div style={{ display: "flex", flexDirection: "column" }}>
          {data.list.map((x) => (
            <div key={x.key} style={{ padding: "12px 16px", borderTop: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <span style={{ width: 9, height: 9, borderRadius: "50%", flex: "none", background: x.color }} />
                <span style={{ fontSize: 14, fontWeight: 500, flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{x.name}</span>
                <span className="tnum" style={{ fontSize: 14, fontWeight: 600 }}>{_dashBRL0(x.revenue)}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ flex: 1, height: 6, background: "var(--band-0)", borderRadius: 3, overflow: "hidden" }}><div style={{ height: "100%", width: `${x.share}%`, background: "var(--accent-bright)", borderRadius: "0 3px 3px 0" }} /></div>
                <span className="tnum" style={{ width: 44, textAlign: "right", fontSize: 12.5, color: "var(--fg-2)" }}>{_dashPct(x.share)}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span className="tnum" style={{ fontSize: 13, fontWeight: 600 }}>CMV {x.cmv != null ? _dashPct(x.cmv) : "—"}</span>
                  {metaPill(x)}
                </span>
                <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>margem {_dashBRL0(x.margin)}</span>
              </div>
            </div>
          ))}
          <div style={{ padding: "12px 16px", borderTop: "1px solid var(--line)", background: "var(--bg-2)", display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13, fontWeight: 600 }}>
            <span>Total · CMV {data.totCmv != null ? _dashPct(data.totCmv) : "—"}</span>
            <span className="tnum">{_dashBRL0(data.totRev)}</span>
          </div>
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <div role="table" aria-label="Resultado por operação" style={{ minWidth: 680 }}>
            <div role="row" style={{ display: "grid", gridTemplateColumns: COLS, gap: 12, padding: "8px 20px", fontSize: 12, color: "var(--fg-3)", borderTop: "1px solid var(--line)", background: "var(--bg-2)" }}>
              <span role="columnheader">Operação</span>
              <span role="columnheader" style={{ textAlign: "right" }}>Faturamento</span>
              <span role="columnheader">Participação</span>
              <span role="columnheader" style={{ textAlign: "right" }}>CMV</span>
              <span role="columnheader">Meta de CMV</span>
              <span role="columnheader" style={{ textAlign: "right" }}>Margem</span>
            </div>
            {data.list.map((x) => (
              <div key={x.key} role="row" className="sk-dash-row" style={{ display: "grid", gridTemplateColumns: COLS, gap: 12, alignItems: "center", padding: "12px 20px", borderTop: "1px solid var(--line)", fontSize: 13 }}>
                <div role="cell" style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <span style={{ width: 9, height: 9, borderRadius: "50%", flex: "none", background: x.color }} />
                  <span style={{ fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{x.name}</span>
                </div>
                <div role="cell" className="tnum" style={{ textAlign: "right", fontWeight: 500 }}>{_dashBRL0(x.revenue)}</div>
                <div role="cell" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <div style={{ flex: 1, height: 6, background: "var(--band-0)", borderRadius: 3, overflow: "hidden" }}><div style={{ height: "100%", width: `${x.share}%`, background: "var(--accent-bright)", borderRadius: "0 3px 3px 0" }} /></div>
                  <span className="tnum" style={{ width: 44, textAlign: "right", fontSize: 12.5, color: "var(--fg-2)" }}>{_dashPct(x.share)}</span>
                </div>
                <div role="cell" className="tnum" style={{ textAlign: "right", fontWeight: 600 }}>{x.cmv != null ? _dashPct(x.cmv) : "—"}</div>
                <div role="cell">{metaPill(x)}</div>
                <div role="cell" style={{ textAlign: "right", lineHeight: 1.3 }}>
                  <div className="tnum" style={{ fontWeight: 500 }}>{_dashBRL0(x.margin)}</div>
                  <div className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{x.marginPct != null ? _dashPct(x.marginPct) : "—"}</div>
                </div>
              </div>
            ))}
            <div role="row" style={{ display: "grid", gridTemplateColumns: COLS, gap: 12, alignItems: "center", padding: "12px 20px", borderTop: "1px solid var(--line)", background: "var(--bg-2)", fontSize: 13, fontWeight: 600 }}>
              <span role="cell">Total</span>
              <span role="cell" className="tnum" style={{ textAlign: "right" }}>{_dashBRL0(data.totRev)}</span>
              <span role="cell" style={{ fontWeight: 500, color: "var(--fg-2)" }}>{data.list.length} {data.list.length === 1 ? "operação" : "operações"}</span>
              <span role="cell" className="tnum" style={{ textAlign: "right" }}>{data.totCmv != null ? _dashPct(data.totCmv) : "—"}</span>
              <span role="cell" style={{ fontWeight: 500, color: "var(--fg-2)", fontSize: 12.5 }}>{data.avgGoal != null ? `média ${_dashPct(data.avgGoal)}` : "—"}</span>
              <span role="cell" className="tnum" style={{ textAlign: "right" }}>{_dashBRL0(data.totRev - data.totCogs)}</span>
            </div>
          </div>
        </div>
      )}
    </DashSection>
  );
}

// ---------- Estoque ----------

function DashStockCard({ stock = [], flows, comprasMes, financeMonthLabel, inv, alerts, loading, onOpen, onOpenTop, onOpenFlow, compact = false, style }) {
  const value = useMemo(() => stock.reduce((s, it) => s + Math.max(0, Number(it.qty) || 0) * (Number(it.cost) || 0), 0), [stock]);
  const maxFlow = Math.max(flows.entradas, flows.saidas, 1);
  const allowedMods = typeof getAllowedModules === "function" ? getAllowedModules(window.getStoredSession?.()) : null;
  const canSeeFinance = !allowedMods || allowedMods.includes("finance") || allowedMods.includes("dre");
  const flowRow = (label, v, color, dir) => (
    <button type="button" className="sk-dash-plain" onClick={() => onOpenFlow(dir)} title="Ver histórico do período" style={{ display: "flex", flexDirection: "column", gap: 5, width: "100%" }}>
      <span style={{ display: "flex", justifyContent: "space-between", width: "100%", fontSize: 12.5 }}>
        <span style={{ color: "var(--fg-2)" }}>{label}</span>
        <span className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{loading ? "…" : _dashBRL0(v)}</span>
      </span>
      <span style={{ display: "block", width: "100%", height: 8, background: "var(--band-0)", borderRadius: 4, overflow: "hidden" }}>
        <span style={{ display: "block", height: "100%", width: `${loading ? 0 : (v / maxFlow) * 100}%`, background: color, borderRadius: "0 4px 4px 0" }} />
      </span>
    </button>
  );
  return (
    <DashSection compact={compact} style={style}
      title="Estoque" sub={`Custo da última compra · ${stock.length.toLocaleString("pt-BR")} insumos`}
      action={<DashLink onClick={() => onOpen("stock")}>Abrir estoque</DashLink>}>
      <button type="button" className="sk-dash-plain" onClick={onOpenTop} title="Ver os 25 insumos mais caros" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>Valor em estoque</span>
        <span className="tnum" style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: "var(--fg-0)" }}>{_dashBRL0(value)}</span>
      </button>
      <div role="group" aria-label="Entradas e saídas do período" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {flowRow("Entradas", flows.entradas, "var(--fg-2)", "in")}
        {flowRow("Saídas (baixas)", flows.saidas, "var(--accent-bright)", "out")}
      </div>
      <DashMiniGrid items={[
        // Lançamentos financeiros só são lidos por quem tem Financeiro/DRE (RLS) — sem acesso, "—" em vez de R$ 0.
        canSeeFinance
          ? { label: "Compras do mês", value: _dashBRL0(comprasMes), sub: `via DRE · ${financeMonthLabel}`, onClick: () => onOpen("finance") }
          : { label: "Compras do mês", value: "—", sub: "requer acesso ao Financeiro" },
        { label: "Precisão do estoque", value: inv.accuracy != null ? _dashPct(inv.accuracy) : "—", sub: inv.lastDate ? `inventário de ${inv.lastDate}` : "sem inventários", onClick: () => onOpen("stock") },
      ]} />
      <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--fg-2)" }}>Precisa de atenção</span>
        {alerts.ruptura + alerts.baixo + alerts.acimaMax === 0 ? (
          <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Nenhum insumo sem saldo ou fora do mínimo/máximo.</span>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {alerts.ruptura > 0 && <button type="button" className="sk-dash-plain" onClick={() => onOpen("stock")}><DashPill tone="crit" icon={<I.AlertTriangle size={13} />}>{alerts.ruptura} sem saldo</DashPill></button>}
            {alerts.baixo > 0 && <button type="button" className="sk-dash-plain" onClick={() => onOpen("stock")}><DashPill tone="warn" icon={<I.ArrowDown size={13} />}>{alerts.baixo} abaixo do mínimo</DashPill></button>}
            {alerts.acimaMax > 0 && <button type="button" className="sk-dash-plain" onClick={() => onOpen("stock")}><DashPill icon={<I.ArrowUp size={13} />}>{alerts.acimaMax} acima do máximo</DashPill></button>}
          </div>
        )}
      </div>
    </DashSection>
  );
}

// ---------- Logística ----------

function DashLogisticsCard({ dt, fees, loading, onOpenTimes, onOpen, compact = false, style }) {
  const hasTimes = !!dt && (Number(dt.orders) || 0) > 0;
  const collected = Number(fees?.clientCollected) || 0;
  const paid = Number(fees?.deliverymanPaid) || 0;
  const store = Number(fees?.storeDiscount) || 0;
  const ifood = Number(fees?.ifoodDiscount) || 0;
  const hasFees = collected + paid > 0;
  const hasDisc = store + ifood > 0;
  const net = collected - paid;
  const parts = hasTimes ? [
    { key: "avgPrep",    label: "Preparo", v: Number(dt.avgPrep) || 0,    color: "var(--series-1)" },
    { key: "avgCollect", label: "Coleta",  v: Number(dt.avgCollect) || 0, color: "var(--series-2)" },
    { key: "avgDeliver", label: "Entrega", v: Number(dt.avgDeliver) || 0, color: "var(--series-3)" },
  ] : [];
  const row = (label, value, extra) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, ...extra }}>{label}<span className="tnum" style={{ fontWeight: 500 }}>{value}</span></div>
  );
  return (
    <DashSection compact={compact} style={style}
      title="Logística" sub={hasTimes ? `Integração de pedidos · ${(Number(dt.orders) || 0).toLocaleString("pt-BR")} pedidos` : "Integração de pedidos"}
      action={<DashLink onClick={() => onOpen("delivery")}>Abrir logística</DashLink>}>
      {hasTimes && (
        <>
          <button type="button" className="sk-dash-plain" onClick={() => onOpenTimes("avgTotal")} title="Ver tempo por operação e turno" style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: 10 }}>
            <span className="tnum" style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: "var(--fg-0)" }}>{loading ? "…" : _fmtDeliverDur(dt.avgTotal)}</span>
            <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>tempo total médio</span>
          </button>
          <div role="img" aria-label={`Do tempo total: ${parts.map((p) => `${p.label.toLowerCase()} ${_fmtDeliverDur(p.v)}`).join(", ")}.`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 2, height: 10 }}>
              {parts.filter((p) => p.v > 0).map((p, i, arr) => (
                <div key={p.key} style={{ flex: p.v, background: p.color, borderRadius: arr.length === 1 ? 5 : i === 0 ? "5px 0 0 5px" : i === arr.length - 1 ? "0 5px 5px 0" : 0 }} />
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, fontSize: 12 }}>
              {parts.map((p) => (
                <button key={p.key} type="button" className="sk-dash-plain" onClick={() => onOpenTimes(p.key)} title="Ver por operação e turno" style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--fg-2)" }}><span style={{ width: 8, height: 8, borderRadius: 2, background: p.color }} />{p.label}</span>
                  <b className="tnum" style={{ fontSize: 14, fontWeight: 600, color: "var(--fg-0)" }}>{_fmtDeliverDur(p.v)}</b>
                </button>
              ))}
            </div>
          </div>
        </>
      )}
      {(hasFees || hasDisc) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 7, paddingTop: hasTimes ? 14 : 0, borderTop: hasTimes ? "1px solid var(--line)" : 0, fontSize: 12.5 }}>
          <span style={{ fontWeight: 500, color: "var(--fg-2)", marginBottom: 2 }}>Taxas e descontos</span>
          {hasFees && row(<span style={{ color: "var(--fg-2)" }}>Cliente pagou de entrega</span>, _dashBRL0(collected))}
          {hasFees && row(<span style={{ color: "var(--fg-2)" }}>Entregadores receberam</span>, _dashBRL0(paid))}
          {hasFees && (net < 0
            ? row(<span style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "var(--warn)", fontWeight: 500 }}><I.AlertTriangle size={12} />Subsídio de entrega</span>, <span style={{ color: "var(--warn)", fontWeight: 600 }}>− {_dashBRL0(-net)}</span>)
            : row(<span style={{ color: "var(--fg-2)" }}>Saldo de entrega</span>, _dashBRL0(net)))}
          {hasDisc && row(<span style={{ color: "var(--fg-2)" }}>Descontos · loja / iFood</span>, `${_dashBRL0(store)} / ${_dashBRL0(ifood)}`, hasFees ? { paddingTop: 7, borderTop: "1px solid var(--line)" } : null)}
        </div>
      )}
    </DashSection>
  );
}


// Modal · histórico de entradas ou saídas do período (drill-down dos FlowKpi).
// `direction`: "in" (entradas) | "out" (saídas e perdas). A lista linha a linha é buscada
// só ao abrir — os KPIs usam os totais somados no banco.
function StockFlowDetailModal({ direction, periodLabel, from, to, onClose }) {
  const isIn = direction === "in";
  const [movements, setMovements] = useState(null); // null = carregando
  const [loadError, setLoadError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext?.();
      const tid = ctx?.tenant?.id;
      const res = tid ? await dbListStockMovements(tid, from, to, { limit: 50000 }) : { error: new Error("sem conexão") };
      if (cancelled) return;
      if (res.error) setLoadError(res.error.message || String(res.error));
      setMovements(res.data || []);
    })();
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    const rows = [];
    for (const mv of movements || []) {
      const delta = Number(mv.delta || 0);
      const isInbound  = mv.kind === "in" || (mv.kind === "adjust" && delta > 0);
      const isOutbound = mv.kind === "out" || mv.kind === "loss" || mv.kind === "expiration"
                       || (mv.kind === "adjust" && delta < 0);
      if (isIn && !isInbound)   continue;
      if (!isIn && !isOutbound) continue;
      const qtyAbs = Math.abs(delta);
      const value  = qtyAbs * Number(mv.unitCost || 0);
      rows.push({
        id: mv.id,
        at: mv.at,
        kind: mv.kind,
        item: mv.item || "—",
        unit: mv.unit || "",
        qtyAbs,
        unitCost: Number(mv.unitCost || 0),
        value,
        ref: mv.ref || "—",
      });
    }
    return rows.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  }, [movements, isIn]);

  const total = filtered.reduce((s, r) => s + r.value, 0);
  const kindLabel = {
    in: "Entrada", out: "Saída", loss: "Perda", expiration: "Vencimento", adjust: "Ajuste",
  };

  return (
    <Modal
      title={`${isIn ? "Entradas" : "Saídas"} de estoque · ${periodLabel}`}
      subtitle={movements == null ? "carregando…" : `${filtered.length} ${filtered.length === 1 ? "movimentação" : "movimentações"} · total R$ ${total.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
      onClose={onClose}
      width={880}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", width: "100%" }}>
          <button className="btn" data-variant="primary" data-size="sm" onClick={onClose}>Fechar</button>
        </div>
      }
    >
      {filtered.length === 0 ? (
        <div style={{ padding: 36, textAlign: "center", fontSize: 12.5, color: "var(--fg-3)" }}>
          {movements == null ? "Carregando movimentações…"
            : loadError ? `Não foi possível carregar: ${loadError}`
            : `Sem ${isIn ? "entradas" : "saídas"} no período.`}
        </div>
      ) : (
        <table className="table" data-density="compact">
          <thead>
            <tr>
              <th style={{ width: 130 }}>Data</th>
              <th>Insumo</th>
              <th style={{ width: 90 }}>Tipo</th>
              <th className="num" style={{ width: 90 }}>Qtd</th>
              <th className="num" style={{ width: 100 }}>Custo unit.</th>
              <th className="num" style={{ width: 110 }}>Total</th>
              <th>Referência</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td className="mono" style={{ fontSize: 11, color: "var(--fg-2)" }}>
                  {r.at
                    ? `${new Date(r.at).toLocaleDateString("pt-BR")} ${new Date(r.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
                    : "—"}
                </td>
                <td className="row-strong">{r.item}</td>
                <td className="dim" style={{ fontSize: 11 }}>{kindLabel[r.kind] || r.kind}</td>
                <td className="num">{Number(r.qtyAbs.toFixed(3))} {r.unit}</td>
                <td className="num">R$ {r.unitCost.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                <td className="num" style={{ color: isIn ? "var(--ok)" : "var(--crit)", fontWeight: 500 }}>
                  R$ {r.value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </td>
                <td className="dim" style={{ fontSize: 11, maxWidth: 200, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                    title={r.ref}>
                  {r.ref}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

// Modal · tempos de delivery por operação (e por turno, se houver) — drill-down dos TimeKpi.
// Busca o `summary` do agilizone_delivery_timeseries por operação e por turno no período do
// header. Uma chamada por operação (todos os turnos) + uma por (operação × turno).
function DeliveryTimesModal({ metricKey, scope, period, periodLabel, onClose }) {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState([]);          // [{ op, total, shifts: [{ shift, summary }] }]
  const [hasShifts, setHasShifts] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const sess = (() => { try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1")); } catch { return null; } })();
      const tid = sess?.tenantId;
      if (!tid) { setLoading(false); return; }
      const [fromYMD, toYMD] = _dashRangeYMD(period);
      const allOps = (MOCK.OPERATIONS || []).filter((o) => o.id && o.id !== "all");
      const ops = scope === "all" ? allOps : allOps.filter((o) => o.id === scope);
      const { data: shifts } = (await dbListDeliveryShifts?.(tid)) || { data: [] };
      const shiftList = shifts || [];

      const tasks = [];
      ops.forEach((op) => {
        tasks.push(
          dbDeliveryTimeseries?.(tid, fromYMD, toYMD, op.id, null, null)
            .then((r) => ({ opId: op.id, shiftId: null, summary: r?.data?.summary || null })),
        );
        shiftList.forEach((sh) => {
          tasks.push(
            dbDeliveryTimeseries?.(tid, fromYMD, toYMD, op.id, sh.start_time, sh.end_time)
              .then((r) => ({ opId: op.id, shiftId: sh.id, summary: r?.data?.summary || null })),
          );
        });
      });
      const results = await Promise.all(tasks);
      if (cancelled) return;

      const byOp = {};
      results.forEach((res) => {
        if (!res) return;
        byOp[res.opId] = byOp[res.opId] || { total: null, byShift: {} };
        if (res.shiftId == null) byOp[res.opId].total = res.summary;
        else byOp[res.opId].byShift[res.shiftId] = res.summary;
      });
      const built = ops
        .map((op) => {
          const entry = byOp[op.id] || { total: null, byShift: {} };
          const shiftRows = shiftList
            .map((sh) => ({ shift: sh, summary: entry.byShift[sh.id] }))
            .filter((sr) => sr.summary && (Number(sr.summary.orders) || 0) > 0);
          return { op, total: entry.total, shifts: shiftRows };
        })
        .filter((r) => r.total && (Number(r.total.orders) || 0) > 0);

      setHasShifts(shiftList.length > 0);
      setRows(built);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [metricKey, scope, period]);

  const cols = [
    { key: "avgPrep",    label: "Preparo" },
    { key: "avgCollect", label: "Coleta" },
    { key: "avgDeliver", label: "Entrega" },
    { key: "avgTotal",   label: "Total" },
  ];
  const metricLabel = (cols.find((c) => c.key === metricKey) || {}).label || "Tempos";

  return (
    <Modal
      title={`Tempo por operação · ${metricLabel}`}
      subtitle={`${periodLabel}${hasShifts ? " · detalhado por turno" : ""}`}
      onClose={onClose}
      width={760}
      footer={<button className="btn" data-variant="primary" data-size="sm" onClick={onClose}>Fechar</button>}
    >
      {loading ? (
        <div style={{ padding: 36, textAlign: "center", fontSize: 12.5, color: "var(--fg-3)" }}>Carregando…</div>
      ) : rows.length === 0 ? (
        <div style={{ padding: 36, textAlign: "center", fontSize: 12.5, color: "var(--fg-3)" }}>
          Sem dados de delivery no período.
        </div>
      ) : (
        <table className="table" data-density="compact">
          <thead>
            <tr>
              <th>Operação</th>
              {cols.map((c) => (
                <th key={c.key} className="num" style={{ width: 84, color: _TIME_COLORS[c.key] }}>{c.label}</th>
              ))}
              <th className="num" style={{ width: 80 }}>Pedidos</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <React.Fragment key={r.op.id}>
                <tr>
                  <td className="row-strong">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 50, background: r.op.color || "var(--fg-3)" }} />
                      {r.op.name}
                    </span>
                  </td>
                  {cols.map((c) => (
                    <td key={c.key} className="num" style={{ fontWeight: c.key === metricKey ? 700 : 500, color: _TIME_COLORS[c.key] }}>
                      {_fmtDeliverDur(r.total?.[c.key])}
                    </td>
                  ))}
                  <td className="num">{(Number(r.total?.orders) || 0).toLocaleString("pt-BR")}</td>
                </tr>
                {r.shifts.map((sr) => (
                  <tr key={r.op.id + "-" + sr.shift.id}>
                    <td style={{ paddingLeft: 22, color: "var(--fg-2)", fontSize: 12 }}>
                      ↳ {sr.shift.name}{" "}
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--fg-3)" }}>
                        {(sr.shift.start_time || "").slice(0, 5)}–{(sr.shift.end_time || "").slice(0, 5)}
                      </span>
                    </td>
                    {cols.map((c) => (
                      <td key={c.key} className="num" style={{ fontSize: 12, fontWeight: c.key === metricKey ? 600 : 400, color: _TIME_COLORS[c.key], opacity: 0.85 }}>
                        {_fmtDeliverDur(sr.summary?.[c.key])}
                      </td>
                    ))}
                    <td className="num" style={{ fontSize: 12, color: "var(--fg-2)" }}>{(Number(sr.summary?.orders) || 0).toLocaleString("pt-BR")}</td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

// Computa KPI financeiro a partir de dados reais (revenue + stock + período anterior)
// Computa métricas dos novos módulos consolidando dados de DB/MOCK
function computeDashboardMetrics(scope, period, dbData = {}, dbOnline = false) {
  const days = period === "1d" ? 1 : period === "yesterday" ? 1 : period === "7d" ? 7 : period === "30d" ? 30 : 31;
  const cutoff = new Date(); cutoff.setHours(0, 0, 0, 0); cutoff.setDate(cutoff.getDate() - days);
  const today = new Date(); today.setHours(0, 0, 0, 0);

  // ===== Inventário · última precisão (DB ou MOCK fallback) =====
  const finalizedInv = (dbData.inventories || (dbOnline ? [] : MOCK.INVENTORIES) || [])
    .filter((i) => i.status === "finalized")
    .sort((a, b) => (b.finished_at || "").localeCompare(a.finished_at || ""));
  const last = finalizedInv[0];
  let accuracy = null, lastDate = null;
  if (last) {
    const counted = (last.items || []).filter((it) => it.counted != null);
    if (counted.length > 0) {
      let weight = 0, weighted = 0;
      counted.forEach((it) => {
        const w = Math.max(it.expected || 0, 0) * (it.cost || 0) || 1;
        const err = it.expected > 0 ? Math.abs(it.counted - it.expected) / it.expected * 100 : (it.counted === 0 ? 0 : 100);
        weight += w;
        weighted += Math.max(0, 100 - err) * w;
      });
      accuracy = weight > 0 ? weighted / weight : 0;
    }
    const d = new Date(last.finished_at);
    lastDate = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
  }
  const inv = { accuracy, lastDate };

  // ===== Alertas consolidados (Stock) — sempre dados reais quando DB online =====
  const stockSource = dbOnline ? (dbData.stock || []) : (MOCK.STOCK_ITEMS || []);
  let ruptura = 0, baixo = 0, acimaMax = 0;
  for (const i of stockSource) {
    const qty = Number(i.qty) || 0;
    const reorder = Number(i.reorder) || 0;
    const max = Number(i.max) || 0;
    if (qty <= 0) ruptura += 1;
    else if (reorder > 0 && qty < reorder) baixo += 1;
    if (max > 0 && qty > max) acimaMax += 1;
  }
  const alerts = {
    total: ruptura + baixo + acimaMax,
    ruptura, baixo, acimaMax,
  };

  return { inv, alerts };
}

function KpiCard({ label, data, accent, onClick, title, loading }) {
  const d = data || { v: "—", d: "", tone: "info", sub: "" };
  const baseStyle = accent
    ? { borderColor: "var(--accent-line)", background: "linear-gradient(180deg, rgba(45,140,102,0.04), transparent 60%)" }
    : null;
  const clickStyle = onClick ? { cursor: "pointer", ...(baseStyle || {}) } : baseStyle;
  return (
    <div
      className="kpi"
      style={clickStyle}
      onClick={loading ? undefined : onClick}
      role={onClick && !loading ? "button" : undefined}
      tabIndex={onClick && !loading ? 0 : undefined}
      onKeyDown={onClick && !loading ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } : undefined}
      title={onClick && !loading ? (title || "Ver detalhes") : undefined}
    >
      <div className="label">{label}</div>
      {loading ? (
        <>
          <div className="skel" style={{ height: 30, width: "55%", marginTop: 4, marginBottom: 8 }} />
          <div className="skel" style={{ height: 12, width: "40%" }} />
        </>
      ) : (
        <>
          <div className="value">{d.v}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="delta" data-tone={d.tone === "up" ? "up" : d.tone === "down" ? "down" : "warn"}>
              {d.tone === "up" && <I.ArrowUp size={11} />}
              {d.tone === "down" && <I.ArrowDown size={11} />}
              {d.d}
            </span>
            <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.04em" }}>{d.sub}</span>
          </div>
        </>
      )}
      <Spark accent={accent} />
    </div>
  );
}

function Spark({ accent }) {
  // Static sparkline path
  const pts = [12, 18, 14, 22, 19, 26, 24, 30, 27, 34, 32, 38].map((v, i) => `${i * 8},${44 - v}`).join(" ");
  return (
    <svg width="104" height="44" viewBox="0 0 104 44" className="sparkline" style={{ pointerEvents: "none" }}>
      <polyline points={pts} fill="none" stroke={accent ? "var(--accent-bright)" : "var(--fg-3)"} strokeWidth="1.2" />
    </svg>
  );
}

// ============= RevenueMonthlyCard · faturamento mês a mês do ano corrente =============
// Filtro próprio de operações (multi-seleção; vazio = todas). Hover/toque num mês mostra
// o crescimento vs mês anterior e vs mesmo mês do ano anterior. Carrega os dados sozinho
// (ano corrente + ano anterior) p/ ser reaproveitado no desktop e no mobile.
const _RM_MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const _RM_MONTHS_LONG = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const _rmBRL = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _rmShort = (v) => v >= 1e6 ? `${(v / 1e6).toFixed(1).replace(".", ",")}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : `${Math.round(v)}`;
const _rmAxis = (v) => v >= 1e6 ? `R$ ${(v / 1e6).toFixed(1).replace(".", ",")}M` : v >= 1000 ? `R$ ${Math.round(v / 1000)}k` : `R$ ${Math.round(v)}`;

function _rmGrowth(cur, prev) {
  if (!(prev > 0)) return null;
  return ((cur - prev) / prev) * 100;
}

// Data local → "YYYY-MM-DD" (meio-dia evita escorregar de dia em fuso/horário de verão).
const _rmIso = (y, m, d) => {
  const dt = new Date(y, m, d, 12);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
};
const _RM_PROJ_WEEKS = 8;

// Projeção por dia da semana: média de cada dia da semana nas últimas 8 semanas fechadas
// (até ontem; janela não recua antes do 1º dia com faturamento). Mês corrente = realizado
// até ontem + média dos dias restantes; próximo mês = soma das médias dos seus dias.
function _rmProjection(byDay, year, curMonth, today) {
  const dates = Object.keys(byDay).filter((k) => byDay[k] > 0).sort();
  if (!dates.length) return null;
  const first = dates[0];
  const sums = Array(7).fill(0), counts = Array(7).fill(0);
  for (let k = 1; k <= _RM_PROJ_WEEKS * 7; k++) {
    const iso = _rmIso(year, curMonth, today - k);
    if (iso < first) break;
    const wd = new Date(year, curMonth, today - k, 12).getDay();
    sums[wd] += byDay[iso] || 0;
    counts[wd] += 1;
  }
  const n = counts.reduce((s, c) => s + c, 0);
  if (n < 7) return null; // menos de uma semana de histórico
  const avgAll = sums.reduce((s, v) => s + v, 0) / n;
  const perWd = sums.map((s, i) => counts[i] ? s / counts[i] : avgAll);
  const sumFrom = (y, m, fromDay) => {
    const dim = new Date(y, m + 1, 0).getDate();
    let s = 0;
    for (let d = fromDay; d <= dim; d++) s += perWd[new Date(y, m, d, 12).getDay()];
    return s;
  };
  let doneCur = 0;
  for (let d = 1; d < today; d++) doneCur += byDay[_rmIso(year, curMonth, d)] || 0;
  const nextY = curMonth === 11 ? year + 1 : year;
  const nextM = (curMonth + 1) % 12;
  return { cur: doneCur + sumFrom(year, curMonth, today), next: sumFrom(nextY, nextM, 1), nextY, nextM, days: n };
}

function RevenueMonthlyCard({ compact = false, data, style }) {
  // `data` (de useRevenueYearRows) vem do Dashboard, que já usa a mesma série na projeção;
  // sem ele o card carrega sozinho.
  const own = useRevenueYearRows(!data);
  const { rows, loading, online } = data || own;
  const now = new Date();
  const year = now.getFullYear();
  const curMonth = now.getMonth(); // 0-11
  const [selected, setSelected] = useState([]); // [] = todas
  const [hover, setHover] = useState(null);     // índice do mês (0-11)
  const [width, setWidth] = useState(640);
  const wrapRef = useRef(null);
  const hatchId = useMemo(() => `rm-hatch-${Math.random().toString(36).slice(2, 8)}`, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading]);

  const ops = (MOCK.OPERATIONS || []).filter((o) => o.id !== "all");

  // { "YYYY-MM-DD": total } e { "YYYY-MM": total } das operações selecionadas.
  const { byDay, byMonth } = useMemo(() => {
    const sel = new Set(selected);
    const d = {}, m = {};
    for (const r of rows) {
      if (sel.size > 0 && !sel.has(r.operationId)) continue;
      d[r.date] = (d[r.date] || 0) + (r.revenue || 0);
      m[r.month] = (m[r.month] || 0) + (r.revenue || 0);
    }
    return { byDay: d, byMonth: m };
  }, [rows, selected]);

  const today = now.getDate();
  const proj = useMemo(() => _rmProjection(byDay, year, curMonth, today), [byDay, year, curMonth, today]);
  // Mesmo período (dia 1 até ontem) no mês corrente e no anterior — comparativo justo do mês parcial.
  const mtd = useMemo(() => {
    const pY = curMonth === 0 ? year - 1 : year, pM = (curMonth + 11) % 12;
    const pDim = new Date(pY, pM + 1, 0).getDate();
    let cur = 0, prev = 0;
    for (let d = 1; d < today; d++) {
      cur += byDay[_rmIso(year, curMonth, d)] || 0;
      if (d <= pDim) prev += byDay[_rmIso(pY, pM, d)] || 0;
    }
    return { cur, prev: prev > 0 ? prev : null };
  }, [byDay, year, curMonth, today]);

  const key = (y, mi) => `${y}-${String(mi + 1).padStart(2, "0")}`;
  const months = _RM_MONTHS.map((label, i) => {
    const prevY = i === 0 ? year - 1 : year;
    const prevM = i === 0 ? 11 : i - 1;
    const has = (k) => Object.prototype.hasOwnProperty.call(byMonth, k);
    const value = byMonth[key(year, i)] || 0;
    const projected = !proj ? null
      : i === curMonth ? Math.max(proj.cur, value)
      : (proj.nextY === year && i === proj.nextM) ? proj.next
      : null;
    return {
      i, label, projected,
      future: i > curMonth,
      partial: i === curMonth,
      value,
      prev: has(key(prevY, prevM)) ? byMonth[key(prevY, prevM)] : null,
      prevLabel: `${_RM_MONTHS_LONG[prevM]}${i === 0 ? `/${prevY}` : ""}`,
      yoy: has(key(year - 1, i)) ? byMonth[key(year - 1, i)] : null,
    };
  });
  const ytd = months.filter((m) => !m.future).reduce((s, m) => s + m.value, 0);
  // Mesmo trecho do ano anterior: meses fechados + dia 1 até hoje do mês corrente
  const ytdPrev = useMemo(() => {
    let s = 0;
    for (let i = 0; i < curMonth; i++) s += byMonth[key(year - 1, i)] || 0;
    for (let d = 1; d <= today; d++) s += byDay[_rmIso(year - 1, curMonth, d)] || 0;
    return s;
  }, [byDay, byMonth, year, curMonth, today]);
  const ytdGrowth = _rmGrowth(ytd, ytdPrev);

  const toggleOp = (id) => setSelected((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);

  // Geometria
  const H = compact ? 200 : 232;
  const pad = { top: 18, right: 4, bottom: 24, left: compact ? 40 : 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const maxV = Math.max(1, ...months.map((m) => Math.max(m.value, m.projected || 0, m.yoy || 0)));
  const { yMax, ticks } = _dashNiceScale(maxV, compact ? 2 : 3);
  const colW = plotW / 12;
  const barW = Math.max(6, Math.min(22, colW * 0.5));
  const y = (v) => pad.top + plotH - (v / yMax) * plotH;

  const hm = hover != null ? months[hover] : null;
  const tipLeft = hm ? Math.min(Math.max(pad.left + colW * hm.i + colW / 2, 120), width - 120) : 0;
  const barPath = (cx, h) => {
    const x0 = cx - barW / 2, x1 = cx + barW / 2, yb = y(0), yt = yb - h, r = Math.min(4, h, barW / 2);
    return `M${x0},${yb} L${x0},${yt + r} Q${x0},${yt} ${x0 + r},${yt} L${x1 - r},${yt} Q${x1},${yt} ${x1},${yt + r} L${x1},${yb} Z`;
  };
  const barH = (v) => v > 0 ? Math.max(2, plotH - (y(v) - pad.top)) : 0;
  const curProj = months[curMonth].projected;

  const chipStyle = (active) => ({
    display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0, height: 28,
    padding: "0 11px", borderRadius: 999, fontSize: 12.5, fontWeight: 500, cursor: "pointer", fontFamily: "inherit",
    border: `1px solid ${active ? "var(--fg-0)" : "var(--line)"}`,
    background: active ? "var(--fg-0)" : "var(--bg-1)",
    color: active ? "var(--bg-1)" : "var(--fg-2)",
  });

  // Linha do tooltip (fundo escuro): variação em texto, sem verde/vermelho
  const GrowthLine = ({ label, cur, base }) => {
    const g = _rmGrowth(cur, base);
    return (
      <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }}>
        <span style={{ opacity: 0.75 }}>{label}</span>
        <span className="tnum" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
          {g == null ? "—" : `${g >= 0 ? "▲ +" : "▼ −"}${Math.abs(g).toFixed(1).replace(".", ",")}%`}
        </span>
      </div>
    );
  };

  return (
    <section className="card" style={{ borderRadius: "var(--r-card)", display: "flex", flexDirection: "column", minWidth: 0, ...style }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: compact ? "16px 16px 0" : "20px 20px 0" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>Faturamento mês a mês</h2>
          <p style={{ margin: 0, fontSize: 12.5, color: "var(--fg-3)" }}>
            {year} comparado a {year - 1}{proj ? ` · ${_RM_MONTHS_LONG[curMonth]} projetado` : ""}
          </p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: compact ? "flex-start" : "flex-end", gap: 2 }}>
          <span style={{ fontSize: 12, color: "var(--fg-3)" }}>Acumulado do ano</span>
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="tnum" style={{ fontSize: 20, fontWeight: 600, letterSpacing: "-0.02em" }} title={_rmBRL(ytd)}>R$ {_dashMil(ytd)}</span>
            {ytdGrowth != null && <DashDelta pct={ytdGrowth} pill />}
          </span>
          {ytdGrowth != null && <span style={{ fontSize: 11.5, color: "var(--fg-3)" }}>vs mesmo trecho de {year - 1}</span>}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: compact ? "12px 16px 16px" : "14px 20px 18px", flex: 1 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: compact ? "nowrap" : "wrap", overflowX: compact ? "auto" : "visible", maxWidth: "100%" }}>
          <button type="button" style={chipStyle(selected.length === 0)} onClick={() => setSelected([])}>Todas</button>
          {ops.map((o) => (
            <button type="button" key={o.id} style={chipStyle(selected.includes(o.id))} onClick={() => toggleOp(o.id)}>
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: o.color }} />{o.name}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, fontSize: 12, color: "var(--fg-2)" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "var(--accent-bright)" }} />{year}</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 14, height: 2, borderRadius: 1, background: "var(--fg-2)" }} />{year - 1}</span>
          {proj && <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, border: "1.5px dashed var(--accent-bright)", background: "repeating-linear-gradient(135deg, var(--hatch) 0 3px, transparent 3px 6px)" }} />Projeção</span>}
        </div>

        {loading ? (
          <div className="skel" style={{ height: H, width: "100%", borderRadius: 12 }} />
        ) : !online ? (
          <div style={{ padding: "20px 0", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>Sem conexão com o banco.</div>
        ) : (
          <div ref={wrapRef} style={{ position: "relative", width: "100%" }} onMouseLeave={() => setHover(null)}>
            <svg width={width} height={H} style={{ display: "block", overflow: "visible" }} role="img"
              aria-label={`Faturamento mensal de ${year}, acumulado de ${_rmBRL(ytd)}${curProj != null ? `; ${_RM_MONTHS_LONG[curMonth]} projetado em ${_rmBRL(curProj)}` : ""}.`}>
              <defs>
                <pattern id={hatchId} patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
                  <rect width="3" height="6" fill="var(--hatch)" />
                </pattern>
              </defs>
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke={t === 0 ? "var(--line-strong)" : "var(--chart-grid)"} strokeWidth="1" />
                  <text x={pad.left - 6} y={y(t) + 3.5} textAnchor="end" fontSize="10.5" fill="var(--fg-3)" style={{ fontVariantNumeric: "tabular-nums" }}>{_dashMil(t)}</text>
                </g>
              ))}
              {months.map((m) => {
                const x0 = pad.left + colW * m.i;
                const cx = x0 + colW / 2;
                const h = barH(m.value);
                const ph = m.projected != null ? barH(m.projected) : 0;
                const active = hover === m.i;
                return (
                  <g key={m.i}>
                    {active && <rect x={x0 + 3} y={pad.top - 6} width={colW - 6} height={plotH + 6} rx="6" fill="var(--bg-2)" />}
                    {ph > 0 && (
                      <path d={barPath(cx, ph)} fill={`url(#${hatchId})`} stroke="var(--accent-bright)" strokeWidth="1.5" strokeDasharray="4 3" />
                    )}
                    {h > 0 && <path d={barPath(cx, h)} fill="var(--accent-bright)" />}
                    {m.yoy != null && m.yoy > 0 && (
                      <line x1={cx - barW / 2 - 4} x2={cx + barW / 2 + 4} y1={y(m.yoy)} y2={y(m.yoy)}
                        stroke="var(--fg-2)" strokeWidth="2" strokeLinecap="round" style={{ paintOrder: "stroke" }} />
                    )}
                    {ph > 0 && (
                      <text x={cx} y={y(m.projected) - 6} textAnchor="middle" fontSize="10.5" fontWeight="600"
                        fill="var(--accent-bright)" style={{ fontVariantNumeric: "tabular-nums" }}>≈{_rmShort(m.projected)}</text>
                    )}
                    <text x={cx} y={H - 6} textAnchor="middle" fontSize="10.5"
                      fill={m.partial ? "var(--fg-0)" : "var(--fg-3)"} fontWeight={m.partial ? 600 : 400}
                      opacity={m.future && m.projected == null ? 0.55 : 1}>{m.label}</text>
                    {(!m.future || m.projected != null) && (
                      <rect x={x0} y={pad.top} width={colW} height={plotH + pad.bottom} fill="transparent"
                        style={{ cursor: "pointer" }}
                        onMouseEnter={() => setHover(m.i)}
                        onClick={() => setHover((h0) => h0 === m.i ? null : m.i)} />
                    )}
                  </g>
                );
              })}
            </svg>
            {hm && (
              <div style={{
                position: "absolute", left: tipLeft, top: Math.max(0, y(Math.max(hm.value, hm.projected || 0, hm.yoy || 0)) - 14), transform: "translate(-50%, -100%)",
                width: 236, padding: "10px 12px", borderRadius: 10, pointerEvents: "none", zIndex: 5,
                background: "var(--tip-bg)", color: "var(--tip-fg)", boxShadow: "var(--shadow-float)",
                display: "flex", flexDirection: "column", gap: 4, fontSize: 12, lineHeight: 1.45,
              }}>
                <div style={{ fontWeight: 600, textTransform: "capitalize" }}>
                  {_RM_MONTHS_LONG[hm.i]} {year}{hm.partial ? " · em andamento" : hm.future ? " · projeção" : ""}
                </div>
                {hm.future ? (
                  <>
                    <_DashTipRow label="Projeção" value={`≈ ${_rmBRL(hm.projected)}`} strong />
                    <GrowthLine label={`vs projeção de ${hm.prevLabel}`} cur={hm.projected} base={curProj} />
                    <GrowthLine label={`vs ${_RM_MONTHS[hm.i].toLowerCase()}/${year - 1}`} cur={hm.projected} base={hm.yoy} />
                  </>
                ) : hm.partial ? (
                  <>
                    <_DashTipRow label="Até agora" value={_rmBRL(hm.value)} strong />
                    <GrowthLine label={`até ontem vs ${hm.prevLabel}`} cur={mtd.cur} base={mtd.prev} />
                    {hm.projected != null && (
                      <>
                        <_DashTipRow label="Projeção do mês" value={`≈ ${_rmBRL(hm.projected)}`} />
                        <GrowthLine label={`projeção vs ${hm.prevLabel}`} cur={hm.projected} base={hm.prev} />
                        <GrowthLine label={`projeção vs ${_RM_MONTHS[hm.i].toLowerCase()}/${year - 1}`} cur={hm.projected} base={hm.yoy} />
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <_DashTipRow label={String(year)} value={_rmBRL(hm.value)} strong />
                    {hm.yoy != null && <_DashTipRow label={String(year - 1)} value={_rmBRL(hm.yoy)} />}
                    <GrowthLine label={`vs ${hm.prevLabel}`} cur={hm.value} base={hm.prev} />
                    <GrowthLine label={`vs ${_RM_MONTHS[hm.i].toLowerCase()}/${year - 1}`} cur={hm.value} base={hm.yoy} />
                  </>
                )}
                {hm.projected != null && (
                  <div style={{ fontSize: 11, opacity: 0.7, borderTop: "1px solid color-mix(in srgb, var(--tip-fg) 18%, transparent)", paddingTop: 6, marginTop: 2 }}>
                    Projeção: média de cada dia da semana nos últimos {proj.days} dias
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

// ============= MonthlyConsumptionCard · consumo do mês até hoje vs média diária dos 3 meses =============
// Ex.: dia 10 → 01–10 deste mês vs (média diária dos 3 meses fechados com dados × 10 dias).
// Projeção = realizado + média diária × dias restantes (não extrapola o ritmo do mês, que
// no início é um punhado de requisições).
// Carrega os próprios dados (baixas 'out' dos últimos ~4 meses) p/ servir desktop e mobile.
const _MC_MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const _mcBRL = (v) => `R$ ${(Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const _mcQty = (qty, unit) => {
  const n = Number(qty) || 0;
  const intLike = unit === "un" || unit === "pc" || Number.isInteger(n);
  return `${n.toLocaleString("pt-BR", { minimumFractionDigits: intLike ? 0 : 1, maximumFractionDigits: intLike ? 0 : 1 })} ${unit || ""}`.trim();
};
const _mcPct = (cur, base) => (base > 0 ? ((cur - base) / base) * 100 : null);

// Δ% com seta · consumo/custo subindo = vermelho, caindo = verde.
function _McDelta({ pct, isNew, size = 11.5 }) {
  if (isNew) return <span className="tnum" style={{ fontSize: size, color: "var(--info)" }}>novo</span>;
  if (pct == null) return <span className="tnum" style={{ fontSize: size, color: "var(--fg-3)" }}>—</span>;
  const flat = Math.abs(pct) < 0.5;
  const color = flat ? "var(--fg-2)" : pct > 0 ? "var(--crit)" : "var(--ok)";
  return (
    <span className="tnum" style={{ fontSize: size, color, fontWeight: 600, whiteSpace: "nowrap" }}>
      {flat ? "= " : pct > 0 ? "▲ +" : "▼ −"}{Math.abs(pct).toFixed(flat ? 0 : 1).replace(".", ",")}%
    </span>
  );
}

function _mcWindows() {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const curStart = new Date(y, m, 1);
  const histStart = new Date(y, m - 3, 1); // 3 meses fechados: m-3, m-2, m-1
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const elapsedDays = (now - curStart) / 86400000;
  return { now, d, y, m, curStart, histStart, daysInMonth, elapsedDays };
}

// Dias com dados válidos nos 3 meses fechados: só meses com alguma baixa entram; o mais
// antigo deles conta a partir da 1ª baixa (sistema que começou no meio do mês não dilui a média).
function _mcHistDays(win, monthFirstMs) {
  let days = 0, first = true;
  for (let k = 3; k >= 1; k--) {
    const ms = new Date(win.y, win.m - k, 1);
    const firstMs = monthFirstMs[`${ms.getFullYear()}-${ms.getMonth()}`];
    if (firstMs == null) continue;
    const dim = new Date(ms.getFullYear(), ms.getMonth() + 1, 0).getDate();
    days += first ? dim - new Date(firstMs).getDate() + 1 : dim;
    first = false;
  }
  return days;
}

function MonthlyConsumptionCard({ compact = false }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [rows, setRows] = useState([]);
  const [win, setWin] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState("cost"); // cost | up | down
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setLoading(false); return; }
    const sess = (() => { try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1")); } catch { return null; } })();
    const tid = sess?.tenantId;
    if (!tid) { setLoading(false); return; }
    let cancelled = false, reloadTimer = null;
    const load = async () => {
      const w = _mcWindows(); // recalculado a cada carga — o "agora" anda
      const res = await dbListConsumptionMovements(tid, w.histStart.toISOString(), w.now.toISOString());
      if (cancelled) return;
      setWin(w);
      setRows(res.data || []);
      setLoading(false);
    };
    load();
    const unsub = dbSubscribeTable?.("stock_movements", tid, () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { if (!cancelled) load(); }, 400);
    });
    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      try { unsub?.(); } catch {}
    };
  }, [dbStatus.state, dbStatus.isOnline]);

  const data = useMemo(() => {
    if (!win) return null;
    const curStartMs = win.curStart.getTime();
    const items = {};
    const tot = { cur: 0, hist: 0 };
    const monthFirstMs = {}; // { "YYYY-M": 1ª baixa do mês } — define os meses com dados
    for (const mv of rows) {
      const t = new Date(mv.at).getTime();
      const it = items[mv.itemId] || (items[mv.itemId] = {
        id: mv.itemId, name: mv.name, unit: mv.unit,
        curQty: 0, curCost: 0, histQty: 0, histCost: 0,
      });
      if (t >= curStartMs) {
        it.curQty += mv.qty; it.curCost += mv.cost; tot.cur += mv.cost;
      } else {
        // Antes do mês corrente = histórico dos 3 meses fechados
        it.histQty += mv.qty; it.histCost += mv.cost; tot.hist += mv.cost;
        const dt = new Date(t), mk = `${dt.getFullYear()}-${dt.getMonth()}`;
        if (monthFirstMs[mk] == null || t < monthFirstMs[mk]) monthFirstMs[mk] = t;
      }
    }
    // Base de comparação = média diária × dias do mês até hoje (o dia de hoje conta inteiro:
    // as requisições são entregues de manhã). Estável desde o dia 1, ao contrário de comparar
    // com o mesmo trecho do mês anterior, que no início do mês é um punhado de horas.
    const histDays = _mcHistDays(win, monthFirstMs);
    const days = win.d, remaining = win.daysInMonth - win.d;
    const pace = win.elapsedDays > 0 ? win.daysInMonth / win.elapsedDays : 1; // fallback sem histórico
    const list = Object.values(items)
      .filter((it) => it.curQty > 0 || it.histQty > 0)
      .map((it) => {
        const dailyQty = histDays > 0 ? it.histQty / histDays : null;
        const expQty = dailyQty != null ? dailyQty * days : null;
        const expCost = histDays > 0 ? (it.histCost / histDays) * days : 0;
        const curUnit = it.curQty > 0 ? it.curCost / it.curQty : null;
        const histUnit = it.histQty > 0 ? it.histCost / it.histQty : null;
        return {
          ...it,
          dailyQty, expQty, expCost,
          qtyPct: expQty != null ? _mcPct(it.curQty, expQty) : null,
          isNew: it.histQty === 0 && it.curQty > 0,
          pricePct: curUnit != null && histUnit != null ? _mcPct(curUnit, histUnit) : null,
          share: tot.cur > 0 ? (it.curCost / tot.cur) * 100 : 0,
          projQty: dailyQty != null ? it.curQty + dailyQty * remaining : it.curQty * pace,
          avgQty: dailyQty != null ? dailyQty * win.daysInMonth : null,
        };
      });
    const daily = histDays > 0 ? tot.hist / histDays : null;
    const exp = daily != null ? daily * days : null;
    const proj = daily != null ? tot.cur + daily * remaining : tot.cur * pace;
    const avgMonth = daily != null ? daily * win.daysInMonth : null;
    return {
      list, histDays,
      total: {
        cur: tot.cur, exp, pct: exp != null ? _mcPct(tot.cur, exp) : null,
        daily, proj, avgMonth,
        projPct: avgMonth != null ? _mcPct(proj, avgMonth) : null,
      },
      ups: list.filter((x) => x.isNew || (x.qtyPct != null && x.qtyPct >= 0.5)).length,
      downs: list.filter((x) => x.qtyPct != null && x.qtyPct <= -0.5).length,
    };
  }, [rows, win]);

  const sorted = useMemo(() => {
    if (!data) return [];
    const l = [...data.list];
    // Altas/quedas ordenadas pelo impacto em R$ (variação de custo), não só pelo %.
    const diff = (x) => x.curCost - x.expCost;
    if (sort === "up") return l.filter((x) => diff(x) > 0).sort((a, b) => diff(b) - diff(a));
    if (sort === "down") return l.filter((x) => diff(x) < 0).sort((a, b) => diff(a) - diff(b));
    return l.filter((x) => x.curCost > 0).sort((a, b) => b.curCost - a.curCost);
  }, [data, sort]);
  const LIMIT = 10;
  const visible = showAll ? sorted : sorted.slice(0, LIMIT);

  const curLabel = win ? `01–${String(win.d).padStart(2, "0")} de ${_MC_MONTHS[win.m]}` : "";
  const baseLabel = data?.histDays > 0
    ? `vs média diária dos últimos 3 meses (${data.histDays} dias com dados) × ${win.d} ${win.d === 1 ? "dia" : "dias"}`
    : "sem histórico nos últimos 3 meses p/ comparar";

  const segBtn = (id, label) => (
    <button type="button" key={id} onClick={() => { setSort(id); setShowAll(false); }} style={{
      height: 28, padding: "0 11px", borderRadius: 999, fontSize: 12.5, fontWeight: 500, cursor: "pointer", flexShrink: 0, fontFamily: "inherit",
      border: `1px solid ${sort === id ? "var(--fg-0)" : "var(--line)"}`,
      background: sort === id ? "var(--fg-0)" : "var(--bg-1)",
      color: sort === id ? "var(--bg-1)" : "var(--fg-2)",
    }}>{label}</button>
  );

  const stat = (label, value, extra) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: "var(--fg-3)" }}>{label}</div>
      <div className="tnum" style={{ fontSize: compact ? 15 : 17, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--fg-0)", marginTop: 3, whiteSpace: "nowrap" }}>{value}</div>
      {extra && <div style={{ fontSize: 11, color: "var(--fg-3)", marginTop: 2, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>{extra}</div>}
    </div>
  );

  const priceTxt = (it) => it.pricePct == null || Math.abs(it.pricePct) < 0.5 ? null
    : `preço ${it.pricePct > 0 ? "+" : "−"}${Math.abs(it.pricePct).toFixed(0)}%`;

  const COLS = "minmax(0,1fr) 120px 120px 90px 170px";

  return (
    <div className="card">
      <div className="card-header" style={{ flexWrap: "wrap", gap: 10 }}>
        <div>
          <h3 className="card-title">Consumo do mês</h3>
          <span className="card-sub" style={{ display: "block", marginTop: 4 }}>
            {curLabel} {baseLabel}
          </span>
        </div>
        <div style={{ display: "flex", gap: 6, overflowX: "auto", maxWidth: "100%" }}>
          {segBtn("cost", "Maior custo")}
          {segBtn("up", "Maiores altas")}
          {segBtn("down", "Maiores quedas")}
        </div>
      </div>

      {loading ? (
        <div className="card-body"><div className="skel" style={{ height: 220, width: "100%" }} /></div>
      ) : !dbStatus.isOnline || !data ? (
        <div style={{ padding: 24, textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>DB offline</div>
      ) : (
        <>
          {/* Resumo */}
          <div style={{
            display: "grid", gridTemplateColumns: compact ? "1fr 1fr" : "repeat(4, 1fr)", gap: compact ? 12 : 16,
            padding: compact ? "12px 16px" : "16px 20px",
          }}>
            {stat("Consumido no mês", _mcBRL(data.total.cur),
              data.total.exp != null
                ? <><_McDelta pct={data.total.pct} size={11} /><span>vs {_mcBRL(data.total.exp)} esperado</span></>
                : <span>sem base de comparação</span>)}
            {stat("Projeção do mês", _mcBRL(data.total.proj),
              data.total.daily != null
                ? <><_McDelta pct={data.total.projPct} size={11} /><span>vs média mensal</span></>
                : <span>ritmo de {win.elapsedDays.toFixed(1).replace(".", ",")} de {win.daysInMonth} dias</span>)}
            {stat("Média diária · 3 meses", data.total.daily != null ? `${_mcBRL(data.total.daily)}/dia` : "—",
              data.total.daily != null && <span>≈ {_mcBRL(data.total.avgMonth)} no mês · {data.histDays} dias c/ dados</span>)}
            {stat("Itens", `${data.ups} ▲ · ${data.downs} ▼`,
              <span>acima · abaixo da média</span>)}
          </div>

          {/* Cabeçalho da tabela (desktop) */}
          {!compact && (
            <div style={{
              display: "grid", gridTemplateColumns: COLS, gap: 12,
              padding: "8px 20px", fontSize: 12, color: "var(--fg-3)", background: "var(--bg-2)",
              borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)",
            }}>
              <span>Item</span>
              <span style={{ textAlign: "right" }}>Este mês</span>
              <span style={{ textAlign: "right" }}>Esperado · média 3m</span>
              <span style={{ textAlign: "right" }}>Consumo</span>
              <span style={{ textAlign: "right" }}>Projeção · média mês</span>
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column" }}>
            {visible.length === 0 ? (
              <div style={{ padding: 24, textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>
                {sort === "up" ? "Nenhum item com consumo acima da média"
                  : sort === "down" ? "Nenhum item com consumo abaixo da média"
                  : "Sem consumo registrado no mês"}
              </div>
            ) : visible.map((it, i) => {
              const border = i < visible.length - 1 ? "1px solid var(--line-soft)" : "none";
              const price = priceTxt(it);
              const projVsAvg = _mcPct(it.projQty, it.avgQty);
              if (compact) {
                return (
                  <div key={it.id} style={{ padding: "10px 14px", borderBottom: border, display: "flex", flexDirection: "column", gap: 4 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                      <span style={{ minWidth: 0, fontSize: 13, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.name || "—"}</span>
                      <_McDelta pct={it.qtyPct} isNew={it.isNew} />
                    </div>
                    <div className="tnum" style={{ fontSize: 10.5, color: "var(--fg-2)", display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span>{_mcQty(it.curQty, it.unit)} · {_mcBRL(it.curCost)}</span>
                      <span style={{ color: "var(--fg-3)" }}>esp. {it.expQty != null ? _mcQty(it.expQty, it.unit) : "—"}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: "var(--fg-3)" }}>
                      proj. {_mcQty(it.projQty, it.unit)}{it.dailyQty != null ? ` · ${_mcQty(it.dailyQty, it.unit)}/dia` : ""}{price ? ` · ${price}` : ""}
                    </div>
                  </div>
                );
              }
              return (
                <div key={it.id} style={{ display: "grid", gridTemplateColumns: COLS, gap: 12, alignItems: "center", padding: "10px 20px", borderBottom: border }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.name || "—"}</div>
                    <div style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 2 }}>
                      {it.share.toFixed(1).replace(".", ",")}% do consumo do mês{price ? ` · ${price}` : ""}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div className="tnum" style={{ fontSize: 11.5, color: "var(--fg-0)" }}>{_mcBRL(it.curCost)}</div>
                    <div className="tnum" style={{ fontSize: 10.5, color: "var(--fg-2)" }}>{_mcQty(it.curQty, it.unit)}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div className="tnum" style={{ fontSize: 11.5, color: "var(--fg-2)" }}>{it.expQty != null ? _mcBRL(it.expCost) : "—"}</div>
                    <div className="tnum" style={{ fontSize: 10.5, color: "var(--fg-3)" }}>{it.expQty != null ? _mcQty(it.expQty, it.unit) : ""}</div>
                  </div>
                  <div style={{ textAlign: "right" }}><_McDelta pct={it.qtyPct} isNew={it.isNew} /></div>
                  <div style={{ textAlign: "right" }}>
                    <div className="tnum" style={{ fontSize: 11, color: "var(--fg-1)" }}>{_mcQty(it.projQty, it.unit)}</div>
                    <div style={{ fontSize: 10.5, color: "var(--fg-3)", display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <span className="tnum">média {it.avgQty != null ? _mcQty(it.avgQty, it.unit) : "—"}</span>
                      {projVsAvg != null && <_McDelta pct={projVsAvg} size={10} />}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {sorted.length > LIMIT && (
            <button type="button" className="btn" data-variant="ghost" data-size="sm"
              style={{ margin: "6px auto 10px", display: "flex" }}
              onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Mostrar menos" : `Ver todos (${sorted.length})`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function StockByCategoryCard({ stock = [], onClick, compact = false, style }) {
  const data = useMemo(() => {
    const byCat = {};
    let totalValue = 0;
    for (const it of stock) {
      // Saldo negativo conta como 0 — não deve abater o valor da categoria.
      const v = Math.max(0, Number(it.qty) || 0) * (Number(it.cost) || 0);
      const k = it.cat || "Sem categoria";
      byCat[k] = (byCat[k] || 0) + v;
      totalValue += v;
    }
    const arr = Object.entries(byCat).map(([cat, val]) => ({ cat, val })).sort((a, b) => b.val - a.val);
    return { arr, totalValue, totalItems: stock.length };
  }, [stock]);

  const top10 = data.arr.slice(0, 10);
  const max = top10[0]?.val || 1;

  return (
    <DashSection compact={compact} style={style}
      title="Estoque por categoria" sub={`10 maiores por valor · ${data.totalItems.toLocaleString("pt-BR")} insumos`}
      action={onClick ? <DashLink onClick={onClick}>Abrir estoque</DashLink> : null}>
      {top10.length === 0 ? (
        <div style={{ padding: "12px 0", textAlign: "center", color: "var(--fg-3)", fontSize: 13 }}>Sem itens cadastrados.</div>
      ) : (
        <div role="list" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {top10.map((g) => (
            <div key={g.cat} role="listitem" style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5 }}>
                <span style={{ color: "var(--fg-1)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={g.cat}>{g.cat}</span>
                <span className="tnum" style={{ color: "var(--fg-0)", fontWeight: 500, whiteSpace: "nowrap" }}>
                  {_dashBRL0(g.val)}
                  <span style={{ color: "var(--fg-3)", fontWeight: 400 }}> · {data.totalValue > 0 ? _dashPct((g.val / data.totalValue) * 100) : "—"}</span>
                </span>
              </div>
              <div style={{ height: 6, borderRadius: 3, background: "var(--band-0)", overflow: "hidden" }}>
                <div style={{ width: `${Math.max(1.5, (g.val / max) * 100)}%`, height: "100%", borderRadius: "0 3px 3px 0", background: "var(--accent-bright)" }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </DashSection>
  );
}

window.Dashboard               = Dashboard;
window.KpiCard                 = KpiCard;
window.StockFlowDetailModal    = StockFlowDetailModal;
window.computeDashboardMetrics = computeDashboardMetrics;
// Expostos p/ a versão mobile (MobileDashboard) — mesma lógica de negócio, layout próprio.
window.dashPeriodRange         = dashPeriodRange;
window.dashRangeYMD            = _dashRangeYMD;
window.computeComprasMes       = computeComprasMes;
window.fmtDeliverDur           = _fmtDeliverDur;
window.RevenueMonthlyCard      = RevenueMonthlyCard;
window.MonthlyConsumptionCard  = MonthlyConsumptionCard;
window.StockByCategoryCard     = StockByCategoryCard;
// Layout novo (redesign dez/2026) · compartilhados com o MobileDashboard
window.useRevenueYearRows      = useRevenueYearRows;
window.computeOpBreakdown      = computeOpBreakdown;
window.computeDashHealth       = computeDashHealth;
window.DashHealthCard          = DashHealthCard;
window.DashOpsCard             = DashOpsCard;
window.DashStockCard           = DashStockCard;
window.DashLogisticsCard       = DashLogisticsCard;

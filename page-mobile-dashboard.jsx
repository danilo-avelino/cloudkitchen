// page-mobile-dashboard.jsx — Dashboard no celular (≤480px). Tela dedicada dentro
// do MobileApp. Reaproveita a lógica e os blocos do desktop (computeDashHealth,
// computeOpBreakdown, DashHealthCard, DashOpsCard etc., expostos por page-dashboard.jsx)
// em modo `compact`, empilhados em coluna única.

// Totais de entradas/saídas de estoque no período (R$) — mesma fórmula do desktop.
function _mDashFlows(movements = []) {
  let entradas = 0, saidas = 0;
  for (const mv of movements) {
    const value = Math.abs(mv.delta || 0) * (mv.unitCost || 0);
    if (mv.kind === "in") entradas += value;
    else if (mv.kind === "out" || mv.kind === "loss" || mv.kind === "expiration") saidas += value;
    else if (mv.kind === "adjust") {
      if ((mv.delta || 0) > 0) entradas += value;
      else if ((mv.delta || 0) < 0) saidas += value;
    }
  }
  return { entradas, saidas };
}

const _M_PERIOD_OPTS = [
  { id: "1d", label: "Hoje" },
  { id: "yesterday", label: "Ontem" },
  { id: "7d", label: "7 dias" },
  { id: "30d", label: "30 dias" },
  { id: "mtd", label: "Mês" },
  { id: "lastmonth", label: "Mês passado" },
];

function MobileDashboard({ scope = "all", setPage }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [period, setPeriod] = useState("mtd");
  const [tenantId, setTenantId] = useState(null);
  const [pageLoading, setPageLoading] = useState(true);
  const [dbData, setDbData] = useState({
    revenue: [], revenuePrev: [], stock: [], inventories: [],
    periodMovements: [], cmvDaily: [], sharedSplits: {},
    dreCategories: [], dreSubcategories: [], financeEntries: [], fees: null,
  });
  const [deliveryTimes, setDeliveryTimes] = useState(null);

  // Resolve o tenant uma vez.
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setPageLoading(false); return; }
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext?.();
      if (cancelled) return;
      const tid = ctx?.tenant?.id;
      setTenantId(tid || null);
      if (!tid) setPageLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  // Carrega os dados do período + realtime (faturamento/saídas atualizam ao vivo).
  useEffect(() => {
    if (!dbStatus.isOnline || !tenantId) return;
    const tid = tenantId;
    let cancelled = false, reloadTimer = null;
    setPageLoading(true);

    const load = async () => {
      const { fromDate, fromISO, toISO, prevFromISO, prevToISO, toDate } = dashPeriodRange(period);
      const cmvFrom = fromISO.slice(0, 10), cmvTo = toISO.slice(0, 10);
      // Compras do mês: competência do mês inicial do período (mesmo critério do desktop).
      const financePeriod = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, "0")}`;

      const [revRes, revPrevRes, stockRes, invRes, movRes, cmvRes, dreCatRes, dreSubRes, finRes, feesRes] = await Promise.all([
        dbListRevenueEntries(tid, fromISO, toDate ? toISO : null),
        dbListRevenueEntries(tid, prevFromISO, prevToISO),
        dbListStockItems(tid),
        dbListInventories(tid),
        dbListStockMovements(tid, fromISO, toISO, { limit: 5000 }),
        dbListCmvDaily(tid, cmvFrom, cmvTo),
        dbListDreCategories?.(tid) || { data: null },
        dbListDreSubcategories?.(tid) || { data: null },
        dbListFinanceEntries?.(tid, financePeriod) || { data: null },
        dbDeliveryFees?.(tid, cmvFrom, cmvTo) || { data: null },
      ]);
      if (cancelled) return;

      // Splits das requisições de uso compartilhado — p/ ratear o CMV por operação.
      const movs = movRes.data || [];
      const reqIds = movs
        .filter((mv) => mv.referenceType === "kitchen_request" && mv.referenceId)
        .map((mv) => mv.referenceId);
      const splitsRes = await dbListSharedSplits?.(tid, reqIds) || { data: {} };
      if (cancelled) return;

      setDbData({
        revenue: revRes.data || [],
        revenuePrev: revPrevRes.data || [],
        stock: stockRes.data || [],
        inventories: invRes.data || [],
        periodMovements: movs,
        cmvDaily: cmvRes.data || [],
        sharedSplits: splitsRes.data || {},
        dreCategories: dreCatRes.data || [],
        dreSubcategories: dreSubRes.data || [],
        financeEntries: finRes.data || [],
        fees: feesRes.data || null,
      });
      setPageLoading(false);
    };

    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { if (!cancelled) load(); }, 400);
    };

    load();

    const unsubs = [
      dbSubscribeTable?.("revenue_entries", tid, scheduleReload),
      dbSubscribeTable?.("stock_movements", tid, scheduleReload),
      dbSubscribeTable?.("goods_receipts", tid, scheduleReload),
      dbSubscribeTable?.("finance_entries", tid, scheduleReload),
    ].filter(Boolean);

    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      unsubs.forEach((u) => { try { u(); } catch {} });
    };
  }, [dbStatus.isOnline, tenantId, period]);

  // Tempos gerais de delivery (Agilizone) · período + operação do header, como no desktop.
  useEffect(() => {
    if (!dbStatus.isOnline || !tenantId) { setDeliveryTimes(null); return; }
    let cancelled = false;
    (async () => {
      const [fromYMD, toYMD] = window.dashRangeYMD(period);
      const res = (await dbDeliveryTimeseries?.(tenantId, fromYMD, toYMD, scope === "all" ? null : scope, null, null)) || { data: null };
      if (!cancelled) setDeliveryTimes(res.data?.summary || null);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, tenantId, period, scope]);

  const dbOnline = !!dbStatus.isOnline;
  const go = (p) => setPage?.(p);

  // Mesmos números do desktop · série anual (projeção/mês a mês), CMV por operação e saúde financeira
  const yearData = window.useRevenueYearRows();
  const opRows = useMemo(
    () => window.computeOpBreakdown(dbData.cmvDaily, dbData.periodMovements, dbData.sharedSplits),
    [dbData.cmvDaily, dbData.periodMovements, dbData.sharedSplits],
  );
  const health = useMemo(
    () => window.computeDashHealth(scope, period, dbData, opRows, yearData.rows),
    [scope, period, dbData, opRows, yearData.rows],
  );
  const metrics = useMemo(() => window.computeDashboardMetrics(scope, period, dbData, dbOnline), [scope, period, dbData, dbOnline]);
  const flows = useMemo(() => _mDashFlows(dbData.periodMovements), [dbData.periodMovements]);
  const comprasMes = useMemo(() => window.computeComprasMes(dbData), [dbData.dreCategories, dbData.dreSubcategories, dbData.financeEntries]);
  const financeMonthLabel = new Date(`${window.dashRangeYMD(period)[0].slice(0, 7)}-01T00:00:00`).toLocaleDateString("pt-BR", { month: "long" });

  // Taxas/descontos de entrega · consolidado usa o total; operação usa a quebra por op.
  const isConsolidated = scope === "all";
  const feesData = dbData.fees;
  const feesForScope = !feesData ? null
    : (isConsolidated ? feesData.total : (feesData.byOperation?.[scope] || { clientCollected: 0, deliverymanPaid: 0, storeDiscount: 0, ifoodDiscount: 0 }));
  const hasFees = !!feesData && ((Number(feesData.total?.clientCollected) || 0) + (Number(feesData.total?.deliverymanPaid) || 0)) > 0;
  const hasDiscounts = !!feesData && ((Number(feesData.total?.storeDiscount) || 0) + (Number(feesData.total?.ifoodDiscount) || 0)) > 0;
  const dt = deliveryTimes;
  const hasDeliveryTimes = !!dt && (Number(dt.orders) || 0) > 0;

  return (
    <MobilePage>
      <SegTabs value={period} onChange={setPeriod} options={_M_PERIOD_OPTS} />
      <MobileScroll style={{ padding: "4px 0 24px", overflowX: "hidden" }}>
        {pageLoading ? (
          <div style={{ padding: 48, textAlign: "center", color: "var(--fg-3)", fontSize: 13 }}>Carregando dashboard…</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "12px 12px 0", minWidth: 0 }}>
            <window.DashHealthCard compact h={health} period={period} scope={scope} loading={false}
              yearRows={yearData.rows} yearLoading={yearData.loading} onOpen={go} />
            <window.DashOpsCard compact rows={opRows} dbOnline={dbOnline} onOpenCmv={() => go("cmv")} />
            {/* Valor/entradas/saídas abrem o Estoque: os modais de histórico são de desktop */}
            <window.DashStockCard compact stock={dbData.stock || []} flows={flows} comprasMes={comprasMes}
              financeMonthLabel={financeMonthLabel} inv={metrics.inv} alerts={metrics.alerts}
              onOpen={go} onOpenTop={() => go("stock")} onOpenFlow={() => go("stock")} />
            {(hasDeliveryTimes || hasFees || hasDiscounts) && (
              <window.DashLogisticsCard compact dt={dt} fees={feesForScope} onOpenTimes={() => go("delivery")} onOpen={go} />
            )}
            <window.RevenueMonthlyCard compact data={yearData} />
            <window.MonthlyConsumptionCard compact />
            <window.StockByCategoryCard compact stock={dbData.stock || []} onClick={() => go("stock")} />
          </div>
        )}
      </MobileScroll>
    </MobilePage>
  );
}

Object.assign(window, { MobileDashboard });

// page-mobile-dre.jsx — DRE & Fechamento no celular (≤480px). P&L empilhada +
// detalhamento por categoria (colapsável) + fechamento do mês. Read-focused.
// Reaproveita computeDreSummary (exportado por page-dre.jsx) e os helpers
// window.monthOf/findCategory/findSubcategory. Só online.

const _drBRL = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _drPct = (v, base) => base > 0 ? `${((v / base) * 100).toFixed(1)}%` : "—";
const _DR_MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const _drPeriodLabel = (p) => { const [y, m] = p.split("-"); return `${_DR_MONTHS[Number(m) - 1]}/${y}`; };
const _drCurPeriod = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
// 3 meses à frente + corrente + 23 anteriores (mesma janela do desktop; eram só 12 para trás).
const _drPeriodOptions = () => { const out = []; const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 3); for (let i = 0; i < 27; i++) { out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); d.setMonth(d.getMonth() - 1); } return out; };

function MobileDre() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tab, setTab] = useState("dre");
  const [period, setPeriod] = useState(_drCurPeriod());
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState("mock");
  const [pageLoading, setPageLoading] = useState(true);
  const [entries, setEntries] = useState([]);
  const [categories, setCategories] = useState([]);
  const [subcategories, setSubcategories] = useState([]);
  const [revenueEntries, setRevenueEntries] = useState([]);
  const [stockSnapshot, setStockSnapshot] = useState({ initial: 0, final: 0 });
  const [closedPeriods, setClosedPeriods] = useState([]);
  const [checklist, setChecklist] = useState([]);
  const [yearData, setYearData] = useState({});
  const [yearLoading, setYearLoading] = useState(false);
  const [impF, setImpF] = useState("all");
  const [busy, setBusy] = useState(false);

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
        const [catsRes, subsRes, entRes, snapRes, revRes, closedRes, checkRes] = await Promise.all([
          dbListDreCategories?.(tid) || { data: null },
          dbListDreSubcategories?.(tid) || { data: null },
          dbListFinanceEntries?.(tid, period) || { data: null },
          dbGetStockValueSnapshots?.(tid, period) || { data: null },
          dbListRevenueEntries?.(tid, rangeStart, rangeEnd) || { data: null },
          dbListClosedPeriods?.(tid) || { data: null },
          dbListClosingChecklist?.(tid, period) || { data: null },
        ]);
        if (cancelled) return;
        if (catsRes.data) { setCategories(catsRes.data); setSource("db"); }
        if (subsRes.data) setSubcategories(subsRes.data);
        if (entRes.data) setEntries(entRes.data);
        if (snapRes.data) setStockSnapshot(snapRes.data);
        if (revRes.data) setRevenueEntries(revRes.data);
        if (closedRes.data) setClosedPeriods(closedRes.data);
        if (checkRes.data) setChecklist(checkRes.data);
      } finally { if (!cancelled) setPageLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline, period]);

  const inPeriod = useMemo(() => entries.filter((e) => window.monthOf(e.comp) === period), [entries, period]);
  const summary = useMemo(() => {
    if (typeof window.computeDreSummary !== "function") return null;
    return window.computeDreSummary({ entries: inPeriod, categories, subcategories, period, stockSnapshot, revenueEntries, source });
  }, [inPeriod, categories, subcategories, period, stockSnapshot, revenueEntries, source]);

  const isClosed = closedPeriods.some((c) => c.period === period);

  // Comparativo anual · só carrega ao abrir a aba Fechamento (12 meses em paralelo).
  const year = period.slice(0, 4);
  useEffect(() => {
    if (tab !== "fechamento" || source !== "db" || !tenantId || typeof window.loadYearSummaries !== "function") return;
    let cancelled = false;
    setYearLoading(true);
    window.loadYearSummaries({ year, tenantId, categories, subcategories, source })
      .then((d) => { if (!cancelled) setYearData(d || {}); })
      .catch(() => { if (!cancelled) setYearData({}); })
      .finally(() => { if (!cancelled) setYearLoading(false); });
    return () => { cancelled = true; };
  }, [tab, year, tenantId, categories, subcategories, source]);

  // Mesma regra do desktop: item do checklist está resolvido se há lançamento ligado a ele no mês.
  const checklistForPeriod = useMemo(() => checklist
    .filter((c) => !c.startPeriod || c.startPeriod <= period)
    .map((c) => {
      const linked = inPeriod.filter((e) => e.checklistItemId === c.id);
      if (linked.length) return { ...c, status: "filled", actual: linked.reduce((a, e) => a + (Number(e.value) || 0), 0) };
      return c.status === "filled" ? { ...c, status: c.expected > 0 ? "estimated" : "pending", actual: null } : c;
    }), [checklist, inPeriod, period]);
  const closing = window.dreClosingData
    ? window.dreClosingData({ checklistForPeriod, closedPeriods, yearData, year, period })
    : { imp: [], months: [], kpis: [], done: 0, total: 0 };
  const pendImp = closing.total - closing.done;

  const doClose = async () => {
    if (busy) return; setBusy(true);
    try {
      const { error } = await dbClosePeriod(tenantId, period);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      const r = await dbListClosedPeriods?.(tenantId); if (r?.data) setClosedPeriods(r.data);
      window.showToast?.(`Mês ${_drPeriodLabel(period)} fechado`, { tone: "ok" });
    } finally { setBusy(false); }
  };
  const doReopen = async () => {
    if (busy) return; setBusy(true);
    try {
      const { error } = await dbReopenPeriod(tenantId, period);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      const r = await dbListClosedPeriods?.(tenantId); if (r?.data) setClosedPeriods(r.data);
      window.showToast?.(`Mês ${_drPeriodLabel(period)} reaberto`, { tone: "warn" });
    } finally { setBusy(false); }
  };

  if (pageLoading) return <PageLoading label="Carregando DRE…" variant="table" />;
  if (source !== "db") {
    return <MobilePage><div style={{ padding: 24 }}><div style={{ fontSize: 12.5, color: "var(--warn)", padding: "12px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 8 }}>DRE só fica disponível com Supabase online.</div></div></MobilePage>;
  }

  const rev = summary?.receita || 0;

  return (
    <MobilePage>
      <CkChips value={tab} onChange={setTab} tabs={[{ id: "dre", label: "DRE" }, { id: "fechamento", label: isClosed ? "Fechamento · fechado" : "Fechamento" }]} />
      <div style={{ padding: "10px 14px 6px" }}>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} style={{ ...mInput, height: 40 }}>
          {_drPeriodOptions().map((p) => <option key={p} value={p}>{_drPeriodLabel(p)}{closedPeriods.some((c) => c.period === p) ? " · fechado" : ""}</option>)}
        </select>
      </div>

      {tab === "dre" ? (
        <MobileScroll style={{ padding: "0 14px 16px" }}>
          {/* P&L */}
          <div style={{ borderRadius: 14, background: "var(--bg-1)", border: "1px solid var(--line)", overflow: "hidden", marginBottom: 14 }}>
            <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--line-soft)" }}>
              <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>DRE · {_drPeriodLabel(period)}</h2>
              <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Competência · {inPeriod.length} lançamentos</span>
            </div>
            <_PLine label="Receita bruta" value={summary?.receita} base={rev} strong />
            <_PLine label="(−) Deduções" value={-(summary?.deducoes || 0)} base={rev} dim />
            <_PLine label="= Receita líquida" value={summary?.receitaLiq} base={rev} accent />
            <_PLine label="(−) CMV / CPV" value={-(summary?.cogs || 0)} base={rev} dim />
            <_PLine label="= Lucro bruto" value={summary?.lucroBruto} base={rev} accent />
            <_PLine label="(−) Despesas operacionais" value={-(summary?.opex || 0)} base={rev} dim />
            <_PLine label="= Lucro líquido" value={summary?.lucroLiq} base={rev} result />
          </div>

          {/* CMV contábil */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 16 }}>
            <_DrTile label="Est. inicial" value={_drBRL(summary?.ei || 0)} />
            <_DrTile label="Compras" value={_drBRL(summary?.comprasTotal || 0)} />
            <_DrTile label="Est. final" value={_drBRL(summary?.ef || 0)} />
          </div>

          {/* Detalhamento por categoria */}
          <MSectionLabel>Detalhamento</MSectionLabel>
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            {categories
              .filter((c) => c.kind !== "revenue" && Math.abs(summary?.byCat?.[c.id]?.total || 0) > 0.005)
              .sort((a, b) => (a.order || 0) - (b.order || 0))
              .map((c) => (
                <DreCatCard key={c.id} cat={c} bucket={summary.byCat[c.id]} subcategories={subcategories} base={rev} />
              ))}
          </div>
        </MobileScroll>
      ) : (
        <>
          <MobileScroll style={{ paddingBottom: 16 }}>
            <CkMKpis items={closing.kpis} />
            <CkMTitle>Impeditivos de {_drPeriodLabel(period).split("/")[0].toLowerCase()}</CkMTitle>
            <CkChips value={impF} onChange={setImpF} tabs={[
              { id: "all", label: "Todos", count: closing.imp.length },
              { id: "open", label: "Pendentes", count: pendImp },
              { id: "ok", label: "Resolvidos", count: closing.done },
            ]} />
            <CkMList
              empty={closing.imp.length ? "Nada encontrado." : "Nenhum impeditivo marcado no checklist do Financeiro."}
              rows={closing.imp.filter((r) => impF === "all" || r.f === impF).map((r) => ({
                key: r.id, title: r.label, sub: r.sub,
                bg: r.late ? "var(--crit-soft)" : undefined,
                valueSub: <CkPill tone={r.f === "ok" ? "ok" : "crit"}>{r.f === "ok" ? "Resolvido" : "Impeditivo"}</CkPill>,
                actions: r.f === "open" ? [{ label: "Resolver", onClick: () => { window.location.hash = "#/financeiro"; } }] : [],
              }))}
            />
            <CkMTitle>Comparativo anual · {year}</CkMTitle>
            <CkMList
              empty={yearLoading ? "Carregando dados do ano…" : "Nenhum mês com dados neste ano."}
              rows={yearLoading ? [] : closing.months.map((m) => ({
                key: m.period, title: m.name,
                bg: m.period === period ? "var(--accent-soft)" : undefined,
                sub: m.receita > 0
                  ? `${_drBRL(m.receita)} · CMV ${_drPct(m.cogs, m.receita)} · margem ${_drPct(m.lucroLiq, m.receita)}`
                  : "sem receita lançada",
                value: <span style={{ color: m.lucroLiq < 0 ? "var(--crit)" : m.closed ? "var(--fg-0)" : "var(--fg-3)" }}>{_drBRL(m.lucroLiq)}</span>,
                valueSub: <CkPill tone={m.closed ? "ok" : "warn"}>{m.closed ? "Fechado" : "Aberto"}</CkPill>,
                onClick: () => setPeriod(m.period),
              }))}
            />
          </MobileScroll>
          <MobileBottomBar>
            {isClosed
              ? <button onClick={doReopen} disabled={busy} style={{ width: "100%", height: 50, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--warn-line)", color: "var(--warn)", fontSize: 14, fontWeight: 600 }}>{busy ? "Carregando…" : `Reabrir ${_drPeriodLabel(period).split("/")[0].toLowerCase()}`}</button>
              : <MPrimaryButton onClick={doClose} loading={busy} disabled={pendImp > 0}><I.Lock size={15} />{pendImp > 0 ? `Resolva ${pendImp} impeditivo(s) para fechar` : `Fechar ${_drPeriodLabel(period).split("/")[0].toLowerCase()}`}</MPrimaryButton>}
          </MobileBottomBar>
        </>
      )}
    </MobilePage>
  );
}

function _PLine({ label, value, base, strong, dim, accent, result }) {
  const v = Number(value) || 0;
  const color = result ? (v >= 0 ? "var(--ok)" : "var(--crit)") : accent ? "var(--fg-0)" : dim ? "var(--fg-2)" : "var(--fg-0)";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 16px", borderBottom: "1px solid var(--line-soft)", background: result ? "var(--accent-soft)" : accent ? "var(--bg-2)" : "transparent" }}>
      <span style={{ flex: 1, minWidth: 0, fontSize: result || accent ? 13.5 : 13, color: dim ? "var(--fg-3)" : "var(--fg-1)", fontWeight: result || accent || strong ? 600 : 400 }}>{label}</span>
      <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)", width: 46, textAlign: "right" }}>{base > 0 ? _drPct(v, base) : ""}</span>
      <span className="tnum" style={{ fontSize: result ? 15 : 13.5, fontWeight: result || accent || strong ? 600 : 500, color, width: 108, textAlign: "right" }}>{_drBRL(v)}</span>
    </div>
  );
}

function _DrTile({ label, value }) {
  return (
    <div style={{ padding: "10px 10px", borderRadius: 12, background: "var(--bg-1)", border: "1px solid var(--line)", minWidth: 0 }}>
      <div style={{ fontSize: 12, color: "var(--fg-3)" }}>{label}</div>
      <div className="tnum" style={{ fontSize: 14, fontWeight: 600, marginTop: 2, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{value}</div>
    </div>
  );
}

function DreCatCard({ cat, bucket, subcategories, base }) {
  const [open, setOpen] = useState(false);
  const total = bucket?.total || 0;
  const subs = subcategories.filter((s) => s.category === cat.id && ((bucket?.bySub?.[s.id]) != null));
  return (
    <div style={{ borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", overflow: "hidden" }}>
      <button onClick={() => setOpen((v) => !v)} style={{ width: "100%", padding: "11px 14px", background: "transparent", border: "none", display: "flex", alignItems: "center", gap: 10, textAlign: "left" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, color: "var(--fg-0)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cat.name}</span>
        <span style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-4)" }}>{base > 0 ? _drPct(total, base) : ""}</span>
        <span style={{ fontFamily: "var(--mono)", fontSize: 13, color: "var(--fg-0)", fontWeight: 600 }}>{_drBRL(total)}</span>
        <I.Chevron size={14} style={{ color: "var(--fg-3)", transform: open ? "rotate(180deg)" : "none", flexShrink: 0 }} />
      </button>
      {open && subs.length > 0 && (
        <div style={{ padding: "0 14px 8px" }}>
          {subs.map((s) => (
            <div key={s.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 0", borderTop: "1px solid var(--line-soft)" }}>
              <span style={{ width: 4, height: 4, borderRadius: 50, background: s.color || "var(--fg-4)", flexShrink: 0 }} />
              <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: "var(--fg-2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.name}</span>
              <span style={{ fontFamily: "var(--mono)", fontSize: 12, color: "var(--fg-1)" }}>{_drBRL(bucket.bySub[s.id] || 0)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

window.MobileDre = MobileDre;

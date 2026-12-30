// page-mobile-finance.jsx — Financeiro no celular (≤480px). Lançar despesas +
// checklist de fechamento. Receita mora no Faturamento (não entra aqui).
// Reaproveita helpers do desktop (window.fmt/monthOf/findCategory/…/getChecklistUrgency)
// e as funções db* (page-finance.jsx). Conciliação bancária fica no desktop.

const _fParse = (raw) => {
  if (raw === "" || raw == null) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  let s = String(raw).trim().replace(/\s+/g, "");
  if (!s) return 0;
  // "4.600" / "1.234.567" (só pontos em grupos de 3) = milhar BR, não R$ 4,60 — igual ao desktop.
  if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ""));
  const dp = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (dp >= 0) s = s.slice(0, dp).replace(/[.,]/g, "") + "." + s.slice(dp + 1);
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};
const _fBRL = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _fMonthOf = (comp) => String(comp || "").slice(0, 7);
const _fCurPeriod = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const _F_MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const _fDateBR = (iso) => { if (!iso) return "—"; const [y, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}`; };
const _fPeriodLabel = (p) => { const [y, m] = p.split("-"); return `${_F_MONTHS[Number(m) - 1]}/${y}`; };
// 3 meses à frente + corrente + 23 anteriores (mesma janela do desktop). Eram só 12
// para trás: lançamento com competência fora disso não tinha mês selecionável.
const _fPeriodOptions = () => {
  const out = []; const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + 3);
  for (let i = 0; i < 27; i++) { const p = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; out.push(p); d.setMonth(d.getMonth() - 1); }
  return out;
};
// Data dentro do período com o dia limitado ao fim do mês (vencimento dia 31 em
// setembro → 30/09; antes "2026-09-31", que o banco recusa).
const _fDateIn = (period, day) => {
  const [y, m] = period.split("-").map(Number);
  const d = Math.min(Math.max(1, Number(day) || 15), new Date(y, m, 0).getDate());
  return `${period}-${String(d).padStart(2, "0")}`;
};
// Toast pós-salvar: avisa quando a competência caiu fora do mês exibido — o lançamento
// sai da lista e, sem aviso, parecia perdido e era relançado (duplicado na DRE).
const _fToastSaved = (msg, comp, period) => {
  const ym = _fMonthOf(comp);
  if (ym && ym !== period) window.showToast?.(`${msg} com competência ${_fPeriodLabel(ym)} — entra na DRE e na lista desse mês, não de ${_fPeriodLabel(period)}`, { tone: "warn", ttl: 7000 });
  else window.showToast?.(msg, { tone: "ok" });
};

function MobileFinance() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tab, setTab] = useState("geral"); // geral | entries | checklist | reconcile
  const [q, setQ] = useState("");
  const [st, setSt] = useState("all");
  const [chkF, setChkF] = useState("open");
  const [period, setPeriod] = useState(_fCurPeriod());
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState("mock");
  const [pageLoading, setPageLoading] = useState(true);
  const [entries, setEntries] = useState([]);
  const [categories, setCategories] = useState([]);
  const [subcategories, setSubcategories] = useState([]);
  const [checklist, setChecklist] = useState([]);
  const [form, setForm] = useState(null);     // { edit?: entry }
  const [fillItem, setFillItem] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);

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
        const [catsRes, subsRes, entRes, chkRes] = await Promise.all([
          dbListDreCategories?.(tid) || { data: null },
          dbListDreSubcategories?.(tid) || { data: null },
          dbListFinanceEntries?.(tid, period) || { data: null },
          dbListClosingChecklist?.(tid, period) || { data: null },
        ]);
        if (cancelled) return;
        if (catsRes.data) { setCategories(catsRes.data); setSource("db"); }
        if (subsRes.data) setSubcategories(subsRes.data);
        if (entRes.data) setEntries(entRes.data);
        if (chkRes.data) setChecklist(chkRes.data);
      } finally { if (!cancelled) setPageLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline, period]);

  // Lista por mês de PAGAMENTO (conferir extrato/fatura) — igual ao desktop. DRE e
  // checklist seguem por competência (`inPeriod`).
  const [dateBasis, setDateBasis] = useState("comp");
  const [paidEntries, setPaidEntries] = useState([]);
  useEffect(() => {
    if (dateBasis !== "paid" || !tenantId) return;
    let cancelled = false;
    dbListFinanceEntriesByPayment?.(tenantId, period).then((r) => { if (!cancelled && r?.data) setPaidEntries(r.data); });
    return () => { cancelled = true; };
  }, [dateBasis, tenantId, period]);

  const refetchEntries = async () => {
    const [r, p] = await Promise.all([
      dbListFinanceEntries?.(tenantId, period),
      dateBasis === "paid" ? dbListFinanceEntriesByPayment?.(tenantId, period) : null,
    ]);
    if (r?.data) setEntries(r.data);
    if (p?.data) setPaidEntries(p.data);
  };
  const refetchChecklist = async () => { const r = await dbListClosingChecklist?.(tenantId, period); if (r?.data) setChecklist(r.data); };

  const findSub = (id) => subcategories.find((s) => s.id === id);
  const findCat = (id) => categories.find((c) => c.id === id);

  const inPeriod = useMemo(() => entries.filter((e) => _fMonthOf(e.comp) === period), [entries, period]);
  const dateKey = dateBasis === "paid" ? "paid" : "comp";
  const listEntries = useMemo(() => dateBasis === "paid"
    ? (tenantId ? paidEntries : entries).filter((e) => _fMonthOf(e.paid) === period)
    : inPeriod, [dateBasis, tenantId, paidEntries, entries, inPeriod, period]);

  const expenseEntries = useMemo(() => listEntries.filter((e) => {
    const sub = findSub(e.cat); if (!sub) return false;
    const cat = findCat(sub.category); if (!cat || cat.kind === "revenue") return false;
    if (e.auto || sub.autofeed) return false;
    return true;
  }).sort((a, b) => String(b[dateKey] || "").localeCompare(String(a[dateKey] || ""))), [listEntries, subcategories, categories, dateKey]);

  const checklistForPeriod = useMemo(() => {
    const visible = checklist.filter((c) => !c.startPeriod || c.startPeriod <= period);
    return visible.map((c) => {
      const linked = inPeriod.filter((e) => e.checklistItemId === c.id);
      if (linked.length > 0) return { ...c, status: "filled", actual: linked.reduce((s, e) => s + (Number(e.value) || 0), 0), entryIds: linked.map((e) => e.id) };
      if (c.status === "filled" && (!c.entryIds || c.entryIds.length === 0)) return { ...c, status: c.expected > 0 ? "estimated" : "pending", actual: null, entryIds: [] };
      return c;
    });
  }, [checklist, inPeriod, period]);

  const pendingCount = checklistForPeriod.filter((c) => c.required && c.status !== "filled").length;

  // ===== handlers (mesma lógica db* do desktop) =====
  const addEntry = async (e) => {
    if (source === "db" && tenantId) {
      const { error } = await dbInsertFinanceEntry(tenantId, e);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
      await refetchEntries(); _fToastSaved("Lançamento salvo", e.comp, period); return true;
    }
    setEntries((p) => [{ ...e, id: "LAN-" + Date.now() }, ...p]); window.showToast?.("Salvo (offline)", { tone: "warn" }); return true;
  };
  const updateEntry = async (id, patch) => {
    if (source === "db" && tenantId) {
      const { error } = await dbUpdateFinanceEntry(id, patch);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
      await refetchEntries(); _fToastSaved("Lançamento atualizado", patch.comp, period); return true;
    }
    setEntries((p) => p.map((x) => x.id === id ? { ...x, ...patch } : x)); return true;
  };
  const deleteEntry = async (id) => {
    if (source === "db" && tenantId) {
      const { error } = await dbDeleteFinanceEntry(id);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      await refetchEntries();
    } else setEntries((p) => p.filter((x) => x.id !== id));
    window.showToast?.("Lançamento excluído", { tone: "warn" });
  };
  const fillChecklistItem = async ({ item, value, comp, paid, status }) => {
    const desc = `${item.label} · ${period.replace("-", "/")}`;
    const checklistItemId = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(item.id)) ? item.id : null;
    const draft = { cat: item.cat, desc, value, comp, paid, status, checklistItemId };
    if (source === "db" && tenantId) {
      const { error } = await dbInsertFinanceEntry(tenantId, draft);
      // Retorna false p/ o form NÃO fechar — antes fechava mesmo com erro e o
      // lançamento parecia salvo.
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
      await refetchEntries();
    } else setEntries((p) => [{ ...draft, id: "LAN-" + Date.now() }, ...p]);
    _fToastSaved("Lançamento salvo", comp, period);
    return true;
  };
  // Preenche o item vinculando lançamentos que já existem no mês (mesma subcategoria),
  // sem criar outra despesa — igual ao desktop.
  const linkChecklistItem = async ({ item, entryIds }) => {
    if (source === "db" && tenantId) {
      let failed = null;
      for (const id of entryIds) {
        const { error } = await dbUpdateFinanceEntry(id, { checklistItemId: item.id });
        if (error) { failed = error; break; }
      }
      await refetchEntries();
      if (failed) { window.showToast?.(`Erro ao vincular: ${failed.message}`, { tone: "crit", ttl: 4500 }); return false; }
    } else setEntries((p) => p.map((x) => entryIds.includes(x.id) ? { ...x, checklistItemId: item.id } : x));
    window.showToast?.(`${item.label} preenchido com ${entryIds.length} lançamento(s) existente(s)`, { tone: "ok" });
    return true;
  };

  if (pageLoading) return <PageLoading label="Carregando financeiro…" variant="table" />;

  return (
    <MobilePage>
      <CkChips value={tab} onChange={setTab} tabs={[
        { id: "geral", label: "Visão geral" },
        { id: "entries", label: "Lançamentos", count: expenseEntries.length },
        { id: "checklist", label: "Contas do mês", count: pendingCount || undefined },
        { id: "reconcile", label: "Conciliação" },
      ]} />

      <div style={{ padding: "10px 14px 6px" }}>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} style={{ ...mInput, height: 40 }}>
          {_fPeriodOptions().map((p) => <option key={p} value={p}>{_fPeriodLabel(p)}</option>)}
        </select>
      </div>

      {tab === "geral" ? (
        <>
          <MobileScroll style={{ padding: "2px 14px 16px" }}>
            <FinanceMobileOverview
              ov={window.financeOverview({ entries: inPeriod, checklist: checklistForPeriod, subcategories, categories, period })}
              onFill={setFillItem} onEditEntry={(e) => setForm({ edit: e })} />
          </MobileScroll>
          <MobileBottomBar>
            <MPrimaryButton onClick={() => setForm({})}><I.Plus size={16} />Novo lançamento</MPrimaryButton>
          </MobileBottomBar>
        </>
      ) : tab === "entries" ? (() => {
        const { sorted, counts, kpis } = window.financeEntriesData({ entries: listEntries, subcategories, categories, dateBasis, period });
        const nq = q.trim();
        const rows = sorted.filter((e) => (st === "all" || e.status === st) && (!nq || [e.desc, findSub(e.cat)?.name].some((t) => window.fuzzyMatch(t, nq))));
        return (
          <>
            <MobileScroll style={{ padding: "0 0 16px" }}>
              <CkMSearch value={q} onChange={setQ} placeholder="Buscar despesa" />
              <CkMKpis items={kpis} />
              <CkMTitle right={
                <CkSeg ariaLabel="Mês por" value={dateBasis} onChange={setDateBasis} options={[{ id: "comp", label: "Competência" }, { id: "paid", label: "Pagamento" }]} />
              }>Lançamentos</CkMTitle>
              <CkChips value={st} onChange={setSt} style={{ padding: "0 14px 10px", borderBottom: "none" }} tabs={[
                { id: "all", label: "Todos", count: counts.all },
                { id: "pending", label: "Pendente", count: counts.pending },
                { id: "scheduled", label: "Agendado", count: counts.scheduled },
                { id: "paid", label: "Pago", count: counts.paid },
              ]} />
              <CkMList
                empty={sorted.length === 0 ? "Sem despesas neste mês. Receitas ficam em Faturamento." : "Nada encontrado."}
                rows={rows.map((e) => {
                  const m = window.FIN_STATUS[e.status] || window.FIN_STATUS.pending;
                  return {
                    key: e.id, onClick: () => setForm({ edit: e }),
                    title: e.desc,
                    sub: `${findSub(e.cat)?.name || "—"} · ${dateBasis === "paid" ? "pago" : "comp."} ${_fDateBR(dateBasis === "paid" ? e.paid : e.comp)}`,
                    value: _fBRL(e.value),
                    valueSub: <CkPill tone={m.tone} dot>{m.label}</CkPill>,
                  };
                })} />
            </MobileScroll>
            <MobileBottomBar>
              <MPrimaryButton onClick={() => setForm({})}><I.Plus size={16} />Lançar despesa</MPrimaryButton>
            </MobileBottomBar>
          </>
        );
      })() : tab === "checklist" ? (() => {
        const { rows, counts, kpis } = window.financeChecklistData({ checklist: checklistForPeriod, period });
        const vis = rows.filter((r) => chkF === "all" || (chkF === "open" ? !r.filled : r.filled));
        return (
          <MobileScroll style={{ padding: "0 0 16px" }}>
            <CkMKpis items={kpis} />
            <CkMTitle>Checklist de {_fPeriodLabel(period).toLowerCase()}</CkMTitle>
            <CkChips value={chkF} onChange={setChkF} style={{ padding: "0 14px 10px", borderBottom: "none" }} tabs={[
              { id: "all", label: "Todas", count: counts.all },
              { id: "open", label: "A lançar", count: counts.open },
              { id: "ok", label: "Lançadas", count: counts.ok },
            ]} />
            <CkMList
              empty={checklistForPeriod.length === 0 ? "Sem contas recorrentes cadastradas." : "Nada neste filtro."}
              rows={vis.map(({ c, st: cs, filled, late }) => ({
                key: c.id,
                bg: late ? "var(--crit-soft)" : undefined,
                title: c.label,
                sub: [findSub(c.cat)?.name, c.due ? `dia ${c.due}` : "variável", _fBRL(filled && c.actual != null ? c.actual : (c.expected || 0))].filter(Boolean).join(" · "),
                valueSub: <CkPill tone={cs.tone} dot>{cs.label}</CkPill>,
                actions: filled ? [] : [{ label: "Lançar", onClick: () => setFillItem(c) }],
              }))} />
          </MobileScroll>
        );
      })() : (
        <MobileScroll style={{ padding: "0 0 16px" }}>
          {window.Conciliacao ? <window.Conciliacao period={period} mobile /> : null}
        </MobileScroll>
      )}

      {form && (
        <FinanceEntryForm
          initial={form.edit || null}
          categories={categories} subcategories={subcategories} period={period}
          onClose={() => setForm(null)}
          onSave={async (draft) => { const ok = form.edit ? await updateEntry(form.edit.id, draft) : await addEntry(draft); if (ok) setForm(null); return ok; }}
          onDelete={form.edit ? () => setConfirmDel(form.edit) : null}
        />
      )}
      {fillItem && (
        <FinanceFillForm
          item={fillItem} categories={categories} subcategories={subcategories} period={period}
          candidates={inPeriod.filter((e) => !e.checklistItemId && !e.auto && e.cat === fillItem.cat)}
          onClose={() => setFillItem(null)}
          onSave={async (d) => { if (await fillChecklistItem(d)) setFillItem(null); }}
          onLink={async (d) => { if (await linkChecklistItem(d)) setFillItem(null); }}
        />
      )}
      {confirmDel && (
        <BottomSheet title="Excluir lançamento?" subtitle={confirmDel.desc} onClose={() => setConfirmDel(null)}
          footer={
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setConfirmDel(null)} style={{ flex: 1, height: 50, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14, fontWeight: 600 }}>Voltar</button>
              <button onClick={async () => { const id = confirmDel.id; setConfirmDel(null); setForm(null); await deleteEntry(id); }} style={{ flex: 1, height: 50, borderRadius: 10, background: "var(--crit)", border: "none", color: "#fff", fontSize: 14, fontWeight: 600 }}>Excluir</button>
            </div>
          }>
          <div style={{ fontSize: 13, color: "var(--fg-2)" }}>Remove <strong>{confirmDel.desc}</strong> ({_fBRL(confirmDel.value)}). Não pode ser desfeito.</div>
        </BottomSheet>
      )}
    </MobilePage>
  );
}

// Visão geral no celular · despesas do mês, a pagar em 7 dias e a receber (em breve).
function FinanceMobileOverview({ ov, onFill, onEditEntry }) {
  const card = { background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden" };
  const h2 = { margin: 0, padding: "18px 2px 8px", display: "flex", fontSize: 13, fontWeight: 600, color: "var(--fg-2)" };
  return (
    <>
      <section style={{ ...card, marginTop: 4, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 12.5, fontWeight: 500, color: "var(--fg-3)" }}>Despesas do mês · {ov.count} lançamentos</h2>
        <span className="tnum" style={{ marginTop: -6, fontSize: 30, fontWeight: 600, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>{_fBRL(ov.total).replace(/,\d\d$/, "")}</span>
        {[["Pagas", ov.paidT, "var(--ok)"], ["Agendadas", ov.schedT, "var(--info)"], ["Pendentes", ov.pendT, "var(--warn)"]].map(([l, v, c]) => (
          <div key={l} style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
            <span style={{ color: "var(--fg-2)", display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />{l}</span>
            <span className="tnum" style={{ fontWeight: 600 }}>{_fBRL(v)}</span>
          </div>
        ))}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 14 }}>
          <span style={{ color: "var(--fg-2)" }}>Saldo bancário</span><CkPill tone="neutral">em breve</CkPill>
        </div>
        {ov.overdueN > 0 && (
          <div style={{ padding: "10px 12px", borderRadius: 10, background: "var(--crit-soft)", color: "var(--crit)", fontSize: 13, lineHeight: 1.45 }}>
            {ov.overdueN} {ov.overdueN === 1 ? "conta do mês venceu" : "contas do mês venceram"} sem lançamento.
          </div>
        )}
      </section>

      <h2 style={h2}>A pagar · 7 dias<span style={{ flex: 1 }} /><span className="tnum">{_fBRL(ov.payT)}</span></h2>
      <div style={card}>
        {ov.payList.length === 0 && <div style={{ padding: 16, fontSize: 13, color: "var(--fg-3)" }}>Nada vencendo nos próximos 7 dias.</div>}
        {ov.payList.map((r) => {
          const b = window.financeDueBadge(r);
          return (
            <div key={r.kind + r.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--line-soft)" }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 14.5, fontWeight: 500 }}>{r.label}</span>
                <span className="tnum" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 2, fontSize: 12.5, color: "var(--fg-3)" }}><CkPill tone={b.tone}>{b.label}</CkPill>{r.cat}</span>
              </span>
              <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                <span className="tnum" style={{ fontSize: 14.5, fontWeight: 600 }}>{r.value > 0 ? _fBRL(r.value) : "—"}</span>
                <button type="button" onClick={() => r.kind === "bill" ? onFill(r.item) : onEditEntry(r.entry)}
                  style={{ height: 44, padding: "0 16px", borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", fontSize: 14, fontWeight: 600, color: "var(--fg-0)" }}>
                  {r.kind === "bill" ? "Lançar" : "Abrir"}
                </button>
              </span>
            </div>
          );
        })}
      </div>

      <h2 style={h2}>A receber · 7 dias<span style={{ flex: 1 }} /><CkPill tone="neutral">em breve</CkPill></h2>
      <div style={{ ...card, padding: "12px 16px", fontSize: 13, color: "var(--fg-2)", lineHeight: 1.5 }}>
        Repasses dos canais e recebíveis de cartão aparecem aqui quando a integração bancária estiver ativa.
      </div>
    </>
  );
}

// Select de subcategoria agrupado por categoria DRE (exclui receita e autofeed).
function _FinSubSelect({ categories, subcategories, value, onChange }) {
  const revenueCatIds = new Set(categories.filter((c) => c.kind === "revenue").map((c) => c.id));
  const pickable = subcategories.filter((s) => !revenueCatIds.has(s.category) && !s.autofeed);
  const cats = categories.filter((c) => c.kind !== "revenue").sort((a, b) => (a.order || 0) - (b.order || 0));
  return (
    <select value={value || ""} onChange={(e) => onChange(e.target.value)} style={mInput}>
      {!value && <option value="" disabled>— Selecione —</option>}
      {cats.map((c) => {
        const subs = pickable.filter((s) => s.category === c.id);
        if (subs.length === 0) return null;
        return <optgroup key={c.id} label={c.name}>{subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>;
      })}
    </select>
  );
}

function FinanceEntryForm({ initial, categories, subcategories, period, onClose, onSave, onDelete }) {
  const isEdit = !!initial;
  const today = new Date(); const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const revenueCatIds = new Set(categories.filter((c) => c.kind === "revenue").map((c) => c.id));
  const pickable = subcategories.filter((s) => !revenueCatIds.has(s.category) && !s.autofeed);
  const defaultCat = pickable.find((s) => /fornecedor/i.test(s.name || ""))?.id || pickable[0]?.id;
  // Hoje se o mês exibido é o corrente; senão dia 15 do mês exibido (igual ao desktop).
  const defaultDate = _fMonthOf(todayStr) === period ? todayStr : _fDateIn(period, 15);
  const [cat, setCat] = useState(initial?.cat || defaultCat);
  const [desc, setDesc] = useState(initial?.desc || "");
  const [value, setValue] = useState(initial?.value != null ? Number(initial.value).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
  const [comp, setComp] = useState(initial?.comp || defaultDate);
  const [paid, setPaid] = useState(initial?.paid || defaultDate);
  const [status, setStatus] = useState(initial?.status || "paid");
  const [saving, setSaving] = useState(false);

  const parsed = _fParse(value);
  const valid = desc.trim() && parsed > 0 && cat && comp;
  const submit = async () => { if (saving || !valid) return; setSaving(true); try { await onSave({ cat, desc: desc.trim(), value: parsed, comp, paid, status }); } finally { setSaving(false); } };

  return (
    <FullSheet
      title={isEdit ? "Editar lançamento" : "Novo lançamento"}
      subtitle={parsed > 0 ? `Despesa · ${_fBRL(parsed)}` : "A DRE usa a data de competência"}
      onBack={saving ? undefined : onClose}
      footer={<MPrimaryButton onClick={submit} disabled={!valid} loading={saving}>{isEdit ? "Salvar" : "Salvar lançamento"}</MPrimaryButton>}
    >
      <MField label="Descrição"><input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Ex.: Aluguel cozinha" autoFocus style={mInput} /></MField>
      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}><MField label="Valor (R$)"><input value={value} inputMode="decimal" onChange={(e) => setValue(e.target.value)} placeholder="0,00" style={mInput} /></MField></div>
        <div style={{ flex: 1 }}><MField label="Status">
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={mInput}>
            <option value="paid">Pago</option><option value="scheduled">Agendado</option><option value="pending">Pendente</option>
          </select>
        </MField></div>
      </div>
      <MField label="Subcategoria"><_FinSubSelect categories={categories} subcategories={subcategories} value={cat} onChange={setCat} /></MField>
      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}><MField label="Competência" hint={comp && _fMonthOf(comp) !== period ? <_FinOutOfPeriod comp={comp} period={period} /> : "Mês contábil (DRE)"}><input type="date" value={comp} onChange={(e) => setComp(e.target.value)} style={mInput} /></MField></div>
        <div style={{ flex: 1 }}><MField label="Pagamento"><input type="date" value={paid} onChange={(e) => setPaid(e.target.value)} style={mInput} /></MField></div>
      </div>
      {initial?.id && <window.BolComprovanteDaDespesa entryId={initial.id} />}
      {isEdit && onDelete && (
        <button onClick={onDelete} style={{ marginTop: 8, width: "100%", height: 48, borderRadius: 10, background: "transparent", border: "1px solid var(--crit-line)", color: "var(--crit)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
          <I.Trash size={15} />Excluir lançamento
        </button>
      )}
    </FullSheet>
  );
}

// Aviso de competência fora do mês exibido (o lançamento sai da lista deste mês).
function _FinOutOfPeriod({ comp, period, children }) {
  const ym = _fMonthOf(comp);
  if (!ym || ym === period) return null;
  return <span style={{ color: "var(--warn)" }}>Vai para a DRE de {_fPeriodLabel(ym)} — não aparece em {_fPeriodLabel(period)}.{children}</span>;
}

// `candidates`: lançamentos do mês na mesma subcategoria e sem vínculo com o checklist
// — permitem preencher o item vinculando o que já foi lançado (modo "link").
function FinanceFillForm({ item, categories, subcategories, period, candidates = [], onClose, onSave, onLink }) {
  const sub = subcategories.find((s) => s.id === item.cat);
  const parent = sub ? categories.find((c) => c.id === sub.category) : null;
  const dueDate = _fDateIn(period, item.due || 15);
  const [value, setValue] = useState(item.expected ? Number(item.expected).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
  const [comp, setComp] = useState(dueDate);
  const [paid, setPaid] = useState(dueDate);
  const [status, setStatus] = useState("paid");
  const [mode, setMode] = useState("new"); // "new" cria lançamento · "link" vincula existentes
  const [linkIds, setLinkIds] = useState([]);
  const [saving, setSaving] = useState(false);
  const parsed = _fParse(value);
  const linkedTotal = candidates.filter((e) => linkIds.includes(e.id)).reduce((s, e) => s + (Number(e.value) || 0), 0);
  const canSubmit = mode === "link" ? linkIds.length > 0 : parsed > 0;
  const submit = async () => {
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      if (mode === "link") await onLink({ item, entryIds: linkIds });
      else await onSave({ item, value: parsed, comp, paid, status });
    } finally { setSaving(false); }
  };
  return (
    <FullSheet
      title={item.label}
      subtitle={`${parent?.name || ""}${sub ? " → " + sub.name : ""}`}
      onBack={saving ? undefined : onClose}
      footer={<MPrimaryButton onClick={submit} disabled={!canSubmit} loading={saving}>{mode === "link" ? "Vincular e marcar preenchido" : "Confirmar e adicionar à DRE"}</MPrimaryButton>}
    >
      {item.expected > 0 && <div style={{ fontSize: 12, color: "var(--fg-3)", marginBottom: 12 }}>Esperado: {_fBRL(item.expected)}</div>}
      {candidates.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            {[["new", "Criar lançamento"], ["link", `Vincular existente · ${candidates.length}`]].map(([id, label]) => {
              const active = mode === id;
              return (
                <button key={id} onClick={() => setMode(id)} disabled={saving} style={{
                  flex: 1, height: 40, borderRadius: 999, fontSize: 13, fontWeight: active ? 600 : 400,
                  background: active ? "var(--accent-bright)" : "var(--bg-2)",
                  color: active ? "var(--accent-fg, #07080a)" : "var(--fg-1)",
                  border: `1px solid ${active ? "var(--accent-bright)" : "var(--line)"}`,
                }}>{label}</button>
              );
            })}
          </div>
          {mode === "new" && (
            <div style={{ fontSize: 12, color: "var(--warn)", marginBottom: 12 }}>
              Há {candidates.length} lançamento(s) de {sub?.name || "esta subcategoria"} neste mês sem vínculo. Se a conta já foi lançada, vincule para não duplicar a despesa.
            </div>
          )}
        </>
      )}
      {mode === "link" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {candidates.map((e) => {
            const on = linkIds.includes(e.id);
            return (
              <MobileCard key={e.id} tone={on ? "accent" : undefined}
                onClick={saving ? undefined : () => setLinkIds((cur) => on ? cur.filter((x) => x !== e.id) : [...cur, e.id])}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{
                    width: 20, height: 20, borderRadius: 5, flexShrink: 0, display: "grid", placeItems: "center", fontSize: 12,
                    border: `1.5px solid ${on ? "var(--accent-bright)" : "var(--line-strong)"}`,
                    background: on ? "var(--accent-bright)" : "transparent", color: "var(--accent-fg, #07080a)",
                  }}>{on ? "✓" : ""}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{e.desc}</div>
                    <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>{window.fmtDate(e.comp)}</div>
                  </div>
                  <span style={{ fontFamily: "var(--mono)", fontSize: 13.5, color: "var(--fg-0)", fontWeight: 600 }}>{_fBRL(e.value)}</span>
                </div>
              </MobileCard>
            );
          })}
          <div style={{ fontSize: 12, color: "var(--fg-3)", marginTop: 4 }}>
            Selecionado: {_fBRL(linkedTotal)}{item.expected > 0 ? ` · esperado ${_fBRL(item.expected)}` : ""}
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", gap: 10 }}>
            <div style={{ flex: 1 }}><MField label="Valor real (R$)"><input value={value} inputMode="decimal" onChange={(e) => setValue(e.target.value)} placeholder="0,00" autoFocus style={mInput} /></MField></div>
            <div style={{ flex: 1 }}><MField label="Status">
              <select value={status} onChange={(e) => setStatus(e.target.value)} style={mInput}>
                <option value="paid">Pago</option><option value="scheduled">Agendado</option><option value="pending">Pendente</option>
              </select>
            </MField></div>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <div style={{ flex: 1 }}><MField label="Competência" hint={comp && _fMonthOf(comp) !== period ? <_FinOutOfPeriod comp={comp} period={period}> O item continua pendente em {_fPeriodLabel(period)}.</_FinOutOfPeriod> : null}><input type="date" value={comp} onChange={(e) => setComp(e.target.value)} style={mInput} /></MField></div>
            <div style={{ flex: 1 }}><MField label="Pagamento"><input type="date" value={paid} onChange={(e) => setPaid(e.target.value)} style={mInput} /></MField></div>
          </div>
        </>
      )}
    </FullSheet>
  );
}

window.MobileFinance = MobileFinance;

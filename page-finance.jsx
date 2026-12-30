// Financeiro — fluxo de caixa: Lançamentos (CRUD de despesas) + Checklist de
// fechamento (obrigações recorrentes que precisam virar lançamento p/ o mês fechar).
//
// A visão contábil (DRE estruturada, validação de fechamento, comparativo anual)
// vive no módulo separado **DRE & Fechamento** em page-dre.jsx, que reaproveita
// vários helpers daqui via globais (window.fmt, window.findCategory, window.EntryDraft, …).
//
// Hierarquia usada nos lançamentos:
//   Categoria DRE (CMV, Pessoal, Marketing…)
//     └── Subcategoria (Compras hortifruti, Folha cozinha, Aluguel, …)
//          └── Lançamento (entries) ← CRUD aqui no Financeiro
//
// Categorias e subcategorias com `locked: true` não podem ser excluídas (essenciais).
// Subcategorias com `autofeed` recebem dados automaticamente — o usuário não cria
// lançamentos manuais nelas. Receita bruta vem de REVENUE_ENTRIES (Faturamento) e
// é renderizada na DRE.

const fmt = (v) => "R$ " + (v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtShort = (v) => "R$ " + (v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

// Parse robusto de números em formato BR ("1.234,56") OU internacional ("1234.56"):
// o ÚLTIMO `.` ou `,` é o decimal; o resto são milhares. Substitui o antigo
// parseFloat(...replace(/\./g, "")) que destruía decimais com ponto
// (ex.: "68.31" do teclado físico virava 6831). Ver feedback_brl_number_parse.
// Exceção: só pontos em grupos de 3 dígitos ("4.600", "1.234.567") é milhar BR —
// antes "4.600" virava R$ 4,60 (Diárias e Folgas de ago/2026 gravada assim).
const _parseBR = (raw) => {
  if (raw === "" || raw === null || raw === undefined) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  let s = String(raw).trim().replace(/\s+/g, "");
  if (!s) return 0;
  if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ""));
  const decPos = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (decPos >= 0) {
    s = s.slice(0, decPos).replace(/[.,]/g, "") + "." + s.slice(decPos + 1);
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};
const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${d}/${m}/${y.slice(2)}`;
};
const monthOf = (iso) => iso ? iso.slice(0, 7) : "";

// Competência: `ahead` meses à frente + mês corrente + meses anteriores (rótulo pt-BR).
// Default da página é sempre o mês atual — sem datas fixas que "travam" no passado.
// A janela era só 12 meses para trás: lançamento com competência mais antiga (ex.:
// parcela 12/12 datada pela compra) ou futura ficava sem mês selecionável — sumia.
const _MONTHS_PT = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
const currentPeriod = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
function buildPeriodOptions(count = 24, ahead = 3) {
  const now = new Date();
  const opts = [];
  for (let i = -ahead; i < count; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    opts.push({ value: ym, label: `${_MONTHS_PT[d.getMonth()]} / ${d.getFullYear()}` });
  }
  return opts;
}
const periodLabel = (ym) => {
  const [y, m] = String(ym || "").split("-").map(Number);
  return y && m ? `${_MONTHS_PT[m - 1]}/${y}` : String(ym || "");
};

// Data "YYYY-MM-DD" dentro do período, com o dia limitado ao último dia do mês
// (vencimento dia 31 em setembro → 30/09; antes saía "2026-09-31", que o banco recusa).
function dateInPeriod(period, day) {
  const [y, m] = String(period || "").split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  const d = Math.min(Math.max(1, Number(day) || 15), last);
  return `${period}-${String(d).padStart(2, "0")}`;
}

// Data padrão de um lançamento novo: hoje se o mês exibido é o corrente; senão dia 15
// do mês exibido (igual ao mobile). Era sempre "hoje": quem lançava despesas de um
// mês passado gravava no mês atual e o lançamento não aparecia na lista daquele mês.
function defaultDateInPeriod(period) {
  const t = new Date();
  const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  return !period || monthOf(today) === period ? today : dateInPeriod(period, 15);
}

// Toast pós-salvar. Quando a competência cai fora do mês exibido, o lançamento sai
// da lista atual — sem aviso parecia perdido e era relançado (duplicado na DRE).
function toastSavedEntry(msg, comp, period) {
  const ym = monthOf(comp || "");
  if (ym && period && ym !== period) {
    window.showToast?.(`${msg} com competência ${periodLabel(ym)} — entra na DRE e na lista desse mês, não de ${periodLabel(period)}`, { tone: "warn", ttl: 7000 });
  } else {
    window.showToast?.(msg, { tone: "ok" });
  }
}

// Aviso inline (formulários) quando a data de competência sai do mês exibido.
function OutOfPeriodHint({ comp, period, children }) {
  const ym = monthOf(comp || "");
  if (!ym || !period || ym === period) return null;
  return (
    <span style={{ color: "var(--warn)" }}>
      Vai para a DRE de <strong>{periodLabel(ym)}</strong> — não aparece em {periodLabel(period)}.{children}
    </span>
  );
}

// Urgência de um item do checklist em relação ao vencimento no período selecionado.
// "overdue" → já passou da data; "soon" → ≤5 dias do vencimento; "none" → ainda longe ou
// item sem data de vencimento (variáveis). Retorna { level, daysLeft }.
const CHECKLIST_SOON_DAYS = 5;
function getChecklistUrgency(item, period) {
  if (!item || item.recurrence === "variable" || !item.due) return { level: "none", daysLeft: null };
  const [y, m] = (period || "").split("-").map(Number);
  if (!y || !m) return { level: "none", daysLeft: null };
  const dueDay = Math.max(1, Math.min(31, Number(item.due)));
  const dueDate = new Date(y, m - 1, dueDay);
  // Se day overflow (ex.: dia 31 de fev) o JS rola pro mês seguinte — clampa pro último
  // dia do mês original p/ não distorcer ("vence no fim do mês").
  if (dueDate.getMonth() !== m - 1) dueDate.setDate(0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  dueDate.setHours(0, 0, 0, 0);
  const daysLeft = Math.round((dueDate - today) / 86400000);
  if (daysLeft < 0) return { level: "overdue", daysLeft };
  if (daysLeft <= CHECKLIST_SOON_DAYS) return { level: "soon", daysLeft };
  return { level: "none", daysLeft };
}

// Paleta default p/ cores de subcategorias novas — exposta via window p/ o módulo DRE
const DRE_SUB_COLORS = [
  "#2d8c66", "#b04545", "#c2843a", "#3d6cb0",
  "#6b5fb0", "#8a9098", "#0e7c97", "#a36c2a",
];

function Finance() {
  const [tab, setTab] = useState("geral");
  const [period, setPeriod] = useState(() => currentPeriod());
  const periodOptions = useMemo(() => buildPeriodOptions(), []);
  const [entries, setEntries] = useState(MOCK.ENTRIES);
  const [categories,    setCategories]    = useState(MOCK.DRE_CATEGORIES);
  const [subcategories, setSubcategories] = useState(MOCK.DRE_SUBCATEGORIES);
  const [checklist, setChecklist] = useState(MOCK.CLOSING_CHECKLIST);
  const [draftOpen, setDraftOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState(null);
  const [confirmDeleteEntry, setConfirmDeleteEntry] = useState(null);
  const [fillItem, setFillItem] = useState(null);
  const [addingChecklist, setAddingChecklist] = useState(false);
  const [editingChecklistItem, setEditingChecklistItem] = useState(null);
  const [confirmDeleteChecklist, setConfirmDeleteChecklist] = useState(null);

  // DB state
  const dbStatus = useDbStatus?.() || { isOnline: false, state: "offline" };
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState("mock");
  const [pageLoading, setPageLoading] = useState(true);

  // Load from DB when period changes — só o necessário pra Lançamentos + Checklist.
  // DRE/Fechamento moram em page-dre.jsx e fazem fetch próprio (revenue, snapshots, closedPeriods).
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

        const [catsRes, subsRes, entriesRes, checkRes] = await Promise.all([
          dbListDreCategories?.(tid) || { data: null },
          dbListDreSubcategories?.(tid) || { data: null },
          dbListFinanceEntries?.(tid, period) || { data: null },
          dbListClosingChecklist?.(tid, period) || { data: null },
        ]);
        if (cancelled) return;
        if (catsRes.data) { setCategories(catsRes.data); setSource("db"); }
        if (subsRes.data) setSubcategories(subsRes.data);
        if (entriesRes.data) setEntries(entriesRes.data);
        if (checkRes.data) setChecklist(checkRes.data);
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline, period]);

  const inPeriod = useMemo(() =>
    entries.filter((e) => monthOf(e.comp) === period),
  [entries, period]);

  // A lista de Lançamentos pode ser vista pelo mês de PAGAMENTO (conferir extrato/fatura):
  // o que foi pago em out. com competência set. não aparece na visão por competência e
  // parecia "sumido". DRE e checklist seguem sempre por competência (`inPeriod`).
  const [dateBasis, setDateBasis] = useState("comp");
  const [paidEntries, setPaidEntries] = useState([]);
  useEffect(() => {
    if (dateBasis !== "paid" || !tenantId) return;
    let cancelled = false;
    dbListFinanceEntriesByPayment?.(tenantId, period).then((r) => { if (!cancelled && r?.data) setPaidEntries(r.data); });
    return () => { cancelled = true; };
  }, [dateBasis, tenantId, period]);
  const listEntries = dateBasis === "paid"
    ? (tenantId ? paidEntries : entries).filter((e) => monthOf(e.paid || "") === period)
    : inPeriod;

  // Recarrega o mês (e a visão por pagamento, se ativa) depois de gravar.
  const refreshEntries = async () => {
    const [byComp, byPaid] = await Promise.all([
      dbListFinanceEntries?.(tenantId, period),
      dateBasis === "paid" ? dbListFinanceEntriesByPayment?.(tenantId, period) : null,
    ]);
    if (byComp?.data) setEntries(byComp.data);
    if (byPaid?.data) setPaidEntries(byPaid.data);
  };

  // Status do checklist é DERIVADO por competência: cada item-template é
  // re-avaliado com base nos lançamentos do período (linkados via checklistItemId).
  // Assim "Taxas iFood" preenchida em Maio volta a aparecer "Pendente" em Junho.
  // Itens criados em Maio NÃO aparecem em Abril (não retroagem).
  const checklistForPeriod = useMemo(() => {
    const visible = checklist.filter((c) => !c.startPeriod || c.startPeriod <= period);
    return visible.map((c) => {
      const linked = inPeriod.filter((e) => e.checklistItemId === c.id);
      if (linked.length > 0) {
        const total = linked.reduce((s, e) => s + (Number(e.value) || 0), 0);
        return { ...c, status: "filled", actual: total, entryIds: linked.map((e) => e.id) };
      }
      // Sem entries no período → preserva status canned (mock) ou recai em pending/estimated
      if (c.status === "filled" && (!c.entryIds || c.entryIds.length === 0)) {
        const fallback = c.expected > 0 ? "estimated" : "pending";
        return { ...c, status: fallback, actual: null, entryIds: [] };
      }
      return c;
    });
  }, [checklist, inPeriod, period]);

  const addEntry = async (e) => {
    // DB path · persiste e recarrega lista do período
    if (dbStatus.isOnline && tenantId && typeof dbInsertFinanceEntry === "function") {
      const { data, error } = await dbInsertFinanceEntry(tenantId, e);
      if (error) {
        window.showToast?.(`Erro ao salvar lançamento: ${error.message}`, { tone: "crit", ttl: 4500 });
        return null;
      }
      await refreshEntries();
      setDraftOpen(false);
      toastSavedEntry("Lançamento salvo", e.comp, period);
      return data?.id || null;
    }
    // Fallback local
    const id = "LAN-" + (1100 + entries.length);
    setEntries([{ ...e, id }, ...entries]);
    setDraftOpen(false);
    window.showToast?.("Lançamento salvo localmente (offline)", { tone: "warn" });
    return id;
  };

  const updateEntry = async (id, patch) => {
    if (dbStatus.isOnline && tenantId && typeof dbUpdateFinanceEntry === "function") {
      const { error } = await dbUpdateFinanceEntry(id, patch);
      if (error) {
        window.showToast?.(`Erro ao atualizar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return false;
      }
      await refreshEntries();
      setEditingEntry(null);
      toastSavedEntry("Lançamento atualizado", patch.comp, period);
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
      await refreshEntries();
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

  const fillChecklistItem = async ({ item, value, comp, paid, status }) => {
    const desc = `${item.label} · ${period.replace("-", "/")}`;
    // Só linka no DB se o id for UUID real (mocks usam "chk-*").
    const checklistItemId = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(item.id)) ? item.id : null;
    const draft = { cat: item.cat, desc, value, comp, paid, status, checklistItemId };
    if (dbStatus.isOnline && tenantId && typeof dbInsertFinanceEntry === "function") {
      const { error } = await dbInsertFinanceEntry(tenantId, draft);
      if (error) {
        window.showToast?.(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      await refreshEntries();
      // Status do item é derivado por checklistForPeriod — não setamos manualmente.
      setFillItem(null);
      toastSavedEntry("Lançamento salvo", comp, period);
      return;
    }
    const id = "LAN-" + (1100 + entries.length);
    setEntries([{ id, ...draft, checklistItemId: item.id }, ...entries]);
    setFillItem(null);
  };

  // Preenche o item vinculando lançamentos que JÁ existem no mês (mesma subcategoria),
  // sem criar outra despesa. "Preencher" só sabia criar lançamento novo: quem já tinha
  // lançado a conta (importação, Novo lançamento, item excluído e recriado) duplicava
  // a despesa na DRE ou marcava o item com R$ 0,01.
  const linkChecklistItem = async ({ item, entryIds }) => {
    if (dbStatus.isOnline && tenantId && typeof dbUpdateFinanceEntry === "function") {
      let failed = null;
      for (const id of entryIds) {
        const { error } = await dbUpdateFinanceEntry(id, { checklistItemId: item.id });
        if (error) { failed = error; break; }
      }
      await refreshEntries();
      if (failed) {
        window.showToast?.(`Erro ao vincular: ${failed.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      setFillItem(null);
      window.showToast?.(`${item.label} preenchido com ${entryIds.length} lançamento(s) existente(s)`, { tone: "ok" });
      return;
    }
    setEntries(entries.map((x) => entryIds.includes(x.id) ? { ...x, checklistItemId: item.id } : x));
    setFillItem(null);
  };

  const exportEntries = () => {
    const { sorted } = financeEntriesData({ entries: listEntries, subcategories, categories, dateBasis, period });
    const num = (v) => (Number(v) || 0).toFixed(2).replace(".", ",");
    ckDownloadCsv(`lancamentos-${period}.csv`,
      ["Despesa", "Subcategoria", "Categoria DRE", "Competência", "Pagamento", "Situação", "Valor"],
      sorted.map((e) => {
        const sub = findSubcategory(subcategories, e.cat);
        const cat = sub ? findCategory(categories, sub.category) : null;
        return [e.desc, sub?.name || "", cat?.name || "", fmtDate(e.comp), fmtDate(e.paid), (FIN_STATUS[e.status] || FIN_STATUS.pending).label, num(e.value)];
      }));
    window.showToast?.("Lançamentos exportados.", { tone: "ok" });
  };

  if (pageLoading) return <PageLoading label="Carregando financeiro…" variant="table" />;

  const ov = financeOverview({ entries: inPeriod, checklist: checklistForPeriod, subcategories, categories, period });
  // Badge da aba "Contas do mês": vencidas (vermelho) ou perto do vencimento (amarelo).
  let _overdue = 0, _soon = 0;
  for (const c of checklistForPeriod) {
    if (!c.required || c.status === "filled") continue;
    const u = getChecklistUrgency(c, period);
    if (u.level === "overdue") _overdue++; else if (u.level === "soon") _soon++;
  }
  return (
    <div style={{ height: "100%", overflow: "auto" }}>
      <CkPageHead
        eyebrow={`Competência · ${periodLabel(period)} · ${ov.count} ${ov.count === 1 ? "lançamento" : "lançamentos"}`}
        title="Financeiro"
        actions={<>
          <select className="select" aria-label="Competência" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ height: 38, borderRadius: 10, fontSize: 13 }}>
            {periodOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {tab === "geral" && (
            <button className="btn" onClick={() => setTab("reconcile")} style={{ height: 38, borderRadius: 10 }}><I.Check size={14} />Conciliar</button>
          )}
          {tab === "entries" && (
            <CkBusyButton onClick={exportEntries} style={{ height: 38, borderRadius: 10 }}>Exportar</CkBusyButton>
          )}
          {tab === "checklist" && (
            <button className="btn" onClick={() => setAddingChecklist(true)} style={{ height: 38, borderRadius: 10 }}><I.Plus size={14} />Nova conta recorrente</button>
          )}
          {tab !== "reconcile" && (
            <button className="btn" data-variant="primary" onClick={() => setDraftOpen(true)} style={{ height: 38, borderRadius: 10 }}><I.Plus size={14} />{tab === "geral" ? "Novo lançamento" : "Lançar despesa"}</button>
          )}
        </>}
      />
      <CkTabs value={tab} onChange={setTab} tabs={[
        { id: "geral",     label: "Visão geral" },
        { id: "entries",   label: "Lançamentos", count: ov.count },
        { id: "checklist", label: "Contas do mês", count: (_overdue || _soon) || undefined, tone: _overdue ? "crit" : undefined },
        { id: "reconcile", label: "Conciliação" },
      ]} />

      <div>
        {tab === "geral"     && <FinanceOverview ov={ov} period={period} onFill={setFillItem} onEditEntry={setEditingEntry} onGoChecklist={() => setTab("checklist")} />}
        {tab === "entries"   && <EntriesView entries={listEntries} subcategories={subcategories} categories={categories} onEdit={setEditingEntry} onDelete={setConfirmDeleteEntry} dateBasis={dateBasis} onDateBasisChange={setDateBasis} period={period} />}
        {tab === "checklist" && <ChecklistView checklist={checklistForPeriod} subcategories={subcategories} onFill={setFillItem} onEdit={setEditingChecklistItem} onDelete={setConfirmDeleteChecklist} period={period} />}
        {tab === "reconcile" && window.Conciliacao && <window.Conciliacao period={period} />}
      </div>

      {draftOpen  && <EntryDraft  categories={categories} subcategories={subcategories} onClose={() => setDraftOpen(false)} onSave={addEntry} period={period} />}
      {editingEntry && (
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
      {confirmDeleteEntry && (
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
      {fillItem   && (
        <FillDraft item={fillItem} categories={categories} subcategories={subcategories} period={period}
                   candidates={inPeriod.filter((e) => !e.checklistItemId && !e.auto && e.cat === fillItem.cat)}
                   onClose={() => setFillItem(null)} onSave={fillChecklistItem} onLink={linkChecklistItem} />
      )}
      {addingChecklist && (
        <ChecklistItemDraft
          categories={categories}
          subcategories={subcategories}
          onClose={() => setAddingChecklist(false)}
          onSave={async (item) => {
            if (dbStatus.isOnline && tenantId && typeof dbInsertClosingChecklistItem === "function") {
              const { data, error } = await dbInsertClosingChecklistItem(tenantId, item, period);
              if (error) {
                window.showToast?.(`Erro ao adicionar: ${error.message}`, { tone: "crit", ttl: 4500 });
                return;
              }
              const refreshed = await dbListClosingChecklist?.(tenantId, period);
              if (refreshed?.data) setChecklist(refreshed.data);
              setAddingChecklist(false);
              window.showToast("Item adicionado ao checklist", { tone: "ok" });
              return;
            }
            const id = "chk-" + (1000 + checklist.length);
            const startPeriod = new Date().toISOString().slice(0, 7);
            setChecklist([{ ...item, id, status: "pending", actual: null, entryIds: [], startPeriod }, ...checklist]);
            setAddingChecklist(false);
            window.showToast("Item adicionado ao checklist (offline)", { tone: "warn" });
          }}
        />
      )}
      {editingChecklistItem && (
        <ChecklistItemDraft
          initial={editingChecklistItem}
          categories={categories}
          subcategories={subcategories}
          onClose={() => setEditingChecklistItem(null)}
          onDelete={() => setConfirmDeleteChecklist(editingChecklistItem)}
          onSave={async (patch) => {
            if (dbStatus.isOnline && tenantId && typeof dbUpdateClosingChecklistItem === "function") {
              const { error } = await dbUpdateClosingChecklistItem(editingChecklistItem.id, patch);
              if (error) {
                window.showToast?.(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 4500 });
                return;
              }
              const refreshed = await dbListClosingChecklist?.(tenantId, period);
              if (refreshed?.data) setChecklist(refreshed.data);
              setEditingChecklistItem(null);
              window.showToast("Item atualizado", { tone: "ok" });
              return;
            }
            setChecklist(checklist.map((c) => c.id === editingChecklistItem.id ? { ...c, ...patch } : c));
            setEditingChecklistItem(null);
            window.showToast("Item atualizado (offline)", { tone: "warn" });
          }}
        />
      )}
      {confirmDeleteChecklist && (
        <ConfirmDialog
          open={!!confirmDeleteChecklist}
          tone="danger"
          title="Excluir item do checklist?"
          message={
            <>
              Esta ação remove <strong style={{ color: "var(--fg-0)" }}>{confirmDeleteChecklist.label}</strong> do checklist de fechamento — o item deixa de aparecer nos próximos meses.
              {" "}
              <span style={{ color: "var(--fg-2)" }}>
                Os lançamentos já feitos em qualquer mês <strong style={{ color: "var(--fg-1)" }}>permanecem intactos na DRE</strong>; apenas o vínculo com este item é desfeito.
              </span>
              {" "}A exclusão não pode ser desfeita.
            </>
          }
          confirmLabel="Excluir"
          cancelLabel="Cancelar"
          onCancel={() => setConfirmDeleteChecklist(null)}
          onConfirm={async () => {
            if (dbStatus.isOnline && tenantId && typeof dbDeleteClosingChecklistItem === "function") {
              const { error } = await dbDeleteClosingChecklistItem(confirmDeleteChecklist.id);
              if (error) {
                window.showToast?.(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
                return;
              }
              const refreshed = await dbListClosingChecklist?.(tenantId, period);
              if (refreshed?.data) setChecklist(refreshed.data);
            } else {
              setChecklist(checklist.filter((c) => c.id !== confirmDeleteChecklist.id));
            }
            setConfirmDeleteChecklist(null);
            setEditingChecklistItem(null);
            window.showToast("Item excluído", { tone: "warn" });
          }}
        />
      )}
    </div>
  );
}

// ============= Redesign 2026-12 · Visão geral do Financeiro =============
// Só dado real: despesas lançadas (competência do mês) + contas do checklist com vencimento.
// Saldo bancário e "a receber" ainda não existem no banco → selo "em breve".
// Também usado pelo celular (page-mobile-finance.jsx lê window.financeOverview).
function financeOverview({ entries, checklist, subcategories, categories, period }) {
  const expense = entries.filter((e) => {
    const sub = findSubcategory(subcategories, e.cat);
    if (!sub) return false;
    const cat = findCategory(categories, sub.category);
    return !!cat && cat.kind !== "revenue" && !e.auto && !sub.autofeed;
  });
  const sum = (arr) => arr.reduce((s, e) => s + (Number(e.value) || 0), 0);
  const paid = expense.filter((e) => e.status === "paid");
  const sched = expense.filter((e) => e.status === "scheduled");
  const pend = expense.filter((e) => e.status !== "paid" && e.status !== "scheduled");
  const [y, m] = period.split("-").map(Number);
  const dim = new Date(y, m, 0).getDate();
  // Contas do checklist ainda sem lançamento no mês (com valor esperado e vencimento).
  const openBills = checklist.filter((c) => c.status !== "filled").map((c) => {
    const u = getChecklistUrgency(c, period);
    const sub = findSubcategory(subcategories, c.cat);
    return { kind: "bill", id: c.id, item: c, label: c.label, cat: sub?.name || "—", color: sub?.color, value: Number(c.expected) || 0, due: c.due ? Math.min(Number(c.due), dim) : null, daysLeft: u.daysLeft, level: u.level };
  });
  // Semanas do mês (1–7, 8–14, …): pago pela data de pagamento, em aberto pelo vencimento/competência.
  const weekOf = (day) => Math.min(4, Math.floor((day - 1) / 7));
  const weeks = [0, 1, 2, 3, 4].filter((w) => w * 7 + 1 <= dim).map((w) => ({
    l: `${w * 7 + 1}–${Math.min(dim, w * 7 + 7)}`, paid: 0, open: 0,
  }));
  paid.forEach((e) => { const iso = e.paid && monthOf(e.paid) === period ? e.paid : e.comp; const d = Number(String(iso || "").slice(8, 10)) || 1; weeks[weekOf(d)].paid += Number(e.value) || 0; });
  [...sched, ...pend].forEach((e) => { const iso = e.paid && monthOf(e.paid) === period ? e.paid : e.comp; const d = Number(String(iso || "").slice(8, 10)) || 1; weeks[weekOf(d)].open += Number(e.value) || 0; });
  openBills.forEach((b) => { if (b.value > 0) weeks[weekOf(b.due || dim)].open += b.value; });

  // A pagar · atrasadas + vencendo em até 7 dias (só faz sentido no mês corrente ou passado).
  const due7 = openBills.filter((b) => b.daysLeft != null && b.daysLeft <= 7).sort((a, b) => a.daysLeft - b.daysLeft);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const in7 = new Date(today); in7.setDate(in7.getDate() + 7);
  const schedSoon = sched.filter((e) => { if (!e.paid) return false; const d = new Date(e.paid + "T00:00:00"); return d >= today && d <= in7; })
    .map((e) => { const sub = findSubcategory(subcategories, e.cat); return { kind: "entry", id: e.id, entry: e, label: e.desc || sub?.name || "Lançamento", cat: sub?.name || "—", value: Number(e.value) || 0, daysLeft: Math.round((new Date(e.paid + "T00:00:00") - today) / 86400000), level: "scheduled" }; });
  const payList = [...due7, ...schedSoon].sort((a, b) => a.daysLeft - b.daysLeft);
  const overdue = openBills.filter((b) => b.level === "overdue");
  return {
    total: sum(expense), count: expense.length,
    paidT: sum(paid), schedT: sum(sched), pendT: sum(pend),
    paidN: paid.length, schedN: sched.length, pendN: pend.length,
    openBillsN: openBills.length, openBillsT: openBills.reduce((s, b) => s + b.value, 0),
    overdueN: overdue.length, overdueT: overdue.reduce((s, b) => s + b.value, 0),
    payList, payT: payList.reduce((s, b) => s + b.value, 0), weeks,
  };
}

// Selo de vencimento de uma conta a pagar.
function financeDueBadge(row) {
  if (row.level === "scheduled") return { label: row.daysLeft === 0 ? "Agendada hoje" : `Agendada · ${row.daysLeft}d`, tone: "ok" };
  if (row.daysLeft < 0) return { label: `Atrasada ${-row.daysLeft}d`, tone: "crit" };
  if (row.daysLeft === 0) return { label: "Vence hoje", tone: "warn" };
  return { label: `Vence em ${row.daysLeft}d`, tone: "info" };
}

function FinanceOverview({ ov, period, onFill, onEditEntry, onGoChecklist }) {
  const max = Math.max(1, ...ov.weeks.map((w) => Math.max(w.paid, w.open)));
  const mLabel = periodLabel(period);
  return (
    <>
      <div className="rv-grid-2" style={{ padding: "20px 32px 0", display: "grid", gridTemplateColumns: "minmax(0,1.6fr) minmax(0,1fr)", gap: 16, alignItems: "stretch" }}>
        <CkCard title={`Saídas por semana · ${mLabel}`} sub="Pago pela data de pagamento · em aberto pelo vencimento"
          right={<span style={{ display: "flex", gap: 12, fontSize: 12, color: "var(--fg-2)", flexShrink: 0 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "var(--ok)" }} />Pago</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><span style={{ width: 10, height: 10, borderRadius: 2, background: "var(--fg-3)" }} />Em aberto</span>
          </span>}
          bodyStyle={{ gap: 12 }}>
          <div role="img" aria-label="Saídas por semana do mês, pagas e em aberto" style={{ height: 180, display: "flex", alignItems: "flex-end", gap: 22, padding: "0 8px", borderBottom: "1px solid var(--line)" }}>
            {ov.weeks.map((w) => (
              <span key={w.l} title={`${w.l} · pago ${fmtShort(w.paid)} · em aberto ${fmtShort(w.open)}`} style={{ flex: 1, height: "100%", display: "flex", alignItems: "flex-end", justifyContent: "center", gap: 4 }}>
                <span className="rv-bar" style={{ width: "36%", height: `${(w.paid / max * 100).toFixed(1)}%`, background: "var(--ok)", borderRadius: "4px 4px 0 0" }} />
                <span className="rv-bar" style={{ width: "36%", height: `${(w.open / max * 100).toFixed(1)}%`, background: "var(--fg-3)", borderRadius: "4px 4px 0 0" }} />
              </span>
            ))}
          </div>
          <div style={{ display: "flex", gap: 22, padding: "0 8px" }}>
            {ov.weeks.map((w) => (
              <span key={w.l} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2, textAlign: "center" }}>
                <span className="tnum" style={{ fontSize: 11.5, color: "var(--fg-3)" }}>dias {w.l}</span>
                <span className="tnum" style={{ fontSize: 13, fontWeight: 600 }}>{fmtShort(w.paid + w.open)}</span>
              </span>
            ))}
          </div>
          {ov.overdueN > 0 && (
            <p style={{ margin: 0, padding: "10px 12px", borderRadius: 10, background: "var(--crit-soft)", fontSize: 12.5, color: "var(--crit)" }}>
              {ov.overdueN} {ov.overdueN === 1 ? "conta do mês venceu" : "contas do mês venceram"} sem lançamento
              {ov.overdueT > 0 && <> · <strong className="tnum">{fmtShort(ov.overdueT)}</strong> previstos</>}.{" "}
              <button type="button" onClick={onGoChecklist} style={{ background: "none", border: 0, padding: 0, color: "inherit", textDecoration: "underline", cursor: "pointer", font: "inherit" }}>Ver contas do mês</button>
            </p>
          )}
        </CkCard>

        <CkCard title="Despesas do mês" right={<span style={{ fontSize: 12, color: "var(--fg-3)" }}>{ov.count} lançamentos</span>} bodyStyle={{ gap: 14 }}>
          <span className="tnum" style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: "var(--fg-0)" }}>{fmtShort(ov.total)}</span>
          <div style={{ display: "flex", flexDirection: "column", gap: 9, paddingTop: 12, borderTop: "1px solid var(--line)", fontSize: 13 }}>
            {[["Pagas", ov.paidT, ov.paidN, "var(--ok)"], ["Agendadas", ov.schedT, ov.schedN, "var(--info)"], ["Pendentes", ov.pendT, ov.pendN, "var(--warn)"]].map(([l, v, n, c]) => (
              <div key={l} style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                <span style={{ color: "var(--fg-2)", display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />{l} <span className="tnum" style={{ color: "var(--fg-3)" }}>{n}</span></span>
                <strong className="tnum" style={{ fontWeight: 600 }}>{fmtShort(v)}</strong>
              </div>
            ))}
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
              <span style={{ color: "var(--fg-2)" }}>Saldo bancário</span>
              <CkPill tone="neutral">em breve</CkPill>
            </div>
          </div>
          <div style={{ marginTop: "auto", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <div style={{ padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 10 }}>
              <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>Sai em 7 dias</span>
              <span className="tnum" style={{ fontSize: 16, fontWeight: 600 }}>{fmtShort(ov.payT)}</span>
            </div>
            <div style={{ padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 10 }}>
              <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>Contas sem lançamento</span>
              <span className="tnum" style={{ fontSize: 16, fontWeight: 600, color: ov.openBillsN > 0 ? "var(--warn)" : undefined }}>{ov.openBillsN}</span>
            </div>
          </div>
        </CkCard>
      </div>

      <div className="rv-grid-2" style={{ padding: "16px 32px 28px", display: "grid", gridTemplateColumns: "minmax(0,1.3fr) minmax(0,1fr)", gap: 16, alignItems: "start" }}>
        <CkCard flush title="A pagar · próximos 7 dias" sub="Contas do mês sem lançamento e lançamentos agendados"
          right={<span className="tnum" style={{ fontSize: 14, fontWeight: 600, flexShrink: 0 }}>{fmt(ov.payT)}</span>}>
          {ov.payList.length === 0 && <div style={{ padding: "14px 20px 18px", fontSize: 12.5, color: "var(--fg-3)", borderTop: "1px solid var(--line-soft)" }}>Nada vencendo nos próximos 7 dias.</div>}
          {ov.payList.map((r) => {
            const b = financeDueBadge(r);
            return (
              <div key={r.kind + r.id} className="sk-row-hover" style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 130px 100px 84px", gap: 12, alignItems: "center", padding: "10px 20px", borderTop: "1px solid var(--line-soft)", fontSize: 13 }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.label}</span>
                  <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{r.cat}{r.due ? ` · dia ${r.due}` : ""}</span>
                </span>
                <span><CkPill tone={b.tone}>{b.label}</CkPill></span>
                <span className="tnum" style={{ textAlign: "right", fontWeight: 600 }}>{r.value > 0 ? fmt(r.value) : "—"}</span>
                <span style={{ textAlign: "right" }}>
                  <button type="button" className="btn" data-size="sm" onClick={() => r.kind === "bill" ? onFill(r.item) : onEditEntry(r.entry)}>
                    {r.kind === "bill" ? "Lançar" : "Abrir"}
                  </button>
                </span>
              </div>
            );
          })}
        </CkCard>
        <CkCard title="A receber · próximos 7 dias" right={<CkPill tone="neutral">em breve</CkPill>}>
          <p style={{ margin: 0, fontSize: 12.5, color: "var(--fg-2)", lineHeight: 1.5 }}>
            Repasses dos canais (iFood e outros) e recebíveis de cartão vão aparecer aqui quando a integração bancária estiver ativa.
            Por enquanto o faturamento fica em <strong style={{ color: "var(--fg-0)" }}>Faturamento</strong> e a conferência com o extrato em <strong style={{ color: "var(--fg-0)" }}>Conciliação</strong>.
          </p>
        </CkCard>
      </div>
    </>
  );
}

// ===== Helpers locais =====
function findCategory(categories, id)    { return categories.find((c) => c.id === id);     }
function findSubcategory(subs, id)       { return subs.find((s) => s.id === id);            }
function subsByCategory(subs, catId)     { return subs.filter((s) => s.category === catId); }

function ChecklistItemDraft({ categories, subcategories, onClose, onSave, onDelete, initial }) {
  const isEditing = !!initial;
  const [label, setLabel]     = useState(initial?.label || "");
  const [cat, setCat]         = useState(initial?.cat || subcategories[0]?.id);
  const [recurrence, setRec]  = useState(initial?.recurrence || "monthly");
  const [due, setDue]         = useState(initial?.due != null ? String(initial.due) : "");
  const [owner, setOwner]     = useState(initial?.owner && initial.owner !== "—" ? initial.owner : "");
  const [expected, setExp]    = useState(initial?.expected
    ? Number(initial.expected).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "");
  const [required, setReq]    = useState(initial?.required ?? true);
  const [source, setSource]   = useState(initial?.source && initial.source !== "Manual" ? initial.source : "");
  // Guard contra duplo clique — onSave é async (insere/atualiza item no banco).
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const valid = label.trim() && cat;
  const buildPatch = () => ({
    label: label.trim(), cat, recurrence,
    due: due ? Number(due) : null,
    owner: owner.trim() || "—",
    expected: _parseBR(expected),
    required, source: source.trim() || "Manual",
  });
  const save = async () => {
    if (savingRef.current || !valid) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await onSave(buildPatch());
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={isEditing ? "Editar item do checklist" : "Adicionar item ao checklist"}
      subtitle={isEditing
        ? "Atualize os dados desta obrigação recorrente."
        : "Crie uma obrigação recorrente que aparecerá no fechamento mensal."}
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", width: "100%", gap: 8 }}>
          <div>
            {isEditing && onDelete && (
              <button className="btn" data-variant="danger" data-size="sm" onClick={onDelete} disabled={saving}>
                <I.Trash size={11} />Excluir
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
            <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving}
                    onClick={save}>
              {saving ? "Salvando…" : isEditing ? "Salvar alterações" : "Adicionar item"}
            </button>
          </div>
        </div>
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <FormField label="Descrição">
          <input className="input" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ex.: Conta de luz" />
        </FormField>
        <FormField label="Subcategoria DRE">
          <select className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
            {categories.map((g) => (
              <optgroup key={g.id} label={g.name}>
                {subsByCategory(subcategories, g.id).filter((s) => !s.autofeed).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </FormField>
        <FormField label="Recorrência">
          <select className="select" value={recurrence} onChange={(e) => setRec(e.target.value)}>
            <option value="monthly">Mensal</option>
            <option value="biweekly">Quinzenal</option>
            <option value="weekly">Semanal</option>
            <option value="variable">Variável</option>
          </select>
        </FormField>
        <FormField label="Vencimento (dia do mês)" hint="opcional">
          <input className="input mono" type="number" min="1" max="31" value={due} onChange={(e) => setDue(e.target.value)} placeholder="—" />
        </FormField>
        <FormField label="Responsável">
          <input className="input" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Ex.: Contador" />
        </FormField>
        <FormField label="Valor esperado (R$)">
          <input className="input mono" inputMode="decimal" value={expected} onChange={(e) => setExp(e.target.value)} placeholder="0,00" />
        </FormField>
        <FormField label="Fonte do valor" hint="Ex.: Fatura Enel, Holerite">
          <input className="input" value={source} onChange={(e) => setSource(e.target.value)} />
        </FormField>
        <FormField label="Tipo">
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--fg-1)", cursor: "pointer", marginTop: 6 }}>
            <input type="checkbox" checked={required} onChange={(e) => setReq(e.target.checked)} />
            Obrigatório (bloqueia fechamento)
          </label>
        </FormField>
      </div>
    </ModalShell>
  );
}

// ---------- Lançamentos ----------
// Despesas do período (sem receitas e sem auto-feeds, que só aparecem na DRE) + KPIs.
const FIN_STATUS = {
  paid:      { label: "Pago",     tone: "ok" },
  scheduled: { label: "Agendado", tone: "info" },
  pending:   { label: "Pendente", tone: "warn" },
};
function financeEntriesData({ entries, subcategories, categories, dateBasis = "comp", period }) {
  const dateKey = dateBasis === "paid" ? "paid" : "comp";
  const sorted = entries.filter((e) => {
    const sub = findSubcategory(subcategories, e.cat);
    if (!sub) return false;
    const cat = findCategory(categories, sub.category);
    if (!cat || cat.kind === "revenue") return false;
    return !(e.auto || sub.autofeed);
  }).sort((a, b) => (b[dateKey] || "").localeCompare(a[dateKey] || ""));
  const sum = (arr) => arr.reduce((s, e) => s + (Number(e.value) || 0), 0);
  const total = sum(sorted);
  const paid = sorted.filter((e) => e.status === "paid");
  const sched = sorted.filter((e) => e.status === "scheduled");
  const pend = sorted.filter((e) => e.status === "pending");
  const today = new Date().toISOString().slice(0, 10);
  const late = pend.filter((e) => e.comp && e.comp < today).length;
  const pct = (v) => total > 0 ? `${((v / total) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "—";
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  return {
    sorted, total,
    counts: { all: sorted.length, pending: pend.length, scheduled: sched.length, paid: paid.length },
    kpis: [
      { label: `Lançado em ${periodLabel(period).split(/[\/ ]/)[0].toLowerCase()}`, value: fmtShort(total), sub: n(sorted.length, "lançamento", "lançamentos") },
      { label: "Pago", value: fmtShort(sum(paid)), sub: pct(sum(paid)) },
      { label: "Agendado", value: fmtShort(sum(sched)), sub: n(sched.length, "conta", "contas") },
      { label: "Pendente", value: fmtShort(sum(pend)), sub: late ? n(late, "atrasada", "atrasadas") : n(pend.length, "conta", "contas"), tone: late ? "crit" : undefined },
    ],
  };
}

function EntriesView({ entries, subcategories, categories, onEdit, onDelete, dateBasis = "comp", onDateBasisChange, period }) {
  const [search, setSearch] = useState("");
  const [st, setSt] = useState("all");
  const { sorted, counts, kpis } = financeEntriesData({ entries, subcategories, categories, dateBasis, period });
  // Busca tolerante por descrição, subcategoria ou categoria DRE (aceita typos).
  const q = search.trim();
  const visible = sorted.filter((e) => {
    if (st !== "all" && e.status !== st) return false;
    if (!q) return true;
    const sub = findSubcategory(subcategories, e.cat);
    const cat = sub ? findCategory(categories, sub.category) : null;
    return [e.desc, sub?.name, cat?.name].some((t) => window.fuzzyMatch(t, q));
  });
  return (
    <>
      <CkKpiRow items={kpis} />
      <CkTableCard
        title="Lançamentos"
        sub={dateBasis === "paid"
          ? "Pago neste mês, de qualquer competência · a DRE segue a competência"
          : "Competência = mês da DRE · pagamento = saída do caixa"}
        right={<>
          <CkSeg ariaLabel="Situação" value={st} onChange={setSt} options={[
            { id: "all", label: "Todos", count: counts.all },
            { id: "pending", label: "Pendente", count: counts.pending },
            { id: "scheduled", label: "Agendado", count: counts.scheduled },
            { id: "paid", label: "Pago", count: counts.paid },
          ]} />
          {onDateBasisChange && (
            <CkSeg ariaLabel="Mês por" value={dateBasis} onChange={onDateBasisChange} options={[
              { id: "comp", label: "Competência" }, { id: "paid", label: "Pagamento" },
            ]} />
          )}
          <CkSearch value={search} onChange={setSearch} placeholder="Buscar despesa" />
        </>}
        cols="minmax(0, 1.4fr) minmax(0, 1.2fr) 100px 100px 120px 110px 120px"
        minWidth={940}
        head={[{ label: "Despesa" }, { label: "Categoria" }, { label: "Competência" }, { label: "Pagamento" }, { label: "Valor", align: "right" }, { label: "Situação" }, { label: "", align: "right" }]}
        empty={sorted.length === 0
          ? (dateBasis === "paid" ? "Nenhuma despesa paga neste mês." : "Sem lançamentos de despesa neste período. Receitas ficam em Faturamento.")
          : q ? `Nenhum lançamento encontrado para “${q}”.` : "Nada neste filtro."}
        rows={visible.map((e) => {
          const sub = findSubcategory(subcategories, e.cat);
          const cat = sub ? findCategory(categories, sub.category) : null;
          const m = FIN_STATUS[e.status] || FIN_STATUS.pending;
          return {
            key: e.id,
            onClick: onEdit ? () => onEdit(e) : undefined,
            cells: [
              <span style={{ fontWeight: 500, color: "var(--fg-0)" }}>{e.desc}</span>,
              <CkCell2 main={sub?.name || "—"} sub={cat?.name} strong={false} />,
              <span className="tnum" style={{ color: "var(--fg-1)" }}>{fmtDate(e.comp)}</span>,
              <span className="tnum" style={{ color: "var(--fg-2)" }}>{fmtDate(e.paid)}</span>,
              <span className="tnum" style={{ fontWeight: 600 }}>{fmt(e.value)}</span>,
              <CkPill tone={m.tone} dot>{m.label}</CkPill>,
              <span style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }} onClick={(ev) => ev.stopPropagation()}>
                <button className="btn" data-size="sm" onClick={() => onEdit?.(e)} style={{ borderRadius: 8 }}>Editar</button>
                <button className="btn" data-variant="ghost" data-size="sm" title="Excluir" onClick={() => onDelete?.(e)} style={{ padding: "3px 7px", color: "var(--crit)" }}><I.Trash size={12} /></button>
              </span>,
            ],
          };
        })}
      />
      <div style={{ height: 28 }} />
    </>
  );
}

// ---------- Contas do mês (checklist recorrente) ----------
// Situação de cada conta no período + KPIs, compartilhados com o celular.
function financeChecklistData({ checklist, period }) {
  const rows = checklist.map((c) => {
    const u = getChecklistUrgency(c, period);
    const filled = c.status === "filled";
    let st;
    if (filled) st = { label: "Lançada", tone: "ok" };
    else if (c.status === "estimated") st = { label: "Estimada", tone: "warn" };
    else if (u.level === "overdue") st = { label: `Atrasada ${Math.abs(u.daysLeft)}d`, tone: "crit" };
    else if (u.level === "soon") st = { label: u.daysLeft === 0 ? "Vence hoje" : `Vence em ${u.daysLeft}d`, tone: "warn" };
    else st = { label: "A lançar", tone: "neutral" };
    return { c, u, filled, st, late: !filled && u.level === "overdue" };
  }).sort((a, b) => (Number(a.c.due) || 99) - (Number(b.c.due) || 99));
  const open = rows.filter((r) => !r.filled);
  const late = rows.filter((r) => r.late);
  const expectedOpen = open.reduce((s, r) => s + (Number(r.c.expected) || 0), 0);
  return {
    rows,
    counts: { all: rows.length, open: open.length, ok: rows.length - open.length },
    kpis: [
      { label: "Contas do mês", value: String(rows.length), sub: "recorrentes" },
      { label: "Lançadas", value: String(rows.length - open.length), sub: `de ${rows.length}` },
      { label: late.length === 1 ? "Atrasada" : "Atrasadas", value: String(late.length), sub: late[0] ? late[0].c.label : "nenhuma", tone: late.length ? "crit" : undefined },
      { label: "Previsto a lançar", value: fmtShort(expectedOpen), sub: `${open.length} ${open.length === 1 ? "conta" : "contas"}` },
    ],
  };
}

function ChecklistView({ checklist, subcategories, onFill, onEdit, onDelete, period }) {
  const [filter, setFilter] = useState("open");
  const [search, setSearch] = useState("");
  const { rows, counts, kpis } = financeChecklistData({ checklist, period });
  // Busca tolerante por nome do item, fonte do valor ou subcategoria (aceita typos).
  const q = search.trim();
  const visible = rows.filter((r) => {
    if (filter === "open" && r.filled) return false;
    if (filter === "ok" && !r.filled) return false;
    if (!q) return true;
    const sub = findSubcategory(subcategories, r.c.cat);
    return [r.c.label, r.c.source, sub?.name].some((t) => window.fuzzyMatch(t, q));
  });
  return (
    <>
      <CkKpiRow items={kpis} />
      <CkTableCard
        title={`Checklist de ${periodLabel(period).split(/[\/ ]/)[0].toLowerCase()}`}
        sub="Ao lançar a conta do mês ela sai da lista de pendentes"
        right={<>
          <CkSeg ariaLabel="Situação" value={filter} onChange={setFilter} options={[
            { id: "all", label: "Todas", count: counts.all },
            { id: "open", label: "A lançar", count: counts.open },
            { id: "ok", label: "Lançadas", count: counts.ok },
          ]} />
          <CkSearch value={search} onChange={setSearch} placeholder="Buscar conta" />
        </>}
        cols="minmax(0, 1.5fr) minmax(0, 1fr) 110px 120px 130px 150px"
        minWidth={860}
        head={[{ label: "Conta" }, { label: "Categoria" }, { label: "Vencimento" }, { label: "Previsto", align: "right" }, { label: "Situação" }, { label: "", align: "right" }]}
        empty={checklist.length === 0
          ? "Nenhuma conta recorrente ainda. Cadastre aluguel, energia, folha… em “Nova conta recorrente”."
          : q ? `Nenhuma conta encontrada para “${q}”.` : "Nada neste filtro."}
        rows={visible.map(({ c, st, filled, late }) => {
          const sub = findSubcategory(subcategories, c.cat);
          return {
            key: c.id,
            bg: late ? "var(--crit-soft)" : undefined,
            cells: [
              <CkCell2 main={<>{c.label}{c.required && <span style={{ marginLeft: 6, fontSize: 11.5, fontWeight: 500, color: "var(--warn)" }}>obrigatória</span>}</>} sub={c.source} />,
              <CkDotName color={sub?.color} name={sub?.name || "—"} />,
              <span className="tnum" style={{ color: "var(--fg-2)" }}>{c.due ? `dia ${c.due}` : "variável"}</span>,
              <span className="tnum" style={{ fontWeight: 600 }}>{fmt(filled && c.actual != null ? c.actual : (c.expected || 0))}</span>,
              <CkPill tone={st.tone} dot>{st.label}</CkPill>,
              <span style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }}>
                {!filled && onFill && <button className="btn" data-variant="primary" data-size="sm" onClick={() => onFill(c)} style={{ borderRadius: 8 }}>Lançar</button>}
                {onEdit && <button className="btn" data-variant="ghost" data-size="sm" title="Editar conta" onClick={() => onEdit(c)} style={{ padding: "3px 7px" }}><I.Edit size={12} /></button>}
                {onDelete && <button className="btn" data-variant="ghost" data-size="sm" title="Excluir conta" onClick={() => onDelete(c)} style={{ padding: "3px 7px", color: "var(--crit)" }}><I.Trash size={12} /></button>}
              </span>,
            ],
          };
        })}
      />
      <div style={{ height: 28 }} />
    </>
  );
}

function ModalShell({ title, subtitle, onClose, children, footer, width = 560 }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(22,24,27,0.42)", zIndex: 200, display: "grid", placeItems: "center", padding: 20, animation: "fadeUp 160ms ease both" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width, maxWidth: "calc(100vw - 32px)", background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 16, display: "flex", flexDirection: "column", maxHeight: "92vh", boxShadow: "0 24px 60px -16px rgba(22,24,27,0.35)" }}>
        <div style={{ padding: "18px 22px", borderBottom: "1px solid var(--line)", display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.015em" }}>{title}</h2>
            {subtitle && <div style={{ fontSize: 13, color: "var(--fg-2)", marginTop: 4 }}>{subtitle}</div>}
          </div>
          <button type="button" className="btn" data-variant="ghost" data-size="sm" onClick={onClose} title="Fechar" aria-label="Fechar"><I.X size={15} /></button>
        </div>
        <div style={{ flex: 1, overflow: "auto", padding: "20px 22px" }}>{children}</div>
        {footer && (
          <div style={{ padding: "14px 22px", borderTop: "1px solid var(--line)", display: "flex", justifyContent: "flex-end", gap: 8 }}>{footer}</div>
        )}
      </div>
    </div>
  );
}

function FormField({ label, hint, children }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.08em", textTransform: "uppercase" }}>{label}</span>
      {children}
      {hint && <span style={{ fontSize: 11, color: "var(--fg-3)" }}>{hint}</span>}
    </label>
  );
}

function EntryDraft({ categories, subcategories, onClose, onSave, onDelete, period, initial }) {
  // Receita é lançada no Faturamento — não aparece como subcategoria selecionável aqui.
  const revenueCatIds = new Set(categories.filter((c) => c.kind === "revenue").map((c) => c.id));
  subcategories = subcategories.filter((s) => !revenueCatIds.has(s.category));
  categories = categories.filter((c) => c.kind !== "revenue");
  // Subcategorias selecionáveis: exclui as autofeed (Ajuste de estoque vem do inventário)
  const pickable = subcategories.filter((s) => !s.autofeed);
  const defaultCat = pickable.find((s) => /fornecedor/i.test(s.name || s.label || ""))?.id || pickable[0]?.id;
  const initialValueStr = initial?.value != null
    ? Number(initial.value).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : "";
  const defaultDate = defaultDateInPeriod(period);
  const [cat, setCat] = useState(initial?.cat || defaultCat);
  const [desc, setDesc] = useState(initial?.desc || "");
  const [value, setValue] = useState(initialValueStr);
  const [comp, setComp] = useState(initial?.comp || defaultDate);
  const [paid, setPaid] = useState(initial?.paid || defaultDate);
  const [status, setStatus] = useState(initial?.status || "paid");
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  // Guard síncrono contra duplo clique no "Salvar" — onSave pode ser async
  // (ex.: createEntry da Conciliação faz vários awaits antes de fechar o modal);
  // sem isso, o 2º clique lança o gasto duas vezes.
  const savingRef = useRef(false);
  const isEditing = !!initial;

  const sub = pickable.find((x) => x.id === cat);
  const parent = sub ? findCategory(categories, sub.category) : null;

  const parsedValue = _parseBR(value);
  const errs = {
    desc:  !desc.trim(),
    value: !Number.isFinite(parsedValue) || parsedValue <= 0,
    cat:   !cat,
    comp:  !comp,
  };
  const show = (k) => touched && errs[k];
  const errorMessages = [
    errs.desc  && "Descrição obrigatória",
    errs.value && "Valor precisa ser maior que zero",
    errs.cat   && "Selecione uma subcategoria",
    errs.comp  && "Data de competência obrigatória",
  ].filter(Boolean);

  const save = async () => {
    if (savingRef.current) return;
    if (Object.values(errs).some(Boolean)) {
      setTouched(true);
      window.showToast?.(`Faltam campos: ${errorMessages.join(", ")}`, { tone: "warn", ttl: 4000 });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      await onSave({ cat, desc, value: parsedValue, comp, paid, status });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const errBorder = { borderColor: "var(--crit)", boxShadow: "0 0 0 1px var(--crit-line) inset" };

  return (
    <ModalShell
      title={isEditing ? "Editar lançamento" : "Novo lançamento"}
      subtitle="A DRE usa a data de competência. A data de pagamento é apenas para fluxo de caixa."
      onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", width: "100%", gap: 8 }}>
          <div>
            {isEditing && onDelete && (
              <button className="btn" data-variant="danger" data-size="sm" onClick={onDelete} disabled={saving}>
                <I.Trash size={11} />Excluir
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
            <button className="btn" data-variant="primary" data-size="sm" onClick={save} disabled={saving}>
              {saving ? "Salvando…" : isEditing ? "Salvar alterações" : "Salvar lançamento"}
            </button>
          </div>
        </div>
      }
    >
      {touched && errorMessages.length > 0 && (
        <div style={{
          padding: "8px 12px", marginBottom: 12,
          background: "var(--crit-soft)", border: "1px solid var(--crit-line)",
          borderRadius: 4, fontSize: 11.5, color: "var(--crit)",
        }}>
          <strong>Não pode salvar:</strong>
          <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
            {errorMessages.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <FormField label="Descrição" hint={show("desc") ? "Obrigatório" : null}>
          <input className="input" placeholder="Ex.: Aluguel cozinha · maio" value={desc}
                 onChange={(e) => setDesc(e.target.value)}
                 style={show("desc") ? errBorder : null} />
        </FormField>
        <FormField label="Valor (R$)" hint={show("value") ? "Informe um valor maior que zero" : null}>
          <input className="input mono" placeholder="0,00" value={value}
                 onChange={(e) => setValue(e.target.value)}
                 style={show("value") ? errBorder : null} />
        </FormField>
        <FormField label="Subcategoria"
                   hint={show("cat") ? "Selecione uma subcategoria" : (parent ? `Entrará em: ${parent.name}` : null)}>
          <select className="select" value={cat || ""} onChange={(e) => setCat(e.target.value)}
                  style={show("cat") ? errBorder : null}>
            {!cat && <option value="" disabled>— Selecione —</option>}
            {categories.sort((a, b) => a.order - b.order).map((c) => (
              <optgroup key={c.id} label={c.name}>
                {pickable.filter((s) => s.category === c.id).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </FormField>
        <FormField label="Status">
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="paid">Pago</option>
            <option value="scheduled">Agendado</option>
            <option value="pending">Pendente</option>
          </select>
        </FormField>
        <FormField label="Data de competência"
                   hint={show("comp") ? "Obrigatório"
                     : comp && monthOf(comp) !== period ? <OutOfPeriodHint comp={comp} period={period} />
                     : "Mês contábil — usado na DRE"}>
          <input className="input mono" type="date" value={comp} onChange={(e) => setComp(e.target.value)}
                 style={show("comp") ? errBorder : null} />
        </FormField>
        <FormField label="Data de pagamento" hint="Quando sai/entra do caixa">
          <input className="input mono" type="date" value={paid} onChange={(e) => setPaid(e.target.value)} />
        </FormField>
      </div>
      {initial?.id && <window.BolComprovanteDaDespesa entryId={initial.id} />}
    </ModalShell>
  );
}

// `candidates`: lançamentos do mês na mesma subcategoria e sem vínculo com o checklist
// — permitem preencher o item vinculando o que já foi lançado (modo "link").
function FillDraft({ item, categories, subcategories, period, candidates = [], onClose, onSave, onLink }) {
  const DreStat = window.DreStat;
  const sub = findSubcategory(subcategories, item.cat);
  const parent = sub ? findCategory(categories, sub.category) : null;
  const expectedStr = (item.expected || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [value, setValue] = useState(expectedStr);
  const dueDate = dateInPeriod(period, item.due || 15);
  const [comp, setComp] = useState(dueDate);
  const [paid, setPaid] = useState(dueDate);
  const [status, setStatus] = useState("paid");
  const [mode, setMode] = useState("new"); // "new" cria lançamento · "link" vincula existentes
  const [linkIds, setLinkIds] = useState([]);
  // Guard contra duplo clique — onSave/onLink são async e gravam no banco.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const linkedTotal = candidates.filter((e) => linkIds.includes(e.id)).reduce((s, e) => s + (Number(e.value) || 0), 0);
  const toggleLink = (id) => setLinkIds((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);

  const save = async () => {
    if (savingRef.current) return;
    const v = _parseBR(value);
    // Antes o clique com valor vazio/zero não fazia nada, sem aviso.
    if (mode === "link" ? linkIds.length === 0 : !v) {
      window.showToast?.(mode === "link" ? "Selecione ao menos um lançamento" : "Informe o valor real (maior que zero)", { tone: "warn" });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      if (mode === "link") await onLink({ item, entryIds: linkIds });
      else await onSave({ item, value: v, comp, paid, status });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={item.label}
      subtitle={`Pré-cadastrado · ${parent?.name || ""} → ${sub?.name || ""}`}
      onClose={onClose}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" onClick={save} disabled={saving}>
          {saving ? (mode === "link" ? "Vinculando…" : "Salvando…")
            : mode === "link" ? "Vincular e marcar preenchido" : "Confirmar e adicionar à DRE"}
        </button>
      </>}
    >
      <div style={{ background: "var(--bg-2)", border: "1px solid var(--line)", padding: 14, borderRadius: 4, marginBottom: 16, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 16 }}>
        <DreStat label="Esperado" value={fmt(item.expected || 0)} />
        <DreStat label="Recorrência" value={({ monthly: "Mensal", biweekly: "Quinzenal", weekly: "Semanal", variable: "Variável" })[item.recurrence]} />
        <DreStat label="Fonte" value={item.source} />
      </div>
      {candidates.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
            {[["new", "Criar lançamento"], ["link", `Vincular existente · ${candidates.length}`]].map(([id, label]) => (
              <button key={id} type="button" className="btn" data-size="sm"
                      data-variant={mode === id ? "primary" : undefined}
                      onClick={() => setMode(id)} disabled={saving}>{label}</button>
            ))}
          </div>
          {mode === "new" && (
            <div style={{ fontSize: 11.5, color: "var(--warn)", marginBottom: 14 }}>
              Há {candidates.length} lançamento(s) de {sub?.name || "esta subcategoria"} neste mês sem vínculo com o checklist.
              Se esta conta já foi lançada, use “Vincular existente” para não duplicar a despesa.
            </div>
          )}
        </>
      )}
      {mode === "link" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {candidates.map((e) => {
            const on = linkIds.includes(e.id);
            return (
              <label key={e.id} style={{
                display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 4, cursor: "pointer",
                border: `1px solid ${on ? "var(--accent-line)" : "var(--line)"}`,
                background: on ? "var(--accent-soft)" : "var(--bg-2)",
              }}>
                <input type="checkbox" checked={on} onChange={() => toggleLink(e.id)} disabled={saving} />
                <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: "var(--fg-0)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.desc}</span>
                <span className="mono" style={{ fontSize: 11, color: "var(--fg-2)" }}>{fmtDate(e.comp)}</span>
                <span className="mono" style={{ fontSize: 12, color: "var(--fg-0)", minWidth: 96, textAlign: "right" }}>{fmt(e.value)}</span>
              </label>
            );
          })}
          <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 4 }}>
            Selecionado: <span className="mono" style={{ color: "var(--fg-1)" }}>{fmt(linkedTotal)}</span>
            {item.expected > 0 && <> · esperado {fmt(item.expected)}</>}
          </div>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
          <FormField label="Valor real (R$)" hint={item.formula ? `Cálculo: ${item.formula}` : "Você pode ajustar para o valor da NF/extrato"}>
            <input className="input mono" autoFocus value={value} onChange={(e) => setValue(e.target.value)} />
          </FormField>
          <FormField label="Status">
            <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="paid">Pago</option>
              <option value="scheduled">Agendado</option>
              <option value="pending">Pendente</option>
            </select>
          </FormField>
          <FormField label="Data de competência"
                     hint={comp && monthOf(comp) !== period
                       ? <OutOfPeriodHint comp={comp} period={period}> O item continua pendente em {periodLabel(period)}.</OutOfPeriodHint>
                       : "Mês contábil — usado na DRE"}>
            <input className="input mono" type="date" value={comp} onChange={(e) => setComp(e.target.value)} />
          </FormField>
          <FormField label="Data de pagamento">
            <input className="input mono" type="date" value={paid} onChange={(e) => setPaid(e.target.value)} />
          </FormField>
        </div>
      )}
    </ModalShell>
  );
}

window.Finance = Finance;
window.financeOverview = financeOverview;
window.financeDueBadge = financeDueBadge;
window.financeEntriesData = financeEntriesData;
window.financeChecklistData = financeChecklistData;
window.FIN_STATUS = FIN_STATUS;
// Exposto pro Sidebar calcular o badge de urgência do checklist sem duplicar lógica.
window.getChecklistUrgency = getChecklistUrgency;

// Helpers compartilhados com o módulo DRE & Fechamento (page-dre.jsx).
// page-finance.jsx é importado antes do page-dre.jsx em src/main.jsx, então
// quando o Dre() roda, esses globais já estão disponíveis.
window.fmt              = fmt;
window.fmtShort         = fmtShort;
window.fmtDate          = fmtDate;
window.monthOf          = monthOf;
window.currentPeriod      = currentPeriod;
window.buildPeriodOptions = buildPeriodOptions;
window.toastSavedEntry    = toastSavedEntry;
window.findCategory     = findCategory;
window.findSubcategory  = findSubcategory;
window.subsByCategory   = subsByCategory;
window.DRE_SUB_COLORS   = DRE_SUB_COLORS;
window.ModalShell       = ModalShell;
window.FormField        = FormField;
window.EntryDraft       = EntryDraft;

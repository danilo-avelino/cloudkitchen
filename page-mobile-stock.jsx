// page-mobile-stock.jsx — Estoque no celular (≤480px). Tela dedicada dentro do
// MobileApp. Foco do estoquista: consultar saldo, dar entrada, ver alertas e
// resolver pendências. Reaproveita 100% da camada de dados (funções db*) e os
// primitivos de mobile-ui.jsx. Gestão fina (fornecedores/categorias) fica no desktop.

// Parser BR-safe (vírgula decimal) — ver feedback_brl_number_parse.
const _pbrM = (raw) => {
  if (raw === "" || raw == null) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  let s = String(raw).trim().replace(/\s+/g, "");
  if (!s) return 0;
  const dp = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (dp >= 0) s = s.slice(0, dp).replace(/[.,]/g, "") + "." + s.slice(dp + 1);
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};
const _brl = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Recalcula status local (usado em updates otimistas). Espelha recomputeStatus do desktop.
const _mRecalc = (it) => {
  if (it.qty <= 0) return "crit";
  if (it.reorder > 0 && it.qty < it.reorder * 0.25) return "crit";
  if (it.reorder > 0 && it.qty < it.reorder) return "warn";
  return "ok";
};

function MobileStock({ scope = "all" }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tab, setTab] = useState("items"); // items | suppliers | categories | inventory | wastes
  const [items, setItems] = useState(MOCK.STOCK_ITEMS || []);
  const [categories, setCategories] = useState([]);
  const [dbCategories, setDbCategories] = useState([]); // [{id,name,...}] p/ CategoriesView
  const [suppliers, setSuppliers] = useState([]);
  const [movements, setMovements] = useState([]);     // totais por insumo dos últimos 30 dias (dbStockSummary)
  const [movesReady, setMovesReady] = useState(false); // false = consumo ainda desconhecido
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState("mock");
  const [pageLoading, setPageLoading] = useState(true);

  const [search, setSearch] = useState("");
  const [listSeg, setListSeg] = useState("all");  // all | repor | info | idle | fav | hidden
  const [legend, setLegend] = useState(null);      // filtro vindo da legenda do card de valor
  const [catFilter, setCatFilter] = useState([]);  // categorias selecionadas
  const [filterOpen, setFilterOpen] = useState(false);

  const [detail, setDetail] = useState(null);   // item em detalhe (sheet)
  const [editing, setEditing] = useState(null);  // item em edição (form)
  const [creating, setCreating] = useState(false);
  const [entryOpen, setEntryOpen] = useState(false);
  const [photoEntry, setPhotoEntry] = useState(false); // receber pela foto da nota
  const [flowDetail, setFlowDetail] = useState(null); // "in" | "out"
  const [valueModal, setValueModal] = useState(false);
  // Favoritos do usuário (user_favorite_items) — mesma regra do desktop.
  const [favs, setFavs] = useState(() => new Set());
  const [favAvailable, setFavAvailable] = useState(false);
  const [entryItemId, setEntryItemId] = useState(null); // entrada aberta a partir do detalhe
  const [adjustItem, setAdjustItem] = useState(null);
  const [repoOpen, setRepoOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [archiveItem, setArchiveItem] = useState(null);
  const [archiving, setArchiving] = useState(false);
  const alerts = window.useStockAlerts ? window.useStockAlerts() : null;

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
        const [itemsRes, catsRes, supRes, favRes] = await Promise.all([
          dbListStockItems(tid),
          dbListStockCategories(tid),
          dbListSuppliers(tid),
          typeof dbListFavoriteItems === "function" ? dbListFavoriteItems(tid) : { error: true },
        ]);
        if (cancelled) return;
        if (!favRes.error) { setFavs(new Set(favRes.data || [])); setFavAvailable(true); }
        if (itemsRes.source === "db") { setItems(itemsRes.data || []); setSource("db"); }
        if (catsRes.data) { setDbCategories(catsRes.data); setCategories(catsRes.data.map((c) => c.name).sort()); }
        if (supRes?.data) setSuppliers(supRes.data.map((s) => ({ id: s.id, name: s.name })));
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  // Movimentações dos últimos 30 dias: movimento 30d, consumo médio de cada
  // insumo (cobertura e "Parado") + realtime.
  useEffect(() => {
    if (!dbStatus.isOnline || !tenantId) return;
    let cancelled = false, timer = null;
    const load = async () => {
      const from30 = new Date(Date.now() - 30 * 864e5);
      const res = await dbStockSummary(tenantId, from30.toISOString(), null, "all");
      if (!cancelled) { setMovements(res.data || []); setMovesReady(true); }
    };
    const reloadItems = async () => {
      const { data } = await dbListStockItems(tenantId);
      if (!cancelled && data) setItems(data);
    };
    const sched = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => { if (!cancelled) { load(); reloadItems(); } }, 400); };
    load();
    const unsubs = [
      dbSubscribeTable?.("stock_movements", tenantId, sched),
      dbSubscribeTable?.("goods_receipts", tenantId, sched),
    ].filter(Boolean);
    return () => { cancelled = true; if (timer) clearTimeout(timer); unsubs.forEach((u) => { try { u(); } catch {} }); };
  }, [dbStatus.isOnline, tenantId]);

  const refetchItems = async () => {
    if (source === "db" && tenantId) {
      const { data } = await dbListStockItems(tenantId);
      if (data) setItems(data);
    }
  };

  // ===== Categorias · CRUD (mesma lógica do desktop) =====
  const createCategory = async (name) => {
    const v = String(name || "").trim();
    if (!v) return null;
    if (allCats.includes(v)) { window.showToast?.(`Categoria "${v}" já existe`, { tone: "warn" }); return null; }
    if (source === "db" && tenantId && typeof dbInsertStockCategory === "function") {
      const { data, error } = await dbInsertStockCategory(tenantId, v);
      if (error) { window.showToast?.(`Erro ao criar: ${error.message}`, { tone: "crit", ttl: 4500 }); return null; }
      if (data) setDbCategories((prev) => [...prev, data]);
    }
    setCategories((prev) => [...prev, v].sort());
    window.showToast?.(`Categoria "${v}" criada`, { tone: "ok" });
    return v;
  };
  const renameCategory = async (oldName, newName) => {
    const target = String(newName || "").trim();
    if (!target || target === oldName) return;
    if (source === "db" && typeof dbRenameStockCategory === "function") {
      const dbCat = dbCategories.find((c) => c.name === oldName);
      if (dbCat?.id) {
        const { data, error } = await dbRenameStockCategory(dbCat.id, target);
        if (error) { window.showToast?.(`Erro ao renomear: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
        setDbCategories((prev) => prev.map((c) => c.id === dbCat.id ? data : c));
      }
    }
    setCategories((prev) => { const w = prev.filter((c) => c !== oldName); return w.includes(target) ? w : [...w, target].sort(); });
    setItems((prev) => prev.map((it) => it.cat === oldName ? { ...it, cat: target } : it));
    window.showToast?.(`Categoria renomeada para "${target}"`, { tone: "ok" });
  };
  const updateCategoryFlags = async (catName, patch) => {
    if (source !== "db" || typeof dbUpdateStockCategory !== "function") { window.showToast?.("Conecte ao Supabase pra ajustar flags", { tone: "warn" }); return false; }
    const dbCat = dbCategories.find((c) => c.name === catName);
    if (!dbCat?.id) { window.showToast?.(`Categoria "${catName}" precisa ser salva primeiro`, { tone: "warn" }); return false; }
    const { data, error } = await dbUpdateStockCategory(dbCat.id, patch);
    if (error) { window.showToast?.(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
    setDbCategories((prev) => prev.map((c) => c.id === dbCat.id ? data : c));
    setItems((prev) => prev.map((it) => it.catId === dbCat.id ? { ...it, catAlertsEnabled: data.alerts_enabled !== false, catAutoShoppingEnabled: data.auto_shopping_enabled !== false } : it));
    return true;
  };
  const setCategoryAutoMinMax = async (catName, enabled) => {
    if (source !== "db" || typeof dbSetCategoryAutoMinMax !== "function") { window.showToast?.("Conecte ao Supabase pra alterar auto min/max", { tone: "warn" }); return false; }
    const dbCat = dbCategories.find((c) => c.name === catName);
    if (!dbCat?.id) { window.showToast?.(`Categoria "${catName}" precisa ser salva primeiro`, { tone: "warn" }); return false; }
    const { error } = await dbSetCategoryAutoMinMax(dbCat.id, enabled);
    if (error) { window.showToast?.(`Erro ao aplicar: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
    setDbCategories((prev) => prev.map((c) => c.id === dbCat.id ? { ...c, auto_min_max_enabled: !!enabled } : c));
    await refetchItems();
    return true;
  };
  const deleteCategory = async (name) => {
    if (items.some((it) => it.cat === name)) { window.showToast?.(`Há insumos em "${name}" · migre-os antes de excluir`, { tone: "warn", ttl: 4500 }); return; }
    if (source === "db" && typeof dbDeleteStockCategory === "function") {
      const dbCat = dbCategories.find((c) => c.name === name);
      if (dbCat?.id) {
        const { error } = await dbDeleteStockCategory(dbCat.id);
        if (error) { window.showToast?.(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
        setDbCategories((prev) => prev.filter((c) => c.id !== dbCat.id));
      }
    }
    setCategories((prev) => prev.filter((c) => c !== name));
    window.showToast?.(`Categoria "${name}" excluída`, { tone: "warn" });
  };

  const allCats = useMemo(() =>
    [...new Set([...categories, ...items.map((i) => i.cat)])].filter(Boolean).sort(),
    [categories, items]
  );

  // Só itens "acompanháveis" (categoria com alertas ligados) entram nas listas/KPIs.
  const visible = useMemo(() => items.filter((i) => i.catAlertsEnabled !== false), [items]);
  const hidden  = useMemo(() => items.filter((i) => i.catAlertsEnabled === false), [items]);

  // Situação de cada insumo (mesma regra do desktop · page-stock.jsx).
  const activity = useMemo(() => (movesReady && window.skStockActivity ? window.skStockActivity(movements) : null), [movements, movesReady]);
  const decorate = (it) => window.skStockDecorate(it, activity);
  const rowsVisible = useMemo(() => visible.map(decorate), [visible, activity]);
  const rowsHidden  = useMemo(() => hidden.map(decorate), [hidden, activity]);
  const health = useMemo(() => {
    const c = { ok: 0, info: 0, warn: 0, zero: 0, none: 0, idle: 0 };
    for (const r of rowsVisible) c[r.st === "crit" || r.st === "neg" ? "zero" : r.st] += 1;
    return c;
  }, [rowsVisible]);
  const isRepor = (r) => r.st === "crit" || r.st === "warn";
  const SEG_FIL = {
    all: () => true, repor: isRepor, info: (r) => r.st === "info", idle: (r) => r.st === "idle",
    fav: (r) => favs.has(r.id), hidden: () => true,
  };
  const LEG_FIL = {
    ok: (r) => r.st === "ok", info: (r) => r.st === "info", warn: (r) => r.st === "warn",
    zero: (r) => r.st === "crit" || r.st === "neg", none: (r) => r.st === "none", idle: (r) => r.st === "idle",
  };
  const filtered = useMemo(() => {
    const q = search.trim();
    const base = listSeg === "hidden" ? rowsHidden : rowsVisible;
    return base
      .filter((r) => {
        if (!(SEG_FIL[listSeg] || SEG_FIL.all)(r)) return false;
        if (legend && listSeg !== "hidden" && !LEG_FIL[legend](r)) return false;
        if (catFilter.length > 0 && !catFilter.includes(r.cat)) return false;
        if (scope !== "all" && r.alloc && r.alloc[scope] === 0) return false;
        if (q && typeof window.fuzzyMatch === "function" && !window.fuzzyMatch(r.name, q) && !window.fuzzyMatch(r.supplier || "", q) && !window.fuzzyMatch(r.id, q)) return false;
        return true;
      })
      .sort((a, b) => (a.meta.r - b.meta.r) || (a.days - b.days) || a.name.localeCompare(b.name, "pt-BR"));
  }, [rowsVisible, rowsHidden, listSeg, legend, catFilter, search, scope, favs]);

  // Favoritos ficam em cartões acima da lista, independentes dos filtros.
  const favItems = useMemo(() => rowsVisible.filter((r) => favs.has(r.id)), [rowsVisible, favs]);
  const repoRows = useMemo(() => rowsVisible.filter((r) => r.repoQty > 0), [rowsVisible]);
  const repoTotal = repoRows.reduce((t, r) => t + r.repoQty * (Number(r.cost) || 0), 0);
  const detailRow = detail
    ? (rowsVisible.find((r) => r.id === detail.id) || rowsHidden.find((r) => r.id === detail.id) || decorate(items.find((x) => x.id === detail.id) || detail))
    : null;

  const toggleFav = async (id) => {
    if (!favAvailable || !tenantId) return;
    const wasFav = favs.has(id);
    setFavs((cur) => { const n = new Set(cur); wasFav ? n.delete(id) : n.add(id); return n; });
    const fn = wasFav ? dbRemoveFavoriteItem : dbAddFavoriteItem;
    const { error } = await fn(tenantId, id);
    if (error) {
      setFavs((cur) => { const n = new Set(cur); wasFav ? n.add(id) : n.delete(id); return n; });
      window.showToast?.(`Erro ao salvar favorito: ${error.message}`, { tone: "crit", ttl: 4000 });
    }
  };

  const totalValue = useMemo(() => items.reduce((s, i) => s + Math.max(0, i.qty) * i.cost, 0), [items]);

  const flows = useMemo(() => {
    let entradas = 0, saidas = 0, perdas = 0;
    for (const mv of movements) {
      const v = Math.abs(mv.delta || 0) * (mv.unitCost || 0);
      if (mv.kind === "in") entradas += v;
      else if (mv.kind === "out" || mv.kind === "loss" || mv.kind === "expiration") { saidas += v; if (mv.kind !== "out") perdas += v; }
      else if (mv.kind === "adjust") { if ((mv.delta || 0) > 0) entradas += v; else if ((mv.delta || 0) < 0) saidas += v; }
    }
    return { entradas, saidas, perdas };
  }, [movements]);

  // Abrir um insumo vindo do sino (stock-alerts.jsx · skOpenStockItem).
  useEffect(() => {
    if (pageLoading) return;
    const tryOpen = (id) => {
      if (!id) return;
      const it = items.find((x) => x.id === id);
      if (!it) return;
      window.__skOpenStockItem = null;
      setTab("items");
      setDetail(it);
    };
    tryOpen(window.__skOpenStockItem);
    const onEv = (e) => tryOpen(e.detail);
    window.addEventListener("sk:open-stock-item", onEv);
    return () => window.removeEventListener("sk:open-stock-item", onEv);
  }, [items, pageLoading]);

  const openAlert = (ev) => {
    alerts?.markRead([ev.id]);
    const it = items.find((x) => x.id === ev.itemId);
    if (it) setDetail(it);
  };

  // ===== Handlers (mesma lógica dos db* do desktop) =====
  const handleEntry = async (lines, note) => {
    const clean = lines.filter((l) => _pbrM(l.qty) > 0);
    if (clean.length === 0) return { ok: false };
    // otimista
    setItems((prev) => prev.map((it) => {
      const ln = clean.find((l) => l.itemId === it.id);
      if (!ln) return it;
      const qty = _pbrM(ln.qty), cost = _pbrM(ln.cost);
      const updated = { ...it, qty: it.qty + qty, cost: cost > 0 ? cost : it.cost };
      return { ...updated, status: _mRecalc(updated) };
    }));
    if (source === "db" && tenantId) {
      const fails = [];
      for (const ln of clean) {
        const { error } = await dbApplyStockMovement(tenantId, ln.itemId, _pbrM(ln.qty), "in", note || "Entrada manual", _pbrM(ln.cost) || undefined);
        if (error) fails.push(error);
      }
      await refetchItems();
      if (fails.length) { window.showToast?.(`Erro em ${fails.length} item(ns): ${fails[0].message}`, { tone: "crit", ttl: 4500 }); return { ok: false }; }
      window.showToast?.(`${clean.length} entrada(s) registrada(s)`, { tone: "ok" });
      return { ok: true };
    }
    window.showToast?.(`${clean.length} entrada(s) registrada(s)`, { tone: "ok" });
    return { ok: true };
  };

  const handleSaveItem = async (id, draft) => {
    if (source === "db" && tenantId) {
      let catId = null;
      // resolve/cria categoria por nome
      const { data: cats } = await dbListStockCategories(tenantId);
      catId = (cats || []).find((c) => c.name === draft.cat)?.id;
      if (!catId && draft.cat && typeof dbInsertStockCategory === "function") {
        const { data: nc } = await dbInsertStockCategory(tenantId, draft.cat);
        if (nc) catId = nc.id;
      }
      const payload = {
        name: draft.name, unit: draft.unit, cost: draft.cost,
        reorder: draft.min, max: draft.max, exp: draft.exp,
        catId, supplierId: draft.supplierId || null, composeCmv: draft.composeCmv,
        // Peso por unidade: só vai quando o modal mandou (patch sem a chave não
        // pode zerar a porção do item).
        ...(draft.portionQty  !== undefined ? { portionQty:  draft.portionQty  } : {}),
        ...(draft.portionUnit !== undefined ? { portionUnit: draft.portionUnit } : {}),
      };
      if (id) {
        if (draft.qty !== undefined) payload.qty = draft.qty;
        const { data, error } = await dbUpdateStockItem(id, payload);
        if (error) { window.showToast?.(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 5000 }); return { ok: false }; }
        setItems((prev) => prev.map((it) => it.id === id ? data : it));
        window.showToast?.("Insumo atualizado", { tone: "ok" });
      } else {
        const { data, error } = await dbInsertStockItem(tenantId, { ...draft, catId, supplierId: draft.supplierId || null, reorder: draft.min });
        if (error) { window.showToast?.(`Erro ao criar: ${error.message}`, { tone: "crit", ttl: 5000 }); return { ok: false }; }
        setItems((prev) => [data, ...prev]);
        window.showToast?.(`Insumo "${data.name}" criado`, { tone: "ok" });
      }
      return { ok: true };
    }
    // mock
    if (id) {
      setItems((prev) => prev.map((it) => it.id === id ? { ...it, ...draft, reorder: draft.min, status: _mRecalc({ ...it, ...draft, reorder: draft.min }) } : it));
    } else {
      const nid = `INS-${Date.now().toString(36).slice(-4).toUpperCase()}`;
      const ni = { id: nid, ...draft, reorder: draft.min, usage30d: 0, alloc: {}, supplier: suppliers.find((s) => s.id === draft.supplierId)?.name || null };
      ni.status = _mRecalc(ni);
      setItems((prev) => [ni, ...prev]);
    }
    window.showToast?.(id ? "Insumo atualizado (mock)" : "Insumo criado (mock)", { tone: "warn" });
    return { ok: true };
  };

  const handleDeleteItem = async (id) => {
    if (source === "db") {
      const { error } = await dbDeleteStockItem(id);
      if (error) { window.showToast?.(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 }); return { ok: false }; }
    }
    setItems((prev) => prev.filter((it) => it.id !== id));
    window.showToast?.("Insumo excluído", { tone: "ok" });
    return { ok: true };
  };

  // Ajuste de saldo: grava um movimento 'adjust' com a diferença (movimentos são
  // imutáveis; corrigir = lançar o inverso). Mesma regra do desktop.
  const handleAdjust = async (item, countedQty, reason) => {
    const delta = countedQty - (Number(item.qty) || 0);
    if (Math.abs(delta) < 1e-9) { setAdjustItem(null); return; }
    if (source !== "db" || !tenantId) { window.showToast?.("Conecte ao Supabase para ajustar o saldo", { tone: "warn" }); return; }
    const { error } = await dbApplyStockMovement(
      tenantId, item.id, delta, "adjust",
      `Ajuste manual${reason ? ": " + reason : ""}`,
      undefined, { referenceType: "manual" },
    );
    if (error) { window.showToast?.(`Erro ao ajustar: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
    await refetchItems();
    setAdjustItem(null);
    window.showToast?.(`Saldo de ${item.name} ajustado`, { tone: "ok" });
  };

  // "Arquivar" o insumo parado = mesmo soft delete do Excluir (is_active=false).
  const performArchive = async () => {
    if (!archiveItem || archiving) return;
    setArchiving(true);
    try {
      const { error } = await dbDeleteStockItem(archiveItem.id);
      if (error) { window.showToast?.(`Erro ao arquivar: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      setItems((prev) => prev.filter((it) => it.id !== archiveItem.id));
      window.showToast?.(`"${archiveItem.name}" arquivado`, { tone: "ok" });
      setArchiveItem(null);
    } finally {
      setArchiving(false);
    }
  };

  if (pageLoading) return <PageLoading label="Carregando estoque…" variant="table" />;

  return (
    <MobilePage>
      <SegTabs value={tab} onChange={setTab} options={[
        { id: "items", label: "Insumos", count: rowsVisible.length },
        { id: "inventory", label: "Inventário" },
        { id: "suppliers", label: "Fornecedores" },
        { id: "categories", label: "Categorias" },
        { id: "wastes", label: "Desperdícios", tone: "crit" },
      ]} />

      {tab === "items" && (
        <>
          <MobileScroll style={{ padding: "12px 14px 14px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <MobileStockAlertsCard alerts={alerts} onOpen={openAlert} onAll={() => setAlertsOpen(true)} />

            <MobileStockValueCard
              totalValue={totalValue} count={rowsVisible.length} health={health} legend={legend} flows={flows}
              onLegend={(k) => {
                setLegend((cur) => (cur === k ? null : k));
                setListSeg("all");
                document.getElementById("sk-m-stock-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
              onFlow={(dir) => setFlowDetail(dir)}
              onValue={() => setValueModal(true)}
            />

            <button type="button" className="sk-st-card" onClick={() => setRepoOpen(true)} style={{
              display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "12px 14px", textAlign: "left",
              background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14, fontFamily: "var(--sans)", cursor: "pointer",
            }}>
              <span style={{ width: 36, height: 36, borderRadius: 10, background: "var(--bg-2)", display: "grid", placeItems: "center", color: "var(--fg-1)", flexShrink: 0 }}><I.ShoppingList size={17} /></span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 14.5, fontWeight: 600, color: "var(--fg-0)" }}>Lista de reposição</span>
                <span className="tnum" style={{ display: "block", marginTop: 1, fontSize: 12.5, color: "var(--fg-3)" }}>
                  {repoRows.length} {repoRows.length === 1 ? "item" : "itens"} · {_brl(repoTotal)}
                </span>
              </span>
              <I.ChevronR size={16} style={{ color: "var(--fg-4)" }} />
            </button>

            {/* Favoritos · cartões com a barra de nível, rolagem horizontal */}
            {favItems.length > 0 && window.StockFavCard && (
              <div>
                <MSectionLabel style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <I.Star size={13} fill="currentColor" style={{ color: "#e3b341" }} />
                  Favoritos <span className="tnum" style={{ color: "var(--fg-3)", fontWeight: 500 }}>{favItems.length}</span>
                </MSectionLabel>
                <div style={{ display: "flex", gap: 8, overflowX: "auto", margin: "8px -14px 0", padding: "0 14px 4px", scrollbarWidth: "none" }}>
                  {favItems.map((r) => (
                    <div key={r.id} style={{ flex: "0 0 236px" }}>
                      <window.StockFavCard it={r} onClick={() => setDetail(r)} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div id="sk-m-stock-list" style={{ scrollMarginTop: 8, display: "flex", gap: 8 }}>
              <div style={{ flex: 1 }}><MSearch value={search} onChange={setSearch} placeholder="Buscar insumo" /></div>
              <button onClick={() => setFilterOpen(true)} aria-label="Filtrar por categoria" style={{
                width: 44, height: 44, borderRadius: 12, flexShrink: 0, position: "relative",
                background: catFilter.length > 0 ? "var(--accent-soft)" : "var(--bg-1)",
                border: `1px solid ${catFilter.length > 0 ? "var(--accent-line)" : "var(--line)"}`,
                color: catFilter.length > 0 ? "var(--accent-bright)" : "var(--fg-2)", display: "grid", placeItems: "center",
              }}>
                <I.Filter size={17} />
                {catFilter.length > 0 && (
                  <span style={{ position: "absolute", top: -6, right: -6, minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: "var(--accent-bright)", color: "var(--accent-fg, #07080a)", fontSize: 11.5, fontWeight: 700, display: "grid", placeItems: "center" }}>{catFilter.length}</span>
                )}
              </button>
            </div>

            <div role="group" aria-label="Filtro" style={{ display: "flex", gap: 6, overflowX: "auto", margin: "0 -14px", padding: "0 14px 2px", scrollbarWidth: "none" }}>
              {[
                { id: "all",   label: "Todos",        count: rowsVisible.length },
                { id: "repor", label: "Repor",        count: rowsVisible.filter(isRepor).length },
                { id: "info",  label: "Acima do máx", count: health.info },
                { id: "idle",  label: "Parados",      count: health.idle },
                ...(favAvailable ? [{ id: "fav", label: "Favoritos", count: favItems.length }] : []),
                ...(rowsHidden.length > 0 ? [{ id: "hidden", label: "Ocultos", count: rowsHidden.length }] : []),
              ].map((f) => {
                const on = listSeg === f.id;
                return (
                  <button key={f.id} type="button" aria-pressed={on} onClick={() => { setListSeg(f.id); if (f.id === "hidden") setLegend(null); }} style={{
                    flex: "none", display: "inline-flex", alignItems: "center", gap: 6, height: 34, padding: "0 12px", borderRadius: 999,
                    background: on ? "var(--fg-0)" : "var(--bg-1)", color: on ? "var(--bg-1)" : "var(--fg-1)",
                    border: `1px solid ${on ? "var(--fg-0)" : "var(--line)"}`, fontFamily: "var(--sans)", fontSize: 13, fontWeight: on ? 600 : 500,
                  }}>
                    {f.label}<span className="tnum" style={{ opacity: on ? 0.75 : 0.6, fontWeight: 500 }}>{f.count}</span>
                  </button>
                );
              })}
            </div>

            {legend && listSeg !== "hidden" && (
              <button type="button" onClick={() => setLegend(null)} aria-label={`Remover filtro ${_M_LEGEND[legend]}`} style={{
                alignSelf: "flex-start", display: "inline-flex", alignItems: "center", gap: 6, height: 32, padding: "0 10px 0 12px", borderRadius: 999,
                background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-bright)",
                fontFamily: "var(--sans)", fontSize: 12.5, fontWeight: 600,
              }}>
                {_M_LEGEND[legend]}<I.X size={12} />
              </button>
            )}

            {filtered.length === 0 ? (
              <div style={{ textAlign: "center", padding: "32px 12px", color: "var(--fg-3)", fontSize: 13 }}>
                Nenhum insumo encontrado.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {filtered.map((r) => (
                  <MobileStockRow key={r.id} r={r} fav={favs.has(r.id)} onTap={() => setDetail(r)} />
                ))}
              </div>
            )}
            <div className="tnum" style={{ textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>
              Mostrando {filtered.length} de {listSeg === "hidden" ? rowsHidden.length : rowsVisible.length} insumos
            </div>
          </div>
          </MobileScroll>

          <MobileBottomBar>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setCreating(true)} style={{ height: 52, padding: "0 16px", borderRadius: 10, flexShrink: 0, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                <I.Plus size={16} />Novo
              </button>
              {source === "db" && tenantId && (
                <button onClick={() => setPhotoEntry(true)} aria-label="Receber por foto" title="Receber por foto" style={{ height: 52, padding: "0 16px", borderRadius: 10, flexShrink: 0, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                  <I.Camera size={18} />Foto
                </button>
              )}
              <div style={{ flex: 1 }}>
                <MPrimaryButton onClick={() => { setEntryItemId(null); setEntryOpen(true); }}><I.Plus size={16} />Entrada</MPrimaryButton>
              </div>
            </div>
          </MobileBottomBar>
        </>
      )}

      {tab === "inventory" && (
        <MobileScroll>
          {typeof Inventory === "function" ? <Inventory mobile /> : <div style={{ padding: 24, color: "var(--fg-3)" }}>Inventário indisponível.</div>}
        </MobileScroll>
      )}

      {tab === "suppliers" && (
        <MobileScroll style={{ padding: "14px" }}>
          {typeof SuppliersView === "function" ? <SuppliersView /> : <div style={{ padding: 24, color: "var(--fg-3)" }}>Fornecedores indisponível.</div>}
        </MobileScroll>
      )}

      {tab === "categories" && (
        <MobileScroll style={{ padding: "14px" }}>
          {typeof CategoriesView === "function" ? (
            <CategoriesView
              categories={allCats}
              dbCategories={dbCategories}
              items={items}
              isDb={source === "db"}
              onCreate={createCategory}
              onRename={renameCategory}
              onUpdateFlags={updateCategoryFlags}
              onSetAutoMinMax={setCategoryAutoMinMax}
              onDelete={deleteCategory}
            />
          ) : <div style={{ padding: 24, color: "var(--fg-3)" }}>Categorias indisponível.</div>}
        </MobileScroll>
      )}

      {tab === "wastes" && (
        <MobileScroll style={{ padding: "14px" }}>
          {typeof WastesView === "function"
            ? <WastesView tenantId={tenantId} items={items} onApplied={refetchItems} />
            : <div style={{ padding: 24, color: "var(--fg-3)" }}>Desperdícios indisponível.</div>}
        </MobileScroll>
      )}

      {/* ===== Sheets ===== */}
      {filterOpen && (
        <StockFilterSheet
          catFilter={catFilter} setCatFilter={setCatFilter}
          allCats={allCats}
          onClose={() => setFilterOpen(false)}
        />
      )}

      {detailRow && (
        <MobileStockDetail
          r={detailRow}
          onClose={() => setDetail(null)}
          isFav={favAvailable ? favs.has(detailRow.id) : null}
          onToggleFav={() => toggleFav(detailRow.id)}
          openEvent={alerts?.openByItem?.[detailRow.id] || null}
          onItemPatched={(p) => setItems((prev) => prev.map((x) => x.id === detailRow.id ? { ...x, ...p } : x))}
          onEdit={() => { setEditing(items.find((x) => x.id === detailRow.id) || detailRow); setDetail(null); }}
          onEntry={() => { setEntryItemId(detailRow.id); setEntryOpen(true); setDetail(null); }}
          onAdjust={() => { setAdjustItem(detailRow); setDetail(null); }}
          onRepo={() => { setDetail(null); setRepoOpen(true); }}
          onArchive={() => { setArchiveItem(detailRow); setDetail(null); }}
        />
      )}

      {(creating || editing) && (
        <StockItemFormSheet
          initial={editing}
          allCats={allCats}
          suppliers={suppliers}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSave={async (draft) => {
            const r = await handleSaveItem(editing?.id || null, draft);
            if (r.ok) { setCreating(false); setEditing(null); }
            return r;
          }}
          onDelete={editing ? async () => {
            const r = await handleDeleteItem(editing.id);
            if (r.ok) setEditing(null);
          } : null}
        />
      )}

      {photoEntry && <window.StockReceiptModal items={items} categorias={dbCategories} tid={tenantId} onCreated={(it) => setItems((prev) => [it, ...prev])} mobile onClose={() => setPhotoEntry(false)} onDone={refetchItems} />}

      {entryOpen && (
        <StockEntrySheet
          items={items}
          initialItemId={entryItemId}
          onClose={() => setEntryOpen(false)}
          onConfirm={async (lines, note) => {
            const r = await handleEntry(lines, note);
            if (r.ok) setEntryOpen(false);
            return r;
          }}
        />
      )}

      {flowDetail && window.StockFlowDetailModal && (
        <window.StockFlowDetailModal direction={flowDetail} periodLabel="Últimos 30 dias" from={new Date(Date.now() - 30 * 864e5).toISOString()} to={null} onClose={() => setFlowDetail(null)} />
      )}
      {valueModal && (
        <StockValueSheet items={items} onClose={() => setValueModal(false)} />
      )}
      {repoOpen && window.StockRepoModal && (
        <window.StockRepoModal rows={repoRows} onClose={() => setRepoOpen(false)} />
      )}
      {alertsOpen && window.StockAlertsSheet && (
        <window.StockAlertsSheet onClose={() => setAlertsOpen(false)}
                                 onOpenItem={(id) => { setAlertsOpen(false); const it = items.find((x) => x.id === id); if (it) setDetail(it); }} />
      )}
      {adjustItem && window.StockAdjustModal && (
        <window.StockAdjustModal item={adjustItem} onClose={() => setAdjustItem(null)}
                                 onSave={(qty, reason) => handleAdjust(adjustItem, qty, reason)} />
      )}
      {typeof ConfirmDialog === "function" && (
        <ConfirmDialog
          open={!!archiveItem}
          tone="danger"
          title={archiveItem ? `Arquivar ${archiveItem.name}?` : "Arquivar insumo?"}
          message="Some da lista e dos alertas. O histórico fica guardado."
          confirmLabel={archiving ? "Carregando…" : "Arquivar"}
          cancelLabel="Manter"
          busy={archiving}
          onCancel={() => { if (!archiving) setArchiveItem(null); }}
          onConfirm={performArchive}
        />
      )}
    </MobilePage>
  );
}

const _M_LEGEND = { ok: "Em dia", info: "Acima do máximo", warn: "Abaixo do mínimo", zero: "Zerado ou negativo", none: "Sem mín/máx", idle: "Parado" };
const _mNum = (v, d) => window.skNum(v, d);

// ===== Card "Alertas do estoque" · últimos 4 abertos + abrir a central =====
function MobileStockAlertsCard({ alerts, onOpen, onAll }) {
  const Row = window.StockAlertRow;
  const open = (alerts?.events || []).filter((e) => !e.resolvedAt);
  const top = open.slice(0, 4);
  return (
    <section aria-labelledby="sk-m-alertas" style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden" }}>
      <div style={{ padding: "12px 14px 8px", display: "flex", alignItems: "center", gap: 8 }}>
        <h2 id="sk-m-alertas" style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>Alertas do estoque</h2>
        {alerts?.unreadCount > 0 && (
          <span className="tnum" style={{ display: "inline-flex", alignItems: "center", height: 22, padding: "0 9px", borderRadius: 999, background: "var(--accent-soft)", color: "var(--accent-bright)", fontSize: 12, fontWeight: 600 }}>
            {alerts.unreadCount} {alerts.unreadCount === 1 ? "novo" : "novos"}
          </span>
        )}
      </div>
      {!alerts?.ready ? (
        <div style={{ padding: "8px 14px 14px", fontSize: 12.5, color: "var(--fg-3)" }}>Carregando…</div>
      ) : top.length === 0 ? (
        <div style={{ padding: "8px 14px 14px", fontSize: 12.5, color: "var(--fg-3)" }}>Nenhum alerta aberto.</div>
      ) : (
        <div style={{ borderTop: "1px solid var(--line)" }}>
          {Row && top.map((ev) => <Row key={ev.id} ev={ev} variant="bell" onOpen={onOpen} />)}
        </div>
      )}
      <button type="button" onClick={onAll} style={{
        display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", height: 46, padding: "0 14px",
        border: 0, borderTop: "1px solid var(--line)", background: "transparent", fontFamily: "var(--sans)", cursor: "pointer",
      }}>
        <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--accent-bright)" }}>Ver todos os alertas</span>
        <span className="tnum" style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12.5, color: "var(--fg-3)" }}>
          {open.length} {open.length === 1 ? "aberto" : "abertos"}<I.ChevronR size={14} />
        </span>
      </button>
    </section>
  );
}

// ===== Card "Valor em estoque" · situação dos insumos + movimento 30 dias =====
function MobileStockValueCard({ totalValue, count, health, legend, onLegend, flows, onFlow, onValue }) {
  const brl = (v) => (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [int, cents] = brl(totalValue).split(",");
  const H = [
    ["ok",   "var(--ok)"],
    ["info", "var(--info)"],
    ["warn", "var(--warn)"],
    ["zero", "var(--crit)"],
    ["none", "var(--fg-4)"],
    ["idle", "var(--line-strong)"],
  ];
  const short = (v) => {
    const n = Number(v) || 0;
    if (n >= 1e6) return `R$ ${(n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi`;
    if (n >= 1e3) return `R$ ${(n / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
    return `R$ ${n.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;
  };
  const tiles = [
    ["in", "Entradas 30d", flows.entradas, "var(--ok)"],
    ["out", "Saídas 30d", flows.saidas, "var(--fg-2)"],
    [null, "Perdas 30d", flows.perdas, flows.perdas > 0 ? "var(--warn)" : "var(--fg-4)"],
  ];
  return (
    <section aria-labelledby="sk-m-valor" style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14, padding: "14px" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <h2 id="sk-m-valor" style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>Valor em estoque</h2>
        <span style={{ fontSize: 12, color: "var(--fg-3)" }}>custo da última compra</span>
      </div>
      <button type="button" onClick={onValue} className="tnum" style={{ marginTop: 4, border: 0, background: "none", padding: 0, fontFamily: "var(--sans)", fontSize: 30, fontWeight: 600, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>
        R$ {int}<span style={{ fontSize: 17, color: "var(--fg-3)" }}>,{cents}</span>
      </button>
      <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--fg-3)" }}>Situação dos {count} insumos</div>
      <div role="img" aria-label={H.map(([k]) => `${_M_LEGEND[k]} ${health[k]}`).join(", ")} style={{ marginTop: 6, display: "flex", gap: 2, height: 10 }}>
        {H.filter(([k]) => health[k] > 0).map(([k, c]) => (
          <span key={k} style={{ flex: `${health[k]} 0 0`, minWidth: 6, borderRadius: 3, background: c }} />
        ))}
      </div>
      <div style={{ margin: "6px -6px 0", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 6px" }}>
        {H.map(([k, c]) => (
          <button key={k} type="button" onClick={() => onLegend(k)} aria-pressed={legend === k} style={{
            display: "flex", alignItems: "center", gap: 7, minHeight: 34, padding: "0 6px", borderRadius: 8, border: 0,
            background: legend === k ? "var(--bg-3)" : "transparent", fontFamily: "var(--sans)", fontSize: 12.5, color: "var(--fg-2)", textAlign: "left",
          }}>
            <span style={{ flex: "none", width: 8, height: 8, borderRadius: 2, background: c }} />
            <span style={{ flex: 1, minWidth: 0 }}>{_M_LEGEND[k]}</span>
            <span className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{health[k]}</span>
          </button>
        ))}
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--fg-3)", lineHeight: 1.45 }}>
        Parado = zerado e sem consumo há 30 dias ou mais. Não gera alerta.
      </p>
      <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 1, background: "var(--line)", border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden" }}>
        {tiles.map(([dir, l, v, c]) => (
          <button key={l} type="button" onClick={dir ? () => onFlow(dir) : undefined} disabled={!dir} style={{
            display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 3, padding: "10px", border: 0,
            background: "var(--bg-1)", fontFamily: "var(--sans)", textAlign: "left", cursor: dir ? "pointer" : "default",
          }}>
            <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--fg-3)" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: c }} />{l}
            </span>
            <span className="tnum" style={{ fontSize: 14, fontWeight: 600, color: "var(--fg-0)" }}>{short(v)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

// ===== Linha da lista · saldo + situação, cobertura, barra de nível =====
function MobileStockRow({ r, fav, onTap }) {
  const LevelBar = window.SkLevelBar;
  const qtyFg = r.st === "idle" ? "var(--fg-3)" : r.qty <= 0 ? "var(--crit)" : "var(--fg-0)";
  return (
    <button type="button" onClick={onTap} style={{
      display: "flex", flexDirection: "column", gap: 6, width: "100%", padding: "12px 14px", textAlign: "left",
      background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 12, fontFamily: "var(--sans)", color: "inherit",
    }}>
      <span style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 14.5, fontWeight: 600, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</span>
        {fav && <I.Star size={12} fill="currentColor" style={{ color: "#e3b341", flexShrink: 0 }} />}
        <span className="tnum" style={{ flexShrink: 0, fontSize: 12.5, color: "var(--fg-2)" }}>{_brl(r.value)}</span>
      </span>
      <span className="tnum" style={{ display: "flex", alignItems: "baseline", gap: 6, width: "100%", fontSize: 13 }}>
        <span style={{ fontWeight: 600, color: qtyFg }}>{_mNum(r.qty)} {r.unit}</span>
        <span style={{ color: r.meta.fg }}>· {r.meta.l}</span>
        <span style={{ marginLeft: "auto", fontSize: 12.5, color: r.covFg }}>{r.cov}</span>
      </span>
      {r.hasMm && LevelBar && (
        <>
          <LevelBar r={r} width="100%" height={6} />
          <span className="tnum" style={{ fontSize: 11.5, color: "var(--fg-3)" }}>
            {r.min ? `mín ${_mNum(r.min)}` : "sem mín"} · {r.maxQ != null ? `máx ${_mNum(r.maxQ)}` : "sem máx"} {r.unit}
          </span>
        </>
      )}
    </button>
  );
}

// ===== Detalhe do insumo · tela cheia (corpo compartilhado com o desktop) =====
function MobileStockDetail({ r, onClose, isFav, onToggleFav, openEvent, onItemPatched, onEdit, onEntry, onAdjust, onRepo, onArchive }) {
  const Body = window.StockItemDetailBody;
  const btn2 = { height: 50, padding: "0 14px", borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, flexShrink: 0 };
  return (
    <FullSheet
      title={r.name}
      subtitle={`${r.cat}${r.supplier ? ` · ${r.supplier}` : ""}`}
      onBack={onClose}
      footer={
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={onEdit} aria-label="Editar insumo" style={btn2}><I.Edit size={15} /></button>
          <button type="button" onClick={onAdjust} style={btn2}>Ajustar saldo</button>
          <div style={{ flex: 1 }}><MPrimaryButton onClick={onEntry}><I.Plus size={16} />Entrada</MPrimaryButton></div>
        </div>
      }
    >
      <div style={{ margin: "-14px -16px" }}>
        {Body && (
          <Body item={r} mobile isFav={isFav} onToggleFav={onToggleFav} openEvent={openEvent} onItemPatched={onItemPatched}
                onEdit={onEdit} onEntry={onEntry} onRepo={onRepo} onArchive={onArchive} />
        )}
      </div>
    </FullSheet>
  );
}

// ===== Form de criar/editar insumo (full sheet) =====
function StockItemFormSheet({ initial, allCats, suppliers, onClose, onSave, onDelete }) {
  const isEdit = !!initial;
  // Item do catálogo de abastecimento de uma central: mín/máx são dela.
  const centralManaged = !!initial?.managedByCentralId;
  const [name, setName] = useState(initial?.name ?? "");
  const [cat, setCat] = useState(initial?.cat ?? (allCats[0] || ""));
  const [unit, setUnit] = useState(initial?.unit ?? "kg");
  const [cost, setCost] = useState(initial?.cost != null ? String(initial.cost) : "");
  const [qty, setQty] = useState(initial?.qty != null ? String(initial.qty) : "0");
  const [min, setMin] = useState(initial?.reorder != null ? String(initial.reorder) : "");
  const [max, setMax] = useState(initial?.max != null ? String(initial.max) : "");
  const [exp, setExp] = useState(initial?.exp && initial.exp !== "—" ? initial.exp : "");
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? "");
  const [composeCmv, setComposeCmv] = useState(initial?.composeCmv !== false);
  // Peso de 1 unidade em gramas (grava em kg). Só para itens em "un" — é o que
  // permite a Produção calcular desperdício.
  const [weightG, setWeightG] = useState(
    initial?.portionQty != null
      ? String(initial.portionUnit === "g" ? initial.portionQty : initial.portionQty * 1000)
      : ""
  );
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const weightGN = _pbrM(weightG);
  const minN = _pbrM(min), maxN = _pbrM(max);
  const errName = !name.trim();
  const errMax = maxN > 0 && minN > 0 && maxN < minN;
  const valid = !errName && !errMax && !!cat.trim() && !!unit.trim();

  const submit = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(), cat: cat.trim(), unit: unit.trim(),
        cost: _pbrM(cost), qty: _pbrM(qty), min: minN, max: maxN,
        exp: exp.trim(), supplierId: supplierId || null, composeCmv,
        portionQty:  unit === "un" && weightGN > 0 ? weightGN / 1000 : (unit === "un" ? null : initial?.portionQty ?? null),
        portionUnit: unit === "un" && weightGN > 0 ? "kg" : (unit === "un" ? null : initial?.portionUnit ?? null),
      });
    } finally { setSaving(false); }
  };
  const doDelete = async () => {
    if (deleting || !onDelete) return;
    setDeleting(true);
    try { await onDelete(); } finally { setDeleting(false); }
  };

  return (
    <FullSheet
      title={isEdit ? "Editar insumo" : "Novo insumo"}
      subtitle={isEdit ? initial.id : "Cadastrar item no estoque"}
      onBack={saving || deleting ? undefined : onClose}
      footer={
        <MPrimaryButton onClick={submit} disabled={!valid} loading={saving}>
          {isEdit ? "Salvar alterações" : "Cadastrar insumo"}
        </MPrimaryButton>
      }
    >
      <MField label="Nome do insumo" error={errName ? "Obrigatório" : null}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Farinha de trigo" autoFocus
               style={{ ...mInput, borderColor: errName ? "var(--crit)" : "var(--line)" }} />
      </MField>

      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <MField label="Categoria">
            <select value={cat} onChange={(e) => setCat(e.target.value)} style={mInput}>
              <option value="" disabled>Selecione…</option>
              {allCats.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </MField>
        </div>
        <div style={{ width: 96 }}>
          <MField label="Unidade">
            <select value={unit} onChange={(e) => setUnit(e.target.value)} style={mInput}>
              <option value="kg">kg</option>
              <option value="un">un</option>
            </select>
          </MField>
        </div>
      </div>

      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <MField label="Custo unit. (R$)">
            <input value={cost} inputMode="decimal" onChange={(e) => setCost(e.target.value)} placeholder="0,00" style={mInput} />
          </MField>
        </div>
        {!isEdit && (
          <div style={{ flex: 1 }}>
            <MField label={`Qtd inicial (${unit})`}>
              <input value={qty} inputMode="decimal" onChange={(e) => setQty(e.target.value)} placeholder="0" style={mInput} />
            </MField>
          </div>
        )}
      </div>

      {unit === "un" && (
        <MField label="Peso por unidade (g)" hint="Quanto pesa 1 unidade. A Produção usa para calcular desperdício.">
          <input value={weightG} inputMode="decimal" onChange={(e) => setWeightG(e.target.value)}
                 placeholder="ex.: 3000 para 3 kg" style={mInput} />
        </MField>
      )}

      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <MField label={`Mínimo (${unit})`} hint={centralManaged ? "Gerido pela central." : "Aciona compra."}>
            <input value={min} inputMode="decimal" onChange={(e) => setMin(e.target.value)} placeholder="0"
                   disabled={centralManaged} style={mInput} />
          </MField>
        </div>
        <div style={{ flex: 1 }}>
          <MField label={`Máximo (${unit})`} error={errMax ? "≥ mínimo" : null}
                  hint={errMax ? null : centralManaged ? "Gerido pela central." : "Alvo após compra."}>
            <input value={max} inputMode="decimal" onChange={(e) => setMax(e.target.value)} placeholder="0"
                   disabled={centralManaged}
                   style={{ ...mInput, borderColor: errMax ? "var(--crit)" : "var(--line)" }} />
          </MField>
        </div>
      </div>

      <MField label="Validade (opcional)" hint="Formato livre · ex.: 12/05">
        <input value={exp} onChange={(e) => setExp(e.target.value)} placeholder="—" style={mInput} />
      </MField>

      <MField label="Fornecedor (opcional)" hint={suppliers.length === 0 ? "Cadastre no desktop" : null}>
        <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={suppliers.length === 0} style={mInput}>
          <option value="">— Sem fornecedor —</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </MField>

      <label style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px", borderRadius: 10, background: composeCmv ? "var(--ok-soft)" : "var(--bg-2)", border: `1px solid ${composeCmv ? "var(--ok-line)" : "var(--line)"}` }}>
        <input type="checkbox" checked={composeCmv} onChange={(e) => setComposeCmv(e.target.checked)} style={{ width: 20, height: 20 }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, color: "var(--fg-0)", fontWeight: 500 }}>Compõe CMV</div>
          <div style={{ fontSize: 11, color: "var(--fg-3)", marginTop: 2 }}>Desligue p/ embalagens, limpeza, descartáveis.</div>
        </div>
      </label>

      {isEdit && onDelete && (
        <div style={{ marginTop: 18 }}>
          {!confirmDelete ? (
            <button onClick={() => setConfirmDelete(true)} style={{ width: "100%", height: 48, borderRadius: 10, background: "transparent", border: "1px solid var(--crit-line)", color: "var(--crit)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
              <I.Trash size={15} />Excluir insumo
            </button>
          ) : (
            <div style={{ padding: 12, borderRadius: 10, background: "var(--crit-soft)", border: "1px solid var(--crit-line)" }}>
              <div style={{ fontSize: 12.5, color: "var(--fg-1)", marginBottom: 10 }}>Excluir <strong>{initial.name}</strong>? Não pode ser desfeito.</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setConfirmDelete(false)} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14 }}>Cancelar</button>
                <button onClick={doDelete} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--crit)", border: "none", color: "#fff", fontSize: 14, fontWeight: 600 }}>{deleting ? "Excluindo…" : "Excluir"}</button>
              </div>
            </div>
          )}
        </div>
      )}
    </FullSheet>
  );
}

// ===== Entrada manual (full sheet, multi-linha estilo carrinho) =====
function StockEntrySheet({ items, onClose, onConfirm, initialItemId = null }) {
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState([]); // [{ itemId, qty, cost }]
  const [note, setNote] = useState("");
  // initialItemId: aberto a partir do detalhe do insumo · já abre a quantidade dele.
  const [picking, setPicking] = useState(() => (initialItemId ? items.find((it) => it.id === initialItemId) || null : null)); // item sendo configurado
  const [submitting, setSubmitting] = useState(false);

  const byId = (id) => items.find((it) => it.id === id);
  const lineOf = (id) => lines.find((l) => l.itemId === id);
  const setLine = (itemId, qty, cost) => {
    setLines((cur) => {
      const q = _pbrM(qty);
      if (q <= 0) return cur.filter((l) => l.itemId !== itemId);
      const found = cur.find((l) => l.itemId === itemId);
      if (found) return cur.map((l) => l.itemId === itemId ? { ...l, qty, cost } : l);
      return [...cur, { itemId, qty, cost }];
    });
  };

  const q = query.trim().toLowerCase();
  const results = q
    ? items.filter((it) => it.name.toLowerCase().includes(q) || (it.cat || "").toLowerCase().includes(q))
    : items;
  const total = lines.reduce((s, l) => s + _pbrM(l.qty) * _pbrM(l.cost), 0);

  const confirm = async () => {
    if (submitting || lines.length === 0) return;
    setSubmitting(true);
    try { await onConfirm(lines, note.trim() || "Entrada manual"); }
    finally { setSubmitting(false); }
  };

  return (
    <FullSheet
      title="Entrada manual"
      subtitle={lines.length > 0 ? `${lines.length} item(ns) · ${_brl(total)}` : "Adicione insumos recebidos"}
      onBack={submitting ? undefined : onClose}
      footer={
        <>
          {lines.length > 0 && (
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Observação (opcional)"
                   style={{ ...mInput, marginBottom: 8 }} />
          )}
          <MPrimaryButton onClick={confirm} disabled={lines.length === 0} loading={submitting}>
            Registrar {lines.length > 0 ? `${lines.length} entrada(s)` : "entrada"}
          </MPrimaryButton>
        </>
      }
    >
      <div style={{ marginBottom: 10 }}><MSearch value={query} onChange={setQuery} placeholder="Buscar insumo…" /></div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {results.length === 0 && <div style={{ fontSize: 13, color: "var(--fg-3)", padding: "12px 4px" }}>Nenhum insumo.</div>}
        {results.map((it) => {
          const ln = lineOf(it.id);
          const inList = !!ln;
          return (
            <button key={it.id} onClick={() => setPicking(it)} style={{
              display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderRadius: 8, textAlign: "left",
              background: inList ? "var(--accent-soft)" : "var(--bg-2)",
              border: `1px solid ${inList ? "var(--accent-line)" : "var(--line)"}`, color: "inherit",
            }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14.5, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.name}</div>
                <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 1 }}>saldo {it.qty} {it.unit} · {_brl(it.cost)}</div>
              </div>
              {inList
                ? <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--accent-bright)", whiteSpace: "nowrap" }}>+{ln.qty} {it.unit}</span>
                : <span style={{ width: 34, height: 34, borderRadius: 8, background: "var(--bg-3)", border: "1px solid var(--line)", color: "var(--fg-1)", display: "grid", placeItems: "center", flexShrink: 0 }}><I.Plus size={16} /></span>}
            </button>
          );
        })}
      </div>

      {picking && (
        <EntryQtySheet
          it={picking}
          initial={lineOf(picking.id)}
          onClose={() => setPicking(null)}
          onConfirm={(qty, cost) => { setLine(picking.id, qty, cost); setPicking(null); }}
          onRemove={lineOf(picking.id) ? () => { setLine(picking.id, 0); setPicking(null); } : null}
        />
      )}
    </FullSheet>
  );
}

function EntryQtySheet({ it, initial, onClose, onConfirm, onRemove }) {
  const step = (it.unit === "un" || it.unit === "und") ? 1 : 0.5;
  const [qty, setQty] = useState(initial ? initial.qty : 1);
  const [cost, setCost] = useState(initial?.cost != null ? String(initial.cost) : (it.cost != null ? String(it.cost) : ""));
  const valid = _pbrM(qty) > 0;
  return (
    <BottomSheet
      title={it.name}
      subtitle={`${it.cat} · saldo ${it.qty} ${it.unit}`}
      onClose={onClose}
      footer={
        <div style={{ display: "flex", gap: 8 }}>
          {onRemove && (
            <button onClick={onRemove} style={{ height: 50, padding: "0 16px", borderRadius: 10, background: "transparent", border: "1px solid var(--line)", color: "var(--crit)", fontSize: 14, fontWeight: 600 }}>Remover</button>
          )}
          <div style={{ flex: 1 }}>
            <MPrimaryButton onClick={() => valid && onConfirm(qty, cost)} disabled={!valid}>Adicionar</MPrimaryButton>
          </div>
        </div>
      }
    >
      <div style={{ margin: "8px 0 16px" }}>
        <Stepper value={qty} onChange={setQty} step={step} unit={it.unit} />
      </div>
      <MField label="Custo unitário desta compra (R$)" hint="Sobrescreve o custo atual (última compra).">
        <input value={cost} inputMode="decimal" onChange={(e) => setCost(e.target.value)} placeholder="0,00" style={mInput} />
      </MField>
      {valid && _pbrM(cost) > 0 && (
        <div style={{ textAlign: "center", fontSize: 13, color: "var(--fg-2)" }}>Total ≈ {_brl(_pbrM(qty) * _pbrM(cost))}</div>
      )}
    </BottomSheet>
  );
}

// ===== Filtros (bottom sheet) =====
function StockFilterSheet({ catFilter, setCatFilter, allCats, onClose }) {
  const toggleCat = (c) => setCatFilter((cur) => cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]);
  return (
    <BottomSheet
      title="Categorias"
      onClose={onClose}
      footer={
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => setCatFilter([])} style={{ height: 50, padding: "0 16px", borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14, fontWeight: 600 }}>Limpar</button>
          <div style={{ flex: 1 }}><MPrimaryButton onClick={onClose}>Aplicar</MPrimaryButton></div>
        </div>
      }
    >
      {allCats.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--fg-3)" }}>Nenhuma categoria.</div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          {allCats.map((c) => {
            const active = catFilter.includes(c);
            return (
              <button key={c} onClick={() => toggleCat(c)} style={{
                height: 36, padding: "0 12px", borderRadius: 999,
                background: active ? "var(--accent-soft)" : "var(--bg-2)",
                color: active ? "var(--accent-bright)" : "var(--fg-1)",
                border: `1px solid ${active ? "var(--accent-line)" : "var(--line)"}`, fontSize: 12.5,
                display: "inline-flex", alignItems: "center", gap: 6,
              }}>
                {active && <I.Check size={13} />}{c}
              </button>
            );
          })}
        </div>
      )}
    </BottomSheet>
  );
}

// ===== Valor em estoque · Top 25 (simplificado p/ mobile: item · qtd · valor) =====
function StockValueSheet({ items, onClose }) {
  const top = useMemo(() => (Array.isArray(items) ? items : [])
    .map((it) => ({ ...it, _value: Math.max(0, Number(it.qty) || 0) * (Number(it.cost) || 0) }))
    .filter((it) => it._value > 0)
    .sort((a, b) => b._value - a._value)
    .slice(0, 25), [items]);
  const totalTop = top.reduce((s, it) => s + it._value, 0);
  const totalAll = (items || []).reduce((s, it) => s + Math.max(0, Number(it.qty) || 0) * (Number(it.cost) || 0), 0);
  const sharePct = totalAll > 0 ? (totalTop / totalAll) * 100 : 0;

  return (
    <BottomSheet
      title="Valor em estoque · Top 25"
      subtitle={`${top.length} insumos · ${_brl(totalTop)} (${sharePct.toFixed(0)}% do total)`}
      onClose={onClose}
    >
      {top.length === 0 ? (
        <div style={{ padding: "32px 0", textAlign: "center", color: "var(--fg-3)", fontSize: 13 }}>
          Nenhum insumo com valor em estoque.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column" }}>
          {top.map((it, i) => (
            <div key={it.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 0", borderBottom: "1px solid var(--line-soft)" }}>
              <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--fg-4)", width: 20, textAlign: "right", flexShrink: 0 }}>{i + 1}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, color: "var(--fg-0)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.name}</div>
                <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>{Number(Math.max(0, it.qty) || 0).toLocaleString("pt-BR")} {it.unit}</div>
              </div>
              <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 13.5, color: "var(--fg-0)", fontWeight: 600, whiteSpace: "nowrap" }}>{_brl(it._value)}</span>
            </div>
          ))}
        </div>
      )}
    </BottomSheet>
  );
}

window.MobileStock = MobileStock;

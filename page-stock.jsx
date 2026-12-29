// Stock page — dense table with allocation drill-down

function Stock({ scope }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [view, setView] = useState("items"); // items | inventory | suppliers
  const [cats, setCats] = useState([]);   // categorias selecionadas (vazio = todas)
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);
  const [items, setItems] = useState(MOCK.STOCK_ITEMS);
  const [categories, setCategories] = useState(() =>
    [...new Set(MOCK.STOCK_ITEMS.map((i) => i.cat))].sort()
  );
  const [dbCategories, setDbCategories] = useState([]); // [{id, name, color}] do DB
  const [suppliers, setSuppliers] = useState([]); // [{id, name}] — usado no select do insumo
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState("mock"); // "db" | "mock"
  const [loading, setLoading] = useState(false);
  const [pageLoading, setPageLoading] = useState(true);
  const [showEntry, setShowEntry] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [editingItem, setEditingItem] = useState(null); // insumo sendo editado
  const [categoryPendingDelete, setCategoryPendingDelete] = useState(null);
  const [deletingCategory, setDeletingCategory] = useState(false);
  // KPIs operacionais (mês atual) — para estoquistas que não acessam o dashboard
  const [movements, setMovements] = useState([]);     // totais por insumo dos últimos 30 dias (dbStockSummary)
  const [movesReady, setMovesReady] = useState(false); // false = consumo ainda desconhecido
  // Drill-down dos KPIs de entrada/saída — clona o modal do dashboard
  const [flowDetail, setFlowDetail] = useState(null); // null | "in" | "out"
  // Drill-down do KPI "Valor em estoque" (mesmo modal do dashboard)
  const [showStockValueModal, setShowStockValueModal] = useState(false);
  // Favoritos do usuário (user_favorite_items · mesma tabela das requisições mobile).
  // Fail-soft: sem a tabela, a estrela e os quadros de favoritos não aparecem.
  const [favs, setFavs] = useState(() => new Set());
  const [favAvailable, setFavAvailable] = useState(false);
  // Redesign 2026-12 · lista por situação + central de alertas
  const [listSeg, setListSeg] = useState("all");   // all | repor | info | idle | fav | hidden
  const [legend, setLegend] = useState(null);      // null | ok | info | warn | zero | none | idle (legenda do "Estoque hoje")
  const [sort, setSort] = useState("prio");        // prio (situação + cobertura) | name | value
  const [evTab, setEvTab] = useState("open");      // abertos | resolvidos | todos
  const [showRules, setShowRules] = useState(false);
  const [showRepo, setShowRepo] = useState(false);
  const [adjustItem, setAdjustItem] = useState(null);
  const [entryItemId, setEntryItemId] = useState(null);
  const [archiveItem, setArchiveItem] = useState(null);
  const [archiving, setArchiving] = useState(false);
  const [lastInventory, setLastInventory] = useState(null); // { at, score }
  const alerts = window.useStockAlerts ? window.useStockAlerts() : null;

  // Carrega tenant + items + categorias do DB quando online
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setPageLoading(false); return; }
    let cancelled = false;
    (async () => {
      setLoading(true);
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

        if (itemsRes.source === "db") {
          // Mesmo que array vazio, exibe dados reais do DB (não MOCK)
          setItems(itemsRes.data || []);
          setSource("db");
        } else if (itemsRes.error) {
          console.warn("dbListStockItems erro:", itemsRes.error);
        }
        if (catsRes.data) {
          setDbCategories(catsRes.data);
          setCategories(catsRes.data.map((c) => c.name).sort());
        }
        if (supRes?.data) {
          setSuppliers(supRes.data.map((s) => ({ id: s.id, name: s.name })));
        }
      } finally {
        if (!cancelled) { setLoading(false); setPageLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  // Carrega movimentações do mês p/ os KPIs de Entradas/Saídas.
  // Realtime: qualquer entrada/saída ou recebimento atualiza os cards.
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline || !tenantId) return;
    let cancelled = false;
    let reloadTimer = null;
    const load = async () => {
      // Últimos 30 dias: alimenta o "Movimento · 30 dias" e o consumo médio de
      // cada insumo (cobertura em dias e "Parado" = zerado sem saída na janela).
      const from30 = new Date(Date.now() - 30 * 864e5);
      const movRes = await dbStockSummary(tenantId, from30.toISOString(), null, "all");
      if (cancelled) return;
      setMovements(movRes.data || []);
      setMovesReady(true);
    };
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => { if (!cancelled) load(); }, 400);
    };
    load();
    const unsubs = [
      dbSubscribeTable?.("stock_movements", tenantId, scheduleReload),
      dbSubscribeTable?.("goods_receipts",  tenantId, scheduleReload),
    ].filter(Boolean);
    return () => {
      cancelled = true;
      if (reloadTimer) clearTimeout(reloadTimer);
      unsubs.forEach((u) => { try { u(); } catch {} });
    };
  }, [dbStatus.state, dbStatus.isOnline, tenantId]);

  // Último inventário finalizado (card "Estoque hoje"). Fail-soft.
  useEffect(() => {
    if (!tenantId || typeof dbLastInventory !== "function") return;
    let cancelled = false;
    dbLastInventory(tenantId).then(({ data }) => { if (!cancelled) setLastInventory(data || null); });
    return () => { cancelled = true; };
  }, [tenantId, view]);

  // Abrir um insumo vindo do sino (stock-alerts.jsx · skOpenStockItem).
  useEffect(() => {
    if (pageLoading) return;
    const tryOpen = (id) => {
      if (!id) return;
      const it = items.find((x) => x.id === id);
      if (!it) return;
      window.__skOpenStockItem = null;
      setView("items");
      setSelected(it);
    };
    tryOpen(window.__skOpenStockItem);
    const onEv = (e) => tryOpen(e.detail);
    window.addEventListener("sk:open-stock-item", onEv);
    return () => window.removeEventListener("sk:open-stock-item", onEv);
  }, [items, pageLoading]);

  const handleCreateItem = async (draft) => {
    if (source === "db" && tenantId) {
      // Resolve catId pelo nome
      let catId = dbCategories.find((c) => c.name === draft.cat)?.id;
      if (!catId && draft.cat) {
        // Cria a categoria se não existir
        const { data: newCat } = await dbInsertStockCategory(tenantId, draft.cat);
        if (newCat) {
          catId = newCat.id;
          setDbCategories((prev) => [...prev, newCat]);
        }
      }
      const { data, error } = await dbInsertStockItem(tenantId, {
        ...draft, catId,
        supplierId: draft.supplierId || null,
        reorder: draft.min, // NewStockItemModal usa "min"
      });
      if (error) {
        window.showToast(`Erro ao criar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      setItems((prev) => [data, ...prev]);
      setShowCreate(false);
      window.showToast(`Insumo "${data.name}" criado no Supabase`, { tone: "ok" });
      return;
    }
    // Fallback MOCK
    const nextNum = items.reduce((max, it) => {
      const n = parseInt(String(it.id).replace(/\D/g, ""), 10);
      return Number.isFinite(n) && n > max ? n : max;
    }, 0) + 1;
    const id = `INS-${String(nextNum).padStart(4, "0")}`;
    const supplierName = suppliers.find((s) => s.id === draft.supplierId)?.name || null;
    const newItem = {
      id,
      name: draft.name,
      cat: draft.cat,
      unit: draft.unit,
      cost: draft.cost,
      qty: draft.qty,
      reorder: draft.min,
      max: draft.max,
      usage30d: 0,
      exp: draft.exp || "—",
      supplier: supplierName,
      supplierId: draft.supplierId || null,
      alloc: { burguer: 0, pizzaria: 0, acai: 0, saudavel: 0 },
    };
    newItem.status = recomputeStatus(newItem);
    setItems((prev) => [newItem, ...prev]);
    setCategories((prev) => prev.includes(draft.cat) ? prev : [...prev, draft.cat].sort());
    setShowCreate(false);
    window.showToast(`Insumo ${id} criado (mock)`, { tone: "warn" });
  };

  // ===== Categorias · CRUD =====
  const createCategory = async (name) => {
    const v = String(name || "").trim();
    if (!v) return null;
    if (allCats.includes(v)) {
      window.showToast(`Categoria "${v}" já existe`, { tone: "warn" });
      return null;
    }
    // Persiste no DB se online
    if (source === "db" && tenantId && typeof dbInsertStockCategory === "function") {
      const { data, error } = await dbInsertStockCategory(tenantId, v);
      if (error) {
        window.showToast(`Erro ao criar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return null;
      }
      if (data) setDbCategories((prev) => [...prev, data]);
    }
    setCategories((prev) => [...prev, v].sort());
    window.showToast(`Categoria "${v}" criada`, { tone: "ok" });
    return v;
  };

  const renameCategory = async (oldName, newName) => {
    const target = String(newName || "").trim();
    if (!target || target === oldName) return;
    const wasMerge = allCats.includes(target);
    // Persiste no DB se a categoria existir lá (sem ID, é mock-only).
    if (source === "db" && typeof dbRenameStockCategory === "function") {
      const dbCat = dbCategories.find((c) => c.name === oldName);
      if (dbCat?.id) {
        const { data, error } = await dbRenameStockCategory(dbCat.id, target);
        if (error) {
          window.showToast(`Erro ao renomear: ${error.message}`, { tone: "crit", ttl: 4500 });
          return;
        }
        setDbCategories((prev) => prev.map((c) => c.id === dbCat.id ? data : c));
      }
    }
    setCategories((prev) => {
      const without = prev.filter((c) => c !== oldName);
      return without.includes(target) ? without : [...without, target].sort();
    });
    setItems((prev) => prev.map((it) => it.cat === oldName ? { ...it, cat: target } : it));
    window.showToast(
      wasMerge
        ? `Categoria "${oldName}" mesclada em "${target}"`
        : `Categoria renomeada para "${target}"`,
      { tone: "ok" },
    );
  };

  // Atualiza flags (alerts_enabled / auto_shopping_enabled) de uma categoria existente.
  // auto_min_max_enabled é tratado à parte via RPC (cascateia em todos os itens).
  const updateCategoryFlags = async (catName, patch) => {
    if (source !== "db" || typeof dbUpdateStockCategory !== "function") {
      window.showToast("Conecte ao Supabase pra ajustar flags da categoria", { tone: "warn" });
      return false;
    }
    const dbCat = dbCategories.find((c) => c.name === catName);
    if (!dbCat?.id) {
      window.showToast(`Categoria "${catName}" precisa ser salva primeiro`, { tone: "warn" });
      return false;
    }
    const { data, error } = await dbUpdateStockCategory(dbCat.id, patch);
    if (error) {
      window.showToast(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 4500 });
      return false;
    }
    setDbCategories((prev) => prev.map((c) => c.id === dbCat.id ? data : c));
    // Sincroniza items pra UI refletir alertas/shopping na hora
    setItems((prev) => prev.map((it) => it.catId === dbCat.id ? {
      ...it,
      catAlertsEnabled:       data.alerts_enabled !== false,
      catAutoShoppingEnabled: data.auto_shopping_enabled !== false,
    } : it));
    return true;
  };

  // Liga/desliga auto min/max em massa via RPC (cascateia em todos os itens).
  const setCategoryAutoMinMax = async (catName, enabled) => {
    if (source !== "db" || typeof dbSetCategoryAutoMinMax !== "function") {
      window.showToast("Conecte ao Supabase pra alterar auto min/max", { tone: "warn" });
      return false;
    }
    const dbCat = dbCategories.find((c) => c.name === catName);
    if (!dbCat?.id) {
      window.showToast(`Categoria "${catName}" precisa ser salva primeiro`, { tone: "warn" });
      return false;
    }
    const { error } = await dbSetCategoryAutoMinMax(dbCat.id, enabled);
    if (error) {
      window.showToast(`Erro ao aplicar auto min/max: ${error.message}`, { tone: "crit", ttl: 4500 });
      return false;
    }
    setDbCategories((prev) => prev.map((c) => c.id === dbCat.id ? { ...c, auto_min_max_enabled: !!enabled } : c));
    // Refetch dos items pra refletir o cascade (min/max recalculados pelo trigger)
    const { data: refreshed } = await dbListStockItems(tenantId);
    if (refreshed) setItems(refreshed);
    return true;
  };

  const deleteCategory = (name) => {
    const inUse = items.some((it) => it.cat === name);
    if (inUse) {
      window.showToast(`Há insumos em "${name}" · migre-os antes de excluir`, { tone: "warn", ttl: 4500 });
      return;
    }
    setCategoryPendingDelete(name);
  };

  const performDeleteCategory = async () => {
    const name = categoryPendingDelete;
    if (!name || deletingCategory) return;
    setDeletingCategory(true);
    try {
      // Persiste no DB se a categoria existir lá
      if (source === "db" && typeof dbDeleteStockCategory === "function") {
        const dbCat = dbCategories.find((c) => c.name === name);
        if (dbCat?.id) {
          const { error } = await dbDeleteStockCategory(dbCat.id);
          if (error) {
            window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
            return;
          }
          setDbCategories((prev) => prev.filter((c) => c.id !== dbCat.id));
        }
      }
      setCategories((prev) => prev.filter((c) => c !== name));
      window.showToast(`Categoria "${name}" excluída`, { tone: "warn" });
      setCategoryPendingDelete(null);
    } finally {
      setDeletingCategory(false);
    }
  };

  // Inclui categorias gerenciadas + as que aparecem nos items (caso o item
  // foi criado com cat livre que ainda não foi registrada explicitamente)
  const allCats = useMemo(() =>
    [...new Set([...categories, ...items.map((i) => i.cat)])].sort(),
    [categories, items]
  );

  // Itens pendentes de configuração — mesma regra do StockAssistantModal
  const assistantPendingCount = useMemo(() => items.filter((it) =>
    !it.cat || it.cat === "Sem categoria" || it.cat === "Outro" ||
    !it.supplier ||
    (!it.managedByCentralId && (!it.reorder || it.reorder <= 0)) ||
    (!it.managedByCentralId && (!it.max || it.max <= 0)) ||
    !it.cost || Number(it.cost) <= 0
  ).length, [items]);

  // Lista principal separa itens por flag da categoria:
  //   visibleItems · entram nas abas Todos/Em estoque/Baixo/Ruptura e nos
  //                  contadores · "o que preciso acompanhar"
  //   hiddenItems  · só aparecem quando o filtro "Ocultos" é selecionado —
  //                  itens em categoria com alerts_enabled=false
  // Pra trazer um item oculto pra rotina basta re-ligar alertas na categoria.
  const visibleItems = useMemo(
    () => items.filter((i) => i.catAlertsEnabled !== false),
    [items]
  );
  const hiddenItems = useMemo(
    () => items.filter((i) => i.catAlertsEnabled === false),
    [items]
  );

  // Situação de cada insumo (saldo × mín/máx × consumo dos últimos 30 dias).
  // "Parado" = zerado/negativo sem nenhuma saída na janela: não gera alerta.
  const activity = useMemo(() => (movesReady ? skStockActivity(movements) : null), [movements, movesReady]);
  const rowsVisible = useMemo(() => visibleItems.map((it) => skStockDecorate(it, activity)), [visibleItems, activity]);
  const rowsHidden  = useMemo(() => hiddenItems.map((it) => skStockDecorate(it, activity)), [hiddenItems, activity]);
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
    // "Ocultos" troca a fonte: itens de categorias com alertas desligados.
    const base = listSeg === "hidden" ? rowsHidden : rowsVisible;
    const out = base.filter((r) => {
      if (!(SEG_FIL[listSeg] || SEG_FIL.all)(r)) return false;
      if (legend && listSeg !== "hidden" && !LEG_FIL[legend](r)) return false;
      if (cats.length > 0 && !cats.includes(r.cat)) return false;
      if (scope !== "all" && r.alloc[scope] === 0) return false;
      if (q && !window.fuzzyMatch(r.name, q) && !window.fuzzyMatch(r.supplier || "", q) && !window.fuzzyMatch(r.id, q)) return false;
      return true;
    });
    if (sort === "name") out.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
    else if (sort === "value") out.sort((a, b) => b.value - a.value);
    else out.sort((a, b) => (a.meta.r - b.meta.r) || (a.days - b.days) || a.name.localeCompare(b.name, "pt-BR"));
    return out;
  }, [rowsVisible, rowsHidden, listSeg, legend, cats, search, scope, sort, favs]);

  // Favoritos ficam em cartões acima da lista, independentes dos filtros.
  const favItems = useMemo(() => rowsVisible.filter((r) => favs.has(r.id)), [rowsVisible, favs]);
  const repoRows = useMemo(() => rowsVisible.filter((r) => r.repoQty > 0), [rowsVisible]);
  const selectedRow = selected
    ? (rowsVisible.find((r) => r.id === selected.id) || rowsHidden.find((r) => r.id === selected.id) || skStockDecorate(selected, activity))
    : null;
  const updatedAt = useMemo(() => new Date(), [items]);

  // Update otimista com rollback (mesmo padrão das requisições mobile).
  const toggleFav = async (id) => {
    if (!favAvailable || !tenantId) return;
    const wasFav = favs.has(id);
    setFavs((cur) => { const n = new Set(cur); wasFav ? n.delete(id) : n.add(id); return n; });
    const fn = wasFav ? dbRemoveFavoriteItem : dbAddFavoriteItem;
    const { error } = await fn(tenantId, id);
    if (error) {
      setFavs((cur) => { const n = new Set(cur); wasFav ? n.add(id) : n.delete(id); return n; });
      window.showToast(`Erro ao salvar favorito: ${error.message}`, { tone: "crit", ttl: 4000 });
    }
  };

  // Valor em estoque trata saldo negativo como zero — qty<0 vem de
  // ajustes/baixas antes de uma entrada e não deve abater o patrimônio.
  const totalValue = items.reduce((s, i) => s + Math.max(0, i.qty) * i.cost, 0);

  // Recalcula status (ok / warn / crit) com base em qty x reorder
  const recomputeStatus = (it) => {
    if (it.qty <= 0) return "crit";
    if (it.reorder > 0 && it.qty < it.reorder * 0.25) return "crit";
    if (it.qty < it.reorder) return "warn";
    return "ok";
  };

  const [photoEntry, setPhotoEntry] = useState(false); // receber pela foto da nota

  const handleEntry = async (draft) => {
    // Aceita formato novo (multi-linha) e formato antigo (linha única) para retro-compat.
    const linesIn = Array.isArray(draft.lines) && draft.lines.length > 0
      ? draft.lines
      : [{ itemId: draft.itemId, qty: draft.qty, cost: draft.cost }];
    const note = draft.note || "Entrada manual";

    // Update otimista: aplica todas as linhas localmente. `unit_cost` na nova regra
    // (última compra) sobrescreve, não faz média ponderada.
    const beforeMap = new Map();
    setItems((prev) => prev.map((it) => {
      const ln = linesIn.find((l) => l.itemId === it.id);
      if (!ln) return it;
      if (!beforeMap.has(it.id)) beforeMap.set(it.id, it);
      const qty = Number(ln.qty) || 0;
      const cost = Number(ln.cost) || 0;
      const newQty = it.qty + qty;
      const newCost = cost > 0 && qty > 0 ? cost : it.cost;
      const updated = { ...it, qty: newQty, cost: newCost };
      return { ...updated, status: recomputeStatus(updated) };
    }));
    setShowEntry(false);

    if (source === "db" && tenantId) {
      const failures = [];
      for (const ln of linesIn) {
        const qty = Number(ln.qty) || 0;
        if (qty <= 0) continue;
        const { error } = await dbApplyStockMovement(
          tenantId, ln.itemId, qty, "in",
          note,
          Number(ln.cost) || undefined,
        );
        if (error) failures.push({ itemId: ln.itemId, error });
      }
      if (failures.length > 0) {
        // Rollback dos itens que falharam
        setItems((prev) => prev.map((it) => {
          const failed = failures.find((f) => f.itemId === it.id);
          return failed && beforeMap.has(it.id) ? beforeMap.get(it.id) : it;
        }));
        window.showToast(`Erro em ${failures.length} item(ns): ${failures[0].error.message}`, { tone: "crit", ttl: 4500 });
      }
      // Refetch p/ refletir qty/custo autoritativo do banco (mesmo com falhas parciais)
      const { data: refreshed } = await dbListStockItems(tenantId);
      if (refreshed) setItems(refreshed);
      const okCount = linesIn.length - failures.length;
      if (okCount > 0) {
        window.showToast(`${okCount} entrada(s) registrada(s) no Supabase · ${note}`, { tone: "ok" });
      }
      return;
    }
    window.showToast(`${linesIn.length} entrada(s) registrada(s) · ${note}`, { tone: "ok" });
  };

  const handleDeleteItem = async (id) => {
    const item = items.find((it) => it.id === id);
    const label = item?.name || id;
    if (source === "db") {
      const { error } = await dbDeleteStockItem(id);
      if (error) {
        window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      setItems((prev) => prev.filter((it) => it.id !== id));
      setEditingItem(null);
      window.showToast(`Insumo "${label}" excluído`, { tone: "ok" });
      return;
    }
    // Fallback MOCK
    setItems((prev) => prev.filter((it) => it.id !== id));
    setEditingItem(null);
    window.showToast(`Insumo "${label}" excluído (mock)`, { tone: "warn" });
  };

  const handleEditItem = async (id, draft) => {
    if (source === "db") {
      // Resolve catId pelo nome (cria se necessário)
      let catId = dbCategories.find((c) => c.name === draft.cat)?.id;
      if (!catId && draft.cat) {
        const { data: newCat } = await dbInsertStockCategory(tenantId, draft.cat);
        if (newCat) {
          catId = newCat.id;
          setDbCategories((prev) => [...prev, newCat]);
        }
      }
      // Resolve supplierId pelo nome (cria fornecedor se necessário)
      let supId = draft.supplierId;
      if (!supId && draft.supplier && draft.supplier.trim()) {
        const cli = typeof getSupabaseClient === "function" ? getSupabaseClient() : null;
        if (!cli || !tenantId) {
          console.warn("[supplier] sem cliente ou tenantId · cli=", !!cli, "tenantId=", tenantId);
        } else {
          const { data: existing, error: lookErr } = await cli.from("suppliers")
            .select("id").eq("tenant_id", tenantId).eq("name", draft.supplier.trim()).maybeSingle();
          if (lookErr) console.warn("[supplier] erro lookup:", lookErr);
          if (existing) {
            supId = existing.id;
          } else {
            const { data: created, error: insErr } = await cli.from("suppliers")
              .insert({ tenant_id: tenantId, name: draft.supplier.trim(), is_active: true })
              .select("id").single();
            if (insErr) {
              console.warn("[supplier] erro insert:", insErr);
              window.showToast(`Erro ao criar fornecedor: ${insErr.message}`, { tone: "crit" });
            }
            supId = created?.id;
          }
        }
      }
      const { data, error } = await dbUpdateStockItem(id, {
        name: draft.name, unit: draft.unit, cost: draft.cost,
        reorder: draft.min, max: draft.max,
        ...(draft.qty !== undefined ? { qty: draft.qty } : {}),
        exp: draft.exp, catId,
        supplierId: supId || null,
        composeCmv: draft.composeCmv,
        // Peso por unidade: só vai quando o modal mandou (o assistente não manda,
        // e sem o guard o patch zeraria a porção do item).
        ...(draft.portionQty  !== undefined ? { portionQty:  draft.portionQty  } : {}),
        ...(draft.portionUnit !== undefined ? { portionUnit: draft.portionUnit } : {}),
      });
      if (error) {
        console.error("[handleEditItem] erro:", error);
        window.showToast(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 6000 });
        return;
      }
      setItems((prev) => prev.map((it) => it.id === id ? data : it));
      setEditingItem(null);
      window.showToast(`Insumo atualizado no Supabase`, { tone: "ok" });
      return;
    }
    // Fallback MOCK (comportamento original)
    setItems((prev) => prev.map((it) => {
      if (it.id !== id) return it;
      // qty/alloc preservados — só metadados editáveis aqui
      const supplierName = suppliers.find((s) => s.id === draft.supplierId)?.name || null;
      const updated = {
        ...it,
        name: draft.name,
        cat:  draft.cat,
        unit: draft.unit,
        cost: draft.cost,
        reorder: draft.min,
        max: draft.max,
        ...(draft.qty !== undefined ? { qty: draft.qty } : {}),
        exp: draft.exp || it.exp,
        supplier:   supplierName,
        supplierId: draft.supplierId || null,
      };
      return { ...updated, status: recomputeStatus(updated) };
    }));
    setCategories((prev) => prev.includes(draft.cat) ? prev : [...prev, draft.cat].sort());
    setEditingItem(null);
    window.showToast(`Insumo ${id} atualizado`, { tone: "ok" });
  };

  // KPIs operacionais do topo · espelham as 4 caixas do dashboard
  // (estoquistas não acessam o dashboard principal, então mostramos aqui).
  const stockFlows = useMemo(() => {
    let entradas = 0, saidas = 0, perdas = 0;
    for (const mv of (movements || [])) {
      const value = Math.abs(mv.delta || 0) * (mv.unitCost || 0);
      if (mv.kind === "in")  entradas += value;
      else if (mv.kind === "out" || mv.kind === "loss" || mv.kind === "expiration") {
        saidas += value;
        if (mv.kind !== "out") perdas += value;
      }
      else if (mv.kind === "adjust") {
        // adjust preserva sinal: sobra (delta>0) entra como entrada, falta (delta<0) como saída
        if ((mv.delta || 0) > 0) entradas += value;
        else if ((mv.delta || 0) < 0) saidas += value;
      }
    }
    return { entradas, saidas, perdas };
  }, [movements]);

  // Abre um alerta: marca como lido e mostra o insumo.
  const openAlert = (ev) => {
    alerts?.markRead([ev.id]);
    const it = items.find((x) => x.id === ev.itemId);
    if (it) setSelected(it);
  };

  // Ajuste de saldo pelo painel do insumo: grava um movimento 'adjust' com a
  // diferença (movimentos são imutáveis; corrigir = lançar o inverso).
  const handleAdjust = async (item, countedQty, reason) => {
    const delta = countedQty - (Number(item.qty) || 0);
    if (Math.abs(delta) < 1e-9) { setAdjustItem(null); return; }
    if (source !== "db" || !tenantId) {
      window.showToast("Conecte ao Supabase para ajustar o saldo", { tone: "warn" });
      return;
    }
    const { error } = await dbApplyStockMovement(
      tenantId, item.id, delta, "adjust",
      `Ajuste manual${reason ? ": " + reason : ""}`,
      undefined, { referenceType: "manual" },
    );
    if (error) {
      window.showToast(`Erro ao ajustar: ${error.message}`, { tone: "crit", ttl: 4500 });
      return;
    }
    const { data } = await dbListStockItems(tenantId);
    if (data) setItems(data);
    setAdjustItem(null);
    window.showToast(`Saldo de ${item.name} ajustado`, { tone: "ok" });
  };

  // "Arquivar" o insumo parado = mesmo soft delete do Excluir (is_active=false).
  const performArchive = async () => {
    if (!archiveItem || archiving) return;
    setArchiving(true);
    try {
      const { error } = await dbDeleteStockItem(archiveItem.id);
      if (error) {
        window.showToast(`Erro ao arquivar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      setItems((prev) => prev.filter((it) => it.id !== archiveItem.id));
      setSelected(null);
      window.showToast(`"${archiveItem.name}" arquivado`, { tone: "ok" });
      setArchiveItem(null);
    } finally {
      setArchiving(false);
    }
  };

  if (pageLoading) return <PageLoading label="Carregando estoque…" variant="table" />;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "28px 32px 0" }}>
        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
            <span className="h-eyebrow">
              {rowsVisible.length} {rowsVisible.length === 1 ? "insumo" : "insumos"} · atualizado às {String(updatedAt.getHours()).padStart(2, "0")}:{String(updatedAt.getMinutes()).padStart(2, "0")}
            </span>
            <h1 className="h-title" style={{ margin: 0 }}>Estoque</h1>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button className="btn" onClick={() => setShowAssistant(true)}
                    title={assistantPendingCount > 0
                      ? `${assistantPendingCount} ${assistantPendingCount === 1 ? "item pendente" : "itens pendentes"} de configuração`
                      : "Todos os itens estão configurados"}>
              Assistente de estoque
              <span className="tnum" style={{
                display: "inline-flex", alignItems: "center", justifyContent: "center",
                minWidth: 20, height: 18, padding: "0 6px", borderRadius: 999, fontSize: 12, fontWeight: 600,
                background: assistantPendingCount > 0 ? "var(--warn-soft)" : "var(--bg-3)",
                color: assistantPendingCount > 0 ? "var(--warn)" : "var(--fg-3)",
              }}>{assistantPendingCount}</span>
            </button>
            <button className="btn" onClick={() => setShowHistory(true)}>
              <I.Clock size={14} />Histórico
            </button>
            <button className="btn" onClick={() => setShowCreate(true)}>
              <I.Plus size={14} />Novo insumo
            </button>
            {source === "db" && tenantId && (
              <button className="btn" onClick={() => setPhotoEntry(true)}>
                <I.Camera size={14} />Receber por foto
              </button>
            )}
            <button className="btn" data-variant="primary" onClick={() => { setEntryItemId(null); setShowEntry(true); }}>
              <I.Plus size={14} />Registrar entrada
            </button>
          </div>
        </header>
      </div>

      {/* Sub-tabs Insumos | Inventário | Desperdícios | Fornecedores | Categorias */}
      <nav aria-label="Seções do estoque" style={{ display: "flex", flexWrap: "wrap", gap: 22, padding: "14px 32px 0", borderBottom: "1px solid var(--line)" }}>
        <StockSubTab active={view === "items"}      onClick={() => setView("items")}     >Insumos</StockSubTab>
        <StockSubTab active={view === "inventory"}  onClick={() => setView("inventory")} >Inventário</StockSubTab>
        <StockSubTab active={view === "wastes"}     onClick={() => setView("wastes")}    >Desperdícios</StockSubTab>
        <StockSubTab active={view === "suppliers"}  onClick={() => setView("suppliers")} >Fornecedores</StockSubTab>
        <StockSubTab active={view === "categories"} onClick={() => setView("categories")}>Categorias</StockSubTab>
      </nav>

      {view === "inventory" ? (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
          <Inventory />
        </div>
      ) : view === "suppliers" ? (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "20px 32px 32px" }}>
          <SuppliersView />
        </div>
      ) : view === "categories" ? (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "20px 32px 32px" }}>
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
        </div>
      ) : view === "wastes" ? (
        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "20px 32px 32px" }}>
          <WastesView
            tenantId={tenantId}
            items={items}
            onApplied={async () => {
              if (source === "db" && tenantId) {
                const { data } = await dbListStockItems(tenantId);
                if (data) setItems(data);
              }
            }}
          />
        </div>
      ) : (
      <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
        {/* Linha 1 · alertas datados + retrato do estoque */}
        <div style={{ padding: "20px 32px 0", display: "grid", gridTemplateColumns: "minmax(0, 1.6fr) minmax(0, 1fr)", gap: 16, alignItems: "stretch" }}>
          <StockAlertsCard
            alerts={alerts}
            evTab={evTab}
            setEvTab={setEvTab}
            onOpen={openAlert}
            onRules={() => setShowRules(true)}
          />
          <StockTodayCard
            totalValue={totalValue}
            count={rowsVisible.length}
            health={health}
            legend={legend}
            onLegend={(k) => {
              setLegend((cur) => (cur === k ? null : k));
              setListSeg("all");
              document.getElementById("sk-stock-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            flows={stockFlows}
            onFlow={(dir) => setFlowDetail(dir)}
            onValue={() => setShowStockValueModal(true)}
            lastInventory={lastInventory}
            onInventory={() => setView("inventory")}
          />
        </div>

        {/* Favoritos */}
        {favItems.length > 0 && (
          <div style={{ padding: "20px 32px 0" }}>
            <div style={{ marginBottom: 10, display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600, color: "var(--fg-2)" }}>
              <I.Star size={13} fill="currentColor" style={{ color: "#e3b341" }} />
              Favoritos <span className="tnum" style={{ color: "var(--fg-3)", fontWeight: 500 }}>{favItems.length}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
              {favItems.map((r) => (
                <StockFavCard key={r.id} it={r} onClick={() => setSelected(r)} />
              ))}
            </div>
          </div>
        )}

        {/* Lista */}
        <section id="sk-stock-list" aria-label="Insumos" style={{ position: "relative", margin: "16px 32px 32px", background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", overflow: "hidden", scrollMarginTop: 12 }}>
          <div style={{ padding: "12px 16px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", borderBottom: "1px solid var(--line)" }}>
            <SkSegLazy value={listSeg} onChange={(v) => { setListSeg(v); if (v === "hidden") setLegend(null); }} label="Filtro" options={[
              { id: "all",   label: "Todos",        count: rowsVisible.length },
              { id: "repor", label: "Repor",        count: rowsVisible.filter(isRepor).length },
              { id: "info",  label: "Acima do máx", count: health.info },
              { id: "idle",  label: "Parados",      count: health.idle },
              ...(favAvailable ? [{ id: "fav", label: "Favoritos", count: favItems.length }] : []),
              // "Ocultos" só aparece quando há categorias com alertas desligados.
              ...(rowsHidden.length > 0 ? [{ id: "hidden", label: "Ocultos", count: rowsHidden.length }] : []),
            ]} />
            {legend && listSeg !== "hidden" && (
              <button type="button" onClick={() => setLegend(null)} aria-label={`Remover filtro ${SK_LEGEND_LABEL[legend]}`} style={{
                display: "inline-flex", alignItems: "center", gap: 6, height: 30, padding: "0 8px 0 12px", borderRadius: 999,
                background: "var(--accent-soft)", border: "1px solid var(--accent-line)", color: "var(--accent-bright)",
                fontFamily: "var(--sans)", fontSize: 12.5, fontWeight: 600, cursor: "pointer",
              }}>
                {SK_LEGEND_LABEL[legend]}<I.X size={12} />
              </button>
            )}
            <span style={{ flex: 1 }} />
            <StockSearchInput value={search} onChange={setSearch} />
            <CategoryFilter allCats={allCats} selected={cats} onChange={setCats} />
            <button className="btn" onClick={() => setShowRepo(true)}>
              <I.ShoppingList size={13} />Lista de reposição
            </button>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", minWidth: 1000, borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ background: "var(--bg-2)", color: "var(--fg-3)", fontSize: 12, textAlign: "left" }}>
                  <th style={{ padding: "0 16px", fontWeight: 500 }}><SkSortTh id="name" sort={sort} setSort={setSort}>Insumo</SkSortTh></th>
                  <th style={{ padding: "0 12px", fontWeight: 500 }}>Saldo</th>
                  <th style={{ padding: "0 12px", fontWeight: 500 }}>Nível</th>
                  <th style={{ padding: "0 12px", fontWeight: 500 }}><SkSortTh id="prio" sort={sort} setSort={setSort}>Cobertura</SkSortTh></th>
                  <th style={{ padding: "0 12px", fontWeight: 500 }}>Última compra</th>
                  <th style={{ padding: "0 12px", fontWeight: 500, textAlign: "right" }}><SkSortTh id="value" sort={sort} setSort={setSort}>Valor</SkSortTh></th>
                  <th style={{ width: 40 }}><span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Abrir</span></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <StockListRow key={r.id} r={r} fav={favs.has(r.id)} selected={selected?.id === r.id} onClick={() => setSelected(r)} />
                ))}
              </tbody>
            </table>
            {filtered.length === 0 && (
              <p style={{ margin: 0, padding: "36px 16px", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>
                Nenhum insumo com esse filtro.
              </p>
            )}
          </div>
          <div className="tnum" style={{ padding: "10px 16px", borderTop: "1px solid var(--line)", fontSize: 12, color: "var(--fg-3)" }}>
            Mostrando {filtered.length} de {listSeg === "hidden" ? rowsHidden.length : rowsVisible.length} insumos · ordenado por {sort === "name" ? "nome" : sort === "value" ? "valor em estoque" : "situação e cobertura"}
          </div>
        </section>
      </div>
      )}

      {selectedRow && (
        <AllocationPanel
          item={selectedRow}
          onClose={() => setSelected(null)}
          isFav={favAvailable ? favs.has(selectedRow.id) : null}
          onToggleFav={() => toggleFav(selectedRow.id)}
          openEvent={alerts?.openByItem?.[selectedRow.id] || null}
          onEdit={() => setEditingItem(items.find((x) => x.id === selectedRow.id) || selectedRow)}
          onAdjust={() => setAdjustItem(selectedRow)}
          onEntry={() => { setEntryItemId(selectedRow.id); setShowEntry(true); }}
          onRepo={() => { setSelected(null); setShowRepo(true); }}
          onArchive={() => setArchiveItem(selectedRow)}
          suspendEsc={!!(editingItem || adjustItem || showEntry || archiveItem || showRepo)}
          onItemPatched={(p) => {
            setItems((prev) => prev.map((x) => x.id === selectedRow.id ? { ...x, ...p } : x));
            setSelected((s) => s && { ...s, ...p });
          }}
        />
      )}

      {flowDetail && window.StockFlowDetailModal && (
        <window.StockFlowDetailModal
          direction={flowDetail}
          periodLabel="Últimos 30 dias"
          from={new Date(Date.now() - 30 * 864e5).toISOString()}
          to={null}
          onClose={() => setFlowDetail(null)}
        />
      )}

      {showStockValueModal && (
        <StockTopValueModal
          items={items}
          onClose={() => setShowStockValueModal(false)}
        />
      )}

      {showEntry  && <StockEntryModal items={items} initialItemId={entryItemId} onClose={() => setShowEntry(false)} onSave={handleEntry} />}
      {photoEntry && <window.StockReceiptModal items={items} categorias={dbCategories} tid={tenantId} onCreated={(it) => setItems((prev) => [it, ...prev])} onClose={() => setPhotoEntry(false)} onDone={async () => { const { data } = await dbListStockItems(tenantId); if (data) setItems(data); }} />}
      {showHistory && <StockHistoryModal onClose={() => setShowHistory(false)} />}
      {showCreate && <NewStockItemModal items={items} categories={allCats} suppliers={suppliers} onCreateCategory={createCategory} onClose={() => setShowCreate(false)} onSave={handleCreateItem} />}
      {showAssistant && (
        <StockAssistantModal
          items={items}
          categories={allCats}
          suppliers={suppliers}
          tenantId={tenantId}
          onClose={() => setShowAssistant(false)}
          onSaveItem={handleEditItem}
        />
      )}
      {editingItem && (
        <NewStockItemModal
          items={items}
          categories={allCats}
          suppliers={suppliers}
          initial={editingItem}
          onCreateCategory={createCategory}
          onClose={() => setEditingItem(null)}
          onSave={(draft) => handleEditItem(editingItem.id, draft)}
          onDelete={() => handleDeleteItem(editingItem.id)}
        />
      )}

      <ConfirmDialog
        open={!!categoryPendingDelete}
        tone="danger"
        title="Excluir categoria?"
        message={
          <>
            Remover a categoria <strong style={{ color: "var(--fg-0)" }}>{categoryPendingDelete}</strong> do estoque. Essa ação não pode ser desfeita.
          </>
        }
        confirmLabel="Excluir categoria"
        cancelLabel="Manter"
        busy={deletingCategory}
        onCancel={() => { if (!deletingCategory) setCategoryPendingDelete(null); }}
        onConfirm={performDeleteCategory}
      />

      {showRules && window.StockAlertRulesModal && (
        <window.StockAlertRulesModal idleCount={health.idle} onClose={() => setShowRules(false)} />
      )}
      {showRepo && <StockRepoModal rows={repoRows} onClose={() => setShowRepo(false)} />}
      {adjustItem && (
        <StockAdjustModal item={adjustItem} onClose={() => setAdjustItem(null)}
                          onSave={(qty, reason) => handleAdjust(adjustItem, qty, reason)} />
      )}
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
    </div>
  );
}

// Modal usado tanto para criar (sem `initial`) quanto editar (com `initial`).
// Em modo edição, a quantidade atual NÃO é exibida nem editada — saldo só
// muda via Entrada manual ou Inventário.
function NewStockItemModal({ items, initial, categories, suppliers = [], onClose, onSave, onDelete, onCreateCategory }) {
  const isEdit = !!initial;
  const [creatingCat, setCreatingCat] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [savingCat, setSavingCat] = useState(false);
  // Categorias gerenciadas (passadas pelo Stock); caso ausente, deriva dos items.
  const existingCats = categories && categories.length
    ? categories
    : [...new Set(items.map((i) => i.cat))];
  const [name, setName] = useState(initial?.name ?? "");
  const [cat,  setCat]  = useState(initial?.cat  ?? (existingCats[0] || "Outro"));
  const [unit, setUnit] = useState(initial?.unit ?? "kg");
  const [cost, setCost] = useState(initial?.cost != null ? String(initial.cost) : "");
  const [qty,  setQty]  = useState(initial?.qty != null ? String(initial.qty) : "0");
  const [min,  setMin]  = useState(initial?.reorder != null ? String(initial.reorder) : "");
  const [max,  setMax]  = useState(initial?.max     != null ? String(initial.max)     : "");
  const [exp,  setExp]  = useState(initial?.exp && initial.exp !== "—" ? initial.exp : "");
  // Item do catálogo de abastecimento de uma central: mín/máx são dela (o banco
  // recusa a alteração local — aqui só travamos os campos).
  const centralManaged = !!initial?.managedByCentralId;
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? "");
  const [composeCmv, setComposeCmv] = useState(initial?.composeCmv !== false);
  // Peso de UMA unidade, digitado em gramas (mesmo padrão do modal de
  // transformados) e gravado em kg. Só faz sentido quando a unidade não é de
  // massa: sem ele, a Produção não consegue medir desperdício de item em "un".
  const [weightG, setWeightG] = useState(
    initial?.portionQty != null
      ? String(initial.portionUnit === "g" ? initial.portionQty : initial.portionQty * 1000)
      : ""
  );
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const weightGN = Number.isFinite(parseFloat(String(weightG).replace(",", "."))) ? parseFloat(String(weightG).replace(",", ".")) : 0;
  // Min/max opcionais · vazios viram 0
  const minN  = Number.isFinite(parseFloat(String(min).replace(",", "."))) ? parseFloat(String(min).replace(",", ".")) : 0;
  const maxN  = Number.isFinite(parseFloat(String(max).replace(",", "."))) ? parseFloat(String(max).replace(",", ".")) : 0;
  // Validação granular por campo (para feedback visual)
  const errs = {
    name: !name.trim(),
    cat:  !cat.trim(),
    unit: !unit.trim(),
    min:  minN < 0,
    max:  maxN < 0 || (maxN > 0 && minN > 0 && maxN < minN),
  };
  const valid = !errs.name && !errs.cat && !errs.unit && !errs.min && !errs.max;
  const errorMessages = [
    errs.name && "Nome do insumo obrigatório",
    errs.cat  && "Categoria obrigatória",
    errs.unit && "Unidade obrigatória",
    errs.min  && "Estoque mínimo não pode ser negativo",
    errs.max  && "Estoque máximo precisa ser ≥ mínimo",
  ].filter(Boolean);

  const handleSubmit = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        cat:  cat.trim(),
        unit: unit.trim(),
        cost: parseFloat(String(cost).replace(",", ".")) || 0,
        qty: parseFloat(String(qty).replace(",", ".")) || 0,
        min:  minN,
        max:  maxN,
        exp:  exp.trim(),
        supplierId: supplierId || null,
        composeCmv,
        // Grava sempre em kg. Item em kg não precisa: a própria quantidade já é peso.
        portionQty:  unit === "un" && weightGN > 0 ? weightGN / 1000 : (unit === "un" ? null : initial?.portionQty ?? null),
        portionUnit: unit === "un" && weightGN > 0 ? "kg" : (unit === "un" ? null : initial?.portionUnit ?? null),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (deleting || !onDelete) return;
    setDeleting(true);
    try {
      await onDelete();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      title={isEdit ? "Editar insumo" : "Novo insumo"}
      subtitle={isEdit
        ? `${initial.id} · ajuste mínimo e máximo`
        : "Cadastre um item no estoque com mínimo e máximo."}
      onClose={saving || deleting ? undefined : onClose}
      footer={confirmingDelete ? (
        <>
          <span style={{ marginRight: "auto", fontSize: 12, color: "var(--fg-1)" }}>
            Excluir <strong style={{ color: "var(--fg-0)" }}>{initial?.name || "este insumo"}</strong>? Essa ação não pode ser desfeita.
          </span>
          <button className="btn" data-size="sm" onClick={() => setConfirmingDelete(false)} disabled={deleting}>
            Cancelar
          </button>
          <button className="btn" data-variant="danger" data-size="sm" onClick={handleDelete} disabled={deleting}>
            {deleting ? "Excluindo…" : "Excluir definitivamente"}
          </button>
        </>
      ) : (
        <>
          {isEdit && onDelete && (
            <button className="btn" data-variant="danger" data-size="sm"
                    onClick={() => setConfirmingDelete(true)} disabled={saving}
                    style={{ marginRight: "auto" }}>
              <I.Trash size={12} />Excluir insumo
            </button>
          )}
          <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
          <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving}
                  onClick={handleSubmit}>
            {saving ? "Salvando…" : (isEdit ? "Salvar alterações" : "Cadastrar insumo")}
          </button>
        </>
      )}
      width={680}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <FormRow label="Nome do insumo">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Farinha de trigo integral"
                 style={errs.name ? { borderColor: "var(--crit)" } : null} />
        </FormRow>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1.4fr) minmax(0,0.8fr) minmax(0,1fr)", gap: 12 }}>
          <FormRow label="Categoria">
            {creatingCat ? (
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="input"
                  autoFocus
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="Nome da nova categoria"
                  disabled={savingCat}
                  onKeyDown={async (e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const v = newCatName.trim();
                      if (!v || savingCat) return;
                      setSavingCat(true);
                      try {
                        const created = typeof onCreateCategory === "function" ? await onCreateCategory(v) : v;
                        if (created) {
                          setCat(created);
                          setCreatingCat(false);
                          setNewCatName("");
                        }
                      } finally {
                        setSavingCat(false);
                      }
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setCreatingCat(false);
                      setNewCatName("");
                    }
                  }}
                />
                <button className="btn" data-variant="primary" data-size="sm" disabled={!newCatName.trim() || savingCat}
                        onClick={async () => {
                          const v = newCatName.trim();
                          if (!v) return;
                          setSavingCat(true);
                          try {
                            const created = typeof onCreateCategory === "function" ? await onCreateCategory(v) : v;
                            if (created) {
                              setCat(created);
                              setCreatingCat(false);
                              setNewCatName("");
                            }
                          } finally {
                            setSavingCat(false);
                          }
                        }}>
                  {savingCat ? "…" : "Criar"}
                </button>
                <button className="btn" data-size="sm" disabled={savingCat}
                        onClick={() => { setCreatingCat(false); setNewCatName(""); }}>
                  Cancelar
                </button>
              </div>
            ) : (
              <select className="select" value={cat} onChange={(e) => {
                const v = e.target.value;
                if (v === "__new__") { setCreatingCat(true); return; }
                setCat(v);
              }} required style={errs.cat ? { borderColor: "var(--crit)" } : null}>
                <option value="" disabled>Selecione…</option>
                {existingCats.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="__new__">+ Criar categoria…</option>
              </select>
            )}
          </FormRow>
          <FormRow label="Unidade">
            <select className="select" value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="kg">kg</option>
              <option value="un">un</option>
            </select>
          </FormRow>
          <FormRow label="Custo unit. (R$)">
            <input className="input tnum" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0,00" />
          </FormRow>
        </div>

        {/* Item em "un" não tem peso implícito, e sem peso a Produção não fecha a
            conta de desperdício (enviado − devolvido). Em kg a quantidade já é
            o peso, então o campo nem aparece. */}
        {unit === "un" && (
          <FormRow label="Peso por unidade (g)"
                   hint="Quanto pesa 1 unidade. Usado pela Produção para calcular desperdício e aproveitamento.">
            <input className="input tnum" inputMode="decimal" value={weightG}
                   onChange={(e) => setWeightG(e.target.value)} placeholder="ex.: 3000 para 3 kg" />
          </FormRow>
        )}

        <div style={{ display: "grid", gridTemplateColumns: isEdit ? "minmax(0,1fr) minmax(0,1fr)" : "minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)", gap: 12 }}>
          <FormRow label={`Estoque mínimo (${unit})`}
                   hint={centralManaged ? "Gerido pela central da rede." : "Aciona compra quando atingir."}>
            <input className="input tnum" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder="0"
                   disabled={centralManaged}
                   style={errs.min ? { borderColor: "var(--crit)" } : null} />
          </FormRow>
          <FormRow label={`Estoque máximo (${unit})`}
                   hint={centralManaged ? "Gerido pela central da rede." : "Quantidade alvo após compra."}>
            <input className="input tnum" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="0"
                   disabled={centralManaged}
                   style={errs.max ? { borderColor: "var(--crit)" } : null} />
          </FormRow>
          {!isEdit && (
            <FormRow label={`Quantidade inicial (${unit})`}>
              <input className="input tnum" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" />
            </FormRow>
          )}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", gap: 12 }}>
          <FormRow label="Validade (opcional)" hint="Formato livre · ex.: 12/05 ou 06/2027">
            <input className="input tnum" value={exp} onChange={(e) => setExp(e.target.value)} placeholder="—" />
          </FormRow>
          <FormRow label="Fornecedor (opcional)" hint={suppliers.length === 0 ? "Cadastre em Estoque › Fornecedores" : "Selecione um fornecedor"}>
            <select className="select" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} disabled={suppliers.length === 0}>
              <option value="">— Sem fornecedor —</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </FormRow>
        </div>

        {errorMessages.length > 0 && (
          <div style={{
            padding: "8px 12px", background: "var(--crit-soft)",
            border: "1px solid var(--crit-line)", borderRadius: 8,
            fontSize: 11.5, color: "var(--crit)",
          }}>
            <strong>Não pode salvar:</strong>
            <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
              {errorMessages.map((m, i) => <li key={i}>{m}</li>)}
            </ul>
          </div>
        )}

        <label style={{
          display: "flex", alignItems: "center", gap: 10,
          padding: "10px 12px", marginTop: 2,
          background: composeCmv ? "var(--ok-soft)" : "var(--bg-2)",
          border: `1px solid ${composeCmv ? "var(--ok-line)" : "var(--line)"}`,
          borderRadius: 6, cursor: "pointer",
        }}>
          <input type="checkbox" checked={composeCmv} onChange={(e) => setComposeCmv(e.target.checked)} />
          <div style={{ flex: 1, fontSize: 12 }}>
            <strong style={{ color: "var(--fg-0)" }}>Compõe CMV</strong>
            <div style={{ color: "var(--fg-3)", fontSize: 12, marginTop: 2 }}>
              Quando desligado, esse insumo é ignorado nos cálculos de CMV (descartáveis, embalagens, limpeza, etc).
            </div>
          </div>
        </label>

        {Number.isFinite(minN) && Number.isFinite(maxN) && maxN < minN && (
          <div style={{ fontSize: 11.5, color: "var(--warn)" }}>
            Estoque máximo não pode ser menor que o mínimo.
          </div>
        )}

      </div>
    </Modal>
  );
}

function StockEntryModal({ items, onClose, onSave, initialItemId = null }) {
  // Picker vem do page-requests.jsx via window — lazy lookup pra evitar
  // ReferenceError cross-file quando esbuild trata cada .jsx como módulo strict.
  const StockItemPicker = window.StockItemPicker;
  const catalog = useMemo(
    () => [...(items || [])].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    [items],
  );

  // initialItemId: aberto a partir do detalhe do insumo · já vem selecionado.
  const [lines, setLines] = useState([{ stock_item_id: initialItemId || "", qty: "", total: "" }]);
  const [note,  setNote]  = useState("");
  const [openSignals, setOpenSignals] = useState({});
  // Abre o picker da primeira linha automaticamente quando o modal monta
  // (só quando não veio insumo pré-selecionado).
  useEffect(() => { if (!initialItemId) setOpenSignals({ 0: 1 }); }, []);

  // Parser BR-safe: aceita "8,50", "1.234,56", "8.5" sem virar NaN.
  // Parse "68,31"/"68.31"/"1.234,56"/"1,234.56" — o último `.` ou `,` é o decimal.
  // Antes era replace(/\./g, "") cego e "68.31" do teclado físico virava 6831.
  const parseN = (raw) => {
    if (raw === "" || raw === null || raw === undefined) return 0;
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
    let s = String(raw).trim().replace(/\s+/g, "");
    if (!s) return 0;
    const decPos = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
    if (decPos >= 0) {
      s = s.slice(0, decPos).replace(/[.,]/g, "") + "." + s.slice(decPos + 1);
    }
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : 0;
  };
  const setLine    = (i, k, v) => setLines((prev) => prev.map((ln, j) => j === i ? { ...ln, [k]: v } : ln));
  const removeLine = (i) => setLines((prev) => prev.filter((_, j) => j !== i));
  const addLine    = () => {
    const newIdx = lines.length; // posição do item recém-criado (após o push)
    setLines((prev) => [...prev, { stock_item_id: "", qty: "", total: "" }]);
    setOpenSignals((cur) => ({ ...cur, [newIdx]: (cur[newIdx] || 0) + 1 }));
  };

  // Não permite o mesmo insumo em duas linhas
  const usedIds = (currentIdx) =>
    new Set(lines.filter((_, j) => j !== currentIdx).map((ln) => ln.stock_item_id).filter(Boolean));

  // unit_cost derivado: total ÷ qty (mesma regra do recebimento).
  const unitCostOf = (ln) => {
    const q = parseN(ln.qty);
    const t = parseN(ln.total);
    return q > 0 ? t / q : 0;
  };

  const validLines = lines.filter((ln) => ln.stock_item_id && parseN(ln.qty) > 0);
  const total = validLines.reduce((s, ln) => s + parseN(ln.total), 0);
  const valid = validLines.length > 0;

  // Enter no campo de custo total da última linha vira "Adicionar item"
  const onTotalKeyDown = (e, i) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const ln = lines[i];
    if (!ln.stock_item_id || parseN(ln.qty) <= 0) return;
    if (i === lines.length - 1) addLine();
  };

  const [submitting, setSubmitting] = useState(false);
  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      await onSave({
        note: note.trim(),
        lines: validLines.map((ln) => {
          const qty   = parseN(ln.qty);
          const tot   = parseN(ln.total);
          const unit  = qty > 0 ? Number((tot / qty).toFixed(4)) : 0;
          return {
            itemId: ln.stock_item_id,
            qty,
            cost: unit,
          };
        }),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title="Entrada manual de estoque"
           subtitle="Selecione insumos do estoque · qty e custo total por linha (unitário calculado)."
           onClose={onClose}
           width={760}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 12 }}>
          <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--fg-3)" }}>
            {validLines.length} {validLines.length === 1 ? "item" : "itens"} · total R$ {total.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onClose} disabled={submitting}>Cancelar</button>
            <button className="btn" data-variant="primary" data-size="sm" onClick={submit} disabled={!valid || submitting}>
              {submitting ? "Salvando…" : "Confirmar entrada"}
            </button>
          </div>
        </div>
      }>
      <div className="h-eyebrow" style={{ marginBottom: 8 }}>Itens · {lines.length}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {/* Header da grade */}
        <div style={{
          display: "grid",
          gridTemplateColumns: "1fr 90px 110px 100px 32px",
          gap: 10, alignItems: "center",
          padding: "0 4px",
          fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)",
        }}>
          <span>Insumo</span>
          <span style={{ textAlign: "right" }}>Qtd</span>
          <span style={{ textAlign: "right" }}>Custo total</span>
          <span style={{ textAlign: "right" }}>Custo unit.</span>
          <span />
        </div>

        {lines.map((ln, i) => {
          const item = catalog.find((it) => it.id === ln.stock_item_id);
          const calcUnit = unitCostOf(ln);
          const taken = usedIds(i);
          return (
            <div key={i} style={{
              display: "grid",
              gridTemplateColumns: "1fr 90px 110px 100px 32px",
              gap: 10, alignItems: "center",
            }}>
              {StockItemPicker ? (
                <StockItemPicker
                  items={catalog}
                  value={ln.stock_item_id}
                  onChange={(id) => setLine(i, "stock_item_id", id)}
                  openSignal={openSignals[i]}
                  disabledIds={Array.from(taken)}
                />
              ) : (
                // Fallback raríssimo caso page-requests.jsx ainda não tenha carregado
                <select className="select" value={ln.stock_item_id}
                        onChange={(e) => setLine(i, "stock_item_id", e.target.value)}>
                  <option value="">Selecione…</option>
                  {catalog.filter((it) => !taken.has(it.id)).map((it) =>
                    <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>
                  )}
                </select>
              )}
              <input className="input tnum" inputMode="decimal"
                     value={ln.qty} placeholder="0"
                     onChange={(e) => setLine(i, "qty", e.target.value)}
                     style={{ textAlign: "right" }}
                     disabled={!item} />
              <input className="input tnum" inputMode="decimal"
                     value={ln.total} placeholder="0,00"
                     onChange={(e) => setLine(i, "total", e.target.value)}
                     onKeyDown={(e) => onTotalKeyDown(e, i)}
                     style={{ textAlign: "right" }}
                     disabled={!item}
                     title="Custo total da linha (NF) · unitário é calculado" />
              <div className="tnum"
                   title="Calculado automaticamente: Total ÷ Qtd"
                   style={{
                     textAlign: "right", padding: "6px 10px",
                     background: "var(--bg-2)", border: "1px solid var(--line)",
                     borderRadius: 8, fontSize: 12.5,
                     color: calcUnit > 0 ? "var(--fg-2)" : "var(--fg-3)",
                   }}>
                {calcUnit > 0
                  ? "R$ " + calcUnit.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                  : "—"}
              </div>
              <button type="button" className="btn" data-variant="ghost" data-size="sm"
                      onClick={() => removeLine(i)}
                      disabled={lines.length === 1}
                      style={{ padding: "4px 6px" }}
                      title={lines.length === 1 ? "É preciso ao menos uma linha" : "Remover item"}>
                <I.X size={11} />
              </button>
            </div>
          );
        })}

        <button type="button" className="btn" data-variant="ghost" data-size="sm"
                onClick={addLine}
                style={{ alignSelf: "flex-start", marginTop: 4 }}>
          <I.Plus size={11} />Adicionar item
        </button>
      </div>

      <div style={{ marginTop: 16 }}>
        <FormRow label="Nota / NF (aplica a todos os itens)">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)}
                 placeholder="Ex.: NF 8423 · Hortifruti" />
        </FormRow>
      </div>
    </Modal>
  );
}

// Mock dos últimos 30 dias · usado só quando o Supabase está offline,
// pra UI não ficar quebrada durante desenvolvimento sem backend.
function buildMockMovements() {
  // Catálogo curto p/ amostra (insumo + un + op preferida)
  const catalog = [
    { item: "Muçarela bola",         unit: "kg", op: "PIZZ" },
    { item: "Carne 80/20",            unit: "kg", op: "BURG" },
    { item: "Tomate italiano",        unit: "kg", op: "—"    },
    { item: "Farinha 00",             unit: "kg", op: "PIZZ" },
    { item: "Embalagem isopor 500",   unit: "und", op: "AÇAÍ" },
    { item: "Alface americana",       unit: "und", op: "VERDE"},
    { item: "Cheddar fatiado",        unit: "kg", op: "BURG" },
    { item: "Polpa de açaí 1kg",      unit: "und", op: "AÇAÍ" },
    { item: "Pão brioche burguer",    unit: "und", op: "BURG" },
    { item: "Cebola roxa",            unit: "kg", op: "PIZZ" },
    { item: "Bacon em cubos",         unit: "kg", op: "BURG" },
    { item: "Calabresa defumada",     unit: "kg", op: "PIZZ" },
    { item: "Frango peito desfiado",  unit: "kg", op: "VERDE"},
    { item: "Banana nanica",          unit: "kg", op: "AÇAÍ" },
    { item: "Granola sem açúcar",     unit: "kg", op: "AÇAÍ" },
    { item: "Pote PP 750ml",          unit: "und", op: "VERDE"},
  ];
  const kinds = ["in", "out", "out", "out", "out", "loss"]; // ~enviesado p/ saídas
  const refs = {
    in:   ["NF 8423", "NF 8401", "NF 8388", "NF 8369", "NF 8290", "NF 8254"],
    out:  ["REQ-0418", "REQ-0413", "REQ-0399", "REQ-0408", "REQ-0381", "REQ-0376", "REQ-0349", "REQ-0322", "REQ-0298"],
    loss: ["vencimento", "quebra", "amostra", "descarte"],
  };

  // Hoje 21:00 como âncora (vamos voltando)
  const today = new Date(); today.setHours(20, 30, 0, 0);
  const list = [];
  let cursor = new Date(today.getTime());

  // ~6 movimentos hoje, 4 ontem, depois 1-3 por dia até 30d atrás
  const plan = [];
  // Hoje
  for (let i = 0; i < 6; i++) plan.push(0);
  // Ontem
  for (let i = 0; i < 4; i++) plan.push(1);
  // 2 a 7 dias atrás · ~2/dia
  for (let d = 2; d <= 7; d++) for (let i = 0; i < 2; i++) plan.push(d);
  // 8 a 30 dias atrás · ~1/dia
  for (let d = 8; d <= 30; d++) plan.push(d);

  let idx = 0;
  for (const dayOffset of plan) {
    const c = catalog[idx % catalog.length];
    const k = kinds[idx % kinds.length];
    const refSet = refs[k];
    const ref = refSet[idx % refSet.length];
    // hora aleatória estável (determinística por idx)
    const hour = 7 + (idx * 3) % 14;
    const minute = (idx * 17) % 60;
    const at = new Date(today);
    at.setDate(today.getDate() - dayOffset);
    at.setHours(hour, minute, 0, 0);
    let delta = 0;
    if (k === "in")   delta = +(2 + (idx % 5));
    if (k === "out")  delta = -(0.5 * (1 + (idx % 4)));
    if (k === "loss") delta = -(1 + (idx % 3));
    if (c.unit === "und") delta = Math.round(delta * 8); // unidades em volume maior
    list.push({
      at: at.toISOString(),
      item: c.item, unit: c.unit, op: k === "in" ? "—" : c.op,
      kind: k, delta, ref,
    });
    idx += 1;
  }
  // Mais recente primeiro
  return list.sort((a, b) => b.at.localeCompare(a.at));
}

function StockHistoryModal({ onClose }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [period, setPeriod] = useState("7d"); // today | yesterday | 7d | 30d
  const [movements, setMovements] = useState([]);
  const [source, setSource] = useState("mock"); // "db" | "mock"
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Data limite p/ filtragem
  const range = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
    if (period === "today") {
      return { from: startOfToday, to: null };
    }
    if (period === "yesterday") {
      const startOfYest = new Date(startOfToday); startOfYest.setDate(startOfYest.getDate() - 1);
      return { from: startOfYest, to: startOfToday };
    }
    if (period === "7d") {
      const c = new Date(now); c.setDate(c.getDate() - 7);
      return { from: c, to: null };
    }
    const c = new Date(now); c.setDate(c.getDate() - 30);
    return { from: c, to: null };
  }, [period]);

  // Carrega movimentações reais do Supabase quando online · refaz a cada período.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true); setError(null);
      try {
        if (dbStatus.isOnline) {
          const ctx = await dbGetCurrentContext();
          if (cancelled) return;
          const tid = ctx?.tenant?.id;
          if (!tid) { setMovements([]); setSource("db"); return; }
          const res = await dbListStockMovements(
            tid,
            range.from?.toISOString(),
            range.to?.toISOString(),
            { limit: 1000 },
          );
          if (cancelled) return;
          if (res.error) {
            console.warn("dbListStockMovements erro:", res.error);
            setError(res.error.message || "Falha ao carregar histórico");
            setMovements([]); setSource("db");
            return;
          }
          setMovements(res.data || []);
          setSource(res.source === "db" ? "db" : "mock");
        } else {
          // Offline · usa mock só pra UI não quebrar
          setMovements(buildMockMovements());
          setSource("mock");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, range.from, range.to]);

  // Quando vem do banco já vem filtrado pelo range; mock precisa filtrar no cliente
  const filtered = useMemo(() => {
    if (source === "db") return movements;
    return movements.filter((m) => {
      const d = new Date(m.at);
      if (range.from && d < range.from) return false;
      if (range.to   && d >= range.to)  return false;
      return true;
    });
  }, [movements, range, source]);

  // Resumo · entradas, saídas e perdas no período (expiration conta como perda)
  const summary = useMemo(() => {
    const s = { in: 0, out: 0, loss: 0 };
    filtered.forEach((m) => {
      const bucket = m.kind === "in" ? "in"
                   : (m.kind === "loss" || m.kind === "expiration") ? "loss"
                   : "out";
      s[bucket] += 1;
    });
    return s;
  }, [filtered]);

  const fmtAt = (iso) => {
    const d = new Date(iso);
    const day = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"][d.getDay()];
    const pad = (n) => String(n).padStart(2, "0");
    return `${day} ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const periodLabel = {
    today: "hoje", yesterday: "ontem", "7d": "últimos 7 dias", "30d": "últimos 30 dias",
  }[period];

  const kindLabel = (k) => k === "in" ? "Entrada"
                        : k === "loss" ? "Perda"
                        : k === "expiration" ? "Vencimento"
                        : k === "adjust" ? "Ajuste"
                        : "Saída";
  const kindTone = (k) => k === "in" ? "ok"
                       : (k === "loss" || k === "expiration") ? "crit"
                       : k === "adjust" ? "warn"
                       : "neutral";

  return (
    <Modal
      title="Histórico de movimentações"
      subtitle={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
          {loading ? "carregando…" : `${filtered.length} ${filtered.length === 1 ? "movimentação" : "movimentações"} · ${periodLabel}`}
        </span>
      }
      onClose={onClose}
      width={760}
    >
      {/* Filtros de período + resumo */}
      <div style={{
        display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
        padding: "8px 10px", background: "var(--bg-2)",
        border: "1px solid var(--line)", borderRadius: 8, marginBottom: 14,
      }}>
        <Tabs value={period} onChange={setPeriod} options={[
          { id: "today",     label: "Hoje" },
          { id: "yesterday", label: "Ontem" },
          { id: "7d",        label: "7 dias" },
          { id: "30d",       label: "30 dias" },
        ]} />
        <span style={{ flex: 1 }} />
        <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--fg-2)", display: "flex", gap: 12 }}>
          <span><span style={{ color: "var(--ok)" }}>{summary.in}</span> entradas</span>
          <span><span style={{ color: "var(--fg-0)" }}>{summary.out}</span> saídas</span>
          <span><span style={{ color: "var(--crit)" }}>{summary.loss}</span> perdas</span>
        </span>
      </div>

      {error && (
        <div style={{
          padding: "10px 12px", marginBottom: 12,
          background: "var(--crit-soft)", border: "1px solid var(--crit)", borderRadius: 8,
          fontSize: 12, color: "var(--crit)",
        }}>
          Erro ao carregar do Supabase: {error}
        </div>
      )}

      <div style={{ maxHeight: 480, overflow: "auto" }}>
        <table className="table" data-density="compact">
          <thead style={{ position: "sticky", top: 0, background: "var(--bg-1)", zIndex: 1 }}>
            <tr>
              <th>Quando</th>
              <th>Insumo</th>
              <th>Tipo</th>
              <th className="num">Delta</th>
              <th>Operação</th>
              <th>Ref.</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="dim" style={{ textAlign: "center", padding: 32 }}>
                  Carregando movimentações…
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="dim" style={{ textAlign: "center", padding: 32 }}>
                  Nenhuma movimentação no período selecionado.
                </td>
              </tr>
            ) : filtered.map((m) => (
              <tr key={m.id ?? `${m.at}-${m.item}-${m.delta}`}>
                <td className="tnum dim" style={{ fontSize: 12 }}>{fmtAt(m.at)}</td>
                <td className="row-strong">{m.item}</td>
                <td><span className="badge" data-tone={kindTone(m.kind)}>{kindLabel(m.kind)}</span></td>
                <td className="num" style={{ color: m.delta > 0 ? "var(--ok)" : (m.kind === "loss" || m.kind === "expiration") ? "var(--crit)" : "var(--fg-1)" }}>
                  {m.delta > 0 ? "+" : ""}{m.delta} {m.unit}
                </td>
                <td className="dim tnum" style={{ fontSize: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {m.operationName || (m.op && m.op !== "—" ? m.op : null)}
                    <MovementOriginBadge mv={m} />
                    {!m.operationName && (!m.op || m.op === "—") && !movementOrigin(m) && "—"}
                  </div>
                </td>
                <td className="dim">{m.ref}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

function Tabs({ value, onChange, options }) {
  // Controle segmentado · ativo em tinta cheia (mesmo padrão do Dashboard)
  return (
    <div role="tablist" style={{ display: "flex", gap: 2, padding: 3, background: "var(--bg-1)", borderRadius: 11, border: "1px solid var(--line)" }}>
      {options.map((o) => {
        const active = o.id === value;
        const toneColor = o.tone === "ok" ? "var(--ok)" : o.tone === "warn" ? "var(--warn)" : o.tone === "crit" ? "var(--crit)" : null;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={active ? undefined : "sk-dash-tab"}
            onClick={() => onChange(o.id)}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              height: 30, padding: "0 12px",
              background: active ? "var(--fg-0)" : "transparent",
              border: "none",
              borderRadius: 8,
              fontSize: 13, fontWeight: 500, fontFamily: "var(--sans)",
              color: active ? "var(--bg-1)" : "var(--fg-2)",
              cursor: "pointer", whiteSpace: "nowrap",
            }}
          >
            {o.label}
            {(o.count !== undefined && o.count !== null) && (
              <span className="tnum" style={{
                fontSize: 12, fontWeight: 600,
                color: active ? "var(--bg-1)" : (toneColor || "var(--fg-3)"),
                opacity: active ? 0.75 : 1,
              }}>{o.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// Histórico de preço de compra dos últimos 12 meses (entradas com custo).
// Reusado no detalhe do item mobile via window.PriceHistory.
function PriceHistory({ itemId, unit }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [rows, setRows] = useState(null);
  const [hover, setHover] = useState(null); // índice do ponto sob o cursor
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!dbStatus.isOnline || !itemId) { setRows([]); return; }
    setRows(null); setHover(null); setShowAll(false);
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext();
      if (cancelled) return;
      const tid = ctx?.tenant?.id;
      if (!tid) { setRows([]); return; }
      const from = new Date(Date.now() - 365 * 864e5).toISOString();
      const { data } = await dbListStockItemPurchases(tid, itemId, from);
      if (!cancelled) setRows(data || []);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, itemId]);

  const brl = (v) => `R$ ${(Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtD = (iso) => {
    const d = new Date(iso);
    return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getFullYear()).slice(2)}`;
  };
  const pctTxt = (p) => `${p > 0 ? "▲" : p < 0 ? "▼" : ""} ${Math.abs(p).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
  const pctColor = (p) => p > 0 ? "var(--crit)" : p < 0 ? "var(--ok)" : "var(--fg-2)";
  const label = { fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" };

  if (rows == null) return <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Carregando…</div>;
  if (rows.length === 0) return <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Sem entradas com custo registradas nos últimos 12 meses.</div>;

  const prices = rows.map((r) => r.unitCost);
  const first = prices[0], last = prices[prices.length - 1];
  const minP = Math.min(...prices), maxP = Math.max(...prices);
  const change = first > 0 ? ((last - first) / first) * 100 : 0;

  // Gráfico: eixo X por data real (compras espaçadas irregularmente), Y com folga de 10%.
  const W = 320, H = 110, PL = 4, PR = 4, PT = 10, PB = 18;
  const t0 = new Date(rows[0].at).getTime();
  const t1 = new Date(rows[rows.length - 1].at).getTime();
  const pad = (maxP - minP) * 0.1 || maxP * 0.1 || 1;
  const yLo = Math.max(0, minP - pad), yHi = maxP + pad;
  const xOf = (iso) => t1 > t0 ? PL + ((new Date(iso).getTime() - t0) / (t1 - t0)) * (W - PL - PR) : W / 2;
  const yOf = (v) => PT + (1 - (v - yLo) / (yHi - yLo)) * (H - PT - PB);
  const pts = rows.map((r) => [xOf(r.at), yOf(r.unitCost)]);
  const onMove = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(p[0] - x) < Math.abs(pts[best][0] - x)) best = i; });
    setHover(best);
  };
  const h = hover != null ? rows[hover] : null;

  const recent = rows.slice().reverse();
  const listed = showAll ? recent : recent.slice(0, 5);

  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
        <div>
          <div style={label}>Último</div>
          <div className="tnum" style={{ fontSize: 15, fontWeight: 500, color: "var(--fg-0)" }}>{brl(last)}</div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>/{unit}</div>
        </div>
        <div>
          <div style={label}>Variação 12m</div>
          <div className="tnum" style={{ fontSize: 15, fontWeight: 500, color: rows.length > 1 ? pctColor(change) : "var(--fg-3)" }}>
            {rows.length > 1 ? pctTxt(change) : "—"}
          </div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>desde {fmtD(rows[0].at)}</div>
        </div>
        <div>
          <div style={label}>Mín – Máx</div>
          <div className="tnum" style={{ fontSize: 12, fontWeight: 500, color: "var(--fg-0)", lineHeight: "20px" }}>
            {brl(minP)}
          </div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>até {brl(maxP)}</div>
        </div>
      </div>

      {rows.length > 1 && (
        <div style={{ position: "relative", marginTop: 12 }}>
          <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block", touchAction: "pan-y" }}
               onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)}>
            {[maxP, minP].map((v, i) => (
              <line key={i} x1={PL} x2={W - PR} y1={yOf(v)} y2={yOf(v)} stroke="var(--line-soft)" strokeDasharray="2 3" />
            ))}
            <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none"
                      stroke="var(--accent-bright)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {h && <line x1={pts[hover][0]} x2={pts[hover][0]} y1={PT} y2={H - PB} stroke="var(--fg-3)" strokeWidth={1} />}
            {pts.map((p, i) => (
              <circle key={i} cx={p[0]} cy={p[1]} r={i === hover ? 4.5 : 3}
                      fill="var(--accent-bright)" stroke="var(--bg-1)" strokeWidth={2} />
            ))}
            <text x={PL} y={H - 4} fontSize={10.5} fill="var(--fg-3)">{fmtD(rows[0].at)}</text>
            <text x={W - PR} y={H - 4} fontSize={10.5} fill="var(--fg-3)" textAnchor="end">{fmtD(rows[rows.length - 1].at)}</text>
          </svg>
          {h && (
            <div style={{
              position: "absolute", top: 0, pointerEvents: "none",
              left: `${(pts[hover][0] / W) * 100}%`,
              transform: `translateX(${pts[hover][0] > W / 2 ? "calc(-100% - 8px)" : "8px"})`,
              background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 8,
              padding: "5px 8px", fontSize: 11, whiteSpace: "nowrap", color: "var(--fg-1)",
            }}>
              <div className="tnum" style={{ color: "var(--fg-0)", fontWeight: 500 }}>{brl(h.unitCost)}/{unit}</div>
              <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>
                {fmtD(h.at)} · {h.qty.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} {unit}
              </div>
            </div>
          )}
        </div>
      )}

      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 7, fontSize: 11.5 }}>
        {listed.map((r) => {
          const idx = rows.indexOf(r);
          const prev = idx > 0 ? rows[idx - 1].unitCost : null;
          const d = prev ? ((r.unitCost - prev) / prev) * 100 : null;
          return (
            <div key={r.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="tnum" style={{ color: "var(--fg-3)", fontSize: 12, width: 52 }}>{fmtD(r.at)}</span>
              <span style={{ flex: 1, minWidth: 0, color: "var(--fg-2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={r.notes || ""}>
                {(r.notes || "Entrada").replace(/^(Recebimento\s+|receipt:)/, "")}
              </span>
              <span className="tnum" style={{ color: "var(--fg-0)" }}>{brl(r.unitCost)}</span>
              <span className="tnum" style={{ fontSize: 12, width: 56, textAlign: "right", color: d == null || Math.abs(d) < 0.05 ? "var(--fg-3)" : pctColor(d) }}>
                {d == null || Math.abs(d) < 0.05 ? "—" : pctTxt(d)}
              </span>
            </div>
          );
        })}
      </div>
      {recent.length > 5 && (
        <button className="btn" data-variant="ghost" data-size="sm" style={{ marginTop: 8 }} onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Mostrar menos" : `Ver todas (${recent.length})`}
        </button>
      )}
    </div>
  );
}

// Estrela de favoritar · trava duplo-clique e mostra "Salvando…" até o banco responder.
function StockFavButton({ isFav, onToggle }) {
  const [saving, setSaving] = useState(false);
  const click = async () => {
    if (saving) return;
    setSaving(true);
    try { await onToggle(); } finally { setSaving(false); }
  };
  return (
    <button className="btn" data-variant="ghost" data-size="sm" onClick={click} disabled={saving}
            title={isFav ? "Remover dos favoritos" : "Favoritar · aparece em quadro no topo do estoque"}
            style={{ display: "inline-flex", alignItems: "center", gap: 5, color: isFav ? "#e3b341" : "var(--fg-3)" }}>
      <I.Star size={14} fill={isFav ? "currentColor" : "none"} style={{ color: "inherit" }} />
      <span style={{ fontSize: 11 }}>{saving ? "Salvando…" : isFav ? "Favorito" : "Favoritar"}</span>
    </button>
  );
}

// Quadro de insumo favorito · nome + situação, saldo e cobertura, barra de nível
// (faixas de mín/máx) e o valor em estoque. Aceita linha já decorada
// (skStockDecorate) ou item cru (decora sem consumo).
function StockFavCard({ it, onClick }) {
  const r = it.st ? it : skStockDecorate(it, null);
  return (
    <button type="button" onClick={onClick} className="sk-st-card" style={{
      display: "flex", flexDirection: "column", gap: 8, width: "100%", padding: "14px 16px",
      background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 12,
      fontFamily: "var(--sans)", textAlign: "left", cursor: "pointer", minWidth: 0,
    }}>
      <span style={{ display: "flex", alignItems: "center", gap: 8, width: "100%" }}>
        <span title={r.name} style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
        <SkPill meta={r.meta} h={20} />
      </span>
      <span style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <span className="tnum" style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", color: r.qty <= 0 && r.st !== "idle" ? "var(--crit)" : "var(--fg-0)" }}>{skNum(r.qty)}</span>
        <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{r.unit}</span>
        {r.daily > 0 && r.qty > 0 && <span className="tnum" style={{ marginLeft: "auto", fontSize: 12, color: r.covFg }}>cobre {r.cov}</span>}
      </span>
      <SkLevelBar r={r} width="100%" />
      <span className="tnum" style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12, color: "var(--fg-3)" }}>
        <span>{r.hasMm ? `${r.min ? `mín ${skNum(r.min)}` : "sem mín"} · ${r.maxQ != null ? `máx ${skNum(r.maxQ)}` : "sem máx"} ${r.unit}` : "Mín/máx não definido"}</span>
        <span style={{ color: "var(--fg-2)" }}>{skBRL(r.value)}</span>
      </span>
    </button>
  );
}

// Seletor do modo de auto min/max: Desligado / Semanal / Mensal / Personalizado.
// Usado no detalhe do item (desktop) e no bottom sheet do mobile.
// Fórmulas espelham o trigger compute_auto_min_max no banco. Têm que bater
// com o que o Postgres grava ao ligar o modo, senão a UI promete um valor e
// o banco grava outro.
//   min (semanal/mensal) = ceil(daily * 7)   · 1 semana de buffer
//   max semanal          = ceil(min * 1.3)   · min + 30% de margem
//   max mensal           = ceil(daily * 35)  · 5 semanas de estoque
//   personalizado        = min ceil(daily * N dias) · max ceil(min * 1.3)
function AutoMinMaxSelector({ item, daily, mobile = false, onSaved }) {
  const [autoMinMode, setAutoMinMode] = useState(item.autoMinMode || (item.autoMin ? "weekly" : "off"));
  const [savedDays, setSavedDays] = useState(item.autoMinDays ?? null);
  const [savingAutoMin, setSavingAutoMin] = useState(false);
  // Personalizado abre um campo de dias; só grava ao clicar em Aplicar.
  const [editingCustom, setEditingCustom] = useState(false);
  const [daysDraft, setDaysDraft] = useState(String(item.autoMinDays || 15));
  // Item do catálogo de abastecimento de uma central: mín/máx/auto são dela.
  const managedByCentral = !!item.managedByCentralId;

  useEffect(() => {
    setAutoMinMode(item.autoMinMode || (item.autoMin ? "weekly" : "off"));
    setSavedDays(item.autoMinDays ?? null);
    setDaysDraft(String(item.autoMinDays || 15));
    setEditingCustom(false);
  }, [item.id, item.autoMinMode, item.autoMin, item.autoMinDays]);

  const changeAutoMinMode = async (next, days) => {
    if (savingAutoMin) return;
    if (next === autoMinMode && (next !== "custom" || days === savedDays)) { setEditingCustom(false); return; }
    const prev = autoMinMode;
    const prevDays = savedDays;
    setAutoMinMode(next);
    if (next === "custom") setSavedDays(days);
    if (typeof dbSetStockItemAutoMinMode === "function") {
      setSavingAutoMin(true);
      try {
        const { data, error } = await dbSetStockItemAutoMinMode(item.id, next, days);
        if (error) {
          setAutoMinMode(prev);
          setSavedDays(prevDays);
          window.showToast(`Erro: ${error.message}`, { tone: "crit" });
        } else {
          setEditingCustom(false);
          // Sem isso a lista/painel segue com o item antigo e, ao reabrir, o modo
          // e o mín/máx "voltam" (o banco gravou certo).
          if (data) onSaved?.(data);
          const msg = next === "off"
            ? "Auto-cálculo desativado"
            : next === "custom"
            ? `Cobertura de ${days} dias ativada · min/max recalculados`
            : `Reposição ${next === "monthly" ? "mensal" : "semanal"} ativada · min/max recalculados`;
          window.showToast(msg, { tone: "ok" });
        }
      } finally {
        setSavingAutoMin(false);
      }
    }
  };

  const daysN = parseInt(daysDraft, 10);
  const daysValid = Number.isFinite(daysN) && daysN >= 1 && daysN <= 365;
  const customDays = editingCustom ? (daysValid ? daysN : null) : savedDays;
  const hasData = daily > 0;
  const suggestedMin        = hasData ? Math.ceil(daily * 7) : null;
  const suggestedMaxWeekly  = suggestedMin != null ? Math.ceil(suggestedMin * 1.3) : null;
  const suggestedMaxMonthly = hasData ? Math.ceil(daily * 35) : null;
  const customMin           = hasData && customDays ? Math.ceil(daily * customDays) : null;
  const customMax           = customMin != null ? Math.ceil(customMin * 1.3) : null;
  const shownMode = editingCustom ? "custom" : autoMinMode;

  return (
    <>
      <div style={{ marginTop: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
          <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>
            Cálculo automático de min/máx
          </span>
          {savingAutoMin && <span style={{ fontSize: 11.5, color: "var(--fg-3)" }}>salvando…</span>}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: mobile ? "1fr 1fr" : "repeat(4, 1fr)", gap: 6 }}>
          {[
            { mode: "off",     label: "Desligado", min: null,         max: null },
            { mode: "weekly",  label: "Semanal",   min: suggestedMin, max: suggestedMaxWeekly },
            { mode: "monthly", label: "Mensal",    min: suggestedMin, max: suggestedMaxMonthly },
            { mode: "custom",  label: customDays ? `Personalizado · ${customDays}d` : "Personalizado", min: customMin, max: customMax },
          ].map((opt) => {
            const on = shownMode === opt.mode;
            return (
              <button key={opt.mode} type="button"
                      disabled={savingAutoMin || managedByCentral}
                      title={managedByCentral ? "Definido pela central da rede de suprimentos" : undefined}
                      onClick={() => {
                        if (opt.mode === "custom") { setEditingCustom(true); return; }
                        setEditingCustom(false);
                        changeAutoMinMode(opt.mode);
                      }}
                      style={{
                        display: "flex", flexDirection: "column", gap: 2,
                        padding: mobile ? "10px 6px" : "8px 6px", borderRadius: 8, textAlign: "center",
                        background: on ? "var(--ok-soft)" : "var(--bg-2)",
                        border: `1px solid ${on ? "var(--ok-line)" : "var(--line)"}`,
                        color: on ? "var(--fg-0)" : "var(--fg-2)",
                        opacity: managedByCentral ? 0.55 : 1,
                        cursor: managedByCentral ? "not-allowed" : savingAutoMin ? "wait" : "pointer",
                        transition: "all 120ms ease",
                      }}>
                <span style={{ fontSize: mobile ? 12.5 : 11.5, fontWeight: on ? 600 : 400 }}>{opt.label}</span>
                {opt.mode !== "off" && (
                  <span className="tnum" style={{ fontSize: 11.5, color: on ? "var(--ok)" : "var(--fg-3)" }}>
                    {opt.min != null ? `${opt.min} / ${opt.max}` : "—"}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      {editingCustom && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11.5, color: "var(--fg-2)" }}>Dias de cobertura</span>
          <input className="input tnum" type="number" inputMode="numeric" min="1" max="365" step="1"
                 value={daysDraft} autoFocus
                 onChange={(e) => setDaysDraft(e.target.value)}
                 onKeyDown={(e) => { if (e.key === "Enter" && daysValid) changeAutoMinMode("custom", daysN); }}
                 style={{ width: 72 }} />
          <span style={{ flex: 1 }} />
          <button className="btn" data-variant="ghost" data-size="sm" type="button"
                  disabled={savingAutoMin} onClick={() => setEditingCustom(false)}>
            Cancelar
          </button>
          <button className="btn" data-variant="primary" data-size="sm" type="button"
                  disabled={!daysValid || savingAutoMin} onClick={() => changeAutoMinMode("custom", daysN)}>
            {savingAutoMin ? "Salvando…" : "Aplicar"}
          </button>
        </div>
      )}
      {shownMode !== "off" && (
        <div style={{ fontSize: 12, color: "var(--fg-3)", marginTop: 6, lineHeight: 1.4 }}>
          {shownMode === "monthly"
            ? "Reposição mensal · mín = consumo de 7 dias · máx = 5 semanas de estoque. Recalculado a cada movimentação."
            : shownMode === "custom"
            ? `Cobertura personalizada · mín = consumo de ${customDays || "N"} dias · máx = mín + 30% de margem de segurança. Recalculado a cada movimentação.`
            : "Reposição semanal · mín = consumo de 7 dias · máx = mín + 30%. Recalculado a cada movimentação."}
        </div>
      )}
    </>
  );
}

// Corpo do detalhe do insumo · saldo, situação, avisos, consumo, operações,
// auto mín/máx, preço e últimas movimentações. Usado na gaveta do desktop
// (AllocationPanel) e na tela cheia do celular (MobileStock lê via window).
// setShowHistory ausente (celular) esconde o "Ver histórico".
function StockItemDetailBody({ item, isFav = null, onToggleFav, onItemPatched, openEvent = null,
                               onEdit, onEntry, onRepo, onArchive, showHistory = false, setShowHistory = null, mobile = false }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [movements, setMovements] = useState(null);
  const [movements30, setMovements30] = useState(null); // saídas dos últimos 30d (p/ consumo por operação)
  const [sharedSplits30, setSharedSplits30] = useState({}); // { [requestId]: [{op, pct}] } das requisições compartilhadas
  const [transferDests30, setTransferDests30] = useState({}); // { [transferId]: {name, tenantId} } das saídas p/ a rede
  const [consumption7d, setConsumption7d] = useState(null);
  const [applying, setApplying] = useState(false); // sugestão de mín/máx
  // Item do catálogo de abastecimento de uma central: mín/máx/auto são dela
  // (o banco recusa a alteração local — aqui só desabilitamos e explicamos).
  const managedByCentral = !!item.managedByCentralId;
  const r = item.st ? item : skStockDecorate(item, null);

  useEffect(() => {
    if (!dbStatus.isOnline || !item.id) { setMovements([]); setMovements30([]); setSharedSplits30({}); setTransferDests30({}); setConsumption7d({ qty: 0, daily: 0, window: 30, hasData: false }); return; }
    // Zera os dados do insumo anterior pra exibir o estado de carregamento
    // enquanto busca os reais — senão o painel mostra dados do item antigo.
    setMovements(null); setMovements30(null); setSharedSplits30({}); setTransferDests30({}); setConsumption7d(null);
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext();
      if (cancelled) return;
      const tid = ctx?.tenant?.id;
      if (!tid) { setMovements([]); return; }
      const days30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const days7  = new Date(Date.now() - 7  * 24 * 60 * 60 * 1000).toISOString();
      const [recent, m30, m7] = await Promise.all([
        dbListStockMovements(tid, null, null, { stockItemId: item.id, limit: 8 }),
        dbListStockMovements(tid, days30, null, { stockItemId: item.id, limit: 500 }),
        dbListStockMovements(tid, days7,  null, { stockItemId: item.id, limit: 500 }),
      ]);
      if (cancelled) return;
      setMovements(recent.source === "db" ? (recent.data || []) : []);
      const outs30 = (m30.data || []).filter((m) => m.kind === "out");
      const outs7  = (m7.data  || []).filter((m) => m.kind === "out");
      const total30 = outs30.reduce((s, m) => s + Math.abs(Number(m.delta) || 0), 0);
      const total7  = outs7.reduce((s, m) => s + Math.abs(Number(m.delta) || 0), 0);
      const useMonthly = total30 > 0;
      const daily = useMonthly ? (total30 / 30) : (total7 / 7);
      setMovements30(outs30);

      // A requisição "Uso compartilhado" grava operation_id = operação primária e
      // guarda o rateio real em splits. Sem isso o consumo compartilhado apareceria
      // 100% na primária, como se fosse consumo exclusivo dela.
      const reqIds = outs30
        .filter((m) => m.referenceType === "kitchen_request" && m.referenceId)
        .map((m) => m.referenceId);
      // Saída para a rede não tem operation_id: o destino real é a unidade que
      // recebeu, e é isso que a quebra por operação mostra.
      const transferIds = outs30
        .filter((m) => m.referenceType === "supply_transfer" && m.referenceId)
        .map((m) => m.referenceId);
      const [splitsRes, destRes] = await Promise.all([
        window.dbListSharedSplits?.(tid, reqIds) || { data: {} },
        window.dbSupplyTransferDestinations?.(transferIds) || { data: {} },
      ]);
      if (cancelled) return;
      setSharedSplits30(splitsRes.data || {});
      setTransferDests30(destRes.data || {});

      setConsumption7d({
        qty: useMonthly ? total30 : total7,
        daily,
        window: useMonthly ? 30 : 7,
        hasData: daily > 0,
      });
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, item.id]);

  const fmtDate = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return `${String(d.getDate()).padStart(2,"0")}/${String(d.getMonth()+1).padStart(2,"0")}`;
  };
  const fmtDelta = (m) => {
    const sign = m.kind === "in" ? "+" : "−";
    const abs = Math.abs(Number(m.delta) || 0);
    return `${sign}${abs.toLocaleString("pt-BR", { maximumFractionDigits: 3 })}`;
  };
  const fmtRef = (m) => {
    if (m.ref && m.ref !== "—") return m.ref;
    if (m.kind === "in") return "Entrada";
    if (m.op && m.op !== "—") return `${m.op.toUpperCase()} requisição`;
    return "Movimentação";
  };

  // Consumo diário dos últimos 30 dias (barras).
  const dailyBars = useMemo(() => {
    if (!movements30) return null;
    const days = [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (let i = 29; i >= 0; i--) {
      const d = new Date(today); d.setDate(d.getDate() - i);
      days.push({ key: `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, d, qty: 0 });
    }
    const idx = Object.fromEntries(days.map((x, i) => [x.key, i]));
    for (const m of movements30) {
      const d = new Date(m.at);
      const i = idx[`${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`];
      if (i != null) days[i].qty += Math.abs(Number(m.delta) || 0);
    }
    return days;
  }, [movements30]);

  // Sugestão de mín/máx (insumo sem mín/máx definido): mesma fórmula do modo
  // semanal do auto mín/máx · mín = 7 dias de consumo · máx = mín + 30%.
  const sugMin = r.daily > 0 ? Math.ceil(r.daily * 7) : 0;
  const sugMax = sugMin > 0 ? Math.ceil(sugMin * 1.3) : 0;
  const applySuggestion = async () => {
    if (applying || sugMin <= 0) return;
    setApplying(true);
    try {
      const { error } = await dbUpdateStockItem(item.id, { reorder: sugMin, max: sugMax });
      if (error) { window.showToast(`Erro ao salvar: ${error.message || error}`, { tone: "crit", ttl: 4000 }); return; }
      onItemPatched && onItemPatched({ reorder: sugMin, max: sugMax });
      window.showToast(`Mín ${skNum(sugMin)} · máx ${skNum(sugMax)} ${item.unit} aplicados`, { tone: "ok" });
    } finally {
      setApplying(false);
    }
  };

  const ev = openEvent && window.skAlertDescribe ? window.skAlertDescribe(openEvent) : null;
  const callout = r.st === "crit" ? { tone: "crit", text: "Zerado. Requisições com este insumo travam na entrega até a próxima entrada.", cta: "Ver reposição", onClick: onRepo }
    : r.st === "neg" ? { tone: "crit", text: "Saiu mais do que entrou. Falta lançar a nota de compra para o saldo voltar ao real.", cta: "Lançar nota", onClick: onEntry }
    : r.st === "none" ? (managedByCentral
        ? { tone: "info", text: "Sem mín/máx. Neste item, quem define é a central." }
        : sugMin > 0
        ? { tone: "info", text: `Sem mín/máx, por isso não avisa quando acabar. Pelo consumo, sugerimos mín ${skNum(sugMin)} e máx ${skNum(sugMax)} ${item.unit}.`, cta: applying ? "Carregando…" : "Aplicar", onClick: applySuggestion, busy: applying }
        : { tone: "info", text: "Sem mín/máx, por isso não avisa quando acabar. Defina em Editar.", cta: "Editar", onClick: onEdit })
    : r.st === "idle" ? { tone: "neutral", text: "Sem consumo há 30 dias, por isso não gera alerta. Se saiu do cardápio, arquive para limpar a lista.", cta: "Arquivar", onClick: onArchive }
    : null;
  const CT = { crit: ["var(--crit-soft)", "var(--crit)"], info: ["var(--info-soft)", "var(--info)"], neutral: ["var(--bg-2)", "var(--fg-2)"] };
  const d = skCostDelta(r);
  const secTitle = { margin: "0 0 10px", fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.005em" };
  const sec = { padding: mobile ? "16px" : "16px 22px", borderTop: "1px solid var(--line)" };
  const maxBar = dailyBars ? Math.max(...dailyBars.map((x) => x.qty), 0) : 0;
  const total30 = dailyBars ? dailyBars.reduce((t, x) => t + x.qty, 0) : 0;

  return (
    <>
        <div style={{ padding: mobile ? "16px" : "0 22px 16px" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <span className="tnum" style={{ fontSize: 34, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: r.qty <= 0 && r.st !== "idle" ? "var(--crit)" : "var(--fg-0)" }}>{skNum(r.qty)}</span>
            <span style={{ fontSize: 14, color: "var(--fg-3)" }}>{item.unit}</span>
            <span style={{ alignSelf: "center", marginLeft: 4 }}><SkPill meta={r.meta} /></span>
            {mobile && isFav !== null && <span style={{ alignSelf: "center", marginLeft: "auto" }}><StockFavButton isFav={isFav} onToggle={onToggleFav} /></span>}
          </div>
          <div className="tnum" style={{ marginTop: 4, fontSize: 13, color: "var(--fg-2)" }}>
            {skBRL(r.value)} em estoque · {skBRL(item.cost)}/{item.unit}
          </div>
          {ev && (
            <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: ev.kindFg }}>
              <SkBellIcon />
              <span>{ev.kindLabel.charAt(0).toUpperCase() + ev.kindLabel.slice(1)} {ev.when}{ev.cause ? ` · ${ev.cause}` : ""}</span>
            </div>
          )}
          {r.hasMm && (
            <div style={{ marginTop: 16 }}>
              <SkLevelBar r={r} width="100%" height={10} labels />
            </div>
          )}
          {managedByCentral && (
            <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--info)", background: "var(--info-soft)", borderRadius: 10, padding: "8px 12px" }}>
              <I.Truck size={12} />
              Item da cadeia de suprimentos — mín/máx geridos pela central.
            </div>
          )}
          {callout && (
            <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", borderRadius: 10, background: CT[callout.tone][0], fontSize: 12.5, lineHeight: 1.45, color: "var(--fg-1)" }}>
              <span style={{ flex: 1 }}>{callout.text}</span>
              {callout.cta && (
                <button type="button" className="btn" data-size="sm" onClick={callout.onClick} disabled={!!callout.busy}
                        style={{ flex: "none", color: CT[callout.tone][1] }}>{callout.cta}</button>
              )}
            </div>
          )}
        </div>

        <div style={{ ...sec, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12 }}>
          <div>
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Cobertura</div>
            <div className="tnum" style={{ marginTop: 2, fontSize: 15, fontWeight: 600, color: r.covFg }}>{r.cov}</div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Consumo médio</div>
            <div className="tnum" style={{ marginTop: 2, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>{r.daily > 0 ? `${skNum(r.daily)} ${item.unit}/dia` : "—"}</div>
            {r.daily > 0 && <div className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{skNum(r.daily * 7)} por semana</div>}
          </div>
          <div>
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Última compra</div>
            <div className="tnum" style={{ marginTop: 2, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>{skBRL(item.cost)}</div>
            {d.txt && <div className="tnum" style={{ fontSize: 12, color: d.fg }}>{d.txt}</div>}
          </div>
        </div>

        <div style={sec}>
          <div style={{ ...secTitle, display: "flex", justifyContent: "space-between", gap: 8 }}>
            <span>Consumo · 30 dias</span>
            {dailyBars && total30 > 0 && <span className="tnum" style={{ fontSize: 12, fontWeight: 400, color: "var(--fg-3)" }}>{skNum(total30)} {item.unit} · {skBRL(total30 * item.cost)}</span>}
          </div>
          {dailyBars == null ? (
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Carregando…</div>
          ) : total30 <= 0 ? (
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Sem saídas registradas nos últimos 30 dias.</div>
          ) : (
            <>
              <div role="img" aria-label={`Consumo diário dos últimos 30 dias, total ${skNum(total30)} ${item.unit}`} style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 84 }}>
                {dailyBars.map((x) => (
                  <span key={x.key} className="sk-st-bar" title={`${fmtDate(x.d)} · ${skNum(x.qty)} ${item.unit}`} style={{
                    flex: 1, minWidth: 0, borderRadius: "3px 3px 0 0",
                    height: x.qty > 0 ? `${Math.max(4, (x.qty / maxBar) * 100)}%` : 2,
                    background: x.qty > 0 ? "var(--accent-bright)" : "var(--bg-3)",
                  }} />
                ))}
              </div>
              <div className="tnum" style={{ marginTop: 6, display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--fg-3)" }}>
                <span>{fmtDate(dailyBars[0].d)}</span><span>hoje</span>
              </div>
            </>
          )}
        </div>

        <div style={sec}>
          <div style={secTitle}>Por operação · 30 dias</div>
          {movements30 == null ? (
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Carregando…</div>
          ) : (() => {
            // Agrupa saídas dos últimos 30d por operação com dados reais. Saídas de
            // requisição compartilhada não pertencem a nenhuma operação — vão para uma
            // linha própria, com o rateio das operações listado como legenda.
            const byOp = new Map();
            const sharedByOp = new Map(); // qty rateada por operação, só p/ a legenda
            for (const m of movements30) {
              const qty = Math.abs(Number(m.delta) || 0);
              const splits = (m.referenceType === "kitchen_request" && m.referenceId)
                ? sharedSplits30[m.referenceId]
                : null;
              // Saída de produção/rede não tem operation_id: sem isto tudo caía em
              // "Sem operação" e o insumo parecia ter sumido. Agrupa pelo destino.
              const origin = movementOrigin(m);
              // Transferência da rede: uma linha por unidade de destino ("Loja 1",
              // "Loja 2"), não um "Rede" somando todas — o que interessa é para
              // onde o insumo foi.
              const dest = m.referenceType === "supply_transfer" ? transferDests30[m.referenceId] : null;
              const key   = splits ? "__shared__"
                          : dest ? `__dest_${dest.tenantId || dest.name}`
                          : (m.operationId || (origin ? `__ref_${m.referenceType}` : "__none__"));
              const label = splits ? "Compartilhado"
                          : dest ? dest.name
                          : (m.operationName || (m.op && m.op !== "—" ? m.op : (origin ? origin.label : "Sem operação")));
              const color = splits ? "var(--fg-2)"
                          : (m.operationColor || (origin ? "var(--info)" : "var(--fg-3)"));
              if (!byOp.has(key)) byOp.set(key, { key, label, color, qty: 0 });
              byOp.get(key).qty += qty;
              if (splits) {
                for (const s of splits) {
                  const op = window.MOCK?.opById?.(s.op);
                  const name = op?.name || "—";
                  sharedByOp.set(name, (sharedByOp.get(name) || 0) + qty * ((Number(s.pct) || 0) / 100));
                }
              }
            }
            // Legenda: "Nippon 70% · Loja Terra 30%" ponderado pela qty de cada saída.
            const sharedTotal = Array.from(sharedByOp.values()).reduce((s, v) => s + v, 0);
            const sharedLegend = sharedTotal > 0
              ? Array.from(sharedByOp.entries())
                  .sort((a, b) => b[1] - a[1])
                  .map(([name, v]) => `${name} ${Math.round((v / sharedTotal) * 100)}%`)
                  .join(" · ")
              : null;
            const entries = Array.from(byOp.values()).filter((e) => e.qty > 0).sort((a, b) => b.qty - a.qty);
            const totalQty = entries.reduce((s, e) => s + e.qty, 0);
            if (entries.length === 0) {
              return <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Sem saídas registradas nos últimos 30 dias.</div>;
            }
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {entries.map((e) => {
                  const pct = totalQty > 0 ? (e.qty / totalQty) * 100 : 0;
                  return (
                    <div key={e.key}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 5 }}>
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: e.color }} />
                        <span style={{ fontSize: 13, color: "var(--fg-0)" }}>{e.label}</span>
                        <span style={{ flex: 1 }} />
                        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-2)" }}>{skNum(e.qty)} {item.unit}</span>
                        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-0)", width: 44, textAlign: "right" }}>{pct.toFixed(1)}%</span>
                      </div>
                      <div className="bar" style={{ height: 6 }}>
                        <i style={{ width: `${pct}%`, background: e.color }} />
                      </div>
                      {e.key === "__shared__" && sharedLegend && (
                        <div style={{ marginTop: 5, fontSize: 12, color: "var(--fg-3)", paddingLeft: 14 }}>{sharedLegend}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>

        <div style={sec}>
          <div style={secTitle}>Mín e máx automáticos</div>
          {consumption7d == null ? (
            <span style={{ fontSize: 12, color: "var(--fg-3)" }}>Carregando…</span>
          ) : consumption7d.hasData ? (
            <AutoMinMaxSelector item={item} daily={consumption7d.daily} mobile={mobile} onSaved={onItemPatched} />
          ) : (
            <span style={{ fontSize: 12, color: "var(--fg-3)" }}>Precisa de saídas nos últimos 30 dias para calcular.</span>
          )}
        </div>

        <div style={sec}>
          <div style={secTitle}>Preço de compra · 12 meses</div>
          <PriceHistory itemId={item.id} unit={item.unit} />
        </div>

        <div style={sec}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.005em" }}>Últimas movimentações</span>
            {setShowHistory && (
              <button className="btn" data-variant="ghost" data-size="sm" onClick={() => setShowHistory(true)} title="Ver todas as movimentações deste item">
                <I.Clock size={12} />Ver histórico
              </button>
            )}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {movements == null ? (
              <span style={{ color: "var(--fg-3)", fontSize: 12 }}>Carregando…</span>
            ) : movements.length === 0 ? (
              <span style={{ color: "var(--fg-3)", fontSize: 12 }}>Sem movimentações registradas.</span>
            ) : movements.map((m, i) => {
              const isIn = m.kind === "in";
              return (
                <div key={m.id || i} style={{ display: "grid", gridTemplateColumns: "44px 84px 1fr", gap: 8, alignItems: "center" }}>
                  <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{fmtDate(m.at)}</span>
                  <span className="tnum" style={{ fontSize: 12.5, color: isIn ? "var(--ok)" : "var(--fg-1)", fontWeight: 500 }}>{fmtDelta(m)} {item.unit}</span>
                  <span style={{ color: "var(--fg-2)", fontSize: 12.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{fmtRef(m)}</span>
                </div>
              );
            })}
          </div>
        </div>
    {/* Portal: o transform da gaveta (fadeUp) prenderia o position: fixed do modal nela. */}
    {showHistory && setShowHistory && ReactDOM.createPortal(
      <ItemHistoryModal item={item} onClose={() => setShowHistory(false)} />,
      document.body
    )}
    </>
  );
}

// Detalhe do insumo · gaveta à direita (460px). A lista continua clicável por
// trás (clicar em outra linha troca o insumo). Fecha no X ou Esc — Esc fica
// suspenso enquanto um modal aberto por cima (editar, ajustar, entrada) trata
// o próprio Esc. Sem portal: fica na mesma camada dos modais da página (z 200),
// que assim cobrem a gaveta quando abertos a partir dela.
function AllocationPanel({ item, onClose, isFav = null, onToggleFav, onItemPatched, openEvent = null,
                           onEdit, onAdjust, onEntry, onRepo, onArchive, suspendEsc = false }) {
  const [showHistory, setShowHistory] = useState(false); // modal "Ver histórico" do item
  useEffect(() => { setShowHistory(false); }, [item.id]);

  // Esc fecha — exceto com o histórico ou outro modal aberto por cima.
  useEffect(() => {
    if (showHistory || suspendEsc) return;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, showHistory, suspendEsc]);

  return (
    <aside role="dialog" aria-label={`Detalhe de ${item.name}`} style={{
      position: "fixed", top: 0, right: 0, bottom: 0, zIndex: 180,
      width: 460, maxWidth: "100vw", background: "var(--bg-1)", borderLeft: "1px solid var(--line)",
      display: "flex", flexDirection: "column",
      boxShadow: "-24px 0 60px -28px rgba(22,24,27,0.35)",
      animation: "fadeUp 160ms ease both",
    }}>
      <header style={{ padding: "18px 22px 14px", display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.02em" }}>{item.name}</h2>
            {isFav !== null && <StockFavButton isFav={isFav} onToggle={onToggleFav} />}
          </div>
          <div style={{ marginTop: 2, fontSize: 12.5, color: "var(--fg-3)" }}>{item.cat}{item.supplier ? ` · ${item.supplier}` : ""}</div>
        </div>
        <button type="button" className="btn" data-variant="ghost" data-size="sm" onClick={onClose} title="Fechar" aria-label="Fechar"><I.X size={15} /></button>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <StockItemDetailBody item={item} openEvent={openEvent} onItemPatched={onItemPatched}
                             onEdit={onEdit} onEntry={onEntry} onRepo={onRepo} onArchive={onArchive}
                             showHistory={showHistory} setShowHistory={setShowHistory} />
      </div>

      <footer style={{ padding: "12px 22px", borderTop: "1px solid var(--line)", display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <button type="button" className="btn" onClick={onAdjust}>Ajustar saldo</button>
        <button type="button" className="btn" onClick={onEdit}><I.Edit size={13} />Editar</button>
        <button type="button" className="btn" data-variant="primary" onClick={onEntry}><I.Plus size={13} />Registrar entrada</button>
      </footer>
    </aside>
  );
}

function SkBellIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" style={{ flex: "none", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" }}>
      <path d="M6 8 a6 6 0 0 1 12 0 c0 7 3 9 3 9 H3 s3 -2 3 -9 M10.3 21 a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

// Histórico completo de movimentações de UM item · filtros de período (incl.
// "Tudo") + seleção de intervalo personalizado por data. Lê do Supabase via
// dbListStockMovements com stockItemId; offline mostra aviso (sem dados reais).
function ItemHistoryModal({ item, onClose }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [period, setPeriod] = useState("30d"); // today|yesterday|7d|30d|all|custom
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [movements, setMovements] = useState(null);
  const [error, setError] = useState(null);

  const range = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (period === "today") return { from: startOfToday, to: null };
    if (period === "yesterday") {
      const y = new Date(startOfToday); y.setDate(y.getDate() - 1);
      return { from: y, to: startOfToday };
    }
    if (period === "7d")  { const c = new Date(now); c.setDate(c.getDate() - 7);  return { from: c, to: null }; }
    if (period === "30d") { const c = new Date(now); c.setDate(c.getDate() - 30); return { from: c, to: null }; }
    if (period === "all") return { from: null, to: null };
    // custom · datas inclusivas (to = dia seguinte 00:00 para incluir o dia inteiro)
    const from = customFrom ? new Date(`${customFrom}T00:00:00`) : null;
    let to = null;
    if (customTo) { to = new Date(`${customTo}T00:00:00`); to.setDate(to.getDate() + 1); }
    return { from, to };
  }, [period, customFrom, customTo]);

  useEffect(() => {
    if (!dbStatus.isOnline || !item.id) { setMovements([]); return; }
    setMovements(null); setError(null);
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext();
      if (cancelled) return;
      const tid = ctx?.tenant?.id;
      if (!tid) { setMovements([]); return; }
      const res = await dbListStockMovements(
        tid,
        range.from?.toISOString() || null,
        range.to?.toISOString() || null,
        { stockItemId: item.id, limit: 5000 },
      );
      if (cancelled) return;
      if (res.error) { setError(res.error.message || "Falha ao carregar"); setMovements([]); return; }
      setMovements(res.data || []);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, item.id, range.from, range.to]);

  const fmtAt = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    const dow = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"][d.getDay()];
    const pad = (n) => String(n).padStart(2, "0");
    return `${dow} ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const kindLabel = (k) => k === "in" ? "Entrada"
                        : k === "loss" ? "Perda"
                        : k === "expiration" ? "Vencimento"
                        : k === "adjust" ? "Ajuste"
                        : "Saída";
  const kindTone = (k) => k === "in" ? "ok"
                       : (k === "loss" || k === "expiration") ? "crit"
                       : k === "adjust" ? "warn"
                       : "neutral";
  // A pílula de origem já diz o TIPO (Produção, Requisição…), então aqui fica só
  // a referência concreta — nº da ordem, observação. Sem isso as duas colunas
  // repetiriam a mesma palavra.
  const fmtRefRow = (m) => {
    if (m.ref && m.ref !== "—") return m.ref;
    if (m.kind === "in") return "Entrada";
    return "—";
  };

  // Quantidade × custo unitário gravado na movimentação; sem custo registrado, "—".
  const fmtTotal = (m) => m.unitCost > 0
    ? (Math.abs(Number(m.delta) || 0) * m.unitCost).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
    : "—";

  const summary = useMemo(() => {
    const s = { in: 0, out: 0, loss: 0, net: 0 };
    (movements || []).forEach((m) => {
      const bucket = m.kind === "in" ? "in"
                   : (m.kind === "loss" || m.kind === "expiration") ? "loss"
                   : "out";
      s[bucket] += 1;
      s.net += Number(m.delta) || 0;
    });
    return s;
  }, [movements]);

  const count = movements?.length ?? 0;
  const periodLabel = {
    today: "hoje", yesterday: "ontem", "7d": "últimos 7 dias",
    "30d": "últimos 30 dias", all: "todo o período", custom: "período personalizado",
  }[period];

  return (
    <Modal
      title={`Histórico · ${item.name}`}
      subtitle={movements == null ? "carregando…" : `${count} ${count === 1 ? "movimentação" : "movimentações"} · ${periodLabel}`}
      onClose={onClose}
      width={860}
    >
      {/* Filtros */}
      <div style={{
        display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
        padding: "8px 10px", background: "var(--bg-2)",
        border: "1px solid var(--line)", borderRadius: 8, marginBottom: 12,
      }}>
        <Tabs value={period} onChange={setPeriod} options={[
          { id: "today",     label: "Hoje" },
          { id: "yesterday", label: "Ontem" },
          { id: "7d",        label: "7 dias" },
          { id: "30d",       label: "30 dias" },
          { id: "all",       label: "Tudo" },
          { id: "custom",    label: "Personalizado" },
        ]} />
        <span style={{ flex: 1 }} />
        <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--fg-2)", display: "flex", gap: 12 }}>
          <span><span style={{ color: "var(--ok)" }}>{summary.in}</span> entradas</span>
          <span><span style={{ color: "var(--fg-0)" }}>{summary.out}</span> saídas</span>
          <span><span style={{ color: "var(--crit)" }}>{summary.loss}</span> perdas</span>
        </span>
      </div>

      {period === "custom" && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12, fontSize: 12, color: "var(--fg-2)" }}>
          <span>De</span>
          <input type="date" className="input" value={customFrom} max={customTo || undefined}
                 onChange={(e) => setCustomFrom(e.target.value)} />
          <span>até</span>
          <input type="date" className="input" value={customTo} min={customFrom || undefined}
                 onChange={(e) => setCustomTo(e.target.value)} />
          {(!customFrom && !customTo) && (
            <span style={{ fontSize: 11, color: "var(--fg-3)" }}>selecione as datas (vazio = sem limite)</span>
          )}
        </div>
      )}

      {error && (
        <div style={{
          padding: "10px 12px", marginBottom: 12,
          background: "var(--crit-soft)", border: "1px solid var(--crit)", borderRadius: 8,
          fontSize: 12, color: "var(--crit)",
        }}>
          Erro ao carregar do Supabase: {error}
        </div>
      )}

      <div style={{ maxHeight: 460, overflow: "auto" }}>
        <table className="table" data-density="compact">
          <thead style={{ position: "sticky", top: 0, background: "var(--bg-1)", zIndex: 1 }}>
            <tr>
              <th>Quando</th>
              <th>Tipo</th>
              <th className="num">Delta</th>
              <th className="num">Valor total</th>
              <th>Operação</th>
              <th>Ref.</th>
            </tr>
          </thead>
          <tbody>
            {movements == null ? (
              <tr><td colSpan={6} className="dim" style={{ textAlign: "center", padding: 32 }}>Carregando movimentações…</td></tr>
            ) : count === 0 ? (
              <tr><td colSpan={6} className="dim" style={{ textAlign: "center", padding: 32 }}>
                {dbStatus.isOnline ? "Nenhuma movimentação no período selecionado." : "Histórico disponível apenas com banco conectado."}
              </td></tr>
            ) : movements.map((m) => {
              const isIn = m.kind === "in";
              return (
                <tr key={m.id ?? `${m.at}-${m.delta}`}>
                  <td className="tnum" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{fmtAt(m.at)}</td>
                  <td><span className="badge" data-tone={kindTone(m.kind)}>{kindLabel(m.kind)}</span></td>
                  <td className="num" style={{ color: isIn ? "var(--ok)" : "var(--fg-0)", whiteSpace: "nowrap" }}>
                    {isIn ? "+" : "−"}{Math.abs(Number(m.delta) || 0).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} {item.unit}
                  </td>
                  <td className="num" style={{ whiteSpace: "nowrap" }}>{fmtTotal(m)}</td>
                  <td style={{ color: "var(--fg-2)", fontSize: 11.5 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {m.operationName || m.operationShort}
                      <MovementOriginBadge mv={m} />
                      {!m.operationName && !m.operationShort && !movementOrigin(m) && "—"}
                    </div>
                  </td>
                  <td style={{ color: "var(--fg-2)", fontSize: 11.5, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{fmtRefRow(m)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// Barra de estoque com escala 0..máx, marcadores em mín e máx,
// e folga proporcional à direita quando qty > máx (estoque acima do desejado).
function StockScaleBar({ qty, reorder, max, unit }) {
  const overMax  = qty > max;
  // Quando passa do máx, expande a escala pra qty caber com ~10% de respiro
  const scaleMax = overMax ? Math.max(qty * 1.05, max * 1.15) : max;
  const fillPct  = Math.max(0, Math.min(100, (qty     / scaleMax) * 100));
  const minPct   = (reorder / scaleMax) * 100;
  const maxPct   = (max     / scaleMax) * 100;

  // Cor do preenchimento por estado
  const state =
    qty <= 0       ? "crit" :
    qty < reorder  ? "warn" :
    overMax        ? "info" :
                     "ok";
  const fillColor = {
    crit: "var(--crit)",
    warn: "var(--warn)",
    info: "var(--info)",
    ok:   "var(--accent-bright)",
  }[state];

  const TRACK_H = 8;
  const TICK_OVERFLOW = 4; // quanto o tick estende além do track (em cima e embaixo)

  const tickStyle = (pct) => ({
    position: "absolute",
    top: -TICK_OVERFLOW, height: TRACK_H + TICK_OVERFLOW * 2,
    left: `${pct}%`, transform: "translateX(-50%)",
    width: 2, borderRadius: 1, background: "var(--fg-1)",
    pointerEvents: "none",
  });

  const labelStyle = (pct, color) => {
    // Alinha à esquerda/direita quando muito próximo da borda pra não vazar
    const tx = pct <= 4 ? "0" : pct >= 96 ? "-100%" : "-50%";
    return {
      position: "absolute", top: TRACK_H + TICK_OVERFLOW + 4,
      left: `${pct}%`, transform: `translateX(${tx})`,
      fontVariantNumeric: "tabular-nums", fontSize: 11.5,
      color: color || "var(--fg-2)", 
      whiteSpace: "nowrap",
    };
  };

  return (
    <div style={{ position: "relative", marginTop: 16, paddingTop: TICK_OVERFLOW, paddingBottom: 22 }}>
      {/* Track */}
      <div style={{
        position: "relative", height: TRACK_H, borderRadius: TRACK_H / 2,
        background: "var(--bg-3)", overflow: "hidden",
      }}>
        {/* Zona "abaixo do mínimo" — fundo levemente warn */}
        <div style={{
          position: "absolute", top: 0, bottom: 0, left: 0, width: `${minPct}%`,
          background: "var(--warn-soft)",
        }} />
        {/* Zona "acima do máximo" — fundo levemente info */}
        <div style={{
          position: "absolute", top: 0, bottom: 0, left: `${maxPct}%`, right: 0,
          background: "var(--info-soft)",
        }} />
        {/* Preenchimento */}
        <div style={{
          position: "absolute", top: 0, bottom: 0, left: 0, width: `${fillPct}%`,
          background: fillColor, borderRadius: TRACK_H / 2,
          transition: "width 200ms ease, background 200ms ease",
        }} />
      </div>

      {/* Tick + label · mínimo */}
      <div style={tickStyle(minPct)} title={`Estoque mínimo: ${reorder} ${unit}`} />
      <span style={labelStyle(minPct)}>min {reorder}</span>

      {/* Tick + label · máximo */}
      <div style={tickStyle(maxPct)} title={`Estoque máximo: ${max} ${unit}`} />
      <span style={labelStyle(maxPct)}>máx {max}</span>

      {/* Âncora 0 (esquerda) */}
      <span style={{
        position: "absolute", top: TRACK_H + TICK_OVERFLOW + 4, left: 0,
        fontVariantNumeric: "tabular-nums", fontSize: 11.5,
        color: "var(--fg-3)",
      }}>0</span>

      {/* Quando há excedente, mostra "+X acima" no canto direito */}
      {overMax && (
        <span style={{
          position: "absolute", top: TRACK_H + TICK_OVERFLOW + 4, right: 0,
          fontVariantNumeric: "tabular-nums", fontSize: 11.5,
          color: "var(--info)", fontWeight: 500,
        }}>+{Number((qty - max).toFixed(2))} acima</span>
      )}
    </div>
  );
}

// Input de busca · ícone de lupa, botão "x" pra limpar
function StockSearchInput({ value, onChange }) {
  return (
    <div style={{ position: "relative", width: 240 }}>
      <I.Search size={12} style={{
        position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)",
        color: "var(--fg-3)", pointerEvents: "none",
      }} />
      <input
        className="input"
        value={value}
        placeholder="Buscar por nome ou ID…"
        onChange={(e) => onChange(e.target.value)}
        style={{ width: "100%", paddingLeft: 28, paddingRight: value ? 28 : 10, fontSize: 12 }}
      />
      {value && (
        <button type="button" onClick={() => onChange("")}
                title="Limpar busca"
                style={{
                  position: "absolute", right: 6, top: "50%", transform: "translateY(-50%)",
                  background: "transparent", border: "none", padding: 4,
                  color: "var(--fg-3)", cursor: "pointer", display: "grid", placeItems: "center",
                }}>
          <I.X size={11} />
        </button>
      )}
    </div>
  );
}

// Filtro de categorias · popover com checkboxes (multi-seleção)
function CategoryFilter({ allCats, selected, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const toggle = (c) => {
    onChange(selected.includes(c) ? selected.filter((x) => x !== c) : [...selected, c]);
  };
  const allOn = selected.length === 0; // vazio = todas
  const label = allOn ? "Todas as categorias"
              : selected.length === 1 ? selected[0]
              : `${selected.length} categorias`;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className="btn" data-size="sm" onClick={() => setOpen((o) => !o)}>
        <I.Filter size={12} />{label}
        <I.Chevron size={10} style={{ marginLeft: 2 }} />
      </button>
      {open && (
        <div style={{
          position: "absolute", top: "calc(100% + 4px)", right: 0,
          background: "var(--bg-2)", border: "1px solid var(--line-strong)",
          borderRadius: 8, padding: 6, zIndex: 50,
          minWidth: 240, maxHeight: 320, overflow: "auto",
          boxShadow: "0 8px 24px -8px rgba(0,0,0,0.5)",
        }}>
          <div style={{
            display: "flex", alignItems: "center", gap: 6,
            padding: "4px 6px 8px",
            borderBottom: "1px solid var(--line-soft)", marginBottom: 6,
          }}>
            <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", flex: 1 }}>
              Categorias · {selected.length}/{allCats.length}
            </span>
            <button className="btn" data-variant="ghost" data-size="sm" onClick={() => onChange([])}>
              Todas
            </button>
            <button className="btn" data-variant="ghost" data-size="sm" onClick={() => onChange(allCats)}>
              Inverter
            </button>
          </div>
          {allCats.map((c) => {
            const on = selected.includes(c);
            return (
              <button key={c} type="button" onClick={() => toggle(c)} style={{
                display: "flex", alignItems: "center", gap: 8,
                width: "100%", textAlign: "left",
                padding: "6px 8px", borderRadius: 6, border: "none",
                background: on ? "var(--accent-soft)" : "transparent",
                color: on ? "var(--fg-0)" : "var(--fg-1)",
                fontSize: 12, cursor: "pointer",
              }}>
                <span style={{
                  width: 14, height: 14, borderRadius: 6, flexShrink: 0,
                  background: on ? "var(--accent-bright)" : "transparent",
                  border: `1px solid ${on ? "var(--accent-bright)" : "var(--line-strong)"}`,
                  display: "grid", placeItems: "center",
                }}>
                  {on && <I.Check size={10} style={{ color: "var(--accent-fg)" }} />}
                </span>
                {c}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Sub-tab das vistas do Estoque (Insumos / Inventário / etc).
// `tone="crit"` mantém a cor padrão do texto mas pinta o underline em vermelho
// — sinaliza Desperdícios como área operacional de atenção sem destoar do menu.
function StockSubTab({ active, onClick, tone, children }) {
  const isCrit = tone === "crit";
  return (
    <button type="button" onClick={onClick} style={{
      background: "transparent", border: "none", fontFamily: "inherit",
      padding: "10px 0 12px", fontSize: 13.5,
      color: active ? "var(--fg-0)" : "var(--fg-2)",
      fontWeight: active ? 600 : 500,
      letterSpacing: "-0.005em",
      borderBottom: `2px solid ${active ? (isCrit ? "var(--crit)" : "var(--accent-bright)") : "transparent"}`,
      marginBottom: -1, display: "inline-flex", alignItems: "center",
      cursor: "pointer",
    }}>{children}</button>
  );
}

// ============= Redesign 2026-12 · situação, cartões, lista e modais =============
// Usados no desktop (Stock) e no celular (MobileStock lê via window).

// Formatadores do stock-alerts.jsx (outro módulo) · leitura lazy do window.
const skNum = (v, d) => window.skNum(v, d);
const skBRL = (v) => window.skBRL(v);

// Situação do insumo · ordem (r) = prioridade na lista.
const SK_ST = {
  crit: { l: "Zerado",           fg: "var(--crit)", bg: "var(--crit-soft)", fill: "var(--crit)",          r: 0 },
  neg:  { l: "Saldo negativo",   fg: "var(--crit)", bg: "var(--crit-soft)", fill: "var(--crit)",          r: 1 },
  warn: { l: "Abaixo do mínimo", fg: "var(--warn)", bg: "var(--warn-soft)", fill: "var(--warn)",          r: 2 },
  none: { l: "Sem mín/máx",      fg: "var(--fg-3)", bg: "var(--bg-3)",      fill: "var(--fg-4)",          r: 3 },
  info: { l: "Acima do máximo",  fg: "var(--info)", bg: "var(--info-soft)", fill: "var(--info)",          r: 4 },
  ok:   { l: "Em dia",           fg: "var(--ok)",   bg: "var(--ok-soft)",   fill: "var(--accent-bright)", r: 5 },
  idle: { l: "Parado",           fg: "var(--fg-3)", bg: "var(--bg-3)",      fill: "var(--fg-4)",          r: 6 },
};
const SK_LEGEND_LABEL = { ok: "Em dia", info: "Acima do máximo", warn: "Abaixo do mínimo", zero: "Zerado ou negativo", none: "Sem mín/máx", idle: "Parado" };

// Consumo e compras por insumo a partir das movimentações (janela de 30 dias).
function skStockActivity(movements) {
  const act = {};
  for (const m of movements || []) {
    if (!m.itemId) continue;
    const a = act[m.itemId] || (act[m.itemId] = { out30: 0, costs: [] });
    if (m.kind === "out") a.out30 += Math.abs(Number(m.delta) || 0);
    else if (m.kind === "in" && m.unitCost > 0 && m.delta > 0) a.costs.push({ at: m.at, cost: m.unitCost });
  }
  for (const a of Object.values(act)) {
    a.costs.sort((x, y) => (x.at < y.at ? 1 : -1));
    a.prevCost = a.costs.length > 1 ? a.costs[1].cost : null;
  }
  return act;
}

function skStockDecorate(it, act) {
  const a = act ? act[it.id] : null;
  const qty = Number(it.qty) || 0;
  const min = Number(it.reorder) || 0;
  const max = it.max != null && Number(it.max) > 0 ? Number(it.max) : null;
  const hasMm = min > 0 || max != null;
  const daily = a ? a.out30 / 30 : 0;
  // act null = consumo ainda não carregado: não marca como parado.
  const known = act != null;
  const idle = known && qty <= 0 && !(daily > 0);
  const st = idle ? "idle"
    : qty < 0 ? "neg"
    : qty === 0 ? "crit"
    : !hasMm ? "none"
    : (min > 0 && qty < min) ? "warn"
    : (max != null && qty > max) ? "info"
    : "ok";
  const days = qty > 0 ? (daily > 0 ? qty / daily : Infinity) : 0;
  const rd = Math.round(days);
  const cov = st === "idle" ? "Parado"
    : qty <= 0 ? "Sem saldo"
    : !known ? "—"
    : daily <= 0 ? "Sem consumo"
    : days < 1 ? "menos de 1 dia"
    : `~${rd} ${rd === 1 ? "dia" : "dias"}`;
  const covFg = st === "idle" ? "var(--fg-3)"
    : qty <= 0 ? "var(--crit)"
    : daily > 0 && days < 2 ? "var(--warn)"
    : daily <= 0 ? "var(--fg-3)" : "var(--fg-0)";
  const covSub = !known ? ""
    : st === "idle" ? "sem saída em 30 dias"
    : daily > 0 ? `${skNum(daily)} ${it.unit}/dia` : "sem saída em 30 dias";
  const prevCost = a?.prevCost ?? null;
  const delta = prevCost ? ((Number(it.cost) - prevCost) / prevCost) * 100 : null;
  const target = max != null ? max : min;
  const repoQty = (st === "crit" || st === "warn") && target > 0 ? Math.max(0, target - Math.max(0, qty)) : 0;
  return {
    ...it, st, meta: SK_ST[st], daily, days, cov, covFg, covSub, prevCost, delta, hasMm,
    min: min > 0 ? min : null, maxQ: max,
    value: Math.max(0, qty) * (Number(it.cost) || 0), repoQty,
  };
}

// Variação do custo vs a compra anterior (texto + cor).
function skCostDelta(r) {
  if (r.delta == null) return { txt: "", fg: "var(--fg-3)" };
  if (Math.abs(r.delta) < 0.05) return { txt: "sem variação", fg: "var(--fg-3)" };
  const s = `${r.delta > 0 ? "+" : "−"}${Math.abs(r.delta).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% vs anterior`;
  return { txt: s, fg: r.delta > 0 ? "var(--warn)" : "var(--ok)" };
}

// Barra de nível: faixa abaixo do mín (âmbar claro), acima do máx (azul claro),
// marcadores de mín e máx e o saldo preenchido na cor da situação.
function SkLevelBar({ r, width = 150, height = 8, labels = false }) {
  const min = r.min, max = r.maxQ;
  const qty = Math.max(0, Number(r.qty) || 0);
  const scale = max != null ? Math.max(max * 1.2, qty) : Math.max((min || 1) * 2, qty, 1);
  const pct = (v) => `${Math.max(0, Math.min(100, (v / scale) * 100)).toFixed(1)}%`;
  const aria = `Saldo ${skNum(qty)} ${r.unit}${min ? `, mínimo ${skNum(min)}` : ""}${max != null ? `, máximo ${skNum(max)}` : ""}`;
  return (
    <div role="img" aria-label={aria} style={{ position: "relative", width, paddingBottom: labels ? 22 : 0, paddingTop: labels ? 4 : 0 }}>
      <div style={{ position: "relative", height, borderRadius: height / 2, background: "var(--bg-3)", overflow: "hidden" }}>
        {min ? <span style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: pct(min), background: "var(--warn-soft)" }} /> : null}
        {max != null && <span style={{ position: "absolute", top: 0, bottom: 0, left: pct(max), right: 0, background: "var(--info-soft)" }} />}
        <span style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: pct(qty), background: r.meta.fill, borderRadius: height / 2 }} />
        {!labels && min ? <span style={{ position: "absolute", top: 0, bottom: 0, left: pct(min), width: 2, background: "var(--fg-3)" }} /> : null}
        {!labels && max != null && <span style={{ position: "absolute", top: 0, bottom: 0, left: pct(max), width: 2, background: "var(--fg-3)" }} />}
      </div>
      {labels && (
        <>
          {min ? <span style={{ position: "absolute", top: 0, height: height + 8, left: pct(min), transform: "translateX(-50%)", width: 2, borderRadius: 1, background: "var(--fg-2)" }} /> : null}
          {max != null && <span style={{ position: "absolute", top: 0, height: height + 8, left: pct(max), transform: "translateX(-50%)", width: 2, borderRadius: 1, background: "var(--fg-2)" }} />}
          <span className="tnum" style={{ position: "absolute", top: height + 10, left: 0, fontSize: 11.5, color: "var(--fg-3)" }}>0</span>
          {min ? <span className="tnum" style={{ position: "absolute", top: height + 10, left: pct(min), transform: "translateX(-50%)", fontSize: 11.5, color: "var(--fg-2)", whiteSpace: "nowrap" }}>mín {skNum(min)}</span> : null}
          {max != null && <span className="tnum" style={{ position: "absolute", top: height + 10, left: pct(max), transform: "translateX(-50%)", fontSize: 11.5, color: "var(--fg-2)", whiteSpace: "nowrap" }}>máx {skNum(max)}</span>}
        </>
      )}
    </div>
  );
}

function SkPill({ meta, h = 22 }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", height: h, padding: "0 9px", borderRadius: 999, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", background: meta.bg, color: meta.fg }}>{meta.l}</span>
  );
}

// Segmentado do stock-alerts.jsx (lido lazy do window).
function SkSegLazy(props) {
  const Seg = window.SkSeg;
  return Seg ? <Seg {...props} /> : null;
}

function SkSortTh({ id, sort, setSort, children }) {
  const on = sort === id;
  return (
    <button type="button" className="sk-st-th" onClick={() => setSort(id)} style={{
      display: "inline-flex", alignItems: "center", gap: 4, height: 36, border: 0, background: "none", padding: 0,
      fontFamily: "var(--sans)", fontSize: 12, fontWeight: on ? 600 : 500, color: on ? "var(--fg-0)" : "var(--fg-3)", cursor: "pointer",
    }}>
      {children}{on && <I.Chevron size={10} />}
    </button>
  );
}

// Card "Alertas do estoque" · feed datado com abertos/resolvidos/todos.
function StockAlertsCard({ alerts, evTab, setEvTab, onOpen, onRules }) {
  const Feed = window.StockAlertFeed;
  const MarkAll = window.SkMarkAllButton;
  const events = alerts?.events || [];
  const t = window.skAlertTabs ? window.skAlertTabs(events, evTab, setEvTab, "sm") : { list: events, seg: null };
  return (
    <section aria-labelledby="sk-h-alertas" style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", overflow: "hidden", display: "flex", flexDirection: "column", minWidth: 0 }}>
      <div style={{ padding: "14px 16px 10px", display: "flex", alignItems: "center", gap: 10 }}>
        <h2 id="sk-h-alertas" style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>Alertas do estoque</h2>
        {alerts?.unreadCount > 0 && (
          <span className="tnum" style={{ display: "inline-flex", alignItems: "center", height: 22, padding: "0 9px", borderRadius: 999, background: "var(--accent-soft)", color: "var(--accent-bright)", fontSize: 12, fontWeight: 600 }}>
            {alerts.unreadCount} {alerts.unreadCount === 1 ? "novo" : "novos"}
          </span>
        )}
        <span style={{ flex: 1 }} />
        {MarkAll && <MarkAll disabled={!alerts?.unreadCount} />}
        <button type="button" className="sk-ghost" onClick={onRules} aria-label="Regras de alerta" title="Regras de alerta" style={{ width: 30, height: 30, borderRadius: 8, border: 0, background: "transparent", display: "grid", placeItems: "center", color: "var(--fg-2)", cursor: "pointer" }}>
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" }}><path d="M4 7 H14 M18 7 H20 M4 17 H6 M10 17 H20 M16 5 V9 M8 15 V19" /></svg>
        </button>
      </div>
      <div style={{ padding: "0 16px 12px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {t.seg}
        <span style={{ fontSize: 12, color: "var(--fg-3)" }}>Avisa quando um insumo zera, fica abaixo do mínimo ou negativo.</span>
      </div>
      <div style={{ flex: 1, minHeight: 160, maxHeight: 452, overflowY: "auto", borderTop: "1px solid var(--line)" }}>
        {Feed && <Feed events={t.list} onOpen={onOpen} loading={!alerts?.ready}
                       emptyText={evTab === "open" ? "Nenhum alerta aberto." : "Nenhum alerta aqui."} />}
      </div>
    </section>
  );
}

// Card "Estoque hoje" · valor, situação dos insumos (legenda filtra a lista),
// movimento dos últimos 30 dias e último inventário.
function StockTodayCard({ totalValue, count, health, legend, onLegend, flows, onFlow, onValue, lastInventory, onInventory }) {
  const brl = (v) => (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [int, cents] = brl(totalValue).split(",");
  const H = [
    ["ok",   "Em dia",             "var(--ok)"],
    ["info", "Acima do máximo",    "var(--info)"],
    ["warn", "Abaixo do mínimo",   "var(--warn)"],
    ["zero", "Zerado ou negativo", "var(--crit)"],
    ["none", "Sem mín/máx",        "var(--fg-4)"],
    ["idle", "Parado",             "var(--line-strong)"],
  ];
  const maxFlow = Math.max(flows.entradas, flows.saidas, 1);
  const lossPct = flows.saidas > 0 ? (flows.perdas / flows.saidas) * 100 : 0;
  const inv = lastInventory?.at ? new Date(lastInventory.at) : null;
  return (
    <section aria-labelledby="sk-h-hoje" style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", padding: "18px 20px", display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
      <div>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
          <h2 id="sk-h-hoje" style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>Estoque hoje</h2>
          <span style={{ fontSize: 12, color: "var(--fg-3)" }}>custo da última compra</span>
        </div>
        <button type="button" onClick={onValue} title="Ver itens de maior valor" className="tnum" style={{ marginTop: 6, border: 0, background: "none", padding: 0, cursor: "pointer", fontFamily: "var(--sans)", fontSize: 32, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: "var(--fg-0)" }}>
          R$ {int}<span style={{ fontSize: 18, color: "var(--fg-3)" }}>,{cents}</span>
        </button>
      </div>
      <div>
        <div style={{ marginBottom: 8, fontSize: 12.5, color: "var(--fg-3)" }}>Situação dos {count} insumos</div>
        <div role="img" aria-label={H.map(([k, l]) => `${l} ${health[k]}`).join(", ")} style={{ display: "flex", gap: 2, height: 10 }}>
          {H.filter(([k]) => health[k] > 0).map(([k, l, c]) => (
            <span key={k} title={`${l}: ${health[k]}`} style={{ flex: `${health[k]} 0 0`, minWidth: 6, borderRadius: 3, background: c }} />
          ))}
        </div>
        <div style={{ margin: "8px -6px 0", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 8px" }}>
          {H.map(([k, l, c]) => (
            <button key={k} type="button" className="sk-st-leg" onClick={() => onLegend(k)} title="Filtrar a lista" aria-pressed={legend === k}
                    style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 6px", borderRadius: 6, border: 0, fontFamily: "var(--sans)", fontSize: 12.5, color: "var(--fg-2)", textAlign: "left", cursor: "pointer",
                             background: legend === k ? "var(--bg-3)" : "transparent" }}>
              <span style={{ flex: "none", width: 8, height: 8, borderRadius: 2, background: c }} />
              <span style={{ flex: 1 }}>{l}</span>
              <span className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{health[k]}</span>
            </button>
          ))}
        </div>
        <p style={{ margin: "8px 0 0", fontSize: 12, color: "var(--fg-3)", lineHeight: 1.5 }}>
          Parado = zerado e sem consumo há 30 dias ou mais. Não gera alerta. Se saiu do cardápio, arquive.
        </p>
      </div>
      <div style={{ borderTop: "1px solid var(--line)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 9 }}>
        <div style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Movimento · últimos 30 dias</div>
        {[["in", "Entradas", flows.entradas, "var(--ok)"], ["out", "Saídas", flows.saidas, "var(--fg-2)"]].map(([dir, l, v, c]) => (
          <button key={dir} type="button" className="sk-st-leg" onClick={() => onFlow(dir)} title={`Ver ${l.toLowerCase()}`}
                  style={{ display: "grid", gridTemplateColumns: "64px 1fr 110px", alignItems: "center", gap: 10, margin: "0 -6px", padding: "3px 6px", borderRadius: 6, border: 0, background: "transparent", fontFamily: "var(--sans)", fontSize: 12.5, cursor: "pointer", textAlign: "left" }}>
            <span style={{ color: "var(--fg-2)" }}>{l}</span>
            <span style={{ height: 8, background: "var(--bg-3)", borderRadius: 4, overflow: "hidden" }}>
              <span style={{ display: "block", height: "100%", width: `${(v / maxFlow) * 100}%`, background: c, borderRadius: 4 }} />
            </span>
            <span className="tnum" style={{ textAlign: "right", fontWeight: 600, color: "var(--fg-0)" }}>R$ {brl(v)}</span>
          </button>
        ))}
        <div style={{ fontSize: 12.5, color: "var(--fg-2)" }}>
          Perdas <strong className="tnum" style={{ fontWeight: 600, color: flows.perdas > 0 ? "var(--warn)" : "var(--fg-0)" }}>R$ {brl(flows.perdas)}</strong>
          {flows.saidas > 0 && <> · {lossPct.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% das saídas</>}
        </div>
      </div>
      <div style={{ marginTop: "auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 12px", background: "var(--bg-2)", borderRadius: 10, fontSize: 12.5 }}>
        <span style={{ color: "var(--fg-2)" }}>
          {inv ? (
            <>Último inventário <strong className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{String(inv.getDate()).padStart(2, "0")}/{String(inv.getMonth() + 1).padStart(2, "0")}</strong>
              {lastInventory.score != null && lastInventory.score > 0 && <> · precisão <strong className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{lastInventory.score.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</strong></>}
            </>
          ) : "Nenhum inventário finalizado"}
        </span>
        <button type="button" className="sk-link" onClick={onInventory} style={{ flex: "none", border: 0, background: "none", padding: 0, fontFamily: "var(--sans)", fontSize: 12.5, fontWeight: 600, color: "var(--accent-bright)", cursor: "pointer" }}>Iniciar contagem</button>
      </div>
    </section>
  );
}

function StockListRow({ r, fav, selected, onClick }) {
  const d = skCostDelta(r);
  const qtyFg = r.st === "idle" ? "var(--fg-3)" : r.qty <= 0 ? "var(--crit)" : r.st === "ok" ? "var(--fg-0)" : r.meta.fg;
  return (
    <tr className="sk-st-row" onClick={onClick} style={{ borderTop: "1px solid var(--line)", cursor: "pointer", boxShadow: selected ? "inset 3px 0 0 var(--accent-bright)" : "none" }}>
      <td style={{ padding: "10px 16px", minWidth: 240 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13.5, fontWeight: 500, color: "var(--fg-0)" }}>
          {r.name}
          {fav && <I.Star size={11} fill="currentColor" style={{ color: "#e3b341" }} />}
          {r.managedByCentralId && <I.Truck size={11} style={{ color: "var(--info)" }} title="Item da cadeia de suprimentos · mín/máx geridos pela central" />}
        </div>
        <div style={{ marginTop: 1, fontSize: 12, color: "var(--fg-3)" }}>{r.cat}{r.supplier ? ` · ${r.supplier}` : ""}</div>
      </td>
      <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>
        <div className="tnum" style={{ fontSize: 13.5, fontWeight: 600, color: qtyFg }}>
          {skNum(r.qty)} <span style={{ fontWeight: 400, color: "var(--fg-3)" }}>{r.unit}</span>
        </div>
        <div style={{ marginTop: 1, display: "flex", alignItems: "center", gap: 5, fontSize: 12, color: r.meta.fg }}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: r.meta.fg }} />{r.meta.l}
        </div>
      </td>
      <td style={{ padding: "10px 12px", width: 190 }}>
        {r.hasMm ? (
          <>
            <SkLevelBar r={r} />
            <div className="tnum" style={{ marginTop: 5, fontSize: 11.5, color: "var(--fg-3)" }}>
              {r.min ? `mín ${skNum(r.min)}` : "sem mín"} · {r.maxQ != null ? `máx ${skNum(r.maxQ)}` : "sem máx"}
            </div>
          </>
        ) : <span style={{ fontSize: 12, color: "var(--fg-3)" }}>Mín/máx não definido</span>}
      </td>
      <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>
        <div className="tnum" style={{ fontSize: 13, fontWeight: 600, color: r.covFg }}>{r.cov}</div>
        <div className="tnum" style={{ marginTop: 1, fontSize: 12, color: "var(--fg-3)" }}>{r.covSub}</div>
      </td>
      <td style={{ padding: "10px 12px", whiteSpace: "nowrap" }}>
        <div className="tnum" style={{ color: "var(--fg-0)" }}>{skBRL(r.cost)}/{r.unit}</div>
        {d.txt && <div className="tnum" style={{ marginTop: 1, fontSize: 12, color: d.fg }}>{d.txt}</div>}
      </td>
      <td className="tnum" style={{ padding: "10px 12px", textAlign: "right", whiteSpace: "nowrap", fontWeight: 500, color: "var(--fg-0)" }}>{skBRL(r.value)}</td>
      <td style={{ padding: "10px 16px 10px 0", textAlign: "right", color: "var(--fg-4)" }}><I.ChevronR size={14} /></td>
    </tr>
  );
}

// Lista de reposição · zerados e abaixo do mínimo (sem os parados), agrupados
// por fornecedor, com sugestão de repor até o máximo.
function StockRepoModal({ rows, onClose }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const Modal = window.Modal;
  const groups = useMemo(() => {
    const by = {};
    for (const r of rows) (by[r.supplier || "Sem fornecedor"] = by[r.supplier || "Sem fornecedor"] || []).push(r);
    return Object.entries(by).map(([sup, its]) => ({
      sup, its: its.sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
      sub: its.reduce((t, r) => t + r.repoQty * (Number(r.cost) || 0), 0),
    })).sort((a, b) => b.sub - a.sub);
  }, [rows]);
  const total = groups.reduce((t, g) => t + g.sub, 0);
  const text = groups.map((g) => `${g.sup}\n${g.its.map((r) => `  ${r.name}: ${skNum(r.repoQty)} ${r.unit}`).join("\n")}`).join("\n\n");
  const copy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      window.showToast(`Não foi possível copiar: ${e.message}`, { tone: "crit", ttl: 4000 });
    } finally {
      setBusy(false);
    }
  };
  const print = () => {
    const w = window.open("", "_blank", "width=720,height=900");
    if (!w) { window.showToast("Libere pop-ups para imprimir", { tone: "warn" }); return; }
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Lista de reposição</title>
      <style>body{font-family:system-ui,sans-serif;font-size:13px;margin:24px;color:#16181b}h1{font-size:18px}h2{font-size:14px;margin:18px 0 6px}
      table{width:100%;border-collapse:collapse}td{padding:5px 0;border-top:1px solid #ddd}td.n{text-align:right;font-variant-numeric:tabular-nums}</style></head><body>
      <h1>Lista de reposição</h1><p>Total estimado: ${esc(skBRL(total))}</p>
      ${groups.map((g) => `<h2>${esc(g.sup)} · ${esc(skBRL(g.sub))}</h2><table>${g.its.map((r) => `<tr><td>${esc(r.name)}</td><td class="n">${esc(skNum(r.repoQty))} ${esc(r.unit)}</td><td class="n">${esc(skBRL(r.repoQty * r.cost))}</td></tr>`).join("")}</table>`).join("")}
      </body></html>`);
    w.document.close();
    w.focus();
    w.print();
  };
  return (
    <Modal title="Lista de reposição" width={640} onClose={onClose}
           subtitle={`${rows.length} ${rows.length === 1 ? "insumo zerado ou abaixo do mínimo" : "insumos zerados ou abaixo do mínimo"}, sem os parados · sugestão: repor até o máximo`}
           footer={
             <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end", gap: 8, width: "100%" }}>
               <span style={{ flex: "1 1 140px", display: "flex", flexDirection: "column", lineHeight: 1.3 }}>
                 <span style={{ fontSize: 12, color: "var(--fg-3)" }}>Total estimado</span>
                 <span className="tnum" style={{ fontSize: 16, fontWeight: 600, color: "var(--fg-0)" }}>{skBRL(total)}</span>
               </span>
               <button type="button" className="btn" onClick={onClose}>Fechar</button>
               <button type="button" className="btn" onClick={print} disabled={rows.length === 0}>Imprimir</button>
               <button type="button" className="btn" data-variant="primary" onClick={copy} disabled={busy || rows.length === 0}>
                 {busy ? "Carregando…" : copied ? "Copiado" : "Copiar lista"}
               </button>
             </div>
           }>
      <div style={{ marginTop: -8 }}>
        {groups.length === 0 && <p style={{ margin: 0, padding: "28px 0", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>Nada para repor agora.</p>}
        {groups.map((g) => (
          <div key={g.sup} style={{ paddingTop: 12 }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, paddingBottom: 6, fontSize: 12.5 }}>
              <span style={{ fontWeight: 600, color: "var(--fg-0)" }}>{g.sup}</span>
              <span className="tnum" style={{ color: "var(--fg-3)" }}>{skBRL(g.sub)} · {g.its.length} {g.its.length === 1 ? "item" : "itens"}</span>
            </div>
            {g.its.map((r) => (
              <div key={r.id} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 12, alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--line-soft)", fontSize: 13 }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: "block", fontWeight: 500, color: "var(--fg-0)" }}>{r.name}</span>
                  <span className="tnum" style={{ display: "block", fontSize: 12, color: r.qty <= 0 ? "var(--crit)" : "var(--fg-3)" }}>
                    tem {skNum(r.qty)}{r.min ? ` · mín ${skNum(r.min)}` : ""}{r.maxQ != null ? ` · máx ${skNum(r.maxQ)}` : ""} {r.unit}
                  </span>
                </span>
                <span className="tnum" style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  <span style={{ display: "block", fontWeight: 600, color: "var(--fg-0)" }}>{skNum(r.repoQty)} {r.unit}</span>
                  <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{skBRL(r.repoQty * r.cost)}</span>
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// Ajustar saldo · grava a diferença como movimento 'adjust'.
function StockAdjustModal({ item, onClose, onSave }) {
  const [counted, setCounted] = useState(String(item.qty ?? ""));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const Modal = window.Modal;
  const parse = (raw) => {
    const s = String(raw ?? "").trim();
    if (!s) return NaN;
    const lastSep = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
    const norm = lastSep < 0 ? s : s.slice(0, lastSep).replace(/[.,]/g, "") + "." + s.slice(lastSep + 1);
    return Number(norm);
  };
  const n = parse(counted);
  const valid = Number.isFinite(n);
  const delta = valid ? n - (Number(item.qty) || 0) : 0;
  const save = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try { await onSave(n, reason.trim()); } finally { setSaving(false); }
  };
  return (
    <Modal title="Ajustar saldo" subtitle={`${item.name} · hoje ${skNum(item.qty)} ${item.unit}`} width={440}
           onClose={saving ? undefined : onClose}
           footer={
             <>
               <button type="button" className="btn" onClick={onClose} disabled={saving}>Cancelar</button>
               <button type="button" className="btn" data-variant="primary" onClick={save} disabled={saving || !valid || Math.abs(delta) < 1e-9}>
                 {saving ? "Carregando…" : "Salvar ajuste"}
               </button>
             </>
           }>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5, color: "var(--fg-2)" }}>
          Saldo contado ({item.unit})
          <input className="input" inputMode="decimal" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} />
        </label>
        <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12.5, color: "var(--fg-2)" }}>
          Motivo (opcional)
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: contagem do turno da noite" />
        </label>
        {valid && Math.abs(delta) >= 1e-9 && (
          <div className="tnum" style={{ fontSize: 12.5, color: delta < 0 ? "var(--crit)" : "var(--ok)" }}>
            Diferença: {delta > 0 ? "+" : "−"}{skNum(Math.abs(delta))} {item.unit}. Fica registrada como ajuste no histórico.
          </div>
        )}
      </div>
    </Modal>
  );
}

// ============= Categorias (sub-aba do Estoque) =============
function CategoriesView({
  categories, dbCategories = [], items, isDb,
  onCreate, onRename, onUpdateFlags, onSetAutoMinMax, onDelete,
}) {
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState(null); // { name } — abre modal

  const counts = useMemo(() => {
    const m = {};
    items.forEach((it) => { m[it.cat] = (m[it.cat] || 0) + 1; });
    return m;
  }, [items]);

  const dbCatByName = useMemo(() => {
    const m = new Map();
    (dbCategories || []).forEach((c) => m.set(c.name, c));
    return m;
  }, [dbCategories]);

  const submitNew = () => {
    const v = newName.trim();
    if (!v) return;
    if (categories.includes(v)) {
      window.showToast(`Categoria "${v}" já existe`, { tone: "warn" });
      return;
    }
    onCreate(v);
    setNewName("");
  };

  const editingDbCat = editing ? dbCatByName.get(editing.name) : null;

  return (
    <div className="card">
      <div className="card-header">
        <h3 className="card-title">Categorias</h3>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input className="input" value={newName}
                 placeholder="Nome da nova categoria"
                 onChange={(e) => setNewName(e.target.value)}
                 onKeyDown={(e) => { if (e.key === "Enter") submitNew(); }}
                 style={{ width: 240 }} />
          <button className="btn" data-variant="primary" data-size="sm"
                  onClick={submitNew} disabled={!newName.trim()}>
            <I.Plus size={13} />Nova categoria
          </button>
        </div>
      </div>
      <table className="table">
        <thead>
          <tr>
            <th>Categoria</th>
            <th className="num">Itens</th>
            <th style={{ textAlign: "center" }}>Alertas</th>
            <th style={{ textAlign: "center" }}>Min/Máx auto</th>
            <th style={{ textAlign: "center" }}>Lista compras</th>
            <th style={{ textAlign: "center" }}>Inventário</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {categories.length === 0 ? (
            <tr><td colSpan={7} className="dim" style={{ textAlign: "center", padding: 24 }}>
              Nenhuma categoria cadastrada
            </td></tr>
          ) : categories.map((c) => {
            const count = counts[c] || 0;
            const canDelete = count === 0;
            const dbCat = dbCatByName.get(c);
            const flag = (key, def) => dbCat ? (dbCat[key] !== false && (def || dbCat[key] === true)) : def;
            const alertsOn = dbCat ? dbCat.alerts_enabled !== false : true;
            const autoMmOn = dbCat ? dbCat.auto_min_max_enabled === true : false;
            const autoSpOn = dbCat ? dbCat.auto_shopping_enabled !== false : true;
            const invOn    = dbCat ? dbCat.inventory_enabled !== false : true;
            return (
              <tr key={c}>
                <td className="row-strong">{c}</td>
                <td className="num">{count}</td>
                <td style={{ textAlign: "center" }}><CategoryFlagBadge on={alertsOn} /></td>
                <td style={{ textAlign: "center" }}><CategoryFlagBadge on={autoMmOn} /></td>
                <td style={{ textAlign: "center" }}><CategoryFlagBadge on={autoSpOn} /></td>
                <td style={{ textAlign: "center" }}><CategoryFlagBadge on={invOn} /></td>
                <td style={{ width: 1, whiteSpace: "nowrap" }}>
                  <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                    <button className="btn" data-variant="ghost" data-size="sm"
                            onClick={() => setEditing({ name: c })}
                            title="Editar categoria · nome, alertas, min/máx auto, lista de compras">
                      <I.Edit size={11} />Editar categoria
                    </button>
                    <button className="btn" data-variant="ghost" data-size="sm"
                            onClick={() => onDelete(c)}
                            disabled={!canDelete}
                            title={canDelete
                              ? "Excluir categoria"
                              : `Migre os ${count} insumo${count === 1 ? "" : "s"} antes de excluir`}
                            style={{ color: canDelete ? "var(--crit)" : "var(--fg-3)" }}>
                      <I.Trash size={11} />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {editing && (
        <EditCategoryModal
          name={editing.name}
          dbCat={editingDbCat}
          itemCount={counts[editing.name] || 0}
          isDb={isDb}
          allCats={categories}
          onClose={() => setEditing(null)}
          onRename={onRename}
          onUpdateFlags={onUpdateFlags}
          onSetAutoMinMax={onSetAutoMinMax}
        />
      )}
    </div>
  );
}

// Badge minimalista "Ligado / Desligado" pra coluna da tabela
function CategoryFlagBadge({ on }) {
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 5,
      padding: "2px 8px", borderRadius: 99,
      background: on ? "var(--ok-soft)" : "var(--bg-2)",
      border: `1px solid ${on ? "var(--ok-line)" : "var(--line)"}`,
      color: on ? "var(--ok)" : "var(--fg-3)",
      fontVariantNumeric: "tabular-nums", fontSize: 11.5,
      
    }}>
      <span style={{
        width: 5, height: 5, borderRadius: 50,
        background: on ? "var(--ok)" : "var(--fg-3)",
      }} />
      {on ? "Ligado" : "Desligado"}
    </span>
  );
}

// Modal de edição completa da categoria · nome + 3 toggles de comportamento.
// Toggles só ficam disponíveis quando a categoria já existe no DB (precisa de ID
// pra persistir). Em modo MOCK ficam desabilitados com tooltip explicando.
function EditCategoryModal({
  name, dbCat, itemCount, isDb, allCats,
  onClose, onRename, onUpdateFlags, onSetAutoMinMax,
}) {
  const [draftName,  setDraftName]  = useState(name);
  const [alerts,     setAlerts]     = useState(dbCat?.alerts_enabled        !== false);
  const [autoMinMax, setAutoMinMax] = useState(dbCat?.auto_min_max_enabled  === true);
  const [autoShop,   setAutoShop]   = useState(dbCat?.auto_shopping_enabled !== false);
  const [inventory,  setInventory]  = useState(dbCat?.inventory_enabled     !== false);
  const [saving,     setSaving]     = useState(false);

  const flagsAvailable = isDb && !!dbCat?.id;
  const nameTrim = draftName.trim();
  const nameChanged = nameTrim !== name && nameTrim.length > 0;
  const willMerge   = nameChanged && allCats.includes(nameTrim);

  const initialAlerts     = dbCat?.alerts_enabled        !== false;
  const initialAutoMm     = dbCat?.auto_min_max_enabled  === true;
  const initialAutoShop   = dbCat?.auto_shopping_enabled !== false;
  const initialInventory  = dbCat?.inventory_enabled     !== false;
  const flagsChanged = flagsAvailable && (
    alerts    !== initialAlerts   ||
    autoMinMax !== initialAutoMm  ||
    autoShop  !== initialAutoShop ||
    inventory !== initialInventory
  );
  const canSave = !saving && (nameChanged || flagsChanged);

  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      // 1. Rename · só se mudou nome (faz isso primeiro porque os updates posteriores
      //    usam o nome novo)
      if (nameChanged) {
        await onRename(name, nameTrim);
      }
      const targetName = nameChanged ? nameTrim : name;

      // 2. Flags simples · alerts + auto_shopping + inventory vão num único UPDATE
      if (flagsAvailable && (alerts !== initialAlerts || autoShop !== initialAutoShop || inventory !== initialInventory)) {
        const ok = await onUpdateFlags(targetName, {
          alerts_enabled: alerts,
          auto_shopping_enabled: autoShop,
          inventory_enabled: inventory,
        });
        if (!ok) return;
      }
      // 3. Auto min/max · RPC à parte (cascateia em todos os items)
      if (flagsAvailable && autoMinMax !== initialAutoMm) {
        const ok = await onSetAutoMinMax(targetName, autoMinMax);
        if (!ok) return;
      }
      window.showToast(`Categoria "${targetName}" atualizada`, { tone: "ok" });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Editar categoria"
      subtitle={`${itemCount} ${itemCount === 1 ? "insumo" : "insumos"} nesta categoria`}
      onClose={saving ? undefined : onClose}
      width={560}
      footer={
        <>
          <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
          <button className="btn" data-variant="primary" data-size="sm"
                  onClick={submit} disabled={!canSave}>
            {saving ? "Salvando…" : "Salvar alterações"}
          </button>
        </>
      }
    >
      <FormRow label="Nome da categoria" hint={willMerge
        ? `⚠ "${nameTrim}" já existe — os insumos serão mesclados nessa categoria`
        : "Renomeia a categoria e move os insumos atrelados"}>
        <input className="input" autoFocus value={draftName}
               onChange={(e) => setDraftName(e.target.value)} />
      </FormRow>

      <div style={{ marginTop: 18 }}>
        <div className="h-eyebrow" style={{ marginBottom: 8 }}>Comportamentos</div>

        {!flagsAvailable && (
          <div style={{
            padding: "8px 12px", marginBottom: 10,
            background: "var(--warn-soft)", border: "1px solid var(--warn-line)",
            borderRadius: 8, fontSize: 11.5, color: "var(--fg-1)",
          }}>
            Os toggles abaixo só ficam disponíveis quando a categoria está sincronizada com o Supabase.
            {!isDb && " Conecte ao banco pra ajustar."}
          </div>
        )}

        <CategoryToggleRow
          on={alerts}
          disabled={!flagsAvailable || saving}
          onChange={setAlerts}
          title="Alertas de estoque"
          desc="Quando desligado, os insumos desta categoria NÃO aparecem nos alertas de ruptura, baixo ou acima do máximo (na barra de KPIs do Estoque e no card Alertas consolidados do Dashboard)."
        />
        <CategoryToggleRow
          on={autoMinMax}
          disabled={!flagsAvailable || saving}
          onChange={setAutoMinMax}
          title="Estoque mín/máx automático"
          desc={`Ao ligar, todos os ${itemCount} ${itemCount === 1 ? "item" : "itens"} desta categoria passam a recalcular mínimo e máximo sozinhos com base no consumo médio. Ao desligar, o cálculo automático é removido (os valores atuais ficam).`}
          warnOnEnable={autoMinMax !== initialAutoMm && autoMinMax === true && itemCount > 0}
          warnText={`Vai marcar ${itemCount} ${itemCount === 1 ? "item" : "itens"} como auto · trigger recalcula min/max imediatamente.`}
        />
        <CategoryToggleRow
          on={autoShop}
          disabled={!flagsAvailable || saving}
          onChange={setAutoShop}
          title="Entrar nas listas de compras automáticas"
          desc="Quando desligado, insumos desta categoria não entram na sugestão automática de lista de compras (mesmo abaixo do mínimo). Útil pra itens sazonais ou comprados sob demanda."
        />
        <CategoryToggleRow
          on={inventory}
          disabled={!flagsAvailable || saving}
          onChange={setInventory}
          title="Participar do inventário"
          desc="Quando desligado, esta categoria não aparece na seleção de categorias ao criar um novo inventário. Os itens continuam no estoque normalmente — apenas são excluídos do escopo padrão de contagem."
        />
      </div>
    </Modal>
  );
}

// Linha de toggle estilo "settings" — rótulo + descrição + switch à direita.
function CategoryToggleRow({ on, disabled, onChange, title, desc, warnOnEnable, warnText }) {
  return (
    <label style={{
      display: "grid", gridTemplateColumns: "1fr auto", gap: 12,
      padding: "12px 14px", marginBottom: 8,
      background: on ? "var(--ok-soft)" : "var(--bg-2)",
      border: `1px solid ${on ? "var(--ok-line)" : "var(--line)"}`,
      borderRadius: 6, cursor: disabled ? "not-allowed" : "pointer",
      opacity: disabled ? 0.55 : 1,
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--fg-0)", marginBottom: 4 }}>{title}</div>
        <div style={{ fontSize: 11.5, color: "var(--fg-2)", lineHeight: 1.45 }}>{desc}</div>
        {warnOnEnable && warnText && (
          <div style={{
            marginTop: 8, padding: "6px 10px",
            background: "var(--warn-soft)", border: "1px solid var(--warn-line)",
            borderRadius: 8, fontSize: 11, color: "var(--warn)",
          }}>⚠ {warnText}</div>
        )}
      </div>
      <CategorySwitch on={on} disabled={disabled} onChange={onChange} />
    </label>
  );
}

// Switch pequeno (track + thumb) — usa o checkbox visualmente escondido pra acessibilidade.
function CategorySwitch({ on, disabled, onChange }) {
  return (
    <span style={{
      position: "relative", display: "inline-block",
      width: 38, height: 22, flexShrink: 0,
      alignSelf: "center",
    }}>
      <input type="checkbox" checked={on} disabled={disabled}
             onChange={(e) => !disabled && onChange(e.target.checked)}
             style={{ position: "absolute", inset: 0, opacity: 0, margin: 0, cursor: disabled ? "not-allowed" : "pointer" }} />
      <span style={{
        position: "absolute", inset: 0, borderRadius: 999,
        background: on ? "var(--ok)" : "var(--bg-3)",
        border: `1px solid ${on ? "var(--ok-line)" : "var(--line)"}`,
        transition: "background 140ms",
      }} />
      <span style={{
        position: "absolute", top: 3, left: on ? 18 : 3,
        width: 14, height: 14, borderRadius: 50,
        background: "var(--fg-0)", boxShadow: "0 1px 2px rgba(0,0,0,0.4)",
        transition: "left 140ms",
      }} />
    </span>
  );
}

// ============= Fornecedores (sub-aba do Estoque) =============
function SuppliersView() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [suppliers, setSuppliers] = useState(MOCK.SHOPPING.map((s) => ({
    sup: s.sup, contact: s.contact, lead: s.lead, itemsCount: s.items.length,
  })));
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource]     = useState("mock");
  const [editing, setEditing]   = useState(null);
  const [busy, setBusy]         = useState(false);

  useEffect(() => {
    if (!dbStatus.isOnline) return;
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        if (cancelled) return;
        const tid = ctx?.tenant?.id;
        setTenantId(tid || null);
        if (!tid) return;
        const { data, source: src, error } = await dbListSuppliers(tid);
        if (cancelled) return;
        if (error) { console.warn("dbListSuppliers erro:", error); return; }
        if (data && src === "db") {
          setSuppliers(data.map((s) => ({
            id: s.id, sup: s.name, legalName: s.legal_name, cnpj: s.cnpj,
            contact: s.contact_value || "—",
            contactChannel: s.contact_channel,
            lead: s.lead_time_hours ? `${s.lead_time_hours}h` : "—",
            leadHours: s.lead_time_hours,
            itemsCount: 0,
          })));
          setSource("db");
        }
      } catch (e) {
        console.error("Falha ao carregar fornecedores:", e);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline]);

  const save = async (s) => {
    setBusy(true);
    try {
      if (source === "db" && tenantId) {
        const leadH = parseInt(String(s.lead).replace(/[^0-9]/g, ""), 10) || null;
        const channel = s.contact?.match(/whats|wpp/i) ? "whatsapp"
                      : s.contact?.includes("@")       ? "email"
                      : null;
        if (editing?.id) {
          const { data, error } = await dbUpdateSupplier(editing.id, {
            name: s.sup, contact_value: s.contact || null, lead_time_hours: leadH, contact_channel: channel,
          });
          if (error) throw error;
          setSuppliers(suppliers.map((x) => x.id === editing.id ? {
            ...x, sup: data.name, contact: data.contact_value || "—", lead: data.lead_time_hours ? `${data.lead_time_hours}h` : "—",
          } : x));
          window.showToast(`${s.sup} atualizado no Supabase`, { tone: "ok" });
        } else {
          const { data, error } = await dbInsertSupplier(tenantId, {
            name: s.sup, contact_value: s.contact || null, lead_time_hours: leadH, contact_channel: channel,
          });
          if (error) throw error;
          if (!data) throw new Error("Insert retornou vazio (verifique RLS ou service worker)");
          setSuppliers([...suppliers, {
            id: data.id, sup: data.name, contact: data.contact_value || "—",
            lead: data.lead_time_hours ? `${data.lead_time_hours}h` : "—",
            itemsCount: 0,
          }]);
          window.showToast(`Fornecedor ${s.sup} cadastrado no Supabase`, { tone: "ok" });
        }
      } else {
        if (editing?.sup) {
          setSuppliers(suppliers.map((x) => x.sup === editing.sup ? { ...x, ...s } : x));
          window.showToast(`${s.sup} atualizado (mock)`, { tone: "warn" });
        } else {
          setSuppliers([...suppliers, { ...s, itemsCount: 0 }]);
          window.showToast(`Fornecedor ${s.sup} cadastrado (mock)`, { tone: "warn" });
        }
      }
      setEditing(null);
    } catch (e) {
      console.error("Falha ao salvar fornecedor:", e);
      window.showToast(`Erro: ${e?.message || e}`, { tone: "crit", ttl: 5000 });
    } finally {
      setBusy(false);
    }
  };

  const deleteCurrent = async () => {
    if (!editing?.id) {
      setEditing(null);
      return;
    }
    setBusy(true);
    try {
      const { error } = await dbDeleteSupplier(editing.id);
      if (error) {
        window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      setSuppliers((prev) => prev.filter((x) => x.id !== editing.id));
      window.showToast(`Fornecedor ${editing.sup} excluído`, { tone: "warn" });
      setEditing(null);
    } finally {
      setBusy(false);
    }
  };

  // Calcula quantos insumos cada fornecedor possui
  const [itemsByFornecedor, setItemsByFornecedor] = useState({});
  useEffect(() => {
    if (!tenantId || !dbStatus.isOnline) return;
    let cancelled = false;
    dbListStockItems(tenantId).then(({ data }) => {
      if (cancelled || !data) return;
      const counts = {};
      for (const it of data) {
        const sid = it.supplierId;
        if (sid) counts[sid] = (counts[sid] || 0) + 1;
      }
      setItemsByFornecedor(counts);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [tenantId, dbStatus.isOnline, suppliers.length]);

  return (
    <div className="card">
      <div className="card-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <h3 className="card-title">Fornecedores</h3>
        </div>
        <button className="btn" data-variant="primary" data-size="sm" onClick={() => setEditing({})}>
          <I.Plus size={13} />Novo fornecedor
        </button>
      </div>
      <table className="table">
        <thead>
          <tr><th>Fornecedor</th><th>Contato</th><th>Lead time</th><th className="num">Itens</th><th /></tr>
        </thead>
        <tbody>
          {suppliers.length === 0 ? (
            <tr><td colSpan={5} className="dim" style={{ textAlign: "center", padding: 24 }}>
              Nenhum fornecedor cadastrado
            </td></tr>
          ) : suppliers.map((s) => (
            <tr key={s.id || s.sup}>
              <td className="row-strong">{s.sup}</td>
              <td className="dim tnum" style={{ fontSize: 12 }}>{s.contact}</td>
              <td className="dim">{s.lead}</td>
              <td className="num">{s.itemsCount}</td>
              <td><button className="btn" data-variant="ghost" data-size="sm" onClick={() => setEditing(s)}>Editar</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing && <SupplierModal
        initial={editing.sup ? editing : null}
        busy={busy}
        itemsCount={editing?.id ? (itemsByFornecedor[editing.id] || 0) : 0}
        onClose={() => setEditing(null)}
        onSave={save}
        onDelete={editing?.id && source === "db" ? deleteCurrent : null}
      />}
    </div>
  );
}

function SupplierModal({ initial, onClose, onSave, onDelete, itemsCount = 0, busy }) {
  const [sup, setSup]         = useState(initial?.sup || "");
  const [contact, setContact] = useState(initial?.contact || "");
  const [lead, setLead]       = useState(initial?.lead || "24h");
  const [confirming, setConfirming] = useState(false);
  const valid = !!sup.trim();
  const canDelete = !!initial && !!onDelete && itemsCount === 0;
  return (
    <Modal title={initial ? "Editar fornecedor" : "Novo fornecedor"} onClose={onClose}
      footer={<>
        {initial && onDelete && (
          <button className="btn" data-variant="danger" data-size="sm"
                  disabled={!canDelete || busy}
                  onClick={() => setConfirming(true)}
                  title={canDelete ? "Excluir este fornecedor" : `Não é possível excluir: ${itemsCount} insumo(s) vinculado(s)`}
                  style={{ marginRight: "auto" }}>
            <I.Trash size={12} />Excluir fornecedor
          </button>
        )}
        <button className="btn" data-size="sm" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || busy}
                onClick={() => onSave({ sup: sup.trim(), contact: contact.trim(), lead: lead.trim() })}>
          {busy ? "Salvando…" : initial ? "Salvar" : "Cadastrar fornecedor"}
        </button>
      </>}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <FormRow label="Razão / nome fantasia">
          <input className="input" autoFocus value={sup} onChange={(e) => setSup(e.target.value)} />
        </FormRow>
        <FormRow label="Lead time">
          <input className="input tnum" value={lead} onChange={(e) => setLead(e.target.value)} placeholder="24h" />
        </FormRow>
        <FormRow label="Contato" hint="WhatsApp, e-mail, etc. (opcional)">
          <input className="input tnum" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="WhatsApp · 11 9 0000-0000" />
        </FormRow>
      </div>

      {initial && !canDelete && (
        <div style={{ marginTop: 12, padding: "8px 12px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 8, fontSize: 11.5, color: "var(--fg-1)" }}>
          ⚠ Esse fornecedor está vinculado a <strong>{itemsCount}</strong> insumo(s). Para excluir, primeiro remova o vínculo nos insumos do estoque.
        </div>
      )}

      {confirming && (
        <div style={{
          position: "fixed", inset: 0, zIndex: 100, background: "rgba(0,0,0,0.6)",
          display: "grid", placeItems: "center",
        }}>
          <div onClick={(e) => e.stopPropagation()} style={{
            width: 380, background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 8,
            padding: 20,
          }}>
            <h3 style={{ margin: 0, fontSize: 15, color: "var(--fg-0)" }}>Excluir fornecedor?</h3>
            <p style={{ fontSize: 12, color: "var(--fg-2)", marginTop: 8 }}>
              Esta ação não pode ser desfeita. O fornecedor <strong>{initial.sup}</strong> será removido.
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button className="btn" data-size="sm" onClick={() => setConfirming(false)} disabled={busy}>Cancelar</button>
              <button className="btn" data-variant="danger" data-size="sm" disabled={busy}
                      onClick={async () => { await onDelete(); setConfirming(false); }}>
                {busy ? "Excluindo…" : "Excluir"}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ===================== Assistente de Estoque =====================
// Walkthrough item-a-item para preencher campos faltantes (categoria, fornecedor,
// mínimo, máximo). Opção de calcular mínimo automaticamente baseado em consumo 7d.
function StockAssistantModal({ items, categories = [], suppliers: initialSuppliers = [], tenantId, onClose, onSaveItem }) {
  // Carrega fornecedores reais do DB (caso a prop venha vazia ou desatualizada)
  const [suppliers, setSuppliers] = useState(initialSuppliers || []);
  useEffect(() => {
    if (!tenantId || typeof dbListSuppliers !== "function") return;
    let cancelled = false;
    dbListSuppliers(tenantId).then(({ data }) => {
      if (!cancelled && Array.isArray(data) && data.length > 0) setSuppliers(data);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [tenantId]);
  const itemsToReview = useMemo(() => {
    return items.filter((it) =>
      !it.cat || it.cat === "Sem categoria" || it.cat === "Outro" ||
      !it.supplier ||
      (!it.managedByCentralId && (!it.reorder || it.reorder <= 0)) ||
      (!it.managedByCentralId && (!it.max || it.max <= 0)) ||
      !it.cost || Number(it.cost) <= 0
    );
  }, [items]);

  const [started, setStarted] = useState(false);
  const [idx, setIdx] = useState(0);
  const [savingItem, setSavingItem] = useState(false);
  const [itemAutoMin, setItemAutoMin] = useState(false);

  // Estado por item · editado
  const [draft, setDraft] = useState({});
  const [consumption7d, setConsumption7d] = useState(null); // { qty, daily, hasData }

  const current = itemsToReview[idx];

  // Quando o item muda, carrega defaults e consumo 7d
  useEffect(() => {
    if (!current) return;
    setDraft({
      name: current.name,
      cat: current.cat || "",
      supplier: current.supplier || "",
      cost: current.cost || 0,
      reorder: current.reorder || "",
      max: current.max || "",
      unit: current.unit || "kg",
      exp: current.exp && current.exp !== "—" ? current.exp : "",
      composeCmv: current.composeCmv !== false,
    });
    setItemAutoMin(current.autoMin === true);
    setConsumption7d(null);
    if (tenantId && typeof dbListStockMovements === "function") {
      const days30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const days7  = new Date(Date.now() - 7  * 24 * 60 * 60 * 1000).toISOString();
      Promise.all([
        dbListStockMovements(tenantId, days30, null, { stockItemId: current.id, limit: 500 }),
        dbListStockMovements(tenantId, days7,  null, { stockItemId: current.id, limit: 500 }),
      ]).then(([res30, res7]) => {
        const outs30 = (res30.data || []).filter((m) => m.kind === "out");
        const outs7  = (res7.data  || []).filter((m) => m.kind === "out");
        const total30 = outs30.reduce((s, m) => s + Math.abs(Number(m.delta) || 0), 0);
        const total7  = outs7.reduce((s, m) => s + Math.abs(Number(m.delta) || 0), 0);
        // Prioriza 30d, fallback 7d
        const useMonthly = total30 > 0;
        const daily = useMonthly ? (total30 / 30) : (total7 / 7);
        setConsumption7d({
          qty: useMonthly ? total30 : total7,
          daily,
          window: useMonthly ? 30 : 7,
          hasData: daily > 0,
        });
      }).catch(() => setConsumption7d({ qty: 0, daily: 0, window: 7, hasData: false }));
    } else {
      setConsumption7d({ qty: 0, daily: 0, window: 7, hasData: false });
    }
  }, [current?.id, tenantId]);

  // Sugestão automática · mesma fórmula do trigger compute_auto_min_max no banco:
  //   min = ceil(daily * 7)   — 7 dias de consumo
  //   max = ceil(min * 1.3)   — min + 30% de margem
  const suggestedMin = consumption7d?.hasData
    ? Math.ceil(consumption7d.daily * 7)
    : null;
  const suggestedMax = suggestedMin != null ? Math.ceil(suggestedMin * 1.3) : null;

  // Compara sugestão vs. valores atuais do draft · alerta quando algum dos dois ficou abaixo
  const minMaxAlert = useMemo(() => {
    if (suggestedMin == null) return null;
    const currentMin = Number(draft.reorder) || 0;
    const currentMax = Number(draft.max) || 0;
    const minBelow = currentMin > 0 ? suggestedMin > currentMin : true;
    const maxBelow = currentMax > 0 ? suggestedMax > currentMax : true;
    if (!minBelow && !maxBelow) return null;
    const scope = minBelow && maxBelow ? "both" : minBelow ? "min" : "max";
    return { scope, minBelow, maxBelow, suggestedMin, suggestedMax };
  }, [suggestedMin, suggestedMax, draft.reorder, draft.max]);

  const applySuggested = () => {
    setDraft((d) => ({
      ...d,
      reorder: suggestedMin ?? d.reorder,
      max: suggestedMax ?? d.max,
    }));
  };

  const saveAndNext = async () => {
    if (savingItem || !current) return;
    setSavingItem(true);
    try {
      const patch = {
        name: draft.name,
        cat: draft.cat,
        supplier: draft.supplier,
        supplierId: draft.supplierId || null,
        cost: Number(draft.cost) || 0,
        unit: draft.unit,
        min: Number(draft.reorder) || 0,
        max: Number(draft.max) || 0,
        exp: draft.exp,
        composeCmv: draft.composeCmv !== false,
      };
      await onSaveItem(current.id, patch);
      // Persiste flag auto_min (dispara trigger que recalcula min/max no banco).
      // Só quando a chave mudou: regravar "ligado" vira 'weekly' e derrubaria
      // itens em Mensal/Personalizado.
      if (typeof dbSetStockItemAutoMin === "function" && itemAutoMin !== (current.autoMin === true)) {
        await dbSetStockItemAutoMin(current.id, itemAutoMin);
      }
      if (idx < itemsToReview.length - 1) {
        setIdx(idx + 1);
      } else {
        window.showToast(`Assistente concluído · ${itemsToReview.length} itens revisados`, { tone: "ok" });
        onClose();
      }
    } finally {
      setSavingItem(false);
    }
  };

  const skip = () => {
    if (idx < itemsToReview.length - 1) setIdx(idx + 1);
    else onClose();
  };

  // Tela inicial · explicação
  if (!started) {
    return (
      <div style={{
        position: "fixed", inset: 0, zIndex: 90,
        background: "rgba(0,0,0,0.6)", display: "grid", placeItems: "center",
      }}>
        <div onClick={(e) => e.stopPropagation()} style={{
          width: 540, maxWidth: "calc(100vw - 32px)", background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 16,
          padding: "24px 24px 20px", boxShadow: "0 24px 60px -16px rgba(22,24,27,0.35)",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--fg-0)" }}>
              Assistente de Estoque
            </h2>
          </div>
          <p style={{ fontSize: 12.5, lineHeight: 1.55, color: "var(--fg-1)", margin: "0 0 14px" }}>
            Esse assistente revisa <strong>item a item</strong> os insumos que estão sem alguma configuração importante
            (categoria, fornecedor, estoque mínimo/máximo). Você confirma os dados e avança.
          </p>

          <div style={{
            padding: "12px 14px", background: "var(--bg-2)",
            border: "1px solid var(--line)", borderRadius: 6,
            marginBottom: 14, fontSize: 11.5, color: "var(--fg-2)",
          }}>
            <strong style={{ color: "var(--fg-0)", fontSize: 12.5, display: "block", marginBottom: 6 }}>
              Estoque mínimo automático
            </strong>
            <span>
              Em cada item você pode <strong>ligar/desligar</strong> o cálculo automático de mínimo e máximo,
              baseado no <strong>consumo médio dos últimos 7 dias</strong> (3 dias de buffer).
              Quando ativado, o sistema atualiza sozinho sempre que houver nova movimentação.
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", background: "var(--bg-2)", borderRadius: 6, marginBottom: 16 }}>
            <span style={{ fontSize: 12, color: "var(--fg-2)" }}>Itens a revisar</span>
            <span className="tnum" style={{ fontSize: 18, fontWeight: 500, color: itemsToReview.length === 0 ? "var(--ok)" : "var(--warn)" }}>
              {itemsToReview.length}
            </span>
          </div>

          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button className="btn" data-size="sm" onClick={onClose}>Fechar</button>
            <button className="btn" data-variant="primary" data-size="sm"
                    disabled={itemsToReview.length === 0}
                    onClick={() => setStarted(true)}>
              {itemsToReview.length === 0 ? "Tudo configurado" : "Iniciar revisão →"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!current) return null;
  const missing = {
    cat: !current.cat || current.cat === "Sem categoria" || current.cat === "Outro",
    supplier: !current.supplier,
    reorder: !current.reorder || current.reorder <= 0,
    max: !current.max || current.max <= 0,
    cost: !current.cost || Number(current.cost) <= 0,
  };

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 90,
      background: "rgba(0,0,0,0.6)", display: "grid", placeItems: "center",
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        width: 620, maxHeight: "90vh", display: "flex", flexDirection: "column",
        background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 8,
      }}>
        {/* Header */}
        <div style={{ padding: "16px 20px 12px", borderBottom: "1px solid var(--line)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
            <span className="h-eyebrow">Item {idx + 1} de {itemsToReview.length}</span>
            <button className="btn" data-variant="ghost" data-size="sm" onClick={onClose}>×</button>
          </div>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--fg-0)" }}>{current.name}</h2>
          <div className="bar" style={{ height: 3, marginTop: 10 }}>
            <i style={{ width: `${((idx + 1) / itemsToReview.length) * 100}%`, background: "var(--accent-bright)" }} />
          </div>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Consumo 7d */}
          <div style={{
            padding: "10px 12px", background: "var(--bg-2)",
            border: "1px solid var(--line)", borderRadius: 6, fontSize: 11.5,
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
              <strong style={{ color: "var(--fg-0)" }}>Consumo últimos 7 dias</strong>
              {consumption7d == null && <span style={{ color: "var(--fg-3)" }}>carregando…</span>}
            </div>
            {consumption7d && consumption7d.hasData ? (
              <div style={{ color: "var(--fg-1)" }}>
                Janela usada: <strong>{consumption7d.window} dias</strong> ·
                Total: <strong className="tnum">{consumption7d.qty.toFixed(2)} {current.unit}</strong> ·
                Média diária: <strong className="tnum">{consumption7d.daily.toFixed(2)} {current.unit}</strong>
                {suggestedMin != null && (
                  <div style={{ marginTop: 6, padding: "8px 10px", background: "var(--bg-1)", borderRadius: 8, color: "var(--fg-1)", fontSize: 11 }}>
                    Cálculo: <strong>min {suggestedMin} {current.unit}</strong> · <strong>max {suggestedMax} {current.unit}</strong>
                    <button className="btn" data-size="sm" style={{ marginLeft: 10 }} onClick={applySuggested}>
                      Preencher campos
                    </button>
                  </div>
                )}
                {minMaxAlert && (
                  <div style={{
                    marginTop: 8, padding: "10px 12px",
                    background: "var(--ok-soft)", border: "1px solid var(--ok-line)",
                    borderRadius: 8, color: "var(--fg-1)", fontSize: 11,
                    display: "flex", flexDirection: "column", gap: 6,
                  }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="badge" data-tone="ok">AJUSTE SUGERIDO</span>
                      <strong style={{ color: "var(--fg-0)" }}>
                        {minMaxAlert.scope === "both" && "Mínimo e máximo abaixo do consumo"}
                        {minMaxAlert.scope === "min"  && "Mínimo abaixo do consumo"}
                        {minMaxAlert.scope === "max"  && "Máximo abaixo do consumo"}
                      </strong>
                    </div>
                    <div>
                      {minMaxAlert.scope === "both" && (
                        <>O consumo calculado (<strong className="tnum">{suggestedMin} {current.unit}</strong> / <strong className="tnum">{suggestedMax} {current.unit}</strong>) é maior que o mínimo e o máximo configurados.</>
                      )}
                      {minMaxAlert.scope === "min" && (
                        <>O mínimo sugerido (<strong className="tnum">{suggestedMin} {current.unit}</strong>) é maior que o configurado.</>
                      )}
                      {minMaxAlert.scope === "max" && (
                        <>O máximo sugerido (<strong className="tnum">{suggestedMax} {current.unit}</strong>) é maior que o configurado.</>
                      )}
                      {" "}Ative o <strong>cálculo automático</strong> abaixo para o sistema reajustar sozinho a cada movimentação.
                    </div>
                  </div>
                )}
              </div>
            ) : consumption7d ? (
              <div style={{ color: "var(--fg-3)" }}>
                Sem movimentações registradas nos últimos 30 dias · auto-cálculo indisponível para esse item.
              </div>
            ) : null}
          </div>

          {/* Toggle auto-min por item · realça com anel verde quando há alerta de min/max */}
          <label style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "10px 12px",
            background: itemAutoMin ? "var(--ok-soft)" : (minMaxAlert ? "var(--ok-soft)" : "var(--bg-2)"),
            border: `1px solid ${itemAutoMin || minMaxAlert ? "var(--ok-line)" : "var(--line)"}`,
            boxShadow: minMaxAlert && !itemAutoMin ? "0 0 0 2px var(--ok-line)" : null,
            borderRadius: 6, cursor: consumption7d?.hasData ? "pointer" : "not-allowed",
            opacity: consumption7d?.hasData ? 1 : 0.5,
          }}>
            <input type="checkbox" checked={itemAutoMin}
                   disabled={!consumption7d?.hasData}
                   onChange={(e) => setItemAutoMin(e.target.checked)} />
            <div style={{ flex: 1, fontSize: 11.5, color: "var(--fg-1)" }}>
              <strong style={{ color: "var(--fg-0)" }}>Auto-calcular mínimo e máximo</strong>
              <div style={{ color: "var(--fg-3)", fontSize: 12, marginTop: 2 }}>
                {consumption7d?.hasData
                  ? "Sistema atualiza min/max a cada movimentação. Você ainda pode editar manualmente quando quiser."
                  : "Precisa ter histórico de saídas nos últimos 7 dias."}
              </div>
            </div>
          </label>

          {/* Campos */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <FormRow label={`Categoria ${missing.cat ? "·  faltando" : ""}`}>
              <select className="select" value={draft.cat || ""} onChange={(e) => setDraft({ ...draft, cat: e.target.value })}>
                <option value="">Selecione…</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </FormRow>
            <FormRow label={`Fornecedor ${missing.supplier ? "·  faltando" : ""}`}>
              <select className="select" value={draft.supplier || ""} onChange={(e) => {
                const v = e.target.value;
                const sup = (suppliers || []).find((s) => (s.name || s) === v);
                setDraft({ ...draft, supplier: v, supplierId: sup?.id || null });
              }}>
                <option value="">Selecione…</option>
                {(suppliers || []).map((s) => {
                  const name = s.name || s;
                  return <option key={s.id || name} value={name}>{name}</option>;
                })}
              </select>
            </FormRow>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            <FormRow label={`Mínimo (${draft.unit}) ${current.managedByCentralId ? "·  da central" : missing.reorder ? "·  faltando" : minMaxAlert?.minBelow ? "·  abaixo do consumo" : ""}`}>
              <input className="input tnum" inputMode="decimal" value={draft.reorder || ""} onChange={(e) => setDraft({ ...draft, reorder: e.target.value })} placeholder="0"
                     disabled={!!current.managedByCentralId}
                     style={minMaxAlert?.minBelow ? { borderColor: "var(--ok)" } : null} />
            </FormRow>
            <FormRow label={`Máximo (${draft.unit}) ${current.managedByCentralId ? "·  da central" : missing.max ? "·  faltando" : minMaxAlert?.maxBelow ? "·  abaixo do consumo" : ""}`}>
              <input className="input tnum" inputMode="decimal" value={draft.max || ""} onChange={(e) => setDraft({ ...draft, max: e.target.value })} placeholder="0"
                     disabled={!!current.managedByCentralId}
                     style={minMaxAlert?.maxBelow ? { borderColor: "var(--ok)" } : null} />
            </FormRow>
            <FormRow label={`Custo unit. (R$) ${missing.cost ? "·  faltando" : ""}`}>
              <input className="input tnum" inputMode="decimal" value={draft.cost || ""} onChange={(e) => setDraft({ ...draft, cost: e.target.value })} placeholder="0,00" />
            </FormRow>
          </div>

          {/* Toggle Compõe CMV */}
          <label style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "10px 12px",
            background: draft.composeCmv !== false ? "var(--ok-soft)" : "var(--bg-2)",
            border: `1px solid ${draft.composeCmv !== false ? "var(--ok-line)" : "var(--line)"}`,
            borderRadius: 6, cursor: "pointer",
          }}>
            <input type="checkbox" checked={draft.composeCmv !== false}
                   onChange={(e) => setDraft({ ...draft, composeCmv: e.target.checked })} />
            <div style={{ flex: 1, fontSize: 11.5, color: "var(--fg-1)" }}>
              <strong style={{ color: "var(--fg-0)" }}>Compõe CMV</strong>
              <div style={{ color: "var(--fg-3)", fontSize: 12, marginTop: 2 }}>
                Desligue para insumos que não devem entrar no CMV (descartáveis, embalagens, limpeza, etc).
              </div>
            </div>
          </label>
        </div>

        {/* Footer */}
        <div style={{ padding: "12px 20px", borderTop: "1px solid var(--line)", display: "flex", justifyContent: "space-between", gap: 8 }}>
          <button className="btn" data-size="sm" onClick={skip}>Pular</button>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onClose}>Fechar</button>
            <button className="btn" data-variant="primary" data-size="sm" disabled={savingItem} onClick={saveAndNext}>
              {savingItem ? "Salvando…" : (idx === itemsToReview.length - 1 ? "Salvar e finalizar" : "Salvar e próximo →")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// =====================================================================
// Desperdícios — sub-aba do Estoque
// =====================================================================
// Saídas categorizadas (Vencido / Danificado / Estragado / Fora de uso) que
// dão baixa no estoque e pesam no CMV. Toda movimentação aqui é gravada como
// kind='loss' ou 'expiration' em stock_movements, com loss_reason setado.
// Ajustes de inventário pra baixo (kind='adjust', delta<0) também aparecem
// aqui como "Extravio" — só exibição; continuam gravados como adjust.

const WASTE_REASONS = [
  { code: "vencido",      label: "Vencido",       kind: "expiration", color: "var(--crit)",  desc: "Insumo passou da validade" },
  { code: "danificado",   label: "Danificado",    kind: "loss",       color: "var(--warn)",  desc: "Quebra, embalagem rompida, contaminação física" },
  { code: "estragado",    label: "Estragado",     kind: "loss",       color: "var(--crit)",  desc: "Apodreceu / fermentou / mofou antes do vencimento" },
  { code: "fora_de_uso",  label: "Fora de uso",   kind: "loss",       color: "var(--fg-2)",  desc: "Descarte por descontinuação, recall, troca de receita" },
  { code: "extravio",     label: "Extravio",      kind: "adjust",     color: "#a78bfa",      desc: "Falta apurada no inventário/ajuste (contagem menor que o sistema)", auto: true },
];

function wasteReasonMeta(code) {
  return WASTE_REASONS.find((r) => r.code === code) || { code, label: code || "—", kind: "loss", color: "var(--fg-2)" };
}

// Movimento que conta como desperdício na aba: perdas/vencidos + ajustes pra baixo.
const isWasteMovement = (m) =>
  m.kind === "loss" || m.kind === "expiration" || (m.kind === "adjust" && Number(m.delta || 0) < 0);
// Normaliza ajuste negativo pra exibição: ganha o motivo sintético "extravio".
const asWasteMovement = (m) => (m.kind === "adjust" ? { ...m, lossReason: "extravio" } : m);

function WastesView({ tenantId, items, onApplied }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [period, setPeriod] = useState("mtd"); // mtd | 7d | 30d | prev_month
  const [showEntry, setShowEntry] = useState(false);
  const [movements, setMovements] = useState([]);       // wastes do período
  const [allMovements, setAllMovements] = useState([]); // todos os movimentos (p/ CMV)
  const [prevWastes, setPrevWastes]   = useState([]);   // 7d anteriores (tendência)
  const [operations, setOperations]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [reasonFilter, setReasonFilter] = useState("all");
  const [opFilter, setOpFilter] = useState("all");

  // Resolve janela de datas
  const range = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now); startOfToday.setHours(0, 0, 0, 0);
    if (period === "mtd") {
      const from = new Date(now.getFullYear(), now.getMonth(), 1);
      return { from, to: null, label: "mês atual" };
    }
    if (period === "prev_month") {
      const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const to   = new Date(now.getFullYear(), now.getMonth(), 1);
      return { from, to, label: "mês anterior" };
    }
    const days = period === "7d" ? 7 : 30;
    const from = new Date(now); from.setDate(from.getDate() - days);
    return { from, to: null, label: `últimos ${days} dias` };
  }, [period]);

  // Janela equivalente anterior (mesmo tamanho) — pra cálculo de tendência
  const prevRange = useMemo(() => {
    const ms = (range.to || new Date()) - range.from;
    const prevTo   = new Date(range.from);
    const prevFrom = new Date(range.from.getTime() - ms);
    return { from: prevFrom, to: prevTo };
  }, [range]);

  // Carrega operações + movimentações
  useEffect(() => {
    if (!dbStatus.isOnline || !tenantId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const fromIso = range.from.toISOString();
        const toIso   = range.to ? range.to.toISOString() : null;
        const prevFromIso = prevRange.from.toISOString();
        const prevToIso   = prevRange.to.toISOString();

        const [opsRes, movRes, prevRes] = await Promise.all([
          dbListOperations(tenantId),
          dbListStockMovements(tenantId, fromIso, toIso, { limit: 10000 }),
          dbListStockMovements(tenantId, prevFromIso, prevToIso, { limit: 10000 }),
        ]);
        if (cancelled) return;
        setOperations(opsRes.data || []);
        const movs = movRes.data || [];
        setAllMovements(movs);
        setMovements(movs.filter(isWasteMovement).map(asWasteMovement));
        setPrevWastes((prevRes.data || []).filter(isWasteMovement).map(asWasteMovement));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, tenantId, range.from, range.to]);

  // Filtro aplicado (motivo + operação)
  const filtered = useMemo(() => {
    return movements.filter((m) => {
      if (reasonFilter !== "all" && m.lossReason !== reasonFilter) return false;
      if (opFilter !== "all") {
        if (opFilter === "__shared__") {
          if (m.operationId) return false;
        } else if (m.operationId !== opFilter) {
          return false;
        }
      }
      return true;
    });
  }, [movements, reasonFilter, opFilter]);

  // Helpers de cálculo
  const costOf = (m) => Math.abs(Number(m.delta) || 0) * Number(m.unitCost || 0);
  const wasteCost = (list) => list.reduce((s, m) => s + costOf(m), 0);

  const totals = useMemo(() => {
    const total = wasteCost(movements);
    const events = movements.length;
    return { total, events };
  }, [movements]);

  // Total de CMV do período (consumo + ajustes + desperdício) p/ % CMV
  const cmvTotal = useMemo(() => {
    let cogsOut = 0, cogsWaste = 0, cogsAdjust = 0;
    for (const mv of allMovements) {
      if (mv.composeCmv === false) continue;
      const c = Math.abs(Number(mv.delta) || 0) * Number(mv.unitCost || 0);
      if (mv.kind === "out") cogsOut += c;
      else if (mv.kind === "loss" || mv.kind === "expiration") cogsWaste += c;
      // ajuste: só perdas (Δ<0) compõem CMV; sobras não abatem o CMV
      else if (mv.kind === "adjust" && Number(mv.delta || 0) < 0) cogsAdjust += c;
    }
    return cogsOut + cogsWaste + cogsAdjust;
  }, [allMovements]);

  const pctCmv = cmvTotal > 0 ? (totals.total / cmvTotal) * 100 : 0;

  // Tendência: cost da janela atual vs anterior (mesmo tamanho)
  const trend = useMemo(() => {
    const cur  = wasteCost(movements);
    const prev = wasteCost(prevWastes);
    const delta = cur - prev;
    const pct = prev > 0 ? (delta / prev) * 100 : (cur > 0 ? 100 : 0);
    return { cur, prev, delta, pct, direction: delta > 0 ? "up" : delta < 0 ? "down" : "flat" };
  }, [movements, prevWastes]);

  // Por motivo (todos os 4)
  const byReason = useMemo(() => {
    const m = {};
    for (const code of WASTE_REASONS.map((r) => r.code)) m[code] = { code, total: 0, count: 0 };
    for (const mv of movements) {
      const code = mv.lossReason || (mv.kind === "expiration" ? "vencido" : "danificado");
      if (!m[code]) m[code] = { code, total: 0, count: 0 };
      m[code].total += costOf(mv);
      m[code].count += 1;
    }
    return Object.values(m).sort((a, b) => b.total - a.total);
  }, [movements]);

  const topReason = byReason[0] && byReason[0].total > 0 ? byReason[0] : null;

  // Por operação (com "Compartilhado" pra movimentações sem op)
  const byOperation = useMemo(() => {
    const m = new Map();
    const SHARED = "__shared__";
    for (const op of operations) m.set(op.id, { opId: op.id, label: op.short_label || op.name, color: op.color, total: 0, count: 0 });
    m.set(SHARED, { opId: SHARED, label: "Compartilhado", color: "var(--fg-3)", total: 0, count: 0 });
    for (const mv of movements) {
      const k = mv.operationId || SHARED;
      if (!m.has(k)) m.set(k, { opId: k, label: "—", color: "var(--fg-3)", total: 0, count: 0 });
      const entry = m.get(k);
      entry.total += costOf(mv);
      entry.count += 1;
    }
    return Array.from(m.values()).sort((a, b) => b.total - a.total);
  }, [movements, operations]);

  // Top categorias (R$)
  const byCategory = useMemo(() => {
    const m = new Map();
    for (const mv of filtered) {
      const k = mv.categoryName || "Sem categoria";
      if (!m.has(k)) m.set(k, { name: k, total: 0, count: 0 });
      const entry = m.get(k);
      entry.total += costOf(mv);
      entry.count += 1;
    }
    return Array.from(m.values()).sort((a, b) => b.total - a.total).slice(0, 8);
  }, [filtered]);

  // Top itens (R$)
  const byItem = useMemo(() => {
    const m = new Map();
    for (const mv of filtered) {
      const k = mv.itemId || mv.item;
      if (!m.has(k)) m.set(k, { id: mv.itemId, name: mv.item, unit: mv.unit, total: 0, qty: 0, count: 0 });
      const entry = m.get(k);
      entry.total += costOf(mv);
      entry.qty   += Math.abs(Number(mv.delta) || 0);
      entry.count += 1;
    }
    return Array.from(m.values()).sort((a, b) => b.total - a.total).slice(0, 8);
  }, [filtered]);

  const fmtBR = (v) => Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtAt = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const wasteCatalog = useMemo(
    () => [...(items || [])].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    [items],
  );

  const handleApplied = async () => {
    setShowEntry(false);
    if (typeof onApplied === "function") await onApplied();
    // Recarrega movimentações do período
    if (dbStatus.isOnline && tenantId) {
      const fromIso = range.from.toISOString();
      const toIso   = range.to ? range.to.toISOString() : null;
      const movRes = await dbListStockMovements(tenantId, fromIso, toIso, { limit: 10000 });
      const movs = movRes.data || [];
      setAllMovements(movs);
      setMovements(movs.filter(isWasteMovement).map(asWasteMovement));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header: título + período + botão */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: "-0.015em", color: "var(--fg-0)" }}>Desperdícios</h2>
        <span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{range.label}</span>
        <Tabs value={period} onChange={setPeriod} options={[
          { id: "mtd",        label: "Mês atual" },
          { id: "prev_month", label: "Mês anterior" },
          { id: "7d",         label: "7 dias" },
          { id: "30d",        label: "30 dias" },
        ]} />
        <span style={{ flex: 1 }} />
        <button className="btn" data-variant="danger" data-size="sm" onClick={() => setShowEntry(true)}
                disabled={!dbStatus.isOnline || !tenantId}>
          <I.Plus size={13} />Registrar desperdício
        </button>
      </div>

      {!dbStatus.isOnline && (
        <div style={{
          padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)",
          borderRadius: 8, fontSize: 12, color: "var(--fg-1)",
        }}>
          Conecte ao Supabase pra registrar e consultar desperdícios.
        </div>
      )}

      {/* 4 KPIs principais */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
        <div className="kpi">
          <div className="label">Total desperdiçado</div>
          <div className="value" style={{ color: "var(--crit)" }}>R$ {fmtBR(totals.total)}</div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 6 }}>
            {totals.events} {totals.events === 1 ? "ocorrência" : "ocorrências"} · {range.label}
          </div>
        </div>
        <div className="kpi">
          <div className="label">% sobre CMV</div>
          <div className="value" style={{ color: pctCmv > 5 ? "var(--crit)" : pctCmv > 2 ? "var(--warn)" : "var(--fg-0)" }}>
            {cmvTotal > 0 ? `${pctCmv.toFixed(1)}%` : "—"}
          </div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 6 }}>
            CMV do período: R$ {fmtBR(cmvTotal)}
          </div>
        </div>
        <div className="kpi">
          <div className="label">Tendência</div>
          <div className="value" style={{
            color: trend.direction === "up" ? "var(--crit)" : trend.direction === "down" ? "var(--ok)" : "var(--fg-0)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            {trend.direction === "up" ? "▲" : trend.direction === "down" ? "▼" : "—"} {Math.abs(trend.pct).toFixed(0)}%
          </div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 6 }}>
            vs período anterior: R$ {fmtBR(trend.prev)}
          </div>
        </div>
        <div className="kpi">
          <div className="label">Top motivo</div>
          <div className="value" style={{ color: topReason ? wasteReasonMeta(topReason.code).color : "var(--fg-3)", fontSize: 18 }}>
            {topReason ? wasteReasonMeta(topReason.code).label : "—"}
          </div>
          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 6 }}>
            {topReason ? `R$ ${fmtBR(topReason.total)} · ${topReason.count} ev.` : "Sem registros no período"}
          </div>
        </div>
      </div>

      {/* Por motivo (4 boxes) */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Por motivo</h3>
          <span className="card-sub">Distribuição em R$ no período</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${WASTE_REASONS.length}, 1fr)`, gap: 0 }}>
          {WASTE_REASONS.map((r, i) => {
            const entry = byReason.find((b) => b.code === r.code) || { total: 0, count: 0 };
            const pct   = totals.total > 0 ? (entry.total / totals.total) * 100 : 0;
            return (
              <button key={r.code} type="button"
                onClick={() => setReasonFilter(reasonFilter === r.code ? "all" : r.code)}
                style={{
                  textAlign: "left", padding: "14px 16px",
                  background: reasonFilter === r.code ? "var(--bg-2)" : "transparent",
                  border: "none",
                  borderLeft: i > 0 ? "1px solid var(--line-soft)" : "none",
                  cursor: "pointer",
                }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 50, background: r.color }} />
                  <span style={{ fontSize: 12.5, color: "var(--fg-0)", fontWeight: 500 }}>{r.label}</span>
                </div>
                <div className="tnum" style={{ fontSize: 17, color: "var(--fg-0)", letterSpacing: "-0.01em" }}>
                  R$ {fmtBR(entry.total)}
                </div>
                <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 4 }}>
                  {entry.count} ev. · {pct.toFixed(1)}%
                </div>
                <div className="bar" style={{ height: 3, marginTop: 8 }}>
                  <i style={{ width: `${pct}%`, background: r.color }} />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Por operação */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Desperdício por operação</h3>
          <span className="card-sub">Clique pra filtrar a lista abaixo</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(Math.max(byOperation.length, 1), 5)}, 1fr)`, gap: 0 }}>
          {byOperation.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>
              Sem desperdícios no período
            </div>
          ) : byOperation.map((o, i) => {
            const pct = totals.total > 0 ? (o.total / totals.total) * 100 : 0;
            const active = opFilter === o.opId;
            return (
              <button key={o.opId} type="button"
                onClick={() => setOpFilter(active ? "all" : o.opId)}
                style={{
                  textAlign: "left", padding: "14px 16px",
                  background: active ? "var(--bg-2)" : "transparent",
                  border: "none",
                  borderLeft: i > 0 ? "1px solid var(--line-soft)" : "none",
                  cursor: "pointer",
                }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 50, background: o.color || "var(--fg-3)" }} />
                  <span style={{ fontSize: 12, color: "var(--fg-0)", fontWeight: 500 }}>{o.label}</span>
                </div>
                <div className="tnum" style={{ fontSize: 16, color: "var(--fg-0)" }}>
                  R$ {fmtBR(o.total)}
                </div>
                <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 4 }}>
                  {o.count} ev. · {pct.toFixed(1)}%
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Rankings · Categoria + Item */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Top categorias</h3>
            <span className="card-sub">Por valor desperdiçado</span>
          </div>
          {byCategory.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>
              Sem registros
            </div>
          ) : (
            <div style={{ padding: "10px 16px 16px" }}>
              {byCategory.map((c, i) => {
                const pct = byCategory[0].total > 0 ? (c.total / byCategory[0].total) * 100 : 0;
                return (
                  <div key={c.name} style={{ marginTop: i > 0 ? 12 : 0 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
                      <span style={{ fontSize: 12, color: "var(--fg-0)" }}>{c.name}</span>
                      <span className="tnum" style={{ fontSize: 12, color: "var(--fg-1)" }}>
                        R$ {fmtBR(c.total)} <span style={{ color: "var(--fg-3)" }}>· {c.count} ev.</span>
                      </span>
                    </div>
                    <div className="bar" style={{ height: 4 }}>
                      <i style={{ width: `${pct}%`, background: "var(--crit)" }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Top itens</h3>
            <span className="card-sub">Por valor desperdiçado</span>
          </div>
          {byItem.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>
              Sem registros
            </div>
          ) : (
            <div style={{ padding: "10px 16px 16px" }}>
              {byItem.map((it, i) => {
                const pct = byItem[0].total > 0 ? (it.total / byItem[0].total) * 100 : 0;
                return (
                  <div key={it.id || it.name} style={{ marginTop: i > 0 ? 12 : 0 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
                      <span style={{ fontSize: 12, color: "var(--fg-0)" }}>{it.name}</span>
                      <span className="tnum" style={{ fontSize: 12, color: "var(--fg-1)" }}>
                        R$ {fmtBR(it.total)} <span style={{ color: "var(--fg-3)" }}>· {it.qty.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} {it.unit}</span>
                      </span>
                    </div>
                    <div className="bar" style={{ height: 4 }}>
                      <i style={{ width: `${pct}%`, background: "var(--crit)" }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Filtros + lista */}
      <div className="card">
        <div className="card-header">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h3 className="card-title">Lançamentos · {filtered.length}</h3>
            {(reasonFilter !== "all" || opFilter !== "all") && (
              <button className="btn" data-variant="ghost" data-size="sm"
                      onClick={() => { setReasonFilter("all"); setOpFilter("all"); }}>
                Limpar filtros
              </button>
            )}
          </div>
          <span className="card-sub">{range.label}</span>
        </div>
        <table className="table" data-density="compact">
          <thead>
            <tr>
              <th>Quando</th>
              <th>Insumo</th>
              <th>Categoria</th>
              <th>Motivo</th>
              <th>Operação</th>
              <th className="num">Qtd</th>
              <th className="num">Custo unit.</th>
              <th className="num">Total</th>
              <th>Observação</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} className="dim" style={{ textAlign: "center", padding: 32 }}>Carregando…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={9} className="dim" style={{ textAlign: "center", padding: 32 }}>
                Sem desperdícios registrados {reasonFilter !== "all" || opFilter !== "all" ? "no filtro selecionado" : "no período"}.
              </td></tr>
            ) : filtered.map((m) => {
              const rm = wasteReasonMeta(m.lossReason || (m.kind === "expiration" ? "vencido" : null));
              const cost = costOf(m);
              return (
                <tr key={m.id}>
                  <td className="tnum dim" style={{ fontSize: 12 }}>{fmtAt(m.at)}</td>
                  <td className="row-strong">{m.item}</td>
                  <td className="dim">{m.categoryName || "—"}</td>
                  <td>
                    <span style={{
                      display: "inline-flex", alignItems: "center", gap: 5,
                      padding: "2px 8px", borderRadius: 99,
                      background: "var(--bg-2)", border: `1px solid ${rm.color}`,
                      color: rm.color, fontVariantNumeric: "tabular-nums", fontSize: 11.5,
                      fontWeight: 500,
                    }}>
                      <span style={{ width: 5, height: 5, borderRadius: 50, background: rm.color }} />
                      {rm.label}
                    </span>
                  </td>
                  <td className="dim tnum" style={{ fontSize: 12 }}>
                    {m.operationName ? (m.operationShort || m.operationName) : <span style={{ color: "var(--fg-3)" }}>compartilhado</span>}
                  </td>
                  <td className="num">{Math.abs(m.delta).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} {m.unit}</td>
                  <td className="num">R$ {fmtBR(m.unitCost)}</td>
                  <td className="num" style={{ color: "var(--crit)" }}>R$ {fmtBR(cost)}</td>
                  <td className="dim" style={{ fontSize: 11.5, maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={m.notes || ""}>
                    {m.notes ? (m.notes.startsWith("inventory:") ? "Apurado no inventário" : m.notes) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {showEntry && (
        <WasteEntryModal
          items={wasteCatalog}
          operations={operations}
          tenantId={tenantId}
          onClose={() => setShowEntry(false)}
          onApplied={handleApplied}
        />
      )}
    </div>
  );
}

// =====================================================================
// Modal de registro de desperdício
// =====================================================================
function WasteEntryModal({ items, operations, tenantId, onClose, onApplied }) {
  const StockItemPicker = window.StockItemPicker;
  const catalog = useMemo(
    () => [...(items || [])].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    [items],
  );

  const [lines, setLines] = useState([{ stock_item_id: "", qty: "", cost: "" }]);
  const [reason, setReason]   = useState("");      // vencido | danificado | estragado | fora_de_uso
  const [opId, setOpId]       = useState("");      // uuid | "__shared__"
  const [note, setNote]       = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [openSignals, setOpenSignals] = useState({});
  useEffect(() => { setOpenSignals({ 0: 1 }); }, []);

  const parseN = (raw) => parseFloat(String(raw ?? "").replace(",", ".")) || 0;
  const setLine    = (i, k, v) => setLines((prev) => prev.map((ln, j) => {
    if (j !== i) return ln;
    if (k === "stock_item_id") {
      // Quando muda o insumo, fixa o custo da última compra (campo é read-only na UI)
      const it = catalog.find((c) => c.id === v);
      return { ...ln, stock_item_id: v, cost: it ? String(it.cost ?? "") : "" };
    }
    return { ...ln, [k]: v };
  }));
  const removeLine = (i) => setLines((prev) => prev.filter((_, j) => j !== i));
  const addLine    = () => {
    const newIdx = lines.length;
    setLines((prev) => [...prev, { stock_item_id: "", qty: "", cost: "" }]);
    setOpenSignals((cur) => ({ ...cur, [newIdx]: (cur[newIdx] || 0) + 1 }));
  };

  const usedIds = (currentIdx) =>
    new Set(lines.filter((_, j) => j !== currentIdx).map((ln) => ln.stock_item_id).filter(Boolean));

  const validLines = lines.filter((ln) => ln.stock_item_id && parseN(ln.qty) > 0);
  const total = validLines.reduce((s, ln) => s + parseN(ln.qty) * parseN(ln.cost), 0);

  const errs = {
    lines:  validLines.length === 0,
    reason: !reason,
    op:     !opId,
    note:   !note.trim(),
  };
  const valid = !errs.lines && !errs.reason && !errs.op && !errs.note;
  const errorMessages = [
    errs.lines  && "Adicione ao menos um insumo com quantidade",
    errs.reason && "Selecione o motivo do desperdício",
    errs.op     && "Selecione a operação (ou marque compartilhado)",
    errs.note   && "Descreva o que aconteceu na observação",
  ].filter(Boolean);

  const reasonMeta = reason ? wasteReasonMeta(reason) : null;

  const submit = async () => {
    if (!valid || submitting) return;
    setSubmitting(true);
    try {
      const operationId = opId === "__shared__" ? null : opId;
      const reasonLabel = wasteReasonMeta(reason).label.toUpperCase();
      const fullNote = `[${reasonLabel}] ${note.trim()}`;
      const kind = wasteReasonMeta(reason).kind; // expiration | loss

      let okCount = 0;
      const failures = [];
      for (const ln of validLines) {
        const qty = parseN(ln.qty);
        const cost = parseN(ln.cost);
        const { error } = await dbApplyStockMovement(
          tenantId, ln.stock_item_id, qty, kind,
          fullNote, cost > 0 ? cost : undefined,
          { operationId, lossReason: reason, referenceType: "waste" },
        );
        if (error) failures.push({ itemId: ln.stock_item_id, error });
        else okCount += 1;
      }
      if (failures.length > 0) {
        window.showToast(`Erro em ${failures.length} item(ns): ${failures[0].error.message}`, { tone: "crit", ttl: 4500 });
      }
      if (okCount > 0) {
        window.showToast(`${okCount} desperdício(s) registrado(s)`, { tone: "ok" });
        if (typeof onApplied === "function") await onApplied();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="Registrar desperdício"
      subtitle="Saída de estoque por perda · entra no CMV"
      onClose={submitting ? undefined : onClose}
      width={780}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 12 }}>
          <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--fg-3)" }}>
            {validLines.length} {validLines.length === 1 ? "item" : "itens"} · total R$ {total.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onClose} disabled={submitting}>Cancelar</button>
            <button className="btn" data-variant="danger" data-size="sm" onClick={submit} disabled={!valid || submitting}>
              {submitting ? "Salvando…" : "Confirmar desperdício"}
            </button>
          </div>
        </div>
      }
    >
      {/* Motivo · radio cards */}
      <div className="h-eyebrow" style={{ marginBottom: 8 }}>Motivo · obrigatório</div>
      {/* "extravio" é automático (vem do inventário) — não é lançável manualmente */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginBottom: 16 }}>
        {WASTE_REASONS.filter((r) => !r.auto).map((r) => {
          const active = reason === r.code;
          return (
            <button key={r.code} type="button" onClick={() => setReason(r.code)} style={{
              textAlign: "left", padding: "12px 12px",
              borderRadius: 6,
              border: `1px solid ${active ? r.color : "var(--line)"}`,
              background: active ? "var(--bg-2)" : "transparent",
              boxShadow: active ? `0 0 0 1px ${r.color}` : "none",
              cursor: "pointer",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 50, background: r.color }} />
                <span style={{ fontSize: 12.5, color: "var(--fg-0)", fontWeight: 500 }}>{r.label}</span>
              </div>
              <div style={{ fontSize: 11, color: "var(--fg-3)", lineHeight: 1.35 }}>{r.desc}</div>
            </button>
          );
        })}
      </div>

      {/* Operação + observação */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12, marginBottom: 16 }}>
        <FormRow label="Operação · obrigatório">
          <select className="select" value={opId} onChange={(e) => setOpId(e.target.value)}
                  style={errs.op ? { borderColor: "var(--crit)" } : null}>
            <option value="">Selecione…</option>
            <option value="__shared__">Compartilhado (rateado no CMV)</option>
            {(operations || []).map((op) => (
              <option key={op.id} value={op.id}>{op.name}</option>
            ))}
          </select>
        </FormRow>
        <FormRow label="Observação · obrigatório" hint="Descreva o que aconteceu (lote, fornecedor, falha, etc).">
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)}
                 placeholder="Ex.: lote 2245 com odor azedo · descarte total"
                 style={errs.note ? { borderColor: "var(--crit)" } : null} />
        </FormRow>
      </div>

      {/* Itens */}
      <div className="h-eyebrow" style={{ marginBottom: 8 }}>Itens · {lines.length}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{
          display: "grid",
          gridTemplateColumns: "1fr 90px 110px 100px 32px",
          gap: 10, alignItems: "center",
          padding: "0 4px",
          fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)",
        }}>
          <span>Insumo</span>
          <span style={{ textAlign: "right" }}>Qtd</span>
          <span style={{ textAlign: "right" }}>Custo unit.</span>
          <span style={{ textAlign: "right" }}>Subtotal</span>
          <span />
        </div>

        {lines.map((ln, i) => {
          const item = catalog.find((it) => it.id === ln.stock_item_id);
          const qtyN = parseN(ln.qty);
          const subtotal = qtyN * parseN(ln.cost);
          const taken = usedIds(i);
          return (
            <div key={i} style={{
              display: "grid",
              gridTemplateColumns: "1fr 90px 110px 100px 32px",
              gap: 10, alignItems: "center",
            }}>
              {StockItemPicker ? (
                <StockItemPicker
                  items={catalog}
                  value={ln.stock_item_id}
                  onChange={(id) => setLine(i, "stock_item_id", id)}
                  openSignal={openSignals[i]}
                  disabledIds={Array.from(taken)}
                />
              ) : (
                <select className="select" value={ln.stock_item_id}
                        onChange={(e) => setLine(i, "stock_item_id", e.target.value)}>
                  <option value="">Selecione…</option>
                  {catalog.filter((it) => !taken.has(it.id)).map((it) =>
                    <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>
                  )}
                </select>
              )}
              <input className="input tnum" inputMode="decimal"
                     value={ln.qty} placeholder="0"
                     onChange={(e) => setLine(i, "qty", e.target.value)}
                     style={{ textAlign: "right" }}
                     disabled={!item} />
              <input className="input tnum" inputMode="decimal"
                     value={ln.cost} placeholder="0,00"
                     readOnly
                     tabIndex={-1}
                     style={{ textAlign: "right", cursor: "default", background: "var(--bg-2)", color: "var(--fg-2)" }}
                     disabled={!item}
                     title="Custo unitário (não editável) · vem da última compra do insumo" />
              <span className="tnum" style={{
                fontSize: 12.5,
                color: subtotal > 0 ? "var(--crit)" : "var(--fg-3)",
                textAlign: "right",
              }}>
                {subtotal > 0
                  ? "R$ " + subtotal.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                  : "—"}
              </span>
              <button type="button" className="btn" data-variant="ghost" data-size="sm"
                      onClick={() => removeLine(i)}
                      disabled={lines.length === 1}
                      style={{ padding: "4px 6px" }}
                      title={lines.length === 1 ? "É preciso ao menos uma linha" : "Remover item"}>
                <I.X size={11} />
              </button>
            </div>
          );
        })}

        <button type="button" className="btn" data-variant="ghost" data-size="sm"
                onClick={addLine}
                style={{ alignSelf: "flex-start", marginTop: 4 }}>
          <I.Plus size={11} />Adicionar item
        </button>
      </div>

      {errorMessages.length > 0 && (
        <div style={{
          marginTop: 14,
          padding: "8px 12px", background: "var(--crit-soft)",
          border: "1px solid var(--crit-line)", borderRadius: 8,
          fontSize: 11.5, color: "var(--crit)",
        }}>
          <strong>Preencha antes de salvar:</strong>
          <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
            {errorMessages.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        </div>
      )}

      {reasonMeta && (
        <div style={{
          marginTop: 14,
          padding: "10px 12px",
          background: "var(--bg-2)", border: "1px solid var(--line-soft)",
          borderRadius: 8, fontSize: 11.5, color: "var(--fg-2)",
        }}>
          <strong style={{ color: reasonMeta.color }}>{reasonMeta.label}</strong> · será gravado
          como <code className="tnum" style={{ color: "var(--fg-1)" }}>{reasonMeta.kind === "expiration" ? "expiration" : "loss"}</code>{" "}
          em stock_movements e descontado do saldo do insumo.
        </div>
      )}
    </Modal>
  );
}

// =====================================================================
// <StockTopValueModal> · top 25 itens mais caros (qty × cost desc)
// =====================================================================
// Acionado pelos cards "Valor em estoque" do Dashboard e da aba Estoque.
// Lê de `items` (shape pós mapStockItemFromDb: cost, qty, cat, supplier, …),
// não busca no DB — quem renderiza já tem a lista carregada.
function StockTopValueModal({ items, onClose }) {
  const top = useMemo(() => {
    const list = Array.isArray(items) ? items : [];
    return list
      .map((it) => {
        // Saldo negativo conta como 0 — não deve abater o valor do estoque.
        const qty  = Math.max(0, Number(it.qty)  || 0);
        const cost = Number(it.cost) || 0;
        return { ...it, _value: qty * cost };
      })
      .filter((it) => it._value > 0)
      .sort((a, b) => b._value - a._value)
      .slice(0, 25);
  }, [items]);

  const totalTop = top.reduce((s, it) => s + it._value, 0);
  const totalAll = (items || []).reduce((s, it) => s + Math.max(0, Number(it.qty) || 0) * (Number(it.cost) || 0), 0);
  const sharePct = totalAll > 0 ? (totalTop / totalAll) * 100 : 0;

  const fmtBRL = (n) => "R$ " + Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtNum = (n, dec = 3) => Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: dec });
  const fmtDate = (d) => {
    if (!d || d === "—") return "—";
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return d;
    return dt.toLocaleDateString("pt-BR");
  };

  const statusTone = (s) => s === "crit" ? "var(--crit)" : s === "warn" ? "var(--warn)" : "var(--ok)";
  const statusLabel = (s) => s === "crit" ? "Crítico" : s === "warn" ? "Baixo" : "OK";

  return (
    <Modal
      title="Top 25 — Valor em estoque"
      subtitle={`${top.length} insumos representam ${fmtBRL(totalTop)} (${sharePct.toFixed(1)}% do total ${fmtBRL(totalAll)})`}
      onClose={onClose}
      width={1100}
      footer={
        <button className="btn" data-size="sm" onClick={onClose}>Fechar</button>
      }
    >
      {top.length === 0 ? (
        <div style={{ padding: "32px 0", textAlign: "center", color: "var(--fg-3)", fontSize: 13 }}>
          Nenhum insumo com valor em estoque (qty × custo &gt; 0).
        </div>
      ) : (
        <div style={{ overflow: "auto", maxHeight: "70vh" }}>
          <table className="table-dense" style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead style={{ position: "sticky", top: 0, background: "var(--bg-1)", zIndex: 1 }}>
              <tr style={{ borderBottom: "1px solid var(--line-strong)", color: "var(--fg-3)", fontVariantNumeric: "tabular-nums", fontSize: 11.5 }}>
                <th style={{ textAlign: "right", padding: "10px 8px", width: 36 }}>#</th>
                <th style={{ textAlign: "left",  padding: "10px 8px" }}>Insumo</th>
                <th style={{ textAlign: "left",  padding: "10px 8px" }}>Categoria</th>
                <th style={{ textAlign: "right", padding: "10px 8px" }}>Qtd</th>
                <th style={{ textAlign: "left",  padding: "10px 8px" }}>Un</th>
                <th style={{ textAlign: "right", padding: "10px 8px" }}>Custo un.</th>
                <th style={{ textAlign: "right", padding: "10px 8px", color: "var(--fg-0)" }}>Valor total</th>
                <th style={{ textAlign: "right", padding: "10px 8px" }}>Mín / Máx</th>
                <th style={{ textAlign: "left",  padding: "10px 8px" }}>Status</th>
                <th style={{ textAlign: "left",  padding: "10px 8px" }}>Fornecedor</th>
                <th style={{ textAlign: "left",  padding: "10px 8px" }}>Validade</th>
                <th style={{ textAlign: "center", padding: "10px 8px" }} title="Compõe CMV">CMV</th>
                <th style={{ textAlign: "center", padding: "10px 8px" }} title="Mínimo automático ativo">Auto</th>
              </tr>
            </thead>
            <tbody>
              {top.map((it, idx) => (
                <tr key={it.id || idx} style={{ borderBottom: "1px solid var(--line-soft)" }}>
                  <td style={{ textAlign: "right", padding: "8px 8px", fontVariantNumeric: "tabular-nums", color: "var(--fg-3)", fontSize: 12 }}>{idx + 1}</td>
                  <td style={{ padding: "8px 8px" }}>
                    <div style={{ color: "var(--fg-0)", fontWeight: 500 }}>{it.name}</div>
                    {it.code && (
                      <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 1 }}>{it.code}</div>
                    )}
                    {it.notes && (
                      <div style={{ fontSize: 12, color: "var(--fg-3)", marginTop: 2, maxWidth: 260, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={it.notes}>
                        {it.notes}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: "8px 8px", color: "var(--fg-2)" }}>{it.cat || "—"}</td>
                  <td style={{ padding: "8px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--fg-1)" }}>{fmtNum(it.qty)}</td>
                  <td style={{ padding: "8px 8px", color: "var(--fg-3)", fontSize: 11 }}>{it.unit || "—"}</td>
                  <td style={{ padding: "8px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--fg-1)" }}>{fmtBRL(it.cost)}</td>
                  <td style={{ padding: "8px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--fg-0)", fontWeight: 500 }}>{fmtBRL(it._value)}</td>
                  <td style={{ padding: "8px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", color: "var(--fg-2)", fontSize: 12 }}>
                    {fmtNum(it.reorder, 1)} / {it.max != null ? fmtNum(it.max, 1) : "—"}
                  </td>
                  <td style={{ padding: "8px 8px" }}>
                    <span style={{
                      display: "inline-block", padding: "2px 7px", borderRadius: 99,
                      fontVariantNumeric: "tabular-nums", fontSize: 11.5, 
                      color: statusTone(it.status),
                      border: `1px solid ${statusTone(it.status)}`,
                      background: "transparent",
                    }}>{statusLabel(it.status)}</span>
                  </td>
                  <td style={{ padding: "8px 8px", color: "var(--fg-2)" }}>{it.supplier || "—"}</td>
                  <td style={{ padding: "8px 8px", color: "var(--fg-2)", fontVariantNumeric: "tabular-nums", fontSize: 12 }}>{fmtDate(it.exp)}</td>
                  <td style={{ padding: "8px 8px", textAlign: "center", color: it.composeCmv ? "var(--ok)" : "var(--fg-3)" }}>
                    {it.composeCmv ? "✓" : "—"}
                  </td>
                  <td style={{ padding: "8px 8px", textAlign: "center", color: it.autoMin ? "var(--ok)" : "var(--fg-3)" }}>
                    {it.autoMin ? "✓" : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

window.Stock = Stock;
window.Tabs = Tabs;
window.WastesView = WastesView;
window.SuppliersView = SuppliersView;   // reusado na aba Fornecedores mobile
window.CategoriesView = CategoriesView; // reusado na aba Categorias mobile
window.WasteEntryModal = WasteEntryModal;
window.StockTopValueModal = StockTopValueModal;
window.StockScaleBar = StockScaleBar; // reusado no detalhe do item mobile
window.PriceHistory = PriceHistory;   // idem
window.AutoMinMaxSelector = AutoMinMaxSelector; // idem
window.StockFavButton = StockFavButton; // idem
window.StockFavCard = StockFavCard;     // quadros de favoritos no estoque mobile
// Redesign 2026-12 · peças compartilhadas com o estoque mobile.
Object.assign(window, { StockItemDetailBody, SK_ST, skStockActivity, skStockDecorate, skCostDelta, SkLevelBar, SkPill, StockRepoModal, StockAdjustModal, StockAlertsCard });

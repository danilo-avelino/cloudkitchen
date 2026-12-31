// Requests page — Kanban Pendente → Separada → Entregue
import { useSupplyBoard, openDistribution } from "./supply-board.jsx";

// Formata timestamps (requested_at / separated_at / delivered_at) para a coluna da Lista.
// Mesmo dia → "HH:mm". Outro dia → "dd/mm HH:mm". Sem valor → "—".
function fmtReqStamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear()
               && d.getMonth()    === today.getMonth()
               && d.getDate()     === today.getDate();
  const hhmm = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return hhmm;
  const ddmm = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
  return `${ddmm} ${hhmm}`;
}
// Tooltip: data + hora completas em pt-BR
function fmtReqStampTitle(iso) {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

// Programa do Windows que imprime as requisições sozinho (windows/impressao-requisicoes).
async function downloadRequestPrinter() {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}impressao-requisicoes.exe`, { cache: "no-store" });
    if (!res.ok) throw new Error(res.status);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = "Impressao de Requisicoes.exe";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    window.showToast?.("Baixado. Abra o arquivo no computador da impressora. Se o Windows avisar, clique em Mais informações e em Executar assim mesmo.", { tone: "ok", ttl: 12000 });
  } catch {
    window.showToast?.("Não foi possível baixar. Confira a internet e tente de novo.", { tone: "crit", ttl: 5000 });
  }
}

// pdv: dentro do PDV do Windows, que não tem a tela de Estoque para onde o alerta de pendências manda.
function Requests({ scope, pdv }) {
  // Sem o módulo Estoque: só as próprias requisições (a RLS já filtra), sem
  // separar, entregar, voltar, imprimir a separação ou excluir.
  const ownOnly = window.requestsOwnOnly();
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  // Lançamentos existentes com status "approved" são tratados como "pending" no novo fluxo
  const [items, setItems] = useState(() =>
    MOCK.REQUESTS.map((r) => r.status === "approved" ? { ...r, status: "pending" } : r)
  );
  const [stockItems, setStockItems] = useState(MOCK.STOCK_ITEMS || []);
  const [tenantId, setTenantId] = useState(null);
  // Nome do tenant para o cabeçalho do cupom · começa pela sessão salva e é
  // atualizado com o valor ao vivo do DB no carregamento.
  const [tenantName, setTenantName] = useState(() => {
    try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1"))?.tenantName || ""; }
    catch { return ""; }
  });
  const [source, setSource]     = useState("mock");
  // Nome dos membros do tenant por user_id — resolve requested_by (conta logada
  // que criou a requisição) pra exibição ao lado do solicitante digitado.
  const [memberNames, setMemberNames] = useState({});
  const [pageLoading, setPageLoading] = useState(true);
  const [view, setView] = useState("kanban"); // kanban | list | history
  const [creating, setCreating] = useState(false);
  const [editingReq, setEditingReq] = useState(null);
  const [printingReq, setPrintingReq] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  // Requisições com avanço de status em andamento — bloqueia duplo clique em
  // "Separar"/"Confirmar entrega" (ref p/ guard síncrono + state p/ desabilitar o botão).
  const advancingRef = useRef(new Set());
  const [advancingIds, setAdvancingIds] = useState(() => new Set());
  // Voltar "separada" → "pendente" (clicaram em Separar sem querer). Guard de
  // duplo-clique + requisição aguardando confirmação no diálogo.
  const revertingRef = useRef(new Set());
  const [revertingIds, setRevertingIds] = useState(() => new Set());
  const [confirmRevert, setConfirmRevert] = useState(null);
  // Solicitações de insumo vindas da Produção. Não são kitchen_requests: a
  // baixa delas não pertence a nenhuma marca (viraria CMV em dobro, já que a
  // marca depois requisita o transformado). Ficam num estado à parte e só
  // dividem o quadro — pendente → separada → entregue, mesmo ritual.
  const [prodOrders, setProdOrders] = useState([]);
  const [editingProd, setEditingProd] = useState(null);  // ajuste da separação
  // Pedidos das unidades, na central. Mesmo quadro, com o aviso "Distribuição".
  const supply = useSupplyBoard({ tenantId, online: dbStatus.isOnline, hidden: ownOnly, stockItems, onStock: setStockItems });

  // Carrega do DB quando online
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
        if (ctx?.tenant?.name) setTenantName(ctx.tenant.name);
        if (!tid) return;
        const [reqRes, stockRes, memRes, prodRes] = await Promise.all([
          dbListKitchenRequests(tid, { limit: 100 }),
          dbListStockItems(tid),
          dbListMembers(tid).catch(() => ({ data: null })),
          dbListProductionOrders(tid).catch(() => ({ data: null })),
        ]);
        if (cancelled) return;
        if (memRes?.data) {
          setMemberNames(Object.fromEntries(memRes.data.map((m) => [m.userId, m.name])));
        }
        if (prodRes?.data) setProdOrders(prodRes.data);
        // Falha na leitura das ordens é silenciosa por natureza (a lista só fica
        // vazia) — e "solicitei e não chegou" é exatamente o sintoma. Grita.
        else if (prodRes?.error) {
          console.error("[requests] produção não carregou:", prodRes.error);
          window.showToast?.(
            `Solicitações da produção não carregaram: ${prodRes.error.message || prodRes.error}`,
            { tone: "crit", ttl: 8000 },
          );
        }
        if (reqRes.data && reqRes.source === "db") {
          setItems(reqRes.data);
          setSource("db");
        }
        if (stockRes.data && stockRes.source === "db") {
          setStockItems(stockRes.data);
        } else if (stockRes.source === "db") {
          setStockItems([]); // DB online porém sem insumos cadastrados
        }
      } finally {
        if (!cancelled) setPageLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  // Realtime · atualiza itens quando kitchen_requests muda no DB
  useEffect(() => {
    if (!dbStatus.isOnline || !tenantId) return;
    return dbSubscribeTable("kitchen_requests", tenantId, async () => {
      const { data, source: src } = await dbListKitchenRequests(tenantId, { limit: 100 });
      if (data && src === "db") setItems(data);
    });
  }, [dbStatus.isOnline, tenantId]);

  // Realtime das solicitações da Produção — quem cria é a outra tela, então o
  // quadro precisa ver a ordem aparecer sem reload.
  useEffect(() => {
    if (!dbStatus.isOnline || !tenantId) return;
    return dbSubscribeTable("production_orders", tenantId, async () => {
      const { data } = await dbListProductionOrders(tenantId);
      if (data) setProdOrders(data);
    });
  }, [dbStatus.isOnline, tenantId]);

  // Quando setamos uma requisição p/ impressão, esperamos o React commitar o
  // template, abrimos o diálogo nativo de impressão, e limpamos depois.
  useEffect(() => {
    if (!printingReq) return;
    const { id, isProduction, isSupply } = printingReq;
    let cancelled = false;
    const t = setTimeout(async () => {
      // Marca ANTES de imprimir: window.print() bloqueia até o diálogo fechar e
      // nada garante que o que vem depois rode (ver o guard de impressão em
      // useIsMobile). No banco, para o programa do Windows não imprimir de novo.
      const { error } = source === "db" ? await dbMarkRequestPrinted(id, { isProduction, isSupply }) : {};
      if (cancelled) return;
      if (error) window.showToast(`Não foi possível marcar como impressa: ${error.message}`, { tone: "warn", ttl: 5000 });
      else (isSupply ? supply.setRequests : isProduction ? setProdOrders : setItems)((prev) => prev.map((r) => r.id === id ? { ...r, printedAt: new Date().toISOString() } : r));
      window.print();
      setPrintingReq(null);
    }, 60);
    return () => { cancelled = true; clearTimeout(t); };
  }, [printingReq]);

  // Requisições com rateio aparecem em qualquer escopo cujas ops estejam no rateio
  const filtered = scope === "all"
    ? items
    : items.filter((r) =>
        r.op === scope ||
        (r.splits && r.splits.some((s) => s.op === scope))
      );

  const cols = [
    { id: "pending",   label: "Pendente",   tone: "warn", desc: "aguardando separação" },
    { id: "separated", label: "Separada",   tone: "info", desc: "aguarda retirada/entrega" },
    { id: "delivered", label: "Entregue",   tone: "ok",   desc: "consumo registrado" },
  ];

  // Ordens de produção normalizadas para o quadro. 'draft' sem separated_at é
  // pendente; com carimbo, separada; 'issued' pra frente já saiu do estoque, o
  // que corresponde a entregue. Elas não têm operação, então ignoram o `scope`
  // (a produção é da casa toda, não de uma marca).
  const prodCards = useMemo(() => {
    if (ownOnly) return [];
    const todayStr = new Date().toDateString();
    // Draft não tem custo no banco: unit_cost/line_cost só são gravados no
    // snapshot da entrega. Até lá, estima pelo custo atual do insumo.
    const costById = {};
    (stockItems || []).forEach((s) => { costById[s.id] = s.cost || 0; });
    return (prodOrders || [])
      .map((o) => {
        const status = o.status === "draft"
          ? (o.separatedAt ? "separated" : "pending")
          : (o.status === "issued" || o.status === "completed") ? "delivered" : null;
        if (!status) return null;   // cancelled fica fora do quadro
        // Entregues só do dia corrente, igual às requisições de cozinha.
        if (status === "delivered" && new Date(o.issuedAt || o.createdAt).toDateString() !== todayStr) return null;
        const totalNum = o.totalInputCost != null
          ? o.totalInputCost
          : (o.inputs || []).reduce((s, l) => s + l.qty * (costById[l.itemId] || 0), 0);
        return {
          id: o.id, code: o.code, isProduction: true, status, team: o.teamName,
          items: (o.inputs || []).map((l) => [l.name, `${l.qty.toLocaleString("pt-BR")} ${l.unit}`, l.itemId]),
          itemsCount: (o.inputs || []).length,
          totalNum,
          total: "R$ " + (totalNum || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          notes: o.notes,
          requestedAt: o.createdAt,
          separatedAt: o.separatedAt,
          deliveredAt: o.issuedAt,
          printedAt: o.printedAt,
          order: o,
        };
      })
      .filter(Boolean)
      .sort((a, b) => new Date(a.requestedAt) - new Date(b.requestedAt));
  }, [prodOrders, stockItems, ownOnly]);

  const advance = async (id) => {
    // Guard síncrono (ref) contra duplo clique — o state ainda não re-renderizou
    // entre os dois cliques; o ref bloqueia na hora.
    if (advancingRef.current.has(id)) return;
    const order = ["pending", "separated", "delivered"];
    const cur = items.find((r) => r.id === id);
    if (!cur) return;
    const next = order[Math.min(order.indexOf(cur.status) + 1, order.length - 1)];
    if (next === cur.status) return;
    advancingRef.current.add(id);
    setAdvancingIds(new Set(advancingRef.current));
    try {

    const nowIso = new Date().toISOString();
    const stampPatch = next === "separated" ? { separatedAt: nowIso }
                     : next === "delivered" ? { deliveredAt: nowIso }
                     : {};
    setItems((prev) => prev.map((r) => r.id === id ? { ...r, status: next, ...stampPatch } : r));

    // Persiste status no DB se conectado
    if (source === "db") {
      const { error } = await dbUpdateKitchenRequestStatus(id, next);
      if (error) {
        // Rollback (status + timestamp otimista)
        setItems((prev) => prev.map((r) => r.id === id ? { ...r, status: cur.status, separatedAt: cur.separatedAt, deliveredAt: cur.deliveredAt } : r));
        window.showToast(`Erro ao atualizar status: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
    }

    if (next === "delivered") {
      // Baixa automática do estoque · cada item da requisição vira saída.
      // A baixa acontece NA ENTREGA: no MOCK o front aplica abaixo; no DB o
      // trigger tg_kitchen_requests_delivery gera as saídas. O frontend só
      // re-busca qty para refletir na UI.
      let moved = 0, missed = 0;
      const missedNames = [];
      const dbOn = source === "db" && tenantId;
      for (const entry of cur.items) {
        const [name, rawQty, stockId] = entry;
        const { qty } = parseQtyText(rawQty);
        if (qty <= 0) continue;
        let stockItem = stockId ? stockItems.find((s) => s.id === stockId) : null;
        if (!stockItem) stockItem = findStockItemByName(name, stockItems);
        if (!stockItem) { missed++; missedNames.push(name); continue; }
        // No modo MOCK, aplica a saída direto; no modo DB o trigger já fez isso.
        if (!dbOn) {
          applyStockMovement(stockItem, -qty);
        }
        moved++;
      }
      if (dbOn) {
        // Re-fetch p/ atualizar qty exibidas nos pickers (refletindo o que o trigger fez)
        const { data } = await dbListStockItems(tenantId);
        if (data) setStockItems(data);
      }
      const baseMsg = `Requisição ${id} entregue · ${moved} insumo(s) baixado(s) do estoque`;
      window.showToast(
        missed > 0
          ? `${baseMsg} · ${missed} sem match (${missedNames.slice(0, 2).join(", ")}${missed > 2 ? "…" : ""})`
          : baseMsg,
        { tone: missed > 0 ? "warn" : "ok", ttl: 4500 },
      );
    } else {
      const label = { separated: "separada" }[next] || next;
      window.showToast(`Requisição ${id} ${label}`, { tone: "ok" });
    }

    } finally {
      advancingRef.current.delete(id);
      setAdvancingIds(new Set(advancingRef.current));
    }
  };

  // Avança uma solicitação da Produção. Separar é só carimbo; entregar chama o
  // issue da ordem, e é o trigger do banco que baixa os insumos (com
  // reference_type='production_order', fora do CMV das marcas) e congela o
  // custo que vai ser rateado na devolução.
  const advanceProd = async (card) => {
    const id = card.id;
    if (advancingRef.current.has(id)) return;
    advancingRef.current.add(id);
    setAdvancingIds(new Set(advancingRef.current));
    try {
      const sess = await dbGetSession();
      const uid = sess?.user?.id;
      if (card.status === "pending") {
        const { error } = await dbSeparateProductionOrder(id, uid);
        if (error) throw error;
        window.showToast(`Produção ${card.code} separada`, { tone: "ok" });
      } else if (card.status === "separated") {
        const { error } = await dbIssueProductionOrder(id, uid);
        if (error) throw error;
        window.showToast(
          `Produção ${card.code} entregue · ${card.itemsCount} insumo(s) baixado(s) — aguardando devolução`,
          { tone: "ok", ttl: 5000 },
        );
        // A baixa mudou os saldos: re-busca para os pickers não mentirem.
        const { data } = await dbListStockItems(tenantId);
        if (data) setStockItems(data);
      }
      const { data: fresh } = await dbListProductionOrders(tenantId);
      if (fresh) setProdOrders(fresh);
    } catch (e) {
      window.showToast(`Erro: ${e.message || e}`, { tone: "crit", ttl: 5000 });
    } finally {
      advancingRef.current.delete(id);
      setAdvancingIds(new Set(advancingRef.current));
    }
  };

  // Volta "separada" → "pendente" numa solicitação da Produção. Nada a estornar:
  // a baixa dela só acontece na entrega.
  const revertProd = async (card) => {
    const id = card.id;
    if (revertingRef.current.has(id)) return;
    revertingRef.current.add(id);
    setRevertingIds(new Set(revertingRef.current));
    try {
      const { error } = await dbUnseparateProductionOrder(id);
      if (error) throw error;
      const { data: fresh } = await dbListProductionOrders(tenantId);
      if (fresh) setProdOrders(fresh);
      window.showToast(`Produção ${card.code} voltou para pendente`, { tone: "ok" });
    } catch (e) {
      window.showToast(`Erro ao voltar: ${e.message || e}`, { tone: "crit", ttl: 4500 });
    } finally {
      revertingRef.current.delete(id);
      setRevertingIds(new Set(revertingRef.current));
    }
  };

  // Volta "separada" → "pendente". Como a baixa só ocorre na entrega, voltar não
  // mexe no estoque (não há o que estornar). Confirmação é pedida antes, no card.
  const revert = async (id) => {
    if (revertingRef.current.has(id)) return;
    const cur = items.find((r) => r.id === id);
    if (!cur || cur.status !== "separated") return;
    revertingRef.current.add(id);
    setRevertingIds(new Set(revertingRef.current));
    try {
      setItems((prev) => prev.map((r) => r.id === id ? { ...r, status: "pending", separatedAt: null } : r));
      if (source === "db") {
        const { error } = await dbUpdateKitchenRequestStatus(id, "pending");
        if (error) {
          setItems((prev) => prev.map((r) => r.id === id ? { ...r, status: cur.status, separatedAt: cur.separatedAt } : r));
          window.showToast(`Erro ao voltar para pendente: ${error.message}`, { tone: "crit", ttl: 4500 });
          return;
        }
      }
      window.showToast(`Requisição ${cur.code || id} voltou para pendente`, { tone: "ok" });
    } finally {
      revertingRef.current.delete(id);
      setRevertingIds(new Set(revertingRef.current));
    }
  };

  const handleEditSave = async (id, draft) => {
    // Persiste no Supabase ANTES de atualizar o state — assim o trigger de baixa
    // (separated → estoque) consome os itens corretos quando o usuário avançar.
    if (source === "db") {
      const { error } = await dbReplaceKitchenRequestItems(id, draft.lines, { notes: draft.notes });
      if (error) {
        window.showToast(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      if (tenantId) {
        const { data: refreshed } = await dbListKitchenRequests(tenantId, { limit: 100 });
        if (refreshed) setItems(refreshed);
      }
      setEditingReq(null);
      window.showToast(`Requisição ${id} atualizada`, { tone: "ok" });
      return;
    }
    // Fallback MOCK
    setItems((prev) => prev.map((r) => {
      if (r.id !== id) return r;
      const lineCosts = draft.lines.map((ln) => parseFloat(String(ln.estCost).replace(",", ".")));
      const allHaveCost = lineCosts.every((c) => Number.isFinite(c) && c > 0);
      const newTotal = allHaveCost
        ? "R$ " + lineCosts.reduce((s, c) => s + c, 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : r.total;
      return {
        ...r,
        items: draft.lines.map((ln) => [ln.name, ln.qty, ln.stock_item_id || null]),
        itemsCount: draft.lines.length,
        total: newTotal,
        notes: draft.notes,
      };
    }));
    setEditingReq(null);
    window.showToast(`Requisição ${id} atualizada`, { tone: "ok" });
  };

  // Exclui requisição (usado quando o usuário zera todos os itens no editor)
  const handleEditDelete = async (id) => {
    if (source === "db") {
      const { error } = await dbDeleteKitchenRequest(id);
      if (error) {
        window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
    }
    setItems((prev) => prev.filter((r) => r.id !== id));
    setEditingReq(null);
    window.showToast(`Requisição ${id} excluída`, { tone: "ok" });
  };

  const handleCreate = async (draft) => {
    if (source === "db" && tenantId) {
      const code = `REQ-${Date.now().toString(36).slice(-6).toUpperCase()}`;
      const { data, error } = await dbInsertKitchenRequest(tenantId, {
        op:        draft.op,
        code,
        priority:  draft.priority,
        by:        draft.by || "Cozinha",
        notes:     draft.notes || null,
        splits:    draft.splits || null,
        items:     draft.lines.map((ln) => ({
          name:          ln.name,
          stock_item_id: ln.stock_item_id || null,
          qty:           parseFloat(String(ln.qty).replace(/[^\d.,]/g, "").replace(",", ".")) || 1,
          unit:          String(ln.qty).match(/[a-zA-Zçãáéíóú]+\s*$/)?.[0]?.trim() || "un",
          estCost:       parseFloat(String(ln.estCost).replace(",", ".")) || 0,
        })),
      });
      if (error) {
        window.showToast(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 });
        return;
      }
      // Recarrega a lista pra ter a versão completa do banco
      const { data: refreshed } = await dbListKitchenRequests(tenantId, { limit: 100 });
      if (refreshed) setItems(refreshed);
      setCreating(false);
      const sharedMsg = draft.splits && draft.splits.length > 1
        ? ` · custo rateado entre ${draft.splits.length} operações`
        : "";
      window.showToast(`Requisição ${code} criada no Supabase${sharedMsg}`, { tone: "ok" });
      return;
    }
    // Fallback MOCK
    const nextNum = items.reduce((max, r) => {
      const n = parseInt(String(r.id).replace(/\D/g, ""), 10);
      return Number.isFinite(n) && n > max ? n : max;
    }, 0) + 1;
    const id = `REQ-${String(nextNum).padStart(4, "0")}`;
    const total = draft.lines.reduce((s, ln) => s + (parseFloat(ln.estCost) || 0), 0);
    const fmt = "R$ " + total.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const now = new Date();
    const at = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

    // Se vier rateio, materializa valor por operação
    const splits = draft.splits ? draft.splits.map((s) => ({
      op: s.op,
      pct: s.pct,
      value: Number(((s.pct / 100) * total).toFixed(2)),
    })) : null;

    const newReq = {
      id,
      op: draft.op,           // operação primária (mesmo quando rateado)
      at,
      by: draft.by || "Cozinha",
      itemsCount: draft.lines.length,
      total: fmt,
      status: "pending",
      priority: draft.priority,
      age: "agora",
      items: draft.lines.map((ln) => [ln.name, ln.qty, ln.stock_item_id || null]),
      splits,
      notes: draft.notes || null,
    };
    setItems((prev) => [newReq, ...prev]);
    setCreating(false);

    if (splits) {
      const opNames = splits.map((s) => MOCK.opById(s.op).short).join(" / ");
      window.showToast(`Requisição ${id} criada · custo rateado entre ${opNames}`, { tone: "ok", ttl: 4000 });
    } else {
      window.showToast(`Requisição ${id} criada · aguardando aprovação`, { tone: "ok" });
    }
  };

  // Requisições, Produção e Distribuição: o cabeçalho e a aba Lista contam tudo o que o quadro mostra.
  const listed = [...prodCards, ...supply.cards, ...filtered];
  const pendingCount = listed.filter((r) => r.status === "pending").length;
  // Contagem de hoje · só o que tem timestamp do dia civil corrente
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const todayCount = listed.filter((r) => {
    const iso = r.requestedAt || r.requested_at || r.created_at;
    return iso && new Date(iso) >= startOfToday;
  }).length;
  // Contagem por coluna · mesmo critério do quadro (Entregue = só as de hoje)
  const colCounts = (() => {
    const todayStr = new Date().toDateString();
    const out = {};
    for (const col of cols) {
      out[col.id] = filtered.filter((r) => {
        if (r.status !== col.id) return false;
        if (col.id !== "delivered") return true;
        const t = r.deliveredAt || r.requestedAt;
        return !!t && new Date(t).toDateString() === todayStr;
      }).length + [...prodCards, ...supply.cards].filter((c) => c.status === col.id).length;
    }
    return out;
  })();

  if (pageLoading) return <PageLoading label="Carregando requisições…" variant="cards" />;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "28px 32px 16px", display: "flex", flexDirection: "column", gap: 16 }}>
        <header style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
            <span className="h-eyebrow">{pendingCount} {pendingCount === 1 ? "pendente" : "pendentes"} · {todayCount} hoje</span>
            <h1 className="h-title" style={{ margin: 0 }}>{ownOnly ? "Minhas requisições" : "Requisições"}</h1>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {!pdv && !ownOnly && (
              <CkBusyButton onClick={downloadRequestPrinter} title="Programa para Windows: imprime cada requisição nova sozinho e marca como impressa">
                <I.Print size={14} />Baixar impressão automática
              </CkBusyButton>
            )}
            <button className="btn" onClick={() => setShowHistory(true)} title="Requisições por mês × operação">
              <I.Calendar size={14} />Resumo mensal
            </button>
            <button className="btn" data-variant="primary" onClick={() => setCreating(true)}>
              <I.Plus size={14} />Nova requisição
            </button>
          </div>
        </header>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <Tabs value={view} onChange={setView} options={[
            { id: "kanban", label: "Quadro" },
            { id: "list",   label: "Lista",  count: listed.length },
            { id: "history", label: "Histórico", count: filtered.filter((r) => r.status === "delivered").length },
          ]} />
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14, fontSize: 12.5, color: "var(--fg-2)" }}>
            {cols.map((col) => (
              <span key={col.id} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: `var(--${col.tone})` }} />
                <b className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{colCounts[col.id]}</b>
                {col.id === "delivered" ? "entregues hoje" : col.id === "separated" ? (colCounts[col.id] === 1 ? "separada" : "separadas") : (colCounts[col.id] === 1 ? "pendente" : "pendentes")}
              </span>
            ))}
          </div>
        </div>
      </div>

      {view === "history" ? (
        <div style={{ flex: 1, overflow: "auto", paddingBottom: 28 }}>
          <RequestsHistoryTable requests={filtered} memberNames={memberNames} onOpen={(r) => setEditingReq(r)} />
        </div>
      ) : view === "kanban" ? (
        <div style={{ flex: 1, padding: "0 32px 28px", overflow: "auto" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(280px, 1fr))", gap: 14, height: "100%" }}>
            {cols.map((col) => {
              const todayStr = new Date().toDateString();
              const colItems = filtered.filter((r) => {
                if (r.status !== col.id) return false;
                // Coluna "Entregue" mostra apenas as entregues no dia corrente
                if (col.id === "delivered") {
                  const t = r.deliveredAt || r.requestedAt;
                  if (!t) return false;
                  return new Date(t).toDateString() === todayStr;
                }
                return true;
              });
              const colProd = prodCards.filter((c) => c.status === col.id);
              const colSupply = supply.cards.filter((c) => c.status === col.id);
              return (
                <section key={col.id} aria-label={col.label} style={{ display: "flex", flexDirection: "column", background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", overflow: "hidden", minHeight: 200 }}>
                  <div style={{ padding: "14px 16px 12px", display: "flex", flexDirection: "column", gap: 2 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: `var(--${col.tone})` }} />
                      <h2 style={{ margin: 0, fontSize: 14.5, fontWeight: 600, letterSpacing: "-0.01em" }}>{col.label}</h2>
                      <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: "var(--fg-2)", background: "var(--bg-3)", borderRadius: 999, padding: "1px 8px" }}>{colItems.length + colProd.length + colSupply.length}</span>
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--fg-3)", paddingLeft: 16 }}>{col.desc}</div>
                  </div>
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10, padding: "0 10px 12px", overflow: "auto" }} className="stagger">
                    {colItems.length === 0 && colProd.length === 0 && colSupply.length === 0 && <div style={{ fontSize: 12.5, color: "var(--fg-3)", textAlign: "center", padding: "28px 12px", border: "1px dashed var(--line-strong)", borderRadius: 12 }}>Nada aqui</div>}
                    {colProd.map((c) => (
                      <ProductionRequestCard
                        key={c.id}
                        c={c}
                        onAdvance={col.id !== "delivered" ? () => advanceProd(c) : null}
                        advancing={advancingIds.has(c.id)}
                        onRevert={col.id === "separated" ? () => revertProd(c) : null}
                        reverting={revertingIds.has(c.id)}
                        onPrint={col.id === "pending" ? () => setPrintingReq(c) : null}
                        printed={!!c.printedAt}
                        onEdit={col.id === "pending" ? () => setEditingProd(c) : null}
                      />
                    ))}
                    {colSupply.map((c) => {
                      const can = supply.canSend && col.id !== "delivered";
                      return (
                        <ProductionRequestCard
                          key={c.id}
                          c={c}
                          locked={!supply.canSend}
                          onAdvance={can ? () => supply.advance(c) : null}
                          advancing={supply.busy.has(c.id)}
                          onRevert={can && col.id === "separated" ? () => supply.revert(c) : null}
                          reverting={supply.busy.has(c.id)}
                          onPrint={can && col.id === "pending" ? () => setPrintingReq(c) : null}
                          printed={!!c.printedAt}
                          onEdit={can && !pdv ? openDistribution : null}
                        />
                      );
                    })}
                    {colItems.map((r) => (
                      <RequestCard
                        key={r.id}
                        r={r}
                        userName={memberNames[r.requestedBy] || null}
                        onAdvance={() => advance(r.id)}
                        canAdvance={!ownOnly && col.id !== "delivered"}
                        advancing={advancingIds.has(r.id)}
                        onRevert={!ownOnly && col.id === "separated" ? () => setConfirmRevert(r) : null}
                        reverting={revertingIds.has(r.id)}
                        onEdit={col.id === "pending" ? () => setEditingReq(r) : null}
                        onPrint={!ownOnly && col.id === "pending" ? () => setPrintingReq(r) : null}
                        printed={!!r.printedAt}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, overflow: "auto", padding: "0 32px 28px" }}>
          <div style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", overflow: "hidden" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Operação</th>
                <th>Solicitante</th>
                <th className="num">Itens</th>
                <th className="num">Total</th>
                <th>Idade</th>
                <th>Criada</th>
                <th>Separada</th>
                <th>Entregue</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {/* Solicitações da Produção e pedidos da Distribuição primeiro — são a
                  fila da casa, não de uma marca, e por isso ignoram o filtro de operação. */}
              {[...prodCards, ...supply.cards].map((c) => {
                const can = !c.isSupply || supply.canSend;
                const busy = c.isSupply ? supply.busy.has(c.id) : advancingIds.has(c.id);
                const tone = c.status === "pending" ? "warn" : c.status === "delivered" ? "ok" : "info";
                const lbl = { pending: "Pendente", separated: "Separada", delivered: "Entregue" }[c.status];
                return (
                  <tr key={c.id}>
                    <td>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: c.isSupply ? "var(--info)" : "var(--accent-bright)" }} />
                        {c.isSupply ? "Distribuição" : "Produção"}
                      </span>
                    </td>
                    <td className="dim tnum" style={{ fontSize: 12 }}>{c.isSupply ? `${c.unit} · ${c.code}` : c.code}</td>
                    <td className="num">{c.itemsCount}</td>
                    <td className="num">{c.total}</td>
                    <td className="dim" />
                    <td className="dim tnum" style={{ fontSize: 12 }} title={fmtReqStampTitle(c.requestedAt)}>{fmtReqStamp(c.requestedAt)}</td>
                    <td className="dim tnum" style={{ fontSize: 12 }} title={fmtReqStampTitle(c.separatedAt)}>{fmtReqStamp(c.separatedAt)}</td>
                    <td className="dim tnum" style={{ fontSize: 12 }} title={fmtReqStampTitle(c.deliveredAt)}>{fmtReqStamp(c.deliveredAt)}</td>
                    <td><span className="badge" data-tone={tone}>{lbl}</span></td>
                    <td>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                        {can && c.status === "pending" && !(c.isSupply && pdv) && (
                          <button className="btn" data-variant="ghost" data-size="sm" onClick={() => (c.isSupply ? openDistribution() : setEditingProd(c))}>
                            <I.Edit size={11} />Ajustar
                          </button>
                        )}
                        {can && c.status !== "delivered" && (
                          <button className="btn" data-variant="ghost" data-size="sm" disabled={busy}
                                  onClick={() => (c.isSupply ? supply.advance(c) : advanceProd(c))}>
                            {busy ? "Carregando…" : c.status === "pending" ? "Separar" : "Entregar"} <I.ChevronR size={11} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.map((r) => {
                const isShared = !!(r.isShared || (r.splits && r.splits.length > 1));
                const op = MOCK.opById(r.op);
                const tone = r.status === "pending" ? "warn" : r.status === "delivered" ? "ok" : "info";
                const lbl = { pending: "Pendente", separated: "Separada", delivered: "Entregue" }[r.status];
                return (
                  <tr key={r.id} onClick={() => setEditingReq(r)} style={{ cursor: "pointer" }}
                      title="Clique para abrir os detalhes da requisição">
                    <td>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: isShared ? "var(--fg-4)" : op.color }} />
                        {isShared ? "Uso compartilhado" : op.name}
                      </span>
                    </td>
                    <td className="dim">
                      {r.by}
                      {memberNames[r.requestedBy] && memberNames[r.requestedBy] !== r.by && (
                        <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>
                          {memberNames[r.requestedBy]}
                        </div>
                      )}
                    </td>
                    <td className="num">{r.itemsCount}</td>
                    <td className="num">{r.total}</td>
                    <td className="dim tnum" style={{ fontSize: 12 }}>{r.age}</td>
                    <td className="dim tnum" style={{ fontSize: 12 }} title={fmtReqStampTitle(r.requestedAt)}>{fmtReqStamp(r.requestedAt)}</td>
                    <td className="dim tnum" style={{ fontSize: 12 }} title={fmtReqStampTitle(r.separatedAt)}>{fmtReqStamp(r.separatedAt)}</td>
                    <td className="dim tnum" style={{ fontSize: 12 }} title={fmtReqStampTitle(r.deliveredAt)}>{fmtReqStamp(r.deliveredAt)}</td>
                    <td><span className="badge" data-tone={tone}>{lbl}</span></td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                        {r.status === "pending" && (
                          <>
                            {!ownOnly && <button className="btn" data-variant="ghost" data-size="sm" onClick={() => setPrintingReq(r)}
                                    title={r.printedAt ? "Reimprimir (já impresso)" : "Imprimir"}>
                              {r.printedAt ? <span aria-label="já impresso">✅</span> : <I.Print size={11} />}
                            </button>}
                            <button className="btn" data-variant="ghost" data-size="sm" onClick={() => setEditingReq(r)}>
                              <I.Edit size={11} />Editar
                            </button>
                          </>
                        )}
                        {!ownOnly && r.status !== "delivered" && (
                          <button className="btn" data-variant="ghost" data-size="sm" disabled={advancingIds.has(r.id)} onClick={() => advance(r.id)}>Avançar <I.ChevronR size={11} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* Alerta de pendências de lançamento (saldo negativo) — abre ao entrar.
          Só no desktop: a tela mobile de requisição (MobileRequests) não usa este componente. */}
      {!pdv && !ownOnly && <PendingEntryAlert stockItems={source === "db" ? stockItems : []} />}

      {creating && (
        <NewRequestModal
          defaultOp={scope !== "all" ? scope : null}
          stockItems={stockItems}
          onCancel={() => setCreating(false)}
          onSubmit={handleCreate}
        />
      )}

      {editingReq && (
        <EditRequestModal
          request={editingReq}
          userName={memberNames[editingReq.requestedBy] || null}
          stockItems={stockItems}
          ownOnly={ownOnly}
          onCancel={() => setEditingReq(null)}
          onSubmit={(draft) => handleEditSave(editingReq.id, draft)}
          onDelete={() => handleEditDelete(editingReq.id)}
        />
      )}

      {editingProd && (
        <ProductionRequestEditModal
          card={prodCards.find((c) => c.id === editingProd.id) || editingProd}
          stockItems={stockItems}
          onClose={() => setEditingProd(null)}
          onSaved={async () => {
            setEditingProd(null);
            const { data } = await dbListProductionOrders(tenantId);
            if (data) setProdOrders(data);
          }}
        />
      )}

      {printingReq && <PrintTicket request={printingReq} userName={memberNames[printingReq.requestedBy] || null} tenantName={tenantName} />}

      {confirmRevert && window.ConfirmDialog && (
        <window.ConfirmDialog
          open
          tone="default"
          title="Voltar para pendente?"
          message={`A requisição ${confirmRevert.code || confirmRevert.id} volta para a coluna Pendente e poderá ser separada de novo. O estoque não é afetado (a baixa só ocorre na entrega).`}
          confirmLabel="Voltar para pendente"
          cancelLabel="Cancelar"
          onConfirm={() => { const id = confirmRevert.id; setConfirmRevert(null); revert(id); }}
          onCancel={() => setConfirmRevert(null)}
        />
      )}

      {showHistory && (
        <RequestsHistoryModal
          requests={items}
          onClose={() => setShowHistory(false)}
        />
      )}
    </div>
  );
}

// Aba Histórico · requisições entregues, com o tempo de separação
// (Pendente → Separada). Usa a mesma lista já filtrada por operação.
function _reqDur(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const min = Math.round((new Date(toIso) - new Date(fromIso)) / 60000);
  if (!(min >= 0)) return null;
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
}

function RequestsHistoryTable({ requests, memberNames, onOpen }) {
  const [q, setQ] = useState("");
  const norm = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const qq = norm(q.trim());
  const done = requests
    .filter((r) => r.status === "delivered")
    .sort((a, b) => String(b.deliveredAt || b.requestedAt || "").localeCompare(String(a.deliveredAt || a.requestedAt || "")));
  const rows = done.filter((r) => {
    if (!qq) return true;
    const op = MOCK.opById(r.op);
    return norm(r.by).includes(qq) || norm(memberNames[r.requestedBy]).includes(qq) || norm(op?.name).includes(qq) || norm(r.code || r.id).includes(qq);
  });
  return (
    <CkTableCard
      title="Requisições entregues"
      sub="Separação = tempo de Pendente até Separada · clique para ver os itens"
      right={<CkSearch value={q} onChange={setQ} placeholder="Buscar operação ou quem pediu…" width={260} />}
      cols="minmax(0,1.3fr) minmax(0,1.2fr) 70px 120px 100px 120px 110px"
      minWidth={860}
      head={[{ label: "Operação" }, { label: "Pediu" }, { label: "Itens", align: "right" }, { label: "Criada" }, { label: "Separação", align: "right" }, { label: "Entregue" }, { label: "Total", align: "right" }]}
      empty={done.length ? "Nada encontrado." : "Nenhuma requisição entregue ainda."}
      rows={rows.map((r) => {
        const isShared = !!(r.isShared || (r.splits && r.splits.length > 1));
        const op = MOCK.opById(r.op);
        const sep = _reqDur(r.requestedAt, r.separatedAt);
        return {
          key: r.id,
          onClick: () => onOpen(r),
          cells: [
            <CkDotName color={isShared ? "var(--fg-4)" : op?.color} name={isShared ? "Uso compartilhado" : op?.name || "—"} />,
            <CkCell2 main={r.by || "—"} sub={memberNames[r.requestedBy] && memberNames[r.requestedBy] !== r.by ? memberNames[r.requestedBy] : null} />,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.itemsCount}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }} title={fmtReqStampTitle(r.requestedAt)}>{fmtReqStamp(r.requestedAt)}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right", color: sep ? "var(--fg-0)" : "var(--fg-3)" }}>{sep || "—"}</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }} title={fmtReqStampTitle(r.deliveredAt)}>{fmtReqStamp(r.deliveredAt)}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right", fontWeight: 600 }}>{r.total}</span>,
          ],
        };
      })}
    />
  );
}

// Histórico de requisições — dashboard mês × operação com filtro de período.
// requestedAt no DB vem em ISO; no MOCK usamos r.at + data fictícia (created hoje).
function RequestsHistoryModal({ requests = [], onClose }) {
  const MONTH_PT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  const ops = useMemo(
    () => (MOCK.OPERATIONS || []).filter((o) => o.id !== "all"),
    []
  );

  // Normaliza data de cada request → YYYY-MM. Fallback: hoje (MOCK sem timestamp).
  const enriched = useMemo(() =>
    (requests || []).map((r) => {
      const iso = r.requestedAt || r.requested_at || r.created_at || new Date().toISOString();
      const d = new Date(iso);
      return {
        ...r,
        _date: d,
        _ym: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
      };
    }), [requests]);

  // Lista única de meses presentes nos dados, ordenada (mais novo no fim)
  const monthsAvailable = useMemo(() => {
    const set = new Set(enriched.map((r) => r._ym));
    return [...set].sort();
  }, [enriched]);

  // Filtro: "all" mostra todos os meses; senão filtra por YYYY-MM
  const [monthFilter, setMonthFilter] = useState("all");
  const filtered = useMemo(() =>
    monthFilter === "all" ? enriched : enriched.filter((r) => r._ym === monthFilter),
    [enriched, monthFilter]
  );

  // Matriz mês × operação
  // Coluna virtual para requisições compartilhadas (sem operação atribuída).
  const SHARED_KEY = "__shared__";
  const opsWithShared = useMemo(
    () => [...ops, { id: SHARED_KEY, slug: SHARED_KEY, name: "Compartilhado", short: "COMP", color: "#94a3b8" }],
    [ops]
  );

  // Resolve qualquer formato de r.op (slug ou UUID) para o id canônico (UUID) da ops list.
  // Requisição marcada como compartilhada (isShared/splits) → SHARED_KEY, ignorando a
  // operação primária (que existe só para satisfazer NOT NULL no banco).
  const resolveOpKey = (r) => {
    if (r.isShared || (r.splits && r.splits.length > 1)) return SHARED_KEY;
    const raw = r.op || r.operationId;
    if (!raw) return SHARED_KEY;
    const byId   = ops.find((o) => o.id === raw);
    if (byId) return byId.id;
    const bySlug = ops.find((o) => o.slug === raw);
    if (bySlug) return bySlug.id;
    return SHARED_KEY;
  };

  const matrix = useMemo(() => {
    const months = monthFilter === "all" ? monthsAvailable : [monthFilter];
    const rows = months.map((ym) => {
      const [y, m] = ym.split("-");
      const label = `${MONTH_PT[Number(m) - 1]}/${y.slice(-2)}`;
      const byOp = {};
      let total = 0;
      opsWithShared.forEach((op) => { byOp[op.id] = 0; });
      enriched
        .filter((r) => r._ym === ym)
        .forEach((r) => {
          byOp[resolveOpKey(r)] += 1;
          total += 1;
        });
      return { ym, label, byOp, total };
    });
    return rows;
  }, [enriched, monthsAvailable, monthFilter, opsWithShared]);

  const totals = useMemo(() => {
    const byOp = {};
    opsWithShared.forEach((op) => { byOp[op.id] = 0; });
    filtered.forEach((r) => { byOp[resolveOpKey(r)] += 1; });
    return { byOp, grand: filtered.length };
  }, [filtered, opsWithShared]);

  const fmtMonthOption = (ym) => {
    const [y, m] = ym.split("-");
    return `${MONTH_PT[Number(m) - 1]}/${y}`;
  };

  // Para shading da heatmap, pega o max para escalar opacidade
  const maxCell = useMemo(() => {
    let max = 0;
    matrix.forEach((row) => opsWithShared.forEach((op) => {
      if (row.byOp[op.id] > max) max = row.byOp[op.id];
    }));
    return max;
  }, [matrix, opsWithShared]);

  const cellBg = (v) => {
    if (!v || maxCell === 0) return "transparent";
    const intensity = 0.15 + (v / maxCell) * 0.45;
    return `rgba(var(--heat, 56, 189, 248), ${intensity.toFixed(2)})`;
  };

  return (
    <Modal
      title="Histórico de requisições"
      subtitle={`${filtered.length} requisição(ões) · ${monthsAvailable.length} ${monthsAvailable.length === 1 ? "mês com dados" : "meses com dados"}`}
      onClose={onClose}
      width={820}
      footer={<button className="btn" data-size="sm" onClick={onClose}>Fechar</button>}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {/* Filtro de mês */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span className="h-eyebrow" style={{ margin: 0 }}>Período</span>
          <select
            className="select"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
            style={{ padding: "4px 8px", fontSize: 12, minWidth: 160 }}
          >
            <option value="all">Todos os meses</option>
            {[...monthsAvailable].reverse().map((ym) => (
              <option key={ym} value={ym}>{fmtMonthOption(ym)}</option>
            ))}
          </select>
        </div>

        {/* KPIs resumo */}
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${opsWithShared.length + 1}, 1fr)`, gap: 8 }}>
          <div style={{
            padding: "10px 12px", background: "var(--bg-2)",
            border: "1px solid var(--accent-line)", borderRadius: 8,
          }}>
            <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>Total</div>
            <div style={{ fontSize: 20, color: "var(--fg-0)", fontWeight: 500, marginTop: 2 }}>{totals.grand}</div>
          </div>
          {opsWithShared.map((op) => (
            <div key={op.id} style={{
              padding: "10px 12px", background: "var(--bg-2)",
              border: "1px solid var(--line)", borderRadius: 8,
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>
                <span style={{ width: 6, height: 6, borderRadius: 50, background: op.color }} />
                {op.short || op.name}
              </div>
              <div style={{ fontSize: 18, color: "var(--fg-0)", fontWeight: 500, marginTop: 2 }}>{totals.byOp[op.id] || 0}</div>
            </div>
          ))}
        </div>

        {/* Heatmap mês × operação */}
        <div style={{ overflow: "auto", border: "1px solid var(--line-soft)", borderRadius: 8 }}>
          <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0 }}>
            <thead>
              <tr>
                <th style={{ padding: "8px 12px", textAlign: "left", fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", fontWeight: 400, background: "var(--bg-2)" }}>Mês</th>
                {opsWithShared.map((op) => (
                  <th key={op.id} style={{ padding: "8px 12px", textAlign: "center", fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", fontWeight: 400, background: "var(--bg-2)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <span style={{ width: 6, height: 6, borderRadius: 50, background: op.color }} />
                      {op.short || op.name}
                    </span>
                  </th>
                ))}
                <th style={{ padding: "8px 12px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", fontWeight: 400, background: "var(--bg-2)" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {matrix.length === 0 ? (
                <tr><td colSpan={opsWithShared.length + 2} style={{ padding: 24, textAlign: "center", fontSize: 12, color: "var(--fg-3)" }}>Sem requisições no período</td></tr>
              ) : matrix.map((row) => (
                <tr key={row.ym}>
                  <td style={{ padding: "8px 12px", borderTop: "1px solid var(--line-soft)", fontSize: 12, color: "var(--fg-0)", fontWeight: 500 }}>{row.label}</td>
                  {opsWithShared.map((op) => {
                    const v = row.byOp[op.id] || 0;
                    return (
                      <td key={op.id} style={{
                        padding: "8px 12px", borderTop: "1px solid var(--line-soft)",
                        textAlign: "center", background: cellBg(v),
                        fontVariantNumeric: "tabular-nums", fontSize: 12,
                        color: v > 0 ? "var(--fg-0)" : "var(--fg-3)", fontWeight: v > 0 ? 500 : 400,
                      }}>{v}</td>
                    );
                  })}
                  <td className="tnum" style={{ padding: "8px 12px", borderTop: "1px solid var(--line-soft)", textAlign: "right", fontSize: 12, color: "var(--fg-0)", fontWeight: 500 }}>{row.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

// Ajuste da solicitação na separação: o estoque não cobriu o pedido, então quem
// separa corrige para o que realmente saiu. Só quantidade e composição — o resto
// da ordem é da Produção. A janela é enquanto a ordem está pendente; depois de
// entregue o insumo já baixou e movimento de estoque é imutável.
function ProductionRequestEditModal({ card, stockItems, onClose, onSaved }) {
  const StockItemPicker = window.StockItemPicker;
  const rawItems = (stockItems || []).filter((i) => i.itemKind !== "transformed");
  const byId = {};
  (stockItems || []).forEach((i) => { byId[i.id] = i; });

  const [lines, setLines] = useState(() =>
    (card.order.inputs || []).map((l) => ({
      itemId: l.itemId,
      qty: String(l.qty).replace(".", ","),
      original: l.qty,
    }))
  );
  const [saving, setSaving] = useState(false);

  const parse = (s) => {
    if (s == null) return 0;
    const n = parseFloat(String(s).trim().replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) ? n : 0;
  };
  const setLine = (i, patch) => setLines((cur) => cur.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const dropLine = (i) => setLines((cur) => cur.filter((_, k) => k !== i));

  const valid = lines
    .map((l) => ({ ...l, item: byId[l.itemId], qtyN: parse(l.qty) }))
    .filter((l) => l.item && l.qtyN > 0);
  const total = valid.reduce((s, l) => s + l.qtyN * (l.item.cost || 0), 0);
  const overStock = valid.filter((l) => l.qtyN > (l.item.qty || 0));

  // Prévia do reajuste do esperado — mesma regra do banco (insumo mais limitante).
  const ratio = (() => {
    let r = null;
    for (const prev of card.order.inputs || []) {
      if (!(prev.qty > 0)) continue;
      const now = valid.find((l) => l.item.id === prev.itemId);
      const x = (now ? now.qtyN : 0) / prev.qty;
      r = r == null ? x : Math.min(r, x);
    }
    return r;
  })();
  const willRescale = ratio != null && ratio > 0 && Math.abs(ratio - 1) > 0.0001;

  const save = async () => {
    if (saving || valid.length === 0) return;
    setSaving(true);
    try {
      const { error } = await dbReplaceProductionOrderInputs(
        card.id,
        valid.map((l) => ({ itemId: l.item.id, name: l.item.name, qty: l.qtyN, unit: l.item.unit })),
      );
      if (error) throw error;
      window.showToast(`Solicitação ${card.code} ajustada`, { tone: "ok" });
      onSaved();
    } catch (e) {
      window.showToast(`Erro ao ajustar: ${e.message || e}`, { tone: "crit", ttl: 6000 });
      setSaving(false);
    }
  };

  const lineStyle = { display: "grid", gridTemplateColumns: "1fr 110px 90px 28px", gap: 8, alignItems: "center" };

  return (
    <Modal
      title={`Ajustar separação · ${card.code}`}
      subtitle="Corrija para o que realmente saiu do estoque. A Produção passa a ver essas quantidades, e é sobre elas que o custo é congelado na entrega."
      width={680}
      onClose={saving ? undefined : onClose}
      footer={(
        <>
          <button type="button" className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
          <button type="button" className="btn" data-variant="primary" data-size="sm"
                  onClick={save} disabled={saving || valid.length === 0}>
            {saving ? "Carregando…" : "Salvar ajuste"}
          </button>
        </>
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {lines.map((l, i) => {
            const item = byId[l.itemId];
            const qtyN = parse(l.qty);
            const cut = l.original != null && qtyN > 0 && qtyN < l.original;
            return (
              <div key={i} style={lineStyle}>
                <StockItemPicker
                  items={rawItems} value={l.itemId}
                  placeholder="Selecione um insumo…"
                  disabledIds={lines.map((x) => x.itemId).filter(Boolean)}
                  onChange={(id) => setLine(i, { itemId: id })} />
                <input className="input tnum" inputMode="decimal" value={l.qty}
                  placeholder={`Qtd${item ? ` (${item.unit})` : ""}`}
                  onChange={(e) => setLine(i, { qty: e.target.value })}
                  style={{ textAlign: "right", borderColor: cut ? "var(--warn-line)" : undefined }} />
                <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums", textAlign: "right", color: "var(--fg-3)" }}
                      title={item ? `Saldo em estoque: ${(item.qty || 0).toLocaleString("pt-BR")} ${item.unit}` : undefined}>
                  {item ? `saldo ${(item.qty || 0).toLocaleString("pt-BR")}` : "—"}
                </span>
                <button type="button" className="btn" data-variant="ghost" data-size="sm" title="Remover insumo"
                        onClick={() => dropLine(i)}><I.X size={11} /></button>
              </div>
            );
          })}
        </div>
        <button type="button" className="btn" data-size="sm"
                onClick={() => setLines((cur) => [...cur, { itemId: "", qty: "", original: null }])}>
          <I.Plus size={12} /> Adicionar insumo
        </button>

        {overStock.length > 0 && (
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "9px 12px", borderRadius: 8,
                        background: "var(--warn-soft)", border: "1px solid var(--warn-line)" }}>
            <I.AlertTriangle size={14} style={{ color: "var(--warn)", flexShrink: 0, marginTop: 1 }} />
            <div style={{ fontSize: 11.5, color: "var(--fg-1)", lineHeight: 1.5 }}>
              Ainda acima do saldo: {overStock.map((l) => `${l.item.name} (tem ${(l.item.qty || 0).toLocaleString("pt-BR")} ${l.item.unit})`).join(", ")}.
              {" "}Na entrega o estoque fica negativo.
            </div>
          </div>
        )}

        {willRescale && (
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "9px 12px", borderRadius: 8,
                        background: "var(--bg-2)", border: "1px solid var(--line)" }}>
            <I.Check size={14} style={{ color: "var(--fg-3)", flexShrink: 0, marginTop: 1 }} />
            <div style={{ fontSize: 11.5, color: "var(--fg-2)", lineHeight: 1.5 }}>
              O rendimento esperado será reajustado para{" "}
              <strong style={{ color: "var(--fg-0)" }}>{(ratio * 100).toFixed(0)}%</strong> do planejado —
              proporcional ao insumo mais limitante. Sem isso a variância acusaria quebra de rendimento
              onde na verdade faltou insumo.
            </div>
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, paddingTop: 4, borderTop: "1px solid var(--line-soft)" }}>
          <span style={{ color: "var(--fg-2)" }}>Custo estimado dos insumos</span>
          <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--fg-0)", fontWeight: 600 }}>
            R$ {total.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>
      </div>
    </Modal>
  );
}

// Card da solicitação de insumos da Produção. Mesma linguagem visual do card de
// requisição, sem operação/rateio (a produção não é de uma marca) e sem edição
// — quem monta a lista é a tela de Produção, aqui só se separa e entrega.
// O pedido de uma unidade (c.isSupply) usa o mesmo card, com o aviso "Distribuição".
function ProductionRequestCard({ c, onAdvance, advancing, onRevert, reverting, onPrint, printed, onEdit, locked }) {
  const hint = !c.isSupply
    ? (c.status === "separated" ? "A entrega baixa os insumos e manda o lote para a fila de devolução da Produção." : null)
    : c.status === "delivered" ? "A unidade confere a chegada na Distribuição."
    : locked ? "Para separar, o login precisa do módulo Distribuição."
    : c.status === "separated" ? "A entrega baixa o estoque e manda a carga para a unidade conferir."
    : c.started ? "A separação já começou na tela de Distribuição." : null;
  return (
    <div style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 12, borderColor: c.isSupply ? "var(--info-line)" : "var(--accent-line)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ display: "inline-flex", alignItems: "center", height: 22, padding: "0 9px", borderRadius: 999, background: c.isSupply ? "var(--info-soft)" : "var(--accent-soft)", color: c.isSupply ? "var(--info)" : "var(--accent-bright)", fontSize: 12, fontWeight: 600 }}>{c.isSupply ? "Distribuição" : c.team ? `Produção ${c.team}` : "Produção"}</span>
        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{c.code}</span>
        <span style={{ flex: 1 }} />
      </div>
      {c.isSupply && (
        <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)" }}>
          {c.unit}
          {(c.day || c.isAuto) && <div style={{ fontSize: 12, fontWeight: 400, color: "var(--fg-3)", marginTop: 2 }}>{[c.day && `Entrega ${c.day}`, c.isAuto && "Pedido automático"].filter(Boolean).join(" · ")}</div>}
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {c.items.slice(0, 3).map((it, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13 }}>
            <span style={{ color: "var(--fg-1)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it[0]}</span>
            <span className="tnum" style={{ color: "var(--fg-2)", whiteSpace: "nowrap" }}>{it[1]}</span>
          </div>
        ))}
        {c.items.length > 3 && <div style={{ fontSize: 12, color: "var(--fg-3)" }}>+{c.items.length - 3} itens</div>}
      </div>
      {c.short?.length > 0 && (
        <div style={{ fontSize: 12.5, lineHeight: 1.45, color: "var(--warn)" }}>
          {c.status === "pending" && !c.started ? "Falta saldo, vai só" : "Vai com falta"}: {c.short.join(", ")}
        </div>
      )}
      {c.notes && (
        <div style={{
          padding: "8px 10px", borderRadius: 8,
          background: "var(--bg-2)", border: "1px solid var(--line)",
          fontSize: 12.5, color: "var(--fg-1)", fontStyle: "italic",
          whiteSpace: "pre-wrap", wordBreak: "break-word",
        }}>
          “{c.notes}”
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 8, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>
          {fmtReqStamp(c.requestedAt)}
        </span>
        <span style={{ flex: 1 }} />
        <span className="tnum" style={{ fontSize: 14, color: "var(--fg-0)", fontWeight: 600 }}>{c.total}</span>
      </div>
      {(onAdvance || onRevert || onPrint || onEdit) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {onRevert && (
            <button className="btn" data-variant="ghost" data-size="sm" onClick={onRevert} disabled={reverting}
                    title="Voltar esta solicitação para Pendente"
                    style={{ justifyContent: "center", display: "inline-flex", alignItems: "center", gap: 4 }}>
              {reverting ? "Voltando…" : "↩ Voltar"}
            </button>
          )}
          {onPrint && (
            <button className="btn" data-size="sm" onClick={onPrint}
                    title={printed ? "Reimprimir (já impresso)" : "Imprimir (papel térmico)"}
                    style={{ justifyContent: "center", padding: "5px 9px", display: "inline-flex", alignItems: "center", gap: 4 }}>
              <I.Print size={12} />
              {printed && <span aria-label="já impresso">✅</span>}
            </button>
          )}
          {onEdit && (
            <button className="btn" data-size="sm" onClick={onEdit}
                    title={c.isSupply ? "Mudar quantidades na tela de Distribuição" : "Faltou insumo? Ajuste para o que realmente saiu"}
                    style={{ justifyContent: "center", display: "inline-flex", alignItems: "center", gap: 4 }}>
              <I.Edit size={11} />Ajustar
            </button>
          )}
          {onAdvance && (
            <button className="btn" data-variant="primary" data-size="sm" onClick={onAdvance} disabled={advancing}
                    style={{ flex: 1, justifyContent: "center" }}>
              {advancing ? "Carregando…"
                : c.status === "pending" ? "Separar"
                : "Confirmar entrega"}
            </button>
          )}
        </div>
      )}
      {hint && <div style={{ fontSize: 12, color: "var(--fg-3)", lineHeight: 1.45 }}>{hint}</div>}
    </div>
  );
}

function RequestCard({ r, userName, onAdvance, canAdvance, advancing, onRevert, reverting, onEdit, onPrint, printed }) {
  const isShared = !!(r.isShared || (r.splits && r.splits.length > 1));
  const op = MOCK.opById(r.op);
  return (
    <div style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
        <span style={{ width: 9, height: 9, borderRadius: "50%", flex: "none", background: isShared ? "var(--fg-4)" : op.color }} />
        <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)", whiteSpace: "nowrap" }}>
          {isShared ? "Uso compartilhado" : op.name}
        </span>
        {r.by && (
          <span style={{ fontSize: 12.5, color: "var(--fg-2)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <span style={{ color: "var(--fg-3)" }}>·</span> {r.by}
            {userName && userName !== r.by && <span style={{ color: "var(--fg-3)" }}> · {userName}</span>}
          </span>
        )}
        <span style={{ flex: 1 }} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {r.items.slice(0, 3).map((it, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13 }}>
            <span style={{ color: "var(--fg-1)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it[0]}</span>
            <span className="tnum" style={{ color: "var(--fg-2)", whiteSpace: "nowrap" }}>{it[1]}</span>
          </div>
        ))}
        {r.items.length > 3 && <div style={{ fontSize: 12, color: "var(--fg-3)" }}>+{r.items.length - 3} itens</div>}
      </div>
      {r.splits && r.splits.length > 1 && (
        <div style={{
          paddingTop: 10, borderTop: "1px solid var(--line)",
          display: "flex", flexDirection: "column", gap: 6,
        }}>
          <div style={{ fontSize: 12, color: "var(--fg-3)" }}>
            Rateado entre {r.splits.length} operações
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, fontSize: 12 }}>
            {r.splits.map((s) => {
              const sop = MOCK.opById(s.op);
              return (
                <span key={s.op} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <span style={{ width: 7, height: 7, borderRadius: "50%", background: sop.color }} />
                  <span style={{ color: "var(--fg-2)" }}>{sop.short}</span>
                  <span className="tnum" style={{ color: "var(--fg-0)" }}>{s.pct}%</span>
                </span>
              );
            })}
          </div>
        </div>
      )}
      {r.notes && (
        <div style={{
          padding: "8px 10px", borderRadius: 8,
          background: "var(--bg-2)", border: "1px solid var(--line)",
          fontSize: 12.5, color: "var(--fg-1)", fontStyle: "italic",
          whiteSpace: "pre-wrap", wordBreak: "break-word",
        }}>
          “{r.notes}”
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 8, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{r.at} · {r.age}</span>
        <span style={{ flex: 1 }} />
        <span className="tnum" style={{ fontSize: 14, color: "var(--fg-0)", fontWeight: 600 }}>{r.total}</span>
      </div>
      {(canAdvance || onEdit || onPrint || onRevert) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {onRevert && (
            <button className="btn" data-variant="ghost" data-size="sm" onClick={onRevert} disabled={reverting}
                    title="Voltar esta requisição para Pendente"
                    style={{ justifyContent: "center", display: "inline-flex", alignItems: "center", gap: 4 }}>
              {reverting ? "Voltando…" : "↩ Voltar"}
            </button>
          )}
          {onPrint && (
            <button className="btn" data-size="sm" onClick={onPrint}
                    title={printed ? "Reimprimir (já impresso)" : "Imprimir (papel térmico)"}
                    style={{ justifyContent: "center", padding: "5px 9px", display: "inline-flex", alignItems: "center", gap: 4 }}>
              <I.Print size={12} />
              {printed && <span aria-label="já impresso">✅</span>}
            </button>
          )}
          {onEdit && (
            <button className="btn" data-size="sm" onClick={onEdit} style={{ flex: 1, justifyContent: "center" }}>
              <I.Edit size={11} />Editar
            </button>
          )}
          {canAdvance && (
            <button className="btn" data-variant="primary" data-size="sm" onClick={onAdvance} disabled={advancing}
                    style={{ flex: 1, justifyContent: "center" }}>
              {advancing ? "Processando…" : r.status === "pending" ? "Separar" : "Confirmar entrega"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ===== Conexão do programa do Windows (App.jsx: ?impressora=<porta>&desafio=<hash>&pc=<nome>) =====
// O programa abre esta tela no navegador. Com o login daqui, autoriza o computador e leva o código de volta
// ao próprio programa, em 127.0.0.1. Só pergunta algo a quem imprime em mais de uma unidade.
function RequestPrinterConnect({ link, user, onLogout }) {
  const dbStatus = useDbStatus();
  const canPrint = (u) => ["requests", "stock"].every((m) => getAllowedModules(u).includes(m));
  const units = (user.tenants?.length ? user.tenants : [{ id: user.tenantId, name: user.tenantName, role: user.role, modules: user.modules }])
    .filter((t) => t.id && canPrint({ tenantId: t.id, role: user.isSuperadmin ? user.role : t.role, modules: t.modules ?? null, isSuperadmin: user.isSuperadmin }));
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const connect = async (unit) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError("");
    const { data, error: err } = await dbAuthorizeRequestPrinter(unit.id, link.challenge, link.device);
    if (data?.code) { window.location.replace(`http://127.0.0.1:${link.port}/?code=${data.code}`); return; }
    busyRef.current = false;
    setError(err?.message || "Não foi possível conectar");
  };
  const only = units.length === 1 ? units[0] : null;
  useEffect(() => { if (only && dbStatus.isOnline) connect(only); }, [dbStatus.isOnline]);

  const btn = { height: 48, justifyContent: "center" };
  const [title, text] = error ? ["Não conectou", error]
    : units.length === 0 ? ["Esta conta não imprime requisições", "É preciso ter Requisições e Estoque. Entre com outra conta ou fale com o administrador."]
    : only ? ["Conectando a impressão…", `${only.name} · ${user.name}`]
    : ["Qual unidade este computador imprime?", `Você entrou como ${user.name}.`];
  return (
    <div style={{ minHeight: "100vh", display: "grid", placeContent: "center", justifyItems: "center", gap: 18, padding: 24, textAlign: "center", background: "var(--bg-0)" }}>
      <h1 className="h-title" style={{ margin: 0 }}>{title}</h1>
      <div role="status" style={{ maxWidth: 460, fontSize: 16, lineHeight: 1.45, color: "var(--fg-1)" }}>{text}</div>
      <div style={{ display: "grid", gap: 10, minWidth: 280 }}>
        {(error || !only) && units.map((u) => (
          <CkBusyButton key={u.id} variant="primary" style={btn} disabled={!dbStatus.isOnline} onClick={() => connect(u)}>{only ? "Tentar de novo" : u.name}</CkBusyButton>
        ))}
        {(error || !units.length) && <CkBusyButton style={btn} onClick={onLogout}>Entrar com outra conta</CkBusyButton>}
      </div>
    </div>
  );
}
window.RequestPrinterConnect = RequestPrinterConnect;

// ===== Cupom térmico para impressão (visível apenas em @media print) =====
// Renderizado via portal direto no <body> para escapar de containers posicionados
// do AppShell (que estavam empurrando o cupom para fora da área imprimível na ELGIN).
function PrintTicket({ request, userName, tenantName }) {
  const isShared = !!(request.isShared || (request.splits && request.splits.length > 1));
  const op = MOCK.opById(request.op);
  const headerName = (tenantName || "Cloud Kitchen").toUpperCase();

  const content = (
    <div className="print-area">
      <div className="rule-double" />
      <div className="center bold">{headerName}</div>
      <div className="center">{request.isSupply ? "Pedido de distribuição" : request.isProduction ? "Separação para produção" : "Requisição interna"}</div>
      <div className="rule-double" />

      <div className="row">
        <span>{request.isProduction || request.isSupply ? fmtReqStamp(request.requestedAt) : request.at}</span>
        {(request.isProduction || request.isSupply) && <span className="bold">{request.code}</span>}
      </div>
      {request.isSupply ? (
        <>
          <div className="bold">Para: {request.unit}</div>
          {request.day && <div className="row"><span>Entrega:</span><span className="bold">{request.day}</span></div>}
          {request.isAuto && <div>Pedido automático</div>}
        </>
      ) : request.isProduction ? (
        <div className="row">
          <span>Destino:</span>
          <span className="bold">PRODUÇÃO{request.team ? ` ${request.team.toUpperCase()}` : ""}</span>
        </div>
      ) : (
        <>
          <div className="row">
            <span>Operação:</span>
            <span className="bold">{isShared ? "COMPARTILHADO" : op.short}</span>
          </div>
          <div>{isShared ? "Uso compartilhado · custo rateado" : op.name}</div>
          <div>Solicitante: {request.by}</div>
          {userName && userName !== request.by && <div>Usuário: {userName}</div>}
        </>
      )}
      {request.notes && (
        <div style={{ marginTop: "2mm", whiteSpace: "pre-wrap" }}>
          <span className="bold">Obs.:</span> {request.notes}
        </div>
      )}

      <div className="rule" />
      <div className="bold">ITENS ({request.items.length})</div>
      <div className="rule" />

      {request.items.map(([name, qty], i) => (
        <div key={i} className="row" style={{ marginBottom: "1mm" }}>
          <span className="bold">{name}</span>
          <span style={{ whiteSpace: "nowrap" }}>{qty} - [ &nbsp;&nbsp;&nbsp; ]</span>
        </div>
      ))}

      <div className="rule-double" />
      <div className="row bold">
        <span>TOTAL ESTIMADO</span>
        <span>{request.total}</span>
      </div>

      {request.splits && request.splits.length > 1 && (
        <>
          <div className="rule" />
          <div className="bold">Rateado entre {request.splits.length} ops:</div>
          {request.splits.map((s) => {
            const sop = MOCK.opById(s.op);
            return (
              <div key={s.op} className="row">
                <span>{sop.short} ({s.pct}%)</span>
                <span>R$ {s.value.toFixed(2)}</span>
              </div>
            );
          })}
        </>
      )}

      <div className="rule-double" />
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
}

// ===== Modal de edição da requisição (somente em status pendente) =====
// Itens são travados ao catálogo de estoque · usuário pode editar qty ou
// remover linhas, mas o insumo (nome+unidade+custo) sai do MOCK.STOCK_ITEMS.
function EditRequestModal({ request, userName, onCancel, onSubmit, onDelete, ownOnly, stockItems = MOCK.STOCK_ITEMS }) {
  // Quem só edita as próprias requisições: depois de separada vira consulta, e
  // zerar todos os itens não exclui (excluir é de quem tem o Estoque).
  const readOnly = !!ownOnly && request.status !== "pending";
  const [lines, setLines] = useState(() =>
    request.items.map((entry) => {
      const [name, qtyText, stockId] = entry;
      const item = stockId ? stockItems.find((s) => s.id === stockId)
                           : (stockItems.find((s) => s.name === name) || findStockItemByName(name));
      const { qty } = parseQtyText(qtyText);
      return {
        stock_item_id: item?.id || "",
        legacyName: name, // exibe só se o item não casar mais com o estoque
        qty: String(qty || ""),
      };
    })
  );
  const [notes, setNotes] = useState(request.notes || "");

  const validLines = lines.filter((ln) => ln.stock_item_id && parseFloat(String(ln.qty).replace(",", ".")) > 0);
  // Quando todos os itens são zerados, o save vira "Excluir requisição" — assim a UX
  // permite que o usuário descarte a requisição zerando tudo em vez de ficar travado.
  const isEmpty = validLines.length === 0;
  const isShared = !!(request.isShared || (request.splits && request.splits.length > 1));
  const op = MOCK.opById(request.op);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false); // dois cliques no mesmo instante ainda leem o state antigo

  const handleSubmitClick = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (isEmpty) {
        if (onDelete) await onDelete();
      } else {
        await onSubmit({
          lines: validLines.map((ln) => buildSubmitLine(ln, stockItems)),
          notes: notes.trim() || null,
        });
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={`${readOnly ? "Requisição" : "Editar requisição"} ${request.code || request.id}`}
      subtitle={readOnly
        ? "Já foi separada pelo estoque: não pode mais ser editada."
        : "Ajuste quantidades ou remova itens · insumos vêm do catálogo do estoque."}
      onClose={onCancel}
      width={820}
      minHeight={readOnly ? undefined : "92vh"}
      footer={readOnly ? <button className="btn" data-size="sm" onClick={onCancel}>Fechar</button> : <>
        {ownOnly && isEmpty && <span style={{ fontSize: 12.5, color: "var(--fg-3)", marginRight: "auto" }}>Deixe ao menos um item na requisição.</span>}
        <button className="btn" data-size="sm" onClick={onCancel} disabled={submitting}>Cancelar</button>
        <button className="btn" data-size="sm"
                data-variant={isEmpty && !ownOnly ? "danger" : "primary"}
                disabled={submitting || (ownOnly && isEmpty)}
                onClick={handleSubmitClick}>
          {submitting
            ? (isEmpty ? "Excluindo…" : "Salvando…")
            : (isEmpty && !ownOnly ? "Excluir requisição" : "Salvar alterações")}
        </button>
      </>}
    >
      <div style={{ marginBottom: 14, display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: "var(--fg-2)" }}>
        <span style={{ width: 8, height: 8, borderRadius: 50, background: isShared ? "#94a3b8" : op.color }} />
        <span style={{ color: "var(--fg-0)", fontWeight: 500 }}>
          {isShared ? "🔗 Uso compartilhado" : op.name}
        </span>
        <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>
          {request.by}{userName && userName !== request.by ? ` · ${userName}` : ""} · {request.at}
        </span>
        <span style={{ flex: 1 }} />
        <span className="tnum" style={{ color: "var(--fg-0)" }}>{request.total}</span>
      </div>

      {readOnly ? (
        <div style={{ fontSize: 13.5 }}>
          {request.items.map(([name, qty], i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "9px 0", borderTop: "1px solid var(--line)" }}>
              <span style={{ color: "var(--fg-0)" }}>{name}</span>
              <span className="tnum" style={{ color: "var(--fg-2)", whiteSpace: "nowrap" }}>{qty}</span>
            </div>
          ))}
          {request.notes && <p style={{ margin: "12px 0 0", color: "var(--fg-2)", whiteSpace: "pre-wrap" }}>{request.notes}</p>}
        </div>
      ) : <>
        <StockLinesEditor
          lines={lines} setLines={setLines}
          allowAdd /* permite adicionar novo item na edição */
          emptyHint="Nenhum item · selecione um insumo ou cancele"
          stockItems={stockItems}
        />

        <div style={{ marginTop: 14 }}>
          <FormRow label="Observação">
            <textarea
              className="input"
              placeholder="Ex.: urgente para o jantar, entregar embalado, etc."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              style={{ resize: "vertical", minHeight: 60, fontFamily: "inherit" }}
            />
          </FormRow>
        </div>
      </>}
    </Modal>
  );
}

// Converte uma linha do formulário no formato salvo da requisição
function buildSubmitLine(ln, stockItems = MOCK.STOCK_ITEMS) {
  const item = stockItems.find((s) => s.id === ln.stock_item_id);
  const qtyN = parseFloat(String(ln.qty).replace(",", ".")) || 0;
  const unitCost = item?.cost || 0;
  const lineCost = unitCost * qtyN;
  return {
    name: item?.name || ln.legacyName || "",
    qty:  item ? `${qtyN} ${item.unit}` : String(qtyN),
    unitCost,                       // custo unitário · enviado pro DB
    estCost: lineCost.toFixed(2),   // custo da linha · uso local/UI
    stock_item_id: item?.id || null,
  };
}

// Combobox · botão que abre popover com input de busca + lista filtrada.
// O popover é renderizado via portal no document.body com position: fixed pra
// escapar do overflow:auto do modal (senão fica recortado pela borda inferior).
// Filtro por nome ou categoria, acento/case-insensitive.
function StockItemPicker({ items, value, onChange, onPicked, openSignal, disabledIds = [], unmatchedHint, placeholder = "Selecione um insumo…", emptyLabel = "Nenhum insumo encontrado" }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0, openUp: false });
  const ref = useRef(null);
  const popRef = useRef(null);
  const inputRef = useRef(null);
  const [activeIdx, setActiveIdx] = useState(0);

  const selected = items.find((it) => it.id === value) || null;

  // Abertura programática via openSignal (parent troca o valor pra disparar)
  useEffect(() => {
    if (openSignal != null && openSignal > 0) setOpen(true);
  }, [openSignal]);

  // Posiciona o popover relativo ao trigger; abre pra cima se faltar espaço embaixo.
  useEffect(() => {
    if (!open || !ref.current) return;
    const computePos = () => {
      const r = ref.current.getBoundingClientRect();
      const POP_H = 320; // altura aproximada do popover
      const spaceBelow = window.innerHeight - r.bottom;
      const openUp = spaceBelow < POP_H && r.top > POP_H;
      setPos({
        top:  openUp ? r.top - 4 : r.bottom + 4,
        left: r.left,
        width: r.width,
        openUp,
      });
    };
    computePos();
    window.addEventListener("scroll", computePos, true);
    window.addEventListener("resize", computePos);
    return () => {
      window.removeEventListener("scroll", computePos, true);
      window.removeEventListener("resize", computePos);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => {
      const t = e.target;
      const inTrigger = ref.current && ref.current.contains(t);
      const inPop     = popRef.current && popRef.current.contains(t);
      if (!inTrigger && !inPop) {
        setOpen(false); setSearch("");
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // Reset focus index quando filtra
  useEffect(() => { setActiveIdx(0); }, [search, open]);

  const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const q = norm(search.trim());
  const filtered = q
    ? items.filter((it) => norm(it.name).includes(q) || norm(it.cat).includes(q))
    : items;

  const pick = (it) => {
    if (disabledIds.includes(it.id) && it.id !== value) return;
    onChange(it.id);
    setOpen(false);
    setSearch("");
    if (onPicked) onPicked(it.id);
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") { setOpen(false); setSearch(""); return; }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const it = filtered[activeIdx];
      if (it) pick(it);
    }
  };

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button type="button" className="select"
              onClick={() => setOpen((o) => !o)}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                width: "100%", textAlign: "left", cursor: "pointer", gap: 6,
                ...(unmatchedHint && !selected ? { borderColor: "var(--warn)", color: "var(--warn)" } : null),
                ...(open ? { borderColor: "var(--accent-line)" } : null),
              }}
              title={selected?.name}>
        <span style={{
          flex: 1, minWidth: 0,
          color: selected ? "var(--fg-0)" : (unmatchedHint ? "var(--warn)" : "var(--fg-3)"),
          whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
        }}>
          {selected
            ? selected.name
            : unmatchedHint
              ? `⚠ "${unmatchedHint}" · selecione novamente`
              : placeholder}
        </span>
        <I.Chevron size={11} style={{
          color: "var(--fg-3)", flexShrink: 0,
          transform: open ? "rotate(180deg)" : null,
          transition: "transform 120ms ease",
        }} />
      </button>

      {open && ReactDOM.createPortal((
        <div ref={popRef} className={ref.current?.closest(".pdv-dark") ? "pdv-dark" : undefined} style={{
          position: "fixed",
          top: pos.openUp ? "auto" : pos.top,
          bottom: pos.openUp ? `calc(100vh - ${pos.top}px)` : "auto",
          left: pos.left, width: pos.width,
          background: "var(--bg-2)", border: "1px solid var(--line-strong)",
          borderRadius: 8, zIndex: 400,
          boxShadow: "0 12px 32px -8px rgba(0,0,0,0.55)",
          display: "flex", flexDirection: "column",
        }}>
          <div style={{ padding: 6, borderBottom: "1px solid var(--line-soft)", position: "relative" }}>
            <I.Search size={11} style={{
              position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)",
              color: "var(--fg-3)", pointerEvents: "none",
            }} />
            <input ref={inputRef} className="input" autoFocus value={search}
                   placeholder="Digite para buscar…"
                   onChange={(e) => setSearch(e.target.value)}
                   onKeyDown={onKeyDown}
                   style={{ width: "100%", paddingLeft: 26, fontSize: 12 }} />
          </div>
          <div style={{ maxHeight: 260, overflow: "auto" }}>
            {filtered.length === 0 ? (
              <div style={{ padding: 14, fontSize: 12, color: "var(--fg-3)", textAlign: "center" }}>
                {emptyLabel}
              </div>
            ) : filtered.map((it, idx) => {
              const isDisabled = disabledIds.includes(it.id) && it.id !== value;
              const isSelected = it.id === value;
              const isActive = idx === activeIdx;
              return (
                <button key={it.id} type="button"
                        onClick={() => pick(it)}
                        onMouseEnter={() => setActiveIdx(idx)}
                        disabled={isDisabled}
                        style={{
                          display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2,
                          width: "100%", textAlign: "left", border: "none",
                          padding: "6px 10px",
                          cursor: isDisabled ? "not-allowed" : "pointer",
                          background: isActive
                            ? "var(--bg-3)"
                            : isSelected ? "var(--accent-soft)" : "transparent",
                          color: isSelected ? "var(--fg-0)"
                              : isDisabled ? "var(--fg-3)"
                              : "var(--fg-1)",
                          fontSize: 12,
                          opacity: isDisabled ? 0.55 : 1,
                        }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
                    {isSelected && <I.Check size={10} style={{ color: "var(--accent-bright)" }} />}
                    <span style={{ flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {it.name}
                    </span>
                    {isDisabled && (
                      <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)" }}>
                        já adicionado
                      </span>
                    )}
                  </span>
                  <span style={{
                    fontVariantNumeric: "tabular-nums", fontSize: 11.5,
                    color: "var(--fg-3)",
                  }}>
                    {it.cat} · {it.unit}
                  </span>
                </button>
              );
            })}
          </div>
          <div style={{
            padding: "5px 10px", borderTop: "1px solid var(--line-soft)",
            fontVariantNumeric: "tabular-nums", fontSize: 11.5, color: "var(--fg-3)", display: "flex", justifyContent: "space-between",
          }}>
            <span>↑↓ navegar · enter selecionar · esc fechar</span>
            <span>{filtered.length} {filtered.length === 1 ? "item" : "itens"}</span>
          </div>
        </div>
      ), document.body)}
    </div>
  );
}

// Editor de linhas que força seleção de itens do estoque.
// Estado por linha: { stock_item_id, qty } · nome/unit/custo derivam do MOCK.
function StockLinesEditor({ lines, setLines, allowAdd, emptyHint, stockItems = MOCK.STOCK_ITEMS, firstLineOpenSignal }) {
  const setLine    = (i, k, v) => setLines(lines.map((ln, j) => j === i ? { ...ln, [k]: v } : ln));
  const removeLine = (i)        => setLines(lines.filter((_, j) => j !== i));
  const addLine    = ()         => setLines([...lines, { stock_item_id: "", qty: "" }]);

  // Atalhos teclado: ao escolher item no picker, foco vai pra qty da mesma linha.
  // Ao pressionar Enter na qty, abre o picker da próxima linha (cria se preciso).
  const qtyRefs = useRef([]);
  const [openSignals, setOpenSignals] = useState({});
  // Padrão "limpa-no-foco, restaura-no-blur": ao focar, apaga o valor pra usuário
  // digitar; se sair sem digitar nada, volta ao valor original.
  const qtyFocusBackup = useRef({});
  const onQtyFocus = (i, currentValue) => {
    qtyFocusBackup.current[i] = currentValue;
    setLine(i, "qty", "");
  };
  const onQtyBlur = (i) => {
    const saved = qtyFocusBackup.current[i];
    delete qtyFocusBackup.current[i];
    // Lê valor atual da fonte da verdade (state), não da closure de render.
    const curr = lines[i]?.qty;
    if (saved !== undefined && (curr === "" || curr === null || curr === undefined)) {
      setLine(i, "qty", saved);
    }
  };
  // Atalho externo: pai (modal) pode pedir pra abrir o picker da primeira linha
  // — usado pelo Tab no campo "Solicitante" pra ir direto ao dropdown.
  useEffect(() => {
    if (firstLineOpenSignal != null && firstLineOpenSignal > 0) {
      setOpenSignals((cur) => ({ ...cur, 0: (cur[0] || 0) + 1 }));
    }
  }, [firstLineOpenSignal]);
  const focusQty = (i) => {
    // setTimeout 0 → roda após o React commitar o re-render (input deixa de estar disabled)
    setTimeout(() => {
      const el = qtyRefs.current[i];
      if (el) { el.focus(); el.select(); }
    }, 0);
  };
  const triggerOpenPicker = (i) => {
    setOpenSignals((cur) => ({ ...cur, [i]: (cur[i] || 0) + 1 }));
  };
  const handleQtyEnter = (e, i) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const cur = lines[i];
    const qOk = cur.stock_item_id && parseFloat(String(cur.qty).replace(",", ".")) > 0;
    if (!qOk) return;
    if (i === lines.length - 1) {
      if (!allowAdd) return;
      setLines([...lines, { stock_item_id: "", qty: "" }]);
    }
    triggerOpenPicker(i + 1);
  };

  // Itens já selecionados (excluindo a linha atual) para evitar duplicar
  const usedIds = (currentIdx) =>
    new Set(lines.filter((_, j) => j !== currentIdx).map((ln) => ln.stock_item_id).filter(Boolean));

  // Catálogo ordenado por nome
  const catalog = useMemo(() =>
    [...(stockItems || [])].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
    [stockItems]
  );

  const validCount = lines.filter((ln) => ln.stock_item_id && parseFloat(String(ln.qty).replace(",", ".")) > 0).length;
  const totalEst   = lines.reduce((s, ln) => {
    const item = catalog.find((it) => it.id === ln.stock_item_id);
    const qtyN = parseFloat(String(ln.qty).replace(",", ".")) || 0;
    return s + (item ? item.cost * qtyN : 0);
  }, 0);

  return (
    <>
      <div className="h-eyebrow" style={{ marginBottom: 8 }}>Itens · {validCount}</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {lines.map((ln, i) => {
          const item = catalog.find((s) => s.id === ln.stock_item_id);
          const qtyN = parseFloat(String(ln.qty).replace(",", ".")) || 0;
          const estCost = item ? item.cost * qtyN : 0;
          const taken = usedIds(i);
          const unmatched = !item && ln.legacyName;
          return (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 90px 50px 110px 32px", gap: 10, alignItems: "center" }}>
              <StockItemPicker
                items={catalog}
                value={ln.stock_item_id}
                onChange={(id) => setLine(i, "stock_item_id", id)}
                onPicked={() => focusQty(i)}
                openSignal={openSignals[i]}
                disabledIds={Array.from(taken)}
                unmatchedHint={unmatched ? ln.legacyName : null}
              />
              <input ref={(el) => { qtyRefs.current[i] = el; }}
                     className="input tnum" value={ln.qty} placeholder="0"
                     inputMode="decimal"
                     onChange={(e) => setLine(i, "qty", e.target.value)}
                     onKeyDown={(e) => handleQtyEnter(e, i)}
                     onFocus={() => onQtyFocus(i, ln.qty)}
                     onBlur={() => onQtyBlur(i)}
                     style={{ textAlign: "right", padding: "4px 8px" }}
                     disabled={!item} />
              <span style={{
                fontVariantNumeric: "tabular-nums", fontSize: 12,
                color: item ? "var(--fg-2)" : "var(--fg-3)",
                textAlign: "center",
              }}>
                {item?.unit || "—"}
              </span>
              <span className="tnum" style={{
                fontSize: 12.5,
                color: estCost > 0 ? "var(--fg-1)" : "var(--fg-3)",
                textAlign: "right",
              }}>
                {estCost > 0 ? "R$ " + estCost.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}
              </span>
              <button type="button" className="btn" data-variant="ghost" data-size="sm"
                      onClick={() => removeLine(i)} style={{ padding: "4px 6px" }} title="Remover item"
                      disabled={lines.length === 1 && !allowAdd}>
                <I.X size={11} />
              </button>
            </div>
          );
        })}
        {allowAdd && (
          <button type="button" className="btn" data-variant="ghost" data-size="sm"
                  onClick={addLine} style={{ alignSelf: "flex-start" }}>
            <I.Plus size={11} />Adicionar item
          </button>
        )}
        {lines.length === 0 && (
          <div style={{
            padding: "16px 12px", textAlign: "center", fontSize: 11.5,
            color: "var(--warn)", background: "var(--bg-2)", border: "1px dashed var(--line)", borderRadius: 8,
          }}>
            {emptyHint || "Nenhum item · selecione um insumo do estoque"}
          </div>
        )}
      </div>

      <div style={{
        marginTop: 16, padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center",
        background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 8,
      }}>
        <span className="h-eyebrow">Total estimado</span>
        <span className="tnum" style={{ fontSize: 16, fontWeight: 500, color: "var(--fg-0)" }}>
          R$ {totalEst.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      </div>
    </>
  );
}

function NewRequestModal({ defaultOp, onCancel, onSubmit, stockItems = MOCK.STOCK_ITEMS }) {
  const ops = window.allowedOperations(); // só as marcas liberadas para o usuário
  const SHARED = "shared";
  const [op, setOp] = useState((ops.find((o) => o.id === defaultOp) || ops[0])?.id || "");
  const [by, setBy] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState([{ stock_item_id: "", qty: "" }]);

  // Rateio entre operações (ativo quando op === SHARED)
  const splitMode = op === SHARED;
  const [splits, setSplits] = useState({}); // { opId: pct }

  // Faturamento por operação (somente confirmados) · usado p/ rateio proporcional.
  // Quando online, busca do Supabase; offline, cai no MOCK.
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [dbRevenueEntries, setDbRevenueEntries] = useState(null);
  useEffect(() => {
    if (!dbStatus.isOnline) { setDbRevenueEntries(null); return; }
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext?.();
      const tid = ctx?.tenant?.id;
      if (!tid) return;
      const { data } = await dbListRevenueEntries(tid);
      if (!cancelled && data) setDbRevenueEntries(data);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline]);

  const revenueByOp = useMemo(() => {
    const r = {};
    const source = dbRevenueEntries || MOCK.REVENUE_ENTRIES || [];
    // MOCK.OPERATIONS usa id=UUID quando vem do Supabase; e.op é slug, e.operationId é UUID.
    // Indexa o resultado pelas duas chaves para casar com qualquer formato.
    source.forEach((e) => {
      if (e.status !== "confirmed") return;
      const rev = e.revenue || 0;
      if (e.op)          r[e.op]          = (r[e.op]          || 0) + rev;
      if (e.operationId) r[e.operationId] = (r[e.operationId] || 0) + rev;
    });
    return r;
  }, [dbRevenueEntries]);

  // Distribui 100% entre os ids segundo um peso (qualquer função peso → número >= 0)
  const distributeBy = (ids, weightFn) => {
    if (ids.length === 0) return {};
    const weights = ids.map(weightFn);
    const totalW  = weights.reduce((s, v) => s + v, 0);
    const next = {};
    if (totalW <= 0) {
      // Fallback: divide igualmente
      const each = Math.floor((100 / ids.length) * 100) / 100;
      ids.forEach((id, i) => {
        next[id] = i === ids.length - 1
          ? Number((100 - each * (ids.length - 1)).toFixed(2))
          : each;
      });
      return next;
    }
    let assigned = 0;
    ids.forEach((id, i) => {
      if (i === ids.length - 1) {
        next[id] = Number((100 - assigned).toFixed(2));
      } else {
        const pct = Number((((weights[i]) / totalW) * 100).toFixed(2));
        next[id] = pct;
        assigned += pct;
      }
    });
    return next;
  };

  const splitByRevenue = (idsArg) => {
    const ids = idsArg || Object.keys(splits);
    if (ids.length === 0) return;
    const totalRev = ids.reduce((s, id) => s + (revenueByOp[id] || 0), 0);
    if (totalRev <= 0) {
      window.showToast("Sem faturamento confirmado · usando divisão igual", { tone: "warn" });
      setSplits(distributeBy(ids, () => 1));
      return;
    }
    setSplits(distributeBy(ids, (id) => revenueByOp[id] || 0));
  };

  const splitEqually = (idsArg) => {
    const ids = idsArg || Object.keys(splits);
    if (ids.length === 0) return;
    setSplits(distributeBy(ids, () => 1));
  };

  // Quando muda para "Uso compartilhado", inicia o rateio proporcional ao faturamento.
  // Quando muda para uma operação específica, limpa o rateio.
  // Recompõe quando o faturamento do DB chegar (assíncrono).
  useEffect(() => {
    if (op === SHARED) {
      const allIds = ops.map((o) => o.id);
      const totalRev = allIds.reduce((s, id) => s + (revenueByOp[id] || 0), 0);
      if (totalRev > 0) {
        setSplits(distributeBy(allIds, (id) => revenueByOp[id] || 0));
      } else {
        setSplits(distributeBy(allIds, () => 1));
      }
    } else {
      setSplits({});
    }
  }, [op, revenueByOp]);

  const toggleSplitOp = (opId) => {
    setSplits((cur) => {
      if (cur[opId] != null) {
        const next = {};
        for (const k of Object.keys(cur)) if (k !== opId) next[k] = cur[k];
        return next;
      }
      return { ...cur, [opId]: 0 };
    });
  };

  const setSplitPct = (opId, raw) => {
    const v = parseFloat(String(raw).replace(",", "."));
    setSplits((cur) => ({ ...cur, [opId]: Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0 }));
  };

  const splitEntries = Object.entries(splits);
  const splitSum = splitEntries.reduce((s, [, v]) => s + (Number(v) || 0), 0);
  const splitValid = splitMode
    ? splitEntries.length >= 2 && Math.abs(splitSum - 100) < 0.5
    : true;

  const validLines = lines.filter((ln) => ln.stock_item_id && parseFloat(String(ln.qty).replace(",", ".")) > 0);
  const byValid = by.trim().length > 0;
  const valid = op && validLines.length > 0 && splitValid && byValid;
  // Total estimado · custo do estoque × qty (usado pelo rateio entre operações)
  const totalEst = lines.reduce((s, ln) => {
    const item = stockItems.find((it) => it.id === ln.stock_item_id);
    const qtyN = parseFloat(String(ln.qty).replace(",", ".")) || 0;
    return s + (item ? item.cost * qtyN : 0);
  }, 0);

  const buildSubmitPayload = () => {
    const splitsArr = splitMode
      ? splitEntries.map(([opId, pct]) => ({ op: opId, pct }))
      : null;
    const primaryOp = splitMode
      ? splitsArr.slice().sort((a, b) => b.pct - a.pct)[0]?.op || ops[0].id
      : op;
    return {
      op: primaryOp,
      by: by.trim(),
      priority: "normal",
      notes: notes.trim() || null,
      lines: validLines.map((ln) => buildSubmitLine(ln, stockItems)),
      splits: splitsArr,
    };
  };

  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false); // dois toques no mesmo instante passariam pelo estado e criariam duas requisições
  // Tab no Solicitante abre o picker da primeira linha de itens. Sinal incremental
  // — cada Tab incrementa, o editor escuta e dispara o openSignal[0] interno.
  const [openFirstItemSignal, setOpenFirstItemSignal] = useState(0);
  const handleSubmitClick = async () => {
    if (submitLock.current || !valid) return;
    submitLock.current = true;
    setSubmitting(true);
    try {
      await onSubmit(buildSubmitPayload());
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal title="Nova requisição" subtitle="A cozinha solicita itens; o estoquista aprova e separa." onClose={onCancel} width={820} minHeight="92vh"
      footer={<>
        <button className="btn" data-size="sm" onClick={onCancel} disabled={submitting}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || submitting}
                onClick={handleSubmitClick}>
          {submitting ? "Enviando…" : "Enviar requisição"}
        </button>
      </>}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
        <FormRow label="Operação">
          <select className="select" value={op} onChange={(e) => setOp(e.target.value)}>
            {ops.length >= 2 && <option value={SHARED}>🔗 Uso compartilhado</option>}
            {ops.length >= 2 && <option disabled>──────────</option>}
            {ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </FormRow>
        <FormRow label="Solicitante *">
          <input
            className="input"
            placeholder="Ex.: Stefano (cozinha)"
            value={by}
            onChange={(e) => setBy(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab" && !e.shiftKey) {
                e.preventDefault();
                setOpenFirstItemSignal((n) => n + 1);
              }
            }}
            aria-invalid={!byValid}
            style={!byValid ? { borderColor: "var(--crit)", color: "var(--crit)" } : null}
          />
        </FormRow>
      </div>

      {/* Painel de divisão */}
      {splitMode && (
        <div style={{
          marginBottom: 16, padding: "12px 14px",
          background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 8,
        }}>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 10, gap: 8 }}>
            <span className="h-eyebrow">Divisão de custo</span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" data-variant="primary" data-size="sm"
                    onClick={() => splitByRevenue()}
                    disabled={splitEntries.length === 0}
                    title="Distribui o custo proporcional ao faturamento de cada operação">
              Por faturamento
            </button>
            <button type="button" className="btn" data-size="sm"
                    onClick={() => splitEqually()}
                    disabled={splitEntries.length === 0}>
              Igualmente
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {ops.map((o) => {
              const checked = splits[o.id] != null;
              const pct = splits[o.id] || 0;
              const value = (totalEst * pct) / 100;
              return (
                <div key={o.id} style={{
                  display: "grid",
                  gridTemplateColumns: "20px 1fr 88px 110px",
                  gap: 10, alignItems: "center",
                  padding: "6px 4px",
                  opacity: checked ? 1 : 0.55,
                }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSplitOp(o.id)}
                    style={{ accentColor: "var(--accent-bright)" }}
                  />
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5, minWidth: 0 }}>
                    <span style={{ width: 7, height: 7, borderRadius: 50, background: o.color }} />
                    <span style={{ color: "var(--fg-0)" }}>{o.name}</span>
                  </span>
                  <div style={{ position: "relative" }}>
                    <input
                      className="input tnum"
                      type="text" inputMode="decimal"
                      value={checked ? pct : ""}
                      placeholder="0"
                      disabled={!checked}
                      onChange={(e) => setSplitPct(o.id, e.target.value)}
                      style={{ paddingRight: 22, textAlign: "right", width: "100%" }}
                    />
                    <span style={{
                      position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)",
                      fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--fg-3)",
                    }}>%</span>
                  </div>
                  <span className="tnum" style={{
                    fontSize: 12, color: checked ? "var(--fg-0)" : "var(--fg-4)",
                    textAlign: "right", fontWeight: 500,
                  }}>
                    R$ {value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
              );
            })}
          </div>

          <div style={{
            marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--line-soft)",
            display: "flex", justifyContent: "space-between", alignItems: "center",
            fontVariantNumeric: "tabular-nums", fontSize: 12.5,
          }}>
            <span style={{
              color: Math.abs(splitSum - 100) < 0.5 ? "var(--ok)" : "var(--crit)",
              fontWeight: 500,
            }}>
              Σ {splitSum.toFixed(2)}% {Math.abs(splitSum - 100) < 0.5 ? "✓" : `· faltam ${(100 - splitSum).toFixed(2)}%`}
            </span>
            <span style={{ color: "var(--fg-2)" }}>
              {splitEntries.length} {splitEntries.length === 1 ? "operação" : "operações"} · total R$ {totalEst.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          {splitEntries.length < 2 && (
            <div style={{ marginTop: 8, fontSize: 11, color: "var(--warn)" }}>
              Selecione pelo menos 2 operações para dividir o custo.
            </div>
          )}
        </div>
      )}

      <StockLinesEditor lines={lines} setLines={setLines} allowAdd stockItems={stockItems}
                        firstLineOpenSignal={openFirstItemSignal} />

      <div style={{ marginTop: 14 }}>
        <FormRow label="Observação">
          <textarea
            className="input"
            placeholder="Ex.: urgente para o jantar, entregar embalado, etc."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            style={{ resize: "vertical", minHeight: 60, fontFamily: "inherit" }}
          />
        </FormRow>
      </div>
    </Modal>
  );
}

window.Requests         = Requests;
window.StockItemPicker  = StockItemPicker;

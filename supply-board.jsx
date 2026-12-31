// Pedidos das unidades (Distribuição) no quadro de Requisições da central. Usado no computador e no celular.
// É o mesmo pedido da tela de Distribuição, não uma cópia: separar aqui monta a carga de lá, e entregar
// despacha a carga (baixa o estoque da central, fora do CMV). A unidade confere a chegada em Receber.
import { supplyCards } from "./lib-supply-load.js";

const toast = (msg, tone = "ok", ttl = 5000) => window.showToast?.(msg, { tone, ttl });
const ok = (res) => { if (res.error) throw res.error; return res; };

export function useSupplyBoard({ tenantId, online, hidden, stockItems, onStock }) {
  const [requests, setRequests] = useState([]);
  const busyRef = useRef(new Set()); // guard síncrono de duplo clique
  const [busy, setBusy] = useState(() => new Set());

  const load = async () => {
    const { data, error } = await dbSupplyListIncoming(tenantId);
    if (error) toast(`Os pedidos da Distribuição não carregaram: ${error.message}`, "crit", 8000);
    else setRequests(data);
  };
  useEffect(() => {
    if (!online || !tenantId || hidden) return;
    load();
    // Espera um pouco: o aviso chega quando o cabeçalho é gravado, antes dos itens.
    let timer;
    const later = () => { clearTimeout(timer); timer = setTimeout(load, 1200); };
    const offs = [
      dbSubscribeTable("supply_requests", tenantId, later, "*", "supplier_tenant_id"),
      dbSubscribeTable("supply_transfers", tenantId, later, "*", "from_tenant_id"),
    ];
    return () => { clearTimeout(timer); offs.forEach((off) => off()); };
  }, [online, tenantId, hidden]);

  const cards = useMemo(() => (hidden ? [] : supplyCards(requests, stockItems)), [requests, stockItems, hidden]);

  const run = async (card, work) => {
    if (busyRef.current.has(card.id)) return;
    busyRef.current.add(card.id);
    setBusy(new Set(busyRef.current));
    try { await work(); }
    catch (e) { toast(`Distribuição ${card.code}: ${e.message || e}`, "crit", 7000); }
    finally {
      await load();
      busyRef.current.delete(card.id);
      setBusy(new Set(busyRef.current));
    }
  };

  // Relê antes de agir: a unidade pode ter corrigido o pedido, ou outro computador já ter separado.
  const recheck = async (card) => {
    const [req, stock] = await Promise.all([dbSupplyListIncoming(tenantId), dbListStockItems(tenantId)]);
    ok(req); ok(stock);
    if (stock.data) onStock(stock.data);
    const now = supplyCards(req.data, stock.data).find((c) => c.id === card.id);
    if (!now || now.status !== card.status || now.sig !== card.sig) throw new Error("o pedido mudou agora. Confira de novo antes de continuar.");
    return now;
  };

  const separate = async (card) => {
    const now = await recheck(card);
    if (!now.lines.some((l) => l.qty > 0)) throw new Error("nenhum item tem saldo no estoque.");
    const { request, transfer } = now;
    if (transfer) {
      for (const i of transfer.items) if (!i.pickedAt) ok(await dbSupplyPickItem(i.id, { qty: i.qty, lotId: i.lotId, picked: true }));
    } else {
      const pickedAt = new Date().toISOString();
      const res = await dbSupplyCreateTransfer({
        centralId: request.centralId, fromTenantId: tenantId, toTenantId: request.requesterTenantId, requestId: request.id,
        deliveryDate: request.deliveryDate, notes: request.notes,
        items: now.lines.map((l) => ({ fromItemId: l.itemId, name: l.name, qty: l.qty, orderedQty: l.ordered, unit: l.unit, pickedAt })),
      });
      if (res.error) { if (res.data?.id) await dbSupplyDeleteTransfer(res.data.id); throw res.error; }
    }
    if (request.status === "pending") ok(await dbSupplyUpdateRequestStatus(request.id, "approved", { userId: (await dbGetSession())?.user?.id }));
    if (now.short.length) toast(`Distribuição ${card.code} separada com falta: ${now.short.join(", ")}`, "warn", 7000);
    else toast(`Distribuição ${card.code} separada`);
  };

  const deliver = async (card) => {
    const now = await recheck(card);
    ok(await dbSupplySendTransfer(now.transfer.id, (await dbGetSession())?.user?.id));
    toast(`Distribuição ${card.code} entregue · estoque baixado. Falta ${card.unit} conferir a chegada.`);
    const { data } = await dbListStockItems(tenantId);
    if (data) onStock(data);
  };

  return {
    cards, busy, setRequests,
    // Mesma regra do banco (app.supply_can_write): sem o módulo Distribuição, só vê.
    canSend: window.getAllowedModules(getSession()).includes("distribution"),
    advance: (card) => run(card, () => (card.status === "pending" ? separate(card) : deliver(card))),
    // A baixa só acontece na entrega: voltar apaga a carga e o pedido fica na fila.
    revert: (card) => run(card, async () => {
      ok(await dbSupplyDeleteTransfer(card.transfer.id));
      toast(`Distribuição ${card.code} voltou para pendente`);
    }),
  };
}

export const openDistribution = () => { window.location.hash = "/distribuicao"; };

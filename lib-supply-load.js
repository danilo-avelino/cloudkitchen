// Cálculo puro do carregamento da central → unidade. Sem React/DOM — testável
// via `node --test lib-supply-load.test.js`.
// Dias da semana: 0=domingo … 6=sábado (Date.getDay()).
//
// Regra (cobertura até o próximo carregamento):
//   consumo/dia   = consumo dos últimos 30 dias ÷ 30
//   previsto      = estoque atual − consumo/dia × dias até o carregamento (≥ 0)
//   alvo          = consumo/dia × dias até o carregamento SEGUINTE + mínimo (segurança)
//   enviar        = alvo − previsto − a caminho (≥ 0)

// Ordem de exibição: segunda → domingo
export const LOAD_WEEK = [
  { d: 1, short: "Seg", long: "segunda" },
  { d: 2, short: "Ter", long: "terça" },
  { d: 3, short: "Qua", long: "quarta" },
  { d: 4, short: "Qui", long: "quinta" },
  { d: 5, short: "Sex", long: "sexta" },
  { d: 6, short: "Sáb", long: "sábado" },
  { d: 0, short: "Dom", long: "domingo" },
];

const _startOfDay = (date) => {
  const x = new Date(date);
  x.setHours(0, 0, 0, 0);
  return x;
};
const _addDays = (date, n) => {
  const x = new Date(date);
  x.setDate(x.getDate() + n);
  return x;
};

// Próximas `count` datas de carregamento a partir de `from` (o próprio dia conta).
export function upcomingLoadDates(days, from = new Date(), count = 7) {
  const set = new Set(days || []);
  if (set.size === 0) return [];
  const out = [];
  const start = _startOfDay(from);
  for (let i = 0; out.length < count && i < 7 * count; i++) {
    const d = _addDays(start, i);
    if (set.has(d.getDay())) out.push(d);
  }
  return out;
}

// Dias entre este carregamento e o seguinte (1..7). Um único dia na semana = 7.
export function cycleDaysAfter(days, loadDate) {
  const set = new Set(days || []);
  if (set.size === 0) return 0;
  for (let i = 1; i <= 7; i++) {
    if (set.has(_addDays(loadDate, i).getDay())) return i;
  }
  return 7;
}

// Dias inteiros de hoje até a data do carregamento (0 = hoje).
export function daysUntil(loadDate, from = new Date()) {
  return Math.max(0, Math.round((_startOfDay(loadDate) - _startOfDay(from)) / 86400000));
}

const _COUNT_UNITS = new Set(["un", "und", "unid", "unidade", "cx", "pct", "pc", "fd"]);

// row: { qty, reorder, usage30d, inTransit, unit }
export function loadQty(row, { daysUntilLoad, cycleDays }) {
  const daily = (Number(row.usage30d) || 0) / 30;
  const qty = Number(row.qty) || 0;
  const projected = Math.max(qty - daily * daysUntilLoad, 0);
  const target = daily * cycleDays + (Number(row.reorder) || 0);
  let need = Math.max(target - projected - (Number(row.inTransit) || 0), 0);
  need = _COUNT_UNITS.has(String(row.unit || "").toLowerCase())
    ? Math.ceil(need - 1e-9)
    : Math.round(need * 1000) / 1000;
  return { daily, projected, target, need };
}

// Entregas em que ainda dá tempo de pedir. O pedido fecha `cutoffDays` dias
// antes da entrega, às `cutoffTime` ("HH:MM"; vazio = fim do dia).
export function orderWindows({ loadDays, cutoffDays = 1, cutoffTime = null }, now = new Date(), count = 3) {
  return upcomingLoadDates(loadDays, now, count + 7).map((date) => {
    const closesAt = _addDays(date, -(Number(cutoffDays) || 0));
    const [h, m] = String(cutoffTime || "23:59").split(":").map(Number);
    closesAt.setHours(h, m, 0, 0);
    return { date, closesAt };
  }).filter((w) => w.closesAt > now).slice(0, count);
}

// Quanto a unidade deve pedir para chegar bem até a entrega seguinte.
// O pedido automático (app.supply_auto_requests) faz a mesma conta no banco.
// row: { qty, reorder, max, usage30d, inTransit, ordered, unit }
export function suggestOrder(row, { loadDays, loadDate, now = new Date() }) {
  const inTransit = (Number(row.inTransit) || 0) + (Number(row.ordered) || 0);
  // Saldo negativo é entrada que faltou lançar, não falta a repor: conta como zero.
  const have = Math.max(Number(row.qty) || 0, 0);
  const max = Number(row.max) || 0;
  // Sem dia combinado: quem está no mínimo ou abaixo vai até o máximo.
  if (!loadDate) {
    const reorder = Number(row.reorder) || 0;
    if ((Number(row.qty) || 0) + inTransit > reorder) return 0;
    return Math.max(Math.round(((max || reorder) - have - inTransit) * 1000) / 1000, 0);
  }
  const { need } = loadQty({ ...row, inTransit }, {
    daysUntilLoad: daysUntil(loadDate, now),
    cycleDays: cycleDaysAfter(loadDays, loadDate),
  });
  // Teto: o máximo cadastrado pela central, quando existe.
  if (max > 0) return Math.max(Math.min(need, Math.round((max - have - inTransit) * 1000) / 1000), 0);
  return need;
}

// Pedidos das unidades como cartões do quadro de Requisições da central.
//   pendente  = sem carga, ou com a separação começada em Distribuição e não terminada
//   separada  = carga com todos os itens separados
//   entregue  = carga que saiu hoje (a unidade ainda confere a chegada em Distribuição)
// request: mapSupplyRequestFromDb + transfers (as cargas do pedido).
// Vai só o que tem: o banco não envia item sem saldo, então o que falta fica em `short`.
export function supplyCards(requests, stockItems, now = new Date()) {
  const byId = new Map((stockItems || []).map((i) => [i.id, i]));
  // Sem separador de milhar: "1.000 g" passaria por 1 g.
  const num = (n) => n.toLocaleString("pt-BR", { useGrouping: false, maximumFractionDigits: 3 });
  const cards = [];
  for (const r of requests || []) {
    if (!r.items.length) continue; // o cabeçalho é gravado antes dos itens
    const live = (r.transfers || []).filter((t) => t.status !== "cancelled");
    const transfer = live.find((t) => t.status === "draft") || live[0] || null;
    const status = !transfer ? "pending"
      : transfer.status === "draft" ? (transfer.items.length && transfer.items.every((i) => i.pickedAt) ? "separated" : "pending")
      : "delivered";
    if (status === "delivered" && new Date(transfer.sentAt).toDateString() !== now.toDateString()) continue;
    const lines = transfer
      ? transfer.items.map((i) => ({ itemId: i.fromItemId, name: i.name, unit: i.unit, ordered: i.orderedQty ?? i.qty, qty: i.qty }))
      : r.items.map((i) => {
        const it = byId.get(i.supplierItemId);
        return { itemId: i.supplierItemId, name: it?.name || i.name, unit: i.unit, ordered: i.qty, qty: it ? Math.min(i.qty, Math.max(it.qty || 0, 0)) : i.qty };
      });
    const text = (l) => `${num(l.qty)} de ${num(l.ordered)} ${l.unit}`;
    const short = lines.filter((l) => l.qty < l.ordered - 0.0001);
    const cost = (q) => lines.reduce((s, l) => s + q(l) * (byId.get(l.itemId)?.cost || 0), 0);
    const totalNum = status === "pending" ? cost((l) => l.ordered) : transfer.totalValue ?? cost((l) => l.qty);
    cards.push({
      id: r.id, code: r.code, isSupply: true, status, unit: r.requesterName || "Unidade", isAuto: r.isAuto,
      day: r.deliveryDate ? r.deliveryDate.split("-").reverse().slice(0, 2).join("/") : null,
      started: status === "pending" && !!transfer,
      items: lines.map((l) => [l.name, status !== "pending" && short.includes(l) ? text(l) : `${num(l.ordered)} ${l.unit}`, l.itemId]),
      itemsCount: lines.length, lines, short: short.map((l) => `${l.name} (${text(l)})`),
      // Muda quando a unidade corrige o pedido ou alguém corrige a carga em Distribuição.
      sig: JSON.stringify(lines.map((l) => [l.itemId, l.ordered, transfer ? l.qty : null])),
      totalNum, total: "R$ " + totalNum.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      notes: r.notes, requestedAt: r.requestedAt,
      separatedAt: status === "pending" ? null : transfer.items.map((i) => i.pickedAt).filter(Boolean).sort().pop() || null,
      deliveredAt: status === "delivered" ? transfer.sentAt : null,
      printedAt: r.printedAt, request: r, transfer,
    });
  }
  return cards.sort((a, b) => new Date(a.requestedAt) - new Date(b.requestedAt));
}

// API da Neemo (Delivery App) para o PDV. Sem dependências: testado em lib-pdv-neemo.test.js.
//
// POST /order            token_account, limit (até 50), status, sort → { code, Orders: [...] }; sem sort vem do mais antigo
// POST /order/{id}       token_account                → { code, Order: {...} }
// PUT  /order/{id}       token_account, status        → muda a situação (aceitar = 1, pronto para retirada ou saiu = 4)
// status: 0 novo · 1 confirmado · 2 entregue · 4 enviado · 3, 5, 6 e 7 cancelado · 8 e 9 pagamento online pendente/recusado
// forma_entrega: 1 entrega · 2 retirada · 3 na mesa
// A documentação oficial está fora do ar; os nomes dos campos vêm do cliente aberto henriquefelipe/marketplace.

const URL_BASE = "https://deliveryapp.neemo.com.br/api/integration/v1/order";
export const NEEMO_SENT = 4;
export const NEEMO_DELIVERED = 2;
export const NEEMO_NEW = 0;
export const NEEMO_CONFIRMED = 1;
export const NEEMO_CANCELLED = [3, 5, 6, 7];

export class NeemoError extends Error {}

export async function neemoCall(token, id, params = {}, method = "POST") {
  let res, data;
  try {
    res = await fetch(id ? `${URL_BASE}/${encodeURIComponent(id)}` : URL_BASE, {
      method, headers: { Accept: "application/json" },
      body: new URLSearchParams({ token_account: token, ...params }), signal: AbortSignal.timeout(15000),
    });
    data = await res.json();
  } catch {
    throw new NeemoError("A Neemo não respondeu.");
  }
  const code = Number(data?.code ?? res.status);
  if (code === 401 || code === 403) throw new NeemoError("A Neemo recusou o token. Confira e cole de novo.");
  if (code === 404 && !id) return [];
  if (!res.ok || (code !== 200 && code !== 201)) throw new NeemoError(`A Neemo devolveu um erro (${code}).`);
  if (method === "PUT") return;
  const out = id ? data.Order ?? data.order : data.Orders ?? data.orders;
  if (id ? !out : !Array.isArray(out)) throw new NeemoError("A Neemo respondeu em um formato desconhecido.");
  return out;
}

export const neemoList = (token, status) => neemoCall(token, null, { status: String(status), limit: "50", sort: "-id" });
export const neemoSet = (token, id, status) => neemoCall(token, id, { status: String(status) }, "PUT");

// Situação que a Neemo deve ter. Não existe "pronto" para entrega: 4 avisa o cliente que o pedido saiu, então só vai quando sai.
export function neemoTarget(kind, status) {
  if (status === "delivered") return kind === "delivery" ? NEEMO_SENT : NEEMO_DELIVERED;
  return status === "ready" && kind !== "delivery" ? NEEMO_SENT : NEEMO_CONFIRMED;
}
// O que falta enviar para sair de `now` e chegar em `target`. Nunca volta atrás.
export function neemoSteps(now, target) {
  const order = [NEEMO_NEW, NEEMO_CONFIRMED, NEEMO_SENT, NEEMO_DELIVERED], at = order.indexOf(now), to = order.indexOf(target);
  if (at < 0 || at >= to) return [];
  return now === NEEMO_NEW && target !== NEEMO_CONFIRMED ? [NEEMO_CONFIRMED, target] : [target];
}

const text = (v) => String(v ?? "").trim();
const list = (v) => (Array.isArray(v) ? v : []);
const yes = (v) => v === true || v === 1 || v === "1" || v === "true";
export function neemoNum(v) {
  const s = text(v).replace(/[^\d.,-]/g, "");
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// Data do pedido em milissegundos; sem fuso, vale o horário de Brasília. null = formato desconhecido.
export function neemoTime(v) {
  const s = text(v), br = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}:\d{2})(:\d{2})?)?/.exec(s);
  const iso = br ? `${br[3]}-${br[2]}-${br[1]}T${br[4] || "00:00"}${br[5] || ":00"}-03:00`
    : /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s.replace(" ", "T")}-03:00` : s;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

const complements = (cats) => list(cats).flatMap((c) => list(c.Complements ?? c.complements).map((o) => ({
  group: text(c.title) || "Complementos", name: text(o.title), qty: neemoNum(o.quantity) || 1, price: neemoNum(o.price_un),
}))).filter((o) => o.name);

// Quantidade inteira de 1 a 99 (regra do banco). Fora disso ela vai escrita no nome, para não se perder.
function line(name, quantity, total, notes, options = []) {
  const q = quantity == null || quantity === "" ? 1 : neemoNum(quantity), ok = Number.isInteger(q) && q >= 1 && q <= 99;
  return { name: (ok ? "" : `${String(q).replace(".", ",")} x `) + (text(name) || "Item sem nome"), qty: ok ? q : 1, total: neemoNum(total), notes: text(notes), options };
}

// title é o produto e name a variação ("20 peças").
function itemName({ title, name }) {
  const t = text(title), v = text(name);
  return !t || !v || t.toLowerCase().includes(v.toLowerCase()) ? t || v : `${t} · ${v}`;
}

function itemsOf(o) {
  const out = list(o.ItemOrder).map((i) => line(itemName(i), i.quantity, i.total, i.notes, complements(i.ComplementCategories)));
  for (const p of list(o.PizzaOrders)) {
    const parts = [...list(p.PizzaTamanho).map((x) => ["Tamanho", x]), ...list(p.PizzaSabor).map((x) => ["Sabor", x])];
    out.push(line(p.category || "Pizza", p.quantity, neemoNum(p.total_un) * (neemoNum(p.quantity) || 1), p.notes, parts.flatMap(([group, x]) => [
      { group, name: text(x.title), qty: group === "Sabor" ? neemoNum(x.qtd_sabor) || 1 : 1, price: 0 }, ...complements(x.ComplementCategories)])));
  }
  for (const g of list(o.PromotionGroupOrders)) {
    out.push(line(g.name, g.quantity || g.quantidade, g.total, g.notes, list(g.Products).flatMap((p) => [
      { group: "Inclui", name: text(p.name), qty: neemoNum(p.quantity) || 1, price: 0 },
      ...list(p.Options).map((x) => ({ group: text(p.name) || "Opções", name: text(x.title), qty: neemoNum(x.quantity) || 1, price: neemoNum(x.price_un) })),
      ...complements(p.ComplementCategories)])));
  }
  for (const c of list(o.ComboOrders)) out.push(line(c.title || c.name || "Combo", c.quantity, c.total, [text(c.notes), "Confira os itens do combo na Neemo"].filter(Boolean).join(" · ")));
  for (const a of list(o.OrderAdditionals)) {
    const picks = list(a.Additionals ?? a.additionals).map((x) => ({ group: text(a.title) || "Adicionais", name: [text(x.title), text(x.text_input)].filter(Boolean).join(": "), qty: neemoNum(x.quantity) || 1, price: neemoNum(x.price_un) })).filter((x) => x.name);
    if (picks.length) out.push(line(text(a.title) || "Adicionais", 1, picks.reduce((s, x) => s + x.price * x.qty, 0), "", picks));
  }
  for (const v of list(o.Vouchers)) if (text(v.voucher_brinde)) out.push(line(`Brinde: ${text(v.voucher_brinde)}`, 1, 0));
  if (text(o.FidelityProgram?.award_item)) out.push(line(`Brinde fidelidade: ${text(o.FidelityProgram.award_item)}`, 1, 0));
  // Pedido que não dá para ler não pode sumir: a cozinha recebe o aviso.
  return out.length ? out : [line("Confira os itens no aplicativo da Neemo", 1, o.total)];
}

// Pedido da Neemo → { label, number, neemo, items } para pdv_neemo_add. neemo é o que a tela mostra e a comanda imprime.
export function neemoOrder(o) {
  const way = Number(o.forma_entrega), kind = way === 2 ? "pickup" : way === 3 ? "table" : "delivery";
  const number = Number(o.order_number) || Number(o.id), items = itemsOf(o);
  const what = kind === "pickup" ? "Retirada" : kind === "table" ? text(o.table_name) || "Mesa" : "Entrega";
  return {
    label: `Pedido ${number} · ${what}`, number,
    items: items.map(({ total: _, ...i }) => i),
    neemo: {
      id: String(o.id), number, kind, date: text(o.date), scheduled: yes(o.is_scheduled) ? text(o.scheduled_at) || "Sim" : "",
      name: text(o.name), phone: text(o.phone), cpf: text(o.cpf_in_note),
      street: text(o.street), house: text(o.number), complement: text(o.complement), neighborhood: text(o.neighborhood), city: text(o.city), cep: text(o.cep), reference: text(o.reference_point),
      payment: text(o.payment_method), online: yes(o.payment_online), change: neemoNum(o.troco), notes: text(o.notes),
      subtotal: neemoNum(o.sub_total), fee: neemoNum(o.tax), extra: neemoNum(o.taxa_extra), extraTitle: text(o.taxa_extra_title),
      discount: Math.abs(neemoNum(o.total_discount) || neemoNum(o.voucher_discount)), coupon: text(o.voucher_code), total: neemoNum(o.total),
      items,
    },
  };
}

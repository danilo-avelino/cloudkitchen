// Cálculos puros do PDV. Sem React/DOM — testável via `node --test`.
// Os totais espelham app.pdv_tab_totals (o banco é quem decide); aqui servem para a tela.

const cents = (v) => Math.round((Number(v) || 0) * 100);

// Pedido da Neemo vale o total de lá (itens têm preço 0); cancelado inteiro vale 0.
// tab = { service_pct, discount, neemo }, lines = [{ line_total, cancelled_at }], payments = [{ amount, voided_at }]
export function pdvTotals(tab, lines, payments = []) {
  const subtotal = tab.neemo ? (lines.some((l) => !l.cancelled_at) ? cents(tab.neemo.total) : 0)
    : lines.reduce((s, l) => s + (l.cancelled_at ? 0 : cents(l.line_total)), 0);
  const discount = Math.min(cents(tab.discount), subtotal);
  const service = Math.round(((subtotal - discount) * cents(tab.service_pct)) / 10000);
  const total = subtotal - discount + service;
  const paid = payments.reduce((s, p) => s + (p.voided_at ? 0 : cents(p.amount)), 0);
  return { subtotal: subtotal / 100, discount: discount / 100, service: service / 100, total: total / 100, paid: paid / 100, due: (total - paid) / 100 };
}

// Parte de cada pessoa. Arredonda para cima: a última paga o que sobrar.
export function pdvSplit(due, people) {
  return people > 1 ? Math.min(due, Math.ceil(cents(due) / people) / 100) : due;
}

// Conta por pessoa: o nome vem do pedido. Caixa, acento e espaço não separam ninguém.
export const pdvGuestKey = (name) => String(name || "").normalize("NFD").replace(/[\u0300-\u036f\s]/g, "").toLowerCase();

// [{ key, name, subtotal, total, paid, due }] na ordem em que apareceram; sem nome (name null) por último.
// total = fatia de tab.total (desconto e serviço juntos) em centavos; as fatias somam exatamente o total.
// Pagamento sem nome abate do grupo sem nome.
// tab = { total, due, orders: [{ guest, items }], payments: [{ guest, amount, voided_at }] }; sem nenhum nome: [].
export function pdvGuests(tab) {
  const by = new Map();
  for (const o of tab.orders) {
    const items = o.items.filter((i) => !i.cancelled_at);
    if (!items.length) continue;
    const key = pdvGuestKey(o.guest), g = by.get(key) || { key, name: key ? o.guest.trim() : null, sub: 0 };
    g.sub += items.reduce((s, i) => s + cents(i.line_total), 0);
    by.set(key, g);
  }
  const list = [...by.values()].sort((a, b) => !a.key - !b.key);
  if (!list.some((g) => g.key)) return [];
  const total = cents(tab.total), sum = list.reduce((s, g) => s + g.sub, 0) || 1;
  const parts = list.map((g) => Math.floor((total * g.sub) / sum));
  // os centavos que sobram vão para quem mais perdeu no arredondamento
  let rest = total - parts.reduce((s, v) => s + v, 0);
  list.map((g, n) => [(total * g.sub) % sum, n]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).forEach(([, n]) => { if (rest > 0) { parts[n] += 1; rest -= 1; } });
  return list.map((g, n) => {
    const paid = tab.payments.reduce((s, p) => s + (!p.voided_at && pdvGuestKey(p.guest) === g.key ? cents(p.amount) : 0), 0);
    return { key: g.key, name: g.name, subtotal: g.sub / 100, total: parts[n] / 100, paid: paid / 100, due: Math.max(0, Math.min(parts[n] - paid, cents(tab.due))) / 100 };
  });
}

// "1.234,56", "8,5", "R$ 10" → número; vazio ou inválido → null. Ponto só com 3 casas é milhar.
export function pdvMoney(raw) {
  let s = String(raw ?? "").replace(/R\$|\s/g, "");
  if (!/^\d[\d.,]*$/.test(s)) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

// Lista colada, um item por linha: "Nome; preço" ou "Nome; preço; descrição" (tab também separa).
export function pdvParseList(text) {
  const items = [], errors = [];
  String(text || "").split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const [name, price, ...desc] = line.split(/[;\t]/).map((x) => x.trim());
    const value = pdvMoney(price);
    if (!name || name.length > 120 || value == null) errors.push(i + 1);
    else items.push({ name, price: value, description: desc.join("; ").slice(0, 400) || null });
  });
  return { items, errors };
}

// ---- Complementos ----
// item.options = [{ id, name, min, max, options: [{ id, name, price, available, photo? }] }]
// picks = [{ id, qty }] com o id da opção. O banco confere tudo de novo (app.pdv_pick).
// public/pdv-celular.js tem uma cópia destas regras: ele roda fora do bundle.
export const pdvPickQty = (picks, id) => picks.find((p) => p.id === id)?.qty || 0;
export const pdvGroupQty = (group, picks) => group.options.reduce((s, o) => s + pdvPickQty(picks, o.id), 0);
export const pdvMissing = (item, picks) => (item.options || []).filter((g) => pdvGroupQty(g, picks) < g.min);
export const pdvPicksKey = (picks) => picks.map((p) => `${p.id}:${p.qty}`).sort().join(",");

// Soma ou tira uma opção. Com máximo 1, escolher outra troca.
export function pdvPick(group, picks, id, delta) {
  if (delta > 0 && group.max === 1) return [...picks.filter((p) => !group.options.some((o) => o.id === p.id)), { id, qty: 1 }];
  if (delta > 0 && pdvGroupQty(group, picks) >= group.max) return picks;
  const qty = pdvPickQty(picks, id) + delta, rest = picks.filter((p) => p.id !== id);
  return qty > 0 ? [...rest, { id, qty }] : rest;
}

// Escolhas com nome e preço, na ordem do cadastro (mesmo formato de pdv_order_items.options).
export const pdvPicked = (item, picks) => (item.options || []).flatMap((g) => g.options
  .filter((o) => pdvPickQty(picks, o.id)).map((o) => ({ group: g.name, name: o.name, price: o.price, qty: pdvPickQty(picks, o.id) })));

export const pdvUnitPrice = (item, picks) => pdvPicked(item, picks).reduce((s, o) => s + cents(o.price) * o.qty, cents(item.price)) / 100;

// Uma linha por grupo: "Extras: 2x Shoyu, Wasabi".
export function pdvOptionLines(options) {
  const groups = new Map();
  for (const o of options || []) groups.set(o.group, [...(groups.get(o.group) || []), o.qty > 1 ? `${o.qty}x ${o.name}` : o.name]);
  return [...groups].map(([g, names]) => `${g.replace(/[\s:.?!]+$/, "")}: ${names.join(", ")}`);
}

// Fotos do prato na cozinha: as dos sabores escolhidos; se nenhum tem foto, a do item. [{ name, photo }]
export function pdvDishPhotos(item, line) {
  const picked = (line.options || []).map((o) => ({ name: o.name, photo: item?.options?.find((g) => g.name === o.group)?.options.find((x) => x.name === o.name)?.photo })).filter((o) => o.photo);
  return picked.length ? picked : item?.photo_path ? [{ name: line.name, photo: item.photo_path }] : [];
}

// Menor preço possível do item e se ele varia com as escolhas obrigatórias.
export function pdvFrom(item) {
  let price = cents(item.price), from = false;
  for (const g of item.options || []) {
    const prices = g.options.filter((o) => o.available).map((o) => cents(o.price));
    if (!g.min || !prices.length) continue;
    price += Math.min(...prices) * g.min;
    from = from || (Math.max(...prices) > 0 && (g.max > g.min || Math.min(...prices) !== Math.max(...prices)));
  }
  return { price: price / 100, from };
}

export const pdvSoldOut = (item) => !item.available || (item.options || []).some((g) => g.min > 0 && !g.options.some((o) => o.available));

// Formulário (números como texto) → item.options; null se algo estiver inválido.
export function pdvParseOptions(groups) {
  const out = [];
  for (const g of groups) {
    const min = Number(g.min || 0), max = Number(g.max);
    const options = g.options.map((o) => ({ ...o, name: o.name.trim(), price: String(o.price).trim() ? pdvMoney(o.price) : 0 }));
    if (!g.name.trim() || !Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < 1 || max > 100 || min > max) return null;
    if (!options.length || options.some((o) => !o.name || o.price == null)) return null;
    out.push({ ...g, name: g.name.trim(), min, max, options });
  }
  return out;
}

// Categorias na ordem do cardápio (itens já ordenados). A foto é a do primeiro item que tiver uma.
export function pdvCategories(items) {
  const byName = new Map();
  for (const i of items) {
    const c = byName.get(i.category) || { name: i.category, photo: null, count: 0 };
    c.count += 1;
    c.photo = c.photo || i.photo_path || null;
    byName.set(i.category, c);
  }
  return [...byName.values()];
}

// Destino de uma categoria (mesma regra de app.pdv_route). Sem registro: tela da cozinha + impressora padrão.
// fast: a categoria passa na frente na fila da cozinha. hide_qr / hide_online: não aparece no QR code das mesas / no cardápio digital.
export function pdvRoute(routes, category) {
  const r = routes?.[category] || {};
  return { kds: r.kds !== false, print: r.print !== false, printer: (r.print !== false && r.printer) || null, fast: r.fast === true && r.kds !== false, hide_qr: r.hide_qr === true, hide_online: r.hide_online === true };
}

// Pedidos que ainda precisam sair na impressora (mais antigo primeiro). Fora da tela da cozinha, o pedido já nasce entregue.
// Pedido da Neemo é o contrário: a comanda completa só sai quando ele fica pronto.
export const pdvPrintLater = (o) => o.origin === "neemo" && (o.status === "new" || o.status === "preparing");
export function pdvToPrint(orders, printed) {
  return orders.filter((o) => o.print !== false && (o.origin === "neemo" ? o.status === "ready" || o.status === "delivered" : o.status === "new" || o.status === "preparing" || (o.kds === false && o.status === "delivered")) && !printed.has(o.id) && o.items.some((i) => !i.cancelled_at));
}

// Vias de conferência: a cozinha marcou pronto, o garçom confere e leva à mesa. A chave leva a hora: se desfizerem e
// marcarem pronto de novo, sai outra via. Item pronto transferido de mesa mantém número e hora, então não sai de novo. A Neemo fica de fora: a comanda completa dela já sai ao ficar pronta.
export const pdvCheckKey = (o) => `${o.number}|${o.ready_at}`;
export function pdvChecksToPrint(orders, printed) {
  return orders.filter((o) => o.status === "ready" && o.origin !== "neemo" && !printed.has(pdvCheckKey(o)) && o.items.some((i) => !i.cancelled_at))
    .sort((a, b) => (a.ready_at || "").localeCompare(b.ready_at || ""));
}

// A equipe já pediu a conta (caixa ou garçom)? Se só o cliente pediu, ou se entrou pedido novo depois, não.
export const pdvBillAsked = (t) => !!t.bill_requested_at && !!t.bill_staff_at && t.bill_staff_at >= t.bill_requested_at;

// Conta junta ou separada por pessoa. null = pedida por uma tela antiga, que não perguntava.
export const pdvBillMode = (split) => (split == null ? null : split ? "Conta separada" : "Conta junta");

// Papéis de conta pedida que ainda vão sair: "bill" = a conta com os valores; "call" = aviso de que o cliente pediu.
export function pdvBillsToPrint(tabs, printed) {
  return tabs.filter((t) => t.status === "open" && t.bill_requested_at).map((t) => {
    const kind = pdvBillAsked(t) ? "bill" : "call";
    return { kind, tab: t, key: `${kind}:${t.id}:${kind === "bill" ? t.bill_staff_at : t.bill_requested_at}` };
  }).filter((b) => !printed.has(b.key));
}

// Mesas chamando o garçom cujo aviso ainda vai sair. A hora entra na chave: chamar de novo depois de atendido imprime outra vez.
export const pdvCallKey = (t) => `${t.id}|${t.call_at}`;
export function pdvCallsToPrint(tables, printed) {
  return tables.filter((t) => t.call_at && !printed.has(pdvCallKey(t))).sort((a, b) => a.call_at.localeCompare(b.call_at));
}

// Resultado do caixa fechado: informado menos sistema em cada forma. ok se nenhuma faltar: só falta quebra o caixa, sobra não (mas uma sobra não esconde uma falta).
// off null = fechado antes de existir a contagem dessa forma: não entra na conta.
export function pdvCashResult(methods) {
  const rows = methods.map((m) => ({ ...m, off: m.counted == null ? null : (Math.round(m.counted * 100) - Math.round(m.expected * 100)) / 100 }));
  const sum = (f) => rows.reduce((s, m) => s + (f(m.off) ? Math.round(m.off * 100) : 0), 0) / 100;
  return { rows, ok: rows.every((m) => !(m.off < 0)), short: Math.abs(sum((v) => v < 0)), over: sum((v) => v > 0), diff: sum(() => true) };
}

// Quem passa na frente: a prioridade dada à mão mais recente, depois as categorias com prioridade.
const ahead = (a, b) => (b.priority_at || "").localeCompare(a.priority_at || "") || Number(!!b.fast) - Number(!!a.fast);

// Fila da cozinha: prioridade primeiro, depois a ordem de chegada (mesma regra de app.pdv_kds_fill).
export function pdvQueue(orders) {
  return orders.filter((o) => o.status === "new").sort((a, b) => ahead(a, b) || a.created_at.localeCompare(b.created_at) || a.number - b.number);
}

// Comanda grande (mais de 12 itens): vale por 2 vagas na cozinha (mesmo limite de app.pdv_kds_fill).
export const pdvBig = (o) => o.items.filter((i) => !i.cancelled_at).length > 12;

// Comandas grandes que já cabem abertas em 2 vagas, por ordem na tela. Sem vaga sobrando, a grande espera (e rola).
export function pdvWide(orders, slots) {
  let spare = slots - orders.length;
  return new Set(orders.filter((o) => pdvBig(o) && spare-- > 0).map((o) => o.id));
}

// Setores em que há pedido na fila e lugar na tela, mas a comanda grande ocupa a vaga: [{ big: [pedidos], waiting }].
export function pdvHeld(orders, slots) {
  return [...new Set(orders.map((o) => o.sector))].map((sector) => {
    const own = orders.filter((o) => o.sector === sector), making = pdvMaking(own);
    return { big: making.filter(pdvBig), waiting: making.length < slots ? pdvQueue(own).length : 0 };
  }).filter((h) => h.big.length && h.waiting);
}

// Pedidos em produção: prioridade primeiro, depois quem começou antes.
export function pdvMaking(orders) {
  return orders.filter((o) => o.status === "preparing").sort((a, b) => ahead(a, b) || (a.started_at || a.created_at).localeCompare(b.started_at || b.created_at) || a.number - b.number);
}

// Lugar de cada pedido na cozinha, por setor: os que estão em produção ocupam 1, 2, 3… e a fila continua a conta.
export function pdvPlaces(orders) {
  const out = {};
  for (const sector of new Set(orders.map((o) => o.sector))) {
    const own = orders.filter((o) => o.sector === sector);
    [...pdvMaking(own), ...pdvQueue(own)].forEach((o, n) => { out[o.id] = n + 1; });
  }
  return out;
}

// Cozinha: quanto fazer de cada item somando os pedidos em produção, sem a fila (maior primeiro).
export function pdvKitchenSum(orders) {
  const by = new Map();
  for (const o of orders) {
    if (o.status !== "preparing") continue;
    for (const i of o.items) if (!i.cancelled_at) by.set(i.name, (by.get(i.name) || 0) + i.qty);
  }
  return [...by].map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
}

// Ticket médio por pessoa: consumo menos desconto ÷ pessoas, só das contas com consumo e pessoas informadas.
export function pdvTicket(tabs) {
  const list = tabs.filter((t) => t.subtotal > 0 && t.people > 0);
  const people = list.reduce((s, t) => s + t.people, 0), value = list.reduce((s, t) => s + cents(t.subtotal) - cents(t.discount), 0);
  return { people, avg: people ? Math.round(value / people) / 100 : null };
}

// Texto preto ou branco sobre uma cor #rrggbb (contraste WCAG). Cópia em public/pdv-celular.js.
export function pdvInk(hex) {
  const [r, g, b] = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? "#1d1d1b" : "#ffffff";
}

// Tempos médios da cozinha, em segundos: preparo (começou a fazer até ficar pronto) e espera (pediu até
// ficar pronto). Só conta pedido que ficou pronto. null = ainda não há pedido para medir.
export function pdvTimes(orders) {
  const avg = (from) => {
    const list = orders.filter((o) => o.ready_at && o[from] && o.status !== "cancelled").map((o) => new Date(o.ready_at) - new Date(o[from]));
    return list.length ? Math.round(list.reduce((s, ms) => s + ms, 0) / list.length / 1000) : null;
  };
  return { prep: avg("started_at"), wait: avg("created_at") };
}

// Forma de pagamento já marcada ao finalizar um pedido da Neemo. Cartão vem só com a bandeira: null = o caixa escolhe.
export function pdvNeemoMethod(n) {
  const t = String(n.payment || "").toLowerCase();
  if (n.online) return "online";
  if (/voucher|vale|refei|alimenta|alelo|sodexo|pluxee|ticket/.test(t)) return "voucher";
  return [["dinheiro", /dinheiro/], ["pix", /pix/], ["debito", /d[eé]bito/], ["credito", /cr[eé]dito/]].find(([, re]) => re.test(t))?.[0] ?? null;
}

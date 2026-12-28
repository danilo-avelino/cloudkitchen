// Cálculos puros da aba Vendas do PDV. Sem React/DOM — testável via `node --test`.
// O dia vira às 4h: a mesa que pede à 1h da manhã conta no movimento da noite anterior.

const DAY_HOUR = 4;
const DAY = 86400000;
const WEEKDAYS = ["domingo passado", "segunda passada", "terça passada", "quarta passada", "quinta passada", "sexta passada", "sábado passado"];

export const PDV_CANCEL_REASONS = ["Cliente desistiu", "Lançado errado", "Demorou", "Item em falta"];
const OTHER_REASON = "Outro motivo";

const cents = (v) => Math.round((Number(v) || 0) * 100);
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayStart = (d) => { const x = addDays(d, d.getHours() < DAY_HOUR ? -1 : 0); x.setHours(DAY_HOUR, 0, 0, 0); return x; };
export const pdvSalesDay = (d) => iso(dayStart(new Date(d)));

// per = "1" | "7" | "30" ou { from, to } ("AAAA-MM-DD"). O período anterior vai só até a mesma hora,
// senão um dia pela metade é comparado com um dia inteiro.
export function pdvSalesRange(per, now = new Date()) {
  const custom = typeof per === "object";
  const from = custom ? new Date(`${per.from}T0${DAY_HOUR}:00:00`) : addDays(dayStart(now), 1 - Number(per));
  const end = custom ? addDays(new Date(`${per.to}T0${DAY_HOUR}:00:00`), 1) : now;
  const to = end > now ? now : end;
  const days = custom ? Math.round((end - from) / DAY) : Number(per);
  const shift = days === 1 ? 7 : days;
  const vs = days > 1 ? `${days} dias anteriores` : custom ? "mesmo dia da semana anterior" : `${WEEKDAYS[dayStart(now).getDay()]}, até esta hora`;
  return { from, to, prevFrom: addDays(from, -shift), prevTo: addDays(to, -shift), days, vs };
}

// Curva ABC: A até 80% do acumulado, B até 95%, C o resto (mesma régua do Cardápio do delivery).
export function pdvAbc(items, key) {
  const sold = items.filter((x) => x.q > 0).sort((a, b) => b[key] - a[key] || a.name.localeCompare(b.name));
  const total = sum(sold, (x) => x[key]);
  let cum = 0;
  return sold.map((x) => {
    const before = total ? cum / total : 0;
    cum += x[key];
    return { ...x, cls: before < 0.8 ? "A" : before < 0.95 ? "B" : "C", before, share: total ? x[key] / total : 0, cum: total ? cum / total : 0 };
  });
}

// Item que só agrupa (base R$ 0, o valor vem dos complementos): uma parte por complemento pago,
// como "Sushis hots - Hot Ebi". Os outros itens ficam inteiros (null).
export function pdvSplitLine(l) {
  const paid = (l.options || []).filter((o) => cents(o.price) > 0);
  if (!paid.length || sum(paid, (o) => cents(o.price) * o.qty) !== cents(l.price)) return null;
  return paid.map((o) => ({ name: o.name, price: Number(o.price), q: o.qty * l.qty, v: cents(o.price) * o.qty * l.qty }));
}

// Pares que saem na mesma conta. De cada mesa que pediu `a` (o menos pedido dos dois), quantas levaram `b`.
export function pdvPairs(baskets, min = 3) {
  const one = new Map(), two = new Map();
  for (const set of baskets) {
    const keys = [...set].sort();
    keys.forEach((k, i) => {
      one.set(k, (one.get(k) || 0) + 1);
      for (const j of keys.slice(i + 1)) { const id = `${k}\n${j}`; two.set(id, (two.get(id) || 0) + 1); }
    });
  }
  return [...two].filter(([, n]) => n >= min).map(([id, both]) => {
    const [a, b] = id.split("\n").sort((x, y) => one.get(x) - one.get(y));
    return { a, b, both, base: one.get(a), pct: both / one.get(a) };
  }).sort((x, y) => y.both - x.both || y.pct - x.pct);
}

// orders = pedidos com items e tab (do período, do anterior e, para os parados, dos últimos 60 dias).
// catalog = pdv_items, inclusive os arquivados.
export function pdvSales({ orders, catalog, range, now = new Date() }) {
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const keyOf = (l) => l.item_id || `nome:${l.name}`;
  const within = (from, to) => orders.filter((o) => { const t = new Date(o.created_at); return t >= from && t < to; });
  const cur = within(range.from, range.to), prev = within(range.prevFrom, range.prevTo);
  const live = (o) => o.items.filter((i) => !i.cancelled_at);

  const summary = (list) => {
    const tabs = new Map();
    let value = 0, qty = 0;
    for (const o of list) for (const l of live(o)) {
      const t = tabs.get(o.tab_id) || { people: o.tab?.people || 0, value: 0 };
      t.value += cents(l.line_total); tabs.set(o.tab_id, t);
      value += cents(l.line_total); qty += l.qty;
    }
    const counted = [...tabs.values()].filter((t) => t.people > 0), people = sum(counted, (t) => t.people);
    return { value: value / 100, qty, tabs: tabs.size, perTab: tabs.size ? value / tabs.size / 100 : null, perPerson: people ? sum(counted, (t) => t.value) / people / 100 : null };
  };
  const now_ = summary(cur), before = summary(prev);

  // Itens, com o que venderam nos dois períodos.
  const items = new Map();
  const add = (list, q, v) => { for (const o of list) for (const l of live(o)) {
    const k = keyOf(l), c = byId.get(l.item_id);
    const x = items.get(k) || { key: k, name: c?.name || l.name, category: c?.category || "Sem categoria", price: c ? Number(c.price) : Number(l.price), q: 0, v: 0, pq: 0, pv: 0 };
    x[q] += l.qty; x[v] += cents(l.line_total); items.set(k, x);
  } };
  add(cur, "q", "v"); add(prev, "pq", "pv");
  const list = [...items.values()].map((x) => ({ ...x, v: x.v / 100, pv: x.pv / 100, diff: (x.v - x.pv) / 100 }));

  // Para a curva ABC: os mesmos itens, com os que só agrupam separados por complemento.
  const parts = new Map();
  const addParts = (os, q, v) => { for (const o of os) for (const l of live(o)) {
    const item = items.get(keyOf(l)), split = pdvSplitLine(l);
    for (const p of split || [{ q: l.qty, v: cents(l.line_total) }]) {
      const k = split ? `${item.key}\n${p.name}` : item.key;
      const x = parts.get(k) || { key: k, name: split ? `${item.name} - ${p.name}` : item.name, category: item.category, price: split ? p.price : item.price, q: 0, v: 0, pq: 0, pv: 0 };
      x[q] += p.q; x[v] += p.v; parts.set(k, x);
    }
  } };
  addParts(cur, "q", "v"); addParts(prev, "pq", "pv");
  const abcItems = [...parts.values()].map((x) => ({ ...x, v: x.v / 100, pv: x.pv / 100 }));

  const cats = new Map();
  for (const x of list) { const c = cats.get(x.category) || { name: x.category, v: 0, pv: 0 }; c.v += x.v; c.pv += x.pv; cats.set(x.category, c); }

  // Vendas por dia, ou por hora quando o período é um dia só.
  const hourly = range.days === 1;
  const slotOf = (o, from) => { const t = new Date(o.created_at); return hourly ? (t.getHours() - DAY_HOUR + 24) % 24 : Math.round((dayStart(t) - from) / DAY); };
  const slots = Array.from({ length: hourly ? 24 : range.days }, (_, i) => ({ at: hourly ? (i + DAY_HOUR) % 24 : addDays(range.from, i), v: 0, pv: 0 }));
  const fill = (os, from, k) => { for (const o of os) { const s = slots[slotOf(o, from)]; if (s) s[k] += sum(live(o), (l) => cents(l.line_total)) / 100; } };
  fill(cur, range.from, "v"); fill(prev, range.prevFrom, "pv");
  let chart = slots;
  if (hourly) { const used = slots.map((s, i) => (s.v || s.pv ? i : -1)).filter((i) => i >= 0); chart = used.length ? slots.slice(used[0], used.at(-1) + 1) : []; }

  // Um envio vira um pedido por setor, e item transferido copia o pedido: conta cada um uma vez só.
  const sent = new Map(), made = new Map();
  for (const o of cur) {
    if (!live(o).length) continue;
    const k = `${o.number}|${o.created_at}`;
    sent.set(k, o);
    if (o.kds !== false && o.started_at && o.ready_at) made.set(`${k}|${o.sector}`, o);
  }
  const count = {}, daysOpen = {}, hours = {}, prep = {};
  for (const o of sent.values()) {
    const t = new Date(o.created_at), day = dayStart(t), wd = (day.getDay() + 6) % 7, h = (t.getHours() - DAY_HOUR + 24) % 24;
    (count[wd] = count[wd] || {})[h] = (count[wd][h] || 0) + 1;
    (daysOpen[wd] = daysOpen[wd] || new Set()).add(iso(day));
    hours[h] = (hours[h] || 0) + 1;
  }
  for (const o of made.values()) { const h = (new Date(o.created_at).getHours() - DAY_HOUR + 24) % 24; (prep[h] = prep[h] || []).push(new Date(o.ready_at) - new Date(o.started_at)); }
  const hs = Object.keys(hours).map(Number), h0 = Math.min(...hs), h1 = Math.max(...hs);
  const cols = hs.length ? Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i) : [];
  const label = (h) => (h + DAY_HOUR) % 24;
  const heat = Object.keys(count).map(Number).sort((a, b) => a - b).map((wd) => ({ weekday: wd, cells: cols.map((h) => (count[wd][h] || 0) / daysOpen[wd].size) }));

  // Itens que saem na mesma mesa.
  const baskets = new Map();
  for (const o of cur) for (const l of live(o)) { const s = baskets.get(o.tab_id) || new Set(); s.add(keyOf(l)); baskets.set(o.tab_id, s); }
  const pairs = pdvPairs(baskets.values()).slice(0, 8).map((p) => ({ ...p, a: items.get(p.a).name, b: items.get(p.b).name, price: items.get(p.a).price + items.get(p.b).price }));

  // Sobremesa: categoria com esse nome no cardápio.
  const sweet = (l) => /sobremesa/i.test(byId.get(l.item_id)?.category || "");
  const hasSweet = catalog.some((i) => !i.archived_at && /sobremesa/i.test(i.category));
  const sweetTabs = new Set(cur.filter((o) => live(o).some(sweet)).map((o) => o.tab_id));
  const dessert = hasSweet && now_.tabs ? sweetTabs.size / now_.tabs : null;

  const origins = {}, team = new Map();
  for (const o of cur) {
    const v = sum(live(o), (l) => cents(l.line_total));
    if (!live(o).length) continue;
    origins[o.origin] = (origins[o.origin] || 0) + v;
    if (o.origin !== "waiter") continue;
    const w = team.get(o.by_name) || { name: o.by_name || "Sem nome", v: 0, tabs: new Set(), sweet: new Set() };
    w.v += v; w.tabs.add(o.tab_id); if (live(o).some(sweet)) w.sweet.add(o.tab_id);
    team.set(o.by_name, w);
  }

  // Cancelados. Item transferido também tem cancelled_at, mas a venda continua na outra mesa.
  const gone = cur.flatMap((o) => o.items.filter((i) => i.cancelled_at && !i.moved_to));
  const why = new Map(), goneItems = new Map(), others = new Set();
  for (const l of gone) {
    const text = (l.cancel_reason || "").trim(), known = PDV_CANCEL_REASONS.find((r) => r.toLowerCase() === text.toLowerCase());
    if (!known && text) others.add(text);
    why.set(known || OTHER_REASON, (why.get(known || OTHER_REASON) || 0) + l.qty);
    const k = keyOf(l), x = goneItems.get(k) || { name: byId.get(l.item_id)?.name || l.name, q: 0, v: 0 };
    x.q += l.qty; x.v += cents(l.line_total); goneItems.set(k, x);
  }
  const goneValue = sum(gone, (l) => cents(l.line_total)) / 100;

  // Novos: entraram nos últimos 30 dias. O cadastro inicial do cardápio (primeiros 2 dias) não é novidade.
  const start = Math.min(...catalog.map((i) => +new Date(i.created_at))), age = (i) => Math.floor((now - new Date(i.created_at)) / DAY);
  const lastSale = new Map(), soldQty = new Map();
  for (const o of orders) for (const l of live(o)) {
    const t = +new Date(o.created_at);
    lastSale.set(l.item_id, Math.max(lastSale.get(l.item_id) || 0, t)); soldQty.set(l.item_id, (soldQty.get(l.item_id) || 0) + l.qty);
  }
  const menu = catalog.filter((i) => !i.archived_at);
  const fresh = menu.filter((i) => age(i) < 30 && new Date(i.created_at) - start > 2 * DAY).map((i) => ({ name: i.name, days: age(i), q: soldQty.get(i.id) || 0 })).sort((a, b) => b.q - a.q);
  const idle = menu.filter((i) => age(i) >= 30).map((i) => ({ name: i.name, last: lastSale.get(i.id) ? Math.floor((now - lastSale.get(i.id)) / DAY) : null }))
    .filter((i) => i.last == null || i.last >= 30).sort((a, b) => (b.last ?? Infinity) - (a.last ?? Infinity) || a.name.localeCompare(b.name));

  return {
    now: now_, before, hourly, chart, items: list, abcItems,
    // Sem o período anterior inteiro (PDV ligado no meio dele), a comparação mostraria um crescimento falso.
    hasPrev: start <= +range.prevFrom + DAY && prev.some((o) => live(o).length),
    cats: [...cats.values()].sort((a, b) => b.v - a.v),
    ups: list.filter((x) => x.diff > 0).sort((a, b) => b.diff - a.diff), downs: list.filter((x) => x.diff < 0).sort((a, b) => a.diff - b.diff),
    fresh, idle, hours: cols.map(label), heat, peak: hs.length ? label(hs.reduce((m, h) => (hours[h] > hours[m] ? h : m))) : null,
    prep: cols.filter((h) => prep[h]).map((h) => ({ hour: label(h), min: Math.round(sum(prep[h], (x) => x) / prep[h].length / 60000) })),
    pairs, dessert,
    team: [...team.values()].map((w) => ({ name: w.name, v: w.v / 100, tabs: w.tabs.size, perTab: w.v / w.tabs.size / 100, dessert: hasSweet ? w.sweet.size / w.tabs.size : null })).sort((a, b) => b.v - a.v),
    origins: ["waiter", "qr", "online", "cashier"].filter((k) => origins[k] != null).map((k) => ({ id: k, v: origins[k] / 100, share: now_.value ? origins[k] / 100 / now_.value : 0 })),
    gone: {
      q: sum(gone, (l) => l.qty), v: goneValue, share: now_.value + goneValue ? goneValue / (now_.value + goneValue) : 0,
      why: [...why].map(([name, q]) => ({ name, q })).sort((a, b) => (a.name === OTHER_REASON) - (b.name === OTHER_REASON) || b.q - a.q), others: [...others],
      items: [...goneItems.values()].map((x) => ({ ...x, v: x.v / 100 })).sort((a, b) => b.v - a.v),
    },
  };
}

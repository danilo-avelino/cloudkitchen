import { test } from "node:test";
import assert from "node:assert/strict";
import { pdvSales, pdvSalesRange, pdvSalesDay, pdvAbc, pdvPairs } from "./lib-pdv-sales.js";

const NOW = new Date(2026, 11, 23, 20, 30); // quarta
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const catalog = [
  { id: "a", name: "Poke", category: "Pokes", price: 50, created_at: new Date(2026, 9, 1).toISOString(), archived_at: null },
  { id: "b", name: "Romeu", category: "Sobremesas!", price: 20, created_at: new Date(2026, 9, 1).toISOString(), archived_at: null },
  { id: "c", name: "Tataki", category: "Pratos", price: 40, created_at: new Date(2026, 9, 2).toISOString(), archived_at: null },
  { id: "d", name: "Novidade", category: "Pratos", price: 40, created_at: at(13, 12), archived_at: null },
];
let n = 0;
const line = (item_id, qty = 1, x = {}) => { const c = catalog.find((i) => i.id === item_id); return { item_id, name: c.name, price: c.price, qty, line_total: c.price * qty, cancelled_at: null, cancel_reason: null, moved_to: null, ...x }; };
const order = (tab_id, created_at, items, x = {}) => ({ tab_id, number: ++n, sector: "Cozinha", origin: "waiter", by_name: "Bia", created_at, started_at: created_at, ready_at: null, kds: true, tab: { people: 2 }, items, ...x });

test("o dia vira às 4h", () => {
  assert.equal(pdvSalesDay(at(23, 1)), "2026-12-22");
  assert.equal(pdvSalesDay(at(23, 4)), "2026-12-23");
});

test("períodos: hoje compara com a semana passada até a mesma hora", () => {
  const r = pdvSalesRange("1", NOW);
  assert.equal(+r.from, +new Date(2026, 11, 23, 4)); assert.equal(+r.to, +NOW);
  assert.equal(+r.prevTo, +new Date(2026, 11, 16, 20, 30));
  assert.equal(r.vs, "quarta passada, até esta hora");
  const s = pdvSalesRange("7", NOW);
  assert.equal(+s.from, +new Date(2026, 11, 17, 4)); assert.equal(+s.prevFrom, +new Date(2026, 11, 10, 4));
  const c = pdvSalesRange({ from: "2026-12-01", to: "2026-12-10" }, NOW);
  assert.equal(c.days, 10); assert.equal(+c.to, +new Date(2026, 11, 11, 4)); assert.equal(+c.prevFrom, +new Date(2026, 10, 21, 4));
  assert.equal(+pdvSalesRange({ from: "2026-12-20", to: "2026-12-23" }, NOW).to, +NOW); // não passa de agora
});

test("curva ABC: 80% e 95%", () => {
  const l = [["x", 80], ["y", 10], ["w", 6], ["z", 4]].map(([name, v]) => ({ name, q: 1, v }));
  assert.deepEqual(pdvAbc(l, "v").map((x) => x.cls), ["A", "B", "B", "C"]);
  assert.deepEqual(pdvAbc([], "v"), []);
});

test("curva ABC: item de base zero é separado por complemento pago", () => {
  const hots = { id: "h", name: "Sushis hots", category: "Sushis", price: 0, created_at: catalog[0].created_at, archived_at: null };
  const opt = (name, price, qty = 1) => ({ group: "Recheio", name, price, qty });
  const hot = (qty, price, options) => ({ ...line("a"), item_id: "h", name: hots.name, price, qty, line_total: price * qty, options });
  const orders = [
    order("t1", at(23, 19), [hot(2, 54.97, [opt("Hot Ebi", 19.99, 2), opt("Hot Kani", 14.99), opt("Shoyu", 0)])]),
    order("t2", at(23, 20), [hot(1, 19.99, [opt("Hot Ebi", 19.99)]), line("a", 1, { price: 53, line_total: 53, options: [opt("Molho", 3)] })]),
    order("t3", at(16, 19), [hot(1, 14.99, [opt("Hot Kani", 14.99)])]),
  ];
  const s = pdvSales({ orders, catalog: [...catalog, hots], range: pdvSalesRange("1", NOW), now: NOW });
  assert.deepEqual(s.abcItems.map((x) => [x.name, x.q, x.v, x.pq, x.pv]), [["Sushis hots - Hot Ebi", 5, 99.95, 0, 0], ["Sushis hots - Hot Kani", 2, 29.98, 1, 14.99], ["Poke", 1, 53, 0, 0]]);
  assert.equal(Math.round(s.abcItems.reduce((t, x) => t + x.v, 0) * 100), Math.round(s.now.value * 100));
  assert.deepEqual(s.items.map((x) => x.name), ["Sushis hots", "Poke"]);
});

test("pares: a base é o item menos pedido", () => {
  const p = pdvPairs([new Set(["a", "b"]), new Set(["a", "b"]), new Set(["a", "b"]), new Set(["a"])]);
  assert.deepEqual(p, [{ a: "b", b: "a", both: 3, base: 3, pct: 1 }]);
  assert.deepEqual(pdvPairs([new Set(["a", "b"])]), []);
});

test("vendas: soma, transferência não duplica nem vira cancelamento, equipe e origem", () => {
  const moved = order("t1", at(23, 19), [line("a", 1, { cancelled_at: "x", moved_to: "Mesa 2" })]);
  const orders = [
    moved, { ...moved, tab_id: "t2", items: [line("a")] },
    order("t1", at(23, 20), [line("b"), line("a", 2, { cancelled_at: "x", cancel_reason: "demorou" })], { ready_at: at(23, 20, 12) }),
    order("t3", at(23, 20, 5), [line("a")], { origin: "qr", by_name: "Cliente", tab: { people: null } }),
    order("t4", at(16, 19), [line("a", 3)]), // semana passada
    order("t5", at(16, 22), [line("a", 9)]), // depois desta hora: fora da comparação
  ];
  const s = pdvSales({ orders, catalog, range: pdvSalesRange("1", NOW), now: NOW });
  assert.equal(s.now.value, 120); assert.equal(s.now.qty, 3); assert.equal(s.now.tabs, 3); assert.equal(s.now.perTab, 40);
  assert.equal(s.now.perPerson, 17.5); // t3 não informou pessoas
  assert.equal(s.before.value, 150);
  assert.deepEqual([s.gone.q, s.gone.v, s.gone.why], [2, 100, [{ name: "Demorou", q: 2 }]]);
  assert.deepEqual(s.origins.map((o) => [o.id, o.v]), [["waiter", 70], ["qr", 50]]);
  assert.deepEqual(s.team, [{ name: "Bia", v: 70, tabs: 2, perTab: 35, dessert: 0.5 }]);
  assert.deepEqual(s.hours, [19, 20]); assert.deepEqual(s.heat, [{ weekday: 2, cells: [1, 2] }]);
  assert.deepEqual(s.prep, [{ hour: 20, min: 12 }]);
  assert.equal(s.downs[0].name, "Poke"); assert.equal(s.downs[0].diff, -50);
  assert.deepEqual(s.chart.map((c) => [c.at, c.v, c.pv]), [[19, 50, 150], [20, 70, 0]]);
});

test("novos e parados: o cadastro inicial não é novidade", () => {
  const orders = [order("t1", at(20, 19), [line("a"), line("d", 4)]), order("t2", new Date(2026, 10, 10, 20).toISOString(), [line("b")])];
  const s = pdvSales({ orders, catalog, range: pdvSalesRange("30", NOW), now: NOW });
  assert.deepEqual(s.fresh, [{ name: "Novidade", days: 10, q: 4 }]);
  assert.deepEqual(s.idle, [{ name: "Tataki", last: null }, { name: "Romeu", last: 43 }]);
});

test("sem nenhuma venda não quebra", () => {
  const s = pdvSales({ orders: [], catalog: [], range: pdvSalesRange("7", NOW), now: NOW });
  assert.equal(s.now.perTab, null); assert.equal(s.peak, null); assert.equal(s.dessert, null); assert.equal(s.chart.length, 7); assert.deepEqual(s.heat, []);
});

test("PDV ligado no meio do período anterior: não compara", () => {
  const orders = [order("t1", at(22, 19), [line("a")]), order("t2", at(15, 19), [line("a")])];
  const on = (day) => pdvSales({ orders, catalog: [{ ...catalog[0], created_at: at(day, 12) }], range: pdvSalesRange("7", NOW), now: NOW }).hasPrev;
  assert.equal(on(9), true);
  assert.equal(on(14), false);
});

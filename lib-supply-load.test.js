// Testes do cálculo de carregamento. Rodar: `node --test lib-supply-load.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { upcomingLoadDates, cycleDaysAfter, daysUntil, loadQty, orderWindows, suggestOrder, supplyCards } from "./lib-supply-load.js";

// 2026-11-02 é uma segunda-feira
const MON = new Date(2026, 10, 2, 15, 30);

test("próximas datas: hoje conta e respeita a ordem", () => {
  const ds = upcomingLoadDates([1, 4], MON, 3); // seg e qui
  assert.deepEqual(ds.map((d) => d.getDate()), [2, 5, 9]);
});

test("sem dias = sem datas", () => {
  assert.deepEqual(upcomingLoadDates([], MON), []);
  assert.equal(cycleDaysAfter([], MON), 0);
});

test("ciclo até o próximo carregamento", () => {
  assert.equal(cycleDaysAfter([1, 4], MON), 3);                 // seg → qui
  assert.equal(cycleDaysAfter([1, 4], new Date(2026, 10, 5)), 4); // qui → seg
  assert.equal(cycleDaysAfter([1], MON), 7);                    // só segunda
});

test("dias até o carregamento", () => {
  assert.equal(daysUntil(new Date(2026, 10, 2), MON), 0);
  assert.equal(daysUntil(new Date(2026, 10, 5), MON), 3);
});

test("envia cobertura do ciclo + mínimo, menos estoque e trânsito", () => {
  // 3/dia, ciclo 3 dias, mín 2 → alvo 11; tem 4, 1 a caminho → 6
  const r = loadQty({ qty: 4, reorder: 2, usage30d: 90, inTransit: 1, unit: "kg" }, { daysUntilLoad: 0, cycleDays: 3 });
  assert.equal(r.need, 6);
});

test("desconta o consumo até o dia do carregamento", () => {
  // tem 10, consome 3/dia, carrega em 2 dias → previsto 4; alvo 3×3+2=11 → 7
  const r = loadQty({ qty: 10, reorder: 2, usage30d: 90, inTransit: 0, unit: "kg" }, { daysUntilLoad: 2, cycleDays: 3 });
  assert.equal(r.projected, 4);
  assert.equal(r.need, 7);
});

test("estoque sobrando = não envia", () => {
  const r = loadQty({ qty: 50, reorder: 2, usage30d: 30, inTransit: 0, unit: "kg" }, { daysUntilLoad: 0, cycleDays: 3 });
  assert.equal(r.need, 0);
});

test("sem consumo: completa até o mínimo", () => {
  const r = loadQty({ qty: 1, reorder: 5, usage30d: 0, inTransit: 0, unit: "kg" }, { daysUntilLoad: 0, cycleDays: 7 });
  assert.equal(r.need, 4);
});

test("item contável arredonda para cima", () => {
  const r = loadQty({ qty: 0, reorder: 0, usage30d: 10, inTransit: 0, unit: "un" }, { daysUntilLoad: 0, cycleDays: 4 });
  assert.equal(r.need, 2); // 1,33 → 2
});

test("prazo do pedido: fecha na véspera às 18h", () => {
  const cfg = { loadDays: [2, 5], cutoffDays: 1, cutoffTime: "18:00" };
  const w = orderWindows(cfg, MON, 2); // segunda 15:30, entrega terça fecha 18:00
  assert.deepEqual(w.map((x) => x.date.getDate()), [3, 6]);
  const tarde = orderWindows(cfg, new Date(2026, 10, 2, 18, 30), 1);
  assert.equal(tarde[0].date.getDate(), 6);
  assert.deepEqual(orderWindows({ loadDays: [] }, MON), []);
});

test("sugestão respeita o máximo e o que já foi pedido", () => {
  const row = { qty: 5, reorder: 10, max: 30, usage30d: 300, inTransit: 0, ordered: 0, unit: "un" };
  const opt = { loadDays: [2], loadDate: new Date(2026, 10, 3), now: MON };
  assert.equal(suggestOrder(row, opt), 25);
  assert.equal(suggestOrder({ ...row, ordered: 20 }, opt), 5);
  assert.equal(suggestOrder({ ...row, max: 0 }, opt), 80);
});

test("sem dia de entrega: do mínimo até o máximo, negativo conta como zero", () => {
  const row = { qty: -9, reorder: 16, max: 21, usage30d: 62, unit: "un" };
  assert.equal(suggestOrder(row, {}), 21);
  assert.equal(suggestOrder({ ...row, qty: 16 }, {}), 5);
  assert.equal(suggestOrder({ ...row, qty: 17 }, {}), 0);
  assert.equal(suggestOrder({ ...row, ordered: 21 }, {}), 0);
  assert.equal(suggestOrder({ ...row, qty: 0, reorder: 0, max: 0 }, {}), 0);
});

// ---- Pedido da unidade no quadro de Requisições ----
const NOW = new Date(2026, 11, 31, 15, 0);
const STOCK = [{ id: "a", name: "Coca", qty: 19, cost: 40 }, { id: "b", name: "Guaraná", qty: 1, cost: 20 }, { id: "c", name: "Lemon", qty: -2, cost: 50 }];
const REQ = {
  id: "r1", code: "SOL-1", status: "pending", requesterName: "Dom Severino", requestedAt: "2026-12-31T09:00:00Z", deliveryDate: "2027-01-02", transfers: [],
  items: [{ supplierItemId: "a", name: "Coca velha", qty: 6, unit: "un" }, { supplierItemId: "b", name: "Guaraná", qty: 2, unit: "un" }, { supplierItemId: "c", name: "Lemon", qty: 2, unit: "un" }],
};
const load = (patch, items = {}) => ({
  id: "t1", status: "draft", totalValue: null, sentAt: null, ...patch,
  items: [{ fromItemId: "a", name: "Coca", unit: "un", orderedQty: 6, qty: 6, pickedAt: "2026-12-31T10:00:00Z", ...items }, { fromItemId: "b", name: "Guaraná", unit: "un", orderedQty: 2, qty: 1, pickedAt: "2026-12-31T10:05:00Z" }],
});
const card = (patch) => supplyCards([{ ...REQ, ...patch }], STOCK, NOW)[0];

test("pedido novo: pendente, mostra o pedido e avisa o que falta (negativo conta como zero)", () => {
  const c = card({});
  assert.equal(c.status, "pending");
  assert.equal(c.day, "02/01");
  assert.deepEqual(c.items[0], ["Coca", "6 un", "a"]);
  assert.deepEqual(c.lines.map((l) => l.qty), [6, 1, 0]);
  assert.deepEqual(c.short, ["Guaraná (1 de 2 un)", "Lemon (0 de 2 un)"]);
  assert.equal(c.totalNum, 6 * 40 + 2 * 20 + 2 * 50);
});

test("carga separada pela metade continua pendente; completa vira separada", () => {
  const half = card({ status: "approved", transfers: [load({}, { pickedAt: null })] });
  assert.equal(half.status, "pending");
  assert.equal(half.started, true);
  const done = card({ status: "approved", transfers: [load({})] });
  assert.equal(done.status, "separated");
  assert.equal(done.separatedAt, "2026-12-31T10:05:00Z");
  assert.deepEqual(done.items[1], ["Guaraná", "1 de 2 un", "b"]);
  assert.equal(done.totalNum, 6 * 40 + 20);
});

test("entregue só no dia em que saiu; carga cancelada devolve o pedido para a fila", () => {
  const sent = { status: "sent", totalValue: 260, sentAt: NOW.toISOString() };
  assert.equal(card({ status: "approved", transfers: [load(sent)] }).status, "delivered");
  assert.equal(card({ status: "fulfilled", transfers: [load({ ...sent, status: "received" })] }).totalNum, 260);
  assert.equal(card({ status: "approved", transfers: [load({ ...sent, sentAt: new Date(2026, 11, 30).toISOString() })] }), undefined);
  assert.equal(card({ status: "approved", transfers: [load({ ...sent, status: "cancelled" })] }).status, "pending");
});

test("pedido sem itens ainda está sendo gravado; correção da unidade muda a assinatura", () => {
  assert.equal(card({ items: [] }), undefined);
  assert.notEqual(card({}).sig, card({ items: [{ ...REQ.items[0], qty: 7 }, ...REQ.items.slice(1)] }).sig);
});

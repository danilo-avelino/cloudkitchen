import test from "node:test";
import assert from "node:assert/strict";
import { neemoOrder, neemoNum, neemoSteps, neemoTarget, neemoTime } from "./supabase/functions/pdv/neemo.js";
import { pdvToPrint, pdvPrintLater, pdvTotals, pdvNeemoMethod } from "./lib-pdv.js";

const base = { id: 9001, order_number: 57, forma_entrega: 1, name: "Ana", street: "Rua A", number: "10", neighborhood: "Aldeota", payment_method: "Dinheiro", troco: "100.00",
  sub_total: "80.00", tax: 8, total_discount: 5, total: "83.00",
  ItemOrder: [{ title: "Combo 20", quantity: 2, total: 80, notes: "sem cebolinha", ComplementCategories: [{ title: "Molho", Complements: [{ title: "Shoyu", quantity: 2, price_un: 0 }] }] }] };

test("entrega: rótulo, endereço, valores e itens", () => {
  const r = neemoOrder(base);
  assert.equal(r.label, "Pedido 57 · Entrega");
  assert.equal(r.neemo.house, "10");
  assert.equal(r.neemo.total, 83);
  assert.equal(r.neemo.change, 100);
  assert.deepEqual(r.items, [{ name: "Combo 20", qty: 2, notes: "sem cebolinha", options: [{ group: "Molho", name: "Shoyu", qty: 2, price: 0 }] }]);
  assert.equal(r.neemo.items[0].total, 80);
});

test("retirada, mesa e pedido sem número", () => {
  assert.equal(neemoOrder({ ...base, forma_entrega: "2" }).label, "Pedido 57 · Retirada");
  assert.equal(neemoOrder({ ...base, forma_entrega: 3, table_name: "Mesa 4" }).label, "Pedido 57 · Mesa 4");
  assert.equal(neemoOrder({ ...base, order_number: null }).number, 9001);
});

test("combos, adicionais e brindes não se perdem; pedido ilegível avisa", () => {
  const r = neemoOrder({ ...base, ItemOrder: null, PromotionGroupOrders: [{ name: "Promo", quantity: 1, total: 50, Products: [{ name: "Temaki", quantity: 2, Options: [{ title: "Salmão", quantity: 1 }] }] }],
    OrderAdditionals: [{ title: "Hashi", Additionals: [{ title: "Par", quantity: 3, price_un: 1 }] }], Vouchers: [{ voucher_brinde: "Harumaki" }] });
  assert.deepEqual(r.items.map((i) => i.name), ["Promo", "Hashi", "Brinde: Harumaki"]);
  assert.deepEqual(r.items[0].options.map((o) => `${o.qty} ${o.name}`), ["2 Temaki", "1 Salmão"]);
  assert.match(neemoOrder({ ...base, ItemOrder: [] }).items[0].name, /Confira os itens/);
});

test("quantidade fora de 1 a 99 vai no nome", () => {
  const i = neemoOrder({ ...base, ItemOrder: [{ title: "Hot", quantity: 150 }] }).items[0];
  assert.deepEqual([i.name, i.qty], ["150 x Hot", 1]);
});

test("números e datas", () => {
  assert.equal(neemoNum("1.234,50"), 1234.5);
  assert.equal(neemoNum(null), 0);
  const at = Date.parse("2026-12-26T01:30:00Z");
  assert.equal(neemoTime("2026-12-25 22:30:00"), at);
  assert.equal(neemoTime("25/12/2026 22:30"), at);
  assert.equal(neemoTime("2026-12-26T01:30:00Z"), at);
  assert.equal(neemoTime("ontem"), null);
});

test("comanda da Neemo só sai com o pedido pronto, uma vez", () => {
  const o = (status) => [{ id: "n", origin: "neemo", status, items: [{}] }];
  for (const s of ["new", "preparing", "cancelled"]) assert.equal(pdvToPrint(o(s), new Set()).length, 0);
  for (const s of ["ready", "delivered"]) assert.equal(pdvToPrint(o(s), new Set()).length, 1);
  assert.equal(pdvToPrint(o("ready"), new Set(["n"])).length, 0);
  assert.equal(pdvPrintLater(o("preparing")[0]), true);
  assert.equal(pdvPrintLater(o("ready")[0]), false);
  assert.equal(pdvPrintLater({ origin: "qr", status: "new" }), false);
});

test("a conta vale o total da Neemo; cancelada inteira vale 0", () => {
  const tab = { neemo: { total: 83 }, discount: 0, service_pct: 0 };
  assert.deepEqual(pdvTotals(tab, [{ line_total: 0 }], [{ amount: 83 }]), { subtotal: 83, discount: 0, service: 0, total: 83, paid: 83, due: 0 });
  assert.equal(pdvTotals(tab, [{ line_total: 0, cancelled_at: "x" }]).total, 0);
});

test("situação enviada para a Neemo", () => {
  assert.deepEqual(["preparing", "ready", "delivered"].map((s) => neemoTarget("pickup", s)), [1, 4, 2]);
  assert.deepEqual(["preparing", "ready", "delivered"].map((s) => neemoTarget("delivery", s)), [1, 1, 4]);
  assert.deepEqual(neemoSteps(1, 4), [4]);
  assert.deepEqual(neemoSteps(0, 4), [1, 4]);
  for (const now of [2, 4, 3]) assert.deepEqual(neemoSteps(now, 4), []);
});

test("variação e combo aparecem no item", () => {
  const names = (o) => neemoOrder({ ...base, ...o }).items.map((i) => i.name);
  assert.deepEqual(names({ ItemOrder: [{ title: "Hot", name: "4 und." }, { title: "Hot (4 Unidades)", name: "4 unidades" }] }), ["Hot · 4 und.", "Hot (4 Unidades)"]);
  assert.deepEqual(names({ ItemOrder: [], ComboOrders: [{ title: "Combo casal" }] }), ["Combo casal"]);
});

test("forma de pagamento sugerida; bandeira do cartão não diz débito ou crédito", () => {
  const of = (payment, online = false) => pdvNeemoMethod({ payment, online });
  assert.deepEqual([of("Visa", true), of("Dinheiro"), of("Pix"), of("Alelo Refeição"), of("Cartão de débito"), of("Visa"), of("")], ["online", "dinheiro", "pix", "voucher", "debito", null, null]);
});

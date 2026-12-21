import { test } from "node:test";
import assert from "node:assert/strict";
import { pdvTotals, pdvSplit, pdvMoney, pdvParseList, pdvToPrint, pdvCategories } from "./lib-pdv.js";

test("totais: taxa sobre consumo menos desconto, ignorando cancelados e estornos", () => {
  const lines = [{ line_total: 33.33 }, { line_total: 47.9 }, { line_total: 19.98 }, { line_total: 500, cancelled_at: "x" }];
  assert.deepEqual(pdvTotals({ service_pct: 10, discount: 0 }, lines), { subtotal: 101.21, discount: 0, service: 10.12, total: 111.33, paid: 0, due: 111.33 });
  assert.deepEqual(pdvTotals({ service_pct: 10, discount: 1.21 }, lines, [{ amount: 60 }, { amount: 50, voided_at: "x" }]),
    { subtotal: 101.21, discount: 1.21, service: 10, total: 110, paid: 60, due: 50 });
});

test("desconto nunca passa do consumo", () => {
  assert.equal(pdvTotals({ service_pct: 10, discount: 50 }, [{ line_total: 20 }]).total, 0);
});

test("dividir a conta arredonda para cima e a última parte fecha", () => {
  assert.equal(pdvSplit(100, 3), 33.34);
  assert.equal(pdvSplit(33.32, 1), 33.32);
});

test("valores em formato brasileiro", () => {
  assert.equal(pdvMoney("1.234,56"), 1234.56);
  assert.equal(pdvMoney("8,5"), 8.5);
  assert.equal(pdvMoney("8.50"), 8.5);
  assert.equal(pdvMoney("1.500"), 1500);
  assert.equal(pdvMoney("R$ 10"), 10);
  assert.equal(pdvMoney("0"), 0);
  assert.equal(pdvMoney(""), null);
  assert.equal(pdvMoney("abc"), null);
});

test("lista colada: aceita ; e tab, aponta as linhas com erro", () => {
  const r = pdvParseList("Carne de sol; 47,90; com macaxeira\n\nSuco\t9,99\nSem preço\n");
  assert.deepEqual(r.items, [
    { name: "Carne de sol", price: 47.9, description: "com macaxeira" },
    { name: "Suco", price: 9.99, description: null },
  ]);
  assert.deepEqual(r.errors, [4]);
});

test("impressão automática: só pedido em aberto, ainda não impresso e com item válido", () => {
  const o = (id, status, cancelled) => ({ id, status, items: [{ cancelled_at: cancelled ? "x" : null }] });
  const list = [o("a", "new"), o("b", "preparing"), o("c", "ready"), o("d", "new", true), o("e", "new")];
  assert.deepEqual(pdvToPrint(list, new Set(["a"])).map((x) => x.id), ["b", "e"]);
});

test("categorias: ordem do cardápio, contagem e foto do primeiro item com foto", () => {
  const i = (category, photo_path) => ({ category, photo_path });
  assert.deepEqual(pdvCategories([i("Pratos", "a"), i("Bebidas", null), i("Pratos", "b"), i("Bebidas", "c")]), [
    { name: "Pratos", photo: "a", count: 2 },
    { name: "Bebidas", photo: "c", count: 2 },
  ]);
  assert.deepEqual(pdvCategories([]), []);
});

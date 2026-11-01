// Testes do cálculo de carregamento. Rodar: `node --test lib-supply-load.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { upcomingLoadDates, cycleDaysAfter, daysUntil, loadQty } from "./lib-supply-load.js";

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

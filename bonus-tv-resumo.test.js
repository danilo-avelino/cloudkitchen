import { test } from "node:test";
import assert from "node:assert/strict";
import { weekReport } from "./supabase/functions/bonus-tv/resumo.js";

const curMon = "2026-12-21";
const items = [
  { id: "s", name: "SALMÃO", unit: "kg", byKey: {
    "2026-12-01": { qty: 80, cost: 4000 }, "2026-12-14": { qty: 20, cost: 1000 }, "2026-12-18": { qty: 60, cost: 3000 },
    "2026-12-21": { qty: 20, cost: 1000 }, "2026-12-24": { qty: 50, cost: 2500 } } },
  { id: "a", name: "ATUM", unit: "kg", byKey: { "2026-12-22": { qty: 10, cost: 700 } } },
];
const rev = { "2026-12-14": 4000, "2026-12-15": 1000, "2026-12-18": 9000, "2026-12-21": 4000, "2026-12-22": 1000 };

test("compara os mesmos dias e corta no último dia com faturamento", () => {
  const r = weekReport({ revenueByDay: rev, items, today: "2026-12-25", curMon });
  assert.deepEqual([r.isCurrent, r.from, r.to, r.prevFrom, r.prevTo], [true, "2026-12-21", "2026-12-22", "2026-12-14", "2026-12-15"]);
  assert.equal(r.cmv, 34);
  assert.equal(r.prevCmv, 20);
  assert.equal(r.driver, "ATUM");
  assert.deepEqual(r.top.map((t) => [t.name, t.qty, t.prevQty]), [["SALMÃO", 20, 20], ["ATUM", 10, 0]]);
  assert.deepEqual(r.salmon, { weekKg: 40, price: 50, nowKg: 20 });
});

test("o dia de hoje, ainda aberto, não entra", () => {
  assert.equal(weekReport({ revenueByDay: rev, items, today: "2026-12-22", curMon }).to, "2026-12-21");
});

test("sem dia encerrado na semana, mostra a última semana fechada", () => {
  const r = weekReport({ revenueByDay: rev, items, today: "2026-12-21", curMon });
  assert.deepEqual([r.isCurrent, r.from, r.to, r.prevFrom], [false, "2026-12-14", "2026-12-20", "2026-12-07"]);
});

test("sem dados não quebra", () => {
  const r = weekReport({ revenueByDay: {}, items: [], today: "2026-12-25", curMon });
  assert.deepEqual([r.cmv, r.driver, r.salmon, r.top], [null, null, null, []]);
});

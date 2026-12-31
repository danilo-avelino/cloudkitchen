// Rodar: `node --test lib-production.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planProduction, reasonText, missingInputs, lotStatus, useFirst, pickLot, expiryDate,
  recipeTeams, forTeam, maxBatches, shelfDaysOf, dayText, consolidateOrders, yieldByItem, toStockUnit, isoDay,
} from "./lib-production.js";

const TODAY = new Date(2026, 11, 31, 9, 0); // quinta (4)
const carne = { id: "c", name: "Carne de sol", unit: "kg", qty: 6, cost: 50, itemKind: "raw" };
const porc = { id: "p", name: "Carne de sol 200 g", unit: "un", qty: 10, reorder: 15, max: 40, itemKind: "transformed" };
const recipe = { id: "r", name: "Carne de sol porcionada", inputs: [{ itemId: "c", qty: 4.4, unit: "kg" }], outputs: [{ itemId: "p", expectedQty: 20 }] };
const plan = (o) => planProduction({ items: [carne, porc], recipes: [recipe], orders: [], demand: [], schedules: [], today: TODAY, ...o });

test("abaixo do mínimo: repõe até o máximo e arredonda para receita inteira", () => {
  const { rows } = plan({});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].batches, 2);           // falta 30, cada receita faz 20
  assert.equal(rows[0].outputs[0].makes, 40);
  assert.equal(rows[0].reasons[0].kind, "min");
});

test("pedido de unidade soma ao mínimo e traz a data de entrega", () => {
  const { rows } = plan({ demand: [{ itemId: "p", qty: 40, kind: "unit", who: "Dom Severino", due: "2027-01-02" }] });
  assert.equal(rows[0].batches, 4);           // 40 máx − (10 − 40) = 70
  assert.equal(rows[0].due, "2027-01-02");
  assert.equal(reasonText({ ...rows[0].reasons[0], due: "2027-01-01" }, String, TODAY), "Dom Severino pediu 40 para amanhã");
});

test("o que já está em produção desconta", () => {
  const { rows } = plan({ orders: [{ status: "issued", outputs: [{ itemId: "p", expectedQty: 30 }] }] });
  assert.equal(rows.length, 0);
});

test("saldo negativo antigo não vira produção gigante", () => {
  const { rows } = plan({ items: [carne, { ...porc, qty: -1181 }] });
  assert.equal(rows[0].batches, 2);           // 40 ÷ 20, não 1221 ÷ 20
});

test("agenda do dia é piso e desconta o que já foi feito hoje", () => {
  const cheio = [carne, { ...porc, qty: 35 }];
  const schedules = [{ recipeId: "r", weekday: 4, batches: 2 }];
  assert.equal(plan({ items: cheio, schedules }).rows[0].batches, 2);
  const feito = [{ status: "completed", recipeId: "r", batches: 1, createdAt: TODAY.toISOString(), outputs: [] }];
  assert.equal(plan({ items: cheio, schedules, orders: feito }).rows[0].batches, 1);
  assert.equal(plan({ items: cheio, schedules: [{ ...schedules[0], weekday: 2 }] }).rows.length, 0);
});

test("duas receitas do mesmo item não dobram a produção", () => {
  const { rows } = plan({ recipes: [recipe, { ...recipe, id: "r2", name: "Outra" }] });
  assert.equal(rows.length, 1);
});

test("item produzido sem receita aparece como órfão", () => {
  const { rows, orphans } = plan({ recipes: [] });
  assert.equal(rows.length, 0);
  assert.equal(orphans[0].item.id, "p");
});

test("insumo que falta para o lote", () => {
  const m = missingInputs(recipe, 2, new Map([["c", carne]]));
  assert.deepEqual([m[0].need, m[0].have, m[0].missing], [8.8, 6, 2.8]);
});

test("validade em palavras de cozinha", () => {
  assert.equal(lotStatus("2026-12-31", TODAY).label, "Vence hoje");
  assert.equal(lotStatus("2027-01-01", TODAY).label, "Vence amanhã");
  assert.equal(lotStatus("2026-12-29", TODAY).level, "expired");
  assert.equal(lotStatus(null, TODAY).level, "none");
  assert.equal(expiryDate(5, TODAY), "2027-01-05");
  assert.equal(expiryDate(null, TODAY), null);
  assert.equal(isoDay(TODAY), "2026-12-31");
});

test("usar primeiro e lote da separação", () => {
  const lots = [
    { id: 1, itemId: "p", qtyLeft: 5, expiresAt: "2027-01-05" },
    { id: 2, itemId: "p", qtyLeft: 5, expiresAt: "2027-01-01" },
    { id: 3, itemId: "p", qtyLeft: 5, expiresAt: "2026-12-30" },
    { id: 4, itemId: "p", qtyLeft: 0, expiresAt: "2026-12-31" },
  ];
  assert.deepEqual(useFirst(lots, { today: TODAY }).map((l) => l.id), [3, 2]);
  assert.equal(pickLot(lots, "p", TODAY).id, 2); // vencido nunca é separado
});

test("quadro consolidado soma unidades e aponta a falta", () => {
  const reqs = [
    { requesterTenantId: "a", items: [{ supplierItemId: "p", name: "x", qty: 8, unit: "un" }] },
    { requesterTenantId: "b", items: [{ supplierItemId: "p", name: "x", qty: 6, unit: "un" }, { supplierItemId: "c", name: "y", qty: 2, unit: "kg" }] },
  ];
  const rows = consolidateOrders(reqs, [carne, porc]);
  assert.deepEqual([rows[0].name, rows[0].total, rows[0].have, rows[0].missing], ["Carne de sol 200 g", 14, 10, 4]);
  assert.deepEqual(rows[0].byUnit, { a: 8, b: 6 });
  assert.equal(rows[1].missing, 0);
});

test("rendimento por item e dinheiro perdido", () => {
  const o = [{ status: "completed", outputs: [{ itemId: "p", name: "P", expectedQty: 20, returnedQty: 18, costShare: 200 }] }];
  const [r] = yieldByItem(o);
  assert.equal(r.pct, 90);
  assert.equal(Math.round(r.lost), 20);
});

test("preparo vira unidade do estoque", () => {
  assert.equal(toStockUnit(500, "g", { unit: "kg" }), 0.5);
  assert.equal(toStockUnit(2, "un", { unit: "kg", portionQty: 0.2, portionUnit: "kg" }), 0.4);
  assert.equal(toStockUnit(400, "g", { unit: "un", portionQty: 200, portionUnit: "g" }), 2);
  assert.equal(toStockUnit(1, "un", { unit: "kg" }), null);
});

test("quantos lotes inteiros dá para fazer", () => {
  assert.equal(maxBatches(recipe, new Map([["c", { qty: 13 }]])), 2);
  assert.equal(maxBatches(recipe, new Map([["c", { qty: -5 }]])), 0);
  assert.equal(maxBatches({ inputs: [] }, new Map()), 0);
});

test("prazo depende de como vai guardar", () => {
  const r = { shelfDays: 3, shelfFrozenDays: 90 };
  assert.equal(shelfDaysOf(r, "refrigerado"), 3);
  assert.equal(shelfDaysOf(r, "congelado"), 90);
  assert.equal(shelfDaysOf({}, "congelado"), null);
});

test("dia por extenso só dentro da semana", () => {
  assert.equal(dayText("2026-12-31", TODAY), "hoje");
  assert.equal(dayText("2027-01-02", TODAY), "sábado");
  assert.equal(dayText("2027-01-12", TODAY), "12/01");
});

test("equipe vê o que é dela e o que não tem equipe", () => {
  const teams = [{ id: "dia", name: "Nippon Dia" }, { id: "noite", name: "Nippon Noite" }];
  const mk = (id, teamIds) => ({ id, teamIds, outputs: [{ itemId: `i-${id}` }] });
  const recipes = [mk("a", ["dia"]), mk("b", ["noite"]), mk("c", []), mk("d", ["dia", "noite"]), mk("e", ["antiga"])];
  const d = { teams, recipes, plan: { rows: recipes.map((recipe) => ({ recipe })), orphans: [] },
    orders: [{ id: 1, teamId: "dia" }, { id: 2, teamId: "noite" }, { id: 3, teamId: null }], lots: [{ itemId: "i-a" }, { itemId: "i-b" }, { itemId: "insumo" }] };
  const v = forTeam(d, "dia");
  assert.deepEqual(v.recipes.map((r) => r.id), ["a", "c", "d", "e"]);
  assert.deepEqual(v.plan.rows.map((r) => r.recipe.id), ["a", "c", "d", "e"]);
  assert.deepEqual(v.orders.map((o) => o.id), [1, 3]);
  assert.deepEqual(v.lots.map((l) => l.itemId), ["i-a", "insumo"]);
  assert.equal(forTeam(d, null).recipes.length, 5);
  assert.equal(recipeTeams(mk("x", ["antiga"]), teams).length, 2);
});

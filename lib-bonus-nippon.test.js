import { test } from "node:test";
import assert from "node:assert/strict";
import { BONUS_DEFAULTS, startPoint, levelOf, computeBonus, salmonAvgPrice, lastClosedWeeks } from "./lib-bonus-nippon.js";

// Exemplo do enunciado usa ponto de partida 43.
const P43 = { ...BONUS_DEFAULTS, startBase: 43 };

test("ponto de partida segue o salmão em faixas completas de R$ 3", () => {
  assert.equal(startPoint(57, P43), 44);
  assert.equal(startPoint(61, P43), 45);
  assert.equal(startPoint(52, P43), 43);
  assert.equal(startPoint(49, P43), 42);
  assert.equal(startPoint(53, P43), 43);
  assert.equal(startPoint(56, P43), 44);
  assert.equal(startPoint(50, P43), 42);
  assert.equal(startPoint(null, P43), 43);
});

test("nível = menor inteiro acima do CMV, nunca abaixo do alvo", () => {
  assert.equal(levelOf(41.4), 42);
  assert.equal(levelOf(42), 42);
  assert.equal(levelOf(29.5), 32);
  assert.equal(levelOf(null), null);
});

test("tabela de validação do enunciado (R$ 287.300, CMV 41,4%)", () => {
  const base = { revenue: 287300, cogs: 287300 * 0.414 };
  const rows = [
    [49, 42, 0, 0, 0, 0],
    [57, 44, 2, 5746, 862, 123],
    [61, 45, 3, 8619, 1293, 185],
  ];
  for (const [salmon, start, points, economy, team, perChef] of rows) {
    const r = computeBonus({ ...base, salmonPrice: salmon }, P43);
    assert.equal(r.level, 42);
    assert.deepEqual([r.start, r.points, r.economy, r.team, r.perChef], [start, points, economy, team, perChef], `salmão ${salmon}`);
  }
});

test("próximo nível: quanto falta e quanto sobe", () => {
  const r = computeBonus({ revenue: 287300, cogs: 287300 * 0.414, salmonPrice: 57 }, P43);
  assert.equal(r.next.level, 41);
  assert.ok(Math.abs(r.next.missing - 0.4) < 1e-9);
  assert.equal(r.next.gainPerChef, 185 - 123);
  // Acima do ponto de partida: o próximo nível que rende é start − 1.
  const hi = computeBonus({ revenue: 100000, cogs: 47000, salmonPrice: 53 }, P43);
  assert.equal(hi.perChef, 0);
  assert.equal(hi.next.level, 42);
  assert.ok(Math.abs(hi.next.missing - 5) < 1e-9);
});

test("trava zera o bônus e não há bônus negativo", () => {
  const r = computeBonus({ revenue: 287300, cogs: 287300 * 0.414, salmonPrice: 61, locked: true }, P43);
  assert.equal(r.perChef, 0);
  assert.equal(r.team, 0);
  assert.equal(r.locked, true);
  const bad = computeBonus({ revenue: 100000, cogs: 60000, salmonPrice: 53 }, P43);
  assert.equal(bad.points, 0);
  assert.equal(bad.perChef, 0);
});

test("sem faturamento não calcula", () => {
  const r = computeBonus({ revenue: 0, cogs: 100, salmonPrice: 53 });
  assert.equal(r.cmv, null);
  assert.equal(r.perChef, 0);
});

test("preço médio do salmão e semanas fechadas", () => {
  assert.equal(salmonAvgPrice([{ qty: 10, cost: 500 }, { qty: 10, cost: 600 }]), 55);
  assert.equal(salmonAvgPrice([]), null);
  const weeks = ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14", "2026-11-09"].map((week) => ({ week }));
  assert.deepEqual(lastClosedWeeks(weeks, "2026-12-14").map((w) => w.week), ["2026-12-07", "2026-11-30", "2026-11-23", "2026-11-16"]);
});

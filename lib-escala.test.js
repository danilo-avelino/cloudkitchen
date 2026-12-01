// Testes das regras do módulo Escala. Rodar: `node --test lib-escala.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { ruleStatus, dayStatus, buildMonth, dailyMinutes, monthDays, isSundayOff, nextSunday } from "./lib-escala.js";

// Dezembro/2026: dia 1 é terça; domingos 6, 13, 20, 27.

test("monthDays dezembro 2026", () => {
  const d = monthDays("2026-12");
  assert.equal(d.length, 31);
  assert.equal(d[0], "2026-12-01");
  assert.equal(d[30], "2026-12-31");
});

test("6x1: folga fixa toda semana + 1 domingo a cada 4", () => {
  const m = { id: "a", regime: "6x1", fixed_day_off: 1, sunday_off_every: 4, sunday_off_anchor: "2026-12-13" };
  for (const seg of ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]) assert.equal(ruleStatus(m, seg), "off");
  assert.equal(ruleStatus(m, "2026-12-06"), "work");
  assert.equal(ruleStatus(m, "2026-12-13"), "off");
  assert.equal(ruleStatus(m, "2026-12-20"), "work");
  assert.equal(ruleStatus(m, "2026-12-27"), "work");
  assert.equal(ruleStatus(m, "2027-01-10"), "off");   // 13/12 + 4 semanas
  assert.equal(ruleStatus(m, "2026-11-15"), "off");   // ciclo também para trás
  assert.equal(ruleStatus(m, "2026-12-02"), "work");
});

test("5x2: duas folgas; na semana do domingo de folga a 2ª folga vira trabalho", () => {
  const m = { id: "b", regime: "5x2", fixed_day_off: 1, second_day_off: 3, sunday_off_every: 4, sunday_off_anchor: "2026-12-13" };
  // semana 06–12: domingo trabalha → seg e qua de folga
  assert.equal(ruleStatus(m, "2026-12-07"), "off");
  assert.equal(ruleStatus(m, "2026-12-09"), "off");
  // semana 13–19: domingo 13 de folga → seg folga, qua (16) trabalha
  assert.equal(ruleStatus(m, "2026-12-13"), "off");
  assert.equal(ruleStatus(m, "2026-12-14"), "off");
  assert.equal(ruleStatus(m, "2026-12-16"), "work");
  // cada semana tem exatamente 2 folgas
  const days = monthDays("2026-12").filter((d) => d >= "2026-12-06" && d <= "2026-12-26");
  const offs = days.filter((d) => ruleStatus(m, d) === "off").length;
  assert.equal(offs, 6);
});

test("12x36: turmas alternam e nunca trabalham no mesmo dia", () => {
  const t1 = { id: "c", regime: "12x36", shift_team: 1 };
  const t2 = { id: "d", regime: "12x36", shift_team: 2 };
  for (const d of monthDays("2026-12")) {
    assert.notEqual(ruleStatus(t1, d), ruleStatus(t2, d));
  }
  assert.equal(ruleStatus(t1, "2026-01-01"), "work");
  assert.equal(ruleStatus(t1, "2026-01-02"), "off");
});

test("fora do período: antes da admissão / depois da demissão", () => {
  const m = { id: "e", regime: "6x1", fixed_day_off: 2, admission_date: "2026-12-10", dismissal_date: "2026-12-20" };
  assert.equal(ruleStatus(m, "2026-12-09"), "none");
  assert.equal(ruleStatus(m, "2026-12-21"), "none");
  assert.equal(ruleStatus(m, "2026-12-10"), "work");
});

test("exceção vence a regra; exceção igual à regra não conta como manual", () => {
  const m = { id: "f", regime: "6x1", fixed_day_off: 1 };
  const ov = { "f|2026-12-02": { status: "absence" }, "f|2026-12-03": { status: "work" } };
  assert.deepEqual(dayStatus(m, "2026-12-02", ov).status, "absence");
  assert.equal(dayStatus(m, "2026-12-02", ov).manual, true);
  assert.equal(dayStatus(m, "2026-12-03", ov).manual, false);
});

test("buildMonth: % automático, cobertura e horas semanais", () => {
  const ms = [
    { id: "g", sector_id: "coz", regime: "12x36", shift_team: 1, start_time: "09:00", end_time: "21:00", break_minutes: 60 },
    { id: "h", sector_id: "coz", regime: "12x36", shift_team: 2, start_time: "09:00", end_time: "21:00", break_minutes: 60 },
  ];
  const sectors = [{ id: "coz", name: "Cozinha", position: 0, min_by_weekday: [1, 1, 1, 1, 1, 1, 1] }];
  const ov = { "g|2026-12-01": { status: "absence" } };
  const r = buildMonth(ms, "2026-12", ov, sectors);
  assert.equal(r.stats.total, 62);
  assert.equal(r.stats.manual, 1);
  assert.ok(Math.abs(r.stats.autoPct - (61 / 62) * 100) < 1e-9);
  const coz = r.coverage.find((c) => c.sector === "coz");
  assert.ok(coz.perDay.every((n, i) => (i === 0 ? n >= 0 : n === 1)));
  assert.equal(r.coverage.length, 1); // sem "Sem setor": todos têm setor
  assert.ok(r.rows[1].weeklyHours > 35 && r.rows[1].weeklyHours < 42);
});

test("setores: mínimo por dia da semana e grupo 'Sem setor'", () => {
  // Salão: mínimo 2 só sexta e sábado. 1 pessoa 6x1 (folga seg).
  const sectors = [{ id: "sal", name: "Salão", position: 0, min_by_weekday: [0, 0, 0, 0, 0, 2, 2] }];
  const ms = [
    { id: "i", sector_id: "sal", regime: "6x1", fixed_day_off: 1 },
    { id: "j", sector_id: null, regime: "6x1", fixed_day_off: 2 },
  ];
  const r = buildMonth(ms, "2026-12", {}, sectors);
  const sal = r.coverage.find((c) => c.sector === "sal");
  // dez/2026 tem 4 sextas (4,11,18,25) e 4 sábados (5,12,19,26) → 8 dias abaixo
  assert.equal(sal.lowDays, 8);
  assert.equal(sal.mins[3], 2);  // 04/12 sexta
  assert.equal(sal.mins[0], 0);  // 01/12 terça
  const none = r.coverage.find((c) => c.sector === null);
  assert.equal(none.label, "Sem setor");
  assert.equal(none.lowDays, 0);
});

test("dailyMinutes atravessa meia-noite", () => {
  assert.equal(dailyMinutes({ start_time: "09:00", end_time: "18:24", break_minutes: 60 }), 504);
  assert.equal(dailyMinutes({ start_time: "18:00", end_time: "02:00", break_minutes: 0 }), 480);
  assert.equal(dailyMinutes({}), null);
});

test("isSundayOff sem âncora / nextSunday", () => {
  assert.equal(isSundayOff({ sunday_off_every: 4 }, "2026-12-13"), false);
  assert.equal(nextSunday("2026-12-01"), "2026-12-06");
  assert.equal(nextSunday("2026-12-06"), "2026-12-06");
});

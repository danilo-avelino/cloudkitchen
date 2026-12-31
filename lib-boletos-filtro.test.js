// Testes do filtro dos Boletos. Rodar: `node --test lib-boletos-filtro.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { proximaSexta, intervalo, filtrarBoletos, FILTRO_PADRAO } from "./lib-boletos-filtro.js";

const HOJE = "2026-12-30"; // quarta
const B = [
  { id: "sab", status: "ready", due_date: "2027-01-02" },
  { id: "sex", status: "ready", due_date: "2027-01-01" },
  { id: "atrasado", status: "ready", due_date: "2026-12-20" },
  { id: "agendado", status: "scheduled", due_date: "2026-12-31" },
  { id: "pago1", status: "paid", due_date: "2026-11-10" },
  { id: "pago2", status: "paid", due_date: "2026-12-10" },
  { id: "recusado", status: "rejected", due_date: "2026-12-30" },
  { id: "semdata", status: "paid", due_date: null },
];
const ids = (f) => filtrarBoletos(B, { ...FILTRO_PADRAO, ...f }, HOJE).map((b) => b.id);

test("próxima sexta", () => {
  assert.equal(proximaSexta(HOJE), "2027-01-01");
  assert.equal(proximaSexta("2026-12-31"), "2027-01-01");
  assert.equal(proximaSexta("2027-01-01"), "2027-01-08"); // na sexta, a seguinte
  assert.equal(proximaSexta("2027-01-02"), "2027-01-08");
});

test("padrão: em aberto até sexta, com atrasados, sem agendados nem pagos", () => {
  assert.deepEqual(ids({}), ["atrasado", "sex"]);
});

test("agendados e pagos entram quando ligados; pagos no fim", () => {
  assert.deepEqual(ids({ agendados: true }), ["atrasado", "agendado", "sex"]);
  assert.deepEqual(ids({ pagos: true }), ["atrasado", "sex", "pago2", "pago1"]);
  assert.deepEqual(ids({ periodo: "todos", agendados: true, pagos: true }),
    ["atrasado", "agendado", "sex", "sab", "pago2", "pago1", "semdata"]);
});

test("vencido e não pago entra em qualquer período, menos em datas passadas ou escolhidas", () => {
  for (const periodo of ["sexta", "vencidos", "hoje", "7dias", "30dias", "mes", "mes_que_vem", "todos"]) assert.equal(ids({ periodo })[0], "atrasado", periodo);
  assert.deepEqual(ids({ periodo: "hoje", pagos: true }), ["atrasado"]); // pago antigo não volta
  assert.deepEqual(ids({ periodo: "mes_passado" }), []);
  assert.deepEqual(ids({ periodo: "datas", de: "2027-01-02" }), ["sab"]);
});

test("meses viram o ano", () => {
  assert.deepEqual(intervalo({ periodo: "mes" }, HOJE), { de: "2026-12-01", ate: "2026-12-31" });
  assert.deepEqual(intervalo({ periodo: "mes_que_vem" }, HOJE), { de: "2027-01-01", ate: "2027-01-31" });
  assert.deepEqual(intervalo({ periodo: "mes_passado" }, "2027-01-15"), { de: "2026-12-01", ate: "2026-12-31" });
});

test("datas escolhidas, com um lado em branco", () => {
  assert.deepEqual(ids({ periodo: "datas", de: "2027-01-01" }), ["sex", "sab"]);
  assert.deepEqual(ids({ periodo: "datas", de: "2027-01-01", ate: "2027-01-01" }), ["sex"]);
  assert.deepEqual(ids({ periodo: "vencidos" }), ["atrasado"]);
});

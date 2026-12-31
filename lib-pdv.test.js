import { test } from "node:test";
import assert from "node:assert/strict";
import { pdvDishPhotos, pdvPick, pdvMissing, pdvUnitPrice, pdvOptionLines, pdvPicked, pdvPicksKey, pdvFrom, pdvSoldOut, pdvParseOptions, pdvTotals, pdvSplit, pdvMoney, pdvParseList, pdvToPrint, pdvBillAsked, pdvBillsToPrint, pdvCategories, pdvKitchenSum, pdvInk, pdvTicket, pdvQueue, pdvPlaces, pdvTimes, pdvRoute, pdvBig, pdvWide, pdvHeld } from "./lib-pdv.js";
import { pdvCallsToPrint, pdvCallKey, pdvGuests, pdvChecksToPrint, pdvCheckKey, pdvCashResult } from "./lib-pdv.js";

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
  const off = [{ ...o("f", "delivered"), kds: false, print: true }, { ...o("g", "delivered"), kds: false, print: false }, { ...o("h", "new"), kds: true, print: false }, { ...o("i", "delivered"), kds: true, print: true }];
  assert.deepEqual(pdvToPrint(off, new Set()).map((x) => x.id), ["f"]); // só imprime; os outros não têm cupom a sair
});

test("via de conferência: sai ao ficar pronto, uma vez; desfazer e aprontar de novo imprime outra", () => {
  const T1 = "2026-12-27T18:00:00+00:00", T2 = "2026-12-27T18:05:00+00:00";
  const o = (id, status, ready_at = null, x = {}) => ({ id, number: id, status, ready_at, origin: "qr", items: [{ cancelled_at: null }], ...x });
  const list = [o("a", "new"), o("b", "preparing"), o("c", "ready", T2), o("d", "ready", T1), o("e", "delivered", T1), o("f", "cancelled", T1),
    o("g", "ready", T1, { origin: "neemo" }), o("h", "ready", T1, { items: [{ cancelled_at: "x" }] }), o("i", "ready", T2, { print: false })];
  assert.deepEqual(pdvChecksToPrint(list, new Set()).map((x) => x.id), ["d", "c", "i"]);
  assert.deepEqual(pdvChecksToPrint(list, new Set([pdvCheckKey(list[3]), pdvCheckKey(list[8])])).map((x) => x.id), ["c"]);
  assert.deepEqual(pdvChecksToPrint([o("d", "ready", T2)], new Set([pdvCheckKey(list[3])])).map((x) => x.id), ["d"]);
  // transferido de mesa: já pronto não sai de novo; ainda em produção sai quando ficar pronto
  const moved = (at) => o("z", "ready", at, { number: "d", print: false });
  assert.equal(pdvChecksToPrint([moved(T1)], new Set([pdvCheckKey(list[3])])).length, 0);
  assert.equal(pdvChecksToPrint([moved(T2)], new Set([pdvCheckKey(list[3])])).length, 1);
});

test("conta pedida: equipe imprime a conta, cliente imprime só o aviso, cada um uma vez", () => {
  const t = (id, asked, staff, status = "open") => ({ id, status, bill_requested_at: asked, bill_staff_at: staff });
  const T1 = "2026-12-26T18:00:00.5+00:00", T2 = "2026-12-26T18:05:00+00:00";
  const list = [t("a", null, null), t("b", T1, null), t("c", T1, T1), t("d", T1, T2), t("e", T2, T1), t("f", null, T1), t("g", T1, T1, "closed")];
  assert.deepEqual(pdvBillsToPrint(list, new Set()).map((b) => b.key), [`call:b:${T1}`, `bill:c:${T1}`, `bill:d:${T2}`, `call:e:${T2}`]);
  assert.deepEqual(pdvBillsToPrint(list, new Set([`call:b:${T1}`, `bill:c:${T1}`, `call:d:${T1}`])).map((b) => b.tab.id), ["d", "e"]);
  assert.deepEqual(list.map(pdvBillAsked), [false, false, true, true, false, false, true]);
});

test("chamou o garçom: um aviso por chamado, o mais antigo primeiro", () => {
  const T1 = "2026-12-27T18:00:00+00:00", T2 = "2026-12-27T18:05:00+00:00";
  const list = [{ id: "a", call_at: T2 }, { id: "b", call_at: null }, { id: "c", call_at: T1 }];
  assert.deepEqual(pdvCallsToPrint(list, new Set()).map((t) => t.id), ["c", "a"]);
  assert.deepEqual(pdvCallsToPrint(list, new Set([pdvCallKey(list[2])])).map((t) => t.id), ["a"]);
  // atendida e chamou de novo
  assert.deepEqual(pdvCallsToPrint([{ id: "c", call_at: T2 }], new Set([pdvCallKey(list[2])])).map((t) => t.id), ["c"]);
});

test("destino da categoria", () => {
  const routes = { Bebidas: { kds: false, print: true, printer: "Bar", fast: true, hide_qr: true }, Doces: { kds: true, print: false, printer: "Bar", fast: true, hide_online: true } };
  assert.deepEqual(pdvRoute(routes, "Bebidas"), { kds: false, print: true, printer: "Bar", fast: false, hide_qr: true, hide_online: false });
  assert.deepEqual(pdvRoute(routes, "Doces"), { kds: true, print: false, printer: null, fast: true, hide_qr: false, hide_online: true });
  for (const r of [routes, {}, null]) assert.deepEqual(pdvRoute(r, "Pratos"), { kds: true, print: true, printer: null, fast: false, hide_qr: false, hide_online: false });
});

test("categorias: ordem do cardápio, contagem e foto do primeiro item com foto", () => {
  const i = (category, photo_path) => ({ category, photo_path });
  assert.deepEqual(pdvCategories([i("Pratos", "a"), i("Bebidas", null), i("Pratos", "b"), i("Bebidas", "c")]), [
    { name: "Pratos", photo: "a", count: 2 },
    { name: "Bebidas", photo: "c", count: 2 },
  ]);
  assert.deepEqual(pdvCategories([]), []);
});

const opt = (id, price, available = true) => ({ id, name: id.toUpperCase(), price, available });
const bento = { price: 5, available: true, options: [
  { id: "g1", name: "Proteína?", min: 1, max: 1, options: [opt("a", 10.1), opt("b", 20)] },
  { id: "g2", name: "Extras", min: 0, max: 3, options: [opt("x", 1), opt("y", 0.2)] },
] };

test("complementos: máximo 1 troca, acima do máximo não soma, preço em centavos", () => {
  const [g1, g2] = bento.options;
  let p = pdvPick(g1, [], "a", 1);
  p = pdvPick(g1, p, "b", 1);
  assert.deepEqual(p, [{ id: "b", qty: 1 }]);
  p = pdvPick(g1, p, "a", 1);
  for (let n = 0; n < 5; n++) p = pdvPick(g2, p, "x", 1);
  assert.equal(p.find((o) => o.id === "x").qty, 3);
  p = pdvPick(g2, pdvPick(g2, p, "x", -1), "y", 1);
  assert.equal(pdvUnitPrice(bento, p), 17.3);
  assert.deepEqual(pdvOptionLines(pdvPicked(bento, p)), ["Proteína: A", "Extras: 2x X, Y"]);
  assert.equal(pdvPicksKey(p), pdvPicksKey([...p].reverse()));
  assert.deepEqual(pdvMissing(bento, []).map((g) => g.id), ["g1"]);
  assert.deepEqual(pdvMissing(bento, p), []);
});

test("complementos: a partir de, esgotado e item sem complementos", () => {
  assert.deepEqual(pdvFrom(bento), { price: 15.1, from: true });
  assert.deepEqual(pdvFrom({ price: 8 }), { price: 8, from: false });
  assert.equal(pdvSoldOut(bento), false);
  assert.equal(pdvSoldOut({ available: true, options: [{ min: 1, options: [opt("a", 1, false)] }] }), true);
  assert.equal(pdvSoldOut({ available: false }), true);
});

test("complementos: formulário", () => {
  const g = (o) => ({ id: "g", name: " Molho ", min: "", max: "2", options: [{ id: "a", name: " Shoyu ", price: "1,50", available: true }, { id: "b", name: "Teriaki", price: "", available: true }], ...o });
  assert.deepEqual(pdvParseOptions([g()]), [{ id: "g", name: "Molho", min: 0, max: 2, options: [{ id: "a", name: "Shoyu", price: 1.5, available: true }, { id: "b", name: "Teriaki", price: 0, available: true }] }]);
  for (const bad of [{ name: " " }, { min: "3" }, { max: "0" }, { max: "x" }, { options: [] }, { options: [{ id: "a", name: "A", price: "abc" }] }]) assert.equal(pdvParseOptions([g(bad)]), null);
});

test("cozinha: soma por item só em produção, sem fila, prontos nem cancelados", () => {
  const o = (status, ...items) => ({ status, items: items.map(([name, qty, cancelled_at]) => ({ name, qty, cancelled_at })) });
  assert.deepEqual(pdvKitchenSum([o("new", ["Temaki", 1], ["Poke", 2]), o("preparing", ["Temaki", 2], ["Ceviche", 1, "x"]), o("preparing", ["Poke", 1]), o("ready", ["Poke", 5])]), [{ name: "Temaki", qty: 2 }, { name: "Poke", qty: 1 }]);
  assert.deepEqual(pdvKitchenSum([]), []);
});

test("fila: prioridade primeiro, depois chegada", () => {
  const o = (number, created_at, priority_at = null, status = "new") => ({ number, created_at, priority_at, status });
  const list = [o(3, "10:03"), o(1, "10:01"), o(4, "10:04", "10:10"), o(2, "10:02"), o(5, "10:05", "10:12"), o(9, "10:00", null, "preparing")];
  assert.deepEqual(pdvQueue(list).map((x) => x.number), [5, 4, 1, 2, 3]);
  assert.equal(list[0].number, 3); // não altera a lista original
  // categoria com prioridade: na frente dos outros, por ordem de chegada, e atrás da prioridade dada à mão
  const fast = [...list, { ...o(7, "10:07"), fast: true }, { ...o(6, "10:06"), fast: true }];
  assert.deepEqual(pdvQueue(fast).map((x) => x.number), [5, 4, 6, 7, 1, 2, 3]);
});

test("comanda grande abre em 2 vagas quando sobra espaço", () => {
  const o = (id, n, cancelled = 0) => ({ id, items: Array.from({ length: n }, (_, i) => ({ cancelled_at: i < cancelled ? "x" : null })) });
  assert.deepEqual([o("a", 12), o("b", 13), o("c", 13, 1)].map(pdvBig), [false, true, false]);
  const wide = (list, slots) => [...pdvWide(list, slots)];
  assert.deepEqual(wide([o("g", 13)], 3), ["g"]);
  assert.deepEqual(wide([o("a", 1), o("g", 13)], 3), ["g"]);
  assert.deepEqual(wide([o("a", 1), o("b", 1), o("g", 13)], 3), []); // espera uma ficar pronta
  assert.deepEqual(wide([o("g", 13), o("h", 14)], 3), ["g"]); // só uma cabe aberta
  assert.deepEqual(wide([o("g", 13)], 1), []);
});

test("aviso: comanda grande segurando a fila", () => {
  const o = (id, status, n, sector = "Cozinha") => ({ id, number: 1, sector, status, created_at: "10:00", items: Array.from({ length: n }, () => ({})) });
  const held = (...list) => pdvHeld(list, 3).map((h) => [h.big.map((x) => x.id).join(), h.waiting]);
  assert.deepEqual(held(o("a", "preparing", 1), o("g", "preparing", 13), o("n", "new", 1)), [["g", 1]]);
  assert.deepEqual(held(o("a", "preparing", 1), o("g", "preparing", 13)), []); // ninguém na fila
  assert.deepEqual(held(o("a", "preparing", 1), o("b", "preparing", 1), o("g", "preparing", 13), o("n", "new", 1)), []); // tela cheia de qualquer jeito
  assert.deepEqual(held(o("a", "preparing", 1), o("g", "preparing", 13), o("n", "new", 1, "Bar")), []); // fila de outro setor
});

test("lugar na cozinha conta os que estão em produção", () => {
  const o = (id, status, created_at, x = {}) => ({ id, number: 0, sector: "Cozinha", status, created_at, ...x });
  const list = [o("d", "new", "10:04"), o("a", "preparing", "10:01", { started_at: "10:01" }), o("b", "preparing", "10:02", { started_at: "10:03" }), o("c", "preparing", "10:03", { started_at: "10:02" }), o("e", "new", "10:05"), o("r", "ready", "10:00"), o("x", "new", "10:06", { sector: "Bar" })];
  assert.deepEqual(pdvPlaces(list), { a: 1, c: 2, b: 3, d: 4, e: 5, x: 1 });
  assert.equal(pdvPlaces([...list, o("p", "new", "10:09", { priority_at: "10:10" })]).p, 4);
  // conta com prioridade já em produção vai para a frente, sem mexer em quem está na fila
  const first = pdvPlaces(list.map((x) => (x.id === "b" ? { ...x, priority_at: "10:10" } : x)));
  assert.deepEqual(first, { b: 1, a: 2, c: 3, d: 4, e: 5, x: 1 });
});

test("ticket médio por pessoa", () => {
  const a = { subtotal: 200, discount: 0, people: 4 }, b = { subtotal: 150, discount: 0, people: 2 };
  assert.deepEqual(pdvTicket([a]), { people: 4, avg: 50 });
  assert.deepEqual(pdvTicket([b]), { people: 2, avg: 75 });
  assert.deepEqual(pdvTicket([a, b, { subtotal: 0, discount: 0, people: null }, { subtotal: 90, discount: 0, people: null }]), { people: 6, avg: 58.33 });
  assert.deepEqual(pdvTicket([{ subtotal: 110, discount: 10, people: 3 }]), { people: 3, avg: 33.33 });
  assert.deepEqual(pdvTicket([]), { people: 0, avg: null });
});

test("cor do texto sobre a cor da marca", () => {
  for (const dark of ["#1d1d1b", "#c8092f", "#0018cc"]) assert.equal(pdvInk(dark), "#ffffff");
  for (const light of ["#ffffff", "#e0e26e", "#e68a0a"]) assert.equal(pdvInk(light), "#1d1d1b");
});

test("tempos médios de preparo e de espera", () => {
  const o = (created, started, ready, status = "delivered") => { const at = (m) => (m == null ? null : new Date(Date.UTC(2026, 0, 1, 12, m)).toISOString()); return { status, created_at: at(created), started_at: at(started), ready_at: at(ready) }; };
  assert.deepEqual(pdvTimes([o(0, 5, 15), o(0, 0, 20, "ready")]), { prep: 900, wait: 1050 });
  assert.deepEqual(pdvTimes([o(0, 5, 15), o(0, 1, null, "preparing"), o(0, 0, 50, "cancelled")]), { prep: 600, wait: 900 });
  assert.deepEqual(pdvTimes([]), { prep: null, wait: null });
});

// ---- conta por pessoa ----
const gOrder = (guest, ...values) => ({ guest, items: values.map((v) => ({ line_total: v })) });
const gTab = (cfg, orders, payments = []) => ({ orders, payments, ...pdvTotals(cfg, orders.flatMap((o) => o.items), payments) });
const sumCents = (list) => list.reduce((s, g) => s + Math.round(g.total * 100), 0);

test("por pessoa: centavos que não dividem certo fecham no total", () => {
  const list = pdvGuests(gTab({ service_pct: 0, discount: 0.01 }, [gOrder("Ana", 10), gOrder("Bia", 10), gOrder("Caio", 10)]));
  assert.deepEqual(list.map((g) => g.total), [10, 10, 9.99]);
  assert.equal(sumCents(list), 2999);
});

test("por pessoa: desconto e serviço rateados pelo consumo", () => {
  const tab = gTab({ service_pct: 10, discount: 7.77 }, [gOrder("Ana", 33.33), gOrder("Bia", 47.9), gOrder(null, 19.98)]);
  const list = pdvGuests(tab);
  assert.deepEqual(list.map((g) => [g.name, g.subtotal]), [["Ana", 33.33], ["Bia", 47.9], [null, 19.98]]);
  assert.equal(sumCents(list), Math.round(tab.total * 100));
  list.forEach((g) => assert.ok(Math.abs(g.total - (g.subtotal * tab.total) / tab.subtotal) < 0.01));
});

test("por pessoa: item cancelado não conta e nome com caixa ou acento diferente é a mesma pessoa", () => {
  const off = { guest: "Duda", items: [{ line_total: 99, cancelled_at: "x" }] };
  const list = pdvGuests(gTab({ service_pct: 0 }, [gOrder(null, 5), gOrder("José Lima", 10), off, gOrder(" jose  lima ", 20), gOrder("JOSELIMA", 1)]));
  assert.deepEqual(list, [
    { key: "joselima", name: "José Lima", subtotal: 31, total: 31, paid: 0, due: 31 },
    { key: "", name: null, subtotal: 5, total: 5, paid: 0, due: 5 },
  ]);
});

test("por pessoa: pagamento abate de quem pagou (sem nome, do grupo sem nome), estorno não", () => {
  const orders = [gOrder("Ana", 30), gOrder("Bia", 20), gOrder(null, 10)];
  const pay = (guest, amount, voided_at) => ({ guest, amount, voided_at });
  const list = pdvGuests(gTab({ service_pct: 10 }, orders, [pay("ana", 33), pay("Bia", 10), pay("Bia", 12, "x"), pay(null, 5)]));
  assert.deepEqual(list.map((g) => [g.paid, g.due]), [[33, 0], [10, 12], [5, 6]]);
  // ninguém pode dever mais do que falta na conta
  const capped = pdvGuests(gTab({ service_pct: 0 }, orders, [pay(null, 55)]));
  assert.deepEqual(capped.map((g) => g.due), [5, 5, 0]);
});

test("por pessoa: sem nenhum nome não há divisão", () => {
  assert.deepEqual(pdvGuests(gTab({ service_pct: 10 }, [gOrder(null, 30), gOrder("  ", 5)])), []);
});

test("resultado do caixa: só falta quebra; sobra não quebra nem esconde falta", () => {
  const m = (expected, counted) => ({ label: "x", expected, counted });
  const total = (l) => { const { rows, ...r } = pdvCashResult(l); return [rows.map((x) => x.off), r]; };
  assert.deepEqual(total([m(380.76, 382), m(1642.22, 1394.6), m(700.24, 743.22), m(691.84, 890.47)]), [[1.24, -247.62, 42.98, 198.63], { ok: false, short: 247.62, over: 242.85, diff: -4.77 }]);
  assert.deepEqual(total([m(100, 90), m(50, 60)]), [[-10, 10], { ok: false, short: 10, over: 10, diff: 0 }]);
  assert.deepEqual(total([m(366, 366), m(904.82, 905.02)]), [[0, 0.2], { ok: true, short: 0, over: 0.2, diff: 0.2 }]);
  assert.deepEqual(total([m(0.1 + 0.2, 0.3), m(10, null)]), [[0, null], { ok: true, short: 0, over: 0, diff: 0 }]);
});

test("fotos do prato: as dos sabores escolhidos; sem elas, a do item", () => {
  const item = { photo_path: "g.jpg", options: [{ name: "Sabor", options: [{ name: "Camarão", photo: "c.jpg" }, { name: "Polvo", photo: "p.jpg" }, { name: "Atum" }] }] };
  const line = (...names) => ({ name: "Gunkans", options: names.map((name) => ({ group: "Sabor", name, qty: 1 })) });
  assert.deepEqual(pdvDishPhotos(item, line("Camarão", "Polvo")).map((x) => x.photo), ["c.jpg", "p.jpg"]);
  assert.deepEqual(pdvDishPhotos(item, line("Atum")), [{ name: "Gunkans", photo: "g.jpg" }]);
  assert.deepEqual(pdvDishPhotos(item, { name: "Gunkans", options: [] }), [{ name: "Gunkans", photo: "g.jpg" }]);
  assert.deepEqual(pdvDishPhotos(undefined, line("Camarão")), []);
});

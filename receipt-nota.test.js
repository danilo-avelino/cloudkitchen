// Testes do recebimento por foto. Rodar: `node --test receipt-nota.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { candidatos, casar, contaNaoFecha, fatorPadrao, juntarNotas, limparNota, medida, norm } from "./supabase/functions/receipt-read/nota.js";

const HOJE = "2026-12-29", CNPJ = "11222333000181";
const E = ["Tomate|kg", "Tomate Cereja [bandeja]|un", "Tomate Seco|un", "Molho de Tomate (1.7kg)|un", "Coca Cola Original [12 und]|un", "Coca Cola Zero [6 und]|un", "Arroz Branco (5kg)|un", "Arroz Integral [1kg]|un",
  "Cebola Branca|kg", "Cebola Roxa|kg", "Cebolinha|un", "Barra de Queijo Mussalera|kg", "Barra de Queijo Coalho|kg", "Filé de Peito de Frango|kg", "Coração de Frango|kg", "Uva|kg", "Uva Passa|un", "Batata Inglesa|kg", "Batata Doce|kg",
  "Batata Palha|un", "Batata Congelada Palito (2kg)|un", "Batata Congelada Palito (2,5kg)|un", "Óleo de Soja|un", "Detergente [und]|un", "Farinha de Trigo (1kg)|un", "Farinha de Rosca (1kg)|un", "Leite Condensado|un", "Creme de Leite|un", "Leite de Coco|un",
  "Pimentão Verde|kg", "Pimentão Vermelho|kg", "Saco de Lixo (100L)|un", "Saco de Lixo (50L)|un", "Limão|kg", "Molho Limão [1 und]|un", "Fraldinha|kg", "Fraldinha de Carneiro|kg", "Ovos Brancos [cartela]|un", "Alho|kg", "Alho Poró|un"]
  .map((x) => { const [name, unit] = x.split("|"); return { id: name, name, unit, cost: 5, itemKind: "raw" }; });
const acha = (d, un = "UN") => casar({ d, un }, E, [], "").itemId;
const est = (n) => E.find((x) => x.name === n);

test("acha o insumo pelo nome abreviado da nota", () => {
  const casos = {
    "TOMATE ITALIANO KG": "Tomate", "TOMATE CEREJA BDJ 300G": "Tomate Cereja [bandeja]", "MOLHO TOMATE TRAD 1,7KG": "Molho de Tomate (1.7kg)", "REFRIG COCA COLA PET 12X350ML": "Coca Cola Original [12 und]",
    "ARROZ BCO TIPO 1 5KG": "Arroz Branco (5kg)", "CEBOLA ROXA": "Cebola Roxa", "QJO MUSSARELA BARRA": "Barra de Queijo Mussalera", "FILE PEITO FGO CONG": "Filé de Peito de Frango", "BATATA INGLESA LAVADA": "Batata Inglesa",
    "BATATA CONG PALITO 2,5KG": "Batata Congelada Palito (2,5kg)", "OLEO SOJA 900ML": "Óleo de Soja", "FAR TRIGO 1KG": "Farinha de Trigo (1kg)", "LEITE COND 395G": "Leite Condensado", "PIMENTAO VERM": "Pimentão Vermelho",
    "SACO LIXO 50L C/100": "Saco de Lixo (50L)", "LIMAO TAHITI": "Limão", "FRALDINHA BOV RESF": "Fraldinha", "ALHO": "Alho",
  };
  for (const [d, nome] of Object.entries(casos)) assert.equal(acha(d), nome, d);
});

test("sem parecido suficiente, não chuta", () => {
  for (const d of ["SUCO DE UVA INTEGRAL", "VASSOURA PIACAVA", "PILHA AA", "123"]) assert.equal(acha(d), null, d);
});

test("a memória do conferente vale mais que a semelhança", () => {
  const mem = [{ fornecedor: CNPJ, descricao: norm("Tomate Italiano"), unidade: "CX", stock_item_id: "Tomate Seco", fator: "20" }], i = { d: "TOMATE  ITALIANO", un: "CX" };
  assert.deepEqual(casar(i, E, mem, CNPJ), { itemId: "Tomate Seco", fator: 20, origem: "memoria" });
  assert.equal(casar(i, E, mem, "outro").origem, "sugestao");
  assert.equal(casar({ ...i, un: "KG" }, E, mem, CNPJ).itemId, "Tomate"); // outra unidade: a conversão não serve
  assert.equal(casar(i, E.filter((x) => x.id !== "Tomate Seco"), mem, CNPJ).itemId, "Tomate"); // insumo arquivado
});

test("converte a unidade só quando dá para saber", () => {
  const f = (d, un, n) => fatorPadrao({ d, un }, est(n));
  assert.equal(f("TOMATE", "KG", "Tomate"), 1);
  assert.equal(f("TOMATE", "GR", "Tomate"), 0.001);
  assert.equal(f("TOMATE CX 20KG", "CX", "Tomate"), null);
  assert.equal(f("QUEIJO 10X1KG", "CX", "Barra de Queijo Coalho"), 10);
  assert.equal(f("CEBOLA SACO 20KG", "SC", "Cebola Branca"), 20);
  assert.equal(f("CEBOLA", "SC", "Cebola Branca"), null);
  assert.equal(f("COCA 12X350ML", "FD", "Coca Cola Original [12 und]"), 1);
  assert.equal(f("COCA 12X350ML", "FD", "Coca Cola Zero [6 und]"), null);
  assert.equal(f("OLEO SOJA C/20", "CX", "Óleo de Soja"), 20);
  assert.equal(f("OLEO SOJA", "CX", "Óleo de Soja"), null);
  assert.equal(f("OLEO SOJA", "UN", "Óleo de Soja"), 1);
  assert.equal(f("CREME DE LEITE", "KG", "Creme de Leite"), null);
});

test("medidas", () => {
  assert.deepEqual(medida("Batata (2,5kg)"), { g: 2500 });
  assert.deepEqual(medida("FARDO 12X350ML"), { ml: 350, pack: 12 });
  assert.deepEqual(medida("Coca Cola [6 und]"), { pack: 6 });
});

test("nota: limpa a leitura e o código de barras manda no número e no CNPJ", () => {
  const s = `222612${CNPJ}55001${"4521".padStart(9, "0")}112345678`;
  let t = 0, w = 2; for (let i = 42; i >= 0; i--) { t += s[i] * w; w = w === 9 ? 2 : w + 1; }
  const chave = s + (t % 11 < 2 ? 0 : 11 - (t % 11));
  const n = limparNota({ numero: "000.004.527", cnpj: "11.222.333/0001-99", nome: " Horti ", emissao: "29/12/2026", total: 10, folha: null, itens: [{ d: "TOMATE", un: "kg", q: 2, vu: 5, vt: 10 }, { d: "", q: 1 }] }, [chave], HOJE);
  assert.deepEqual([n.chave, n.numero, n.cnpj, n.nome, n.emissao, n.folha, n.itens.length, n.itens[0].un], [chave, "4521", CNPJ, "Horti", null, 1, 1, "KG"]);
  assert.equal(limparNota({ itens: [] }, [], HOJE), null);
});

test("junta folhas na ordem e ignora foto repetida", () => {
  const n = (folha, d, extra) => ({ chave: null, numero: "10", cnpj: CNPJ, nome: "H", folha, itens: [{ d }], ...extra });
  const r = juntarNotas([], [n(2, "B"), n(1, "A"), n(1, "A"), n(1, "X", { numero: "11" }), n(2, "Y", { numero: "", cnpj: null })]);
  assert.equal(r.repetidas, 1);
  assert.deepEqual(r.notas.map((x) => x.itens.map((i) => i.d)), [["A", "B"], ["X", "Y"]]);
  // Notinhas sem número nunca se juntam.
  assert.equal(juntarNotas([], [n(1, "A", { numero: "", cnpj: null }), n(1, "B", { numero: "", cnpj: null })]).notas.length, 2);
});

test("acusa linha que não fecha a conta; lista os parecidos", () => {
  assert.equal(contaNaoFecha({ q: 2, vu: 5, vt: 10 }), false);
  assert.equal(contaNaoFecha({ q: 20, vu: 5, vt: 10 }), true);
  assert.equal(contaNaoFecha({ q: null, vu: 5, vt: 10 }), false);
  assert.ok(candidatos("batata", E).length >= 4);
});

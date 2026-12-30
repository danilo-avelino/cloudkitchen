// Testes do lançamento de boletos em lote. Rodar: `node --test bill-batch-lote.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { dataEstranha, lerCodigo, contaDe, agruparPorOrdem, validarGrupos, docValido, lerFoto, refazer, mesmaLeitura, juntarPorValor, notaDoGrupo, outroRecebedor, regrasDiretas, registroLote } from "./supabase/functions/bill-batch/lote.js";

const HOJE = "2026-12-29";
const EQUATORIAL = "00197000000000988850000003373383141061598617";
const TIM = "84640000000653801090110059350467330895376118";
// Chave de NF-e com dígito verificador calculado (emitente fictício).
const nota = (numero, { mes = "2612", doc = "11222333000181", serie = "001" } = {}) => {
  const s = `22${mes}${doc}55${serie}${String(numero).padStart(9, "0")}112345678`;
  let sum = 0, w = 2;
  for (let i = 42; i >= 0; i--) { sum += s[i] * w; w = w === 9 ? 2 : w + 1; }
  return s + (sum % 11 < 2 ? 0 : 11 - (sum % 11));
};

test("boleto bancário: mesma linha digitável e valor do banco (boleto_parse)", () => {
  const b = lerCodigo(EQUATORIAL, HOJE);
  assert.equal(b.linha, "00190000090337338314410615986170700000000098885");
  assert.equal(b.valor, 988.85);
  assert.equal(b.vencimento, null); // este código não traz o vencimento
  assert.equal(lerCodigo("00190.00009 03373.383144 10615.986170 7 00000000098885", HOJE).chave, EQUATORIAL);
});

test("conta de consumo: 44 e 48 dígitos dão o mesmo boleto", () => {
  const b = lerCodigo(TIM, HOJE);
  assert.equal(b.linha, "846400000002653801090115005935046739308953761183");
  assert.equal(b.valor, 65.38);
  assert.equal(b.consumo, true);
  assert.equal(lerCodigo(b.linha, HOJE).chave, TIM);
});

test("chave da NF-e: mês, emitente e número", () => {
  const n = lerCodigo(nota(4521), HOJE);
  assert.deepEqual([n.tipo, n.mes, n.doc, n.numero], ["nota", "2026-12", "11222333000181", "4521"]);
  assert.equal(lerCodigo(nota(7, { serie: "920", doc: "00012345678909" }), HOJE).doc, "12345678909");
  assert.equal(lerCodigo(nota(7, { serie: "890" }), HOJE).doc, null);
});

test("código errado não entra", () => {
  assert.match(lerCodigo(EQUATORIAL.slice(0, 43) + "0", HOJE).erro, /não confere/);
  assert.match(lerCodigo("123", HOJE).erro, /3 dígitos/);
  assert.match(lerCodigo("261211ABC333000181".padStart(20, "2") + "5".repeat(24), HOJE).erro, /letras/);
});

test("conta de quem recebe", () => {
  assert.equal(contaDe(EQUATORIAL), "001-3373383");
  assert.equal(contaDe(TIM), "A4-0109");
  assert.equal(contaDe("999" + EQUATORIAL.slice(3)), null);
});

const L = [{ tipo: "nota", chave: "N1" }, { tipo: "boleto", chave: "B1" }, { tipo: "boleto", chave: "B2" }, { tipo: "nota", chave: "N2" }, { tipo: "boleto", chave: "B3" }, { tipo: "boleto", chave: "B4", consumo: true }];

test("sem IA, agrupa pela ordem e deixa a conta de consumo sem nota", () => {
  assert.deepEqual(agruparPorOrdem(L).map((g) => [g.nota, g.boletos]), [["N1", ["B1", "B2"]], ["N2", ["B3"]], [null, ["B4"]]]);
});

test("resposta da IA: não repete, não inventa e não perde boleto", () => {
  const g = validarGrupos(L, [
    { nota: 1, boletos: [2, 3, 99], confianca: "alta", motivo: "parcelas" },
    { nota: 4, boletos: [3], confianca: "alta" },   // B2 já foi usado
    { nota: 2, boletos: [6], confianca: "media" },  // leitura 2 não é nota
  ]);
  assert.deepEqual(g.map((x) => [x.nota, x.boletos]), [["N1", ["B1", "B2"]], ["N2", []], [null, ["B4"]], [null, ["B3"]]]);
  assert.deepEqual(validarGrupos(L, null).flatMap((x) => x.boletos).sort(), ["B1", "B2", "B3", "B4"]);
});

const CNPJ = "06840748000189";
const NF = { tipo: "nota", codigo: null, numero: "000.004.521", cnpj: "06.840.748/0001-89", nome: "Fornecedor", emissao: "2026-12-10", valor: 1977.7, vencimento: null, parcelas: [{ vencimento: "2027-01-10", valor: 988.85 }] };
const BOL = { tipo: "boleto", codigo: null, numero: "4521/1", cnpj: CNPJ, nome: "Fornecedor", emissao: "2026-12-10", valor: 988.85, vencimento: "2027-01-10", parcelas: [] };

test("CNPJ e CPF só com dígito verificador certo", () => {
  assert.equal(docValido("06.840.748/0001-89"), CNPJ);
  assert.equal(docValido("06840748000188"), null);
  assert.equal(docValido("529.982.247-25"), "52998224725");
  assert.equal(docValido("52998224724"), null);
});

test("foto: o código de barras completa o boleto que a IA não leu inteiro", () => {
  const { leituras: [b], falhas } = lerFoto([EQUATORIAL], [BOL], HOJE);
  assert.equal(falhas, 0);
  assert.deepEqual([b.chave, b.cnpj, b.numeroDoc, b.sugestao], [EQUATORIAL, CNPJ, "4521/1", { valor: null, vencimento: "2027-01-10" }]);
});

test("foto: nota sem chave usa CNPJ, número e emissão; sem eles, basta o total", () => {
  const { leituras: [n] } = lerFoto([], [NF], HOJE);
  assert.deepEqual([n.chave, n.mes, n.emissao, n.total, n.parcelas.length], [`nf:${CNPJ}:4521`, "2026-12", "2026-12-10", 1977.7, 1]);
  assert.equal(refazer(n, HOJE).chave, n.chave);
  const { leituras: [s, b], falhas, semTotal } = lerFoto([], [{ ...NF, cnpj: "06840748000188" }, BOL], HOJE);
  assert.deepEqual([s.chave, s.semChave, s.pedido, falhas, semTotal], ["nt:197770:4521:", true, undefined, 0, 0]);
  assert.deepEqual([b.chave, b.semCodigo, b.linha, b.sugestao], [`bol:98885:2027-01-10:45211:${CNPJ}`, true, null, { valor: 988.85, vencimento: "2027-01-10" }]);
  for (const l of [s, b]) assert.deepEqual(refazer(JSON.parse(JSON.stringify(l)), HOJE), l);
  assert.deepEqual(lerFoto([], [{ ...NF, cnpj: null, valor: null }, { ...BOL, valor: null }], HOJE), { leituras: [], falhas: 1, semTotal: 1 });
  assert.equal(mesmaLeitura(n, s), true);
  const comCodigo = lerFoto([EQUATORIAL], [BOL], HOJE).leituras[0];
  assert.equal(mesmaLeitura(comCodigo, b), true);
  assert.equal(mesmaLeitura(b, lerFoto([], [{ ...BOL, vencimento: "2027-02-10" }], HOJE).leituras[0]), false); // outra parcela
});

test("foto com dois boletos: não troca os códigos; código sem documento também entra", () => {
  const r = lerFoto([TIM, EQUATORIAL], [BOL, { ...BOL, valor: 65.38, nome: "TIM", cnpj: null }], HOJE);
  assert.deepEqual(r.leituras.map((l) => [l.chave, l.nome]), [[EQUATORIAL, "Fornecedor"], [TIM, "TIM"]]);
  assert.deepEqual(lerFoto([TIM], [], HOJE).leituras.map((l) => l.chave), [TIM]);
});

test("nota com chave impressa que a foto não deixou ler é marcada; sem chave no papel, não", () => {
  const marca = (d, codigos = []) => lerFoto(codigos, [d], HOJE).leituras[0].chaveIlegivel;
  assert.equal(marca({ ...NF, codigo: "123", chave_impressa: true }), true);
  assert.equal(marca({ ...NF, chave_impressa: false }), undefined);
  assert.equal(marca({ ...NF, chave_impressa: true }, [nota(4521, { doc: CNPJ })]), undefined); // o código de barras resolveu
  assert.equal(marca({ ...PED, chave_impressa: true }), undefined);
});

test("data estranha: mais de 2 meses atrás ou no futuro", () => {
  const casos = [["2025-12-29", "2026-12-30", "antiga"], ["2026-10-29", "2026-12-30", "antiga"], ["2026-10-30", "2026-12-30", null], ["2026-12-30", "2026-12-30", null],
    ["2026-12-31", "2026-12-30", "futura"], ["2027-02-28", "2027-04-30", null], ["2027-02-27", "2027-04-30", "antiga"], ["2026-11-30", "2027-01-31", null], ["2026-11-29", "2027-01-31", "antiga"], ["2026-12-10", "2027-02-10", null], [null, "2026-12-30", null]];
  for (const [d, h, r] of casos) assert.equal(dataEstranha(d, h), r, `${d} em ${h}`);
});

test("mesma nota com e sem chave; recebedor diferente", () => {
  const comChave = lerCodigo(nota(4521, { doc: CNPJ }), HOJE), semChave = lerFoto([], [NF], HOJE).leituras[0];
  assert.equal(mesmaLeitura(comChave, semChave), true);
  assert.equal(outroRecebedor({ cnpj: "06840748000260" }, comChave), false); // filial
  assert.equal(outroRecebedor({ cnpj: "11222333000181" }, comChave), true);
  assert.equal(outroRecebedor({}, comChave), false);
});

const PED = { tipo: "pedido", codigo: null, numero: null, cnpj: null, nome: null, emissao: null, valor: 988.85, vencimento: null, parcelas: [] };

test("pedido sem valor fiscal: basta o total; sem total, avisa", () => {
  const { leituras: [p], falhas } = lerFoto([], [PED], HOJE);
  assert.deepEqual([p.tipo, p.pedido, p.chave, p.total, p.mes, falhas], ["nota", true, "ped:98885::", 988.85, null, 0]);
  assert.deepEqual(refazer(JSON.parse(JSON.stringify(p)), HOJE), p);
  assert.deepEqual(lerFoto([], [{ ...PED, valor: null }], HOJE), { leituras: [], falhas: 0, semTotal: 1 });
  const comNumero = lerFoto([], [{ ...PED, numero: "77" }], HOJE).leituras[0], outro = lerFoto([], [{ ...PED, numero: "78" }], HOJE).leituras[0];
  assert.deepEqual([mesmaLeitura(p, comNumero), mesmaLeitura(outro, comNumero), mesmaLeitura(p, lerFoto([], [NF], HOJE).leituras[0])], [true, false, false]);
  assert.equal(notaDoGrupo(p, [{ chave: "1", cnpj: CNPJ }]).doc, CNPJ);
  assert.equal(notaDoGrupo({ doc: null }, [{ chave: "1", cnpj: CNPJ }]).doc, null); // nota avulsa segue como antes
});

test("boleto com o valor do total vai para a nota; na dúvida, não mexe", () => {
  const n = { tipo: "nota", chave: "N", total: 100 }, m = { tipo: "nota", chave: "M", total: 300 }, a = { tipo: "boleto", chave: "A", valor: 100 }, b = { tipo: "boleto", chave: "B", valor: 150 }, c = { tipo: "boleto", chave: "C", valor: 150 };
  const pares = (l, g) => juntarPorValor(l, g).map((x) => [x.nota, x.boletos]);
  assert.deepEqual(pares([n, a], [{ nota: "N", boletos: [] }, { nota: null, boletos: ["A"] }]), [["N", ["A"]]]);
  assert.deepEqual(pares([n, m, a, b, c], [{ nota: "N", boletos: ["B"] }, { nota: "M", boletos: ["A", "C"] }]), [["N", ["A"]], ["M", ["C"]], [null, ["B"]]]);
  const parcelas = [{ nota: "M", boletos: ["B", "C"] }, { nota: null, boletos: ["D"] }];
  assert.deepEqual(pares([m, b, c, { tipo: "boleto", chave: "D", valor: 300 }], parcelas), [["M", ["B", "C"]], [null, ["D"]]]);
  const solto = [{ nota: "N", boletos: [] }, { nota: null, boletos: ["A"] }];
  assert.equal(pares([n, a, { ...a, chave: "A2" }], solto)[0][1].length, 0); // dois boletos iguais
  assert.equal(pares([{ ...n, doc: CNPJ }, { ...a, cnpj: "11222333000181" }], solto)[0][1].length, 0); // outra empresa
});

test("regras para entrar sem conferência", () => {
  const n = lerFoto([], [NF], HOJE).leituras[0], b = { ...lerFoto([EQUATORIAL], [BOL], HOJE).leituras[0], conta: "001-1" };
  const forn = { default_subcategory_id: "c1" }, tudo = { cnpj: true, documento: true, fornecedor: true, conta: true };
  assert.deepEqual(regrasDiretas(b, n, forn, new Set(["001-1"])), tudo);
  assert.equal(regrasDiretas({ ...b, numeroDoc: "004521-A" }, n, forn, []).documento, true);
  assert.equal(regrasDiretas({ ...b, numeroDoc: "45210" }, { ...n, parcelas: [] }, forn, []).documento, false);
  assert.equal(regrasDiretas({ ...b, numeroDoc: null }, { ...n, parcelas: [{ valor: b.valor, vencimento: b.sugestao.vencimento }] }, forn, []).documento, true);
  assert.deepEqual(regrasDiretas({ ...b, cnpj: undefined }, n, null, undefined), { cnpj: false, documento: true, fornecedor: false, conta: false });
  assert.equal(Object.values(regrasDiretas(b, null, forn, ["001-1"])).some(Boolean), false);
});

test("registro: só marca correção quando a pessoa muda algo", () => {
  const n = lerFoto([], [NF], HOJE).leituras[0], b = { sugestao: { valor: 10.5, vencimento: "2027-01-10" } };
  const s = { fonte: "ia", nota: n.chave, confianca: "alta", regras: { cnpj: true, documento: true, fornecedor: true, conta: true } };
  const igual = registroLote(s, b, n, { valor: 10.5, vencimento: "2027-01-10" });
  assert.deepEqual([igual.corrigiu, igual.entraria_direto, igual.fonte], [[], true, "ia"]);
  assert.deepEqual(registroLote(s, b, null, { valor: 11, vencimento: "2027-01-11" }).corrigiu, ["nota", "valor", "vencimento"]);
  assert.deepEqual(registroLote(undefined, {}, null, {}), { fonte: "ordem", confianca: null, nota_sugerida: null, nota_final: null, regras: { cnpj: false, documento: false, fornecedor: false, conta: false }, entraria_direto: false, corrigiu: [] });
});

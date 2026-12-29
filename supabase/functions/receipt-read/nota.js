// Regras do recebimento por foto (puras: usadas na edge fn receipt-read e na tela).
// A IA só transcreve a nota. Achar o insumo e converter a unidade é feito aqui, sem gastar token:
// 1º a memória do que o conferente já confirmou, 2º a semelhança do nome.
import { docValido, lerCodigo } from "../bill-batch/lote.js";

const num = (v) => (Number(v) > 0 ? Number(v) : null);
const dataOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") && !Number.isNaN(Date.parse(v)) ? v : null);
export const norm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9.,/%]+/g, " ").trim();

// ---------- nota ----------
// Peso conferido à caneta vale mais que o impresso. 0 = tem anotação, mas não deu para ler; null = sem anotação.
// Na caneta, "4.100" é 4,1 kg: se a IA leu 4100, volta para a mesma grandeza da nota.
// A IA copia o que está escrito ("OK", "4.100", "?"); quem interpreta é este código.
function caneta(texto, q) {
  let t = String(texto ?? "").toLowerCase().replace(",", ".").trim();
  if (!t || /[kxv✓]$/.test(t)) return null; // OK, 0K, ox, visto: a quantidade impressa vale
  if (/\?|ras|ileg/.test(t)) return 0;
  t = t.replace(/^(\d+)\s+(\d{2,3})(?!\d)/, "$1.$2"); // "5 250" = 5.250
  const numeros = t.match(/\d+(?:\.\d+)?/g);
  if (!numeros) return null;
  if (numeros.length > 1) return 0;
  const n = /\d\s*gr?s?$/.test(t) ? Number(numeros[0]) / 1000 : Number(numeros[0]), certo = num(q) && n >= q * 100 ? n / 1000 : n;
  return certo === num(q) ? null : certo;
}
// Resposta da IA → nota limpa, ou null se não houver itens.
export function limparNota(n, codigos, hoje) {
  const itens = (Array.isArray(n?.itens) ? n.itens : []).slice(0, 200)
    .map((i) => ({ d: String(i.d || "").trim().slice(0, 200), un: String(i.un || "").trim().toUpperCase().slice(0, 10), q: num(i.q), c: caneta(i.c, i.q), e: String(i.e || "").trim().slice(0, 40), pl: num(i.pl), vu: num(i.vu), vt: num(i.vt) }))
    .filter((i) => i.d);
  if (!itens.length) return null;
  let numero = String(n.numero || "").replace(/\D/g, "").replace(/^0+/, ""), cnpj = docValido(n.cnpj);
  // O código de barras vale mais que o que a IA leu.
  const chaves = (codigos || []).map((c) => lerCodigo(c, hoje)).filter((l) => l.tipo === "nota");
  const l = chaves.length === 1 ? chaves[0] : chaves.find((c) => c.numero === numero);
  if (l) { numero = l.numero; cnpj = l.doc || cnpj; }
  return { chave: l?.chave || null, numero, cnpj, nome: String(n.nome || "").trim().slice(0, 200), emissao: dataOk(n.emissao), total: num(n.total), folha: Math.max(1, Math.round(Number(n.folha)) || 1), itens };
}

const mesmaNota = (a, b) => (a.chave && b.chave ? a.chave === b.chave : !!a.numero && a.numero === b.numero && (a.cnpj === b.cnpj || !a.cnpj || !b.cnpj));

// Junta as folhas da mesma nota. repetidas = fotos da mesma folha.
export function juntarNotas(atuais, novas) {
  const notas = [...atuais];
  let repetidas = 0;
  for (const n of novas) {
    // Folha 2 sem cabeçalho legível: continua a última nota.
    let i = notas.findIndex((x) => mesmaNota(x, n));
    if (i < 0 && n.folha > 1 && !n.numero && !n.cnpj) i = notas.length - 1;
    if (i < 0) { notas.push({ ...n, folhas: [n.folha] }); continue; }
    const x = notas[i], folhas = x.folhas || [x.folha || 1];
    if (folhas.includes(n.folha)) { repetidas++; continue; }
    const [a, b] = n.folha < Math.min(...folhas) ? [n, x] : [x, n];
    notas[i] = { ...x, chave: x.chave || n.chave, cnpj: x.cnpj || n.cnpj, nome: x.nome || n.nome, emissao: x.emissao || n.emissao, total: x.total || n.total, folhas: [...folhas, n.folha], itens: [...a.itens, ...b.itens] };
  }
  return { notas, repetidas };
}

export const chaveFornecedor = (n) => n.cnpj || norm(n.nome);
// Quantidade × unitário não fecha com o total da linha: a leitura pode estar errada.
export const contaNaoFecha = (i) => !!(i.q && i.vu && i.vt) && Math.abs(i.q * i.vu - i.vt) > Math.max(0.05, i.vt * 0.02);

// Peso à caneta longe do impresso: pode ser leitura errada, não só quebra de balança.
export const canetaLonge = (i) => !!(i.c && i.q) && Math.abs(i.c - i.q) > i.q * 0.2;

// ---------- medidas ----------
const MASSA = { kg: 1000, k: 1000, kgs: 1000, g: 1, gr: 1, grs: 1 }, VOLUME = { l: 1000, lt: 1000, lts: 1000, litro: 1000, litros: 1000, ml: 1 };
const n2 = (s) => Number(String(s).replace(/\.(?=\d{3}\b)/, "").replace(",", "."));
// "FARDO 12X350ML", "(5kg)", "C/12", "[6 und]" → { g?, ml?, pack? }
export function medida(texto) {
  const t = norm(texto), out = {};
  const m = t.match(/(\d+(?:[.,]\d+)?)\s*(kgs?|k|grs?|g|ml|lts?|litros?|l)\b/);
  if (m) { if (MASSA[m[2]]) out.g = n2(m[1]) * MASSA[m[2]]; else out.ml = n2(m[1]) * VOLUME[m[2]]; }
  const p = t.match(/(\d+)\s*x\s*\d/) || t.match(/\bc\/\s*(\d+)\b/) || t.match(/\b(\d+)\s*(?:un|und|unid|unidades|uni)\b/);
  if (p && Number(p[1]) > 1) out.pack = Number(p[1]);
  return out;
}

const UNID = { kg: "kg", kgs: "kg", quilo: "kg", k: "kg", g: "g", gr: "g", l: "l", lt: "lt", lts: "l", litro: "l", ml: "ml", dz: "dz", duzia: "dz", cx: "cx", cxa: "cx", caixa: "cx", fd: "cx", fardo: "cx", far: "cx", pal: "cx", eng: "cx", crt: "cx" };
// Quanto entra no estoque para cada 1 da nota. null = a pessoa precisa informar.
export function fatorPadrao(item, insumo) {
  const u = UNID[norm(item.un).replace(/[^a-z]/g, "")] || "un", e = norm(insumo.unit).startsWith("un") ? "un" : norm(insumo.unit), md = medida(item.d), mi = medida(insumo.name);
  const peso = item.pl && item.q ? item.pl / item.q : null; // peso líquido de cada caixa, quando a nota traz a coluna
  if (e === "kg" || e === "l") {
    if (u === e || (e === "l" && u === "lt")) return 1;
    if ((e === "kg" && u === "g") || (e === "l" && u === "ml")) return 0.001;
    if (e === "kg" && peso) return Math.round(peso * 1000) / 1000;
    const cada = e === "kg" ? md.g : md.ml;
    if (["kg", "g", "l", "ml"].includes(u) || !cada) return null;
    if (u === "cx" && !md.pack) return null;
    return Math.round(cada * (md.pack || 1)) / 1000;
  }
  if (u === "un" || u === "lt") return 1;
  if (u === "cx") {
    if (/\b(caixa|fardo)\b/.test(norm(insumo.name))) return 1;
    if (mi.pack && mi.pack === md.pack) return 1;
    if (!mi.pack && md.pack) return md.pack;
    // Caixa de 2 kg de um insumo de 1 kg = 2 unidades. Só vale se der número inteiro.
    const n = !mi.pack && peso && mi.g ? (peso * 1000) / mi.g : 0;
    return Math.round(n) >= 1 && Math.abs(n - Math.round(n)) <= 0.02 ? Math.round(n) : null;
  }
  return u === "dz" && !mi.pack ? 12 : null;
}

// ---------- achar o insumo ----------
const VAZIAS = new Set("de do da dos das com sem para em e a o p c s un und unid cx caixa pct pacote pc fd fardo bd bandeja bdj cartela kg g gr ml l lt lts tipo ref refrigerante refrig refri bov bovino bovina cong congelado congelada resf resfriado resfriada kilo".split(" "));
const ABREV = { qjo: "queijo", mozarela: "mussarela", mucarela: "mussarela", mussalera: "mussarela", mozzarela: "mussarela", fgo: "frango", bco: "branco", bca: "branca", vde: "verde", vm: "vermelho", verm: "vermelho", amar: "amarelo", ceb: "cebola", bat: "batata", marg: "margarina", far: "farinha", macar: "macarrao", mac: "macarrao", ling: "linguica", det: "detergente", abob: "abobora", pap: "papel", hig: "higienico", choc: "chocolate", cond: "condensado" };
const palavras = (s) => norm(s).replace(/\d+(?:[.,]\d+)?\s*(?:kgs?|k|grs?|g|ml|lts?|litros?|l|x|un|und|unid)?\b/g, " ").split(/[^a-z]+/).filter((w) => w.length > 1 && !VAZIAS.has(w)).map((w) => ABREV[w] || w);
const parecida = (a, b) => (a === b ? 1 : Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)) ? 0.85 : 0);
const melhor = (w, lista) => lista.reduce((m, x) => Math.max(m, parecida(w, x)), 0);

let _cache = null; // o catálogo não muda entre um item e outro
function indice(insumos) {
  if (_cache?.insumos === insumos) return _cache;
  const lista = insumos.filter((s) => s.itemKind !== "transformed").map((s) => ({ s, p: palavras(s.name), m: medida(s.name) })), df = {};
  for (const x of lista) for (const w of new Set(x.p)) df[w] = (df[w] || 0) + 1;
  return (_cache = { insumos, lista, peso: (w) => Math.log(1 + lista.length / (df[w] || 1)) });
}

// Insumos mais parecidos com o texto: [{ insumo, nota }], do melhor para o pior.
export function candidatos(texto, insumos, max = 6) {
  const { lista, peso } = indice(insumos), t = palavras(texto), m = medida(texto);
  if (!t.length) return [];
  return lista.map(({ s, p, m: mi }) => {
    if (!p.length) return { insumo: s, nota: 0 };
    const total = p.reduce((a, w) => a + peso(w), 0), achou = p.reduce((a, w) => a + peso(w) * melhor(w, t), 0) / total;
    if (!achou) return { insumo: s, nota: 0 };
    const inicio = t.slice(0, 3);
    let nota = 0.75 * achou + 0.25 * (inicio.reduce((a, w) => a + melhor(w, p), 0) / inicio.length);
    if (!melhor(t[0], p)) nota -= 0.3; // "SUCO DE UVA" não é "Uva"
    for (const k of ["g", "ml", "pack"]) if (m[k] && mi[k]) nota += Math.abs(m[k] - mi[k]) <= mi[k] * 0.02 ? 0.1 : -0.2;
    if (!s.cost) nota -= 0.05; // sem custo de compra: costuma ser produzido em casa
    return { insumo: s, nota };
  }).filter((x) => x.nota > 0.2).sort((a, b) => b.nota - a.nota).slice(0, max);
}

// memoria = linhas de stock_receipt_aliases. → { itemId, fator, origem: "memoria" | "sugestao" | null }
export function casar(item, insumos, memoria, fornecedor) {
  const d = norm(item.d), iguais = memoria.filter((a) => a.descricao === d && a.unidade === item.un && insumos.some((s) => s.id === a.stock_item_id));
  const a = iguais.find((x) => x.fornecedor === fornecedor);
  if (a) return { itemId: a.stock_item_id, fator: Number(a.fator), origem: "memoria" };
  if (iguais.length) return { itemId: iguais[0].stock_item_id, fator: Number(iguais[0].fator), origem: "sugestao" };
  const [c] = candidatos(item.d, insumos, 1);
  if (!c || c.nota < 0.6) return { itemId: null, fator: null, origem: null };
  return { itemId: c.insumo.id, fator: fatorPadrao(item, c.insumo), origem: "sugestao" };
}

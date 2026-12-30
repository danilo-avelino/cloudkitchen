// Regras do lançamento de boletos em lote (fotos). Usado pela edge fn bill-batch
// e pela tela (page-boletos-lote.jsx). Testes: bill-batch-lote.test.js.
//
// O código do boleto traz valor e, quase sempre, vencimento. A chave da NF-e traz mês
// de emissão, emitente e número, mas NÃO traz o valor nem o dia.

const mod10 = (s) => {
  let sum = 0, w = 2;
  for (let i = s.length - 1; i >= 0; i--) { const d = s[i] * w; sum += d > 9 ? d - 9 : d; w = 3 - w; }
  return (10 - (sum % 10)) % 10;
};
const resto11 = (s) => {
  let sum = 0, w = 2;
  for (let i = s.length - 1; i >= 0; i--) { sum += s[i] * w; w = w === 9 ? 2 : w + 1; }
  return sum % 11;
};
const dv11 = (s) => { const r = resto11(s); return r < 2 ? 0 : 11 - r; };
const dvBoleto = (s) => { const r = resto11(s); return r < 2 ? 1 : 11 - r; }; // 0, 10 e 11 viram 1
const dvArrec = (bloco, id) => ("67".includes(id) ? mod10(bloco) : dv11(bloco));

const dia = (base, n) => new Date(Date.parse(base + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
// Fator de vencimento: reiniciou em 1000 no dia 22/02/2025; vale a data mais próxima de hoje.
function vencimentoDoFator(fator, hoje) {
  if (!fator) return null;
  const longe = (d) => Math.abs(Date.parse(d) - Date.parse(hoje));
  const a = dia("1997-10-07", fator), b = dia("2022-05-29", fator);
  return longe(a) <= longe(b) ? a : b;
}

// Quem recebe, segundo o código: convênio/conta do beneficiário nos bancos de layout conhecido,
// ou a empresa na arrecadação. null = banco sem layout conhecido (não conclui nada).
export function contaDe(bc) {
  if (bc[0] === "8") return `A${bc[1]}-${bc[1] === "6" ? bc.slice(15, 23) : bc.slice(15, 19)}`;
  const banco = bc.slice(0, 3), f = bc.slice(19);
  const conta = {
    "001": f.startsWith("000000") && f.slice(6, 13),
    "033": f[0] === "9" && f.slice(1, 8),
    "104": f.slice(0, 6),
    "237": f.slice(0, 4) + f.slice(16, 23),
    "341": f.endsWith("000") && f.slice(12, 21),
  }[banco];
  return conta ? `${banco}-${conta}` : null;
}

function lerBoleto(d, hoje) {
  let bc = d;
  if (d.length === 47) {
    if (mod10(d.slice(0, 9)) !== +d[9] || mod10(d.slice(10, 20)) !== +d[20] || mod10(d.slice(21, 31)) !== +d[31]) return null;
    bc = d.slice(0, 4) + d[32] + d.slice(33) + d.slice(4, 9) + d.slice(10, 20) + d.slice(21, 31);
  } else if (d.length === 48) {
    const blocos = d.match(/.{12}/g);
    if (d[0] !== "8" || blocos.some((b) => dvArrec(b.slice(0, 11), d[2]) !== +b[11])) return null;
    bc = blocos.map((b) => b.slice(0, 11)).join("");
  }
  const arrec = bc[0] === "8";
  if (arrec ? dvArrec(bc.slice(0, 3) + bc.slice(4), bc[2]) !== +bc[3] : (bc[3] !== "9" || dvBoleto(bc.slice(0, 4) + bc.slice(5)) !== +bc[4])) return null;
  let linha, valor = 0;
  if (arrec) {
    linha = bc.match(/.{11}/g).map((b) => b + dvArrec(b, bc[2])).join("");
    if ("68".includes(bc[2])) valor = +bc.slice(4, 15) / 100;
  } else {
    const campos = [bc.slice(0, 4) + bc.slice(19, 24), bc.slice(24, 34), bc.slice(34)];
    linha = campos.map((c) => c + mod10(c)).join("") + bc.slice(4, 19);
    valor = +bc.slice(9, 19) / 100;
  }
  return {
    tipo: "boleto", chave: bc, linha, consumo: arrec, banco: arrec ? null : bc.slice(0, 3),
    valor: valor || null, vencimento: arrec ? null : vencimentoDoFator(+bc.slice(5, 9), hoje), conta: contaDe(bc),
  };
}

const UFS = "11 12 13 14 15 16 17 21 22 23 24 25 26 27 28 29 31 32 33 35 41 42 43 50 51 52 53".split(" ");
const MODELOS = ["55", "57", "62", "65", "66"]; // NF-e, CT-e, NFCom, NFC-e, NF3e
function lerNota(d) {
  const mes = +d.slice(4, 6), modelo = d.slice(20, 22), serie = +d.slice(22, 25);
  if (!UFS.includes(d.slice(0, 2)) || mes < 1 || mes > 12 || !MODELOS.includes(modelo) || dv11(d.slice(0, 43)) !== +d[43]) return null;
  return {
    tipo: "nota", chave: d, mes: `20${d.slice(2, 4)}-${d.slice(4, 6)}`, numero: String(+d.slice(25, 34)),
    // Série 890-899 = nota avulsa: o CNPJ da chave é o da Secretaria da Fazenda. 920-969 = produtor rural com CPF.
    doc: serie >= 890 && serie <= 899 ? null : serie >= 920 && serie <= 969 ? d.slice(9, 20) : d.slice(6, 20),
  };
}

// Um código de barras (ou a linha digitável). Devolve a leitura ou { erro }.
export function lerCodigo(bruto, hoje = new Date().toISOString().slice(0, 10)) {
  const txt = String(bruto || "").trim().toUpperCase();
  if (/^\d{6}(?=[\dA-Z]{0,13}[A-Z])[\dA-Z]{14}\d{24}$/.test(txt)) return { erro: "Nota de CNPJ com letras ainda não é aceita. Envie pela foto." };
  const d = txt.replace(/\D/g, "");
  if (![44, 47, 48].includes(d.length)) return { erro: `Código com ${d.length} dígitos. Fotografe de novo.` };
  return (d.length === 44 && lerNota(d)) || lerBoleto(d, hoje) || { erro: "O código não confere. Fotografe de novo." };
}

// Sem IA: cada boleto fica com a última nota lida antes dele. Conta de consumo fica sem nota.
export function agruparPorOrdem(leituras) {
  const grupos = [];
  let atual = null;
  for (const l of leituras) {
    if (l.tipo === "nota") grupos.push(atual = { nota: l.chave, boletos: [], confianca: "baixa", motivo: "Agrupado só pela ordem das fotos" });
    else if (atual && !l.consumo) atual.boletos.push(l.chave);
    else grupos.push({ nota: null, boletos: [l.chave], confianca: "baixa", motivo: "Sem nota antes" });
  }
  return grupos;
}

// Resposta da IA → grupos íntegros: cada boleto uma vez só, cada nota num grupo só, nada inventado
// nem perdido. `itens` usam o número (n) da leitura, a partir de 1.
export function validarGrupos(leituras, itens) {
  const pega = (n, tipo) => { const l = leituras[n - 1]; return l?.tipo === tipo ? l.chave : null; };
  const usados = new Set(), porNota = new Map(), soltos = [];
  for (const g of Array.isArray(itens) ? itens : []) {
    const nota = pega(g.nota, "nota");
    const boletos = (g.boletos || []).map((n) => pega(n, "boleto")).filter((c) => c && !usados.has(c) && usados.add(c));
    const extra = { confianca: ["alta", "media", "baixa"].includes(g.confianca) ? g.confianca : "baixa", motivo: String(g.motivo || "").slice(0, 200) };
    if (!nota) boletos.forEach((c) => soltos.push({ nota: null, boletos: [c], ...extra }));
    else if (porNota.has(nota)) Object.assign(porNota.get(nota), { boletos: [...porNota.get(nota).boletos, ...boletos], confianca: "baixa" });
    else porNota.set(nota, { nota, boletos, ...extra });
  }
  for (const l of leituras) {
    if (l.tipo === "nota" && !porNota.has(l.chave)) porNota.set(l.chave, { nota: l.chave, boletos: [], confianca: "baixa", motivo: "Nenhum boleto encontrado para esta nota" });
    if (l.tipo === "boleto" && !usados.has(l.chave)) soltos.push({ nota: null, boletos: [l.chave], confianca: "baixa", motivo: "Não classificado" });
  }
  return [...porNota.values(), ...soltos];
}

// ---------- fotos ----------
const digitos = (v) => String(v ?? "").replace(/\D/g, "");
const dataOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") && !Number.isNaN(Date.parse(v)) ? v : null);
const valorOk = (v) => (Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : null);
const texto = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);

// CNPJ/CPF só se os dígitos verificadores fecharem (a IA pode trocar um número).
export function docValido(v) {
  const d = digitos(v);
  if (/^(\d)\1+$/.test(d)) return null;
  if (d.length === 14) return dv11(d.slice(0, 12)) === +d[12] && dv11(d.slice(0, 13)) === +d[13] ? d : null;
  if (d.length !== 11) return null;
  const dv = (s) => { const r = ([...s].reduce((t, n, i) => t + n * (s.length + 1 - i), 0) * 10) % 11; return r % 10; };
  return dv(d.slice(0, 9)) === +d[9] && dv(d.slice(0, 10)) === +d[10] ? d : null;
}

const valorDe = (b) => b.valor ?? b.sugestao?.valor;

// Boleto com valor igual ao total de uma nota ou pedido fica com ela, mesmo que a IA tenha separado.
// Só quando não há dúvida: um boleto e uma nota com aquele valor, e o recebedor não é outra empresa.
export function juntarPorValor(leituras, grupos) {
  const porChave = new Map(leituras.map((l) => [l.chave, l]));
  let out = grupos.map((g) => ({ ...g, boletos: [...g.boletos] }));
  for (const n of leituras.filter((l) => l.tipo === "nota" && l.total)) {
    const certos = leituras.filter((l) => l.tipo === "boleto" && !l.consumo && valorDe(l) === n.total);
    if (certos.length !== 1 || leituras.filter((l) => l.tipo === "nota" && l.total === n.total).length !== 1 || outroRecebedor(certos[0], n)) continue;
    const b = certos[0].chave, g = out.find((x) => x.nota === n.chave);
    if (!g || g.boletos.includes(b)) continue;
    const soma = g.boletos.reduce((s, c) => s + (valorDe(porChave.get(c)) || 0), 0);
    if (g.boletos.length && Math.abs(soma - n.total) < 0.06) continue; // as parcelas já fecham o total
    out = out.map((x) => (x === g ? x : { ...x, boletos: x.boletos.filter((c) => c !== b) })).filter((x) => x.nota || x.boletos.length);
    const outros = g.boletos.map((c) => ({ nota: null, boletos: [c], confianca: "baixa", motivo: "O valor não é desta nota" }));
    Object.assign(g, { boletos: [b], confianca: "alta", motivo: "Valor do boleto igual ao total" });
    out.push(...outros);
  }
  return out;
}

// Nota ou pedido sem chave e sem CNPJ legível: vale o de quem recebe o boleto, como no boleto sem nota.
export function notaDoGrupo(nota, boletos) {
  if (!nota?.semChave || nota.doc) return nota;
  const doc = boletos.filter((b) => b.cnpj).sort((a, b) => a.chave.localeCompare(b.chave))[0]?.cnpj;
  return doc ? { ...nota, doc } : nota;
}

// Refaz uma leitura vinda do navegador (código, ou objeto lido de foto): o código manda;
// o que a IA leu do papel entra só como complemento. Nota sem chave (ex.: serviço) usa "nf:CNPJ:número".
// Sem isso, a foto basta: pedido usa "ped:", nota usa "nt:" (centavos:número:CNPJ; só o total é obrigatório) e
// boleto usa "bol:" (centavos:vencimento:documento:CNPJ; só o valor é obrigatório, a linha digitável fica para Revisar).
export function refazer(item, hoje) {
  const s = typeof item === "string" ? { chave: item } : item || {};
  let l;
  if (String(s.chave || "").startsWith("nf:")) {
    const doc = docValido(s.doc), numero = digitos(s.numero).replace(/^0+/, ""), emissao = dataOk(s.emissao);
    if (!doc || !numero || !emissao) return { erro: "Nota sem CNPJ, número ou emissão legível" };
    l = { tipo: "nota", chave: `nf:${doc}:${numero}`, mes: emissao.slice(0, 7), numero, doc };
  } else if (String(s.chave || "").startsWith("bol:")) {
    const valor = valorOk(s.sugestao?.valor);
    if (!valor) return { erro: "Boleto sem o valor legível" };
    l = { tipo: "boleto", semCodigo: true, chave: `bol:${Math.round(valor * 100)}:${dataOk(s.sugestao?.vencimento) || ""}:${digitos(s.numeroDoc)}:${docValido(s.cnpj) || ""}`,
      linha: null, consumo: false, banco: null, valor: null, vencimento: null, conta: null };
  } else if (/^(ped|nt):/.test(String(s.chave || ""))) {
    const pedido = s.chave.startsWith("ped:");
    const total = valorOk(s.total), numero = digitos(s.numero).replace(/^0+/, "").slice(0, 20), doc = docValido(s.doc);
    if (!total) return { erro: "Nota ou pedido sem o total legível" };
    l = { tipo: "nota", semChave: true, ...(pedido ? { pedido } : {}), chave: `${pedido ? "ped" : "nt"}:${Math.round(total * 100)}:${numero}:${doc || ""}`, mes: dataOk(s.emissao)?.slice(0, 7) ?? null, numero: numero || null, doc };
  } else l = lerCodigo(s.chave, hoje);
  if (l.erro) return l;
  const mais = { nome: texto(s.nome), emissao: dataOk(s.emissao), foto: texto(s.foto), mime: texto(s.mime) };
  if (l.tipo === "nota") {
    l.doc = l.doc || docValido(s.doc);
    if (mais.emissao?.slice(0, 7) !== l.mes) mais.emissao = null; // o mês da chave vale mais que a leitura
    mais.total = valorOk(s.total);
    mais.parcelas = (Array.isArray(s.parcelas) ? s.parcelas : []).slice(0, 24).map((p) => ({ vencimento: dataOk(p?.vencimento), valor: valorOk(p?.valor) }));
  } else {
    mais.cnpj = docValido(s.cnpj);
    mais.numeroDoc = texto(s.numeroDoc);
    // Só o que o código não traz; a pessoa confirma na tela.
    mais.sugestao = { valor: l.valor ? null : valorOk(s.sugestao?.valor), vencimento: l.vencimento ? null : dataOk(s.sugestao?.vencimento) };
  }
  for (const [k, v] of Object.entries(mais)) if (v != null) l[k] = v;
  return l;
}

// Data de papel fora do normal: mais de 2 meses atrás (quase sempre o ano lido errado) ou no futuro.
// A mesma trava existe no banco (bill_advance), que manda para Revisar.
export function dataEstranha(data, hoje) {
  if (!data) return null;
  if (data > hoje) return "futura";
  const [a, m, d] = hoje.split("-").map(Number), fim = new Date(Date.UTC(a, m - 2, 0)).getUTCDate(); // último dia de 2 meses atrás
  return data < new Date(Date.UTC(a, m - 3, Math.min(d, fim))).toISOString().slice(0, 10) ? "antiga" : null;
}

// Uma foto: códigos de barras decodificados da imagem + documentos lidos pela IA → leituras.
// O código decodificado vale mais que os dígitos lidos. Sem código que confira, valem os dados da foto.
// falhas = boletos sem código e sem valor; semTotal = notas e pedidos sem o total.
// chaveIlegivel = a nota tem chave de acesso impressa, mas a foto não deixou ler: a tela pede outra.
export function lerFoto(codigos, docs, hoje) {
  const livres = (codigos || []).map((c) => lerCodigo(c, hoje)).filter((l) => !l.erro);
  const tira = (i) => livres.splice(i, 1)[0];
  const out = [];
  let falhas = 0, semTotal = 0;
  // Tenta cada tipo de chave, da mais segura para a que só pede o total.
  const nota = (d, chaves) => {
    const r = chaves.map((chave) => refazer({ chave, doc: d.cnpj, numero: d.numero, emissao: d.emissao, nome: d.nome, total: d.valor, parcelas: d.parcelas }, hoje)).find((x) => !x.erro);
    if (r) out.push(chaves[0] === "nf:" && d.chave_impressa ? { ...r, chaveIlegivel: true } : r); else semTotal++;
  };
  // Primeiro os que casam pelo próprio código, para não tomarem o código de outro documento.
  const prontos = (docs || []).filter((d) => d.tipo === "boleto" || d.tipo === "nota").map((d) => {
    const lido = lerCodigo(d.codigo, hoje), ok = !lido.erro && lido.tipo === d.tipo ? lido : null;
    const i = ok ? livres.findIndex((l) => l.chave === ok.chave) : -1;
    if (i >= 0) tira(i);
    return { d, l: ok };
  });
  const faltam = (tipo) => prontos.filter((p) => !p.l && p.d.tipo === tipo).length;
  for (const p of prontos) {
    if (p.l) continue;
    const mesmos = livres.filter((l) => l.tipo === p.d.tipo);
    const certo = p.d.tipo === "boleto" ? mesmos.filter((l) => l.valor && l.valor === valorOk(p.d.valor) && (!l.vencimento || l.vencimento === p.d.vencimento))
      : mesmos.filter((l) => l.numero === digitos(p.d.numero).replace(/^0+/, ""));
    const achado = certo.length === 1 ? certo[0] : mesmos.length === 1 && faltam(p.d.tipo) === 1 ? mesmos[0] : null;
    if (achado) p.l = tira(livres.indexOf(achado));
  }
  for (const { d, l } of prontos) {
    if (d.tipo === "nota") { nota(d, l ? [l.chave] : ["nf:", "nt:"]); continue; }
    const r = refazer({ chave: l?.chave || "bol:", cnpj: d.cnpj, nome: d.nome, emissao: d.emissao, numeroDoc: d.numero, sugestao: { valor: d.valor, vencimento: d.vencimento } }, hoje);
    if (r.erro) falhas++; else out.push(r);
  }
  for (const d of (docs || []).filter((x) => x.tipo === "pedido")) nota(d, ["ped:"]);
  return { leituras: [...out, ...livres], falhas, semTotal };
}

// Mesmo papel lido duas vezes (duas fotos, ou uma com o código e outra sem).
const compativel = (a, b) => !a || !b || a === b;
export function mesmaLeitura(a, b) {
  if (a.chave === b.chave) return true;
  if (a.tipo !== b.tipo) return false;
  if (a.tipo === "boleto") {
    const venc = (l) => l.vencimento ?? l.sugestao?.vencimento;
    return !!(a.semCodigo || b.semCodigo) && valorDe(a) === valorDe(b) && !!venc(a) && venc(a) === venc(b)
      && compativel(a.cnpj, b.cnpj) && compativel(digitos(a.numeroDoc), digitos(b.numeroDoc));
  }
  if (!!a.pedido !== !!b.pedido) return false;
  return a.semChave || b.semChave ? a.total === b.total && compativel(a.numero, b.numero) && compativel(a.doc, b.doc)
    : !!a.doc && a.doc === b.doc && a.numero === b.numero;
}

// O boleto diz que quem recebe é outra empresa? Compara a raiz: matriz e filial são a mesma.
export const outroRecebedor = (boleto, nota) => !!(boleto.cnpj && nota?.doc && boleto.cnpj.slice(0, 8) !== nota.doc.slice(0, 8));

// ---------- registro das correções ----------
// Condições para um dia o boleto entrar sem conferência. Hoje só são gravadas, para medir se bastam.
export function regrasDiretas(boleto, nota, fornecedor, contas) {
  if (!nota) return { cnpj: false, documento: false, fornecedor: false, conta: false };
  const venc = boleto.vencimento ?? boleto.sugestao?.vencimento, valor = boleto.valor ?? boleto.sugestao?.valor;
  return {
    cnpj: !!(boleto.cnpj && nota.doc) && !outroRecebedor(boleto, nota),
    documento: String(boleto.numeroDoc || "").split(/\D+/).some((n) => n && n.replace(/^0+/, "") === nota.numero)
      || (nota.parcelas || []).some((p) => !!p.valor && p.valor === valor && !!p.vencimento && p.vencimento === venc),
    fornecedor: !!fornecedor?.default_subcategory_id,
    conta: !!boleto.conta && [...(contas || [])].includes(boleto.conta),
  };
}

// O que a IA sugeriu x o que a pessoa cadastrou (vai em bills.extraction.lote).
export function registroLote(sugestao, boleto, notaFinal, digitado) {
  const s = sugestao || {}, r = s.regras || {}, final = notaFinal?.chave ?? null, sugerida = texto(s.nota);
  const lido = boleto.sugestao || {}, corrigiu = [];
  if (sugerida !== final) corrigiu.push("nota");
  if (lido.valor && lido.valor !== valorOk(digitado?.valor)) corrigiu.push("valor");
  if (lido.vencimento && lido.vencimento !== digitado?.vencimento) corrigiu.push("vencimento");
  const regras = Object.fromEntries(["cnpj", "documento", "fornecedor", "conta"].map((k) => [k, r[k] === true]));
  return {
    fonte: s.fonte === "ia" ? "ia" : "ordem", confianca: ["alta", "media", "baixa"].includes(s.confianca) ? s.confianca : null,
    nota_sugerida: sugerida, nota_final: final, regras, entraria_direto: Object.values(regras).every(Boolean), corrigiu,
  };
}

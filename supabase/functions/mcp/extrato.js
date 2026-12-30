// Motor da conciliação bancária: leitura do extrato, chave contra duplicidade e pontuação.
// Compartilhado entre a tela (page-conciliacao.jsx) e as ferramentas dos agentes (index.ts):
// a mesma linha do extrato não entra duas vezes e a sugestão é igual nos dois.

// ===================== Parsing de extrato =====================

// Parse BR/intl: o último separador é o decimal (igual ao _parseBR do financeiro).
function _num(raw) {
  if (raw === "" || raw == null) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  let s = String(raw).trim().replace(/[R$\s]/g, "");
  if (!s) return 0;
  const neg = /^-/.test(s) || /\)$/.test(s);
  s = s.replace(/[()-]/g, "");
  const decPos = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (decPos >= 0) s = s.slice(0, decPos).replace(/[.,]/g, "") + "." + s.slice(decPos + 1);
  const n = parseFloat(s);
  return Number.isFinite(n) ? (neg ? -n : n) : 0;
}

// OFX (SGML): extrai cada <STMTTRN>…</STMTTRN>. Tags geralmente sem fechamento.
export function parseOFX(text) {
  const out = [];
  const blocks = text.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi) || [];
  const tag = (block, name) => {
    const m = block.match(new RegExp(`<${name}>([^<\\r\\n]*)`, "i"));
    return m ? m[1].trim() : "";
  };
  for (const b of blocks) {
    const amt = _num(tag(b, "TRNAMT"));
    const dt = tag(b, "DTPOSTED").slice(0, 8); // YYYYMMDD
    const date = dt.length === 8 ? `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}` : null;
    if (!date || !amt) continue;
    const name = tag(b, "NAME");
    const memo = tag(b, "MEMO");
    out.push({
      externalId: tag(b, "FITID") || null,
      date,
      amount: Math.abs(amt),
      direction: amt < 0 ? "debit" : "credit",
      rawDesc: [name, memo].filter(Boolean).join(" · ") || tag(b, "TRNTYPE"),
    });
  }
  return out;
}

// CSV: detecta delimitador e mapeia colunas data/valor/descrição (PT ou EN).
export function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = (lines[0].match(/;/g) || []).length >= (lines[0].match(/,/g) || []).length ? ";" : ",";
  const split = (l) => l.split(delim).map((c) => c.trim().replace(/^"|"$/g, ""));
  const header = split(lines[0]).map((h) => h.toLowerCase());
  const find = (...names) => header.findIndex((h) => names.some((n) => h.includes(n)));
  const iDate = find("data", "date");
  const iAmt  = find("valor", "amount", "montante");
  const iDesc = find("descri", "histó", "histo", "memo", "lançamento", "lancamento", "description");
  const iDebit = find("débito", "debito", "debit");
  const iCredit = find("crédito", "credito", "credit");
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = split(lines[i]);
    const rawDate = iDate >= 0 ? c[iDate] : "";
    const date = _parseDateBR(rawDate);
    if (!date) continue;
    let amount, direction;
    if (iAmt >= 0) {
      const v = _num(c[iAmt]);
      if (!v) continue;
      amount = Math.abs(v); direction = v < 0 ? "debit" : "credit";
    } else if (iDebit >= 0 || iCredit >= 0) {
      const d = iDebit >= 0 ? _num(c[iDebit]) : 0;
      const cr = iCredit >= 0 ? _num(c[iCredit]) : 0;
      if (d) { amount = Math.abs(d); direction = "debit"; }
      else if (cr) { amount = Math.abs(cr); direction = "credit"; }
      else continue;
    } else continue;
    rows.push({ externalId: null, date, amount, direction, rawDesc: iDesc >= 0 ? c[iDesc] : "" });
  }
  return rows;
}

// Aceita DD/MM/AAAA, AAAA-MM-DD, DD-MM-AAAA → ISO.
function _parseDateBR(raw) {
  const s = String(raw || "").trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})[/\-](\d{2})[/\-](\d{2,4})/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${y}-${m[2]}-${m[1]}`;
  }
  return null;
}

// ===================== Enriquecimento =====================

// Limpa ruído típico do extrato pra ter um nome de contraparte comparável.
function normalizeName(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/\b(PIX|TED|DOC|TEF|PAGAMENTO|PAGTO|PAG|TRANSFERENCIA|TRANSFERÊNCIA|ENVIADO|RECEBIDO|COMPRA|DEBITO|DÉBITO|CARTAO|CARTÃO|BOLETO|TARIFA|CObranca|COBRANCA)\b/g, " ")
    .replace(/\b\d{2}[/-]\d{2}([/-]\d{2,4})?\b/g, " ")
    .replace(/[0-9]{4,}/g, " ")
    .replace(/[^A-Z0-9ÁÉÍÓÚÂÊÔÃÕÇ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const _onlyDigits = (s) => String(s || "").replace(/\D/g, "");

function extractDocument(raw) {
  const digits = String(raw || "").match(/\d[\d.\-/]{10,}\d/g) || [];
  for (const d of digits) {
    const n = _onlyDigits(d);
    if (n.length === 14 || n.length === 11) return n; // CNPJ ou CPF
  }
  return null;
}

function extractE2E(raw) {
  const m = String(raw || "").match(/\bE[0-9A-Z]{31,32}\b/i);
  return m ? m[0].toUpperCase() : null;
}

export function enrichTx(tx) {
  const document = extractDocument(tx.rawDesc);
  const e2e = extractE2E(tx.rawDesc);
  return {
    ...tx,
    nameNorm: normalizeName(tx.rawDesc),
    document,
    identifiers: { ...(e2e ? { e2e_id: e2e } : {}) },
  };
}

// Hash de idempotência: conta + id externo + valor + data (spec §8).
export function idemHash(accountId, tx) {
  const base = `${accountId}|${tx.externalId || tx.rawDesc}|${tx.amount.toFixed(2)}|${tx.date}|${tx.direction}`;
  let h = 0;
  for (let i = 0; i < base.length; i++) { h = (h * 31 + base.charCodeAt(i)) | 0; }
  return `${tx.date}-${tx.amount.toFixed(2)}-${(h >>> 0).toString(36)}`;
}

// ===================== Scoring =====================

function _trigrams(s) {
  const t = ` ${String(s || "").toLowerCase()} `;
  const set = new Set();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}
function trigramSim(a, b) {
  const A = _trigrams(a), B = _trigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter++;
  return inter / (A.size + B.size - inter); // Jaccard
}

// Palavras genéricas de extrato/razão social que não distinguem a contraparte.
// Removidas antes de comparar nomes, pra sobrar só o token distintivo (CARNES, FRIOS…).
const _NAME_STOP = new Set([
  "boleto","pago","pagto","pagamento","pix","ted","doc","tef","tev","transferencia",
  "compra","cartao","tarifa","cobranca","enviado","recebido","favorecido","credito","debito",
  "distribuidor","distribuidora","distrib","dis","comercio","comercial","industria","industrial",
  "servicos","servico","ltda","eireli","epp","cia","mei","grupo","loja","filial","matriz","dos","das",
]);
function significantTokens(s) {
  return new Set(
    String(s || "").toLowerCase().split(/\s+/)
      .filter((t) => t.length >= 3 && !_NAME_STOP.has(t)),
  );
}
// Similaridade de nome por tokens significativos (Jaccard de palavras). Mais
// confiável que trigrama p/ razão social: mesmo fornecedor com texto diferente
// casa; fornecedores distintos que só compartilham palavra genérica não casam.
function nameSim(a, b) {
  const A = significantTokens(a), B = significantTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

function _daysBetween(isoA, isoB) {
  return Math.round((new Date(isoA) - new Date(isoB)) / 86400000);
}

// Pontua um candidato (finance_entry) para uma transação. Pesos spec §6.
// `memHit` (opcional) = memória de recorrência casada por documento/nome — dá peso
// extra quando o lançamento bate a subcategoria/fornecedor já aprendidos.
function scoreCandidate(tx, entry, cfg, supplierById, memHit) {
  const signals = [];
  let score = 0;
  // Valor (filtro forte) — fora da tolerância não é candidato.
  const diff = Math.abs(Number(entry.value) - tx.amount);
  if (diff > (cfg.valueTolerance || 0) + 0.001) return null;
  score += 0.25; signals.push("valor");
  // Data dentro da janela
  const dd = Math.abs(_daysBetween(tx.date, entry.comp));
  if (dd <= cfg.dateWindowDays) { score += 0.1; signals.push("data"); }
  // Documento (CNPJ/CPF) batido via contraparte do lançamento
  const sup = entry.counterpartyId ? supplierById[entry.counterpartyId] : null;
  if (tx.document && sup && _onlyDigits(sup.cnpj) === tx.document) {
    score += 0.5; signals.push("documento");
  }
  // Fuzzy nome (contraparte ou descrição do lançamento)
  const cand = sup?.name || entry.desc || "";
  const sim = trigramSim(tx.nameNorm, normalizeName(cand));
  if (sim > 0.3) { score += 0.15 * sim; signals.push("nome"); }
  // Mês anterior: candidato de competência diferente do mês da saída (boleto pago num
  // mês com competência anterior) — continua candidato, mas com leve desconto pra
  // priorizar o mês corrente em caso de empate.
  const txMonth = (tx.date || "").slice(0, 7);
  const entryMonth = (entry.comp || "").slice(0, 7);
  if (entryMonth && txMonth && entryMonth !== txMonth) { score -= 0.05; signals.push("mês ant."); }
  // Memória de recorrência: já conciliou essa contraparte (CNPJ/nome) antes e o
  // candidato cai na mesma subcategoria/fornecedor → peso proporcional à confiança.
  if (memHit && memHit.mem.action !== "ignore") {
    const conf = Math.min(1, Number(memHit.mem.confidence) || 0.5);
    let b = 0;
    if (memHit.mem.subcategoryId && entry.cat === memHit.mem.subcategoryId) b += 0.35;
    if (memHit.mem.counterpartyId && entry.counterpartyId === memHit.mem.counterpartyId) b += 0.25;
    if (b > 0) { score += b * memHit.strength * conf; signals.push("memória"); }
  }
  const method = signals.includes("documento") ? "identifier"
    : signals.includes("memória") ? "recurrence"
    : sim > 0.5 ? "fuzzy" : "deterministic";
  return { entry, score: Math.min(1, score), method, signals };
}

export function buildCandidates(tx, entries, cfg, supplierById, linkedEntryIds, memHit) {
  // Débito casa despesas (todo finance_entry é despesa). Crédito não tem candidato
  // em finance_entries (receita vive no Faturamento).
  if (tx.direction !== "debit") return [];
  return entries
    .filter((e) => !linkedEntryIds.has(e.id))
    .map((e) => scoreCandidate(tx, e, cfg, supplierById, memHit))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}

// Assinatura de memória: documento OU nome normalizado + direção.
export function memorySignature(tx) {
  return `${tx.document || tx.nameNorm}|${tx.direction}`;
}

// Período (YYYY-MM) N meses antes do informado.
export function periodMinus(period, months) {
  const [y, m] = String(period || "").split("-").map(Number);
  if (!y || !m) return period;
  const d = new Date(y, (m - 1) - months, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// Casa a transação com a memória aprendida por CNPJ E/OU nome (mesma direção).
// Nome via tokens significativos (nameSim) — robusto a variações de texto do extrato.
// Retorna { mem, strength, docMatch, nameMatch }.
const NAME_MEM_THRESHOLD = 0.6;
export function matchMemory(tx, memory) {
  let best = null;
  for (const m of memory) {
    if (m.direction && m.direction !== tx.direction) continue;
    const docMatch = !!(m.document && tx.document && m.document === tx.document);
    const ns = m.nameNorm && tx.nameNorm ? nameSim(m.nameNorm, tx.nameNorm) : 0;
    const nameMatch = ns >= NAME_MEM_THRESHOLD;
    if (!docMatch && !nameMatch) continue;
    // Força: doc+nome=1; só doc=0,8; só nome escala 0,5→0,75 conforme a similaridade.
    const strength = docMatch && nameMatch ? 1
      : docMatch ? 0.8
      : Math.min(0.75, 0.5 + (ns - NAME_MEM_THRESHOLD));
    const better = !best || strength > best.strength
      || (strength === best.strength && (m.occurrences || 1) > (best.mem.occurrences || 1));
    if (better) best = { mem: m, strength, docMatch, nameMatch };
  }
  return best;
}

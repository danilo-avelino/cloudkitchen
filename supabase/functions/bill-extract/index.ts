// bill-extract · leitura de boleto (PDF/imagem) com Claude Haiku e avanço do fluxo.
//
// POST { billId, reread? }
// Auth: JWT de quem pode ver o boleto (quem enviou ou quem tem Financeiro — a
// RLS de public.bills decide) ou a service_role (chamada pelo servidor MCP).
// reread = ler o arquivo de novo (só quem pode editar o boleto: Financeiro).
//
// 1. Lê o arquivo do bucket privado `bills` e pede ao Haiku os campos do boleto
//    (saída estruturada em JSON schema). Sem arquivo (só linha digitável), pula.
//    Aceita boleto bancário (47 dígitos) e conta de consumo/fatura com código de
//    arrecadação (48 dígitos: telefone, energia, água…). A linha lida é conferida
//    pelos dígitos verificadores (public.boleto_check); se não fechar, ou faltar
//    valor/vencimento, lê de novo com mais esforço antes de desistir.
// 2. Grava o que foi lido em public.bills (sem sobrescrever o que já veio
//    preenchido, exceto no reread).
// 3. Chama public.bill_advance como service_role: o banco valida a linha
//    digitável (dígitos verificadores, valor e vencimento do código), resolve o
//    fornecedor pelo CNPJ e cria a despesa quando o fornecedor já é aprovado.
//
// Sem ANTHROPIC_API_KEY ou com erro na leitura, o boleto vai para revisão manual
// (status needs_review) — nada se perde.
//
// Deploy com verify_jwt = false: a autenticação é feita aqui (JWT do usuário ou service_role).

import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
const MODEL = "claude-haiku-5-5";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "document_type", "digitable_line", "amount", "due_date", "issue_date", "invoice_number",
    "beneficiary_name", "beneficiary_cnpj", "description", "subcategory_id", "observations",
  ],
  properties: {
    document_type: {
      type: "string",
      enum: ["boleto_bancario", "conta_consumo", "outro"],
      description: "boleto_bancario = boleto de banco (linha de 47 dígitos); conta_consumo = fatura/conta de telefone, celular, internet, energia, água, gás, tributo etc. com código de barras de arrecadação (48 dígitos, começa com 8); outro = não é cobrança pagável",
    },
    digitable_line: { type: ["string", "null"], description: "Linha digitável/código de barras numérico só com dígitos (47 no boleto bancário, 48 na conta de consumo)" },
    amount: { type: ["number", "null"], description: "Valor do documento em reais" },
    due_date: { type: ["string", "null"], description: "Vencimento YYYY-MM-DD" },
    issue_date: {
      type: ["string", "null"],
      description: "Data de EMISSÃO da nota fiscal (ou 'Data do documento' do boleto bancário), YYYY-MM-DD. Em conta de consumo (telefone, celular, internet, energia, água, gás) use null — nela a competência é o vencimento",
    },
    invoice_number: {
      type: ["string", "null"],
      description: "Número da nota fiscal (NF, NF-e, NFS-e) ou 'Nº do documento' do boleto, como impresso (sem 'NF'). null se não houver",
    },
    beneficiary_name: { type: ["string", "null"], description: "Razão social do BENEFICIÁRIO (quem recebe)" },
    beneficiary_cnpj: { type: ["string", "null"], description: "CNPJ/CPF do BENEFICIÁRIO, só dígitos" },
    description: { type: ["string", "null"], description: "Descrição curta da despesa, ex.: 'Energia elétrica nov/26'" },
    subcategory_id: { type: ["string", "null"], description: "id da categoria da DRE da lista, ou null se nenhuma servir" },
    observations: { type: ["string", "null"], description: "Algo ilegível ou suspeito" },
  },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "content-type": "application/json" } });
}

function jwtRole(t: string): string | null {
  try {
    const p = t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(p + "=".repeat((4 - p.length % 4) % 4))).role ?? null;
  } catch {
    return null;
  }
}

const SYSTEM =
  "Você lê cobranças brasileiras para o contas a pagar de uma cozinha: boletos bancários e também " +
  "contas de consumo/faturas (telefone, celular, internet, energia, água, gás, tributos), que são pagas pelo " +
  "código de barras de arrecadação de 48 dígitos começando com 8. Conta de consumo é cobrança pagável: classifique " +
  "como conta_consumo, nunca como outro. O nome do pagador/titular (empresa, sócio ou pessoa física) não muda a " +
  "classificação — se notar algo, registre em observations. " +
  "Extraia só o que está impresso; use null quando não estiver legível — nunca invente. " +
  "O BENEFICIÁRIO (cedente/empresa que emitiu a cobrança) é quem recebe o pagamento; o PAGADOR (sacado/cliente) é quem paga: não confunda os CNPJs. " +
  "Data de emissão = emissão da nota fiscal/'Data do documento' (não é o vencimento nem o processamento); em conta de consumo, null. " +
  "Na linha digitável devolva só os dígitos, completos.";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (v: unknown) => (typeof v === "string" && DATE_RE.test(v) ? v : null);
const digits = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") || null : null);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "Unauthorized" }, 401);
  const { billId, reread: rereadReq } = await req.json().catch(() => ({})) as { billId?: string; reread?: boolean };
  if (!billId) return json({ error: "billId obrigatório" }, 400);

  // Quem chama precisa enxergar o boleto (RLS) — service_role passa direto.
  if (!(token === SERVICE_KEY || jwtRole(token) === "service_role")) {
    const asUser = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: visible, error } = await asUser.from("bills").select("id").eq("id", billId).maybeSingle();
    if (error || !visible) return json({ error: "Boleto não encontrado ou sem permissão" }, 403);
    // Reler só quem pode editar o boleto (RLS de update = Financeiro).
    if (rereadReq) {
      const { data: canEdit } = await asUser.from("bills").update({ updated_at: new Date().toISOString() }).eq("id", billId).select("id").maybeSingle();
      if (!canEdit) return json({ error: "Só o Financeiro pode reler o boleto" }, 403);
    }
  }

  const { data: bill, error: billErr } = await admin.from("bills").select("*").eq("id", billId).single();
  if (billErr || !bill) return json({ error: "Boleto não encontrado" }, 404);

  const reread = !!rereadReq && ["uploaded", "needs_review"].includes(bill.status) && !!bill.file_path;
  if (reread) {
    // Reler: volta para a fila do motor sem o motivo antigo.
    await admin.from("bills").update({ status: "uploaded", status_reason: null, extraction_error: null }).eq("id", billId);
    bill.status_reason = null;
  }
  if (bill.file_path && (reread || (bill.status === "uploaded" && !bill.extracted_at))) {
    const patch: Record<string, unknown> = { extracted_at: new Date().toISOString() };
    try {
      if (!ANTHROPIC_API_KEY) throw new Error("Leitura automática indisponível (chave da Anthropic não configurada)");
      const mime = String(bill.mime_type || "");
      if (mime !== "application/pdf" && !IMAGE_TYPES.includes(mime)) {
        throw new Error(`Formato ${mime || "desconhecido"} não é lido automaticamente; preencha à mão`);
      }
      const { data: file, error: dlErr } = await admin.storage.from("bills").download(bill.file_path);
      if (dlErr || !file) throw new Error("Não foi possível baixar o arquivo");
      const b64 = encodeBase64(new Uint8Array(await file.arrayBuffer()));

      // Categorias de despesa lançáveis à mão (sem receita e sem as automáticas).
      const { data: subsRaw, error: subsErr } = await admin
        .from("dre_subcategories")
        .select("id, name, autofeed, category:dre_categories(name, group:dre_groups(sign))")
        .eq("tenant_id", bill.tenant_id);
      if (subsErr) console.error("dre_subcategories", subsErr.message);
      const subs = (subsRaw || []).filter((s: any) => !s.autofeed && s.category?.group?.sign !== "+");
      const options = subs.map((s: any) => `${s.id} | ${s.category?.name ?? ""} > ${s.name}`).join("\n");

      const fileBlock = mime === "application/pdf"
        ? { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: b64 } }
        : { type: "image" as const, source: { type: "base64" as const, media_type: mime as "image/jpeg", data: b64 } };

      const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
      const read = async (effort: "low" | "medium", hint?: string) => {
        const resp = await anthropic.messages.create({
          model: MODEL,
          max_tokens: 3000,
          output_config: { effort, format: { type: "json_schema", schema: SCHEMA } },
          system: SYSTEM,
          messages: [{
            role: "user",
            content: [
              fileBlock,
              { type: "text", text: `Categorias da DRE disponíveis (id | categoria > subcategoria):\n${options || "(nenhuma)"}\n\nExtraia os campos do documento.${hint ? `\n\n${hint}` : ""}` },
            ],
          }],
        } as any);
        if (resp.stop_reason === "refusal") throw new Error("A leitura automática recusou o documento");
        const text = resp.content.find((b: any) => b.type === "text") as { text: string } | undefined;
        if (!text) throw new Error("Resposta vazia da leitura automática");
        return JSON.parse(text.text);
      };
      // Confere a linha pelos dígitos verificadores (mesma regra do banco).
      const check = async (line: string | null) => {
        if (!line) return null;
        const { data } = await admin.rpc("boleto_check", { p_line: line });
        return data as { valid: boolean; amount: number | null; due_date: string | null; error?: string } | null;
      };
      const problems = (x: any, parsed: any) => {
        const p: string[] = [];
        if (x.document_type === "outro" && !parsed?.valid) return p; // não é cobrança: nada a insistir
        if (!digits(x.digitable_line)) p.push("a linha digitável não foi lida");
        else if (!parsed?.valid) p.push(`a linha digitável lida não confere (${parsed?.error || "dígito verificador"})`);
        if (!(typeof x.amount === "number" && x.amount > 0) && parsed?.amount == null) p.push("faltou o valor");
        if (!asDate(x.due_date) && !parsed?.due_date) p.push("faltou o vencimento");
        return p;
      };

      let x = await read("low");
      let parsed = await check(digits(x.digitable_line));
      let issues = problems(x, parsed);
      const attempts: unknown[] = [{ effort: "low", issues }];
      if (issues.length) {
        // Segunda leitura, com mais esforço e dizendo o que falhou.
        const y = await read("medium",
          `Uma leitura anterior falhou: ${issues.join("; ")}. Releia com atenção. ` +
          "A linha digitável fica acima do código de barras (boleto) ou ao lado/abaixo dele (conta de consumo, 4 blocos de 12 dígitos); copie dígito por dígito.");
        const yParsed = await check(digits(y.digitable_line));
        const yIssues = problems(y, yParsed);
        attempts.push({ effort: "medium", issues: yIssues });
        if (yIssues.length < issues.length || (yParsed?.valid && !parsed?.valid)) { x = y; parsed = yParsed; issues = yIssues; }
      }
      patch.extraction = { ...x, model: MODEL, attempts };

      if (x.document_type === "outro" && !parsed?.valid) {
        patch.extraction_error = "O arquivo não parece ser um boleto nem uma conta a pagar";
      } else {
        const put = (col: string, val: unknown) => { if (val != null && (reread || bill[col] == null)) patch[col] = val; };
        const validSub = subs.some((s: any) => s.id === x.subcategory_id);
        // Linha inválida não é gravada (o banco recusaria); o Financeiro corrige na revisão.
        put("digitable_line", parsed?.valid ? digits(x.digitable_line) : null);
        put("amount", typeof x.amount === "number" && x.amount > 0 ? Math.round(x.amount * 100) / 100 : parsed?.amount ?? null);
        put("due_date", asDate(x.due_date) ?? parsed?.due_date ?? null);
        // Competência = emissão da NF; sem NF (conta de consumo), o vencimento.
        const issue = x.document_type === "conta_consumo" ? null : asDate(x.issue_date);
        put("issue_date", issue);
        put("competence_date", issue ?? asDate(x.due_date) ?? parsed?.due_date ?? null);
        put("invoice_number", typeof x.invoice_number === "string" && x.invoice_number.trim() ? x.invoice_number.trim().replace(/^(nfs?-?e?|n[º°o.])\s*[:.-]?\s*/i, "") : null);
        put("beneficiary_name", typeof x.beneficiary_name === "string" ? x.beneficiary_name.trim() : null);
        put("beneficiary_cnpj", digits(x.beneficiary_cnpj));
        put("description", typeof x.description === "string" ? x.description.trim() : null);
        put("subcategory_id", validSub ? x.subcategory_id : null);
        if (issues.length) patch.extraction_error = `Leitura incompleta: ${issues.join("; ")}`;
      }
    } catch (e) {
      patch.extraction_error = e instanceof Error ? e.message : String(e);
    }
    const { error: upErr } = await admin.from("bills").update(patch).eq("id", billId);
    if (upErr) return json({ error: upErr.message }, 500);
  }

  const { data: advanced, error: advErr } = await admin.rpc("bill_advance", { p_bill: billId });
  if (advErr) return json({ error: advErr.message }, 500);
  // Leitura falhou e o motor nem chegou a avaliar: deixa claro na fila.
  if (advanced?.status === "needs_review" || advanced?.status === "uploaded") {
    const { data: b } = await admin.from("bills").select("extraction_error, status_reason").eq("id", billId).single();
    if (b?.extraction_error && !String(b.status_reason || "").includes(b.extraction_error)) {
      await admin.from("bills").update({
        status: "needs_review",
        status_reason: [b.extraction_error, b.status_reason].filter(Boolean).join(" · "),
      }).eq("id", billId);
    }
  }
  const { data: out } = await admin.from("bills").select("*").eq("id", billId).single();
  return json({ ok: true, bill: out });
});

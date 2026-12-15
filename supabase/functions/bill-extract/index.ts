// bill-extract · leitura de boleto (PDF/imagem) com Claude Haiku e avanço do fluxo.
//
// POST { billId }
// Auth: JWT de quem pode ver o boleto (quem enviou ou quem tem Financeiro — a
// RLS de public.bills decide) ou a service_role (chamada pelo servidor MCP).
//
// 1. Lê o arquivo do bucket privado `bills` e pede ao Haiku os campos do boleto
//    (saída estruturada em JSON schema). Sem arquivo (só linha digitável), pula.
// 2. Grava o que foi lido em public.bills (sem sobrescrever o que já veio preenchido).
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
    "is_boleto", "digitable_line", "amount", "due_date", "issue_date", "competence_date",
    "beneficiary_name", "beneficiary_cnpj", "description", "subcategory_id", "observations",
  ],
  properties: {
    is_boleto: { type: "boolean", description: "O documento é um boleto/conta a pagar?" },
    digitable_line: { type: ["string", "null"], description: "Linha digitável só com dígitos (47 ou 48)" },
    amount: { type: ["number", "null"], description: "Valor do documento em reais" },
    due_date: { type: ["string", "null"], description: "Vencimento YYYY-MM-DD" },
    issue_date: { type: ["string", "null"], description: "Data do documento/emissão YYYY-MM-DD" },
    competence_date: { type: ["string", "null"], description: "Mês de referência/competência como YYYY-MM-01, se impresso" },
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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const asDate = (v: unknown) => (typeof v === "string" && DATE_RE.test(v) ? v : null);
const digits = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") || null : null);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "Unauthorized" }, 401);
  const { billId } = await req.json().catch(() => ({})) as { billId?: string };
  if (!billId) return json({ error: "billId obrigatório" }, 400);

  // Quem chama precisa enxergar o boleto (RLS) — service_role passa direto.
  if (!(token === SERVICE_KEY || jwtRole(token) === "service_role")) {
    const asUser = createClient(SUPABASE_URL, ANON_KEY, {
      auth: { persistSession: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: visible, error } = await asUser.from("bills").select("id").eq("id", billId).maybeSingle();
    if (error || !visible) return json({ error: "Boleto não encontrado ou sem permissão" }, 403);
  }

  const { data: bill, error: billErr } = await admin.from("bills").select("*").eq("id", billId).single();
  if (billErr || !bill) return json({ error: "Boleto não encontrado" }, 404);

  if (bill.status === "uploaded" && bill.file_path && !bill.extracted_at) {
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

      const { data: subs } = await admin
        .from("dre_subcategories")
        .select("id, name, autofeed, category:dre_categories(name, kind)")
        .eq("tenant_id", bill.tenant_id);
      const options = (subs || [])
        .filter((s: any) => !s.autofeed && s.category?.kind !== "revenue")
        .map((s: any) => `${s.id} | ${s.category?.name ?? ""} > ${s.name}`)
        .join("\n");

      const fileBlock = mime === "application/pdf"
        ? { type: "document" as const, source: { type: "base64" as const, media_type: "application/pdf" as const, data: b64 } }
        : { type: "image" as const, source: { type: "base64" as const, media_type: mime as "image/jpeg", data: b64 } };

      const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
      const resp = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 2000,
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system:
          "Você lê boletos e contas de consumo brasileiros para o contas a pagar de uma cozinha. " +
          "Extraia só o que está impresso; use null quando não estiver legível — nunca invente. " +
          "O BENEFICIÁRIO (cedente) é quem recebe o pagamento; o PAGADOR (sacado) é a própria empresa: não confunda os CNPJs. " +
          "A linha digitável fica acima do código de barras; devolva só os dígitos.",
        messages: [{
          role: "user",
          content: [
            fileBlock,
            { type: "text", text: `Categorias da DRE disponíveis (id | categoria > subcategoria):\n${options || "(nenhuma)"}\n\nExtraia os campos do boleto.` },
          ],
        }],
      } as any);
      if (resp.stop_reason === "refusal") throw new Error("A leitura automática recusou o documento");
      const text = resp.content.find((b: any) => b.type === "text") as { text: string } | undefined;
      if (!text) throw new Error("Resposta vazia da leitura automática");
      const x = JSON.parse(text.text);
      patch.extraction = { ...x, model: MODEL };

      if (!x.is_boleto) {
        patch.extraction_error = "O arquivo não parece ser um boleto";
      } else {
        const validSub = (subs || []).some((s: any) => s.id === x.subcategory_id && !s.autofeed);
        const fill = (col: string, val: unknown) => { if (bill[col] == null && val != null) patch[col] = val; };
        fill("digitable_line", digits(x.digitable_line));
        fill("amount", typeof x.amount === "number" && x.amount > 0 ? Math.round(x.amount * 100) / 100 : null);
        fill("due_date", asDate(x.due_date));
        fill("issue_date", asDate(x.issue_date));
        fill("competence_date", asDate(x.competence_date));
        fill("beneficiary_name", typeof x.beneficiary_name === "string" ? x.beneficiary_name.trim() : null);
        fill("beneficiary_cnpj", digits(x.beneficiary_cnpj));
        fill("description", typeof x.description === "string" ? x.description.trim() : null);
        fill("subcategory_id", validSub ? x.subcategory_id : null);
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

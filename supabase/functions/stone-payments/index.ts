// stone-payments · agendamento de boletos/contas pela Stone Banking API (Openbank).
//
// POST { action, ... }   (verify_jwt = false: a autenticação é feita aqui)
//   status        { tenantId }                     → integração configurada? conta vinculada? permissões
//   consent_link  { tenantId }                     → URL de consentimento da Stone (pessoa com Financeiro)
//   link_account  { tenantId, resourceId, session } → vincula a conta Stone autorizada à unidade
//   unlink        { tenantId }                     → desativa a conta Stone da unidade
//   schedule      { billId, date? }                → dry-run + cria o pagamento agendado (scheduled_to)
//   cancel        { billId }                       → cancela o pagamento agendado na Stone
//   sync          { billId } | { tenantId }        → relê o status na Stone e atualiza o boleto
//   sync_all      {}                               → idem para todas as unidades (só service_role/cron)
//
// Auth: JWT do usuário (permissões via public.bill_payment_access / RLS) ou
// exatamente a SUPABASE_SERVICE_ROLE_KEY (servidor MCP / cron). JWT nunca é
// aceito só pelo "role" decodificado.
//
// A Stone exige aprovação do dono da conta para toda saída criada por API
// (app Stone → "Aprovar transações"). Este código só cria/cancela/consulta.
//
// Credenciais (Edge Function Secrets) — sem elas tudo responde 501 "stone_not_configured":
//   STONE_CLIENT_ID     ClientID recebido no cadastro da aplicação na Stone
//   STONE_PRIVATE_KEY   chave privada RSA 4096 (PEM, PKCS#1 ou PKCS#8) cujo .pub foi enviado à Stone
//   STONE_ENV           sandbox (padrão) | production
//   STONE_REDIRECT_URI  URI de retorno do consentimento cadastrada na Stone (ex.: https://<site>/app/)
//   STONE_USER_AGENT    nome da aplicação no header User-Agent (padrão: CloudKitchen)
//
// Referência (docs.openbank.stone.com.br, cópia de set/2025):
//   token   POST {accounts}/protocol/openid-connect/token  (client_credentials + client_assertion RS256)
//   GET  /api/v1/accounts                POST /api/v1/dry_run/payments
//   GET  /api/v1/schedulings/calendar?operation_type=payment
//   POST /api/v1/payments  (x-stone-idempotency-key, scheduled_to yyyy-mm-dd) → 202
//   GET  /api/v1/payments/{id}           POST /api/v1/payments/{id}/cancel → 204

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const STONE_CLIENT_ID = Deno.env.get("STONE_CLIENT_ID") || "";
const STONE_PRIVATE_KEY = (Deno.env.get("STONE_PRIVATE_KEY") || "").replace(/\\n/g, "\n");
const STONE_ENV = (Deno.env.get("STONE_ENV") || "sandbox").toLowerCase() === "production" ? "production" : "sandbox";
const STONE_REDIRECT_URI = Deno.env.get("STONE_REDIRECT_URI") || "";
const STONE_USER_AGENT = Deno.env.get("STONE_USER_AGENT") || "CloudKitchen";
const CONFIGURED = !!(STONE_CLIENT_ID && STONE_PRIVATE_KEY);

const HOSTS = {
  sandbox: {
    api: "https://sandbox-api.openbank.stone.com.br",
    realm: "https://sandbox-accounts.openbank.stone.com.br/auth/realms/stone_bank",
    consent: "https://sandbox.conta.stone.com.br/consentimento",
  },
  production: {
    api: "https://api.openbank.stone.com.br",
    realm: "https://accounts.openbank.stone.com.br/auth/realms/stone_bank",
    consent: "https://conta.stone.com.br/consentimento",
  },
}[STONE_ENV];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "content-type": "application/json" } });
}

const todaySP = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const dateSP = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() - 3 * 3600 * 1000).toISOString().slice(0, 10) : null);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------
// JWT RS256 (WebCrypto). Aceita PEM PKCS#8 ("BEGIN PRIVATE KEY") ou PKCS#1
// ("BEGIN RSA PRIVATE KEY", saída do `openssl genrsa` antigo) — o PKCS#1 é
// embrulhado em PKCS#8, que é o único formato que o WebCrypto importa.
// ---------------------------------------------------------------------
const enc = new TextEncoder();
function b64urlBytes(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const b64urlJson = (o: unknown) => b64urlBytes(enc.encode(JSON.stringify(o)));

function concat(...parts: (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> {
  const arrs = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
function derLen(n: number): number[] {
  if (n < 128) return [n];
  const b: number[] = [];
  while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return [0x80 | b.length, ...b];
}
const der = (tag: number, content: Uint8Array) => concat([tag, ...derLen(content.length)], content);

export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const isPkcs1 = /BEGIN RSA PRIVATE KEY/.test(pem);
  const body = pem.replace(/-----(BEGIN|END)[^-]+-----/g, "").replace(/\s+/g, "");
  const raw = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  if (!isPkcs1) return raw;
  const rsaAlgId = Uint8Array.from([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  return der(0x30, concat([0x02, 0x01, 0x00], rsaAlgId, der(0x04, raw)));
}

let _key: CryptoKey | null = null;
async function signingKey(): Promise<CryptoKey> {
  if (_key) return _key;
  _key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(STONE_PRIVATE_KEY),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return _key;
}
export async function signJwt(payload: Record<string, unknown>, key?: CryptoKey): Promise<string> {
  const input = `${b64urlJson({ alg: "RS256", typ: "JWT" })}.${b64urlJson(payload)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key || await signingKey(), enc.encode(input));
  return `${input}.${b64urlBytes(new Uint8Array(sig))}`;
}

// ---------------------------------------------------------------------
// Cliente Stone
// ---------------------------------------------------------------------
let _token: { value: string; exp: number } | null = null;

async function accessToken(): Promise<string> {
  if (_token && _token.exp - 60 > Date.now() / 1000) return _token.value;
  const now = Math.floor(Date.now() / 1000);
  const assertion = await signJwt({
    exp: now + 600, nbf: now, iat: now, jti: crypto.randomUUID(),
    aud: HOSTS.realm, realm: "stone_bank",
    sub: STONE_CLIENT_ID, clientId: STONE_CLIENT_ID, iss: STONE_CLIENT_ID,
  });
  const res = await fetch(`${HOSTS.realm}/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": STONE_USER_AGENT },
    body: new URLSearchParams({
      client_id: STONE_CLIENT_ID,
      grant_type: "client_credentials",
      client_assertion: assertion,
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new HttpError(502, `Stone recusou a autenticação (${res.status}): ${body.error_description || body.error || "sem detalhe"}`);
  }
  _token = { value: body.access_token, exp: now + (Number(body.expires_in) || 900) };
  return _token.value;
}

function stoneErrorText(status: number, body: any): string {
  if (!body || typeof body !== "object") return `HTTP ${status}`;
  const type = typeof body.type === "string" ? body.type.replace(/^srn:error:/, "") : null;
  const errs = Array.isArray(body.errors)
    ? body.errors.map((e: any) => [Array.isArray(e.path) ? e.path.join(".") : null, e.error || e.message].filter(Boolean).join(" ")).join("; ")
    : null;
  return [`HTTP ${status}`, type, errs, body.message].filter(Boolean).join(" · ");
}

async function stone(method: string, path: string, opts: { body?: unknown; idempotencyKey?: string } = {}) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${await accessToken()}`,
    "user-agent": STONE_USER_AGENT,
    accept: "application/json",
  };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotencyKey) headers["x-stone-idempotency-key"] = opts.idempotencyKey;
  // 423 = mesma chave de idempotência ainda em processamento: tenta de novo.
  for (let i = 0; i < 3; i++) {
    const res = await fetch(HOSTS.api + path, {
      method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (res.status === 423 && i < 2) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { ok: res.ok, status: res.status, body };
  }
  throw new HttpError(502, "Stone ocupada (423)");
}

// ---------------------------------------------------------------------
// Sessão do consentimento: tenant.usuário.expiração.HMAC (sem tabela)
// ---------------------------------------------------------------------
async function hmacHex(text: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode("stone-consent:" + SERVICE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
  return Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function makeSession(tenantId: string, userId: string): Promise<string> {
  const base = `${tenantId}.${userId}.${Math.floor(Date.now() / 1000) + 3 * 3600}`;
  return `${base}.${(await hmacHex(base)).slice(0, 32)}`;
}
async function checkSession(session: string, tenantId: string, userId: string): Promise<boolean> {
  const p = String(session || "").split(".");
  if (p.length !== 4) return false;
  const [t, u, exp, sig] = p;
  if (t !== tenantId || u !== userId || Number(exp) < Date.now() / 1000) return false;
  return (await hmacHex(`${t}.${u}.${exp}`)).slice(0, 32) === sig;
}

// ---------------------------------------------------------------------
// Auth do chamador
// ---------------------------------------------------------------------
type Caller = { service: boolean; userId: string | null; db: SupabaseClient; admin: SupabaseClient };

async function authenticate(req: Request, admin: SupabaseClient): Promise<Caller> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "Unauthorized");
  if (token === SERVICE_KEY) return { service: true, userId: null, db: admin, admin };
  const { data: { user }, error } = await admin.auth.getUser(token);
  if (error || !user) throw new HttpError(401, "Unauthorized");
  const db = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  return { service: false, userId: user.id, db, admin };
}

async function access(c: Caller, tenantId: string): Promise<{ operate: boolean; manage: boolean }> {
  if (c.service) return { operate: true, manage: false };
  const { data, error } = await c.db.rpc("bill_payment_access", { p_tenant: tenantId });
  if (error) throw new HttpError(400, error.message);
  return { operate: !!data?.operate, manage: !!data?.manage };
}

async function requireAccess(c: Caller, tenantId: string, level: "operate" | "manage") {
  if (!tenantId || !UUID_RE.test(tenantId)) throw new HttpError(400, "tenantId inválido");
  const a = await access(c, tenantId);
  if (!a[level]) {
    throw new HttpError(403, level === "manage"
      ? "Só uma pessoa com acesso ao Financeiro vincula a conta Stone"
      : "Sem acesso ao Financeiro");
  }
}

function requireConfigured() {
  if (!CONFIGURED) {
    throw new HttpError(501, "Integração Stone ainda não configurada (faltam as credenciais da Stone).", { reason: "stone_not_configured" });
  }
}

// Boleto visível para o chamador (RLS) — devolve tenant/estado.
async function loadBill(c: Caller, billId: string) {
  if (!billId || !UUID_RE.test(billId)) throw new HttpError(400, "billId inválido");
  const { data, error } = await c.db.from("bills")
    .select("id, tenant_id, status, due_date, scheduled_for, payment_provider, payment_external_id, payment_status")
    .eq("id", billId).maybeSingle();
  if (error) throw new HttpError(400, error.message);
  if (!data) throw new HttpError(404, "Boleto não encontrado");
  return data;
}

async function record(c: Caller, billId: string, status: string | null, externalId: string | null, date: string | null, err: string | null) {
  const { data, error } = await c.admin.rpc("bill_payment_record", {
    p_bill: billId, p_provider_status: status, p_external_id: externalId, p_date: date, p_error: err,
  });
  if (error) throw new HttpError(400, error.message);
  return data;
}

// ---------------------------------------------------------------------
// Ações
// ---------------------------------------------------------------------
async function actStatus(c: Caller, tenantId: string) {
  if (!tenantId || !UUID_RE.test(tenantId)) throw new HttpError(400, "tenantId inválido");
  const a = await access(c, tenantId);
  const { data: acc } = await c.admin.from("bank_accounts")
    .select("id, label, external_id, updated_at").eq("tenant_id", tenantId).eq("provider", "stone")
    .eq("is_active", true).not("external_id", "is", null).order("updated_at", { ascending: false }).limit(1).maybeSingle();
  return {
    configured: CONFIGURED, env: STONE_ENV, consentReady: CONFIGURED && !!STONE_REDIRECT_URI,
    account: a.operate && acc ? { id: acc.id, label: acc.label } : null,
    access: a,
  };
}

async function actConsentLink(c: Caller, tenantId: string) {
  requireConfigured();
  if (c.service) throw new HttpError(403, "Consentimento é feito por uma pessoa no app");
  await requireAccess(c, tenantId, "manage");
  if (!STONE_REDIRECT_URI) throw new HttpError(501, "STONE_REDIRECT_URI não configurada", { reason: "stone_not_configured" });
  const now = Math.floor(Date.now() / 1000);
  const jwt = await signJwt({
    type: "consent", client_id: STONE_CLIENT_ID, iss: STONE_CLIENT_ID,
    redirect_uri: STONE_REDIRECT_URI,
    session_metadata: { ck_session: await makeSession(tenantId, c.userId!) },
    iat: now, nbf: now, exp: now + 3600, jti: crypto.randomUUID(),
    aud: "accounts-hubid@openbank.stone.com.br",
  });
  const url = `${HOSTS.consent}?${new URLSearchParams({ client_id: STONE_CLIENT_ID, type: "consent", jwt })}`;
  return { url };
}

async function actLinkAccount(c: Caller, tenantId: string, resourceId: string, session: string) {
  requireConfigured();
  if (c.service) throw new HttpError(403, "Vínculo é feito por uma pessoa no app");
  await requireAccess(c, tenantId, "manage");
  if (!resourceId) throw new HttpError(400, "resourceId obrigatório");
  if (!(await checkSession(session, tenantId, c.userId!))) {
    throw new HttpError(403, "Sessão do consentimento inválida ou expirada: gere o link de novo nesta unidade");
  }
  // A conta precisa estar entre as autorizadas para a aplicação.
  const r = await stone("GET", "/api/v1/accounts?paginate=false");
  if (!r.ok) throw new HttpError(502, `Stone: ${stoneErrorText(r.status, r.body)}`);
  const list: any[] = Array.isArray(r.body?.data) ? r.body.data : (Array.isArray(r.body) ? r.body : []);
  const acc = list.find((a) => a.id === resourceId);
  if (!acc) throw new HttpError(404, "Conta autorizada não encontrada na Stone");
  // A mesma conta não pode servir duas unidades.
  const { data: other } = await c.admin.from("bank_accounts").select("tenant_id")
    .eq("provider", "stone").eq("external_id", acc.id).neq("tenant_id", tenantId).eq("is_active", true).limit(1);
  if (other && other.length) throw new HttpError(409, "Esta conta Stone já está vinculada a outra unidade");

  const label = `Stone · ag ${acc.branch_code ?? "?"} · conta ${acc.account_code ?? "?"}${acc.owner_name ? ` · ${acc.owner_name}` : ""}`;
  await c.admin.from("bank_accounts").update({ is_active: false })
    .eq("tenant_id", tenantId).eq("provider", "stone").neq("external_id", acc.id);
  const { data, error } = await c.admin.from("bank_accounts")
    .upsert({ tenant_id: tenantId, provider: "stone", external_id: acc.id, label, is_active: true },
      { onConflict: "tenant_id,provider,external_id" })
    .select("id, label").single();
  if (error) throw new HttpError(400, error.message);
  return { account: data };
}

async function actUnlink(c: Caller, tenantId: string) {
  if (c.service) throw new HttpError(403, "Desvincular é feito por uma pessoa no app");
  await requireAccess(c, tenantId, "manage");
  const { error } = await c.admin.from("bank_accounts").update({ is_active: false })
    .eq("tenant_id", tenantId).eq("provider", "stone");
  if (error) throw new HttpError(400, error.message);
  return { ok: true };
}

// Data efetiva do agendamento a partir do calendário da Stone.
// null = executa assim que aprovado (data pedida já passou do próximo dia disponível).
async function resolveScheduleDate(wanted: string): Promise<string | null> {
  const r = await stone("GET", `/api/v1/schedulings/calendar?operation_type=payment&start=${todaySP()}`);
  if (!r.ok) throw new HttpError(502, `Stone (calendário): ${stoneErrorText(r.status, r.body)}`);
  const next: string | undefined = r.body?.next_available_execution_date;
  const limit: string | undefined = r.body?.execution_limit_date;
  const closed = new Set<string>((r.body?.non_business_days || []).map((d: any) => d.date));
  if (next && wanted < next) return null;
  let d = wanted;
  for (let i = 0; i < 15 && closed.has(d); i++) {
    const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + 1); d = x.toISOString().slice(0, 10);
  }
  if (limit && d > limit) throw new HttpError(422, `Data além do limite de agendamento da Stone (${limit})`);
  return d;
}

async function actSchedule(c: Caller, billId: string, date?: string) {
  requireConfigured();
  if (date != null && date !== "" && !DATE_RE.test(String(date))) throw new HttpError(400, "date deve ser YYYY-MM-DD");
  if (!c.service) {
    const bill = await loadBill(c, billId);
    await requireAccess(c, bill.tenant_id, "operate");
  }
  // Confere estado/fornecedor/conta e incrementa a tentativa (chave de idempotência).
  const { data: p, error } = await c.db.rpc("bill_payment_begin", { p_bill: billId, p_provider: "stone" });
  if (error) throw new HttpError(400, error.message);

  try {
    const wanted = String(date || p.due_date || todaySP());
    const scheduledTo = await resolveScheduleDate(wanted < todaySP() ? todaySP() : wanted);
    const reqBody: Record<string, unknown> = { account_id: p.account_id, barcode: p.barcode };
    if (scheduledTo) reqBody.scheduled_to = scheduledTo;

    // Simulação: documento pagável, não está em processamento e o beneficiário
    // bate com o CNPJ do fornecedor aprovado (proteção contra boleto adulterado).
    const dry = await stone("POST", "/api/v1/dry_run/payments", { body: reqBody, idempotencyKey: `ck-dry-${billId}-${p.attempt}` });
    if (!dry.ok) throw new HttpError(422, `Simulação recusada pela Stone: ${stoneErrorText(dry.status, dry.body)}`);
    const det = dry.body?.details || {};
    if (dry.body?.["payment_being_processed?"] === true || dry.body?.payment_being_processed === true) {
      throw new HttpError(409, "A Stone já está processando um pagamento deste boleto");
    }
    if (det.status === "paid") throw new HttpError(409, "Este boleto já consta como pago na instituição emissora");
    if (det.status === "unpayable") throw new HttpError(422, `Boleto impagável na instituição emissora${det.unpayable_reason_code != null ? ` (código ${det.unpayable_reason_code})` : ""}`);
    const recip = String(det.recipient_cpf_cnpj || "").replace(/\D/g, "");
    // Em sandbox a Stone gera beneficiário aleatório: a conferência só vale em produção.
    if (STONE_ENV === "production" && recip && recip !== p.supplier_cnpj) {
      throw new HttpError(422, `Beneficiário na Stone (${recip}) difere do CNPJ do fornecedor aprovado (${p.supplier_cnpj}). Pagamento não criado.`);
    }

    const res = await stone("POST", "/api/v1/payments", { body: reqBody, idempotencyKey: `ck-bill-${billId}-${p.attempt}` });
    if (!res.ok || !res.body?.id) throw new HttpError(422, `Stone recusou o pagamento: ${stoneErrorText(res.status, res.body)}`);
    const pay = res.body;
    const bill = await record(c, billId, pay.status || "CREATED", pay.id, pay.scheduled_to || scheduledTo || todaySP(), null);
    const value = typeof det.value === "number" ? det.value : null;
    return {
      bill, payment: { id: pay.id, status: pay.status, scheduled_to: pay.scheduled_to ?? scheduledTo },
      amount_to_pay: value != null ? value / 100 : null,
      amount_differs: value != null && value !== Number(p.amount_cents),
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await record(c, billId, null, null, null, msg).catch(() => {});
    throw e;
  }
}

async function syncOne(c: Caller, bill: { id: string; payment_external_id: string | null }) {
  if (!bill.payment_external_id) return { id: bill.id, skipped: true };
  const r = await stone("GET", `/api/v1/payments/${encodeURIComponent(bill.payment_external_id)}`);
  if (!r.ok) {
    await record(c, bill.id, null, null, null, `Consulta na Stone: ${stoneErrorText(r.status, r.body)}`).catch(() => {});
    return { id: bill.id, error: stoneErrorText(r.status, r.body) };
  }
  const p = r.body;
  const date = p.status === "FINISHED" ? dateSP(p.finished_at) : (p.scheduled_to || null);
  const err = p.failure_reason_description || (p.failure_reason_code != null ? `código ${p.failure_reason_code}` : null);
  const row = await record(c, bill.id, p.status, p.id, date, err);
  return { id: bill.id, payment_status: p.status, status: row?.status };
}

async function actSync(c: Caller, billId?: string, tenantId?: string) {
  requireConfigured();
  let bills: any[] = [];
  if (billId) {
    const b = await loadBill(c, billId);
    await requireAccess(c, b.tenant_id, "operate");
    if (b.payment_provider !== "stone") throw new HttpError(400, "Boleto não foi agendado pela Stone");
    bills = [b];
  } else {
    await requireAccess(c, String(tenantId || ""), "operate");
    const { data, error } = await c.admin.from("bills").select("id, payment_external_id")
      .eq("tenant_id", tenantId).eq("status", "scheduled").eq("payment_provider", "stone")
      .not("payment_external_id", "is", null).limit(200);
    if (error) throw new HttpError(400, error.message);
    bills = data || [];
  }
  const results = [];
  for (const b of bills) results.push(await syncOne(c, b));
  return { synced: results.length, results };
}

async function actSyncAll(c: Caller) {
  requireConfigured();
  if (!c.service) throw new HttpError(403, "Só o agendador do servidor sincroniza todas as unidades");
  const { data, error } = await c.admin.from("bills").select("id, payment_external_id")
    .eq("status", "scheduled").eq("payment_provider", "stone").not("payment_external_id", "is", null).limit(1000);
  if (error) throw new HttpError(400, error.message);
  const results = [];
  for (const b of data || []) results.push(await syncOne(c, b));
  return { synced: results.length, results };
}

async function actCancel(c: Caller, billId: string) {
  requireConfigured();
  const b = await loadBill(c, billId);
  await requireAccess(c, b.tenant_id, "operate");
  if (b.status !== "scheduled" || b.payment_provider !== "stone" || !b.payment_external_id) {
    throw new HttpError(400, "Boleto não tem pagamento agendado na Stone");
  }
  const r = await stone("POST", `/api/v1/payments/${encodeURIComponent(b.payment_external_id)}/cancel`);
  if (!r.ok) {
    // Ex.: já executado ou ainda aguardando aprovação (recuse no app). Relê o status real.
    const after = await syncOne(c, b).catch(() => null);
    throw new HttpError(422, `Stone não cancelou: ${stoneErrorText(r.status, r.body)}. Se o pagamento ainda aguarda aprovação, recuse-o no app da Stone.`, { sync: after });
  }
  return await syncOne(c, b);
}

// ---------------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    const c = await authenticate(req, admin);
    const body = await req.json().catch(() => ({}));
    const { action } = body || {};
    switch (action) {
      case "status":       return json(await actStatus(c, body.tenantId));
      case "consent_link": return json(await actConsentLink(c, body.tenantId));
      case "link_account": return json(await actLinkAccount(c, body.tenantId, body.resourceId, body.session));
      case "unlink":       return json(await actUnlink(c, body.tenantId));
      case "schedule":     return json(await actSchedule(c, body.billId, body.date));
      case "cancel":       return json(await actCancel(c, body.billId));
      case "sync":         return json(await actSync(c, body.billId, body.tenantId));
      case "sync_all":     return json(await actSyncAll(c));
      default:             return json({ error: `Ação desconhecida: ${action}` }, 400);
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

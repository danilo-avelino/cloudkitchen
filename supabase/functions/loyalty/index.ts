// loyalty · Cartão Fidelidade (página do cliente + resgate no caixa).
//
// POST { action, ... }   (verify_jwt = false: a autenticação é feita aqui)
//   Cliente (public/fidelidade.html) — prova de presença é o toque na plaquinha:
//     tap   { t, u?, c?, m?, device? }                          → marca o ponto ou pede cadastro
//     join  { t, u?, c?, m?, phone, name?, consent? }           → entra pelo telefone e marca o ponto; telefone
//                                                                 novo sem `name` → need_name. Devolve `device`
//     card  { device }                                          → só mostra o cartão
//   Caixa (JWT do usuário, módulo 'loyalty'):
//     lookup { programId, code? | phone? }                      → confere o prêmio e o nome do cliente
//     redeem { programId, rewardId }                            → dá baixa
//
// t = id da plaquinha; u/c/m = UID, contador e assinatura da NTAG 424 DNA (sun.ts).

import { createClient } from "npm:@supabase/supabase-js@2";
import { sunMac } from "./sun.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "content-type": "application/json" } });

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_RE = /^[0-9a-f]{64}$/;
const CODE_RE = /^[A-HJKMNP-Z][2-9][A-HJKMNP-Z][2-9]$/;

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// DDD + número (10 ou 11 dígitos), aceitando +55 na frente.
function parsePhone(v: unknown) {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  if (!/^[1-9]\d{9,10}$/.test(d)) throw new HttpError(400, "Telefone inválido. Informe DDD e número.");
  return d;
}

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(name, args);
  if (error) { console.error(name, error); throw new HttpError(500, "Erro interno. Tente de novo."); }
  return data;
}

// Confere a plaquinha. Devolve o contador do toque (null na tag de teste).
async function verifyTag(b: Record<string, unknown>): Promise<{ tag: string; counter: number | null }> {
  const t = String(b.t ?? "");
  if (!UUID_RE.test(t)) throw new HttpError(400, "Plaquinha inválida.");
  const { data: tag, error } = await admin.from("loyalty_tags").select("id, mode, uid, sdm_key").eq("id", t).maybeSingle();
  if (error) { console.error("loyalty_tags", error); throw new HttpError(500, "Erro interno. Tente de novo."); }
  if (!tag) throw new HttpError(404, "Plaquinha não encontrada.");
  if (tag.mode === "open") return { tag: tag.id, counter: null };

  const u = String(b.u ?? "").toUpperCase(), c = String(b.c ?? "").toUpperCase(), m = String(b.m ?? "").toUpperCase();
  if (u !== tag.uid || !/^[0-9A-F]{6}$/.test(c) || !/^[0-9A-F]{16}$/.test(m) || (await sunMac(tag.sdm_key, u, c)) !== m) {
    throw new HttpError(403, "Link inválido. Encoste o celular na plaquinha de novo.");
  }
  return { tag: tag.id, counter: parseInt(c, 16) };
}

// Usuário do app com o módulo no programa: a RLS de loyalty_programs decide.
async function requireStaff(req: Request, programId: unknown) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Faça login.");
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user) throw new HttpError(401, "Sessão expirada. Entre de novo.");
  if (!UUID_RE.test(String(programId ?? ""))) throw new HttpError(400, "Programa inválido.");
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data } = await asUser.from("loyalty_programs").select("id").eq("id", programId).maybeSingle();
  if (!data) throw new HttpError(403, "Sem acesso ao Cartão Fidelidade desta unidade.");
  return { actor: user.id, program: data.id };
}

async function handle(req: Request, b: Record<string, unknown>) {
  const device = DEVICE_RE.test(String(b.device ?? "")) ? String(b.device) : null;
  switch (b.action) {
    case "tap": {
      const { tag, counter } = await verifyTag(b);
      return rpc("loyalty_tap", { p_tag: tag, p_counter: counter, p_device_hash: device ? await sha256(device) : "" });
    }
    case "join": {
      const name = String(b.name ?? "").trim().replace(/\s+/g, " ");
      if (name && (name.length < 2 || name.length > 80)) throw new HttpError(400, "Informe seu nome.");
      const phone = parsePhone(b.phone);
      if (name && b.consent !== true) throw new HttpError(400, "É preciso aceitar o uso dos dados para participar.");
      const { tag, counter } = await verifyTag(b);
      const fresh = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, "0")).join("");
      const out = await rpc("loyalty_join", {
        p_tag: tag, p_counter: counter, p_name: name || null, p_phone: phone,
        p_marketing: b.marketing === true, p_device_hash: await sha256(fresh),
      });
      return out.card ? { ...out, device: fresh } : out;
    }
    case "card":
      if (!device) return { status: "unknown" };
      return rpc("loyalty_card_by_device", { p_device_hash: await sha256(device) });
    case "lookup": {
      const { actor, program } = await requireStaff(req, b.programId);
      const code = b.code ? String(b.code).toUpperCase().replace(/[^A-Z0-9]/g, "") : null;
      if (code && !CODE_RE.test(code)) throw new HttpError(400, "Código inválido. O formato é letra, número, letra, número (ex.: K7M4).");
      return rpc("loyalty_lookup", { p_program: program, p_actor: actor, p_code: code, p_phone: code ? null : parsePhone(b.phone) });
    }
    case "redeem": {
      const { actor, program } = await requireStaff(req, b.programId);
      if (!UUID_RE.test(String(b.rewardId ?? ""))) throw new HttpError(400, "Prêmio inválido.");
      return rpc("loyalty_redeem", { p_program: program, p_actor: actor, p_reward: b.rewardId });
    }
    default:
      throw new HttpError(400, "Ação desconhecida.");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    return json(await handle(req, body && typeof body === "object" ? body : {}));
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Erro interno. Tente de novo." }, 500);
  }
});

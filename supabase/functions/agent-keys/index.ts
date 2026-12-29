// agent-keys · cria e revoga chaves de API de agentes de IA.
//
// Qualquer membro, só para si mesmo (chave pessoal, roda como o próprio login):
// POST { action: "connect", tenantId }     → troca a chave pessoal; devolve a nova em texto UMA única vez.
// POST { action: "disconnect", tenantId }  → revoga a chave pessoal.
//
// Só owner/admin da unidade:
// POST { action: "create", tenantId, name, access: { stock?: "read"|"entries"|"write", revenue?|finance?|boletos?: "read"|"write" } }
//   → cria usuário-bot (auth.users) + tenant_members (role manager, modules) +
//     agent_api_keys (hash SHA-256). Devolve a chave em texto UMA única vez.
// POST { action: "revoke", tenantId, keyId }
//   → marca revoked_at; em chave de agente, também remove o bot de tenant_members e bane o usuário-bot.
//
// A listagem é feita pelo front direto na tabela (RLS: owner/admin veem todas; cada login vê a sua).

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Níveis aceitos em cada módulo (aplicados pela edge function `mcp`).
const AGENT_LEVELS: Record<string, string[]> = {
  stock: ["read", "entries", "write"], revenue: ["read", "write"], finance: ["read", "write"], boletos: ["read", "write"],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

function base64url(bytes: Uint8Array): string {
  let s = "";
  bytes.forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function newApiKey() {
  const rand = new Uint8Array(32);
  crypto.getRandomValues(rand);
  const apiKey = "ck_" + base64url(rand);
  return { apiKey, keyHash: await sha256Hex(apiKey), keyPrefix: apiKey.slice(0, 10) };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    if (!token) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    const { data: { user }, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !user) return json({ error: "Unauthorized" }, 401);

    const body = await req.json();
    const { action, tenantId } = body || {};
    if (!tenantId || !action) return json({ error: "action e tenantId são obrigatórios" }, 400);

    const { data: member } = await admin.from("tenant_members")
      .select("role").eq("tenant_id", tenantId).eq("user_id", user.id).maybeSingle();
    if (!member) return json({ error: "Forbidden" }, 403);

    // Chave pessoal: o alvo é sempre o usuário do token, nunca um id vindo do corpo.
    if (action === "connect" || action === "disconnect") {
      const { error: offErr } = await admin.from("agent_api_keys")
        .update({ revoked_at: new Date().toISOString() })
        .eq("tenant_id", tenantId).eq("user_id", user.id).is("revoked_at", null);
      if (offErr) return json({ error: offErr.message }, 500);
      if (action === "disconnect") return json({ ok: true });

      const { data: profile } = await admin.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
      const { apiKey, keyHash, keyPrefix } = await newApiKey();
      const { data: row, error: keyErr } = await admin.from("agent_api_keys").insert({
        tenant_id: tenantId, user_id: user.id, name: profile?.full_name || user.email,
        key_prefix: keyPrefix, key_hash: keyHash, created_by: user.id,
      }).select("id, name, key_prefix, created_at, last_used_at").single();
      if (keyErr) return json({ error: keyErr.message }, 500);
      return json({ key: apiKey, record: row }, 201);
    }

    if (!["owner", "admin"].includes(member.role)) return json({ error: "Forbidden" }, 403);

    if (action === "create") {
      const name = String(body.name || "").trim();
      const access: Record<string, string> = {};
      for (const [m, level] of Object.entries(body.access || {})) {
        if (!AGENT_LEVELS[m]?.includes(level as string)) return json({ error: `Acesso inválido: ${m} = ${level}` }, 400);
        access[m] = level as string;
      }
      const modules = Object.keys(access);
      if (!name) return json({ error: "Informe um nome para o agente" }, 400);
      if (modules.length === 0) return json({ error: "Selecione ao menos um módulo" }, 400);

      const { apiKey, keyHash, keyPrefix } = await newApiKey();

      // Usuário-bot: e-mail sintético, senha aleatória descartada (nunca loga por senha).
      const pwd = new Uint8Array(24);
      crypto.getRandomValues(pwd);
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: `agent-${crypto.randomUUID()}@agents.cloudkitchen.invalid`,
        password: base64url(pwd),
        email_confirm: true,
        user_metadata: { full_name: `Agente · ${name}`, is_agent: true, tenantId },
      });
      if (createErr || !created?.user) return json({ error: createErr?.message || "Falha ao criar usuário do agente" }, 500);
      const botId = created.user.id;

      const { error: memErr } = await admin.from("tenant_members").insert({
        tenant_id: tenantId, user_id: botId, role: "manager", ops: [],
        modules: ["dashboard", ...modules], invited_by: user.id,
      });
      if (memErr) {
        await admin.auth.admin.deleteUser(botId);
        return json({ error: memErr.message }, 500);
      }

      const { data: row, error: keyErr } = await admin.from("agent_api_keys").insert({
        tenant_id: tenantId, bot_user_id: botId, name, key_prefix: keyPrefix,
        key_hash: keyHash, modules, access, created_by: user.id,
      }).select("id, name, key_prefix, modules, access, created_at").single();
      if (keyErr) {
        await admin.from("tenant_members").delete().eq("tenant_id", tenantId).eq("user_id", botId);
        await admin.auth.admin.deleteUser(botId);
        return json({ error: keyErr.message }, 500);
      }

      return json({ key: apiKey, record: row }, 201);
    }

    if (action === "revoke") {
      const { keyId } = body;
      if (!keyId) return json({ error: "keyId obrigatório" }, 400);
      const { data: key } = await admin.from("agent_api_keys")
        .select("id, bot_user_id, revoked_at").eq("id", keyId).eq("tenant_id", tenantId).maybeSingle();
      if (!key) return json({ error: "Chave não encontrada" }, 404);
      if (!key.revoked_at) {
        const { error: upErr } = await admin.from("agent_api_keys")
          .update({ revoked_at: new Date().toISOString() }).eq("id", keyId);
        if (upErr) return json({ error: upErr.message }, 500);
      }
      // Chave pessoal: a pessoa continua na unidade, só o agente dela é desligado.
      if (!key.bot_user_id) return json({ ok: true });
      // Sem membership a RLS nega tudo mesmo que a chave vaze; o ban fecha qualquer outra via.
      await admin.from("tenant_members").delete().eq("tenant_id", tenantId).eq("user_id", key.bot_user_id);
      await admin.auth.admin.updateUserById(key.bot_user_id, { ban_duration: "876000h" });
      return json({ ok: true });
    }

    return json({ error: `Ação desconhecida: ${action}` }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});

// request-printer · programa do Windows que imprime as requisições e os pedidos de distribuição sozinho (windows/impressao-requisicoes).
//
// Navegador, com o login do sistema:
// POST { action: "authorize", tenantId, challenge, device }  → { code }
//   O navegador leva o código ao programa em http://127.0.0.1:<porta>. Só o computador que tem o segredo
//   (SHA-256 = challenge) E recebeu o código consegue usar: um link mandado por outra pessoa não libera nada.
//
// Programa, com o cabeçalho x-printer-key: <segredo>.<código>:
// POST { action: "poll", printed: [ids] }  → marca as impressas e devolve { unit, user, tickets: [{ id, title, lines }] }
// POST { action: "disconnect" }
//   401 = computador desconectado (saiu, outro assumiu, ou a pessoa perdeu o acesso). Falha do banco é 500, nunca 401.
//
// Só mexe em printed_at: separar e entregar continuam manuais.
// Deploy com verify_jwt = false (o programa não tem JWT; o "authorize" confere o JWT aqui dentro).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { productionTicket, requestTicket, supplyTicket } from "./cupom.js";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CODE_TTL = 10 * 60000; // o programa usa o código na hora; depois disso ele morre
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (s: string) => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

// Erro do banco vira exceção (500).
async function q(query: PromiseLike<{ data: any; error: any }>) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// Quem imprime é quem separa: precisa de Requisições e Estoque (espelha app.can_access_module).
const ROLES_WITH_BOTH = ["manager", "kitchen", "stock"]; // padrão de app.role_default_modules
async function getMember(tenantId: string, userId: string) {
  const m = await q(admin.from("tenant_members").select("role, modules, tenant:tenants(name)").eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle());
  if (!m) return null;
  const ok = ["owner", "admin"].includes(m.role)
    || (m.modules?.length ? ["requests", "stock"].every((x) => m.modules.includes(x)) : ROLES_WITH_BOTH.includes(m.role));
  return ok ? { unit: m.tenant?.name as string } : null;
}

async function authorize(req: Request, body: any) {
  const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
  const { data: { user } } = token ? await admin.auth.getUser(token) : { data: { user: null } };
  if (!user) return json({ error: "Entre de novo no sistema" }, 401);
  const { tenantId, challenge } = body;
  if (!UUID.test(tenantId || "") || !HEX64.test(challenge || "")) return json({ error: "Pedido inválido. Abra o navegador pelo programa." }, 400);
  if (!await getMember(tenantId, user.id)) return json({ error: "Este login não tem Requisições e Estoque nesta unidade" }, 403);

  const profile = await q(admin.from("profiles").select("full_name").eq("id", user.id).maybeSingle());
  const code = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await q(admin.from("request_printers").delete().eq("tenant_id", tenantId).is("activated_at", null)); // tentativas que não terminaram
  await q(admin.from("request_printers").insert({
    tenant_id: tenantId, user_id: user.id, user_name: profile?.full_name || user.email,
    device_name: String(body.device || "").slice(0, 60) || null, challenge, code_hash: await sha256Hex(code),
  }));
  return json({ code });
}

async function poll(dev: any, unit: string, printed: unknown) {
  const tenant = dev.tenant_id;
  const ids = (Array.isArray(printed) ? printed : []).filter((x) => typeof x === "string" && UUID.test(x)).slice(0, 200);
  if (ids.length) {
    const stamp = { printed_at: new Date().toISOString() };
    await Promise.all([
      ...["kitchen_requests", "production_orders"].map((t) =>
        q(admin.from(t).update(stamp).eq("tenant_id", tenant).in("id", ids).is("printed_at", null))),
      // Só pendente: depois que a central começa a separar, o banco recusa qualquer alteração no pedido.
      q(admin.from("supply_requests").update(stamp).eq("supplier_tenant_id", tenant).eq("status", "pending").in("id", ids).is("printed_at", null)),
    ]);
  }
  const [reqRows, prodRows, supplyRows] = await Promise.all([
    q(admin.from("kitchen_requests")
      .select("id, requested_by, requested_by_name, requested_at, notes, operation_id, is_shared, splits, items:kitchen_request_items(display_name, qty, unit, line_cost, sort_order)")
      .eq("tenant_id", tenant).eq("status", "pending").is("printed_at", null).order("requested_at").limit(20)),
    q(admin.from("production_orders")
      .select("id, code, notes, created_at, team:production_teams(name), inputs:production_order_inputs(display_name, qty, unit, sort_order, item:stock_items(unit_cost))")
      .eq("tenant_id", tenant).eq("status", "draft").is("separated_at", null).is("printed_at", null).order("created_at").limit(20)),
    // Pedidos das unidades, na central.
    q(admin.from("supply_requests")
      .select("id, code, requester_name, requested_at, updated_at, delivery_date, notes, is_auto, items:supply_request_items(display_name, qty, unit, sort_order, item:stock_items(name, unit_cost))")
      .eq("supplier_tenant_id", tenant).eq("status", "pending").is("printed_at", null).order("requested_at").limit(20)),
  ]);
  // O cabeçalho é gravado antes dos itens: sem itens, ainda está sendo criada (ou editada). Sai na próxima.
  const reqs = reqRows.filter((r: any) => r.items.length), prods = prodRows.filter((r: any) => r.inputs.length), supplies = supplyRows.filter((r: any) => r.items.length);

  let ops: any[] = [], names: Record<string, string> = {};
  if (reqs.length) {
    const users = [...new Set(reqs.map((r: any) => r.requested_by).filter(Boolean))];
    const [o, p] = await Promise.all([
      q(admin.from("operations").select("id, slug, name, short_label").eq("tenant_id", tenant)),
      q(admin.from("profiles").select("id, full_name").in("id", users)),
    ]);
    ops = o;
    names = Object.fromEntries(p.map((x: any) => [x.id, x.full_name]));
  }
  return json({
    unit, user: dev.user_name,
    tickets: [
      ...reqs.map((r: any) => requestTicket(r, { unit, ops, userName: names[r.requested_by] })),
      ...prods.map((r: any) => productionTicket(r, { unit })),
      ...supplies.map((r: any) => supplyTicket(r, { unit })),
    ],
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json().catch(() => null);
    if (body?.action === "authorize") return await authorize(req, body);

    const [secret, code] = (req.headers.get("x-printer-key") || "").split(".");
    if (!HEX64.test(secret || "") || !HEX64.test(code || "")) return json({ error: "Desconectado" }, 401);
    const dev = await q(admin.from("request_printers").select("id, tenant_id, user_id, user_name, created_at, activated_at")
      .eq("challenge", await sha256Hex(secret)).eq("code_hash", await sha256Hex(code)).maybeSingle());
    if (!dev || (!dev.activated_at && Date.now() - Date.parse(dev.created_at) > CODE_TTL)) return json({ error: "Desconectado" }, 401);

    if (body?.action === "disconnect") {
      await q(admin.from("request_printers").delete().eq("id", dev.id));
      return json({ ok: true });
    }
    if (body?.action !== "poll") return json({ error: "Ação desconhecida" }, 400);

    const member = await getMember(dev.tenant_id, dev.user_id);
    if (!member) return json({ error: "Desconectado" }, 401);
    if (!dev.activated_at) {
      await q(admin.from("request_printers").delete().eq("tenant_id", dev.tenant_id).neq("id", dev.id)); // este assume a impressão
      await q(admin.from("request_printers").update({ activated_at: new Date().toISOString() }).eq("id", dev.id));
    }
    return await poll(dev, member.unit, body.printed);
  } catch (e) {
    console.error(e);
    return json({ error: "Falha no servidor" }, 500);
  }
});

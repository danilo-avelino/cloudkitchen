// pdv · PDV de mesas (caixa, garçom e cliente).
//
// POST { action, ... }   (verify_jwt = false: a autenticação é feita aqui)
//   Cliente (public/mesa.html) — t = código do QR da mesa:
//     table.state { t, menu? } · table.order { t, key, items, guest? } · table.call { t } · table.bill { t, split? }
//   Cardápio digital (public/cardapio.html) — u = nome do link; tabs = pedidos feitos neste celular:
//     online.state { u, menu?, tabs? } · online.join { u, name, phone } · online.order { u, key, name, phone, kind, items }
//   Garçom (public/garcom.html) — link da unidade + PIN; depois `session`:
//     waiter.names { link } · waiter.login { link, waiter, pin } → { session }
//     waiter.state { session, menu? } · waiter.<ação de atendimento>
//   Caixa (JWT do usuário com o módulo 'pdv' na unidade `tenant`):
//     staff.<ação de atendimento> e staff.<ação de caixa>
//   split = conta separada por pessoa (true) ou junta (false): em table.bill, waiter.request_bill e staff.request_bill.
//   notes (opcional) = observação do pedido inteiro: em waiter.order e staff.order.
//   order_notes { order, notes, items: [{ id, notes }] } muda as observações até a cozinha marcar pronto.
//   guest (opcional) = nome da pessoa da mesa: em waiter.order, staff.order (quem pediu) e staff.pay (por quem se pagou).
//
// As regras ficam no banco (funções pdv_*, só service_role). Erro P0001 = mensagem para o usuário.

import { createClient } from "npm:@supabase/supabase-js@2";
import { NEEMO_CANCELLED, NEEMO_CONFIRMED, NEEMO_NEW, NeemoError, neemoCall, neemoList, neemoOrder, neemoSet, neemoSteps, neemoTarget, neemoTime } from "./neemo.js";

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

type Body = Record<string, unknown>;
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(v: unknown, what: string) {
  if (!UUID_RE.test(String(v ?? ""))) throw new HttpError(400, `${what}.`);
  return String(v);
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e9 ? v : null);
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
const text = (v: unknown) => (v == null ? null : String(v).slice(0, 200));

function items(v: unknown) {
  if (!Array.isArray(v) || v.length < 1 || v.length > 60) throw new HttpError(400, "Escolha pelo menos um item.");
  return v.map((i) => {
    if (!Number.isInteger(i?.qty)) throw new HttpError(400, "Quantidade inválida.");
    // Regras e preço dos complementos são conferidos no banco (app.pdv_pick).
    const picks = Array.isArray(i.options) ? i.options : [];
    if (picks.length > 100) throw new HttpError(400, "Complementos demais.");
    const options = picks.map((o: Body) => ({ id: String(o?.id ?? "").slice(0, 40), qty: Number.isInteger(o?.qty) ? o.qty : 0 }));
    return { id: uuid(i?.id, "Item inválido"), qty: i.qty, notes: text(i.notes), options };
  });
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function rpc(name: string, args: Body) {
  const { data, error } = await admin.rpc(name, args);
  if (error) {
    if (error.code === "P0001") throw new HttpError(409, error.message);
    console.error(name, error);
    throw new HttpError(500, "Erro interno. Tente de novo.");
  }
  return data ?? { ok: true };
}

// Dados do login dentro do token. Só valem depois que o banco aceitou o token (requireStaff).
function claims(token: string) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  } catch { return null; }
}

// Usuário do app com o módulo na unidade: a RLS de pdv_settings decide. A mesma consulta confere a
// assinatura e a validade do token (o banco recusa com 401), então não precisa de outra ida ao login.
async function requireStaff(req: Request, b: Body) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Faça login.");
  const tenant = uuid(b.tenant, "Unidade inválida");
  const asUser = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data, error, status } = await asUser.from("pdv_settings").select("tenant_id").eq("tenant_id", tenant).maybeSingle();
  if (status === 401) throw new HttpError(401, "Sessão expirada. Entre de novo.");
  if (error) { console.error("requireStaff", error); throw new HttpError(500, "Erro interno. Tente de novo."); }
  if (!data) throw new HttpError(403, "Sem acesso ao PDV desta unidade.");
  const user = claims(token);
  if (!UUID_RE.test(user?.sub ?? "")) throw new HttpError(401, "Sessão expirada. Entre de novo.");
  return { tenant, actor: user.sub as string, by: String(user.user_metadata?.full_name || user.user_metadata?.name || "Caixa").slice(0, 60) };
}

// Taxa, desconto e fechar sem cobrar: só dono, administrador ou superadmin.
async function requireAdmin(tenant: string, actor: string) {
  const [m, p] = await Promise.all([
    admin.from("tenant_members").select("role").eq("tenant_id", tenant).eq("user_id", actor).maybeSingle(),
    admin.from("profiles").select("is_superadmin").eq("id", actor).maybeSingle(),
  ]);
  if (["owner", "admin"].includes(m.data?.role) || p.data?.is_superadmin === true) return;
  throw new HttpError(403, "Só um administrador pode fazer isso.");
}

async function requireWaiter(b: Body) {
  const session = String(b.session ?? "");
  const w = /^[0-9a-f]{64}$/.test(session)
    ? await admin.rpc("pdv_waiter_session", { p_token_hash: await sha256(session) })
    : { data: null, error: null };
  if (w.error) { console.error("pdv_waiter_session", w.error); throw new HttpError(500, "Erro interno. Tente de novo."); }
  if (!w.data) throw new HttpError(401, "Sessão encerrada. Entre com seu PIN de novo.");
  return { tenant: w.data.tenant as string, by: w.data.name as string };
}

// Prioridade na fila da cozinha é só do caixa. Se já havia vaga, o pedido começou e não há o que adiantar.
async function addOrder(b: Body, tenant: string, by: string, origin: "waiter" | "cashier") {
  const key = uuid(b.key, "Pedido inválido");
  const out = await rpc("pdv_add_order", { p_tenant: tenant, p_tab: uuid(b.tab, "Conta inválida"), p_origin: origin, p_by: by, p_key: key, p_items: items(b.items), p_guest: text(b.guest), p_notes: text(b.notes) });
  if (origin === "cashier" && b.priority === true) await rpc("pdv_order_priority", { p_tenant: tenant, p_order: null, p_key: key, p_on: true });
  return out;
}

async function orderStatus(tenant: string, order: string, status: string | null, method: string | null) { // method: só na saída do pedido da Neemo
  const out = await rpc("pdv_order_status", { p_tenant: tenant, p_order: order, p_status: status, p_method: method });
  if (status !== "preparing") EdgeRuntime.waitUntil(neemoAfter(tenant, order)); // a tela não espera a Neemo
  return out;
}

// Ações do salão, iguais para garçom e caixa. undefined = não é daqui.
function service(action: string, b: Body, tenant: string, by: string, origin: "waiter" | "cashier") {
  switch (action) {
    case "open_tab":
      return rpc("pdv_open_tab", { p_tenant: tenant, p_table: b.table ? uuid(b.table, "Mesa inválida") : null, p_label: text(b.label), p_by: by });
    case "order":
      return addOrder(b, tenant, by, origin);
    case "order_notes": {
      const lines = (Array.isArray(b.items) ? b.items : []).slice(0, 60).map((i) => ({ id: uuid(i?.id, "Item inválido"), notes: text(i?.notes) }));
      return rpc("pdv_order_notes", { p_tenant: tenant, p_order: uuid(b.order, "Pedido inválido"), p_notes: text(b.notes), p_items: lines });
    }
    case "status":
      return orderStatus(tenant, uuid(b.order, "Pedido inválido"), text(b.status), b.method ? uuid(b.method, "Forma de pagamento inválida") : null);
    case "request_bill":
      return rpc("pdv_request_bill", { p_tenant: tenant, p_tab: uuid(b.tab, "Conta inválida"), p_split: bool(b.split) });
    case "clear_call":
      return rpc("pdv_clear_call", { p_tenant: tenant, p_table: uuid(b.table, "Mesa inválida") });
    case "move_tab":
      return rpc("pdv_move_tab", { p_tenant: tenant, p_tab: uuid(b.tab, "Conta inválida"), p_table: uuid(b.table, "Mesa inválida") });
  }
}

// Pessoas na conta (ticket médio). O banco recusa fechar conta com consumo sem isso.
async function setPeople(tenant: string, tab: string, people: unknown) {
  if (people != null) await rpc("pdv_set_people", { p_tenant: tenant, p_tab: tab, p_people: Number.isInteger(people) ? people : null });
}

// Neemo: busca os pedidos novos e confirmados, coloca na cozinha e avisa a Neemo do aceite, do pronto e da entrega.
async function neemoConnect(tenant: string, token: string) {
  if (!/^\S{8,500}$/.test(token)) throw new HttpError(400, "Cole o token inteiro, sem espaços.");
  let orders;
  try { orders = await neemoList(token, NEEMO_CONFIRMED); }
  catch (e) { if (e instanceof NeemoError) throw new HttpError(409, e.message); throw e; }
  // O que já estava confirmado antes de conectar não entra.
  const from = orders.reduce((m: number, o: Body) => Math.max(m, Number(o.id) || 0), 0);
  return rpc("pdv_neemo_connect", { p_tenant: tenant, p_token: token, p_from: from });
}

async function neemoStatus(tenant: string) {
  const { data } = await admin.from("pdv_settings").select("neemo_on, neemo_ok_at, neemo_error").eq("tenant_id", tenant).maybeSingle();
  return { on: data?.neemo_on === true, ok_at: data?.neemo_ok_at ?? null, error: data?.neemo_error ?? null };
}

const NEEMO_TAB = "id, status, neemo_sent, order:neemo->>id, kind:neemo->>kind, orders:pdv_orders(status)";
const neemoGoal = (t: Body) => neemoTarget(t.kind, (t.orders as Body[])[0]?.status);

// Leva a situação do pedido daqui para a Neemo (ou o cancelamento de lá para cá). neemo_sent = última situação que ela já sabe.
async function neemoTell(tenant: string, token: string, t: Body) {
  const goal = neemoGoal(t), now = Number((await neemoCall(token, String(t.order))).status ?? NEEMO_CONFIRMED);
  if (NEEMO_CANCELLED.includes(now)) { if (t.status === "open") return void await rpc("pdv_neemo_cancel", { p_tenant: tenant, p_tab: t.id }); }
  else for (const status of neemoSteps(now, goal)) await neemoSet(token, String(t.order), status);
  if (t.neemo_sent !== goal) await admin.from("pdv_tabs").update({ neemo_sent: goal }).eq("id", t.id);
}

// Logo depois de marcar pronto ou entregue. Se a Neemo falhar, o aviso aparece na tela e a próxima busca tenta de novo.
async function neemoAfter(tenant: string, order: string) {
  try {
    const { data } = await admin.from("pdv_orders").select("origin, tab_id").eq("id", order).eq("tenant_id", tenant).maybeSingle();
    if (data?.origin !== "neemo") return;
    const [{ data: token }, { data: tab }] = await Promise.all([admin.rpc("pdv_neemo_token", { p_tenant: tenant }), admin.from("pdv_tabs").select(NEEMO_TAB).eq("id", data.tab_id).maybeSingle()]);
    if (token && tab && tab.neemo_sent !== neemoGoal(tab)) await neemoTell(tenant, token, tab);
  } catch (e) {
    if (!(e instanceof NeemoError)) console.error("neemoAfter", e);
    await admin.from("pdv_settings").update({ neemo_error: e instanceof NeemoError ? e.message : "Erro ao avisar a Neemo." }).eq("tenant_id", tenant).eq("neemo_on", true);
  }
}

async function neemoSync(tenant: string, force: boolean) {
  const { data: turn, error } = await admin.rpc("pdv_neemo_claim", { p_tenant: tenant, p_force: force });
  if (error) { console.error("pdv_neemo_claim", error); throw new HttpError(500, "Erro interno. Tente de novo."); }
  if (!turn) return { ...(await neemoStatus(tenant)), added: 0 }; // outra tela acabou de buscar, ou o caixa está fechado
  let added = 0, problem: string | null = null;
  // Um pedido com erro não impede os outros; o aviso aparece na tela e ele é tentado de novo na próxima busca.
  const guard = async (work: () => Promise<void>) => {
    try { await work(); } catch (e) {
      if (!(e instanceof NeemoError || e instanceof HttpError)) console.error("neemo", e);
      problem = e instanceof NeemoError || e instanceof HttpError ? e.message : "Erro ao ler um pedido da Neemo.";
    }
  };
  await guard(async () => {
    if (!turn.token) throw new NeemoError("Token da Neemo não encontrado. Cole de novo em Configurar.");
    const [orders, waiting] = await Promise.all([neemoList(turn.token, NEEMO_CONFIRMED), neemoList(turn.token, NEEMO_NEW)]);
    const recent = Date.now() - 12 * 3600000; // chegou com o caixa fechado há muito tempo: não é mais para fazer
    const time = (o: Body) => (o.is_scheduled ? neemoTime(o.scheduled_at) : null) ?? neemoTime(o.date) ?? (Number(o.id) > turn.from ? Infinity : 0);
    // Esperando aceite entra mesmo que tenha chegado antes de conectar, se for recente.
    const fresh = [...orders.filter((o: Body) => Number(o.id) > turn.from), ...waiting].filter((o: Body) => time(o) > recent);
    if (fresh.length) {
      const { data: known, error: e } = await admin.from("pdv_tabs").select("id:neemo->>id").eq("tenant_id", tenant).in("neemo->>id", fresh.map((o: Body) => String(o.id)));
      if (e) throw e;
      const have = new Set(known.map((k: Body) => k.id));
      for (const o of fresh.filter((x: Body) => !have.has(String(x.id))).sort((a: Body, b: Body) => Number(a.id) - Number(b.id))) {
        await guard(async () => {
          const full = await neemoCall(turn.token, String(o.id));
          if (![NEEMO_NEW, NEEMO_CONFIRMED].includes(Number(full.status ?? o.status))) return; // mudou depois da lista
          const n = neemoOrder({ ...o, ...full });
          if (await rpc("pdv_neemo_add", { p_tenant: tenant, p_label: n.label, p_number: n.number, p_neemo: n.neemo, p_items: n.items }) === true) added++;
        });
      }
    }
    // Pedidos que estão aqui: cancelado lá sai da cozinha; o que a Neemo ainda não sabe é enviado de novo.
    const { data: here, error: e } = await admin.from("pdv_tabs").select(NEEMO_TAB).eq("tenant_id", tenant).not("neemo", "is", null).gte("opened_at", new Date(Date.now() - 86400000).toISOString());
    if (e) throw e;
    await Promise.all(here.filter((t: Body) => t.status === "open" || t.neemo_sent !== neemoGoal(t)).map((t: Body) => guard(() => neemoTell(tenant, turn.token, t))));
  });
  await admin.from("pdv_settings").update(problem ? { neemo_error: problem } : { neemo_error: null, neemo_ok_at: new Date().toISOString() }).eq("tenant_id", tenant).eq("neemo_on", true);
  return { ...(await neemoStatus(tenant)), added };
}

async function cashier(action: string, b: Body, tenant: string, actor: string, by: string) {
  switch (action) {
    case "open_cash":
      return rpc("pdv_open_cash", { p_tenant: tenant, p_actor: actor, p_amount: num(b.amount), p_name: text(b.name) });
    case "cash_move":
      return rpc("pdv_cash_move", { p_tenant: tenant, p_actor: actor, p_kind: b.kind === "supply" ? "supply" : "withdrawal", p_amount: num(b.amount), p_notes: text(b.notes) });
    case "close_cash": {
      // A contagem é cega; depois de fechado, volta só o relatório deste caixa, para imprimir.
      const { data: open } = await admin.from("pdv_cash_sessions").select("id").eq("tenant_id", tenant).is("closed_at", null).maybeSingle();
      await rpc("pdv_close_cash", { p_tenant: tenant, p_actor: actor, p_counted: num(b.counted), p_counts: b.counts && typeof b.counts === "object" ? b.counts : null });
      // O caixa já fechou: relatório com erro não pode virar erro de fechamento.
      return { ok: true, report: open ? await rpc("pdv_cash_report", { p_tenant: tenant, p_session: open.id }).catch(() => null) : null };
    }
    case "cash_report":
      await requireAdmin(tenant, actor);
      return rpc("pdv_cash_report", { p_tenant: tenant, p_session: uuid(b.session, "Caixa inválido") });
    case "priority":
      return rpc("pdv_order_priority", { p_tenant: tenant, p_order: uuid(b.order, "Pedido inválido"), p_key: null, p_on: b.on === true });
    case "tab_priority":
      return rpc("pdv_tab_priority", { p_tenant: tenant, p_tab: uuid(b.tab, "Conta inválida"), p_on: b.on === true });
    case "kds_slots":
      return rpc("pdv_kds_slots", { p_tenant: tenant, p_slots: Number.isInteger(b.slots) ? b.slots : null });
    case "cancel_item":
      return rpc("pdv_cancel_item", { p_tenant: tenant, p_actor: actor, p_line: uuid(b.line, "Item inválido"), p_reason: text(b.reason) });
    case "move_item":
      return rpc("pdv_move_item", {
        p_tenant: tenant, p_actor: actor, p_by: by, p_line: uuid(b.line, "Item inválido"),
        p_table: b.table ? uuid(b.table, "Mesa inválida") : null, p_tab: b.tab ? uuid(b.tab, "Conta inválida") : null, p_reason: text(b.reason),
      });
    case "set_bill":
      await requireAdmin(tenant, actor);
      return rpc("pdv_set_bill", { p_tenant: tenant, p_tab: uuid(b.tab, "Conta inválida"), p_service_pct: num(b.servicePct), p_discount: num(b.discount) });
    case "pay": {
      const tab = uuid(b.tab, "Conta inválida");
      await setPeople(tenant, tab, b.people);
      return rpc("pdv_pay", { p_tenant: tenant, p_actor: actor, p_tab: tab, p_method: uuid(b.method, "Escolha a forma de pagamento"), p_amount: num(b.amount), p_key: uuid(b.key, "Pagamento inválido"), p_guest: text(b.guest), p_extra: num(b.extra) ?? 0 });
    }
    case "void_payment":
      return rpc("pdv_void_payment", { p_tenant: tenant, p_actor: actor, p_payment: uuid(b.payment, "Pagamento inválido"), p_reason: text(b.reason) });
    case "close_tab": {
      const tab = uuid(b.tab, "Conta inválida");
      const { count } = await admin.from("pdv_payments").select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant).eq("tab_id", tab).is("voided_at", null);
      if (!count) { // sem cobrar: só administrador, a não ser que a conta não tenha nenhum item
        const { data: line, error } = await admin.from("pdv_order_items").select("id").eq("tenant_id", tenant).eq("tab_id", tab).is("cancelled_at", null).limit(1);
        if (error || line.length) await requireAdmin(tenant, actor);
      }
      await setPeople(tenant, tab, b.people);
      return rpc("pdv_close_tab", { p_tenant: tenant, p_tab: tab });
    }
    case "reopen_tab":
      return rpc("pdv_reopen_tab", { p_tenant: tenant, p_tab: uuid(b.tab, "Conta inválida") });
    case "neemo_sync":
      return neemoSync(tenant, b.force === true);
    case "neemo_connect":
      await requireAdmin(tenant, actor);
      return neemoConnect(tenant, String(b.token ?? "").trim());
    case "neemo_disconnect":
      await requireAdmin(tenant, actor);
      return rpc("pdv_neemo_connect", { p_tenant: tenant, p_token: null, p_from: 0 });
    case "waiter_save":
      return rpc("pdv_waiter_save", { p_tenant: tenant, p_id: b.id ? uuid(b.id, "Garçom inválido") : null, p_name: text(b.name), p_pin: b.pin ? String(b.pin) : null, p_active: typeof b.active === "boolean" ? b.active : null });
  }
}

async function tableAction(action: string, b: Body) {
  const t = uuid(b.t, "QR code inválido");
  switch (action) {
    case "state": {
      const { data, error } = await admin.rpc("pdv_table_state", { p_token: t, p_menu: b.menu === true });
      if (error) { console.error("pdv_table_state", error); throw new HttpError(500, "Erro interno. Tente de novo."); }
      if (!data) throw new HttpError(404, "Este QR code não vale mais. Chame o garçom.");
      return data;
    }
    case "order": return rpc("pdv_table_order", { p_token: t, p_key: uuid(b.key, "Pedido inválido"), p_items: items(b.items), p_guest: text(b.guest) });
    case "call":  return rpc("pdv_table_call", { p_token: t });
    case "bill":  return rpc("pdv_table_bill", { p_token: t, p_split: bool(b.split) });
  }
}

async function onlineAction(action: string, b: Body) {
  const u = String(b.u ?? "");
  if (!/^[a-z0-9-]{3,40}$/.test(u)) throw new HttpError(404, "Este link não vale mais.");
  switch (action) {
    case "state": {
      const tabs = (Array.isArray(b.tabs) ? b.tabs : []).filter((t) => UUID_RE.test(String(t))).slice(0, 10);
      const { data, error } = await admin.rpc("pdv_online_state", { p_link: u, p_menu: b.menu === true, p_tabs: tabs });
      if (error) { console.error("pdv_online_state", error); throw new HttpError(500, "Erro interno. Tente de novo."); }
      if (!data) throw new HttpError(404, "Este link não vale mais.");
      return data;
    }
    case "join":  return rpc("pdv_online_join", { p_link: u, p_name: text(b.name), p_phone: text(b.phone) });
    case "order": return rpc("pdv_online_order", { p_link: u, p_key: uuid(b.key, "Pedido inválido"), p_name: text(b.name), p_phone: text(b.phone), p_kind: text(b.kind), p_items: items(b.items) });
  }
}

async function waiterAction(action: string, b: Body) {
  if (action === "names") {
    const { data, error } = await admin.rpc("pdv_waiter_names", { p_link: uuid(b.link, "Link inválido") });
    if (error) { console.error("pdv_waiter_names", error); throw new HttpError(500, "Erro interno. Tente de novo."); }
    if (!data) throw new HttpError(404, "Este link não vale mais. Peça o novo no caixa.");
    return data;
  }
  if (action === "login") {
    const session = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, "0")).join("");
    const out = await rpc("pdv_waiter_login", {
      p_link: uuid(b.link, "Link inválido"), p_waiter: uuid(b.waiter, "Escolha seu nome"), p_pin: String(b.pin ?? ""), p_token_hash: await sha256(session),
    });
    if (out === "locked") throw new HttpError(429, "Muitas tentativas. Aguarde 15 minutos ou peça um PIN novo no caixa.");
    if (out !== "ok") throw new HttpError(403, "PIN incorreto.");
    return { session };
  }
  const w = await requireWaiter(b);
  if (action === "state") {
    return { ...(await rpc("pdv_waiter_state", { p_tenant: w.tenant, p_menu: b.menu === true })), name: w.by };
  }
  return service(action, b, w.tenant, w.by, "waiter");
}

async function handle(req: Request, b: Body) {
  const [who, action = ""] = String(b.action ?? "").split(".");
  let out;
  if (who === "table") out = await tableAction(action, b);
  else if (who === "online") out = await onlineAction(action, b);
  else if (who === "waiter") out = await waiterAction(action, b);
  else if (who === "staff") {
    const s = await requireStaff(req, b);
    out = await (service(action, b, s.tenant, s.by, "cashier") ?? cashier(action, b, s.tenant, s.actor, s.by));
  }
  if (out === undefined) throw new HttpError(400, "Ação desconhecida.");
  return out;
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

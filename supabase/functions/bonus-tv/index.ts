// bonus-tv · números da TV do Bônus CMV · Nippon, sem login (#/bonus-nippon?k=<chave>).
//
// POST { k }   (verify_jwt = false: quem autentica é a chave do link)
// Só leitura e só esta operação. Devolve faturamento e custo somados por semana, o preço médio
// do salmão e o resumo da semana (CMV parcial e os 5 insumos que mais pesaram); nunca pedidos
// ou outras marcas.
// O repositório é público: aqui fica só o SHA-256 da chave. Para trocar o link, gere outra
// chave aleatória, troque KEY_HASH e publique a função de novo.
//
// O cálculo do custo espelha buildWeeklyRows/cmvOutCost/cmvOpFrac de page-cmv.jsx.

import { createClient } from "npm:@supabase/supabase-js@2";
import { weekReport } from "./resumo.js";

const KEY_HASH = "117db8a0f28cff86e2bbe3bb807174b147373a4a56c5eeb38f006daf7909985d";
const TENANT_ID = "a20b1108-8227-448a-ba5b-9ea8e6261d54";
const OP_ID = "acebeb92-0e47-423b-a0a0-ee2d50746145";
const OUT_KINDS = ["out", "loss", "expiration"];
const NON_CMV_REFERENCE_TYPES = ["production_order", "supply_transfer"];

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "content-type": "application/json" } });

async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

const spDay = (at: number) => new Date(at).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const addDays = (ymd: string, n: number) => {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const monday = (ymd: string) => addDays(ymd, -((new Date(ymd + "T12:00:00Z").getUTCDay() + 6) % 7));
const spMidnight = (ymd: string) => ymd + "T00:00:00-03:00";

async function load() {
  const today = spDay(Date.now());
  const curMon = monday(today);
  const from = addDays(curMon, -56);
  const [rev, stock, salmon] = await Promise.all([
    admin.rpc("revenue_daily", { p_tenant: TENANT_ID, p_from: from, p_to: today }),
    admin.rpc("stock_summary", { p_tenant: TENANT_ID, p_from: spMidnight(from), p_to: spMidnight(addDays(today, 1)), p_grain: "day" }),
    admin.from("kitchen_request_items")
      .select("qty, line_cost, stock_item:stock_items!inner(name), request:kitchen_requests!inner(tenant_id, status, delivered_at)")
      .eq("stock_item.name", "SALMÃO")
      .eq("request.tenant_id", TENANT_ID)
      .eq("request.status", "delivered")
      .gte("request.delivered_at", spMidnight(addDays(curMon, -28)))
      .lt("request.delivered_at", spMidnight(curMon))
      .limit(1000),
  ]);
  const error = rev.error || stock.error || salmon.error;
  if (error) throw error;

  const acc: Record<string, { week: string; revenue: number; cogs: number }> = {};
  const ensure = (w: string) => acc[w] ||= { week: w, revenue: 0, cogs: 0 };
  const revenueByDay: Record<string, number> = {};
  for (const [date, opId, , revenue] of rev.data) {
    if (opId !== OP_ID) continue;
    ensure(monday(date)).revenue += Number(revenue) || 0;
    revenueByDay[date] = (revenueByDay[date] || 0) + (Number(revenue) || 0);
  }
  const byItem: Record<number, { id: string; name: string; unit: string; byKey: Record<string, { qty: number; cost: number }> }> = {};
  const { items, ops, splits, rows } = stock.data;
  for (const [it, op, kind, referenceType, sp, at, qty, cost] of rows) {
    if (!OUT_KINDS.includes(kind) || NON_CMV_REFERENCE_TYPES.includes(referenceType) || items[it]?.[3] === false) continue;
    let frac = ops[op]?.[0] === OP_ID ? 1 : 0;
    if (sp != null) {
      const parts = splits[sp] as { op: string; pct: number }[];
      const total = parts.reduce((s, x) => s + (Number(x.pct) || 0), 0) || 1;
      const mine = parts.find((x) => x.op === OP_ID || x.op === ops.find((o: string[]) => o[0] === OP_ID)?.[1]);
      frac = (Number(mine?.pct) || 0) / total;
    }
    if (!frac || !cost) continue;
    const day = spDay(at);
    ensure(monday(day)).cogs += Number(cost) * frac;
    const item = byItem[it] ||= { id: items[it][0], name: items[it][1], unit: items[it][2], byKey: {} };
    const cell = item.byKey[day] ||= { qty: 0, cost: 0 };
    cell.qty += Math.abs(Number(qty) || 0) * frac;
    cell.cost += Number(cost) * frac;
  }
  const weeks = Object.values(acc)
    .map((w) => ({ ...w, cmv: w.revenue > 0 ? (w.cogs / w.revenue) * 100 : null }))
    .sort((a, b) => b.week.localeCompare(a.week));

  let kg = 0, spent = 0;
  for (const r of salmon.data ?? []) { kg += Number(r.qty) || 0; spent += Number(r.line_cost) || 0; }
  return { tenantId: TENANT_ID, weeks, salmon: kg > 0 ? spent / kg : null, report: weekReport({ revenueByDay, items: Object.values(byItem), today, curMon }) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  const body = await req.json().catch(() => null);
  if ((await sha256(String(body?.k ?? ""))) !== KEY_HASH) return json({ error: "Link inválido. Peça o link atual da TV." }, 403);
  try {
    return json(await load());
  } catch (e) {
    console.error("bonus-tv", e);
    return json({ error: "Falha ao carregar. A TV tenta de novo em 5 minutos." }, 500);
  }
});

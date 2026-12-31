// Cálculo puro da Produção e da Distribuição. Sem React, DOM ou banco.
// Testes: `node --test lib-production.test.js`.
//
// Uma pergunta só governa a tela Hoje: quantas receitas fazer de cada coisa?
//   falta = pedidos das unidades + requisições da cozinha
//         + o que repõe o estoque quando ele fica abaixo do mínimo
//         − o que já existe − o que já está sendo produzido
// A agenda da semana entra como piso: se hoje é dia de fazer 2 receitas, 2 é o
// mínimo mesmo sem ninguém ter pedido.

const n0 = (v) => Number(v) || 0;
const EPS = 1e-6;
export const round3 = (v) => Math.round((n0(v) + Number.EPSILON) * 1000) / 1000;

// ---------- Datas (sempre no fuso do navegador) ----------
export function isoDay(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function parseDay(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}
// Dias inteiros de `today` até `iso` (negativo = passou).
export function daysTo(iso, today = new Date()) {
  const d = parseDay(iso);
  if (!d) return null;
  return Math.round((d - parseDay(isoDay(today))) / 86400000);
}

export const STORAGE = {
  refrigerado: "Refrigerado",
  congelado: "Congelado",
  ambiente: "Temperatura ambiente",
};
// RDC 216/2004, item 4.8.17: preparo refrigerado a 4 °C vale no máximo 5 dias.
export const MAX_CHILLED_DAYS = 5;

// Prazo da receita conforme o jeito de guardar.
export function shelfDaysOf(recipe, storage) {
  const v = storage === "congelado" ? recipe?.shelfFrozenDays : recipe?.shelfDays;
  return v > 0 ? v : null;
}

export function expiryDate(shelfDays, madeAt = new Date()) {
  return n0(shelfDays) > 0 ? isoDay(addDays(madeAt, n0(shelfDays))) : null;
}

// Situação da validade de um lote, em palavras de cozinha.
export function lotStatus(expiresAt, today = new Date()) {
  const d = daysTo(expiresAt, today);
  if (d == null) return { level: "none", days: null, label: "Sem validade" };
  if (d < 0)  return { level: "expired", days: d, label: d === -1 ? "Venceu ontem" : `Venceu há ${-d} dias` };
  if (d === 0) return { level: "today", days: d, label: "Vence hoje" };
  if (d === 1) return { level: "soon", days: d, label: "Vence amanhã" };
  return { level: d <= 2 ? "soon" : "ok", days: d, label: `Vence em ${d} dias` };
}

// O que precisa sair primeiro: vencido, ou vence em até `within` dias.
export function useFirst(lots, { within = 2, today = new Date() } = {}) {
  return (lots || [])
    .filter((l) => l.qtyLeft > EPS && l.expiresAt && daysTo(l.expiresAt, today) <= within)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
}

// Lote que deve ser separado agora: o que vence antes e ainda não venceu.
export function pickLot(lots, itemId, today = new Date()) {
  const open = (lots || []).filter((l) => l.itemId === itemId && l.qtyLeft > EPS
    && !(l.expiresAt && daysTo(l.expiresAt, today) < 0));
  return open.sort((a, b) => (a.expiresAt || "9999").localeCompare(b.expiresAt || "9999"))[0] || null;
}

// ---------- Receita ----------
export function scaleRecipe(recipe, batches) {
  const k = n0(batches);
  return {
    inputs: (recipe.inputs || []).map((l) => ({ ...l, qty: round3(l.qty * k) })),
    outputs: (recipe.outputs || []).map((l) => ({
      ...l, expectedQty: l.expectedQty != null ? round3(l.expectedQty * k) : null,
    })),
  };
}

// Insumos que faltam para fazer `batches` receitas com o saldo de hoje.
export function missingInputs(recipe, batches, itemsById) {
  const out = [];
  for (const l of scaleRecipe(recipe, batches).inputs) {
    const item = itemsById.get(l.itemId);
    const have = Math.max(n0(item?.qty), 0);
    if (have + EPS < l.qty) {
      out.push({ itemId: l.itemId, name: item?.name || "Insumo removido", unit: l.unit, need: l.qty, have, missing: round3(l.qty - have) });
    }
  }
  return out;
}

// Quantos lotes inteiros dá para fazer com o saldo de hoje.
export function maxBatches(recipe, itemsById) {
  const lines = (recipe.inputs || []).filter((l) => l.qty > 0);
  if (lines.length === 0) return 0;
  return Math.floor(Math.min(...lines.map((l) => Math.max(n0(itemsById.get(l.itemId)?.qty), 0) / l.qty)) + EPS);
}

export function recipeCost(recipe, itemsById) {
  return (recipe.inputs || []).reduce((s, l) => s + l.qty * n0(itemsById.get(l.itemId)?.cost), 0);
}

// ---------- O que produzir ----------
// items:    itens do estoque { id, name, unit, qty, reorder, max, itemKind }
// recipes:  { id, name, inputs[], outputs[{itemId, expectedQty}] }
// orders:   ordens de produção (só draft/issued contam como "em produção")
// demand:   [{ itemId, qty, kind: 'unit'|'kitchen', who, due }]
// schedules:[{ recipeId, weekday, batches }]
export function planProduction({ items, recipes, orders, demand, schedules, today = new Date() }) {
  const itemsById = new Map((items || []).map((i) => [i.id, i]));
  const open = (orders || []).filter((o) => o.status === "draft" || o.status === "issued");
  const making = new Map();
  for (const o of open) for (const l of o.outputs || []) making.set(l.itemId, n0(making.get(l.itemId)) + n0(l.expectedQty));

  const asked = new Map();
  for (const d of demand || []) {
    if (!(d.qty > 0)) continue;
    const cur = asked.get(d.itemId) || { qty: 0, lines: [], due: null };
    cur.qty += d.qty;
    cur.lines.push(d);
    if (d.due && (!cur.due || d.due < cur.due)) cur.due = d.due;
    asked.set(d.itemId, cur);
  }

  const needOf = (item) => {
    const a = asked.get(item.id);
    const have = Math.max(n0(item.qty), 0);
    const after = have + n0(making.get(item.id)) - n0(a?.qty);
    const reorder = n0(item.reorder);
    const target = after + EPS < reorder ? Math.max(n0(item.max), reorder) : 0;
    return { need: Math.max(round3(target - after), 0), belowMin: reorder > 0 && after + EPS < reorder, have, after, asked: a };
  };

  const weekday = new Date(today).getDay();
  const todayIso = isoDay(today);
  const covered = new Set();
  const rows = [];

  for (const r of recipes || []) {
    const outs = (r.outputs || []).filter((o) => itemsById.has(o.itemId));
    if (outs.length === 0) continue;
    const lines = outs.map((o) => ({ ...needOf(itemsById.get(o.itemId)), item: itemsById.get(o.itemId), perBatch: n0(o.expectedQty) }));
    let batches = 0;
    for (const l of lines) {
      if (covered.has(l.item.id) || l.need <= 0) continue;
      batches = Math.max(batches, l.perBatch > 0 ? Math.ceil(l.need / l.perBatch - EPS) : 1);
    }
    const sched = (schedules || []).find((s) => s.recipeId === r.id && s.weekday === weekday);
    const doneToday = (orders || []).filter((o) => o.recipeId === r.id && o.status !== "cancelled"
        && (o.plannedFor || isoDay(o.createdAt || today)) === todayIso)
      .reduce((s, o) => s + (n0(o.batches) || 1), 0);
    const schedLeft = sched ? Math.max(n0(sched.batches) - doneToday, 0) : 0;
    batches = Math.max(batches, schedLeft);
    if (batches <= 0) continue;

    const reasons = [];
    for (const l of lines) {
      if (l.need > 0 && !covered.has(l.item.id)) {
        for (const d of l.asked?.lines || []) {
          reasons.push({ kind: d.kind, who: d.who, qty: d.qty, unit: l.item.unit, item: l.item.name, due: d.due || null });
        }
        if (l.belowMin) reasons.push({ kind: "min", qty: l.after, min: n0(l.item.reorder), unit: l.item.unit, item: l.item.name });
      }
      covered.add(l.item.id);
    }
    if (schedLeft > 0) reasons.push({ kind: "schedule", batches: n0(sched.batches) });

    const due = lines.map((l) => (l.need > 0 ? l.asked?.due : null)).filter(Boolean).sort()[0] || null;
    rows.push({
      recipe: r, batches, due, reasons,
      outputs: lines.map((l) => ({ item: l.item, have: l.have, need: l.need, makes: l.perBatch ? round3(l.perBatch * batches) : null })),
      missing: missingInputs(r, batches, itemsById),
    });
  }

  // Produzido que falta e ninguém tem receita para fazer.
  const orphans = (items || []).filter((i) => i.itemKind === "transformed" && !covered.has(i.id)
      && !(recipes || []).some((r) => (r.outputs || []).some((o) => o.itemId === i.id)))
    .map((i) => ({ item: i, ...needOf(i) })).filter((x) => x.need > 0);

  // Entrega mais próxima primeiro; depois quem já zerou.
  rows.sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999")
    || Math.min(...a.outputs.map((o) => o.have)) - Math.min(...b.outputs.map((o) => o.have))
    || a.recipe.name.localeCompare(b.recipe.name));
  return { rows, orphans };
}

const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
export const weekdayName = (date) => WEEKDAYS[new Date(date).getDay()];

// "hoje", "amanhã", "sexta" (até 6 dias) ou "12/01".
export function dayText(iso, today = new Date()) {
  const d = daysTo(iso, today);
  if (d == null) return "";
  if (d === 0) return "hoje";
  if (d === 1) return "amanhã";
  if (d === -1) return "ontem";
  if (d > 1 && d < 7) return weekdayName(parseDay(iso));
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

export function reasonText(r, fmt = (v) => String(v), today = new Date()) {
  const u = r.unit && r.unit !== "un" ? ` ${r.unit}` : "";
  if (r.kind === "unit")    return `${r.who} pediu ${fmt(r.qty)}${u}${r.due ? ` para ${dayText(r.due, today)}` : ""}`;
  if (r.kind === "kitchen") return `Requisição ${r.who}: ${fmt(r.qty)}${u}`;
  if (r.kind === "min")     return r.qty <= 0 ? "Vai zerar" : "Abaixo do mínimo";
  return `Agenda de ${weekdayName(today)}`;
}

// ---------- Equipes ----------
// Equipes que fazem a receita; lista vazia (ou só equipes fora de uso) = todas.
export function recipeTeams(recipe, teams) {
  const own = (teams || []).filter((t) => (recipe?.teamIds || []).includes(t.id));
  return own.length ? own : teams || [];
}

// Recorta a tela para uma equipe. O que não tem equipe definida aparece para todas.
export function forTeam(d, teamId) {
  if (!teamId) return { ...d, foreignItems: new Set() };
  const does = (r) => recipeTeams(r, d.teams).some((t) => t.id === teamId);
  const recipes = d.recipes.filter(does);
  const own = new Set(recipes.flatMap((r) => r.outputs.map((o) => o.itemId)));
  // Itens que só outra equipe produz.
  const foreignItems = new Set(d.recipes.flatMap((r) => r.outputs.map((o) => o.itemId)).filter((id) => !own.has(id)));
  return {
    ...d, recipes, foreignItems,
    orders: d.orders.filter((o) => !o.teamId || o.teamId === teamId),
    lots: d.lots.filter((l) => !foreignItems.has(l.itemId)),
    plan: { ...d.plan, rows: d.plan.rows.filter((r) => does(r.recipe)) },
  };
}

// ---------- Resultado ----------
// Rendimento por item: porções que saíram contra as que a receita prometia.
export function yieldByItem(orders) {
  const map = new Map();
  for (const o of orders || []) {
    if (o.status !== "completed") continue;
    for (const l of o.outputs || []) {
      if (!(l.expectedQty > 0)) continue;
      const cur = map.get(l.itemId) || { itemId: l.itemId, name: l.name, expected: 0, got: 0, runs: 0, lost: 0 };
      cur.expected += l.expectedQty;
      cur.got += n0(l.returnedQty);
      cur.runs += 1;
      // Dinheiro perdido: as porções que faltaram, pelo custo que a porção teria.
      const share = n0(l.costShare);
      cur.lost += Math.max(share * (1 - n0(l.returnedQty) / l.expectedQty), 0);
      map.set(l.itemId, cur);
    }
  }
  return [...map.values()].map((r) => ({ ...r, pct: Math.round((r.got / r.expected) * 100) }))
    .sort((a, b) => a.pct - b.pct || a.name.localeCompare(b.name));
}

// ---------- Distribuição ----------
// Junta os pedidos do mesmo dia num quadro item × unidade e diz o que falta.
export function consolidateOrders(requests, items) {
  const byId = new Map((items || []).map((i) => [i.id, i]));
  const rows = new Map();
  for (const r of requests || []) {
    for (const l of r.items || []) {
      const key = l.supplierItemId || l.name;
      const item = byId.get(l.supplierItemId);
      const cur = rows.get(key) || { key, itemId: l.supplierItemId, name: item?.name || l.name, unit: l.unit, itemKind: item?.itemKind || "raw", byUnit: {}, total: 0, have: Math.max(n0(item?.qty), 0) };
      cur.byUnit[r.requesterTenantId] = round3(n0(cur.byUnit[r.requesterTenantId]) + l.qty);
      cur.total = round3(cur.total + l.qty);
      rows.set(key, cur);
    }
  }
  return [...rows.values()].map((r) => ({ ...r, missing: Math.max(round3(r.total - r.have), 0) }))
    .sort((a, b) => (b.missing > 0) - (a.missing > 0) || a.name.localeCompare(b.name));
}

// ---------- Unidades de medida ----------
// Converte a quantidade de uma linha de preparo para a unidade do estoque.
// Devolve null quando não há como saber (falta o peso da unidade).
export function toStockUnit(qty, unit, item) {
  const from = String(unit || "").toLowerCase();
  const to = String(item?.unit || "").toLowerCase();
  if (from === to) return round3(qty);
  const kg = { kg: 1, g: 0.001 };
  const vol = { l: 1, ml: 0.001 };
  if (kg[from] && kg[to]) return round3((qty * kg[from]) / kg[to]);
  if (vol[from] && vol[to]) return round3((qty * vol[from]) / vol[to]);
  const each = n0(item?.portionQty) * (kg[String(item?.portionUnit || "kg").toLowerCase()] || 0);
  if (!(each > 0)) return null;
  if (kg[from]) return round3((qty * kg[from]) / each);
  if (kg[to]) return round3((qty * each) / kg[to]);
  return null;
}

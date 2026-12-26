// Resumo da semana para a TV do Bônus Nippon. Puro (sem Deno/React/DOM): usado pela edge
// function bonus-tv (link sem login) e por page-bonus-nippon.jsx (com login).

const addDays = (ymd, n) => {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Compara a semana atual, até o último dia já encerrado com faturamento lançado, com os mesmos
// dias da semana anterior. Sem nenhum dia assim (ex.: segunda-feira), usa a última semana fechada.
//   revenueByDay: { "YYYY-MM-DD": valor }
//   items: [{ id, name, unit, byKey: { "YYYY-MM-DD": { qty, cost } } }]  (formato de buildItemByPeriod)
export function weekReport({ revenueByDay, items, today, curMon }) {
  const closed = Object.keys(revenueByDay).filter((d) => revenueByDay[d] > 0 && d >= curMon && d < today).sort();
  const isCurrent = closed.length > 0;
  const from = isCurrent ? curMon : addDays(curMon, -7);
  const to = isCurrent ? closed[closed.length - 1] : addDays(curMon, -1);
  const prevFrom = addDays(from, -7), prevTo = addDays(to, -7);

  const revenueIn = (a, b) => Object.entries(revenueByDay).reduce((s, [d, v]) => (d >= a && d <= b ? s + v : s), 0);
  const itemIn = (it, a, b) => {
    let qty = 0, cost = 0;
    for (const [d, v] of Object.entries(it.byKey)) if (d >= a && d <= b) { qty += v.qty; cost += v.cost; }
    return { qty, cost };
  };

  const revenue = revenueIn(from, to), prevRevenue = revenueIn(prevFrom, prevTo);
  const rows = items.map((it) => {
    const cur = itemIn(it, from, to), prev = itemIn(it, prevFrom, prevTo);
    return { name: it.name, unit: it.unit, qty: cur.qty, cost: cur.cost, prevQty: prev.qty, prevCost: prev.cost };
  }).sort((a, b) => b.cost - a.cost);
  const pct = (cost, rev) => (rev > 0 ? (cost / rev) * 100 : null);
  const cmv = pct(rows.reduce((s, r) => s + r.cost, 0), revenue);
  const prevCmv = pct(rows.reduce((s, r) => s + r.prevCost, 0), prevRevenue);
  const top = rows.filter((r) => r.cost > 0).slice(0, 5);

  // Quem mais empurrou o CMV na direção em que ele andou (em pontos). Só se estiver na lista.
  let driver = null;
  if (cmv != null && prevCmv != null && cmv !== prevCmv) {
    const dir = cmv > prevCmv ? 1 : -1;
    const push = (r) => dir * (pct(r.cost, revenue) - pct(r.prevCost, prevRevenue));
    const best = rows.reduce((a, r) => (!a || push(r) > push(a) ? r : a), null);
    if (best && push(best) > 0 && top.includes(best)) driver = best.name;
  }

  // Salmão: média por semana e preço nas 4 semanas fechadas + consumo na janela atual.
  const sal = items.find((it) => it.name === "SALMÃO");
  const s4 = sal ? itemIn(sal, addDays(curMon, -28), addDays(curMon, -1)) : { qty: 0, cost: 0 };
  const salmon = s4.qty > 0 ? { weekKg: s4.qty / 4, price: s4.cost / s4.qty, nowKg: itemIn(sal, from, to).qty } : null;

  return { isCurrent, from, to, prevFrom, prevTo, cmv, prevCmv, top, driver, salmon };
}

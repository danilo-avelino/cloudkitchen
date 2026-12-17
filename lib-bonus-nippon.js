// Cálculos puros do Bônus CMV · Nippon (tela de TV dos sushimans). Sem React/DOM —
// testável via `node --test`. Regras: ver comentário de cada função.

// Parâmetros padrão (editáveis na tela, guardados no navegador).
// startBase 42 = CMV agregado do Nippon nas 13 semanas fechadas de 14/09 a 13/12/2026
// (Σcusto ÷ Σfaturamento = 42,0%), decisão do usuário em 2026-12-17.
export const BONUS_DEFAULTS = Object.freeze({
  startBase: 42,     // ponto de partida (% de CMV) com o salmão no preço de referência
  salmonRef: 53,     // preço de referência do salmão (R$/kg)
  salmonStep: 3,     // cada R$ 3/kg completos acima/abaixo = ±1 ponto no ponto de partida
  teamPct: 15,       // % da economia que vira bônus da equipe
  chefs: 7,          // nº de sushimans
  target: 32,        // alvo final da régua (%)
});

// Ponto de partida do período: sobe/desce 1 ponto a cada `salmonStep` completos de
// diferença entre o preço médio do salmão e o preço de referência. Sem preço → base.
export function startPoint(salmonPrice, p = BONUS_DEFAULTS) {
  if (salmonPrice == null || !(p.salmonStep > 0)) return p.startBase;
  const diff = salmonPrice - p.salmonRef;
  const steps = Math.floor(Math.abs(diff) / p.salmonStep + 1e-9);
  return p.startBase + (diff >= 0 ? steps : -steps);
}

// Nível alcançado = menor inteiro ≥ CMV (41,4 → 42). Nunca abaixo do alvo final.
export function levelOf(cmv, target = BONUS_DEFAULTS.target) {
  if (cmv == null) return null;
  return Math.max(target, Math.ceil(Math.round(cmv * 1e6) / 1e6));
}

// Bônus para um nível: pontos economizados → economia → equipe → por sushiman.
function bonusAt(level, start, revenue, p) {
  const points = Math.max(0, start - level);
  const economy = (points / 100) * revenue;
  const team = economy * (p.teamPct / 100);
  const perChef = p.chefs > 0 ? team / p.chefs : 0;
  return { points, economy, team, perChef };
}

// Apuração completa. `revenue`/`cogs` = somas das 4 semanas fechadas; `salmonPrice` em R$/kg;
// `locked` = trava da gestão (zera o bônus). Valores em reais arredondados para inteiros.
export function computeBonus({ revenue, cogs, salmonPrice, locked = false }, p = BONUS_DEFAULTS) {
  const cmv = revenue > 0 ? (cogs / revenue) * 100 : null;
  const start = startPoint(salmonPrice, p);
  const level = levelOf(cmv, p.target);
  const empty = { cmv, start, level, points: 0, economy: 0, team: 0, perChef: 0, next: null, locked };
  if (cmv == null) return empty;

  const b = bonusAt(level, start, revenue, p);
  const round = (v) => Math.round(v);
  const result = {
    cmv, start, level,
    points: b.points,
    economy: round(b.economy),
    team: locked ? 0 : round(b.team),
    perChef: locked ? 0 : round(b.perChef),
    next: null,
    locked,
  };

  // Próximo nível que rende: um abaixo do atual, ou o primeiro abaixo do ponto de partida.
  const nextLevel = Math.min(level - 1, start - 1);
  if (nextLevel >= p.target) {
    const nb = bonusAt(nextLevel, start, revenue, p);
    result.next = {
      level: nextLevel,
      missing: Math.max(0, cmv - nextLevel),            // pontos de CMV que faltam
      gainPerChef: round(nb.perChef) - round(b.perChef), // quanto sobe por sushiman
    };
  }
  return result;
}

// Preço médio do salmão = Σcusto ÷ Σkg. Sem kg → null.
export function salmonAvgPrice(rows) {
  let kg = 0, cost = 0;
  for (const r of rows || []) { kg += Number(r.qty) || 0; cost += Number(r.cost) || 0; }
  return kg > 0 ? cost / kg : null;
}

// Semanas fechadas mais recentes (segunda < semana atual), até `n`, da mais recente
// para a mais antiga. `rows`: [{ week, revenue, cogs }].
export function lastClosedWeeks(rows, currentWeekMon, n = 4) {
  return (rows || [])
    .filter((w) => w.week < currentWeekMon)
    .sort((a, b) => b.week.localeCompare(a.week))
    .slice(0, n);
}

// Filtro da aba "A pagar" dos Boletos. Regras puras, sem React/DOM — testável via
// `node --test lib-boletos-filtro.test.js`.
// Datas são strings ISO 'YYYY-MM-DD' tratadas em UTC (sem fuso).

const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const partes = (s) => { const [y, m, d] = s.split("-").map(Number); return [y, m - 1, d]; };
const soma = (s, n) => { const [y, m, d] = partes(s); return iso(y, m, d + n); };

export const PERIODOS = [
  { id: "sexta", label: "Vence até a próxima sexta", curto: "Até sexta" },
  { id: "vencidos", label: "Já vencidos", curto: "Vencidos" },
  { id: "hoje", label: "Vence hoje", curto: "Hoje" },
  { id: "7dias", label: "Próximos 7 dias", curto: "7 dias" },
  { id: "30dias", label: "Próximos 30 dias", curto: "30 dias" },
  { id: "mes", label: "Este mês", curto: "Este mês" },
  { id: "mes_que_vem", label: "Mês que vem", curto: "Mês que vem" },
  { id: "mes_passado", label: "Mês passado", curto: "Mês passado" },
  { id: "todos", label: "Todos os períodos", curto: "Todos" },
  { id: "datas", label: "Escolher datas", curto: "Período" },
];

export const FILTRO_PADRAO = { periodo: "sexta", de: "", ate: "", agendados: false, pagos: false };

// Na própria sexta, "próxima" é a da semana seguinte.
export function proximaSexta(hoje) {
  const [y, m, d] = partes(hoje);
  return soma(hoje, (5 - new Date(Date.UTC(y, m, d)).getUTCDay() + 7) % 7 || 7);
}

// { de, ate } do vencimento, inclusive; null = sem limite daquele lado.
export function intervalo(filtro, hoje) {
  const [y, m] = partes(hoje);
  switch (filtro.periodo) {
    case "sexta": return { de: null, ate: proximaSexta(hoje) }; // os atrasados entram
    case "vencidos": return { de: null, ate: soma(hoje, -1) };
    case "hoje": return { de: hoje, ate: hoje };
    case "7dias": return { de: hoje, ate: soma(hoje, 7) };
    case "30dias": return { de: hoje, ate: soma(hoje, 30) };
    case "mes": return { de: iso(y, m, 1), ate: iso(y, m + 1, 0) };
    case "mes_que_vem": return { de: iso(y, m + 1, 1), ate: iso(y, m + 2, 0) };
    case "mes_passado": return { de: iso(y, m - 1, 1), ate: iso(y, m, 0) };
    case "datas": return { de: filtro.de || null, ate: filtro.ate || null };
    default: return { de: null, ate: null };
  }
}

// Vencido e não pago aparece em qualquer período, para ninguém esquecer dele.
// Só não entra quando a pessoa pede datas passadas ou exatas.
export const atrasado = (b, hoje) => b.status !== "paid" && !!b.due_date && b.due_date < hoje;
const SEM_ATRASADOS = ["mes_passado", "datas"];

// Em aberto e agendados pelo vencimento; os pagos ficam no fim, do mais recente ao mais antigo.
export function filtrarBoletos(bills, filtro, hoje) {
  const { de, ate } = intervalo(filtro, hoje);
  const status = ["ready", filtro.agendados && "scheduled", filtro.pagos && "paid"];
  const venc = (b) => String(b.due_date || "");
  return bills
    .filter((b) => status.includes(b.status))
    .filter((b) => (!de && !ate) || (atrasado(b, hoje) && !SEM_ATRASADOS.includes(filtro.periodo)) || (b.due_date && (!de || b.due_date >= de) && (!ate || b.due_date <= ate)))
    .sort((a, b) => {
      const pa = a.status === "paid", pb = b.status === "paid";
      if (pa !== pb) return pa ? 1 : -1;
      return pa ? venc(b).localeCompare(venc(a)) : venc(a).localeCompare(venc(b));
    });
}

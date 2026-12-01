// Regras puras do módulo Escala (id 'staff'). Sem React/DOM — testável via
// `node --test lib-escala.test.js`.
//
// A escala do mês é DERIVADA da regra do colaborador; o banco só guarda exceções
// (staff_schedule_days). Status de um dia:
//   'work' | 'off' | 'absence' | 'medical' | 'vacation' | 'none' (fora do período)
//
// Regras (referência: Sistema_Escala_Analise.pdf):
//   • 6x1  → folga no dia fixo (fixed_day_off) + domingo de folga a cada N
//            domingos (sunday_off_every), contado a partir de sunday_off_anchor.
//   • 5x2  → folgas no dia fixo e no 2º dia (second_day_off) + domingo do
//            rodízio. Na semana (dom→sáb) cujo domingo é de folga, a 2ª folga
//            vira trabalho (não acumula 3 folgas).
//   • 12x36 → dia sim, dia não. Turma 1 trabalha nos dias pares contados a
//            partir de 2026-01-01 (TEAM_EPOCH); Turma 2 nos ímpares.
// Datas são strings ISO 'YYYY-MM-DD' tratadas em UTC (sem fuso).

export const STATUSES = ["work", "off", "absence", "medical", "vacation"];

export const STATUS_META = {
  work:     { code: "T",  label: "Trabalho" },
  off:      { code: "F",  label: "Folga" },
  absence:  { code: "FA", label: "Falta" },
  medical:  { code: "AT", label: "Atestado" },
  vacation: { code: "FÉ", label: "Férias" },
  none:     { code: "",   label: "Fora do período" },
};

// Setores são cadastrados pela unidade (staff_sectors). Colaborador sem setor
// cai neste grupo virtual, sem mínimo de cobertura.
export const NO_SECTOR = { id: null, name: "Sem setor", min_by_weekday: [0, 0, 0, 0, 0, 0, 0] };

// Mínimo do setor num dia (min_by_weekday[0..6] = DOM..SÁB).
export function sectorMinFor(sector, iso) {
  return Number(sector?.min_by_weekday?.[weekday(iso)]) || 0;
}

// Setores na ordem de exibição + "Sem setor" quando algum colaborador não tem.
export function sectorGroups(sectors, members) {
  const list = [...(sectors || [])].sort((a, b) => (a.position - b.position) || a.name.localeCompare(b.name));
  return members.some((m) => !m.sector_id || !list.some((s) => s.id === m.sector_id)) ? [...list, NO_SECTOR] : list;
}

// O setor do colaborador (ou NO_SECTOR se não tem / setor sumiu).
export function memberSectorId(member, sectors) {
  return member.sector_id && (sectors || []).some((s) => s.id === member.sector_id) ? member.sector_id : null;
}

export const REGIMES = ["6x1", "5x2", "12x36"];

export const WEEKDAYS_SHORT = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"];
export const WEEKDAYS_LONG = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

const DAY_MS = 86400000;
export const TEAM_EPOCH = "2026-01-01";

const toUtc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const mod = (a, n) => ((a % n) + n) % n;

export function isoAdd(iso, days) {
  return new Date(toUtc(iso) + days * DAY_MS).toISOString().slice(0, 10);
}
export function daysBetween(a, b) {
  return Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
}
export function weekday(iso) {
  return new Date(toUtc(iso)).getUTCDay();
}

// Todos os dias do mês ('YYYY-MM').
export function monthDays(ym) {
  const y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out = [];
  for (let d = 1; d <= n; d++) out.push(`${ym}-${String(d).padStart(2, "0")}`);
  return out;
}

// Domingo é de folga pelo rodízio?
export function isSundayOff(member, sundayIso) {
  const every = Number(member.sunday_off_every) || 0;
  if (!every || !member.sunday_off_anchor) return false;
  const weeks = daysBetween(member.sunday_off_anchor, sundayIso) / 7;
  return Number.isInteger(weeks) && mod(weeks, every) === 0;
}

// Status pela regra (sem exceções).
export function ruleStatus(member, iso) {
  if (member.admission_date && iso < member.admission_date) return "none";
  if (member.dismissal_date && iso > member.dismissal_date) return "none";
  const dow = weekday(iso);

  if (member.regime === "12x36") {
    const team = Number(member.shift_team) === 2 ? 2 : 1;
    const even = mod(daysBetween(TEAM_EPOCH, iso), 2) === 0;
    return (even === (team === 1)) ? "work" : "off";
  }

  const fixed = member.fixed_day_off == null ? null : Number(member.fixed_day_off);
  if (dow === 0) {
    if (fixed === 0) return "off";
    return isSundayOff(member, iso) ? "off" : "work";
  }
  if (fixed === dow) return "off";

  if (member.regime === "5x2" && member.second_day_off != null && Number(member.second_day_off) === dow) {
    const weekSunday = isoAdd(iso, -dow);
    return isSundayOff(member, weekSunday) ? "work" : "off";
  }
  return "work";
}

// Status efetivo: exceção do dia (se houver) vence a regra.
// overrides: Map/obj chave `${staff_id}|${day}` → { status, note }
export function dayStatus(member, iso, overrides) {
  const base = ruleStatus(member, iso);
  if (base === "none") return { status: "none", manual: false, rule: base };
  const key = `${member.id}|${iso}`;
  const ov = overrides instanceof Map ? overrides.get(key) : overrides?.[key];
  if (ov && ov.status && ov.status !== base) return { status: ov.status, manual: true, rule: base, note: ov.note || null };
  return { status: base, manual: false, rule: base };
}

// Minutos trabalhados num dia (saída − entrada − intervalo). Atravessa meia-noite.
export function dailyMinutes(member) {
  if (!member.start_time || !member.end_time) return null;
  const toMin = (t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + (m || 0); };
  let span = toMin(member.end_time) - toMin(member.start_time);
  if (span <= 0) span += 24 * 60;
  return Math.max(0, span - (Number(member.break_minutes) || 0));
}

// Constrói a grade do mês para os colaboradores informados.
// Retorna { days, rows, coverage, stats } — rows[i].cells[j] = { day, status, manual, rule, note }.
// sectors: staff_sectors [{ id, name, position, min_by_weekday }].
export function buildMonth(members, ym, overrides, sectors = []) {
  const days = monthDays(ym);
  let total = 0, manual = 0;
  const counts = { absence: 0, medical: 0, vacation: 0 };
  const rows = members.map((m) => {
    let worked = 0;
    const cells = days.map((iso) => {
      const c = dayStatus(m, iso, overrides);
      if (c.status !== "none") total++;
      if (c.manual) manual++;
      if (c.status === "work") worked++;
      if (c.status in counts) counts[c.status]++;
      return { day: iso, ...c };
    });
    const dm = dailyMinutes(m);
    const inPeriod = cells.filter((c) => c.status !== "none").length;
    const weeklyHours = dm == null || !inPeriod ? null : (worked * dm / 60) / (inPeriod / 7);
    return { member: m, cells, worked, weeklyHours };
  });

  const coverage = sectorGroups(sectors, members).map((s) => {
    const sectorRows = rows.filter((r) => memberSectorId(r.member, sectors) === s.id);
    const perDay = days.map((iso, j) => sectorRows.filter((r) => r.cells[j].status === "work").length);
    const mins = days.map((iso) => sectorMinFor(s, iso));
    const low = perDay.map((n, j) => mins[j] > 0 && n < mins[j]);
    return { sector: s.id, label: s.name, mins, perDay, low, hasPeople: sectorRows.length > 0, lowDays: low.filter(Boolean).length };
  });

  return {
    days, rows, coverage,
    stats: {
      total, manual,
      autoPct: total ? (1 - manual / total) * 100 : null,
      ...counts,
      lowDays: coverage.reduce((a, c) => a + c.lowDays, 0),
    },
  };
}

// ---------------------------------------------------------------- formulário
// Estado inicial do formulário de colaborador (desktop e mobile usam o mesmo).
export function memberFormInit(m, todayIso, defaultSectorId = "") {
  const t = (v) => (v ? String(v).slice(0, 5) : "");
  return {
    name: m?.name || "",
    role_title: m?.role_title || "",
    sector_id: m ? (m.sector_id || "") : (defaultSectorId || ""),
    phone: m?.phone || "",
    admission_date: m?.admission_date || "",
    dismissal_date: m?.dismissal_date || "",
    regime: m?.regime || "6x1",
    fixed_day_off: m?.fixed_day_off == null ? "1" : String(m.fixed_day_off),
    second_day_off: m?.second_day_off == null ? "3" : String(m.second_day_off),
    sunday_off_every: m?.sunday_off_every == null ? "4" : String(m.sunday_off_every),
    sunday_off_anchor: m?.sunday_off_anchor || nextSunday(todayIso),
    shift_team: m?.shift_team == null ? "1" : String(m.shift_team),
    start_time: t(m?.start_time) || "09:00",
    end_time: t(m?.end_time) || "17:20",
    break_minutes: m?.break_minutes == null ? "60" : String(m.break_minutes),
    notes: m?.notes || "",
    active: m?.active !== false,
  };
}

// Valida o formulário. Retorna mensagem de erro ou null.
export function memberFormError(f) {
  if (!f.name.trim()) return "Informe o nome do colaborador.";
  if (f.regime !== "12x36" && f.fixed_day_off === "") return "Escolha o dia de folga fixa.";
  if (f.regime === "5x2" && f.second_day_off === f.fixed_day_off) return "A 2ª folga precisa ser em outro dia.";
  if (f.regime !== "12x36" && Number(f.sunday_off_every) > 0) {
    if (!f.sunday_off_anchor) return "Informe um domingo de folga do rodízio.";
    if (weekday(f.sunday_off_anchor) !== 0) return "A data do domingo de folga precisa ser um domingo.";
  }
  if (f.dismissal_date && f.admission_date && f.dismissal_date < f.admission_date) return "Demissão antes da admissão.";
  const br = Number(f.break_minutes);
  if (!Number.isFinite(br) || br < 0 || br > 600) return "Intervalo inválido (0–600 min).";
  return null;
}

// Formulário → colunas de staff_members. Campos que não se aplicam ao regime vão null.
export function memberFormPayload(f) {
  const is12 = f.regime === "12x36";
  const every = is12 ? 0 : Number(f.sunday_off_every) || 0;
  return {
    name: f.name.trim(),
    role_title: f.role_title.trim() || null,
    sector_id: f.sector_id || null,
    phone: f.phone.trim() || null,
    admission_date: f.admission_date || null,
    dismissal_date: f.dismissal_date || null,
    regime: f.regime,
    fixed_day_off: is12 ? null : Number(f.fixed_day_off),
    second_day_off: f.regime === "5x2" ? Number(f.second_day_off) : null,
    sunday_off_every: every,
    sunday_off_anchor: every ? f.sunday_off_anchor : null,
    shift_team: is12 ? Number(f.shift_team) : null,
    start_time: f.start_time || null,
    end_time: f.end_time || null,
    break_minutes: Number(f.break_minutes) || 0,
    notes: f.notes.trim() || null,
    active: !!f.active,
  };
}

// Prévia de 4 semanas (dom→sáb) a partir do domingo da semana de `fromIso`.
export function rulePreview(payload, fromIso) {
  const start = isoAdd(fromIso, -weekday(fromIso));
  const m = { ...payload, id: "_preview", admission_date: null, dismissal_date: null };
  return Array.from({ length: 28 }, (_, i) => { const d = isoAdd(start, i); return { day: d, status: ruleStatus(m, d) }; });
}

export function todayIso() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}

export function fmtHours(h) {
  return h == null ? "—" : `${h.toFixed(1).replace(".", ",")}h`;
}

// Próximo domingo a partir de uma data (inclusive).
export function nextSunday(iso) {
  return isoAdd(iso, mod(7 - weekday(iso), 7));
}

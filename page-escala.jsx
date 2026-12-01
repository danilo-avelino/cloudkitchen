// Escala — módulo de escala da equipe (id 'staff', slug #/escala). MVP.
// Referência de produto: Sistema_Escala_Analise.pdf · design no Claude Design
// ("Escala · StockKitchen").
//
// Abas:
//   • Grade do mês      → colaborador × dia, derivada da REGRA (lib-escala.js);
//                         clique na célula grava uma exceção (staff_schedule_days)
//   • Colaboradores     → cadastro + regra (regime, folgas, rodízio, turma, horário)
//   • Setores           → a unidade cria os setores; cada um tem o mínimo de
//                         pessoas trabalhando por dia da semana (staff_sectors)
//   • Pedidos de folga / Banco de horas → "em breve" (portal do colaborador)

import {
  STATUSES, STATUS_META, REGIMES, WEEKDAYS_SHORT, WEEKDAYS_LONG,
  buildMonth, monthDays, weekday, ruleStatus, dailyMinutes, sectorGroups, memberSectorId,
  memberFormInit, memberFormError, memberFormPayload, rulePreview, todayIso, fmtHours,
} from "./lib-escala.js";

// Cores por status (tokens do tema; funcionam no claro e no escuro).
const ESC_TONE = {
  work:     { bg: "var(--ok-line)",   fg: "var(--fg-0)" },
  off:      { bg: "var(--info-line)", fg: "var(--fg-0)" },
  absence:  { bg: "var(--crit)",      fg: "#fff" },
  medical:  { bg: "var(--warn)",      fg: "#1a1206" },
  vacation: { bg: "rgba(139,108,196,0.45)", fg: "var(--fg-0)" },
  none:     { bg: "transparent",      fg: "var(--fg-4)" },
};
// Nome do setor do colaborador ("Sem setor" se não tem / foi excluído).
function escSectorName(member, sectors) {
  const id = memberSectorId(member, sectors);
  return id ? sectors.find((s) => s.id === id).name : "Sem setor";
}
// Erro de nome duplicado (unique tenant_id+name) em português.
function escSectorError(error) {
  return error?.code === "23505" ? "Já existe um setor com esse nome." : (error?.message || "Erro ao salvar o setor.");
}
const ESC_MONTHS = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

const _escYm = (iso) => iso.slice(0, 7);
const _escShiftYm = (ym, delta) => {
  const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
};
const _escYmLabel = (ym) => `${ESC_MONTHS[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;
const _escDayLabel = (iso) => `${WEEKDAYS_SHORT[weekday(iso)].toLowerCase()} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const _escTime = (t) => (t ? String(t).slice(0, 5) : "");

// Resumo da regra em uma linha ("Folga seg + qua · 1 dom a cada 4").
function escRuleSummary(m) {
  if (m.regime === "12x36") return `Turma ${m.shift_team || 1}`;
  const parts = [];
  const offs = [m.fixed_day_off, m.regime === "5x2" ? m.second_day_off : null].filter((d) => d != null);
  if (offs.length) parts.push("Folga " + offs.map((d) => WEEKDAYS_SHORT[d].toLowerCase()).join(" + "));
  if (Number(m.sunday_off_every) > 0) parts.push(`1 dom a cada ${m.sunday_off_every}`);
  return parts.join(" · ") || "—";
}
function escHoursLabel(m) {
  if (!m.start_time || !m.end_time) return "—";
  return `${_escTime(m.start_time)}–${_escTime(m.end_time)}`;
}

// Carrega tudo o que o módulo precisa do mês (usado no desktop e no mobile).
function useEscalaData(ym) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tid, setTid] = useState(null);
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState([]);
  const [sectors, setSectors] = useState([]);
  const [overrides, setOverrides] = useState(new Map());

  const reloadMembers = async (t = tid) => { const { data } = await dbStaffList(t); setMembers(data || []); };
  const reloadSectors = async (t = tid) => { const { data } = await dbStaffListSectors(t); setSectors(data || []); };
  const reloadDays = async (t = tid, month = ym) => {
    const days = monthDays(month);
    const { data, error } = await dbStaffListDays(t, days[0], days[days.length - 1]);
    if (error) { window.showToast?.(`Erro ao carregar a escala: ${error.message}`, { tone: "crit" }); return; }
    setOverrides(new Map((data || []).map((r) => [`${r.staff_id}|${r.day}`, r])));
  };

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext();
      if (cancelled) return;
      const t = ctx?.tenant?.id || null;
      setTid(t);
      if (t) await Promise.all([reloadMembers(t), reloadSectors(t), reloadDays(t, ym)]);
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  useEffect(() => { if (tid) reloadDays(tid, ym); }, [ym]);

  // Grava/remove a exceção de um dia. status === regra → remove (volta à regra).
  const setDay = async (member, iso, status, note) => {
    const rule = ruleStatus(member, iso);
    const next = status && status !== rule ? status : null;
    const { error } = await dbStaffSetDay(tid, member.id, iso, next, note);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
    setOverrides((cur) => {
      const m = new Map(cur);
      const key = `${member.id}|${iso}`;
      if (next) m.set(key, { staff_id: member.id, day: iso, status: next, note: note || null });
      else m.delete(key);
      return m;
    });
    return true;
  };

  return { dbStatus, tid, loading, members, sectors, overrides, reloadMembers, reloadSectors, setDay };
}

// ----------------------------------------------------------- modal: dia
function EscalaDayModal({ member, iso, cell, onClose, onSave }) {
  const [status, setStatus] = useState(cell.status);
  const [note, setNote] = useState(cell.note || "");
  const [saving, setSaving] = useState(false);
  const submit = async (st) => {
    if (saving) return;
    setSaving(true);
    try { const ok = await onSave(st, note.trim()); if (ok) onClose(); } finally { setSaving(false); }
  };
  return (
    <Modal title={`${member.name} · ${_escDayLabel(iso)}`}
      subtitle={`Pela regra: ${STATUS_META[cell.rule].label}${cell.manual ? " · hoje com ajuste manual" : ""}`}
      onClose={saving ? undefined : onClose}
      footer={<>
        {cell.manual && <button type="button" className="btn" data-variant="ghost" disabled={saving} onClick={() => submit(null)} style={{ marginRight: "auto" }}>Voltar à regra</button>}
        <button type="button" className="btn" data-variant="ghost" onClick={onClose} disabled={saving}>Cancelar</button>
        <button type="button" className="btn" data-variant="primary" disabled={saving} onClick={() => submit(status)}>{saving ? "Salvando…" : "Salvar"}</button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 6 }}>
          {STATUSES.map((s) => {
            const on = status === s;
            return (
              <button key={s} type="button" onClick={() => setStatus(s)} disabled={saving}
                style={{ padding: "10px 4px", borderRadius: 6, cursor: "pointer", border: on ? "2px solid var(--fg-0)" : "1px solid var(--line-strong)", background: ESC_TONE[s].bg, color: ESC_TONE[s].fg, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                <span style={{ fontFamily: "var(--mono)", fontWeight: 700, fontSize: 13 }}>{STATUS_META[s].code}</span>
                <span style={{ fontSize: 11 }}>{STATUS_META[s].label}</span>
              </button>
            );
          })}
        </div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 12, color: "var(--fg-2)" }}>Observação (opcional)</span>
          <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: troca com Fulano, atestado de 1 dia" />
        </label>
      </div>
    </Modal>
  );
}

// ----------------------------------------------------- modal: colaborador
function EscalaMemberModal({ initial, sectors, onClose, onSave }) {
  const [f, setF] = useState(() => memberFormInit(initial, todayIso(), sectors[0]?.id));
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF((cur) => ({ ...cur, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const payload = memberFormPayload(f);
  const preview = rulePreview(payload, todayIso());
  const dm = dailyMinutes(payload);
  const worked = preview.filter((p) => p.status === "work").length;
  const weekly = dm == null ? null : (worked * dm / 60) / 4;

  const submit = async () => {
    if (saving) return;
    const err = memberFormError(f);
    if (err) { window.showToast?.(err, { tone: "warn" }); return; }
    setSaving(true);
    try { await onSave(payload); } finally { setSaving(false); }
  };

  const field = (label, el, span) => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, gridColumn: span ? `span ${span}` : undefined }}>
      <span style={{ fontSize: 12, color: "var(--fg-2)" }}>{label}</span>{el}
    </label>
  );
  const daySelect = (k) => (
    <select className="input" value={f[k]} onChange={set(k)}>
      {WEEKDAYS_LONG.map((d, i) => <option key={i} value={String(i)}>{d}</option>)}
    </select>
  );
  const section = (t) => <div style={{ fontFamily: "var(--mono)", fontSize: 10.5, letterSpacing: "0.08em", color: "var(--fg-3)", textTransform: "uppercase", marginTop: 4 }}>{t}</div>;

  return (
    <Modal title={initial ? "Editar colaborador" : "Novo colaborador"} width={640}
      subtitle="A regra gera a escala do mês sozinha. Ajustes viram exceção na grade."
      onClose={saving ? undefined : onClose}
      footer={<>
        <button type="button" className="btn" data-variant="ghost" onClick={onClose} disabled={saving}>Cancelar</button>
        <button type="button" className="btn" data-variant="primary" onClick={submit} disabled={saving}>{saving ? "Salvando…" : "Salvar colaborador"}</button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {section("Dados")}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
          {field("Nome *", <input className="input" value={f.name} onChange={set("name")} autoFocus />, 2)}
          {field("Função", <input className="input" value={f.role_title} onChange={set("role_title")} placeholder="Ex.: Garçom, Cozinheiro" />)}
          {field("Setor", <select className="input" value={f.sector_id} onChange={set("sector_id")}>
            <option value="">Sem setor</option>
            {sectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>)}
          {field("Admissão", <input className="input" type="date" value={f.admission_date} onChange={set("admission_date")} />)}
          {field("Demissão", <input className="input" type="date" value={f.dismissal_date} onChange={set("dismissal_date")} />)}
          {field("Telefone (WhatsApp)", <input className="input" value={f.phone} onChange={set("phone")} placeholder="(86) 9 0000-0000" />)}
          <label style={{ display: "flex", alignItems: "center", gap: 8, alignSelf: "end", height: 34, fontSize: 13, color: "var(--fg-1)" }}>
            <input type="checkbox" checked={f.active} onChange={set("active")} /> Ativo na escala
          </label>
        </div>

        {section("Regra da escala")}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
          {REGIMES.map((r) => {
            const on = f.regime === r;
            const desc = { "6x1": "1 folga fixa + domingo no rodízio", "5x2": "2 folgas; no domingo de folga a 2ª vira trabalho", "12x36": "Dia sim, dia não · Turma 1 ou 2" }[r];
            return (
              <button key={r} type="button" onClick={() => setF((c) => ({ ...c, regime: r }))}
                style={{ textAlign: "left", padding: "10px 12px", borderRadius: 6, cursor: "pointer", border: `1px solid ${on ? "var(--accent-bright)" : "var(--line-strong)"}`, background: on ? "var(--accent-soft)" : "var(--bg-2)", color: "var(--fg-1)" }}>
                <div style={{ fontFamily: "var(--mono)", fontWeight: 600, color: on ? "var(--accent-bright)" : "var(--fg-0)" }}>{r}</div>
                <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>{desc}</div>
              </button>
            );
          })}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
          {f.regime === "12x36" ? (
            field("Turma", <select className="input" value={f.shift_team} onChange={set("shift_team")}><option value="1">Turma 1</option><option value="2">Turma 2</option></select>)
          ) : (<>
            {field("Folga fixa", daySelect("fixed_day_off"))}
            {f.regime === "5x2" ? field("2ª folga", daySelect("second_day_off")) : <div />}
            {field("Domingo de folga", <select className="input" value={f.sunday_off_every} onChange={set("sunday_off_every")}>
              <option value="0">Sem rodízio</option>
              <option value="2">1 a cada 2 domingos</option>
              <option value="3">1 a cada 3 domingos</option>
              <option value="4">1 a cada 4 domingos (3 + 1)</option>
            </select>)}
            {Number(f.sunday_off_every) > 0 ? field("Um domingo de folga do ciclo", <input className="input" type="date" value={f.sunday_off_anchor} onChange={set("sunday_off_anchor")} />) : <div />}
          </>)}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12 }}>
          {field("Entrada", <input className="input" type="time" value={f.start_time} onChange={set("start_time")} />)}
          {field("Saída", <input className="input" type="time" value={f.end_time} onChange={set("end_time")} />)}
          {field("Intervalo (min)", <input className="input" type="number" min="0" max="600" value={f.break_minutes} onChange={set("break_minutes")} />)}
        </div>

        <div style={{ background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 6, padding: "10px 12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 8 }}>
            <span style={{ color: "var(--fg-3)" }}>Prévia · próximas 4 semanas</span>
            <span style={{ fontFamily: "var(--mono)", color: "var(--accent-bright)" }}>≈ {fmtHours(weekly)}/semana</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 3 }}>
            {WEEKDAYS_SHORT.map((w) => <div key={w} style={{ textAlign: "center", fontSize: 10, color: "var(--fg-3)", fontFamily: "var(--mono)" }}>{w}</div>)}
            {preview.map((p) => (
              <div key={p.day} title={`${_escDayLabel(p.day)} · ${STATUS_META[p.status].label}`}
                style={{ height: 22, borderRadius: 3, display: "grid", placeItems: "center", fontSize: 10, fontFamily: "var(--mono)", fontWeight: 600, background: ESC_TONE[p.status].bg, color: ESC_TONE[p.status].fg }}>
                {p.day.slice(8, 10)}
              </div>
            ))}
          </div>
        </div>

        {field("Observações", <textarea className="input" rows={2} value={f.notes} onChange={set("notes")} style={{ resize: "vertical" }} />)}

        <div style={{ fontSize: 12, color: "var(--warn)", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 6, padding: "8px 12px" }}>
          Confirme regime, jornada e intervalos com o contador e a convenção coletiva. 12x36 exige acordo por escrito.
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ aba Grade
function EscalaGrid({ data, ym, setYm }) {
  const { members, sectors, overrides, setDay } = data;
  const [sector, setSector] = useState("all");   // "all" | sector id | "none"
  const [editing, setEditing] = useState(null); // { member, iso, cell }
  const today = todayIso();

  const active = members.filter((m) => m.active);
  const month = buildMonth(active, ym, overrides, sectors);
  const visibleSectors = sectorGroups(sectors, active)
    .filter((s) => active.some((m) => memberSectorId(m, sectors) === s.id))
    .map((s) => ({ ...s, key: s.id || "none" }));
  const groups = visibleSectors
    .filter((s) => sector === "all" || s.key === sector)
    .map((s) => ({ ...s, rows: month.rows.filter((r) => memberSectorId(r.member, sectors) === s.id) }));

  const kpis = [
    { label: "Colaboradores ativos", value: String(active.length), hint: `${REGIMES.filter((r) => active.some((m) => m.regime === r)).join(", ") || "—"}` },
    { label: "Escala automática", value: month.stats.autoPct == null ? "—" : `${month.stats.autoPct.toFixed(1).replace(".", ",")}%`, hint: `${month.stats.manual} ajuste(s) manual(is) no mês`, tone: "var(--accent-bright)" },
    { label: "Ausências no mês", value: String(month.stats.absence + month.stats.medical), hint: `${month.stats.absence} falta(s) · ${month.stats.medical} atestado(s)`, tone: (month.stats.absence + month.stats.medical) ? "var(--warn)" : undefined },
    { label: "Dias abaixo do mínimo", value: String(month.stats.lowDays), hint: sectors.length ? "soma dos setores" : "cadastre os setores e o mínimo", tone: month.stats.lowDays ? "var(--crit)" : "var(--accent-bright)" },
  ];

  if (active.length === 0) {
    return <div style={{ fontSize: 13, color: "var(--fg-3)", padding: "24px 0" }}>Nenhum colaborador ativo. Cadastre a equipe na aba <b>Colaboradores</b> — a grade do mês sai sozinha da regra de cada um.</div>;
  }

  const headCell = (iso) => {
    const isToday = iso === today;
    const isSun = weekday(iso) === 0;
    return { background: isToday ? "var(--warn-soft)" : (isSun ? "var(--bg-2)" : "transparent"), color: isToday ? "var(--warn)" : (isSun ? "var(--fg-0)" : "var(--fg-3)") };
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
        {kpis.map((k) => (
          <div key={k.label} className="card"><div className="card-body" style={{ padding: "12px 14px" }}>
            <div style={{ fontSize: 12, color: "var(--fg-3)" }}>{k.label}</div>
            <div style={{ fontFamily: "var(--mono)", fontSize: 22, fontWeight: 600, color: k.tone || "var(--fg-0)", margin: "4px 0 2px" }}>{k.value}</div>
            <div style={{ fontSize: 11.5, color: "var(--fg-3)" }}>{k.hint}</div>
          </div></div>
        ))}
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button className="btn" data-variant="ghost" data-size="sm" title="Mês anterior" onClick={() => setYm(_escShiftYm(ym, -1))}><I.Chevron size={13} style={{ transform: "rotate(90deg)" }} /></button>
          <div style={{ minWidth: 140, textAlign: "center", fontWeight: 600, color: "var(--fg-0)" }}>{_escYmLabel(ym)}</div>
          <button className="btn" data-variant="ghost" data-size="sm" title="Próximo mês" onClick={() => setYm(_escShiftYm(ym, 1))}><I.ChevronR size={13} /></button>
          {_escYm(today) !== ym && <button className="btn" data-variant="ghost" data-size="sm" onClick={() => setYm(_escYm(today))}>Hoje</button>}
          <div style={{ display: "flex", gap: 4, marginLeft: 8 }}>
            {[{ key: "all", name: "Todos" }, ...visibleSectors].map((s) => (
              <button key={s.key} className="btn" data-size="sm" data-variant={sector === s.key ? "primary" : "ghost"} onClick={() => setSector(s.key)}>{s.name}</button>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11.5, color: "var(--fg-3)" }}>
          {STATUSES.map((s) => (
            <span key={s} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ minWidth: 22, height: 16, borderRadius: 3, display: "inline-grid", placeItems: "center", fontFamily: "var(--mono)", fontSize: 9.5, fontWeight: 700, background: ESC_TONE[s].bg, color: ESC_TONE[s].fg }}>{STATUS_META[s].code}</span>
              {STATUS_META[s].label}
            </span>
          ))}
        </div>
      </div>

      <div className="card" style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "separate", borderSpacing: 0, width: "100%", minWidth: 220 + month.days.length * 30, fontSize: 12 }}>
          <thead>
            <tr>
              <th style={{ position: "sticky", left: 0, zIndex: 2, background: "var(--bg-1)", textAlign: "left", padding: "8px 12px", minWidth: 210, borderBottom: "1px solid var(--line)", color: "var(--fg-3)", fontFamily: "var(--mono)", fontSize: 10.5, letterSpacing: "0.06em", fontWeight: 500 }}>COLABORADOR</th>
              {month.days.map((iso) => (
                <th key={iso} style={{ padding: "4px 0", minWidth: 30, borderBottom: "1px solid var(--line)", fontWeight: 500, textAlign: "center", ...headCell(iso) }}>
                  <div style={{ fontSize: 9.5, fontFamily: "var(--mono)" }}>{WEEKDAYS_SHORT[weekday(iso)]}</div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{+iso.slice(8, 10)}</div>
                </th>
              ))}
              <th style={{ padding: "4px 10px", borderBottom: "1px solid var(--line)", color: "var(--fg-3)", fontWeight: 500, fontSize: 11, textAlign: "right", whiteSpace: "nowrap" }}>h/sem</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <React.Fragment key={g.key}>
                <tr><td colSpan={month.days.length + 2} style={{ position: "sticky", left: 0, padding: "10px 12px 4px", fontWeight: 600, color: "var(--fg-0)", background: "var(--bg-1)" }}>{g.name} <span style={{ color: "var(--fg-4)", fontWeight: 500 }}>({g.rows.length})</span></td></tr>
                {g.rows.map((r) => (
                  <tr key={r.member.id}>
                    <th style={{ position: "sticky", left: 0, zIndex: 1, background: "var(--bg-1)", textAlign: "left", padding: "3px 12px", borderTop: "1px solid var(--line-soft)", fontWeight: 400 }}>
                      <div style={{ color: "var(--fg-0)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 200 }}>{r.member.name}</div>
                      <div style={{ color: "var(--fg-3)", fontSize: 11, whiteSpace: "nowrap" }}>{r.member.role_title || "—"} · <span style={{ fontFamily: "var(--mono)" }}>{r.member.regime}</span> · {escRuleSummary(r.member)}</div>
                    </th>
                    {r.cells.map((c) => {
                      const tone = ESC_TONE[c.status];
                      const out = c.status === "none";
                      return (
                        <td key={c.day} style={{ padding: 2, borderTop: "1px solid var(--line-soft)", background: c.day === today ? "var(--warn-soft)" : undefined }}>
                          <button type="button" disabled={out} onClick={() => setEditing({ member: r.member, iso: c.day, cell: c })}
                            title={`${r.member.name} · ${_escDayLabel(c.day)} · ${STATUS_META[c.status].label}${c.manual ? " (ajuste manual)" : ""}${c.note ? ` — ${c.note}` : ""}`}
                            style={{ position: "relative", width: "100%", height: 26, borderRadius: 3, border: 0, cursor: out ? "default" : "pointer", background: tone.bg, color: tone.fg, fontFamily: "var(--mono)", fontSize: 10, fontWeight: 700 }}>
                            {STATUS_META[c.status].code}
                            {c.manual && <span aria-hidden="true" style={{ position: "absolute", top: 2, right: 2, width: 5, height: 5, borderRadius: "50%", background: "var(--fg-0)" }} />}
                          </button>
                        </td>
                      );
                    })}
                    <td style={{ padding: "3px 10px", borderTop: "1px solid var(--line-soft)", textAlign: "right", fontFamily: "var(--mono)", color: "var(--fg-1)" }}>{fmtHours(r.weeklyHours)}</td>
                  </tr>
                ))}
              </React.Fragment>
            ))}
            <tr><td colSpan={month.days.length + 2} style={{ position: "sticky", left: 0, padding: "12px 12px 4px", borderTop: "1px solid var(--line-strong)", color: "var(--fg-3)", fontFamily: "var(--mono)", fontSize: 10.5, letterSpacing: "0.06em", background: "var(--bg-1)" }}>COBERTURA DO DIA (pessoas trabalhando)</td></tr>
            {month.coverage.filter((c) => c.hasPeople && (sector === "all" || (c.sector || "none") === sector)).map((cv) => (
              <tr key={cv.sector || "none"}>
                <th style={{ position: "sticky", left: 0, zIndex: 1, background: "var(--bg-1)", textAlign: "left", padding: "3px 12px", fontWeight: 400, color: "var(--fg-1)" }}>{cv.label}</th>
                {cv.perDay.map((n, j) => {
                  const low = cv.low[j];
                  return <td key={j} title={cv.mins[j] ? `${n} de ${cv.mins[j]} mínimo` : `${n} · sem mínimo`} style={{ textAlign: "center", fontFamily: "var(--mono)", fontSize: 11, fontWeight: 600, padding: 2, color: low ? "var(--crit)" : "var(--fg-3)", background: low ? "var(--crit-soft)" : undefined }}>{cv.mins[j] ? `${n}/${cv.mins[j]}` : n}</td>;
                })}
                <td />
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ fontSize: 12, color: "var(--fg-3)" }}>
        Ponto no canto = ajuste manual sobre a regra. Clique numa célula para lançar falta, atestado, férias ou trocar a folga.
      </div>

      {editing && (
        <EscalaDayModal member={editing.member} iso={editing.iso} cell={editing.cell}
          onClose={() => setEditing(null)}
          onSave={(st, note) => setDay(editing.member, editing.iso, st, note)} />
      )}
    </div>
  );
}

// ---------------------------------------------------- aba Colaboradores
function EscalaMembers({ data }) {
  const { tid, members, sectors, reloadMembers } = data;
  const [modal, setModal] = useState(null);   // null | "new" | member
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [showInactive, setShowInactive] = useState(false);

  const save = async (payload) => {
    const isEdit = modal && modal !== "new";
    const { error } = isEdit ? await dbStaffUpdate(modal.id, payload) : await dbStaffInsert(tid, payload);
    if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
    window.showToast?.(isEdit ? "Colaborador atualizado." : "Colaborador cadastrado.", { tone: "ok" });
    setModal(null);
    await reloadMembers();
  };
  const remove = async () => {
    if (busy || !confirm) return;
    setBusy(true);
    const { error } = await dbStaffDelete(confirm.id);
    setBusy(false);
    if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
    window.showToast?.("Colaborador excluído.", { tone: "ok" });
    setConfirm(null);
    await reloadMembers();
  };

  const rows = members
    .filter((m) => showInactive || m.active)
    .filter((m) => !q.trim() || `${m.name} ${m.role_title || ""}`.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <input className="input" style={{ width: 260 }} placeholder="Buscar colaborador…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--fg-2)" }}>
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Mostrar inativos
        </label>
        <button className="btn" data-variant="primary" data-size="sm" style={{ marginLeft: "auto" }} onClick={() => setModal("new")}><I.Plus size={13} /> Novo colaborador</button>
      </div>

      {rows.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--fg-3)", padding: "20px 0" }}>{members.length === 0 ? "Nenhum colaborador ainda. Cadastre o primeiro." : "Nenhum colaborador corresponde ao filtro."}</div>
      ) : (
        <div className="card" style={{ overflowX: "auto" }}><div className="card-body" style={{ padding: 0 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 820 }}>
            <thead>
              <tr style={{ textAlign: "left", color: "var(--fg-3)", fontSize: 11.5, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                <th style={{ padding: "10px 14px" }}>Nome</th>
                <th style={{ padding: "10px 14px" }}>Setor</th>
                <th style={{ padding: "10px 14px" }}>Regime</th>
                <th style={{ padding: "10px 14px" }}>Regra</th>
                <th style={{ padding: "10px 14px" }}>Horário</th>
                <th style={{ padding: "10px 14px" }}>Status</th>
                <th style={{ padding: "10px 14px", width: 84 }}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id} style={{ borderTop: "1px solid var(--line)", opacity: m.active ? 1 : 0.55 }}>
                  <td style={{ padding: "10px 14px" }}>
                    <div style={{ color: "var(--fg-0)" }}>{m.name}</div>
                    <div style={{ color: "var(--fg-3)", fontSize: 11.5 }}>{m.role_title || "—"}</div>
                  </td>
                  <td style={{ padding: "10px 14px", color: memberSectorId(m, sectors) ? "var(--fg-1)" : "var(--fg-3)" }}>{escSectorName(m, sectors)}</td>
                  <td style={{ padding: "10px 14px", fontFamily: "var(--mono)", color: "var(--fg-1)" }}>{m.regime}</td>
                  <td style={{ padding: "10px 14px", color: "var(--fg-1)" }}>{escRuleSummary(m)}</td>
                  <td style={{ padding: "10px 14px", fontFamily: "var(--mono)", color: "var(--fg-1)" }}>{escHoursLabel(m)}{m.break_minutes ? <span style={{ color: "var(--fg-3)" }}> ({m.break_minutes} min)</span> : null}</td>
                  <td style={{ padding: "10px 14px", color: m.active ? "var(--accent-bright)" : "var(--fg-3)" }}>{m.dismissal_date ? `Saiu ${m.dismissal_date.slice(8, 10)}/${m.dismissal_date.slice(5, 7)}` : (m.active ? "Ativo" : "Inativo")}</td>
                  <td style={{ padding: "10px 14px" }}>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <button className="btn" data-variant="ghost" data-size="sm" title="Editar" onClick={() => setModal(m)}><I.Edit size={13} /></button>
                      <button className="btn" data-variant="ghost" data-size="sm" title="Excluir" onClick={() => setConfirm(m)}><I.Trash size={13} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div>
      )}

      {modal && <EscalaMemberModal initial={modal === "new" ? null : modal} sectors={sectors} onClose={() => setModal(null)} onSave={save} />}
      <ConfirmDialog open={!!confirm} title="Excluir colaborador"
        message={confirm ? `Excluir ${confirm.name}? Os ajustes da escala dele também somem. Para manter o histórico, prefira desmarcar "Ativo" ou informar a demissão.` : ""}
        confirmLabel={busy ? "Excluindo…" : "Excluir"} busy={busy}
        onConfirm={remove} onCancel={() => !busy && setConfirm(null)} />
    </div>
  );
}

// ---------------------------------------------------- modal: setor
// Nome + mínimo de pessoas trabalhando em cada dia da semana (DOM..SÁB).
function EscalaSectorModal({ initial, onClose, onSave }) {
  const [name, setName] = useState(initial?.name || "");
  const [mins, setMins] = useState(() => (initial?.min_by_weekday || [0, 0, 0, 0, 0, 0, 0]).map((n) => String(n ?? 0)));
  const [all, setAll] = useState("");
  const [saving, setSaving] = useState(false);
  const clamp = (v) => Math.max(0, Math.min(99, parseInt(v, 10) || 0));
  const submit = async () => {
    if (saving) return;
    if (!name.trim()) { window.showToast?.("Informe o nome do setor.", { tone: "warn" }); return; }
    setSaving(true);
    try { await onSave({ name: name.trim(), min_by_weekday: mins.map(clamp) }); } finally { setSaving(false); }
  };
  return (
    <Modal title={initial ? "Editar setor" : "Novo setor"} width={560}
      subtitle="Mínimo de pessoas trabalhando no setor em cada dia da semana. 0 = sem mínimo."
      onClose={saving ? undefined : onClose}
      footer={<>
        <button type="button" className="btn" data-variant="ghost" onClick={onClose} disabled={saving}>Cancelar</button>
        <button type="button" className="btn" data-variant="primary" onClick={submit} disabled={saving}>{saving ? "Salvando…" : "Salvar setor"}</button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span style={{ fontSize: 12, color: "var(--fg-2)" }}>Nome do setor *</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Cozinha, Salão, Bar, Entregas" autoFocus />
        </label>
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, color: "var(--fg-2)" }}>Mínimo por dia</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--fg-3)" }}>
              Todos os dias:
              <input className="input" type="number" min="0" max="99" value={all} onChange={(e) => setAll(e.target.value)} style={{ width: 64 }} />
              <button type="button" className="btn" data-variant="ghost" data-size="sm" disabled={all === ""} onClick={() => setMins(Array(7).fill(String(clamp(all))))}>Aplicar</button>
            </span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 6 }}>
            {WEEKDAYS_SHORT.map((w, i) => (
              <label key={w} style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "stretch" }}>
                <span style={{ fontSize: 10.5, fontFamily: "var(--mono)", color: i === 0 ? "var(--fg-0)" : "var(--fg-3)", textAlign: "center" }}>{w}</span>
                <input className="input" type="number" min="0" max="99" value={mins[i]} style={{ textAlign: "center", padding: "0 4px" }}
                  onChange={(e) => setMins((cur) => cur.map((v, j) => (j === i ? e.target.value : v)))} />
              </label>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------ aba Setores
function EscalaSectors({ data }) {
  const { tid, sectors, members, reloadSectors, reloadMembers } = data;
  const [modal, setModal] = useState(null);   // null | "new" | sector
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);

  const countOf = (id) => members.filter((m) => m.active && m.sector_id === id).length;
  const noSector = members.filter((m) => m.active && !memberSectorId(m, sectors)).length;

  const save = async (payload) => {
    const isEdit = modal && modal !== "new";
    const position = isEdit ? undefined : (sectors.reduce((mx, s) => Math.max(mx, s.position), -1) + 1);
    const { error } = isEdit ? await dbStaffUpdateSector(modal.id, payload) : await dbStaffInsertSector(tid, { ...payload, position });
    if (error) { window.showToast?.(escSectorError(error), { tone: "crit" }); return; }
    window.showToast?.(isEdit ? "Setor atualizado." : "Setor criado.", { tone: "ok" });
    setModal(null);
    await reloadSectors();
  };
  const remove = async () => {
    if (busy || !confirm) return;
    setBusy(true);
    const { error } = await dbStaffDeleteSector(confirm.id);
    setBusy(false);
    if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
    window.showToast?.("Setor excluído.", { tone: "ok" });
    setConfirm(null);
    await Promise.all([reloadSectors(), reloadMembers()]);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontSize: 13, color: "var(--fg-2)", lineHeight: 1.6, flex: "1 1 320px" }}>
          Crie os setores da unidade e defina quantas pessoas precisam estar trabalhando em cada dia da semana. A grade marca em vermelho os dias abaixo do mínimo.
        </div>
        <button className="btn" data-variant="primary" data-size="sm" onClick={() => setModal("new")}><I.Plus size={13} /> Novo setor</button>
      </div>

      {sectors.length === 0 ? (
        <div style={{ fontSize: 13, color: "var(--fg-3)", padding: "20px 0" }}>Nenhum setor ainda. Crie o primeiro (ex.: Cozinha, Salão, Bar).</div>
      ) : (
        <div className="card" style={{ overflowX: "auto" }}><div className="card-body" style={{ padding: 0 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, minWidth: 640 }}>
            <thead>
              <tr style={{ textAlign: "left", color: "var(--fg-3)", fontSize: 11.5, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                <th style={{ padding: "10px 14px" }}>Setor</th>
                {WEEKDAYS_SHORT.map((w) => <th key={w} style={{ padding: "10px 6px", textAlign: "center", fontFamily: "var(--mono)", fontSize: 10.5 }}>{w}</th>)}
                <th style={{ padding: "10px 14px", textAlign: "right" }}>Ativos</th>
                <th style={{ padding: "10px 14px", width: 84 }}></th>
              </tr>
            </thead>
            <tbody>
              {sectors.map((s) => (
                <tr key={s.id} style={{ borderTop: "1px solid var(--line)" }}>
                  <td style={{ padding: "10px 14px", color: "var(--fg-0)" }}>{s.name}</td>
                  {(s.min_by_weekday || []).map((n, i) => (
                    <td key={i} style={{ padding: "10px 6px", textAlign: "center", fontFamily: "var(--mono)", color: n ? "var(--fg-0)" : "var(--fg-4)" }}>{n || "—"}</td>
                  ))}
                  <td style={{ padding: "10px 14px", textAlign: "right", fontFamily: "var(--mono)", color: "var(--fg-1)" }}>{countOf(s.id)}</td>
                  <td style={{ padding: "10px 14px" }}>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <button className="btn" data-variant="ghost" data-size="sm" title="Editar" onClick={() => setModal(s)}><I.Edit size={13} /></button>
                      <button className="btn" data-variant="ghost" data-size="sm" title="Excluir" onClick={() => setConfirm(s)}><I.Trash size={13} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div></div>
      )}
      {noSector > 0 && <div style={{ fontSize: 12, color: "var(--warn)" }}>{noSector} colaborador(es) ativo(s) sem setor — defina na aba Colaboradores.</div>}

      {modal && <EscalaSectorModal initial={modal === "new" ? null : modal} onClose={() => setModal(null)} onSave={save} />}
      <ConfirmDialog open={!!confirm} title="Excluir setor"
        message={confirm ? `Excluir o setor ${confirm.name}?${countOf(confirm.id) ? ` Os ${countOf(confirm.id)} colaborador(es) dele ficam "Sem setor" (ninguém é apagado).` : ""}` : ""}
        confirmLabel={busy ? "Excluindo…" : "Excluir"} busy={busy}
        onConfirm={remove} onCancel={() => !busy && setConfirm(null)} />
    </div>
  );
}

// ------------------------------------------------------- "em breve"
function EscalaSoon({ title, lines }) {
  return (
    <div style={{ maxWidth: 560, margin: "8px auto 0", textAlign: "center", padding: "32px 28px", background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 10 }}>
      <h2 style={{ fontSize: 17, fontWeight: 600, margin: "0 0 10px", color: "var(--fg-0)" }}>
        {title} <span style={{ fontSize: 11, fontWeight: 600, color: "var(--info)", background: "var(--info-soft)", border: "1px solid var(--info-line)", borderRadius: 999, padding: "2px 8px", marginLeft: 6, verticalAlign: "middle" }}>em breve</span>
      </h2>
      {lines.map((l, i) => <p key={i} style={{ fontSize: 13, color: "var(--fg-2)", lineHeight: 1.6, margin: i === 0 ? "0 0 8px" : 0 }}>{l}</p>)}
    </div>
  );
}

const ESC_VIEWS = [
  { id: "grade",     label: "Grade do mês" },
  { id: "pessoas",   label: "Colaboradores" },
  { id: "setores",   label: "Setores" },
  { id: "pedidos",   label: "Pedidos de folga", soon: true },
  { id: "banco",     label: "Banco de horas",   soon: true },
];

const ESC_SOON_TEXT = {
  pedidos: ["O colaborador vai pedir folga de feriado ou do banco de horas pelo celular, e o gerente aprova checando a cobertura do dia.", "Depende do portal do colaborador (acesso próprio por link/WhatsApp), próxima fase."],
  banco: ["Saldo de horas por colaborador: hora extra e feriado trabalhado viram crédito, folga concedida vira débito.", "Depende do registro de ponto (entrada/saída realizadas), próxima fase."],
};

function Escala() {
  const [ym, setYm] = useState(() => todayIso().slice(0, 7));
  const [view, setView] = useState("grade");
  const data = useEscalaData(ym);

  if (data.loading) return <PageLoading label="Carregando escala…" variant="table" hint="" />;
  if (!data.dbStatus.isOnline || !data.tid) {
    return (
      <div style={{ padding: "24px 28px" }}>
        <div style={{ fontSize: 12.5, color: "var(--warn)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 4 }}>A Escala só fica disponível com Supabase online.</div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "20px 28px 0" }}>
        <div className="h-eyebrow" style={{ marginBottom: 6 }}>Pessoas · Escala</div>
        <h1 className="h-title">Escala da unidade</h1>
        <div style={{ display: "flex", gap: 2, borderBottom: "1px solid var(--line)", marginTop: 14, flexWrap: "wrap" }}>
          {ESC_VIEWS.map((v) => (
            <button key={v.id} onClick={() => setView(v.id)}
              style={{ background: "none", border: "none", cursor: "pointer", padding: "8px 14px", fontSize: 13, marginBottom: -1, color: view === v.id ? "var(--fg-0)" : "var(--fg-3)", fontWeight: view === v.id ? 600 : 400, borderBottom: view === v.id ? "2px solid var(--accent-bright)" : "2px solid transparent", display: "inline-flex", alignItems: "center", gap: 6 }}>
              {v.label}
              {v.soon && <span style={{ fontSize: 9.5, fontWeight: 600, color: "var(--info)", background: "var(--info-soft)", border: "1px solid var(--info-line)", borderRadius: 999, padding: "1px 6px" }}>em breve</span>}
            </button>
          ))}
        </div>
      </div>
      <div style={{ flex: 1, overflow: "auto", padding: "20px 28px 32px" }}>
        {view === "grade"     && <EscalaGrid data={data} ym={ym} setYm={setYm} />}
        {view === "pessoas"   && <EscalaMembers data={data} />}
        {view === "setores"   && <EscalaSectors data={data} />}
        {view === "pedidos"   && <EscalaSoon title="Pedidos de folga" lines={ESC_SOON_TEXT.pedidos} />}
        {view === "banco"     && <EscalaSoon title="Banco de horas" lines={ESC_SOON_TEXT.banco} />}
      </div>
    </div>
  );
}

// Compartilhados com page-mobile-escala.jsx (lidos lazy via window).
Object.assign(window, { Escala, useEscalaData, escRuleSummary, escHoursLabel, escSectorName, escSectorError, ESC_TONE, ESC_SOON_TEXT, EscalaSectorModal });

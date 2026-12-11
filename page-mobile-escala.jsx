// page-mobile-escala.jsx — Escala no celular (≤480px).
// Abas: Dia (quem trabalha hoje + cobertura; toque no card lança falta/atestado/
// troca de folga) · Equipe (cadastro + regra) · Setores (CRUD + mínimo por dia) ·
// Folgas ("em breve", como no desktop). Dados/hook compartilhados com
// page-escala.jsx via window (useEscalaData, escRuleSummary…). Só online.

import {
  STATUSES, STATUS_META, REGIMES, WEEKDAYS_SHORT, WEEKDAYS_LONG,
  dayStatus, weekday, isoAdd, dailyMinutes, sectorGroups, memberSectorId, sectorMinFor,
  memberFormInit, memberFormError, memberFormPayload, rulePreview, todayIso, fmtHours,
} from "./lib-escala.js";

const _mesDayLabel = (iso) => `${WEEKDAYS_LONG[weekday(iso)]}, ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function MobileEscala() {
  const [day, setDay] = useState(todayIso);
  const [view, setView] = useState("day");
  const data = window.useEscalaData(day.slice(0, 7));
  const [editDay, setEditDay] = useState(null);      // { member, cell }
  const [editMember, setEditMember] = useState(null); // { initial } | { create: true }

  if (data.loading) return <PageLoading label="Carregando escala…" variant="cards" />;
  if (!data.dbStatus.isOnline || !data.tid) {
    return <MobilePage><div style={{ padding: 24 }}><div style={{ fontSize: 12.5, color: "var(--warn)", padding: "12px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 8 }}>A Escala só fica disponível com Supabase online.</div></div></MobilePage>;
  }

  const TONE = window.ESC_TONE;
  const active = data.members.filter((m) => m.active);
  const weekStart = isoAdd(day, -weekday(day));
  const week = Array.from({ length: 7 }, (_, i) => isoAdd(weekStart, i));
  const today = todayIso();

  const saveMember = async (payload, id) => {
    const { error } = id ? await dbStaffUpdate(id, payload) : await dbStaffInsert(data.tid, payload);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
    await data.reloadMembers();
    window.showToast?.(id ? "Colaborador atualizado" : "Colaborador cadastrado", { tone: "ok" });
    return true;
  };
  const deleteMember = async (id) => {
    const { error } = await dbStaffDelete(id);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return false; }
    await data.reloadMembers();
    window.showToast?.("Colaborador excluído", { tone: "warn" });
    return true;
  };

  return (
    <MobilePage>
      <SegTabs value={view} onChange={setView} options={[
        { id: "day", label: "Dia" },
        { id: "team", label: "Equipe", count: active.length },
        { id: "sectors", label: "Setores" },
        { id: "soon", label: "Folgas" },
      ]} />

      {view === "day" && (
        <>
          <div style={{ padding: "10px 14px 8px", borderBottom: "1px solid var(--line)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button aria-label="Semana anterior" onClick={() => setDay(isoAdd(day, -7))} style={{ width: 32, height: 56, borderRadius: 8, background: "transparent", border: "1px solid var(--line)", color: "var(--fg-2)", display: "grid", placeItems: "center" }}><I.Chevron size={14} style={{ transform: "rotate(90deg)" }} /></button>
              <div style={{ flex: 1, display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 4 }}>
                {week.map((iso) => {
                  const on = iso === day;
                  return (
                    <button key={iso} onClick={() => setDay(iso)} style={{ height: 56, borderRadius: 8, border: `1px solid ${on ? "var(--accent-line)" : "var(--line)"}`, background: on ? "var(--accent-soft)" : "var(--bg-1)", color: on ? "var(--accent-bright)" : (iso === today ? "var(--warn)" : "var(--fg-1)"), display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2 }}>
                      <span style={{ fontSize: 9.5, fontVariantNumeric: "tabular-nums" }}>{WEEKDAYS_SHORT[weekday(iso)]}</span>
                      <span style={{ fontSize: 16, fontWeight: 600 }}>{+iso.slice(8, 10)}</span>
                    </button>
                  );
                })}
              </div>
              <button aria-label="Próxima semana" onClick={() => setDay(isoAdd(day, 7))} style={{ width: 32, height: 56, borderRadius: 8, background: "transparent", border: "1px solid var(--line)", color: "var(--fg-2)", display: "grid", placeItems: "center" }}><I.ChevronR size={14} /></button>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 8, fontSize: 12.5, color: "var(--fg-2)" }}>
              <span>{_mesDayLabel(day)}</span>
              {day !== today && <button onClick={() => setDay(today)} style={{ background: "none", border: "none", color: "var(--accent-bright)", fontSize: 12.5, fontWeight: 600, padding: "6px 0" }}>Hoje</button>}
            </div>
          </div>

          <MobileScroll style={{ padding: "12px 14px" }}>
            {active.length === 0 ? (
              <div style={{ textAlign: "center", padding: "40px 12px", color: "var(--fg-3)", fontSize: 13 }}>Nenhum colaborador ativo. Cadastre a equipe na aba Equipe.</div>
            ) : (() => {
              const sectors = sectorGroups(data.sectors, active)
                .filter((s) => active.some((m) => memberSectorId(m, data.sectors) === s.id))
                .map((s) => ({ ...s, key: s.id || "none" }));
              const inSector = (m, s) => memberSectorId(m, data.sectors) === s.id;
              const cells = active.map((m) => ({ m, c: dayStatus(m, day, data.overrides) })).filter((x) => x.c.status !== "none");
              return (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(3, sectors.length)}, minmax(0, 1fr))`, gap: 8, marginBottom: 14 }}>
                    {sectors.map((s) => {
                      const n = cells.filter((x) => inSector(x.m, s) && x.c.status === "work").length;
                      const min = sectorMinFor(s, day);
                      const low = min && n < min;
                      return (
                        <div key={s.key} style={{ padding: 10, borderRadius: 10, background: low ? "var(--crit-soft)" : "var(--bg-1)", border: `1px solid ${low ? "var(--crit-line)" : "var(--line)"}` }}>
                          <div style={{ fontSize: 11, color: "var(--fg-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.name}</div>
                          <div style={{ fontVariantNumeric: "tabular-nums", fontSize: 20, fontWeight: 600, color: low ? "var(--crit)" : "var(--fg-0)" }}>{n}<span style={{ fontSize: 12, color: "var(--fg-4)" }}>{min ? `/${min}` : ""}</span></div>
                        </div>
                      );
                    })}
                  </div>
                  {sectors.map((s) => (
                    <div key={s.key} style={{ marginBottom: 14 }}>
                      <MSectionLabel>{s.name}</MSectionLabel>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
                        {cells.filter((x) => inSector(x.m, s)).map(({ m, c }) => (
                          <MobileCard key={m.id} onClick={() => setEditDay({ member: m, cell: c })}>
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 14.5, color: "var(--fg-0)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.name}</div>
                                <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>{m.role_title || "—"} · {m.regime} · {c.status === "work" ? window.escHoursLabel(m) : "—"}</div>
                              </div>
                              <span style={{ flexShrink: 0, position: "relative", padding: "4px 10px", borderRadius: 12, background: TONE[c.status].bg, color: TONE[c.status].fg, fontSize: 12, fontWeight: 600 }}>
                                {STATUS_META[c.status].label}
                                {c.manual && <span aria-hidden="true" style={{ position: "absolute", top: -2, right: -2, width: 7, height: 7, borderRadius: "50%", background: "var(--fg-0)" }} />}
                              </span>
                            </div>
                          </MobileCard>
                        ))}
                      </div>
                    </div>
                  ))}
                  <div style={{ fontSize: 11.5, color: "var(--fg-3)", textAlign: "center", padding: "4px 0 12px" }}>Toque num colaborador para lançar falta, atestado, férias ou trocar a folga.</div>
                </>
              );
            })()}
          </MobileScroll>
        </>
      )}

      {view === "team" && (
        <>
          <MobileScroll style={{ padding: "12px 14px" }}>
            {data.members.length === 0 ? <div style={{ textAlign: "center", padding: "40px 12px", color: "var(--fg-3)", fontSize: 13 }}>Nenhum colaborador ainda.</div>
              : <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {data.members.map((m) => (
                  <MobileCard key={m.id} onClick={() => setEditMember({ initial: m })} style={{ opacity: m.active ? 1 : 0.55 }}>
                    <div style={{ fontSize: 14.5, color: "var(--fg-0)", fontWeight: 500 }}>{m.name}{!m.active && <span style={{ fontSize: 11, color: "var(--fg-3)", marginLeft: 6 }}>inativo</span>}</div>
                    <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>{m.role_title || "—"} · {window.escSectorName(m, data.sectors)} · <span style={{ fontVariantNumeric: "tabular-nums" }}>{m.regime}</span></div>
                    <div style={{ fontSize: 11.5, color: "var(--fg-2)", marginTop: 4 }}>{window.escRuleSummary(m)} · {window.escHoursLabel(m)}</div>
                  </MobileCard>
                ))}
              </div>}
          </MobileScroll>
          <MobileBottomBar><MPrimaryButton onClick={() => setEditMember({ create: true })}><I.Plus size={16} />Novo colaborador</MPrimaryButton></MobileBottomBar>
        </>
      )}

      {view === "sectors" && <MobileEscalaSectors data={data} />}

      {view === "soon" && (
        <MobileScroll style={{ padding: "24px 16px" }}>
          {[["Pedidos de folga", window.ESC_SOON_TEXT.pedidos], ["Banco de horas", window.ESC_SOON_TEXT.banco]].map(([t, lines]) => (
            <div key={t} style={{ textAlign: "center", padding: "20px 12px" }}>
              <span style={{ fontSize: 11, fontWeight: 600, color: "var(--info)", background: "var(--info-soft)", border: "1px solid var(--info-line)", borderRadius: 999, padding: "3px 10px" }}>em breve</span>
              <div style={{ fontSize: 15, fontWeight: 600, color: "var(--fg-0)", margin: "12px 0 8px" }}>{t}</div>
              <div style={{ fontSize: 13, color: "var(--fg-2)", lineHeight: 1.6 }}>{lines[0]}</div>
            </div>
          ))}
        </MobileScroll>
      )}

      {editDay && (
        <MobileEscalaDaySheet member={editDay.member} iso={day} cell={editDay.cell}
          onClose={() => setEditDay(null)}
          onSave={(st, note) => data.setDay(editDay.member, day, st, note)} />
      )}
      {editMember && (
        <MobileEscalaMemberSheet initial={editMember.initial || null} sectors={data.sectors}
          onClose={() => setEditMember(null)}
          onSave={async (p) => { const ok = await saveMember(p, editMember.initial?.id || null); if (ok) setEditMember(null); }}
          onDelete={editMember.initial ? async () => { const ok = await deleteMember(editMember.initial.id); if (ok) setEditMember(null); } : null} />
      )}
    </MobilePage>
  );
}

function MobileEscalaDaySheet({ member, iso, cell, onClose, onSave }) {
  const TONE = window.ESC_TONE;
  const [status, setStatus] = useState(cell.status);
  const [note, setNote] = useState(cell.note || "");
  const [saving, setSaving] = useState(false);
  const submit = async (st) => {
    if (saving) return;
    setSaving(true);
    try { const ok = await onSave(st, note.trim()); if (ok) onClose(); } finally { setSaving(false); }
  };
  return (
    <BottomSheet title={member.name} subtitle={`${_mesDayLabel(iso)} · pela regra: ${STATUS_META[cell.rule].label}`} onClose={saving ? undefined : onClose}
      footer={<MPrimaryButton onClick={() => submit(status)} loading={saving}>Salvar</MPrimaryButton>}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, marginBottom: 14 }}>
        {STATUSES.map((s) => (
          <button key={s} onClick={() => setStatus(s)} disabled={saving}
            style={{ height: 48, borderRadius: 10, border: status === s ? "2px solid var(--fg-0)" : "1px solid var(--line)", background: TONE[s].bg, color: TONE[s].fg, fontSize: 14, fontWeight: 600 }}>
            {STATUS_META[s].label}
          </button>
        ))}
      </div>
      <MField label="Observação (opcional)"><input value={note} onChange={(e) => setNote(e.target.value)} style={mInput} /></MField>
      {cell.manual && (
        <button onClick={() => submit(null)} disabled={saving} style={{ width: "100%", height: 46, borderRadius: 10, background: "transparent", border: "1px solid var(--line-strong)", color: "var(--fg-1)", fontSize: 14, fontWeight: 600 }}>
          {saving ? "Carregando…" : "Voltar à regra"}
        </button>
      )}
    </BottomSheet>
  );
}

function MobileEscalaMemberSheet({ initial, sectors, onClose, onSave, onDelete }) {
  const [f, setF] = useState(() => memberFormInit(initial, todayIso(), sectors[0]?.id));
  const [saving, setSaving] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const set = (k) => (e) => setF((cur) => ({ ...cur, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const payload = memberFormPayload(f);
  const preview = rulePreview(payload, todayIso());
  const dm = dailyMinutes(payload);
  const weekly = dm == null ? null : (preview.filter((p) => p.status === "work").length * dm / 60) / 4;
  const TONE = window.ESC_TONE;

  const submit = async () => {
    if (saving) return;
    const err = memberFormError(f);
    if (err) { window.showToast?.(err, { tone: "warn" }); return; }
    setSaving(true);
    try { await onSave(payload); } finally { setSaving(false); }
  };
  const del = async () => { if (deleting) return; setDeleting(true); try { await onDelete(); } finally { setDeleting(false); } };
  const daySelect = (k) => <select value={f[k]} onChange={set(k)} style={mInput}>{WEEKDAYS_LONG.map((d, i) => <option key={i} value={String(i)}>{d}</option>)}</select>;

  return (
    <FullSheet title={initial ? "Editar colaborador" : "Novo colaborador"} onBack={saving ? undefined : onClose}
      footer={<MPrimaryButton onClick={submit} loading={saving} disabled={!f.name.trim()}>{initial ? "Salvar" : "Cadastrar"}</MPrimaryButton>}>
      <MField label="Nome"><input value={f.name} onChange={set("name")} autoFocus style={mInput} /></MField>
      <MField label="Função"><input value={f.role_title} onChange={set("role_title")} placeholder="Ex.: Garçom, Cozinheiro" style={mInput} /></MField>
      <MField label="Setor"><select value={f.sector_id} onChange={set("sector_id")} style={mInput}><option value="">Sem setor</option>{sectors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></MField>
      <MField label="Regime"><select value={f.regime} onChange={set("regime")} style={mInput}>{REGIMES.map((r) => <option key={r} value={r}>{r}</option>)}</select></MField>
      {f.regime === "12x36" ? (
        <MField label="Turma"><select value={f.shift_team} onChange={set("shift_team")} style={mInput}><option value="1">Turma 1</option><option value="2">Turma 2</option></select></MField>
      ) : (<>
        <MField label="Folga fixa">{daySelect("fixed_day_off")}</MField>
        {f.regime === "5x2" && <MField label="2ª folga" hint="Na semana do domingo de folga, a 2ª folga vira trabalho.">{daySelect("second_day_off")}</MField>}
        <MField label="Domingo de folga"><select value={f.sunday_off_every} onChange={set("sunday_off_every")} style={mInput}>
          <option value="0">Sem rodízio</option><option value="2">1 a cada 2 domingos</option><option value="3">1 a cada 3 domingos</option><option value="4">1 a cada 4 domingos (3 + 1)</option>
        </select></MField>
        {Number(f.sunday_off_every) > 0 && <MField label="Um domingo de folga do ciclo"><input type="date" value={f.sunday_off_anchor} onChange={set("sunday_off_anchor")} style={mInput} /></MField>}
      </>)}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
        <MField label="Entrada"><input type="time" value={f.start_time} onChange={set("start_time")} style={mInput} /></MField>
        <MField label="Saída"><input type="time" value={f.end_time} onChange={set("end_time")} style={mInput} /></MField>
        <MField label="Intervalo"><input type="number" inputMode="numeric" value={f.break_minutes} onChange={set("break_minutes")} style={mInput} /></MField>
      </div>

      <div style={{ background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 10, padding: 10, marginBottom: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 8 }}>
          <span style={{ color: "var(--fg-3)" }}>Próximas 4 semanas</span>
          <span style={{ fontVariantNumeric: "tabular-nums", color: "var(--accent-bright)" }}>≈ {fmtHours(weekly)}/sem</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 3 }}>
          {WEEKDAYS_SHORT.map((w) => <div key={w} style={{ textAlign: "center", fontSize: 9.5, color: "var(--fg-3)", fontVariantNumeric: "tabular-nums" }}>{w}</div>)}
          {preview.map((p) => <div key={p.day} style={{ height: 24, borderRadius: 4, display: "grid", placeItems: "center", fontSize: 10, fontVariantNumeric: "tabular-nums", fontWeight: 600, background: TONE[p.status].bg, color: TONE[p.status].fg }}>{p.day.slice(8, 10)}</div>)}
        </div>
      </div>

      <MField label="Admissão"><input type="date" value={f.admission_date} onChange={set("admission_date")} style={mInput} /></MField>
      <MField label="Demissão"><input type="date" value={f.dismissal_date} onChange={set("dismissal_date")} style={mInput} /></MField>
      <MField label="Telefone (WhatsApp)"><input value={f.phone} inputMode="tel" onChange={set("phone")} style={mInput} /></MField>
      <label style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14, color: "var(--fg-1)", marginBottom: 14, minHeight: 44 }}>
        <input type="checkbox" checked={f.active} onChange={set("active")} style={{ width: 20, height: 20 }} /> Ativo na escala
      </label>
      <div style={{ fontSize: 12, color: "var(--warn)", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 8, padding: "8px 12px", marginBottom: 14 }}>
        Confirme regime e jornada com o contador e a convenção coletiva. 12x36 exige acordo por escrito.
      </div>

      {initial && onDelete && (!confirmDel ? (
        <button onClick={() => setConfirmDel(true)} style={{ width: "100%", height: 48, borderRadius: 10, background: "transparent", border: "1px solid var(--crit-line)", color: "var(--crit)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}><I.Trash size={15} />Excluir colaborador</button>
      ) : (
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => setConfirmDel(false)} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14 }}>Cancelar</button>
          <button onClick={del} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--crit)", border: "none", color: "#fff", fontSize: 14, fontWeight: 600 }}>{deleting ? "Carregando…" : "Excluir"}</button>
        </div>
      ))}
    </FullSheet>
  );
}

function MobileEscalaSectors({ data }) {
  const [edit, setEdit] = useState(null); // { initial } | { create: true }
  const countOf = (id) => data.members.filter((m) => m.active && m.sector_id === id).length;
  const save = async (payload) => {
    const id = edit?.initial?.id || null;
    const position = id ? undefined : (data.sectors.reduce((mx, s) => Math.max(mx, s.position), -1) + 1);
    const { error } = id ? await dbStaffUpdateSector(id, payload) : await dbStaffInsertSector(data.tid, { ...payload, position });
    if (error) { window.showToast?.(window.escSectorError(error), { tone: "crit", ttl: 4500 }); return; }
    await data.reloadSectors();
    window.showToast?.(id ? "Setor atualizado" : "Setor criado", { tone: "ok" });
    setEdit(null);
  };
  const remove = async () => {
    const { error } = await dbStaffDeleteSector(edit.initial.id);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return; }
    await Promise.all([data.reloadSectors(), data.reloadMembers()]);
    window.showToast?.("Setor excluído", { tone: "warn" });
    setEdit(null);
  };
  return (
    <>
      <MobileScroll style={{ padding: "12px 14px" }}>
        <div style={{ fontSize: 13, color: "var(--fg-2)", lineHeight: 1.6, marginBottom: 12 }}>Setores da unidade e o mínimo de pessoas trabalhando em cada dia da semana.</div>
        {data.sectors.length === 0 ? <div style={{ textAlign: "center", padding: "32px 12px", color: "var(--fg-3)", fontSize: 13 }}>Nenhum setor ainda. Crie o primeiro (ex.: Cozinha, Salão, Bar).</div>
          : <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {data.sectors.map((s) => (
              <MobileCard key={s.id} onClick={() => setEdit({ initial: s })}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <span style={{ fontSize: 14.5, color: "var(--fg-0)", fontWeight: 500 }}>{s.name}</span>
                  <span style={{ fontSize: 11.5, color: "var(--fg-3)" }}>{countOf(s.id)} ativo(s)</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 3, marginTop: 8 }}>
                  {WEEKDAYS_SHORT.map((w, i) => (
                    <div key={w} style={{ textAlign: "center", padding: "4px 0", borderRadius: 6, background: "var(--bg-2)" }}>
                      <div style={{ fontSize: 9, fontVariantNumeric: "tabular-nums", color: "var(--fg-3)" }}>{w}</div>
                      <div style={{ fontSize: 13, fontVariantNumeric: "tabular-nums", fontWeight: 600, color: s.min_by_weekday?.[i] ? "var(--fg-0)" : "var(--fg-4)" }}>{s.min_by_weekday?.[i] || "—"}</div>
                    </div>
                  ))}
                </div>
              </MobileCard>
            ))}
          </div>}
      </MobileScroll>
      <MobileBottomBar><MPrimaryButton onClick={() => setEdit({ create: true })}><I.Plus size={16} />Novo setor</MPrimaryButton></MobileBottomBar>
      {edit && <MobileEscalaSectorSheet initial={edit.initial || null} activeCount={edit.initial ? countOf(edit.initial.id) : 0}
        onClose={() => setEdit(null)} onSave={save} onDelete={edit.initial ? remove : null} />}
    </>
  );
}

function MobileEscalaSectorSheet({ initial, activeCount, onClose, onSave, onDelete }) {
  const [name, setName] = useState(initial?.name || "");
  const [mins, setMins] = useState(() => (initial?.min_by_weekday || [0, 0, 0, 0, 0, 0, 0]).map((n) => String(n ?? 0)));
  const [saving, setSaving] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const clamp = (v) => Math.max(0, Math.min(99, parseInt(v, 10) || 0));
  const submit = async () => {
    if (saving || !name.trim()) return;
    setSaving(true);
    try { await onSave({ name: name.trim(), min_by_weekday: mins.map(clamp) }); } finally { setSaving(false); }
  };
  const del = async () => { if (deleting) return; setDeleting(true); try { await onDelete(); } finally { setDeleting(false); } };
  return (
    <FullSheet title={initial ? "Editar setor" : "Novo setor"} onBack={saving ? undefined : onClose}
      footer={<MPrimaryButton onClick={submit} loading={saving} disabled={!name.trim()}>{initial ? "Salvar" : "Criar setor"}</MPrimaryButton>}>
      <MField label="Nome do setor"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Cozinha, Salão, Bar" autoFocus style={mInput} /></MField>
      <div style={{ fontSize: 12.5, color: "var(--fg-2)", marginBottom: 6, fontWeight: 500 }}>Mínimo de pessoas por dia</div>
      <div style={{ fontSize: 11, color: "var(--fg-3)", marginBottom: 8 }}>0 = sem mínimo naquele dia.</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, marginBottom: 14 }}>
        {WEEKDAYS_LONG.map((w, i) => (
          <label key={w} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)" }}>
            <span style={{ flex: 1, fontSize: 13, color: "var(--fg-1)" }}>{w}</span>
            <input type="number" inputMode="numeric" min="0" max="99" value={mins[i]} onChange={(e) => setMins((cur) => cur.map((v, j) => (j === i ? e.target.value : v)))}
              style={{ ...mInput, width: 64, height: 40, textAlign: "center" }} />
          </label>
        ))}
      </div>
      {initial && onDelete && (!confirmDel ? (
        <button onClick={() => setConfirmDel(true)} style={{ width: "100%", height: 48, borderRadius: 10, background: "transparent", border: "1px solid var(--crit-line)", color: "var(--crit)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}><I.Trash size={15} />Excluir setor</button>
      ) : (
        <>
          {activeCount > 0 && <div style={{ fontSize: 12, color: "var(--fg-2)", marginBottom: 8 }}>Os {activeCount} colaborador(es) dele ficam "Sem setor" (ninguém é apagado).</div>}
          <div style={{ display: "flex", gap: 8 }}>
            <button onClick={() => setConfirmDel(false)} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14 }}>Cancelar</button>
            <button onClick={del} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--crit)", border: "none", color: "#fff", fontSize: 14, fontWeight: 600 }}>{deleting ? "Carregando…" : "Excluir"}</button>
          </div>
        </>
      ))}
    </FullSheet>
  );
}

window.MobileEscala = MobileEscala;

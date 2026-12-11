// page-mobile-revenue.jsx — Faturamento no celular (≤480px). Lançar fechamento de
// caixa por dia/operação e consultar totais. Reaproveita as funções db* do desktop
// (page-revenue.jsx): a receita alimenta a DRE automaticamente. COGS fica 0 no
// lançamento (backend calcula pelo consumo de estoque).

const _rvBRL = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _rvBRLs = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { maximumFractionDigits: 0 });
const _rvParse = (raw) => {
  if (raw === "" || raw == null) return 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  let s = String(raw).trim().replace(/\s+/g, "");
  if (!s) return 0;
  const dp = Math.max(s.lastIndexOf(","), s.lastIndexOf("."));
  if (dp >= 0) s = s.slice(0, dp).replace(/[.,]/g, "") + "." + s.slice(dp + 1);
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};
const _rvDateBR = (iso) => { if (!iso) return "—"; const [y, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}/${y}`; };

function MobileRevenue({ scope = "all" }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [entries, setEntries] = useState(() => dbStatus.isOnline ? [] : (MOCK.REVENUE_ENTRIES || []).map((e) => ({ ...e })));
  const [methods, setMethods] = useState(dbStatus.isOnline ? [] : (MOCK.PAYMENT_METHODS || []));
  const [shifts, setShifts] = useState([]);
  const [tenantId, setTenantId] = useState(null);
  const [source, setSource] = useState(dbStatus.isOnline ? "db" : "mock");
  const [pageLoading, setPageLoading] = useState(true);

  const [tab, setTab] = useState("geral");     // geral | dia | op | lista
  const [q, setQ] = useState("");
  const [src, setSrc] = useState("all");
  const [period, setPeriod] = useState("mtd"); // 7d | mtd | lm | YYYY-MM
  const [day, setDay] = useState(null);
  const [editing, setEditing] = useState(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setPageLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        if (cancelled) return;
        const tid = ctx?.tenant?.id;
        setTenantId(tid || null);
        if (!tid) return;
        const [entRes, methRes, shiftRes] = await Promise.all([
          dbListRevenueEntries(tid),
          dbListPaymentMethods(tid),
          typeof dbListOperationShifts === "function" ? dbListOperationShifts(tid) : Promise.resolve({ data: [] }),
        ]);
        if (cancelled) return;
        if (entRes.source === "db") { setEntries(entRes.data || []); setSource("db"); }
        if (shiftRes?.data) setShifts(shiftRes.data);
        if (methRes.data && methRes.data.length > 0) {
          setMethods(methRes.data.map((m) => ({ id: m.slug, label: m.label, short: m.short_label, color: m.color })));
        } else if (methRes.source === "db") {
          setMethods([
            { id: "dinheiro", label: "Dinheiro", short: "DIN", color: "#9ca3af" },
            { id: "debito", label: "Débito", short: "DEB", color: "#60a5fa" },
            { id: "credito", label: "Crédito", short: "CRE", color: "#a78bfa" },
            { id: "pix", label: "Pix", short: "PIX", color: "#34d399" },
          ]);
        }
      } finally { if (!cancelled) setPageLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const ops = (MOCK.OPERATIONS || []).filter((o) => o.id !== "all");

  // Período + comparação com as mesmas datas do mês anterior (helpers do page-revenue.jsx).
  const scoped = useMemo(() => scope === "all" ? entries : entries.filter((e) => e.op === scope), [entries, scope]);
  const range = useMemo(() => window.revenueRange(period), [period]);
  const visible = useMemo(() => scoped.filter((e) => { const d = String(e.date || "").slice(0, 10); return d >= range.from && d <= range.to; }), [scoped, range]);
  const ov = useMemo(() => window.revenueOverview(scoped, period, methods), [scoped, period, methods]);
  const periodOpts = useMemo(() => window.revenuePeriodOptions(entries), [entries]);
  useEffect(() => { setDay(null); }, [period]);

  const upsert = async (draft) => {
    const revenue = methods.reduce((s, m) => s + (Number(draft.methods[m.id]) || 0), 0);
    const orders = Number(draft.orders) || 0;
    if (source === "db" && tenantId) {
      const isUpdate = draft.id && entries.find((e) => e.id === draft.id);
      if (isUpdate) {
        const operationId = ops.find((o) => o.id === draft.op || o.slug === draft.op)?.id || draft.op;
        const { error } = await dbUpdateRevenueEntry(draft.id, { cogs: 0, operationId, ordersCount: orders, status: draft.status, date: draft.date, source: draft.source, notes: draft.notes, breakdown: draft.methods, shiftId: draft.shiftId });
        if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
      } else {
        const { error } = await dbInsertRevenueEntry(tenantId, { op: draft.op, date: draft.date, source: draft.source || "balcao", ordersCount: orders, cogs: 0, status: draft.status || "confirmed", notes: draft.notes, breakdown: draft.methods, shiftId: draft.shiftId });
        if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return false; }
      }
      const { data: refreshed } = await dbListRevenueEntries(tenantId);
      if (refreshed) setEntries(refreshed);
      window.showToast?.(`Faturamento de ${_rvDateBR(draft.date)} salvo · ${_rvBRL(revenue)}`, { tone: "ok" });
      return true;
    }
    // mock
    if (draft.id && entries.find((e) => e.id === draft.id)) {
      setEntries(entries.map((e) => e.id === draft.id ? { ...e, ...draft, revenue, orders, cogs: 0 } : e));
    } else {
      const id = entries.length ? Math.max(...entries.map((e) => Number(e.id) || 0)) + 1 : 1;
      setEntries([{ ...draft, id, revenue, orders, cogs: 0 }, ...entries]);
    }
    window.showToast?.(`Faturamento de ${_rvDateBR(draft.date)} salvo (mock)`, { tone: "warn" });
    return true;
  };

  const remove = async (id) => {
    if (source === "db") {
      const { error } = await dbDeleteRevenueEntry(id);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
    }
    setEntries(entries.filter((e) => e.id !== id));
    window.showToast?.("Lançamento removido", { tone: "warn" });
  };

  if (pageLoading) return <PageLoading label="Carregando faturamento…" variant="table" />;

  return (
    <MobilePage>
      <CkChips value={tab} onChange={setTab} tabs={[
        { id: "geral", label: "Visão geral" },
        { id: "dia",   label: "Por dia" },
        { id: "op",    label: "Por operação" },
        { id: "lista", label: "Lançamentos", count: visible.length },
      ]} />

      <MobileScroll style={{ padding: "12px 14px 16px" }}>
        {/* Período · mês fechado pelo seletor abaixo dos segmentos */}
        <CkSeg full ariaLabel="Período" options={periodOpts.seg} value={/^\d{4}-\d{2}$/.test(period) ? null : period} onChange={setPeriod} />
        {periodOpts.months.length > 0 && (
          <select aria-label="Outro mês" value={/^\d{4}-\d{2}$/.test(period) ? period : ""} onChange={(e) => e.target.value && setPeriod(e.target.value)} style={{ ...mInput, marginTop: 8 }}>
            <option value="">Outro mês…</option>
            {periodOpts.months.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        )}

        {tab === "geral" && <RevenueMobileOverview ov={ov} day={day} setDay={setDay} />}
        {tab === "dia" && <RevenueMobileByDay entries={visible} range={range} />}
        {tab === "op" && <RevenueMobileByOp entries={visible} />}
        {tab === "lista" && <RevenueMobileList entries={visible} methods={methods} q={q} setQ={setQ} src={src} setSrc={setSrc} onEdit={setEditing} />}
      </MobileScroll>

      <MobileBottomBar>
        <MPrimaryButton onClick={() => setCreating(true)}><I.Plus size={16} />Lançar venda</MPrimaryButton>
      </MobileBottomBar>

      {(creating || editing) && (
        <RevenueFormSheet
          initial={editing}
          methods={methods}
          ops={ops}
          shifts={shifts}
          defaultOp={!editing && scope !== "all" ? scope : null}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSave={async (draft) => { const ok = await upsert(draft); if (ok) { setCreating(false); setEditing(null); } return ok; }}
          onDelete={editing ? async () => { await remove(editing.id); setEditing(null); } : null}
        />
      )}
    </MobilePage>
  );
}

// Visão geral no celular · cartão do período + listas por canal e por operação.
function RevenueMobileOverview({ ov, day, setDay }) {
  const dd = day ? ov.days.find((d) => d.iso === day) : null;
  const det = dd ? window.revenueDayDetail(dd) : null;
  const card = { background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden" };
  const h2 = { margin: 0, padding: "18px 2px 8px", fontSize: 13, fontWeight: 600, color: "var(--fg-2)" };
  const row = { display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderBottom: "1px solid var(--line-soft)" };
  const dFg = (p) => p == null ? "var(--fg-3)" : p >= 0 ? "var(--ok)" : "var(--crit)";
  const RevenueDailyChart = window.RevenueDailyChart;
  return (
    <>
      <section style={{ ...card, marginTop: 12, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 12.5, fontWeight: 500, color: "var(--fg-3)" }}>Faturamento bruto · {ov.label}</h2>
          <div className="tnum" style={{ fontSize: 30, fontWeight: 600, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>{_rvBRLs(ov.total)}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {ov.dTotal != null && <CkPill tone={ckDeltaTone(ov.dTotal)}>{ckDeltaText(ov.dTotal)}</CkPill>}
            <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>vs {ov.cmpLabel}</span>
          </div>
        </div>
        <RevenueDailyChart days={ov.days} selected={day} onPick={setDay} height={110} compact />
        {det && (
          <p className="tnum" style={{ margin: 0, fontSize: 13, color: "var(--fg-2)" }}>
            <strong style={{ fontWeight: 600, color: "var(--fg-0)" }}>{det.title}</strong> · {det.v} · <span style={{ color: det.dFg }}>{det.dTxt}</span>
          </p>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
          <span style={{ display: "flex", flexDirection: "column" }}><span style={{ fontSize: 12, color: "var(--fg-3)" }}>Pedidos</span><span className="tnum" style={{ fontSize: 16, fontWeight: 600 }}>{ov.orders.toLocaleString("pt-BR")}</span></span>
          <span style={{ display: "flex", flexDirection: "column" }}><span style={{ fontSize: 12, color: "var(--fg-3)" }}>Ticket médio</span><span className="tnum" style={{ fontSize: 16, fontWeight: 600 }}>{_rvBRL(ov.ticket)}</span></span>
        </div>
        {ov.projection && (
          <div style={{ padding: "10px 12px", background: "var(--bg-2)", borderRadius: 10, fontSize: 12.5, color: "var(--fg-2)" }}>
            Projeção do mês <strong className="tnum" style={{ fontWeight: 600, color: "var(--fg-0)" }}>{_rvBRLs(ov.projection.v)}</strong>
          </div>
        )}
      </section>

      <h2 style={h2}>Por canal</h2>
      <div style={card}>
        {ov.channels.length === 0 && <div style={{ padding: 16, fontSize: 13, color: "var(--fg-3)" }}>Sem lançamentos no período.</div>}
        {ov.channels.map((c) => (
          <div key={c.id} style={row}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 500 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: c.color }} />{c.label}</span>
              <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{c.o.toLocaleString("pt-BR")} pedidos · {c.share.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span>
            </span>
            <span className="tnum" style={{ textAlign: "right" }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{_rvBRLs(c.v)}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: dFg(c.delta) }}>{ckDeltaText(c.delta)}</span>
            </span>
          </div>
        ))}
      </div>

      <h2 style={h2}>Por operação</h2>
      <div style={card}>
        {ov.ops.length === 0 && <div style={{ padding: 16, fontSize: 13, color: "var(--fg-3)" }}>Sem lançamentos no período.</div>}
        {ov.ops.map((o) => (
          <div key={o.id} style={row}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, fontWeight: 500 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: o.color }} />{o.name}</span>
              <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{o.o.toLocaleString("pt-BR")} pedidos · ticket {_rvBRL(o.ticket)}</span>
            </span>
            <span className="tnum" style={{ textAlign: "right" }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 600 }}>{_rvBRLs(o.v)}</span>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: dFg(o.delta) }}>{ckDeltaText(o.delta)}</span>
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

// Por dia · KPIs 2×2 + lista de dias (fim de semana em cinza).
function RevenueMobileByDay({ entries, range }) {
  const { rows, kpis } = window.revenueByDay(entries, range);
  return (
    <div style={{ margin: "0 -14px" }}>
      <CkMKpis items={kpis} />
      <CkMTitle>Faturamento por dia</CkMTitle>
      <CkMList rows={rows.map((r) => ({
        key: r.d,
        bg: r.dow === 0 || r.dow === 6 ? "var(--bg-2)" : undefined,
        title: _rvDateBR(r.d).slice(0, 5),
        sub: `${["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"][r.dow]} · ${r.ped} pedidos`,
        value: r.tot ? _rvBRLs(r.tot) : "—",
      }))} />
    </div>
  );
}

// Por operação · participação + por turno.
function RevenueMobileByOp({ entries }) {
  const [shiftF, setShiftF] = useState("all");
  const { opRows, shiftNames, turnRows } = window.revenueByOp(entries);
  const tk = (t, p) => p > 0 ? _rvBRL(t / p) : "—";
  const dot = (c, n) => <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: c }} />{n}</span>;
  const turns = shiftF === "all" ? turnRows : turnRows.filter((r) => r.sn === shiftF);
  return (
    <div style={{ margin: "0 -14px" }}>
      <CkMTitle>Por operação</CkMTitle>
      <CkMList rows={opRows.map((o) => ({
        key: o.id, title: dot(o.color, o.name),
        sub: `${o.ped.toLocaleString("pt-BR")} pedidos · ticket ${tk(o.tot, o.ped)}`,
        value: _rvBRLs(o.tot),
        valueSub: <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{o.share.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span>,
      }))} />
      <CkMTitle>Por turno</CkMTitle>
      {shiftNames.length > 1 && (
        <CkChips value={shiftF} onChange={setShiftF} style={{ padding: "0 14px 10px", borderBottom: "none" }}
          tabs={[{ id: "all", label: "Todos" }, ...shiftNames.map((n) => ({ id: n, label: n }))]} />
      )}
      <CkMList rows={turns.map((r) => ({
        key: r.key, title: dot(r.o.color, r.o.name),
        sub: `${r.sn} · ${r.ped.toLocaleString("pt-BR")} pedidos · ticket ${tk(r.tot, r.ped)}`,
        value: _rvBRLs(r.tot),
      }))} />
    </div>
  );
}

// Lançamentos · busca + filtro de origem + Editar.
function RevenueMobileList({ entries, methods, q, setQ, src, setSrc, onEdit }) {
  const label = window.RV_SOURCE_LABEL || {};
  const sources = [...new Set(entries.map((e) => e.source || "outro"))];
  const norm = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const nq = norm(q.trim());
  const opOf = (e) => (MOCK.opById ? MOCK.opById(e.op) : null) || {};
  const rows = [...entries]
    .filter((e) => src === "all" || (e.source || "outro") === src)
    .filter((e) => !nq || norm(opOf(e).name).includes(nq) || norm(label[e.source] || e.source).includes(nq))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return (
    <div style={{ margin: "0 -14px" }}>
      <CkMSearch value={q} onChange={setQ} placeholder="Buscar operação ou canal" />
      <CkMTitle>Lançamentos de venda</CkMTitle>
      {sources.length > 1 && (
        <CkChips value={src} onChange={setSrc} style={{ padding: "0 14px 10px", borderBottom: "none" }}
          tabs={[{ id: "all", label: "Todos" }, ...sources.map((s) => ({ id: s, label: label[s] || s }))]} />
      )}
      <CkMList rows={rows.map((e) => ({
        key: e.id,
        title: <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: opOf(e).color }} />{opOf(e).name || e.op}</span>,
        sub: [_rvDateBR(e.date).slice(0, 5), label[e.source] || e.source, e.shiftName, window.revenuePayLabel(e, methods)].filter(Boolean).join(" · "),
        value: _rvBRL(e.revenue),
        actions: [{ label: "Editar", onClick: () => onEdit(e) }],
      }))} />
    </div>
  );
}

function RevenueFormSheet({ initial, methods, ops, shifts, defaultOp, onClose, onSave, onDelete }) {
  const isEdit = !!initial;
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(initial?.date ? String(initial.date).slice(0, 10) : today);
  const [op, setOp] = useState(initial?.op ?? defaultOp ?? (ops[0]?.id || ""));
  const [shiftId, setShiftId] = useState(initial?.shiftId ?? "");
  const [status, setStatus] = useState(initial?.status ?? "confirmed");
  const [orders, setOrders] = useState(initial?.orders != null ? String(initial.orders) : "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [amounts, setAmounts] = useState(() => {
    const init = {};
    methods.forEach((m) => { init[m.id] = initial?.methods?.[m.id] != null ? String(initial.methods[m.id]) : ""; });
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Turnos da operação selecionada (se houver campo de vínculo).
  const opShifts = shifts.filter((s) => {
    const sop = s.operationId || s.operation_id || s.op;
    return !sop || sop === op || ops.find((o) => o.id === op)?.slug === sop;
  });

  const revenue = methods.reduce((s, m) => s + _rvParse(amounts[m.id]), 0);
  const valid = !!op && !!date && revenue > 0;

  const submit = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try {
      const breakdown = {};
      methods.forEach((m) => { breakdown[m.id] = _rvParse(amounts[m.id]); });
      await onSave({ id: initial?.id, op, date, shiftId: shiftId || null, status, source: initial?.source || "balcao", notes: notes.trim(), methods: breakdown, orders: _rvParse(orders) });
    } finally { setSaving(false); }
  };
  const doDelete = async () => { if (deleting) return; setDeleting(true); try { await onDelete(); } finally { setDeleting(false); } };

  return (
    <FullSheet
      title={isEdit ? "Editar lançamento" : "Lançar venda"}
      subtitle={revenue > 0 ? `Total ${_rvBRL(revenue)}` : "Fechamento de caixa"}
      onBack={saving || deleting ? undefined : onClose}
      footer={<MPrimaryButton onClick={submit} disabled={!valid} loading={saving}>{isEdit ? "Salvar" : "Lançar faturamento"}</MPrimaryButton>}
    >
      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <MField label="Data"><input type="date" value={date} onChange={(e) => setDate(e.target.value)} style={mInput} /></MField>
        </div>
        <div style={{ flex: 1 }}>
          <MField label="Operação">
            <select value={op} onChange={(e) => setOp(e.target.value)} style={mInput}>
              {ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </MField>
        </div>
      </div>

      {opShifts.length > 0 && (
        <MField label="Turno (opcional)">
          <select value={shiftId} onChange={(e) => setShiftId(e.target.value)} style={mInput}>
            <option value="">— Sem turno —</option>
            {opShifts.map((s) => <option key={s.id} value={s.id}>{s.name || `${(s.start_time || "").slice(0, 5)}–${(s.end_time || "").slice(0, 5)}`}</option>)}
          </select>
        </MField>
      )}

      <MSectionLabel>Valores por método</MSectionLabel>
      <div style={{ marginTop: 10, marginBottom: 4 }}>
        {methods.map((m) => (
          <MField key={m.id} label={
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 7, height: 7, borderRadius: 50, background: m.color || "var(--fg-3)" }} />{m.label}
            </span>
          }>
            <input value={amounts[m.id]} inputMode="decimal" onChange={(e) => setAmounts((cur) => ({ ...cur, [m.id]: e.target.value }))} placeholder="0,00" style={mInput} />
          </MField>
        ))}
      </div>

      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <MField label="Nº de pedidos"><input value={orders} inputMode="numeric" onChange={(e) => setOrders(e.target.value)} placeholder="0" style={mInput} /></MField>
        </div>
        <div style={{ flex: 1 }}>
          <MField label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value)} style={mInput}>
              <option value="confirmed">Confirmado</option>
              <option value="pending">Pendente</option>
            </select>
          </MField>
        </div>
      </div>

      <MField label="Observação (opcional)"><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="—" style={mInput} /></MField>

      {isEdit && onDelete && (
        <div style={{ marginTop: 16 }}>
          {!confirmDel ? (
            <button onClick={() => setConfirmDel(true)} style={{ width: "100%", height: 48, borderRadius: 10, background: "transparent", border: "1px solid var(--crit-line)", color: "var(--crit)", fontSize: 14, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
              <I.Trash size={15} />Excluir lançamento
            </button>
          ) : (
            <div style={{ padding: 12, borderRadius: 10, background: "var(--crit-soft)", border: "1px solid var(--crit-line)" }}>
              <div style={{ fontSize: 12.5, color: "var(--fg-1)", marginBottom: 10 }}>Excluir este lançamento? Não pode ser desfeito.</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setConfirmDel(false)} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14 }}>Cancelar</button>
                <button onClick={doDelete} disabled={deleting} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--crit)", border: "none", color: "#fff", fontSize: 14, fontWeight: 600 }}>{deleting ? "Excluindo…" : "Excluir"}</button>
              </div>
            </div>
          )}
        </div>
      )}
    </FullSheet>
  );
}

window.MobileRevenue = MobileRevenue;

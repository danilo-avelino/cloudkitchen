// Código do tenant na rede de suprimentos (tenants.supply_code) — é com ele
// que uma central de distribuição convida esta conta. Visível pra todo tenant.
function SupplyCodeChip() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [code, setCode] = useState(null);
  useEffect(() => {
    if (!dbStatus.isOnline) return;
    let cancelled = false;
    (async () => {
      const ctx = await dbGetCurrentContext?.();
      if (!cancelled) setCode(ctx?.tenant?.supply_code || null);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline]);
  if (!code) return null;
  const pretty = code.length === 8 ? `${code.slice(0, 4)} ${code.slice(4)}` : code;
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 8,
      padding: "5px 10px", background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4 }}>
      <span style={{ fontSize: 11, color: "var(--fg-3)" }}>Código da rede de suprimentos:</span>
      <span style={{ fontFamily: "var(--mono)", fontSize: 12.5, letterSpacing: "0.1em", color: "var(--fg-0)" }}>{pretty}</span>
      <button className="btn" data-variant="ghost" data-size="sm" title="Copiar código"
        onClick={() => {
          try { navigator.clipboard.writeText(code); window.showToast?.("Código copiado", { tone: "ok" }); } catch {}
        }}>
        Copiar
      </button>
    </div>
  );
}

// Settings — operations, users, billing
function Settings() {
  const [tab, setTab] = useState("operations");
  const sess = (typeof useSession === "function") ? useSession() : null;
  const headerParts = [
    sess?.tenantName || "Unidade local",
    sess?.tenantId ? `TEN-${sess.tenantId.slice(0, 4).toUpperCase()}` : null,
  ].filter(Boolean);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "20px 28px 0" }}>
        <div className="h-eyebrow" style={{ marginBottom: 6 }}>{headerParts.join(" · ")}</div>
        <h1 className="h-title">Configurações</h1>
        <SupplyCodeChip />
        <div style={{ display: "flex", gap: 0, marginTop: 16, borderBottom: "1px solid var(--line)" }}>
          {[
            ["operations",   "Operações"],
            ["users",        "Usuários & permissões"],
            ["integrations", "Integrações"],
            ["agilizone",    "Agilizone"],
            ["foody",        "Foody Delivery"],
            ["whatsapp",     "WhatsApp"],
            ["agents",       "Agentes de IA"],
            ["billing",      "Plano & cobrança"],
          ].map(([id, label]) => {
            const active = tab === id;
            return (
              <button key={id} onClick={() => setTab(id)} style={{
                background: "transparent", border: "none",
                padding: "10px 14px",
                fontSize: 12.5, color: active ? "var(--fg-0)" : "var(--fg-2)",
                fontWeight: active ? 500 : 400, letterSpacing: "-0.005em",
                borderBottom: `2px solid ${active ? "var(--accent-bright)" : "transparent"}`,
                marginBottom: -1,
              }}>{label}</button>
            );
          })}
        </div>
      </div>
      <div style={{ flex: 1, overflow: "auto", padding: "24px 28px 32px" }}>
        {tab === "operations"   && <OperationsTab />}
        {tab === "users"        && <UsersTab />}
        {tab === "integrations" && <IntegrationsTab />}
        {tab === "agilizone"    && <AgilizoneTab />}
        {tab === "foody"        && <FoodyTab />}
        {tab === "whatsapp"     && <WhatsAppTab />}
        {tab === "agents"       && <AgentsTab />}
        {tab === "billing"      && <BillingTab />}
      </div>
    </div>
  );
}

function OperationsTab() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [ops, setOps]         = useState(MOCK.OPERATIONS.filter((o) => o.id !== "all"));
  const [editing, setEditing] = useState(null);
  const [source, setSource]   = useState("mock"); // "db" | "mock"
  const [tenantId, setTenantId] = useState(null);
  const [tabLoading, setTabLoading] = useState(true);

  // Resolve o tenantId do usuário autenticado (uma vez)
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setTabLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        if (cancelled) return;
        const tid = ctx?.tenant?.id || null;
        setTenantId(tid);
        if (!tid) return; // usuário sem tenant_member · fica no mock
        const { data, source: src, error } = await dbListOperations(tid);
        if (cancelled) return;
        if (src === "db") {
          // Adapta shape do banco para shape do mock; aceita lista vazia
          const mapped = (data || []).map((row) => ({
            id: row.id, slug: row.slug, name: row.name,
            short: row.short_label, color: row.color,
            iFood: row.ifood_handle,
          }));
          setOps(mapped);
          setSource("db");
        } else if (error) {
          console.warn("dbListOperations falhou", error);
        }
      } finally {
        if (!cancelled) setTabLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const save = async (op) => {
    if (editing?.initial) {
      // Update otimista
      const prev = ops;
      const next = ops.map((o) => o.id === editing.initial.id ? { ...o, ...op } : o);
      setOps(next);
      if (source === "db" && dbStatus.isOnline) {
        const { error } = await dbUpdateOperation(editing.initial.id, op);
        if (error) {
          setOps(prev);
          window.showToast(`Erro ao salvar: ${error.message}`, { tone: "crit", ttl: 4500 });
        } else {
          window.showToast(`Operação ${op.name} salva no Supabase`, { tone: "ok" });
        }
      } else {
        window.showToast(`Operação ${op.name} atualizada (mock)`, { tone: "warn" });
      }
    } else {
      // Insert · tenta DB se online e tenantId resolvido (independente de source)
      if (dbStatus.isOnline && tenantId) {
        const slug = (op.short || op.name || "op").toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const { data, error } = await dbInsertOperation(tenantId, {
          slug, name: op.name, short: op.short, color: op.color, iFood: op.iFood,
          sort_order: ops.length + 1,
        });
        if (error) {
          window.showToast(`Erro ao criar: ${error.message}`, { tone: "crit", ttl: 4500 });
        } else if (data) {
          setOps([...ops, {
            id: data.id, slug: data.slug, name: data.name,
            short: data.short_label, color: data.color, iFood: data.ifood_handle,
          }]);
          setSource("db");
          window.showToast(`Operação ${op.name} criada no Supabase`, { tone: "ok" });
        }
      } else {
        const id = (op.short || op.name || "op").toLowerCase().replace(/[^a-z0-9]+/g, "-");
        setOps([...ops, { ...op, id }]);
        window.showToast(`Operação ${op.name} criada (mock · DB offline ou sem unidade)`, { tone: "warn" });
      }
    }
    setEditing(null);
  };

  const remove = async (op) => {
    const prev = ops;
    setOps(ops.filter((o) => o.id !== op.id));
    if (source === "db" && dbStatus.isOnline) {
      const { error } = await dbDeleteOperation(op.id);
      if (error) {
        setOps(prev);
        window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 });
      } else {
        window.showToast(`Operação ${op.name} desativada no Supabase`, { tone: "warn", ttl: 4500 });
      }
    } else {
      window.showToast(`Operação ${op.name} excluída (mock)`, { tone: "warn", ttl: 4500 });
    }
    setEditing(null);
  };

  if (tabLoading) return <PageLoading label="Carregando operações…" variant="table" hint="" />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13, maxWidth: 600 }}>
          Cada operação é uma marca virtual independente que compartilha o mesmo estoque físico.
          Pausar uma operação não exclui histórico — apenas oculta da consolidação.
        </p>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button className="btn" data-variant="primary" data-size="sm" onClick={() => setEditing({ initial: null })}>
            <I.Plus size={13} />Nova operação
          </button>
        </div>
      </div>
      <div className="card">
        <table className="table">
          <thead>
            <tr>
              <th>Operação</th>
              <th>iFood</th>
              <th>Meta CMV</th>
              <th className="num">Faturamento 7d</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {ops.map((o) => (
              <tr key={o.id}>
                <td>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 50, background: o.color }} />
                    <div>
                      <div style={{ color: "var(--fg-0)", fontWeight: 500 }}>{o.name}</div>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)" }}>OPER-{o.short}</div>
                    </div>
                  </div>
                </td>
                <td className="dim" style={{ fontFamily: "var(--mono)", fontSize: 11 }}>{o.iFood || "—"}</td>
                <td className="num">{o.cmvGoal != null ? `${Number(o.cmvGoal).toFixed(1)}%` : "—"}</td>
                <td className="num">—</td>
                <td><span className="badge" data-tone="ok">Ativa</span></td>
                <td><button className="btn" data-variant="ghost" data-size="sm" onClick={() => setEditing({ initial: o })}>Editar</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <OperationModal
          initial={editing.initial}
          tenantId={tenantId}
          dbOnline={source === "db" && dbStatus.isOnline}
          onClose={() => setEditing(null)}
          onSave={save}
          onDelete={editing.initial ? () => remove(editing.initial) : null}
        />
      )}
    </div>
  );
}

function OperationModal({ initial, tenantId, dbOnline, onClose, onSave, onDelete }) {
  const [name, setName]   = useState(initial?.name || "");
  const [short, setShort] = useState(initial?.short || "");
  const [color, setColor] = useState(initial?.color || "#2d8c66");
  const [iFood, setIFood] = useState(initial?.iFood || "");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // Guard contra duplo clique — onSave é async (insere/atualiza operação no banco).
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // Turnos (apenas ao editar uma operação existente — precisa do id pra linkar)
  const [shifts, setShifts] = useState([]);
  const [shiftsLoading, setShiftsLoading] = useState(false);
  const [newShiftName, setNewShiftName] = useState("");
  const canManageShifts = !!initial?.id && dbOnline && tenantId;

  useEffect(() => {
    if (!canManageShifts) { setShifts([]); return; }
    let cancelled = false;
    setShiftsLoading(true);
    (async () => {
      const { data } = await dbListOperationShifts(tenantId, initial.id);
      if (cancelled) return;
      setShifts(data || []);
      setShiftsLoading(false);
    })();
    return () => { cancelled = true; };
  }, [canManageShifts, tenantId, initial?.id]);

  const addShift = async () => {
    const trimmed = newShiftName.trim();
    if (!trimmed || !canManageShifts) return;
    const { data, error } = await dbInsertOperationShift(tenantId, {
      operationId: initial.id,
      name:        trimmed,
      sortOrder:   shifts.length,
    });
    if (error) {
      window.showToast(`Erro ao criar turno: ${error.message}`, { tone: "crit", ttl: 4500 });
      return;
    }
    setShifts([...shifts, data]);
    setNewShiftName("");
    window.showToast(`Turno "${trimmed}" criado`, { tone: "ok" });
  };

  const removeShift = async (shift) => {
    if (!canManageShifts) return;
    const { error, softDeleted } = await dbDeleteOperationShift(shift.id);
    if (error) {
      window.showToast(`Erro ao excluir turno: ${error.message}`, { tone: "crit", ttl: 4500 });
      return;
    }
    setShifts(shifts.filter((s) => s.id !== shift.id));
    window.showToast(
      softDeleted ? `Turno "${shift.name}" desativado (tem faturamentos linkados)` : `Turno "${shift.name}" excluído`,
      { tone: "warn" },
    );
  };

  const valid = name.trim() && short.trim();
  const save = async () => {
    if (savingRef.current || !valid) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await onSave({ name: name.trim(), short: short.trim().toUpperCase(), color, iFood: iFood.trim() || null });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal title={initial ? "Editar operação" : "Nova operação"} onClose={onClose}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", gap: 8 }}>
          <div>
            {initial && onDelete && (
              <button className="btn" data-size="sm" onClick={() => setConfirmingDelete(true)}
                      style={{ color: "var(--crit)", borderColor: "var(--crit-line)" }}>
                <I.Trash size={11} />Excluir operação
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
            <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving}
                    onClick={save}>
              {saving ? "Salvando…" : initial ? "Salvar alterações" : "Criar operação"}
            </button>
          </div>
        </div>
      }>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: 12 }}>
        <FormRow label="Nome da marca">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Forno & Brasa" />
        </FormRow>
        <FormRow label="Sigla curta">
          <input className="input mono" maxLength={6} value={short} onChange={(e) => setShort(e.target.value)} placeholder="BURG" style={{ textTransform: "uppercase" }} />
        </FormRow>
        <FormRow label="Cor">
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} style={{ width: "100%", height: 36, padding: 2, background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4 }} />
        </FormRow>
        <FormRow label="Handle iFood" hint="opcional">
          <input className="input mono" value={iFood} onChange={(e) => setIFood(e.target.value)} placeholder="@minhamarca" />
        </FormRow>
      </div>

      {/* Turnos — apenas pra operações já salvas */}
      {initial?.id && (
        <div style={{ marginTop: 20, borderTop: "1px solid var(--line-soft)", paddingTop: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <div>
              <div style={{ fontSize: 13, color: "var(--fg-0)", fontWeight: 500, letterSpacing: "-0.005em" }}>Turnos</div>
              <div style={{ fontSize: 11.5, color: "var(--fg-3)", marginTop: 2 }}>
                Permite múltiplos faturamentos no mesmo dia (ex.: Almoço, Jantar, Madrugada).
              </div>
            </div>
          </div>

          {!dbOnline && (
            <div style={{ fontSize: 12, color: "var(--warn)", padding: "8px 12px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 4 }}>
              Turnos só podem ser gerenciados com Supabase online.
            </div>
          )}

          {dbOnline && (
            <>
              {shiftsLoading ? (
                <div style={{ fontSize: 12, color: "var(--fg-3)" }}>Carregando turnos…</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
                  {shifts.length === 0 && (
                    <div style={{ fontSize: 12, color: "var(--fg-3)", padding: "6px 0" }}>
                      Nenhum turno cadastrado ainda. Adicione abaixo.
                    </div>
                  )}
                  {shifts.map((s) => (
                    <div key={s.id} style={{
                      display: "flex", alignItems: "center", gap: 8,
                      padding: "6px 10px", background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4,
                    }}>
                      <span style={{ flex: 1, fontSize: 12.5, color: "var(--fg-1)" }}>{s.name}</span>
                      <button className="btn" data-variant="ghost" data-size="sm"
                              onClick={() => removeShift(s)}
                              title="Excluir turno"
                              style={{ padding: "3px 6px", color: "var(--crit)" }}>
                        <I.Trash size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="input"
                  placeholder="Ex.: Almoço, Jantar, Madrugada…"
                  value={newShiftName}
                  onChange={(e) => setNewShiftName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addShift(); } }}
                  style={{ flex: 1 }}
                />
                <button className="btn" data-variant="primary" data-size="sm"
                        onClick={addShift} disabled={!newShiftName.trim()}>
                  <I.Plus size={11} />Criar turno
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {confirmingDelete && (
        <OperationDeleteConfirm
          name={initial.name}
          short={initial.short}
          onCancel={() => setConfirmingDelete(false)}
          onConfirm={() => { setConfirmingDelete(false); onDelete && onDelete(); }}
        />
      )}
    </Modal>
  );
}

// Modal de confirmação de exclusão de operação · alerta forte (perda de dados)
function OperationDeleteConfirm({ name, short, onCancel, onConfirm }) {
  const [typed, setTyped] = useState("");
  const matchesName = typed.trim().toLowerCase() === (name || "").trim().toLowerCase();
  return (
    <Modal title="Excluir operação?" subtitle={`${name} · ${short}`} onClose={onCancel} width={460}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, width: "100%" }}>
          <button className="btn" data-size="sm" onClick={onCancel}>Cancelar</button>
          <button className="btn" data-size="sm" disabled={!matchesName} onClick={onConfirm}
                  style={{
                    background: matchesName ? "var(--crit)" : "var(--bg-3)",
                    borderColor: matchesName ? "var(--crit)" : "var(--line)",
                    color: matchesName ? "#fff" : "var(--fg-3)",
                  }}>
            <I.Trash size={11} />Excluir definitivamente
          </button>
        </div>
      }>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{
          padding: "12px 14px", borderRadius: 4,
          background: "var(--crit-soft)", border: "1px solid var(--crit)",
          display: "flex", alignItems: "flex-start", gap: 10,
        }}>
          <I.AlertTriangle size={14} style={{ color: "var(--crit)", marginTop: 1, flexShrink: 0 }} />
          <div style={{ fontSize: 12.5, color: "var(--fg-1)", lineHeight: 1.5 }}>
            Esta ação é <strong style={{ color: "var(--crit)" }}>irreversível</strong>. Todos os dados
            vinculados a <strong style={{ color: "var(--fg-0)" }}>{name}</strong> serão perdidos:
            faturamento, requisições, fichas técnicas, alocações de estoque e histórico financeiro.
          </div>
        </div>
        <FormRow label={`Digite "${name}" para confirmar`}>
          <input className="input" autoFocus value={typed}
                 onChange={(e) => setTyped(e.target.value)}
                 placeholder={name}
                 onKeyDown={(e) => { if (e.key === "Enter" && matchesName) onConfirm(); }} />
        </FormRow>
      </div>
    </Modal>
  );
}

const ROLE_TO_DB = {
  "Super Admin": "owner", "Gestor de marca": "manager",
  "Operador cozinha": "kitchen", "Estoquista": "stock",
  "Contador": "accountant", "Visualização": "viewer"
};

function UsersTab() {
  const dbStatus = useDbStatus?.() || { isOnline: false, state: "offline" };
  const [users, setUsers] = useState([]);
  const [editing, setEditing] = useState(null);
  const [tenantId, setTenantId] = useState(null);
  const [ownerId, setOwnerId] = useState(null); // id de quem está usando, só se for dono: pode excluir os outros
  const [removing, setRemoving] = useState(null);
  const [source, setSource] = useState("loading");
  const [loadError, setLoadError] = useState(null);
  const [tabLoading, setTabLoading] = useState(true);

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setSource("offline"); setTabLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext?.();
        const tid = ctx?.tenant?.id;
        if (cancelled) return;
        if (!tid) { setSource("offline"); return; }
        setTenantId(tid);
        setOwnerId(ctx.member?.role === "owner" ? ctx.user.id : null);
        const res = await dbListMembers?.(tid);
        if (cancelled) return;
        if (res?.error) {
          setLoadError(res.error.message || String(res.error));
          setSource("offline");
        } else if (res?.data) {
          setUsers(res.data);
          setSource("db");
        } else {
          setSource("offline");
        }
      } finally {
        if (!cancelled) setTabLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const formatOps = (ops) => {
    if (!ops) return "—";
    if (Array.isArray(ops)) {
      return window.matchMemberOps(ops).map((o) => o.name).join(", ") || "todas";
    }
    return String(ops);
  };
  const formatLast = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
    if (diffMin < 1)    return "agora";
    if (diffMin < 60)   return `há ${diffMin} min`;
    if (diffMin < 1440) return `há ${Math.floor(diffMin / 60)}h`;
    return d.toLocaleDateString("pt-BR");
  };

  const save = async (u) => {
    if (editing?.userId) {
      // Edit existing member · update atômico via edge function `update-member`
      if (dbStatus.isOnline && tenantId) {
        const patch = {
          name: u.name,
          role: ROLE_TO_DB[u.role],
          ops: u.ops && u.ops !== "todas" ? [u.ops] : [],
          modules: Array.isArray(u.modules) ? u.modules : null,
          agentAccess: u.agentAccess,
        };
        // Só envia password quando o toggle "Trocar senha" está ligado no modal —
        // o UserModal só inclui u.password no payload nesse caso.
        if (typeof u.password === "string" && u.password.length >= 6) {
          patch.password = u.password;
        }
        const { error } = await dbUpdateMember?.(tenantId, editing.userId, patch);
        if (error) {
          window.showToast(`Erro ao atualizar: ${error.message}`, { tone: "crit", ttl: 4500 });
          return;
        }
        const res = await dbListMembers?.(tenantId);
        if (res?.data) setUsers(res.data);
        window.showToast(`${u.name} atualizado`, { tone: "ok" });
      } else {
        setUsers(users.map((x) => x.email === editing.email ? { ...x, ...u } : x));
        window.showToast(`${u.name} atualizado`, { tone: "ok" });
      }
    } else {
      // Create member with password (no email confirmation)
      if (dbStatus.isOnline && tenantId) {
        const { data, error } = await dbInviteMember?.(tenantId, {
          email: u.email,
          password: u.password,
          name: u.name,
          role: ROLE_TO_DB[u.role],
          ops: u.ops && u.ops !== "todas" ? [u.ops] : [],
          modules: Array.isArray(u.modules) ? u.modules : null,
          agentAccess: u.agentAccess,
        });
        if (error) {
          window.showToast(`Erro ao criar usuário: ${error.message}`, { tone: "crit" });
          return;
        }
        // Reload members
        const res = await dbListMembers?.(tenantId);
        if (res?.data) setUsers(res.data);
        if (data?.linkedExisting) {
          window.showToast(
            `${u.name || u.email} já tinha conta na plataforma — vinculado a esta unidade. A senha NÃO foi alterada; a pessoa entra com a senha atual dela.`,
            { tone: "warn", ttl: 6000 },
          );
        } else {
          window.showToast(`${u.name || u.email} criado com acesso ativo`, { tone: "ok" });
        }
      } else {
        setUsers([...users, { ...u, last: "criado agora", userId: null }]);
        window.showToast(`${u.name || u.email} criado com acesso ativo`, { tone: "ok" });
      }
    }
    setEditing(null);
  };

  const remove = async () => {
    const { error } = await dbRemoveMember(removing.userId, tenantId);
    if (error) { window.showToast(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
    const res = await dbListMembers?.(tenantId);
    if (res?.data) setUsers(res.data);
    window.showToast(`${removing.name} não tem mais acesso a esta unidade`, { tone: "warn" });
    setRemoving(null);
  };

  if (tabLoading) return <PageLoading label="Carregando usuários…" variant="table" hint="" />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13 }}>{users.length} usuários ativos</p>
        </div>
        <button className="btn" data-variant="primary" data-size="sm" onClick={() => setEditing({})}>
          <I.Plus size={13} />Convidar usuário
        </button>
      </div>
      <div className="card">
        <table className="table">
          <thead>
            <tr>
              <th>Usuário</th>
              <th>Função</th>
              <th>Operações</th>
              <th>Agente de IA</th>
              <th>Último acesso</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.length === 0 ? (
              <tr><td colSpan={6} className="dim" style={{ textAlign: "center", padding: 24 }}>
                {source === "loading" ? "Carregando…" : (source === "offline" ? (loadError || "DB offline") : "Nenhum usuário")}
              </td></tr>
            ) : users.map((u) => (
              <tr key={u.email || u.userId}>
                <td>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <div style={{ width: 24, height: 24, borderRadius: 3, background: "var(--bg-3)", color: "var(--fg-1)", fontSize: 10, fontWeight: 500, display: "grid", placeItems: "center", letterSpacing: "0.02em" }}>
                      {(u.name || u.email || "?").split(" ").map((n) => n[0]).slice(0, 2).join("")}
                    </div>
                    <div>
                      <div style={{ color: "var(--fg-0)", fontWeight: 500 }}>{u.name || u.email}</div>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-3)" }}>{u.email}</div>
                    </div>
                  </div>
                </td>
                <td className="dim">{u.role}</td>
                <td className="dim">{formatOps(u.ops)}</td>
                <td className="dim">{AGENT_USER_LEVELS.find((l) => l.id === (u.agentAccess || "read"))?.label}</td>
                <td className="dim mono" style={{ fontSize: 11 }}>{formatLast(u.joinedAt || u.last)}</td>
                <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  <button className="btn" data-variant="ghost" data-size="sm" onClick={() => setEditing(u)}>Editar</button>
                  {ownerId && u.userId !== ownerId && (
                    <button className="btn" data-variant="ghost" data-size="sm" title="Excluir usuário" aria-label={`Excluir ${u.name}`} onClick={() => setRemoving(u)}><I.Trash size={13} /></button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <UserModal initial={editing.email ? editing : null} onClose={() => setEditing(null)} onSave={save} />}
      {removing && (
        <Modal title="Excluir usuário?" subtitle={`${removing.name} · ${removing.email}`} onClose={() => setRemoving(null)} width={440}
          footer={<>
            <button className="btn" onClick={() => setRemoving(null)}>Cancelar</button>
            <CkBusyButton variant="danger" onClick={remove} busyLabel="Excluindo…">Excluir usuário</CkBusyButton>
          </>}>
          <p style={{ margin: 0, fontSize: 13.5, color: "var(--fg-1)" }}>A pessoa perde o acesso a esta unidade na hora. O que ela já registrou continua no sistema. Para voltar, é só convidar de novo com o mesmo e-mail.</p>
        </Modal>
      )}
    </div>
  );
}

// Catálogo de módulos do app (espelha a sidebar em shell.jsx).
// Mantenha sincronizado quando adicionar/remover módulos da navegação.
const USER_MODULES = [
  { id: "dashboard", label: "Dashboard"        },
  { id: "stock",     label: "Estoque"          },
  { id: "production", label: "Produção"        },
  { id: "supply",     label: "Cadeia de suprimentos" },
  { id: "distribution", label: "Central de Distribuição" },
  { id: "recipes",   label: "Fichas técnicas"  },
  { id: "pdv",       label: "PDV"              },
  { id: "revenue",   label: "Faturamento"      },
  { id: "crm",       label: "CRM"              },
  { id: "loyalty",   label: "Cartão Fidelidade" },
  { id: "staff",     label: "Escala"           },
  { id: "requests",  label: "Requisições"      },
  { id: "purchases", label: "Compras"          },
  { id: "cmv",       label: "CMV & margem"     },
  { id: "finance",   label: "Financeiro"       },
  { id: "boletos",   label: "Boletos"          },
  { id: "dre",       label: "DRE & Fechamento" },
  { id: "settings",  label: "Configurações"    },
];
const ALL_MODULE_IDS = USER_MODULES.map((m) => m.id);

// Sugestão padrão de módulos por papel — usuário pode customizar livremente depois.
// (espelhado em ROLE_DEFAULT_MODULES no shell.jsx e app.role_default_modules no banco)
const ROLE_MODULE_PRESETS = {
  "Super Admin":      ALL_MODULE_IDS,
  "Gestor de marca":  ALL_MODULE_IDS.filter((m) => m !== "settings"),
  "Operador cozinha": ["dashboard", "stock", "requests", "recipes", "production"],
  "Estoquista":       ["dashboard", "stock", "requests", "purchases", "production", "supply", "boletos"],
  "Contador":         ["dashboard", "revenue", "cmv", "finance", "boletos", "dre"],
  "Visualização":     ["dashboard"],
};

function generatePassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  const arr = new Uint32Array(12);
  (window.crypto || window.msCrypto).getRandomValues(arr);
  for (let i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length];
  return out;
}

function UserModal({ initial, onClose, onSave }) {
  const [name, setName]     = useState(initial?.name || "");
  const [email, setEmail]   = useState(initial?.email || "");
  const [password, setPassword] = useState(initial ? "" : generatePassword());
  const [showPwd, setShowPwd]   = useState(true);
  // Em modo edição: toggle "Trocar senha" — quando ligado, gera nova senha
  const [changePwd, setChangePwd] = useState(false);
  const [role, setRole]   = useState(initial?.role || "Operador cozinha");
  const [ops, setOps]     = useState(window.matchMemberOps(initial?.ops)[0]?.id || "todas");
  const [agentAccess, setAgentAccess] = useState(initial?.agentAccess || "read");
  const [saving, setSaving] = useState(false);
  const [modules, setModules] = useState(
    initial?.modules || ROLE_MODULE_PRESETS[initial?.role || "Operador cozinha"] || ["dashboard"]
  );
  // Senha é obrigatória ao criar; ao editar só importa se "Trocar senha" estiver ligado
  const pwdProvided = typeof password === "string" && password.length >= 6;
  const pwdOk = initial ? (!changePwd || pwdProvided) : pwdProvided;
  const valid = name.trim() && /\S+@\S+\.\S+/.test(email) && modules.length > 0 && pwdOk;

  const copyPwd = async () => {
    try {
      await navigator.clipboard.writeText(password);
      window.showToast?.("Senha copiada", { tone: "ok", ttl: 1800 });
    } catch (_) { /* noop */ }
  };

  const submit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    try {
      const payload = { name: name.trim(), email: email.trim(), role, ops, modules, agentAccess };
      if (!initial) payload.password = password;
      else if (changePwd && pwdProvided) payload.password = password;
      await onSave(payload);
    } finally {
      setSaving(false);
    }
  };

  const toggleChangePwd = (on) => {
    setChangePwd(on);
    if (on && !password) setPassword(generatePassword());
    if (!on) setPassword("");
  };

  // Trocar de papel substitui os módulos pelo preset; o usuário pode ajustar depois.
  const onRoleChange = (next) => {
    setRole(next);
    setModules(ROLE_MODULE_PRESETS[next] || ["dashboard"]);
  };

  const toggleModule = (id) => {
    setModules((cur) => cur.includes(id) ? cur.filter((m) => m !== id) : [...cur, id]);
  };
  const selectAll  = () => setModules(ALL_MODULE_IDS);
  const selectNone = () => setModules([]);
  const applyPreset = () => setModules(ROLE_MODULE_PRESETS[role] || []);

  return (
    <Modal title={initial ? "Editar usuário" : "Criar usuário"}
      subtitle={initial ? null : "O usuário poderá entrar imediatamente com o e-mail e a senha definidos aqui."}
      onClose={saving ? undefined : onClose}
      width={560}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving}
                onClick={submit}>
          {saving ? (initial ? "Salvando…" : "Criando…") : (initial ? "Salvar" : "Criar usuário")}
        </button>
      </>}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <FormRow label="Nome">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </FormRow>
        <FormRow label="E-mail">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!!initial} />
        </FormRow>

        {!initial && (
          <div style={{ gridColumn: "1 / -1" }}>
            <FormRow label="Senha inicial" hint="Mínimo 6 caracteres. Compartilhe com o usuário — ele pode trocar depois.">
              <div style={{ display: "flex", gap: 6 }}>
                <input className="input mono" type={showPwd ? "text" : "password"}
                       value={password} onChange={(e) => setPassword(e.target.value)}
                       style={{ flex: 1 }} />
                <button type="button" className="btn" data-size="sm" data-variant="ghost"
                        onClick={() => setShowPwd((v) => !v)} title={showPwd ? "Ocultar" : "Mostrar"}>
                  {showPwd ? "Ocultar" : "Mostrar"}
                </button>
                <button type="button" className="btn" data-size="sm" data-variant="ghost"
                        onClick={() => setPassword(generatePassword())} title="Gerar nova senha">
                  ↻ Gerar
                </button>
                <button type="button" className="btn" data-size="sm" data-variant="ghost"
                        onClick={copyPwd} title="Copiar senha">
                  Copiar
                </button>
              </div>
            </FormRow>
          </div>
        )}

        {initial && (
          <div style={{ gridColumn: "1 / -1" }}>
            <label style={{
              display: "flex", alignItems: "center", gap: 10,
              padding: "10px 12px",
              background: changePwd ? "var(--warn-soft)" : "var(--bg-2)",
              border: `1px solid ${changePwd ? "var(--warn-line)" : "var(--line)"}`,
              borderRadius: 6, cursor: "pointer",
            }}>
              <input type="checkbox" checked={changePwd} onChange={(e) => toggleChangePwd(e.target.checked)} />
              <div style={{ flex: 1, fontSize: 12 }}>
                <strong style={{ color: "var(--fg-0)" }}>Trocar senha</strong>
                <div style={{ color: "var(--fg-3)", fontSize: 10.5, marginTop: 2 }}>
                  Define uma nova senha de acesso para o usuário. A senha atual será invalidada.
                </div>
              </div>
            </label>
            {changePwd && (
              <div style={{ marginTop: 10 }}>
                <FormRow label="Nova senha" hint={pwdProvided ? "Compartilhe com o usuário." : "Mínimo 6 caracteres."}>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input className="input mono" type={showPwd ? "text" : "password"}
                           value={password} onChange={(e) => setPassword(e.target.value)}
                           style={{ flex: 1, ...(pwdProvided ? null : { borderColor: "var(--crit)" }) }} />
                    <button type="button" className="btn" data-size="sm" data-variant="ghost"
                            onClick={() => setShowPwd((v) => !v)}>
                      {showPwd ? "Ocultar" : "Mostrar"}
                    </button>
                    <button type="button" className="btn" data-size="sm" data-variant="ghost"
                            onClick={() => setPassword(generatePassword())}>
                      ↻ Gerar
                    </button>
                    <button type="button" className="btn" data-size="sm" data-variant="ghost"
                            onClick={copyPwd}>
                      Copiar
                    </button>
                  </div>
                </FormRow>
              </div>
            )}
          </div>
        )}

        <FormRow label="Função">
          <select className="select" value={role} onChange={(e) => onRoleChange(e.target.value)}>
            <option>Super Admin</option>
            <option>Gestor de marca</option>
            <option>Operador cozinha</option>
            <option>Estoquista</option>
            <option>Contador</option>
            <option>Visualização</option>
          </select>
        </FormRow>
        <FormRow label="Operações">
          <select className="select" value={ops} onChange={(e) => setOps(e.target.value)}>
            <option value="todas">Todas as operações</option>
            {MOCK.OPERATIONS.filter((o) => o.id !== "all").map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
        </FormRow>

        <div style={{ gridColumn: "1 / -1" }}>
          <FormRow label="Agente de IA (Muse)" hint="Vale só nos módulos marcados abaixo. Só leitura: consulta. Total: também lança, altera e apaga.">
            <select className="select" value={agentAccess} onChange={(e) => setAgentAccess(e.target.value)}>
              {AGENT_USER_LEVELS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </FormRow>
        </div>

        {/* Módulos de acesso · ocupa as duas colunas */}
        <div style={{ gridColumn: "1 / -1", marginTop: 4 }}>
          <div style={{
            display: "flex", alignItems: "baseline", gap: 10, marginBottom: 8,
          }}>
            <span style={{
              fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)",
              letterSpacing: "0.08em", textTransform: "uppercase",
            }}>Módulos de acesso</span>
            <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)" }}>
              {modules.length}/{ALL_MODULE_IDS.length}
            </span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" data-variant="ghost" data-size="sm"
                    onClick={applyPreset} title={`Aplicar preset de "${role}"`}>
              Preset · {role}
            </button>
            <button type="button" className="btn" data-variant="ghost" data-size="sm"
                    onClick={selectAll}>Todos</button>
            <button type="button" className="btn" data-variant="ghost" data-size="sm"
                    onClick={selectNone}>Nenhum</button>
          </div>
          <div style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gap: 6,
          }}>
            {USER_MODULES.filter((m) => m.id !== "loyalty" || window.loyaltyEnabled?.(window.getStoredSession?.()?.tenantId))
              .filter((m) => m.id !== "pdv" || window.pdvEnabled?.(window.getStoredSession?.()?.tenantId)).map((m) => {
              const on = modules.includes(m.id);
              return (
                <button
                  key={m.id} type="button"
                  onClick={() => toggleModule(m.id)}
                  style={{
                    display: "flex", alignItems: "center", gap: 8,
                    padding: "8px 10px", borderRadius: 4, cursor: "pointer",
                    background:   on ? "var(--accent-soft)" : "var(--bg-2)",
                    border: `1px solid ${on ? "var(--accent-line)" : "var(--line)"}`,
                    color: on ? "var(--fg-0)" : "var(--fg-2)",
                    fontSize: 12, textAlign: "left",
                    transition: "all 120ms ease",
                  }}>
                  <span style={{
                    width: 14, height: 14, borderRadius: 3, flexShrink: 0,
                    background: on ? "var(--accent-bright)" : "transparent",
                    border: `1px solid ${on ? "var(--accent-bright)" : "var(--line-strong)"}`,
                    display: "grid", placeItems: "center",
                  }}>
                    {on && <I.Check size={10} style={{ color: "var(--accent-fg)" }} />}
                  </span>
                  {m.label}
                </button>
              );
            })}
          </div>
          {modules.length === 0 && (
            <div style={{
              marginTop: 8, padding: "8px 10px",
              background: "var(--warn-soft)", border: "1px solid var(--warn-line)",
              borderRadius: 4, fontSize: 11.5, color: "var(--warn)",
              display: "flex", alignItems: "center", gap: 8,
            }}>
              <I.AlertTriangle size={12} />
              <span>Selecione ao menos 1 módulo — usuário sem acesso não consegue entrar.</span>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ===== Agentes de IA · chaves de API para o servidor MCP =====
// Cada chave vira um usuário-bot da unidade (role manager, módulos escolhidos);
// o MCP (edge function `mcp`) executa as ferramentas sob a RLS desse bot.
// Módulos, níveis de acesso e textos de conexão ficam em lib-supabase.jsx.
const agentClaudeCmd = (key) =>
  `claude mcp add --transport http cloud-kitchen ${agentMcpUrl()} --header "Authorization: Bearer ${key}"`;
const agentFmtDate = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";

async function agentCopy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    window.showToast?.(`${label} copiado`, { tone: "ok", ttl: 1800 });
  } catch (_) { /* noop */ }
}

function AgentsTab() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tenantId, setTenantId] = useState(null);
  const [keys, setKeys] = useState([]);
  const [tabLoading, setTabLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState(null);

  const reload = async (tid = tenantId) => {
    if (!tid) return;
    const { data, error } = await dbListAgentKeys(tid);
    if (error) window.showToast?.(`Erro ao carregar chaves: ${error.message}`, { tone: "crit", ttl: 4500 });
    else setKeys(data);
  };

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setTabLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        if (cancelled) return;
        const tid = ctx?.tenant?.id || null;
        setTenantId(tid);
        if (tid) await reload(tid);
      } finally {
        if (!cancelled) setTabLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  if (tabLoading) return <PageLoading label="Carregando agentes…" variant="table" hint="" />;
  if (!dbStatus.isOnline || !tenantId) {
    return <p style={{ margin: 0, color: "var(--warn)", fontSize: 13 }}>Agentes de IA só ficam disponíveis com Supabase online.</p>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13, maxWidth: 640 }}>
          Agentes de IA (Muse, Claude e outros clientes MCP) consultam e operam a unidade sem abrir o navegador.
          Cada pessoa conecta o próprio agente no menu do usuário, com o acesso do login dela. Aqui você vê e revoga todas as conexões e cria chaves avulsas, que não são de um login.
        </p>
        <button className="btn" data-variant="primary" data-size="sm" onClick={() => setCreating(true)}>
          <I.Plus size={13} />Nova chave
        </button>
      </div>

      <div className="card">
        <div className="card-body" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="h-eyebrow" style={{ margin: 0 }}>Endereço MCP</span>
          <code className="mono" style={{ flex: 1, fontSize: 11.5, color: "var(--fg-1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{agentMcpUrl()}</code>
          <button className="btn" data-size="sm" onClick={() => agentCopy(agentMcpUrl(), "Endereço")}>Copiar</button>
        </div>
      </div>

      <div className="card">
        <table className="table">
          <thead>
            <tr><th>Agente</th><th>Chave</th><th>Acesso</th><th>Criada</th><th>Último uso</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {keys.length === 0 ? (
              <tr><td colSpan={7} className="dim" style={{ textAlign: "center", padding: 24 }}>Nenhuma chave criada</td></tr>
            ) : keys.map((k) => (
              <tr key={k.id}>
                <td style={{ color: "var(--fg-0)", fontWeight: 500 }}>{k.name}</td>
                <td className="mono dim" style={{ fontSize: 11 }}>{k.key_prefix}…</td>
                <td className="dim">{agentAccessLabel(k)}</td>
                <td className="dim mono" style={{ fontSize: 11 }}>{agentFmtDate(k.created_at)}</td>
                <td className="dim mono" style={{ fontSize: 11 }}>{agentFmtDate(k.last_used_at)}</td>
                <td>{k.revoked_at
                  ? <span className="badge" data-tone="crit">Revogada</span>
                  : <span className="badge" data-tone="ok">Ativa</span>}</td>
                <td>{!k.revoked_at && (
                  <button className="btn" data-variant="ghost" data-size="sm" onClick={() => setRevoking(k)}>Revogar</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {creating && <AgentKeyModal tenantId={tenantId} onClose={() => setCreating(false)} onCreated={() => reload()} />}
      {revoking && <AgentRevokeModal tenantId={tenantId} agentKey={revoking}
        onClose={() => setRevoking(null)} onRevoked={() => { setRevoking(null); reload(); }} />}
    </div>
  );
}

function AgentKeyModal({ tenantId, onClose, onCreated }) {
  const [name, setName] = useState("");
  const [access, setAccess] = useState({}); // { módulo: nível }; ausente = sem acesso
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [createdKey, setCreatedKey] = useState(null);
  const valid = name.trim() && Object.keys(access).length > 0;

  const setLevel = (id, level) => setAccess((cur) => {
    const next = { ...cur };
    if (level) next[id] = level; else delete next[id];
    return next;
  });

  const submit = async () => {
    if (savingRef.current || !valid) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const { data, error } = await dbCreateAgentKey(tenantId, { name: name.trim(), access });
      if (error) { window.showToast?.(`Erro ao criar chave: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      setCreatedKey(data.key);
      onCreated();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (createdKey) {
    return (
      <Modal title="Chave criada" subtitle="Copie agora: por segurança, ela não será exibida de novo." onClose={onClose} width={620}
        footer={<button className="btn" data-variant="primary" data-size="sm" onClick={onClose}>Concluir</button>}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <FormRow label="Chave de API">
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input mono" readOnly value={createdKey} style={{ flex: 1, fontSize: 11.5 }} />
              <button className="btn" data-size="sm" onClick={() => agentCopy(createdKey, "Chave")}>Copiar</button>
            </div>
          </FormRow>
          <FormRow label="Muse · mensagem para colar na conversa">
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <textarea className="input" readOnly rows={6} value={agentMusePrompt()} style={{ flex: 1, fontSize: 11.5, resize: "none" }} />
              <button className="btn" data-size="sm" onClick={() => agentCopy(agentMusePrompt(), "Texto")}>Copiar</button>
            </div>
            <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--fg-2)" }}>
              A chave vai só no campo seguro que o Muse abrir. Não cole a chave na conversa.
            </p>
          </FormRow>
          <FormRow label="Claude Code · comando para conectar">
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <textarea className="input mono" readOnly rows={3} value={agentClaudeCmd(createdKey)} style={{ flex: 1, fontSize: 11, resize: "none" }} />
              <button className="btn" data-size="sm" onClick={() => agentCopy(agentClaudeCmd(createdKey), "Comando")}>Copiar</button>
            </div>
          </FormRow>
          <p style={{ margin: 0, fontSize: 12, color: "var(--fg-2)" }}>
            Outros clientes MCP: use o endereço {agentMcpUrl()} com o cabeçalho <span className="mono">Authorization: Bearer &lt;chave&gt;</span>.
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Nova chave de agente" subtitle="Chave avulsa, sem login. Escolha o que ela pode fazer em cada módulo." onClose={saving ? undefined : onClose} width={480}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving} onClick={submit}>
          {saving ? "Criando…" : "Criar chave"}
        </button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <FormRow label="Nome do agente">
          <input className="input" autoFocus placeholder="Ex.: Muse do estoquista" value={name} onChange={(e) => setName(e.target.value)} />
        </FormRow>
        <FormRow label="Acesso por módulo">
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {AGENT_MODULES.map((m) => (
              <label key={m.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 13, color: "var(--fg-1)" }}>
                {m.label}
                <select className="select" value={access[m.id] || ""} onChange={(e) => setLevel(m.id, e.target.value)} style={{ width: 220 }}>
                  <option value="">Sem acesso</option>
                  {m.levels.map((l) => <option key={l} value={l}>{AGENT_LEVEL_LABELS[l]}</option>)}
                </select>
              </label>
            ))}
          </div>
        </FormRow>
      </div>
    </Modal>
  );
}

function AgentRevokeModal({ tenantId, agentKey, onClose, onRevoked }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const confirm = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const { error } = await dbRevokeAgentKey(tenantId, agentKey.id);
      if (error) { window.showToast?.(`Erro ao revogar: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      window.showToast?.(`Chave de ${agentKey.name} revogada`, { tone: "warn" });
      onRevoked();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal title="Revogar chave" onClose={busy ? undefined : onClose} width={440}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose} disabled={busy}>Cancelar</button>
        <button className="btn" data-variant="danger" data-size="sm" onClick={confirm} disabled={busy}>
          {busy ? "Revogando…" : "Revogar"}
        </button>
      </>}>
      <p style={{ margin: 0, fontSize: 13, color: "var(--fg-1)" }}>
        O agente <b>{agentKey.name}</b> perde o acesso imediatamente. Isso não pode ser desfeito: para voltar, crie uma chave nova.
      </p>
    </Modal>
  );
}

function BillingTab() {
  return (
    <div style={{ maxWidth: 720 }}>
      <div className="card">
        <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 16 }}>
            <div style={{ flex: 1 }}>
              <div className="h-eyebrow" style={{ marginBottom: 4 }}>Plano atual</div>
              <h3 style={{ margin: 0, fontSize: 22, fontWeight: 500, color: "var(--fg-0)", letterSpacing: "-0.018em" }}>Pro · 4 operações</h3>
              <div style={{ color: "var(--fg-2)", fontSize: 12.5, marginTop: 4 }}>Próxima cobrança · 28/05/2026</div>
            </div>
            <span className="mono" style={{ fontSize: 26, color: "var(--fg-0)", fontWeight: 500, letterSpacing: "-0.02em" }}>R$ 489/mês</span>
          </div>
          <div className="hr" />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
            <SummaryStat label="SKUs" value={`${(MOCK.STOCK_ITEMS || []).length} / 250`} />
            <SummaryStat label="Operações" value={`${(MOCK.OPERATIONS || []).filter((o) => o.id !== "all").length} / 6`} />
            <SummaryStat label="Usuários" value="— / 10" />
          </div>
          <div className="hr" />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ fontSize: 12.5, color: "var(--fg-2)" }}>Próximo plano: <span style={{ color: "var(--fg-0)" }}>Scale</span> · 10 operações · R$ 989/mês</div>
            <button className="btn" data-size="sm" onClick={() => notImplemented("Upgrade de plano")}>Ver upgrade</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Catálogo de integrações disponíveis. Por enquanto é só front: vincular uma
// integração apenas registra o link na operação — a conexão/sincronização real
// virá com o backend (por isso o badge "Em breve" na aba).
const INTEGRATION_CATALOG = [
  { id: "ifood",    label: "iFood",    category: "Delivery",    color: "#ea1d2c", accountLabel: "Handle / loja", placeholder: "@minhamarca" },
  { id: "rappi",    label: "Rappi",    category: "Delivery",    color: "#ff5a1f", accountLabel: "ID da loja",    placeholder: "store_123" },
  { id: "food99",   label: "99Food",   category: "Delivery",    color: "#ffca00", accountLabel: "ID da loja",    placeholder: "loja_123" },
  { id: "whatsapp", label: "WhatsApp", category: "Pedidos",     color: "#25d366", accountLabel: "Número",        placeholder: "+55 11 90000-0000" },
  { id: "stone",    label: "Stone",    category: "Pagamentos",  color: "#00a868", accountLabel: "Stone code",    placeholder: "Código do ponto" },
  { id: "anotaai",  label: "Anota AI", category: "Cardápio",    color: "#7c3aed", accountLabel: "Subdomínio",    placeholder: "minhaloja" },
];
const integrationById = (id) => INTEGRATION_CATALOG.find((c) => c.id === id);

function IntegrationsTab() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [ops, setOps]       = useState(MOCK.OPERATIONS.filter((o) => o.id !== "all"));
  const [links, setLinks]   = useState({}); // { [opId]: [{ id, account }] }
  const [adding, setAdding] = useState(null); // operação em configuração
  const [tabLoading, setTabLoading] = useState(true);

  // Mesma fonte da aba Operações: usa as operações reais do tenant quando online.
  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setTabLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        if (cancelled) return;
        const tid = ctx?.tenant?.id || null;
        if (!tid) return;
        const { data, source: src } = await dbListOperations(tid);
        if (cancelled) return;
        if (src === "db") {
          setOps((data || []).map((row) => ({
            id: row.id, slug: row.slug, name: row.name,
            short: row.short_label, color: row.color, iFood: row.ifood_handle,
          })));
        }
      } finally {
        if (!cancelled) setTabLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const addLink = (opId, link) => {
    setLinks((cur) => ({ ...cur, [opId]: [...(cur[opId] || []), link] }));
    const cat = integrationById(link.id);
    window.showToast?.(`${cat?.label || "Integração"} vinculada · em breve`, { tone: "ok" });
  };
  const removeLink = (opId, catalogId) => {
    setLinks((cur) => ({ ...cur, [opId]: (cur[opId] || []).filter((l) => l.id !== catalogId) }));
  };

  if (tabLoading) return <PageLoading label="Carregando integrações…" variant="table" hint="" />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13, maxWidth: 620 }}>
          Conecte plataformas externas — delivery, pagamentos e pedidos — a cada operação.
          Cada integração fica vinculada a uma marca específica.
        </p>
        <span className="badge" data-tone="warn">Em breve</span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {ops.map((o) => {
          const opLinks = links[o.id] || [];
          return (
            <div key={o.id} className="card">
              <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 50, background: o.color }} />
                    <div>
                      <div style={{ color: "var(--fg-0)", fontWeight: 500 }}>{o.name}</div>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)" }}>OPER-{o.short}</div>
                    </div>
                  </div>
                  <button className="btn" data-variant="primary" data-size="sm" onClick={() => setAdding(o)}>
                    <I.Plus size={13} />Adicionar integração
                  </button>
                </div>

                {opLinks.length === 0 ? (
                  <div style={{ fontSize: 12.5, color: "var(--fg-3)", padding: "4px 0" }}>
                    Nenhuma integração vinculada ainda.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {opLinks.map((l) => {
                      const cat = integrationById(l.id);
                      if (!cat) return null;
                      return (
                        <div key={l.id} style={{
                          display: "flex", alignItems: "center", gap: 10,
                          padding: "8px 10px", background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4,
                        }}>
                          <span style={{
                            width: 26, height: 26, borderRadius: 6, flexShrink: 0,
                            background: cat.color, color: "#fff", fontSize: 12, fontWeight: 600,
                            display: "grid", placeItems: "center",
                          }}>{cat.label[0]}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 12.5, color: "var(--fg-1)", fontWeight: 500 }}>
                              {cat.label} <span style={{ color: "var(--fg-3)", fontWeight: 400 }}>· {cat.category}</span>
                            </div>
                            {l.account && (
                              <div style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-3)", marginTop: 1 }}>{l.account}</div>
                            )}
                          </div>
                          <span className="badge" data-tone="warn">Em breve</span>
                          <button className="btn" data-variant="ghost" data-size="sm"
                                  onClick={() => removeLink(o.id, l.id)}
                                  title="Remover integração"
                                  style={{ padding: "3px 6px", color: "var(--crit)" }}>
                            <I.Trash size={11} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {adding && (
        <IntegrationModal
          operation={adding}
          existing={(links[adding.id] || []).map((l) => l.id)}
          onClose={() => setAdding(null)}
          onAdd={(link) => { addLink(adding.id, link); setAdding(null); }}
        />
      )}
    </div>
  );
}

function IntegrationModal({ operation, existing, onClose, onAdd }) {
  const [selected, setSelected] = useState(null);
  const [account, setAccount]   = useState("");
  const cat = selected ? integrationById(selected) : null;

  const pick = (id) => {
    setSelected(id);
    setAccount("");
  };

  return (
    <Modal title="Adicionar integração" subtitle={`${operation.name} · OPER-${operation.short}`} onClose={onClose} width={520}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!selected}
                onClick={() => onAdd({ id: selected, account: account.trim() || null })}>
          Vincular à operação
        </button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <span style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.08em", textTransform: "uppercase" }}>
            Plataforma
          </span>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, marginTop: 8 }}>
            {INTEGRATION_CATALOG.map((c) => {
              const linked = existing.includes(c.id);
              const on = selected === c.id;
              return (
                <button
                  key={c.id} type="button"
                  disabled={linked}
                  onClick={() => pick(c.id)}
                  style={{
                    display: "flex", alignItems: "center", gap: 8,
                    padding: "8px 10px", borderRadius: 4, textAlign: "left",
                    cursor: linked ? "not-allowed" : "pointer",
                    opacity: linked ? 0.45 : 1,
                    background:   on ? "var(--accent-soft)" : "var(--bg-2)",
                    border: `1px solid ${on ? "var(--accent-line)" : "var(--line)"}`,
                    color: on ? "var(--fg-0)" : "var(--fg-2)",
                    transition: "all 120ms ease",
                  }}>
                  <span style={{
                    width: 22, height: 22, borderRadius: 5, flexShrink: 0,
                    background: c.color, color: "#fff", fontSize: 11, fontWeight: 600,
                    display: "grid", placeItems: "center",
                  }}>{c.label[0]}</span>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 500 }}>{c.label}</div>
                    <div style={{ fontSize: 10, color: "var(--fg-3)" }}>{linked ? "vinculado" : c.category}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {cat && (
          <FormRow label={cat.accountLabel} hint="opcional">
            <input className="input mono" autoFocus value={account}
                   onChange={(e) => setAccount(e.target.value)}
                   placeholder={cat.placeholder} />
          </FormRow>
        )}
      </div>
    </Modal>
  );
}

// ===== Aba Agilizone (integração org-level) =====
// A Agilizone agrega os pedidos de todas as marcas de uma loja. Aqui o tenant
// cadastra as chaves (1 conta = 1 dark kitchen), ativa a integração e atrela cada
// "marca" (ifoodOrder.merchant.name) a uma operação. Tudo via edge function
// agilizone-admin (service_role) — o client_secret nunca volta pro cliente.
function AgilizoneTab() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tid, setTid] = useState(null);
  const [ops, setOps] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // conta em edição; {} = nova
  const [otherActive, setOtherActive] = useState(false); // trava: Foody Delivery ativa?

  const reload = async (tenantId) => {
    const { data, error } = await dbAgilizoneListAccounts(tenantId);
    if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
    setAccounts(data?.accounts || []);
    setOtherActive(!!data?.otherActive);
  };

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        const t = ctx?.tenant?.id || null;
        if (cancelled) return;
        setTid(t);
        if (!t) return;
        const { data: opsData } = await dbListOperations(t);
        if (cancelled) return;
        setOps((opsData || []).filter((o) => o.id !== "all").map((r) => ({ id: r.id, name: r.name, short: r.short_label })));
        await reload(t);
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  if (loading) return <PageLoading label="Carregando integração Agilizone…" variant="table" hint="" />;

  if (!dbStatus.isOnline || !tid) {
    return (
      <div style={{ fontSize: 12.5, color: "var(--warn)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 4 }}>
        A integração Agilizone só pode ser gerenciada com Supabase online.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13, maxWidth: 640 }}>
          A Agilizone agrega os pedidos de todas as marcas de uma loja. Cadastre as chaves,
          ative a integração e atrele cada marca a uma operação — o faturamento é dividido
          por operação automaticamente.
        </p>
        <button className="btn" data-variant="primary" data-size="sm" onClick={() => setEditing({})}>
          <I.Plus size={13} />Nova conta
        </button>
      </div>

      {otherActive && (
        <div style={{ fontSize: 12, color: "var(--warn)", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 6, padding: "10px 14px", display: "flex", gap: 8 }}>
          <I.AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            A integração <b>Foody Delivery</b> está ativa. Só uma integração de logística pode estar
            ativa por vez — desative-a em <b>Configurações → Foody Delivery</b> antes de ativar a Agilizone.
          </span>
        </div>
      )}

      {accounts.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--fg-3)", padding: "16px 0" }}>
          Nenhuma conta Agilizone cadastrada. Clique em <b>Nova conta</b> para começar.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {accounts.map((acc) => (
            <AgilizoneAccountCard key={acc.id} tid={tid} acc={acc} ops={ops} lockActive={otherActive}
              onEdit={() => setEditing(acc)} onChanged={() => reload(tid)} />
          ))}
        </div>
      )}

      {editing && (
        <AgilizoneAccountModal tid={tid} initial={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); reload(tid); }} />
      )}
    </div>
  );
}

function AgilizoneAccountCard({ tid, acc, ops, lockActive, onEdit, onChanged }) {
  const [brands, setBrands] = useState(null);  // null = carregando salvos
  const [map, setMap]       = useState({});    // merchant -> operationId | ""
  const [pulling, setPulling]   = useState(false);
  const [saving, setSaving]     = useState(false);
  const [toggling, setToggling] = useState(false);

  // persistência: carrega os mapeamentos já salvos ao montar (sem chamar a Agilizone)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await dbAgilizoneListBrandMap(tid, acc.id);
      if (cancelled) return;
      const bs = error ? [] : (data?.brands || []);
      setBrands(bs);
      setMap(Object.fromEntries(bs.map((b) => [b.merchant, b.operationId || ""])));
    })();
    return () => { cancelled = true; };
  }, [tid, acc.id]);

  // Atualizar: busca marcas ao vivo na Agilizone (acha novas) preservando seleções
  const pull = async () => {
    if (pulling) return;
    setPulling(true);
    try {
      const { data, error } = await dbAgilizoneDiscoverBrands(tid, acc.id);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      const bs = data?.brands || [];
      setBrands(bs);
      setMap((prev) => Object.fromEntries(bs.map((b) => [b.merchant, prev[b.merchant] ?? (b.operationId || "")])));
      window.showToast?.(`${bs.length} marcas encontradas`, { tone: "ok" });
    } finally { setPulling(false); }
  };

  const toggle = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      const { error } = await dbAgilizoneToggleAccount(tid, acc.id, !acc.is_active);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      window.showToast?.(acc.is_active ? "Integração pausada" : "Integração ativada", { tone: "ok" });
      onChanged?.();
    } finally { setToggling(false); }
  };

  const saveMap = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const mappings = (brands || []).map((b) => ({ merchant: b.merchant, operationId: map[b.merchant] || null }));
      const { data, error } = await dbAgilizoneSaveBrandMap(tid, acc.id, mappings);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      window.showToast?.(`Mapeamento salvo · ${data?.saved || 0} vinculada(s)${data?.ingestQueued ? " · sincronizando faturamento…" : ""}`, { tone: "ok" });
      onChanged?.();
    } finally { setSaving(false); }
  };

  const maskedId = acc.client_id ? `${acc.client_id.slice(0, 8)}…${acc.client_id.slice(-4)}` : "—";
  const mappedCount = brands ? brands.filter((b) => map[b.merchant]).length : 0;

  return (
    <div className="card">
      <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <div style={{ color: "var(--fg-0)", fontWeight: 500, display: "flex", alignItems: "center", gap: 8 }}>
              {acc.label}
              <span className="badge" data-tone={acc.is_active ? "ok" : "warn"}>{acc.is_active ? "Ativa" : "Pausada"}</span>
              <span className="badge">{acc.environment}</span>
            </div>
            <div style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-3)", marginTop: 2 }}>
              {maskedId}{acc.last_synced_at ? ` · sync ${new Date(acc.last_synced_at).toLocaleString("pt-BR")}` : " · nunca sincronizado"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onEdit} disabled={pulling || saving || toggling}>Editar</button>
            <button className="btn" data-size="sm" onClick={toggle}
              disabled={toggling || (!acc.is_active && lockActive)}
              title={!acc.is_active && lockActive ? "Desative a integração Foody Delivery antes de ativar a Agilizone" : undefined}>
              {toggling ? "…" : acc.is_active ? "Pausar" : "Ativar"}
            </button>
            <button className="btn" data-variant="primary" data-size="sm" onClick={pull} disabled={pulling}>
              {pulling ? "Atualizando…" : "Atualizar marcas"}
            </button>
          </div>
        </div>

        {brands && (
          brands.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-3)" }}>
              Nenhuma marca vinculada ainda. Clique em <b>Atualizar marcas</b> para buscar na Agilizone.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 11.5, color: "var(--fg-3)" }}>
                {brands.length} marca(s) · {mappedCount} vinculada(s). Use os <b>itens mais vendidos</b> de cada
                marca para identificá-la e atrelar à operação certa. Marcas em “—” ficam fora do faturamento.
              </div>
              <table className="table">
                <thead>
                  <tr><th>Marca (Agilizone)</th><th style={{ width: 80 }}>Pedidos</th><th style={{ width: 260 }}>Operação</th></tr>
                </thead>
                <tbody>
                  {brands.map((b) => (
                    <tr key={b.merchant}>
                      <td>
                        <div>{b.merchant}</div>
                        {b.topItems && b.topItems.length > 0 && (
                          <div style={{ fontSize: 10.5, color: "var(--fg-3)", marginTop: 3, lineHeight: 1.45 }}>
                            Mais vendidos: {b.topItems.map((it) => `${it.name} (${it.qty})`).join(" · ")}
                          </div>
                        )}
                      </td>
                      <td style={{ fontFamily: "var(--mono)", color: "var(--fg-3)" }}>{b.count}</td>
                      <td>
                        <select className="input" value={map[b.merchant] || ""}
                          onChange={(e) => setMap((m) => ({ ...m, [b.merchant]: e.target.value }))}>
                          <option value="">— ignorar —</option>
                          {ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button className="btn" data-variant="primary" data-size="sm" onClick={saveMap} disabled={saving}>
                  {saving ? "Salvando…" : "Salvar mapeamentos"}
                </button>
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}

function AgilizoneAccountModal({ tid, initial, onClose, onSaved }) {
  const [label, setLabel]               = useState(initial?.label || "");
  const [environment, setEnvironment]   = useState(initial?.environment || "production");
  const [clientId, setClientId]         = useState(initial?.client_id || "");
  const [clientSecret, setClientSecret] = useState("");
  const [saving, setSaving]             = useState(false);
  const isEdit = !!initial?.id;
  const valid = label.trim() && (isEdit || (clientId.trim() && clientSecret.trim()));

  const save = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try {
      const payload = { id: initial?.id, label: label.trim(), environment, clientId: clientId.trim() };
      if (clientSecret.trim()) payload.clientSecret = clientSecret.trim();
      const { data, error } = await dbAgilizoneSaveAccount(tid, payload);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      if (data?.lockedPaused) {
        window.showToast?.("Conta criada PAUSADA — desative a Foody Delivery para ativá-la.", { tone: "warn", ttl: 6000 });
      } else {
        window.showToast?.("Conta Agilizone salva", { tone: "ok" });
      }
      onSaved?.();
    } finally { setSaving(false); }
  };

  return (
    <Modal title={isEdit ? "Editar conta Agilizone" : "Nova conta Agilizone"} onClose={onClose} width={520}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving} onClick={save}>
          {saving ? "Salvando…" : isEdit ? "Salvar" : "Criar conta"}
        </button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <FormRow label="Nome da loja">
          <input className="input" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ex.: Dark Aldeota" />
        </FormRow>
        <FormRow label="Ambiente">
          <select className="input" value={environment} onChange={(e) => setEnvironment(e.target.value)}>
            <option value="production">Produção</option>
            <option value="sandbox">Sandbox</option>
          </select>
        </FormRow>
        <FormRow label="Client ID">
          <input className="input mono" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="uuid do client" />
        </FormRow>
        <FormRow label="Client Secret" hint={isEdit ? "deixe em branco para manter o atual" : ""}>
          <input className="input mono" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)}
                 placeholder={isEdit ? "••••••••" : "uuid do secret"} />
        </FormRow>
      </div>
    </Modal>
  );
}

// ===== Aba Foody Delivery (integração org-level) =====
// A Foody Delivery é o sistema de gestão de logística (last-mile). Aqui o tenant
// cadastra o token de API, ativa a integração e atrela cada ponto de coleta
// (collectionPoint.name) a uma operação. Tudo via edge function foody-admin
// (service_role) — o token nunca volta pro cliente.
// TRAVA: só uma integração de logística ativa por vez (Agilizone × Foody).
function FoodyTab() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tid, setTid] = useState(null);
  const [ops, setOps] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // conta em edição; {} = nova
  const [otherActive, setOtherActive] = useState(false); // trava: Agilizone ativa?

  const reload = async (tenantId) => {
    const { data, error } = await dbFoodyListAccounts(tenantId);
    if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
    setAccounts(data?.accounts || []);
    setOtherActive(!!data?.otherActive);
  };

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        const t = ctx?.tenant?.id || null;
        if (cancelled) return;
        setTid(t);
        if (!t) return;
        const { data: opsData } = await dbListOperations(t);
        if (cancelled) return;
        setOps((opsData || []).filter((o) => o.id !== "all").map((r) => ({ id: r.id, name: r.name, short: r.short_label })));
        await reload(t);
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  if (loading) return <PageLoading label="Carregando integração Foody Delivery…" variant="table" hint="" />;

  if (!dbStatus.isOnline || !tid) {
    return (
      <div style={{ fontSize: 12.5, color: "var(--warn)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 4 }}>
        A integração Foody Delivery só pode ser gerenciada com Supabase online.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13, maxWidth: 640 }}>
          A Foody Delivery gerencia a logística de entrega dos pedidos. Cadastre o token de API,
          ative a integração e atrele cada ponto de coleta a uma operação — Logística e faturamento
          são alimentados automaticamente.
        </p>
        <button className="btn" data-variant="primary" data-size="sm" onClick={() => setEditing({})}>
          <I.Plus size={13} />Nova conta
        </button>
      </div>

      {otherActive && (
        <div style={{ fontSize: 12, color: "var(--warn)", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 6, padding: "10px 14px", display: "flex", gap: 8 }}>
          <I.AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            A integração <b>Agilizone</b> está ativa. Só uma integração de logística pode estar
            ativa por vez — desative-a em <b>Configurações → Agilizone</b> antes de ativar a Foody Delivery.
          </span>
        </div>
      )}

      {accounts.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--fg-3)", padding: "16px 0" }}>
          Nenhuma conta Foody Delivery cadastrada. Clique em <b>Nova conta</b> para começar.
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {accounts.map((acc) => (
            <FoodyAccountCard key={acc.id} tid={tid} acc={acc} ops={ops} lockActive={otherActive}
              onEdit={() => setEditing(acc)} onChanged={() => reload(tid)} />
          ))}
        </div>
      )}

      {editing && (
        <FoodyAccountModal tid={tid} initial={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); reload(tid); }} />
      )}
    </div>
  );
}

function FoodyAccountCard({ tid, acc, ops, lockActive, onEdit, onChanged }) {
  const [points, setPoints] = useState(null);  // null = carregando salvos
  const [map, setMap]       = useState({});    // point -> operationId | ""
  const [pulling, setPulling]   = useState(false);
  const [saving, setSaving]     = useState(false);
  const [toggling, setToggling] = useState(false);

  // persistência: carrega os mapeamentos já salvos ao montar (sem chamar a Foody)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await dbFoodyListPointMap(tid, acc.id);
      if (cancelled) return;
      const ps = error ? [] : (data?.points || []);
      setPoints(ps);
      setMap(Object.fromEntries(ps.map((p) => [p.point, p.operationId || ""])));
    })();
    return () => { cancelled = true; };
  }, [tid, acc.id]);

  // Atualizar: busca pontos ao vivo na Foody (acha novos) preservando seleções
  const pull = async () => {
    if (pulling) return;
    setPulling(true);
    try {
      const { data, error } = await dbFoodyDiscoverPoints(tid, acc.id);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      const ps = data?.points || [];
      setPoints(ps);
      setMap((prev) => Object.fromEntries(ps.map((p) => [p.point, prev[p.point] ?? (p.operationId || "")])));
      window.showToast?.(`${ps.length} ponto(s) de coleta encontrado(s)`, { tone: "ok" });
    } finally { setPulling(false); }
  };

  const toggle = async () => {
    if (toggling) return;
    setToggling(true);
    try {
      const { error } = await dbFoodyToggleAccount(tid, acc.id, !acc.is_active);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      window.showToast?.(acc.is_active ? "Integração pausada" : "Integração ativada", { tone: "ok" });
      onChanged?.();
    } finally { setToggling(false); }
  };

  const saveMap = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const mappings = (points || []).map((p) => ({ point: p.point, operationId: map[p.point] || null }));
      const { data, error } = await dbFoodySavePointMap(tid, acc.id, mappings);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      window.showToast?.(`Mapeamento salvo · ${data?.saved || 0} vinculado(s)${data?.ingestQueued ? " · sincronizando pedidos…" : ""}`, { tone: "ok" });
      onChanged?.();
    } finally { setSaving(false); }
  };

  const maskedToken = acc.token_hint ? `token ····${acc.token_hint}` : "token configurado";
  const mappedCount = points ? points.filter((p) => map[p.point]).length : 0;

  return (
    <div className="card">
      <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <div style={{ color: "var(--fg-0)", fontWeight: 500, display: "flex", alignItems: "center", gap: 8 }}>
              {acc.label}
              <span className="badge" data-tone={acc.is_active ? "ok" : "warn"}>{acc.is_active ? "Ativa" : "Pausada"}</span>
            </div>
            <div style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-3)", marginTop: 2 }}>
              {maskedToken}{acc.last_synced_at ? ` · sync ${new Date(acc.last_synced_at).toLocaleString("pt-BR")}` : " · nunca sincronizado"}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" data-size="sm" onClick={onEdit} disabled={pulling || saving || toggling}>Editar</button>
            <button className="btn" data-size="sm" onClick={toggle}
              disabled={toggling || (!acc.is_active && lockActive)}
              title={!acc.is_active && lockActive ? "Desative a integração Agilizone antes de ativar a Foody Delivery" : undefined}>
              {toggling ? "…" : acc.is_active ? "Pausar" : "Ativar"}
            </button>
            <button className="btn" data-variant="primary" data-size="sm" onClick={pull} disabled={pulling}>
              {pulling ? "Atualizando…" : "Atualizar pontos"}
            </button>
          </div>
        </div>

        {points && (
          points.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-3)" }}>
              Nenhum ponto de coleta vinculado ainda. Clique em <b>Atualizar pontos</b> para buscar na Foody.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 11.5, color: "var(--fg-3)" }}>
                {points.length} ponto(s) de coleta · {mappedCount} vinculado(s). Pontos em “—” ficam fora
                da Logística e do faturamento.
              </div>
              <table className="table">
                <thead>
                  <tr><th>Ponto de coleta (Foody)</th><th style={{ width: 80 }}>Pedidos</th><th style={{ width: 260 }}>Operação</th></tr>
                </thead>
                <tbody>
                  {points.map((p) => (
                    <tr key={p.point}>
                      <td>{p.point}</td>
                      <td style={{ fontFamily: "var(--mono)", color: "var(--fg-3)" }}>{p.count}</td>
                      <td>
                        <select className="input" value={map[p.point] || ""}
                          onChange={(e) => setMap((m) => ({ ...m, [p.point]: e.target.value }))}>
                          <option value="">— ignorar —</option>
                          {ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button className="btn" data-variant="primary" data-size="sm" onClick={saveMap} disabled={saving}>
                  {saving ? "Salvando…" : "Salvar mapeamentos"}
                </button>
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}

function FoodyAccountModal({ tid, initial, onClose, onSaved }) {
  const [label, setLabel]       = useState(initial?.label || "");
  const [apiToken, setApiToken] = useState("");
  const [saving, setSaving]     = useState(false);
  const isEdit = !!initial?.id;
  const valid = label.trim() && (isEdit || apiToken.trim());

  const save = async () => {
    if (saving || !valid) return;
    setSaving(true);
    try {
      const payload = { id: initial?.id, label: label.trim() };
      if (apiToken.trim()) payload.apiToken = apiToken.trim();
      const { data, error } = await dbFoodySaveAccount(tid, payload);
      if (error) { window.showToast?.(error.message, { tone: "crit" }); return; }
      if (data?.lockedPaused) {
        window.showToast?.("Conta criada PAUSADA — desative a Agilizone para ativá-la.", { tone: "warn", ttl: 6000 });
      } else {
        window.showToast?.("Conta Foody Delivery salva", { tone: "ok" });
      }
      onSaved?.();
    } finally { setSaving(false); }
  };

  return (
    <Modal title={isEdit ? "Editar conta Foody Delivery" : "Nova conta Foody Delivery"} onClose={onClose} width={520}
      footer={<>
        <button className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
        <button className="btn" data-variant="primary" data-size="sm" disabled={!valid || saving} onClick={save}>
          {saving ? "Salvando…" : isEdit ? "Salvar" : "Criar conta"}
        </button>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <FormRow label="Nome da loja">
          <input className="input" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ex.: Dark Aldeota" />
        </FormRow>
        <FormRow label="Token de API" hint={isEdit ? "deixe em branco para manter o atual" : "Foody · Minha Conta → APIs e Hooks"}>
          <input className="input mono" type="password" value={apiToken} onChange={(e) => setApiToken(e.target.value)}
                 placeholder={isEdit ? "••••••••" : "token da conta Foody"} />
        </FormRow>
      </div>
    </Modal>
  );
}

// ===== Aba WhatsApp (conexão por tenant via Embedded Signup) =====
// Cada tenant conecta a própria conta WhatsApp Business. O fluxo oficial da Meta
// (Embedded Signup) ainda depende do provisionamento do app na Meta (Tech Provider)
// — até lá o botão "Conectar" fica desabilitado. Aqui mostramos só o STATUS
// (não-secreto) via RPC crm_whatsapp_status; o token nunca trafega no cliente.
function WhatsAppTab() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tid, setTid]         = useState(null);
  const [status, setStatus]   = useState(null);   // null = sem config / não carregado
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (dbStatus.state === "checking") return;
    if (!dbStatus.isOnline) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const ctx = await dbGetCurrentContext();
        const t = ctx?.tenant?.id || null;
        if (cancelled) return;
        setTid(t);
        if (!t) return;
        const { data } = await dbCrmWhatsappStatus(t);
        if (!cancelled) setStatus(data);
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  if (loading) return <PageLoading label="Carregando WhatsApp…" variant="table" hint="" />;

  if (!dbStatus.isOnline || !tid) {
    return (
      <div style={{ fontSize: 12.5, color: "var(--warn)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 4 }}>
        A conexão WhatsApp só pode ser gerenciada com Supabase online.
      </div>
    );
  }

  const connected = !!status?.connected;
  const fmtExpiry = status?.token_expires_at
    ? new Date(status.token_expires_at).toLocaleDateString("pt-BR")
    : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <p style={{ margin: 0, color: "var(--fg-2)", fontSize: 13, maxWidth: 640 }}>
        Conecte a conta <b>WhatsApp Business</b> desta marca para usar o CRM (Conversas e Campanhas).
        A conexão é feita pelo fluxo oficial da Meta — você autoriza e o número fica vinculado a esta unidade.
      </p>

      <div className="card"><div className="card-body" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 40, height: 40, borderRadius: 10, background: connected ? "var(--ok-soft)" : "var(--bg-2)", border: `1px solid ${connected ? "var(--ok-line)" : "var(--line)"}`, color: connected ? "var(--ok)" : "var(--fg-3)" }}>
            <I.WhatsApp size={20} />
          </span>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)" }}>
              {connected ? "Conectado" : "Não conectado"}
            </div>
            <div style={{ fontSize: 12, color: "var(--fg-3)", marginTop: 2 }}>
              {connected
                ? `${status.display_phone || status.phone_number_id || "número vinculado"}${status.is_active ? " · ativo" : " · inativo"}${fmtExpiry ? ` · token expira ${fmtExpiry}` : ""}`
                : "Nenhum número WhatsApp vinculado a esta unidade."}
            </div>
          </div>
        </div>

        {/* Embedded Signup ainda depende do app Meta (Tech Provider) — botão gated. */}
        <button className="btn" data-variant="primary" data-size="sm" disabled
                title="Disponível após o provisionamento do app na Meta">
          <I.WhatsApp size={13} />Conectar WhatsApp
        </button>
      </div></div>

      <div style={{ fontSize: 12, color: "var(--info)", background: "var(--info-soft)", border: "1px solid var(--info-line)", borderRadius: 6, padding: "10px 14px", maxWidth: 640, display: "flex", gap: 8 }}>
        <I.AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
        <span>
          A conexão automática (Embedded Signup) será habilitada assim que o app da Meta estiver
          aprovado. Enquanto isso, as abas <b>Conversas</b> e <b>Campanhas</b> do CRM ficam como “em breve”.
        </span>
      </div>
    </div>
  );
}

window.Settings = Settings;

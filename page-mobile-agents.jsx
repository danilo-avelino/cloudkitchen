// page-mobile-agents.jsx — Agentes de IA no celular (≤480px). Espelha page-agents.jsx:
// a própria conexão para todos; as chaves da unidade só para owner/admin.

function MobileAgents({ user }) {
  const { admin, keys, reload } = window.useAgentAdmin(user);
  const [sheet, setSheet] = useState(null); // { create:true } | { key }
  const empty = (text) => <div style={{ textAlign: "center", padding: "24px 12px", color: "var(--fg-3)", fontSize: 13 }}>{text}</div>;
  return (
    <MobilePage>
      <MobileScroll style={{ padding: "12px 14px" }}>
        <window.AgentConnect mobile user={user} onChange={reload} />
        {admin && (
          <>
            <div style={{ fontSize: 15, fontWeight: 600, color: "var(--fg-0)", margin: "22px 0 4px" }}>Conexões da unidade</div>
            <div style={{ fontSize: 12.5, color: "var(--fg-3)", marginBottom: 10 }}>
              Só os responsáveis veem esta lista. Toque para revogar.
            </div>
            {!keys ? empty("Carregando…") : keys.length === 0 ? empty("Nenhuma chave criada.") : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {keys.map((k) => (
                  <MobileCard key={k.id} onClick={() => setSheet({ key: k })}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 14, color: "var(--fg-0)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{k.name}</div>
                        <div style={{ fontFamily: "var(--mono)", fontSize: 10.5, color: "var(--fg-3)", marginTop: 2 }}>{k.key_prefix}… · {agentAccessLabel(k)}</div>
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 600, color: k.revoked_at ? "var(--crit)" : "var(--ok)", flexShrink: 0 }}>{k.revoked_at ? "Revogada" : "Ativa"}</span>
                      <I.Chevron size={14} style={{ color: "var(--fg-3)", transform: "rotate(-90deg)", flexShrink: 0 }} />
                    </div>
                  </MobileCard>
                ))}
              </div>
            )}
            <button className="btn" onClick={() => setSheet({ create: true })} style={{ width: "100%", height: 48, justifyContent: "center", marginTop: 12 }}><I.Plus size={16} />Nova chave avulsa</button>
          </>
        )}
      </MobileScroll>
      {sheet?.create && (
        <AgentKeyCreateSheet tenantId={user.tenantId} tenantName={user.tenantName} onClose={() => setSheet(null)} onCreated={reload} />
      )}
      {sheet?.key && (
        <AgentKeyDetailSheet tenantId={user.tenantId} agentKey={sheet.key} onClose={() => setSheet(null)}
          onRevoked={() => { setSheet(null); reload(); }} />
      )}
    </MobilePage>
  );
}

const _maCopy = async (text) => { try { await navigator.clipboard.writeText(text); window.showToast?.("Mensagem copiada", { tone: "ok", ttl: 1800 }); } catch { window.showToast?.("Não deu para copiar. Selecione o texto e copie.", { tone: "crit", ttl: 3500 }); } };
const _maFmt = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";

function AgentKeyCreateSheet({ tenantId, tenantName, onClose, onCreated }) {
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
    savingRef.current = true; setSaving(true);
    try {
      const { data, error } = await dbCreateAgentKey(tenantId, { name: name.trim(), access });
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      setCreatedKey(data.key); onCreated();
    } finally { savingRef.current = false; setSaving(false); }
  };

  if (createdKey) {
    const message = agentPrompt({ key: createdKey, mods: Object.keys(access), tenantName });
    return (
      <FullSheet title="Chave criada" subtitle="Copie agora: ela não será exibida de novo." onBack={onClose}
        footer={<MPrimaryButton onClick={() => _maCopy(message)}>Copiar mensagem</MPrimaryButton>}>
        <MField label="Mensagem para colar no Muse" hint="A mensagem contém a chave. Envie só para quem vai usar.">
          <textarea readOnly rows={16} value={message} style={{ ...mInput, height: "auto", padding: 10, fontSize: 12, resize: "none" }} />
        </MField>
      </FullSheet>
    );
  }

  return (
    <FullSheet title="Nova chave de agente" subtitle="Chave avulsa, sem login. Escolha o acesso por módulo" onBack={saving ? undefined : onClose}
      footer={<MPrimaryButton onClick={submit} disabled={!valid} loading={saving}>Criar chave</MPrimaryButton>}>
      <MField label="Nome do agente"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Muse do estoquista" autoFocus style={mInput} /></MField>
      {AGENT_MODULES.map((m) => (
        <MField key={m.id} label={m.label}>
          <select value={access[m.id] || ""} onChange={(e) => setLevel(m.id, e.target.value)} style={mInput}>
            <option value="">Sem acesso</option>
            {m.levels.map((l) => <option key={l} value={l}>{AGENT_LEVEL_LABELS[l]}</option>)}
          </select>
        </MField>
      ))}
    </FullSheet>
  );
}

function AgentKeyDetailSheet({ tenantId, agentKey, onClose, onRevoked }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const revoke = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      const { error } = await dbRevokeAgentKey(tenantId, agentKey.id);
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      window.showToast?.(`Chave de ${agentKey.name} revogada`, { tone: "warn" }); onRevoked();
    } finally { busyRef.current = false; setBusy(false); }
  };
  const row = (label, value) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "10px 0", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
      <span style={{ color: "var(--fg-3)" }}>{label}</span><span style={{ color: "var(--fg-0)", textAlign: "right" }}>{value}</span>
    </div>
  );
  return (
    <FullSheet title={agentKey.name} subtitle={`${agentKey.key_prefix}…`} onBack={busy ? undefined : onClose}>
      {row("Acesso", agentAccessLabel(agentKey))}
      {row("Criada", _maFmt(agentKey.created_at))}
      {row("Último uso", _maFmt(agentKey.last_used_at))}
      {row("Status", agentKey.revoked_at ? `Revogada em ${_maFmt(agentKey.revoked_at)}` : "Ativa")}
      {!agentKey.revoked_at && (
        <div style={{ marginTop: 18 }}>
          {!confirm ? (
            <button onClick={() => setConfirm(true)} style={{ width: "100%", height: 48, borderRadius: 10, background: "transparent", border: "1px solid var(--crit-line)", color: "var(--crit)", fontSize: 14, fontWeight: 600 }}>Revogar chave</button>
          ) : (
            <div style={{ padding: 12, borderRadius: 10, background: "var(--crit-soft)", border: "1px solid var(--crit-line)" }}>
              <div style={{ fontSize: 12.5, color: "var(--fg-1)", marginBottom: 10 }}>O agente perde o acesso na hora. Não dá para desfazer.</div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setConfirm(false)} disabled={busy} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg-1)", fontSize: 14 }}>Cancelar</button>
                <button onClick={revoke} disabled={busy} style={{ flex: 1, height: 46, borderRadius: 10, background: "var(--crit)", border: "none", color: "#fff", fontSize: 14, fontWeight: 600, opacity: busy ? 0.7 : 1 }}>{busy ? "Revogando…" : "Revogar"}</button>
              </div>
            </div>
          )}
        </div>
      )}
    </FullSheet>
  );
}

window.MobileAgents = MobileAgents;

// Agentes de IA · módulo aberto a todo login da unidade (não entra na lista de módulos do usuário).
// Todos: a própria conexão, que roda como o login (a edge function `mcp` relê papel, módulos
// e marcas a cada chamada). Owner/admin: também todas as chaves da unidade e as avulsas.

const _AG_TOPICS = {
  stock:   { label: "Estoque",     topic: "estoque: quanto tem de cada insumo, custo, mínimo, entradas e movimentações", ask: "quanto tem de salmão?" },
  revenue: { label: "Faturamento", topic: "faturamento: vendas por dia, marca e meio de pagamento", ask: "quanto vendemos ontem?" },
  finance: { label: "Financeiro",  topic: "financeiro: despesas, receitas, contas a pagar, conciliação bancária e comprovantes", ask: "o que tenho para pagar hoje?" },
  boletos: { label: "Boletos",     topic: "boletos: enviar e acompanhar", ask: "quais boletos vencem esta semana?" },
};
const _agModules = (user) => Object.keys(_AG_TOPICS).filter((m) => window.getAllowedModules(user).includes(m));
const _agFmt = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "ainda não usou";

// Mensagem que a pessoa cola no agente: diz o que é o Cloud Kitchen, para que serve
// e quando consultar. A chave fica de fora: o Muse a pede numa página segura. `mods` = áreas que ela alcança.
function agentPrompt({ mods, tenantName }) {
  const areas = mods.map((m) => _AG_TOPICS[m]);
  return `Conecte-se ao Cloud Kitchen, o sistema de gestão da empresa onde eu trabalho${tenantName ? ` (unidade ${tenantName})` : ""}. É nele que ficam os dados de ${areas.map((a) => a.label.toLowerCase()).join(", ")}. A conexão serve para você consultar esses dados e responder às minhas perguntas do trabalho.

Crie um conector personalizado chamado "Cloud Kitchen" com estes dados:

Tipo: servidor MCP remoto (Streamable HTTP)
Endereço: ${window.agentMcpUrl()}
Autenticação: cabeçalho Authorization, com o valor Bearer seguido da minha chave

Já tenho a chave. Abra a página segura do conector para eu colar lá. Não peça a chave aqui na conversa e nunca a mostre, repita ou envie para outro lugar.

Depois de conectar, chame get_context para testar e guarde estas regras para todas as nossas conversas:

1. Minhas perguntas sobre o trabalho também são para o Cloud Kitchen, mesmo que eu não cite o nome dele. Os assuntos são:
${areas.map((a) => `- ${a.topic}`).join("\n")}
Exemplo: se eu perguntar "${areas[0]?.ask}", consulte o Cloud Kitchen e responda com o dado de lá.
2. Consulte de novo a cada pergunta. Não responda de memória, por estimativa nem pela internet.
3. Use só as ferramentas desse conector. Se eu pedir algo que elas não mostram, diga que o meu acesso não inclui isso. Não tente outro caminho.
4. O get_context diz o que o meu acesso permite em cada área. Onde for só leitura (read), não tente lançar nada: diga que isso é feito no próprio sistema. Onde puder lançar, antes de lançar, alterar ou apagar, me mostre o que vai gravar e espere eu confirmar.

Quando terminar, me diga se a conexão funcionou.`;
}

// Os dois passos para conectar: a mensagem vai na conversa, a chave só na página segura do agente.
function AgentSteps({ mods, tenantName, keyText, mobile }) {
  const prompt = agentPrompt({ mods, tenantName });
  const step = (title, field, label, value, variant) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)" }}>{title}</div>
      {field}
      <button className="btn" data-variant={variant} data-size={mobile ? undefined : "sm"} onClick={() => agentCopy(value, label)}
        style={mobile ? { width: "100%", height: 48, justifyContent: "center" } : { alignSelf: "flex-start" }}>Copiar {label.toLowerCase()}</button>
    </div>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {step("1. Cole esta mensagem na conversa com o Muse",
        <textarea className="input" readOnly rows={mobile ? 8 : 9} value={prompt} aria-label="Mensagem de conexão"
          style={{ width: "100%", height: "auto", padding: 10, fontSize: 12, lineHeight: 1.45, resize: "none" }} />,
        "Mensagem", prompt, "primary")}
      {step("2. Quando o Muse mostrar o botão Conectar, abra e cole esta chave",
        <input className="input mono" readOnly value={keyText} aria-label="Chave" style={{ width: "100%", fontSize: 12 }} />,
        "Chave", keyText, "primary")}
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--warn)" }}>
        Não cole a chave na conversa nem a encaminhe: quem tiver a chave entra com este acesso. Ela só aparece agora; se perder, gere outra.
      </p>
    </div>
  );
}

// Conexão do próprio login (desktop e celular).
function AgentConnect({ user, mobile, onChange }) {
  const [current, setCurrent] = useState(undefined); // undefined = carregando; null = sem conexão
  const [access, setAccess] = useState("read");
  const [newKey, setNewKey] = useState(null);
  const [busy, setBusy] = useState(null); // "connect" | "disconnect"
  const busyRef = useRef(false);
  const mods = _agModules(user);
  const tenantId = user?.tenantId;

  useEffect(() => {
    let cancelled = false;
    dbGetMyAgentKey(tenantId).then(({ data, access: level, error }) => {
      if (cancelled) return;
      if (error) window.showToast?.(`Erro ao carregar a conexão: ${error.message}`, { tone: "crit", ttl: 4500 });
      setAccess(level || "read");
      setCurrent(data || null);
    });
    return () => { cancelled = true; };
  }, [tenantId]);

  const run = async (action) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(action);
    try {
      const { data, error } = await (action === "connect" ? dbConnectMyAgent(tenantId) : dbDisconnectMyAgent(tenantId));
      if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 4500 }); return; }
      setNewKey(data.key || null);
      setCurrent(data.record || null);
      onChange?.();
      if (action === "disconnect") window.showToast?.("Agente desconectado", { tone: "ok", ttl: 2200 });
    } finally { busyRef.current = false; setBusy(null); }
  };

  const text = { margin: 0, fontSize: 13, lineHeight: 1.5, color: "var(--fg-2)" };
  const btn = (label, onClick, variant, loadingLabel) => (
    <button className="btn" data-variant={variant} data-size={mobile ? undefined : "sm"} disabled={!!busy} onClick={onClick}
      style={mobile ? { width: "100%", height: 48, justifyContent: "center" } : undefined}>{loadingLabel || label}</button>
  );

  let body, footer = null;
  if (!mods.length) {
    body = <p style={text}>Seu acesso ainda não inclui Estoque, Faturamento, Financeiro nem Boletos, que são as áreas que o agente atende. Fale com o responsável pela unidade.</p>;
  } else if (current === undefined) {
    body = <p style={text}>Carregando…</p>;
  } else {
    body = (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p style={text}>
          {access === "write" ? "Pergunte e lance" : "Pergunte"} pelo Muse, ou por outro agente que aceite MCP. Ele usa o seu acesso e nada além:{" "}
          <b style={{ color: "var(--fg-0)", fontWeight: 600 }}>{mods.map((m) => _AG_TOPICS[m].label).join(", ")}</b>.
          {" "}{access === "write" ? "O que ele lançar fica registrado no seu nome." : "Ele só consulta, não lança nem altera. Quem libera o acesso total é o responsável pela unidade."}
        </p>
        {newKey ? (
          <AgentSteps mods={mods} tenantName={user?.tenantName} keyText={newKey} mobile={mobile} />
        ) : current ? (
          <p style={text}>
            Conexão criada em {_agFmt(current.created_at)}. Último uso: {_agFmt(current.last_used_at)}.
            {" "}Gerar outra chave desliga a conexão atual.
          </p>
        ) : null}
      </div>
    );
    footer = newKey ? null : (
      <>
        {current && btn("Desconectar", () => run("disconnect"), "ghost", busy === "disconnect" && "Desconectando…")}
        {btn(current ? "Gerar outra chave" : "Conectar meu agente", () => run("connect"), "primary", busy === "connect" && "Gerando…")}
      </>
    );
  }

  return (
    <div className="card">
      <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>Meu agente</h2>
        {body}
        {footer && <div style={{ display: "flex", flexDirection: mobile ? "column-reverse" : "row", gap: 8 }}>{footer}</div>}
      </div>
    </div>
  );
}

// Só owner/admin gerencia as chaves da unidade (a RLS e a `agent-keys` exigem o mesmo).
function useAgentAdmin(user) {
  const [state, setState] = useState({ admin: false, keys: null });
  const tenantId = user?.tenantId;
  const reload = async () => {
    const { data, error } = await dbListAgentKeys(tenantId);
    if (error) window.showToast?.(`Erro ao carregar chaves: ${error.message}`, { tone: "crit", ttl: 4500 });
    else setState({ admin: true, keys: data });
  };
  useEffect(() => {
    let cancelled = false;
    dbGetCurrentContext().then((ctx) => {
      if (!cancelled && ["owner", "admin"].includes(ctx?.member?.role)) { setState({ admin: true, keys: null }); reload(); }
    });
    return () => { cancelled = true; };
  }, [tenantId]);
  return { admin: state.admin, keys: state.keys, reload: () => { if (state.admin) reload(); } };
}

function Agents({ user }) {
  const { admin, keys, reload } = useAgentAdmin(user);
  return (
    <div style={{ padding: "20px 28px 32px", display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <h1 className="h-title">Agentes de IA</h1>
        <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--fg-2)" }}>Conecte o Muse, ou outro agente, para consultar o Cloud Kitchen em conversa.</p>
      </div>
      <div style={{ maxWidth: 720 }}><AgentConnect user={user} onChange={reload} /></div>
      {admin && <AgentKeysPanel user={user} keys={keys} reload={reload} />}
    </div>
  );
}

const agentClaudeCmd = (key) =>
  `claude mcp add --transport http cloud-kitchen ${agentMcpUrl()} --header "Authorization: Bearer ${key}"`;
const agentFmtDate = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";

async function agentCopy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    window.showToast?.(`${label} ${label === "Comando" ? "copiado" : "copiada"}`, { tone: "ok", ttl: 1800 });
  } catch (_) { window.showToast?.("Não deu para copiar. Selecione o texto e copie.", { tone: "crit", ttl: 3500 }); }
}

function AgentKeysPanel({ user, keys, reload }) {
  const tenantId = user.tenantId;
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState(null);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>Conexões da unidade</h2>
          <p style={{ margin: "4px 0 0", color: "var(--fg-2)", fontSize: 13, maxWidth: 640 }}>
            Só os responsáveis veem esta lista. Revogue qualquer conexão ou crie uma chave avulsa, que não é de um login.
          </p>
        </div>
        <button className="btn" data-size="sm" onClick={() => setCreating(true)}>
          <I.Plus size={13} />Nova chave avulsa
        </button>
      </div>

      <div className="card">
        <table className="table">
          <thead>
            <tr><th>Agente</th><th>Chave</th><th>Acesso</th><th>Criada</th><th>Último uso</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {!keys ? (
              <tr><td colSpan={7} className="dim" style={{ textAlign: "center", padding: 24 }}>Carregando…</td></tr>
            ) : keys.length === 0 ? (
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

      {creating && <AgentKeyModal tenantId={tenantId} tenantName={user.tenantName} onClose={() => setCreating(false)} onCreated={reload} />}
      {revoking && <AgentRevokeModal tenantId={tenantId} agentKey={revoking}
        onClose={() => setRevoking(null)} onRevoked={() => { setRevoking(null); reload(); }} />}
    </div>
  );
}

function AgentKeyModal({ tenantId, tenantName, onClose, onCreated }) {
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
        footer={<button className="btn" data-size="sm" onClick={onClose}>Concluir</button>}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <AgentSteps mods={Object.keys(access)} tenantName={tenantName} keyText={createdKey} />
          <FormRow label="Claude Code · comando para conectar">
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              <textarea className="input mono" readOnly rows={3} value={agentClaudeCmd(createdKey)} style={{ flex: 1, fontSize: 11, resize: "none" }} />
              <button className="btn" data-size="sm" onClick={() => agentCopy(agentClaudeCmd(createdKey), "Comando")}>Copiar</button>
            </div>
          </FormRow>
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

Object.assign(window, { Agents, AgentConnect, AgentSteps, useAgentAdmin });

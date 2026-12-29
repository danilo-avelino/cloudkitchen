// Meu agente de IA · cada login conecta o próprio agente (ex.: Muse) ao servidor MCP.
// A chave é pessoal e roda como o próprio login: a edge function `mcp` relê papel,
// módulos e marcas a cada chamada. Aberto pelo menu do usuário (shell.jsx e mobile-shell.jsx).

const _AG_TOPICS = {
  stock:   { label: "Estoque",     topic: "estoque: quanto tem de cada insumo, custo, mínimo, entradas e movimentações", ask: "quanto tem de salmão?" },
  revenue: { label: "Faturamento", topic: "faturamento: vendas por dia, marca e meio de pagamento", ask: "quanto vendemos ontem?" },
  finance: { label: "Financeiro",  topic: "financeiro: despesas, receitas e contas a pagar", ask: "o que tenho para pagar hoje?" },
  boletos: { label: "Boletos",     topic: "boletos: enviar e acompanhar", ask: "quais boletos vencem esta semana?" },
};
const _agModules = (user) => Object.keys(_AG_TOPICS).filter((m) => window.getAllowedModules(user).includes(m));
const _agFmt = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "ainda não usou";

// Mensagem que a pessoa cola no agente: já leva a chave dela e diz quando consultar o sistema.
function agentPersonalPrompt(user, key) {
  const mods = _agModules(user).map((m) => _AG_TOPICS[m]);
  return `Conecte-se ao Cloud Kitchen, o sistema de gestão da empresa onde eu trabalho${user?.tenantName ? ` (unidade ${user.tenantName})` : ""}. Crie um conector personalizado chamado "Cloud Kitchen" com estes dados:

Tipo: servidor MCP remoto (Streamable HTTP)
Endereço: ${window.agentMcpUrl()}
Cabeçalho: Authorization: Bearer ${key}

A chave é só minha. Guarde-a na credencial segura do conector e nunca a mostre, repita ou envie para outro lugar.

Depois de conectar, chame get_context para testar e guarde estas regras para todas as nossas conversas:

1. Minhas perguntas sobre o trabalho também são para o Cloud Kitchen, mesmo que eu não cite o nome dele. Os assuntos são:
${mods.map((m) => `- ${m.topic}`).join("\n")}
Exemplo: se eu perguntar "${mods[0]?.ask}", consulte o Cloud Kitchen e responda com o dado de lá.
2. Consulte de novo a cada pergunta. Não responda de memória, por estimativa nem pela internet.
3. Use só as ferramentas desse conector. Se eu pedir algo que elas não mostram, diga que o meu acesso não inclui isso. Não tente outro caminho.
4. O get_context diz se o meu acesso é só leitura (read) ou total (write). Se for só leitura, não tente lançar nada: diga que isso é feito no próprio sistema. Se for total, antes de lançar, alterar ou apagar, me mostre o que vai gravar e espere eu confirmar.

Quando terminar, me diga se a conexão funcionou.`;
}

function AgentConnect({ user, mobile, onClose }) {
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
      if (action === "disconnect") window.showToast?.("Agente desconectado", { tone: "ok", ttl: 2200 });
    } finally { busyRef.current = false; setBusy(null); }
  };

  const prompt = newKey ? agentPersonalPrompt(user, newKey) : "";
  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); window.showToast?.("Mensagem copiada", { tone: "ok", ttl: 1800 }); }
    catch { window.showToast?.("Não deu para copiar. Selecione o texto e copie.", { tone: "crit", ttl: 3500 }); }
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
          <>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)" }}>Copie e cole esta mensagem na conversa com o Muse</div>
            <textarea className="input" readOnly rows={mobile ? 14 : 13} value={prompt} aria-label="Mensagem de conexão"
              style={{ width: "100%", height: "auto", padding: 10, fontSize: 12, lineHeight: 1.45, resize: "none" }} />
            <p style={{ ...text, color: "var(--warn)" }}>
              A mensagem contém a sua chave: quem tiver esse texto entra com o seu acesso. Não encaminhe. Ela só aparece agora; se perder, gere outra.
            </p>
          </>
        ) : current ? (
          <p style={text}>
            Conexão criada em {_agFmt(current.created_at)}. Último uso: {_agFmt(current.last_used_at)}.
            {" "}Gerar outra mensagem desliga a conexão atual.
          </p>
        ) : null}
      </div>
    );
    footer = newKey ? <>{btn("Copiar mensagem", copy, "primary")}</> : (
      <>
        {current && btn("Desconectar", () => run("disconnect"), "ghost", busy === "disconnect" && "Desconectando…")}
        {btn(current ? "Gerar outra mensagem" : "Gerar mensagem de conexão", () => run("connect"), "primary", busy === "connect" && "Gerando…")}
      </>
    );
  }

  const close = busy ? undefined : onClose;
  return mobile ? (
    <FullSheet title="Meu agente de IA" subtitle={user?.tenantName} onBack={close}
      footer={footer && <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{footer}</div>}>{body}</FullSheet>
  ) : (
    <Modal title="Meu agente de IA" subtitle={user?.tenantName} onClose={close} width={600} footer={footer}>{body}</Modal>
  );
}

Object.assign(window, { AgentConnect, agentPersonalPrompt });

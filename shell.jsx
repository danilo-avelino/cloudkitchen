// Shell: sidebar + topbar + content area + toast wiring
// (React + hooks vêm como globais via plugin injectLegacyGlobals do Vite)

// Catálogo único de módulos do app — espelha src/App.jsx e page-settings.jsx
// "saas" é exclusivo do superadmin (gestão multi-tenant da plataforma).
// "transformed" deixou de ser módulo próprio em 2026-07-12 — virou abas do módulo Produção.
const APP_MODULES = ["dashboard","requests","stock","production","supply","distribution","recipes","pdv","revenue","delivery","cardapio","crm","loyalty","staff","purchases","cmv","finance","boletos","dre","settings"];
const SUPERADMIN_MODULES = ["saas"];
// Cartão Fidelidade: por enquanto só na unidade Terra Querida - Dom Severino.
const LOYALTY_TENANT_IDS = ["2898f7ca-4df4-4bae-87aa-1b20893ba07d"];
const loyaltyEnabled = (tenantId) => LOYALTY_TENANT_IDS.includes(tenantId);
// PDV de mesas: por enquanto só no MobyDick Dark Kitchen (precisa da linha em pdv_settings).
const PDV_TENANT_IDS = ["a20b1108-8227-448a-ba5b-9ea8e6261d54"];
const pdvEnabled = (tenantId) => PDV_TENANT_IDS.includes(tenantId);

// Preset padrão por role do banco quando o membro não tem `modules` customizado
// (espelhado em app.role_default_modules no banco e ROLE_MODULE_PRESETS em page-settings.jsx)
const ROLE_DEFAULT_MODULES = {
  owner:      APP_MODULES,
  admin:      APP_MODULES,
  manager:    APP_MODULES.filter((m) => m !== "settings"),
  kitchen:    ["dashboard", "stock", "requests", "recipes", "production"],
  stock:      ["dashboard", "stock", "requests", "purchases", "production", "supply", "boletos"],
  accountant: ["dashboard", "revenue", "cmv", "finance", "boletos", "dre"],
  viewer:     ["dashboard"],
};
// Compat: roles vindos do MOCK em português
const ROLE_LABEL_TO_DB = {
  "Super Admin": "owner", "Gestor de marca": "manager",
  "Operador cozinha": "kitchen", "Estoquista": "stock",
  "Contador": "accountant", "Visualização": "viewer",
};

function getAllowedModules(user) {
  if (!user) return ["dashboard"];
  const isSuper = user.isSuperadmin === true || user.role === "superadmin";
  // Superadmin "puro" (sem tenant pra operar): só "Gestão SaaS".
  if (isSuper && !user.tenantId) return SUPERADMIN_MODULES;
  const dbRole = ROLE_LABEL_TO_DB[user.role] || user.role || "viewer";
  let mods;
  // Owner/admin (e superadmin operando um tenant) veem todos os módulos.
  if (dbRole === "owner" || dbRole === "admin" || isSuper) {
    mods = APP_MODULES;
  } else if (Array.isArray(user.modules) && user.modules.length > 0) {
    mods = user.modules.filter((m) => APP_MODULES.includes(m));
  } else {
    mods = ROLE_DEFAULT_MODULES[dbRole] || ["dashboard"];
  }
  if (!loyaltyEnabled(user.tenantId)) mods = mods.filter((m) => m !== "loyalty");
  if (!pdvEnabled(user.tenantId)) mods = mods.filter((m) => m !== "pdv");
  // Superadmin que também é membro de um tenant: módulos do tenant + plataforma.
  return isSuper ? [...mods, ...SUPERADMIN_MODULES] : mods;
}

// Tem Requisições mas não tem Estoque: vê e edita só as próprias requisições, sem
// separar nem entregar (a mesma regra está na RLS: app.requests_own_only_tenants).
function requestsOwnOnly(user = getSession()) {
  const mods = getAllowedModules(user);
  return mods.includes("requests") && !mods.includes("stock");
}

window.getAllowedModules = getAllowedModules;
window.requestsOwnOnly = requestsOwnOnly;
window.loyaltyEnabled = loyaltyEnabled;
window.pdvEnabled = pdvEnabled;
window.APP_MODULES = APP_MODULES;
window.ROLE_DEFAULT_MODULES = ROLE_DEFAULT_MODULES;

function Sidebar({ scope, setScope, page, setPage, opMenuOpen, setOpMenuOpen, user }) {
  const role = user?.role || "operator";
  const allowed = getAllowedModules(user);
  const has = (id) => allowed.includes(id);

  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [pendingReq, setPendingReq] = useState(0);
  // Checklist financeiro: itens vencidos / próximos do vencimento neste mês.
  const [financeOverdue, setFinanceOverdue] = useState(0);
  const [financeSoon,    setFinanceSoon]    = useState(0);
  // Rede de suprimentos: 'distribution' só p/ tenant central; 'supply' só p/
  // tenant membro/convidado de alguma rede. null = ainda carregando (esconde).
  const [supplyVis, setSupplyVis] = useState(null);
  // Produção: ordens de saída aguardando devolução (etapa crítica de desvio).
  // Tom escala com a idade da mais antiga: warn ≥4h, crit ≥12h.
  const [prodPending, setProdPending] = useState(0);
  const [prodPendingTone, setProdPendingTone] = useState("warn");

  useEffect(() => {
    if (!dbStatus.isOnline || !user?.tenantId) {
      setPendingReq(0);
      setFinanceOverdue(0); setFinanceSoon(0);
      setSupplyVis({ distribution: false, supply: false });
      setProdPending(0);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const currentPeriod = new Date().toISOString().slice(0, 7);
        const [reqRes, checkRes, entriesRes] = await Promise.all([
          dbCountKitchenRequestsPending(user.tenantId),
          typeof dbListClosingChecklist === "function" ? dbListClosingChecklist(user.tenantId) : Promise.resolve({ data: [] }),
          typeof dbListFinanceEntries  === "function" ? dbListFinanceEntries(user.tenantId, currentPeriod)  : Promise.resolve({ data: [] }),
        ]);
        if (cancelled) return;
        const checklist  = checkRes?.data || [];
        const entries    = entriesRes?.data || [];
        // Somado logo abaixo com as solicitações da produção — as duas filas
        // moram na mesma tela, então o alerta do menu é um só.
        const kitchenPending = reqRes?.count || 0;
        setPendingReq(kitchenPending);

        // Conta itens obrigatórios ainda pendentes neste mês com urgência soon/overdue.
        // Itens criados em meses futuros ainda não valem (não retroagem pro mês atual).
        let over = 0, sn = 0;
        const urgFn = typeof window.getChecklistUrgency === "function" ? window.getChecklistUrgency : null;
        for (const c of checklist) {
          if (!c.required) continue;
          if (c.startPeriod && c.startPeriod > currentPeriod) continue;
          const filled = entries.some((e) => e.checklistItemId === c.id);
          if (filled) continue;
          const u = urgFn ? urgFn(c, currentPeriod) : { level: "none" };
          if (u.level === "overdue") over++;
          else if (u.level === "soon") sn++;
        }
        setFinanceOverdue(over);
        setFinanceSoon(sn);

        // Visibilidade dos módulos da rede de suprimentos (além do gate de módulos):
        // Central só p/ tenant kind='distribution_center'; Suprimentos p/ quem tem
        // convite (pendente ou aceito — o aceite mora lá) E p/ centrais de
        // distribuição (pedido do usuário em 2026-07-12).
        const [ctx, memRes, prodRes, prodReqRes] = await Promise.all([
          typeof dbGetCurrentContext === "function" ? dbGetCurrentContext() : Promise.resolve(null),
          typeof dbSupplyMembershipStatus === "function" ? dbSupplyMembershipStatus(user.tenantId) : Promise.resolve({ data: { member: false } }),
          typeof dbListProductionPending === "function" ? dbListProductionPending(user.tenantId) : Promise.resolve({ data: [] }),
          typeof dbCountProductionRequestsPending === "function" ? dbCountProductionRequestsPending(user.tenantId) : Promise.resolve({ count: 0 }),
        ]);
        if (cancelled) return;
        const pend = prodRes?.data || [];
        setProdPending(pend.length);
        // Solicitação de insumo aguardando separação também é fila de Requisições.
        setPendingReq(kitchenPending + (prodReqRes?.count || 0));
        const oldestMs = pend.length
          ? Math.max(...pend.map((p) => Date.now() - new Date(p.issuedAt || Date.now()).getTime()))
          : 0;
        setProdPendingTone(oldestMs >= 12 * 3600000 ? "crit" : "warn");
        const isCentral = ctx?.tenant?.kind === "distribution_center";
        setSupplyVis({
          distribution: isCentral,
          supply: isCentral || memRes?.data?.member === true,
        });
      } catch (e) {
        console.warn("[sidebar] falha ao carregar badges:", e);
      }
    })();
    return () => { cancelled = true; };
  }, [dbStatus.isOnline, user?.tenantId, page]);

  const isSuperadmin = user?.isSuperadmin === true || user?.role === "superadmin";
  // "Puro" = superadmin sem tenant pra operar → mostra branding da plataforma.
  // Superadmin que também é owner de um tenant mantém a marca do tenant.
  const isPureSuper = isSuperadmin && !user?.tenantId;
  const allNav = [
    { id: "dashboard",  label: "Dashboard",      icon: I.Dashboard },
    { id: "requests",   label: "Requisições",     icon: I.Request,     pulse: pendingReq || null },
    // Sem contador de zerados/abaixo do mín: com dezenas de itens nesse estado o
    // número não ajudava. Os avisos agora são eventos datados no sino.
    { id: "stock",      label: "Estoque",         icon: I.Stock },
    { id: "production", label: "Produção",        icon: I.Play,        badge: prodPending || null, badgeTone: prodPendingTone },
    { id: "supply",       label: "Cadeia de suprimentos", icon: I.Truck },
    { id: "distribution", label: "Central",       icon: I.Truck },
    { id: "recipes",    label: "Fichas técnicas", icon: I.Recipe },
    { id: "pdv",        label: "PDV",             icon: I.Command },
    { id: "revenue",    label: "Faturamento",     icon: I.Revenue },
    { id: "delivery",   label: "Logística",       icon: I.Clock },
    { id: "cardapio",   label: "Análise de Cardápio", icon: I.Recipe },
    { id: "crm",        label: "CRM",             icon: I.WhatsApp },
    { id: "loyalty",    label: "Cartão Fidelidade", icon: I.Star },
    { id: "staff",      label: "Escala",          icon: I.User },
    { id: "purchases",  label: "Compras",         icon: I.ShoppingList },
    { id: "cmv",        label: "CMV & margem",    icon: I.CMV },
    { id: "finance",    label: "Financeiro",      icon: I.Finance, badge: (financeOverdue || financeSoon) || null, badgeTone: financeOverdue > 0 ? "crit" : "warn" },
    { id: "boletos",    label: "Boletos",         icon: I.Boleto },
    { id: "dre",        label: "DRE & Fechamento", icon: I.Lock },
    { id: "settings",   label: "Configurações",   icon: I.Settings },
  ].filter((item) => has(item.id))
   // Módulos da rede: além do gate de módulos, dependem do tipo/vínculo do
   // tenant (carregados async — escondidos até supplyVis resolver).
   .filter((item) => {
     if (item.id === "distribution") return supplyVis?.distribution === true;
     if (item.id === "supply")       return supplyVis?.supply === true;
     return true;
   });
  // Atalho para a TV do Bônus CMV · Nippon (rota standalone #/bonus-nippon, não é módulo):
  // só para quem vê CMV e só na unidade que tem a operação Nippon.
  if (has("cmv") && window.NIPPON_OP_ID && (window.MOCK?.OPERATIONS || []).some((o) => o.id === window.NIPPON_OP_ID)) {
    allNav.push({ id: "bonus-nippon", label: "Bônus Nippon (TV)", icon: I.Trophy, hash: "/bonus-nippon" });
  }

  const initials = user?.name?.split(" ").map((n) => n[0]).slice(0, 2).join("") || "?";
  const tenantName = isPureSuper
    ? "Cloud Kitchen · Plataforma"
    : (user?.tenantName || "Cloud Kitchen");
  const opsCount = (window.MOCK?.OPERATIONS || []).filter((o) => o.id !== "all").length;

  // Agrupamento do menu (visual 2026-12). Itens sem acesso somem; grupo vazio some.
  const NAV_GROUPS = [
    { title: null,         ids: ["dashboard"] },
    { title: "Operação",   ids: ["requests", "stock", "production", "supply", "distribution", "recipes", "purchases", "delivery", "staff"] },
    { title: "Vendas",     ids: ["pdv", "revenue", "cardapio", "crm", "loyalty"] },
    { title: "Financeiro", ids: ["cmv", "bonus-nippon", "finance", "boletos", "dre"] },
  ];
  const navById = Object.fromEntries(allNav.map((n) => [n.id, n]));

  const renderNavItem = (item) => {
    const active = page === item.id;
    const Ico = item.icon;
    return (
      <button
        key={item.id}
        className="sk-nav"
        aria-current={active ? "page" : undefined}
        style={{ ...sb.navItem, ...(active ? sb.navItemActive : null) }}
        onClick={() => item.hash ? (window.location.hash = item.hash) : setPage(item.id)}
      >
        <Ico size={16} stroke={1.6} style={{ color: active ? "var(--accent-bright)" : "var(--fg-2)", flexShrink: 0 }} />
        <span style={sb.navLabel}>{item.label}</span>
        {item.pulse && <span style={sb.pulse}>{item.pulse}</span>}
        {item.badge && !item.pulse && (
          <span style={{
            ...sb.badgeNum,
            ...(item.badgeTone === "crit" ? { background: "var(--crit-soft)", color: "var(--crit)" } :
                item.badgeTone === "warn" ? { background: "var(--warn-soft)", color: "var(--warn)" } : null),
          }}>{item.badge}</span>
        )}
      </button>
    );
  };

  return (
    <aside style={sb.aside}>
      {/* Cabeçalho da unidade */}
      <div style={sb.tenant}>
        <img src={import.meta.env.BASE_URL + "icon.png"} alt="" style={{ width: 36, height: 36, objectFit: "contain", flexShrink: 0 }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0, flex: 1 }}>
          <div style={sb.tenantName}>{tenantName}</div>
          <div style={sb.tenantId}>
            {isPureSuper
              ? "Multi-tenant"
              : (opsCount > 0 ? `Unidade · ${opsCount} ${opsCount === 1 ? "operação" : "operações"}` : "Unidade")}
          </div>
        </div>
        {/* Sino · central de alertas do estoque (stock-alerts.jsx) */}
        {has("stock") && !isPureSuper && window.StockAlertBell && (
          <window.StockAlertBell onOpenItem={(itemId) => window.skOpenStockItem(itemId, setPage)} />
        )}
      </div>

      {/* Nav */}
      <nav style={sb.nav} aria-label="Módulos">
        {NAV_GROUPS.map((g) => {
          const items = g.ids.map((id) => navById[id]).filter(Boolean);
          if (items.length === 0) return null;
          return (
            <div key={g.title || "top"} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {g.title && <div style={sb.sectionLbl}>{g.title}</div>}
              {items.map(renderNavItem)}
            </div>
          );
        })}

        {/* Plataforma · atalhos de superadmin (só quando o usuário é superadmin) */}
        {isSuperadmin && has("saas") && (
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={sb.sectionLbl}>Plataforma</div>
            {[
              { tab: "tenants", label: "Gestão SaaS",  icon: I.Trophy },
              { tab: "system",  label: "Diagnóstico",  icon: I.AlertTriangle },
            ].map((item) => {
              const Ico = item.icon;
              const active = page === "saas" && (window.SA_TAB || "overview") === item.tab;
              return (
                <button
                  key={item.tab}
                  className="sk-nav"
                  aria-current={active ? "page" : undefined}
                  style={{ ...sb.navItem, ...(active ? sb.navItemActive : null) }}
                  onClick={() => {
                    window.SA_TAB = item.tab;
                    window.dispatchEvent(new CustomEvent("sa-set-tab", { detail: item.tab }));
                    setPage("saas");
                  }}
                >
                  <Ico size={16} stroke={1.6} style={{ color: active ? "var(--accent-bright)" : "var(--warn)", flexShrink: 0 }} />
                  <span style={sb.navLabel}>{item.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </nav>

      {navById.settings && (
        <div style={{ padding: "0 12px 8px" }}>{renderNavItem(navById.settings)}</div>
      )}

      {/* Usuário */}
      <button
        className="sk-nav"
        style={{ ...sb.user, width: "calc(100% - 24px)", background: "transparent", textAlign: "left", cursor: has("settings") ? "pointer" : "default" }}
        onClick={() => { if (has("settings")) setPage("settings"); }}
        title={has("settings") ? "Abrir configurações" : user?.name || "Usuário"}
      >
        <div style={sb.avatar}>{initials}</div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 13, color: "var(--fg-0)", fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{user?.name || "Usuário"}</div>
          <div style={{ fontSize: 11.5, color: "var(--fg-3)" }}>{ROLE_LABEL[role] || role}</div>
        </div>
        <I.More size={14} style={{ color: "var(--fg-3)" }} />
      </button>
    </aside>
  );
}

// Rótulo do papel do membro na UI (o banco guarda o código em inglês).
const ROLE_LABEL = {
  owner: "Proprietário", admin: "Administrador", manager: "Gestor",
  kitchen: "Cozinha", stock: "Estoquista", accountant: "Contador",
  viewer: "Visualização", superadmin: "Superadmin", operator: "Operador",
};

function Topbar({ page, scope, theme, setTheme, user, onLogout, onSwitchTenant, sidebarCollapsed, onToggleSidebar }) {
  const op = MOCK.opById(scope);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const [tenantMenuOpen, setTenantMenuOpen] = useState(false);
  const tenantMenuRef = useRef(null);
  const tenants = Array.isArray(user?.tenants) ? user.tenants : [];

  useEffect(() => {
    if (!userMenuOpen) return;
    const onDoc = (e) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target)) setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [userMenuOpen]);

  useEffect(() => {
    if (!tenantMenuOpen) return;
    const onDoc = (e) => {
      if (tenantMenuRef.current && !tenantMenuRef.current.contains(e.target)) setTenantMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [tenantMenuOpen]);

  const titleMap = {
    saas: "Gestão SaaS",
    dashboard: "Dashboard",
    stock: "Estoque",
    production: "Produção & Porcionamento",
    supply: "Cadeia de suprimentos",
    distribution: "Central de Distribuição",
    recipes: "Fichas técnicas",
    revenue: "Faturamento",
    delivery: "Logística",
    cardapio: "Análise de Cardápio",
    crm: "CRM",
    loyalty: "Cartão Fidelidade",
    pdv: "PDV",
    staff: "Escala",
    requests: "Requisições",
    purchases: "Compras",
    cmv: "CMV & margem",
    finance: "Financeiro",
    dre: "DRE & Fechamento",
    settings: "Configurações",
  };
  const initials = user?.avatar || user?.name?.split(" ").map((n) => n[0]).slice(0, 2).join("") || "?";

  return (
    <header style={tb.bar}>
      {onToggleSidebar && (
        <button
          className="sk-iconbtn"
          style={tb.iconBtn}
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? "Mostrar menu lateral" : "Esconder menu lateral"}
          title={sidebarCollapsed ? "Mostrar menu lateral" : "Esconder menu lateral"}
        >
          <I.PanelLeft size={16} />
        </button>
      )}
      <div style={tb.crumbs}>
        <span style={tb.crumbDim}>Cloud Kitchen</span>
        <I.ChevronR size={12} style={{ color: "var(--fg-4)" }} />
        <span style={tb.crumb}>{titleMap[page]}</span>
      </div>
      <div style={tb.spacer} />

      {/* Seletor "Trocar conta" · só aparece p/ usuários com 2+ tenants */}
      {tenants.length > 1 && (
        <div ref={tenantMenuRef} style={{ position: "relative" }}>
          <button className="sk-iconbtn" style={{
            ...tb.iconBtn, width: "auto", padding: "0 12px", gap: 8,
            display: "flex", alignItems: "center",
          }} onClick={() => setTenantMenuOpen(!tenantMenuOpen)} title="Trocar conta">
            <I.Truck size={15} style={{ color: "var(--fg-2)" }} />
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-1)", maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {user?.tenantName || "Trocar conta"}
            </span>
            <I.Chevron size={13} style={{ color: "var(--fg-3)" }} />
          </button>
          {tenantMenuOpen && (
            <div style={{ ...tb.menu, minWidth: 260 }}>
              <div style={tb.menuLabel}>Trocar conta</div>
              {tenants.map((tn) => {
                const active = tn.id === user?.tenantId;
                return (
                  <button key={tn.id}
                    className="sk-menuitem"
                    onClick={() => { setTenantMenuOpen(false); if (!active) onSwitchTenant?.(tn.id); }}
                    style={{
                      display: "flex", alignItems: "center", gap: 10, width: "100%",
                      padding: "8px 10px", background: active ? "var(--bg-3)" : "transparent",
                      border: "none", borderRadius: 8, textAlign: "left",
                      cursor: active ? "default" : "pointer",
                    }}>
                    <span style={{ width: 8, height: 8, borderRadius: 50, flexShrink: 0, background: active ? "var(--accent-bright)" : "var(--fg-4)" }} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 13, fontWeight: 500, color: active ? "var(--fg-0)" : "var(--fg-1)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tn.name}</span>
                      <span style={{ fontSize: 11.5, color: "var(--fg-3)" }}>{ROLE_LABEL[tn.role] || tn.role}</span>
                    </span>
                    {active && <I.Check size={14} style={{ color: "var(--accent-bright)", flexShrink: 0 }} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <button className="sk-iconbtn" style={tb.iconBtn} onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label="Alternar tema claro ou escuro" title="Alternar tema">
        {theme === "dark" ? <I.Sun size={16} /> : <I.Moon size={16} />}
      </button>
      {/* Indicador de status do DB · clique pra ver detalhes */}
      <DbStatusButton />


      {/* Menu do usuário */}
      {user && (
        <div ref={userMenuRef} style={{ position: "relative" }}>
          <button className="sk-iconbtn" style={{
            ...tb.iconBtn,
            width: "auto", padding: "0 12px 0 5px", gap: 8,
            display: "flex", alignItems: "center",
          }} onClick={() => setUserMenuOpen(!userMenuOpen)}>
            <span style={{
              width: 24, height: 24, borderRadius: "50%",
              background: "var(--accent-soft)", color: "var(--accent-bright)",
              fontSize: 10.5, fontWeight: 600, display: "grid", placeItems: "center",
            }}>{initials}</span>
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-1)" }}>{user.name?.split(" ")[0]}</span>
          </button>
          {userMenuOpen && (
            <div style={{ ...tb.menu, minWidth: 240 }}>
              <div style={{ padding: "8px 10px 12px", borderBottom: "1px solid var(--line-soft)" }}>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)" }}>{user.name}</div>
                <div style={{ fontSize: 12, color: "var(--fg-3)", marginTop: 2, wordBreak: "break-all" }}>
                  {user.email}
                </div>
                <div style={{
                  display: "inline-block", marginTop: 8,
                  fontSize: 11.5, fontWeight: 600, color: "var(--accent-bright)",
                  padding: "2px 9px", background: "var(--accent-soft)", borderRadius: 999,
                }}>
                  {ROLE_LABEL[user.role] || user.role}
                </div>
              </div>
              {user.tenantId && (
                <button className="sk-menuitem" onClick={() => { setUserMenuOpen(false); setAgentOpen(true); }} style={{
                  display: "flex", alignItems: "center", gap: 8,
                  width: "100%", padding: "9px 10px", marginTop: 4,
                  background: "transparent", border: "none", borderRadius: 8,
                  color: "var(--fg-1)", fontSize: 13, fontWeight: 500, cursor: "pointer", textAlign: "left",
                }}>
                  <I.Command size={13} />Meu agente de IA (Muse)
                </button>
              )}
              <button className="sk-menuitem" onClick={onLogout} style={{
                display: "flex", alignItems: "center", gap: 8,
                width: "100%", padding: "9px 10px", marginTop: 4,
                background: "transparent", border: "none", borderRadius: 8,
                color: "var(--crit)", fontSize: 13, fontWeight: 500, cursor: "pointer", textAlign: "left",
              }}>
                <I.X size={13} />Sair da conta
              </button>
            </div>
          )}
        </div>
      )}
      {agentOpen && <window.AgentConnect user={user} onClose={() => setAgentOpen(false)} />}
    </header>
  );
}

function StatusBar({ scope }) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false };
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const DOW_PT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  const time = `${DOW_PT[now.getDay()]} ${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")} · ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const opsCount = (window.MOCK?.OPERATIONS || []).filter((o) => o.id !== "all").length;
  return (
    <div style={statusBar.bar}>
      <span style={statusBar.item}>
        <span style={{ color: dbStatus.isOnline ? "var(--ok)" : "var(--warn)" }}>●</span>
        {dbStatus.isOnline ? "Conectado ao Supabase" : "Modo offline (mock)"}
      </span>
      {opsCount > 0 && (
        <span style={statusBar.item}>{opsCount} {opsCount === 1 ? "operação" : "operações"} ativa(s)</span>
      )}
      <span style={statusBar.spacer} />
      <span style={statusBar.item}>{time}</span>
      <span style={statusBar.item}>v1.2</span>
    </div>
  );
}

function Toasts({ toasts }) {
  const dotColor = (tone) => {
    if (tone === "ok") return "var(--ok)";
    if (tone === "warn") return "var(--warn)";
    if (tone === "crit") return "var(--crit)";
    return "var(--accent-bright)";
  };
  const critStyle = {
    borderColor: "var(--crit-line)",
    background: "var(--crit-soft)",
    color: "var(--crit)",
  };
  return (
    <div className="toast-wrap">
      {toasts.map((t) => (
        <div key={t.id} className="toast" style={t.tone === "crit" ? critStyle : undefined}>
          <span className="dot" style={{ background: dotColor(t.tone) }} />
          <span>{t.msg}</span>
          <span className="meta">{t.meta}</span>
        </div>
      ))}
    </div>
  );
}

// ---------- styles (component-scoped to avoid global collision) ----------
const sb = {
  aside: { width: 240, background: "var(--bg-0)", borderRight: "1px solid var(--line)", display: "flex", flexDirection: "column", flexShrink: 0, height: "100%", overflow: "hidden" },
  tenant: { display: "flex", alignItems: "center", gap: 10, padding: "18px 18px 10px" },
  tenantMark: { width: 28, height: 28, borderRadius: 4, background: "var(--bg-3)", border: "1px solid var(--line)", display: "grid", placeItems: "center", color: "var(--accent-bright)", flexShrink: 0 },
  tenantName: { fontSize: 14.5, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.015em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  tenantId: { fontSize: 11.5, color: "var(--fg-3)" },

  opBlock: { padding: "4px 12px 12px", position: "relative" },
  sectionLbl: { fontSize: 11.5, fontWeight: 500, color: "var(--fg-3)", padding: "14px 10px 6px" },
  opSelect: { width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 4, color: "var(--fg-0)", fontSize: 12.5, transition: "border-color 100ms" },
  opDot: { width: 8, height: 8, borderRadius: 50, flexShrink: 0 },
  opName: { flex: 1, textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", letterSpacing: "-0.005em" },
  opShort: { fontFamily: "var(--mono)", fontSize: 9, color: "var(--fg-3)", letterSpacing: "0.06em" },
  opMenu: { position: "absolute", top: "100%", left: 12, right: 12, background: "var(--bg-2)", border: "1px solid var(--line-strong)", borderRadius: 4, padding: 4, zIndex: 50, boxShadow: "0 8px 24px -8px rgba(0,0,0,0.5)" },
  opMenuItem: { width: "100%", display: "flex", alignItems: "center", gap: 8, padding: "7px 8px", background: "transparent", border: "none", borderRadius: 2, color: "var(--fg-1)", fontSize: 12 },
  opMenuItemActive: { background: "var(--bg-3)", color: "var(--fg-0)" },
  opIfood: { fontFamily: "var(--mono)", fontSize: 9, color: "var(--fg-3)" },

  nav: { padding: "4px 12px 12px", display: "flex", flexDirection: "column", gap: 2, flex: 1, overflowY: "auto" },
  navItem: { display: "flex", alignItems: "center", gap: 10, width: "100%", height: 34, padding: "0 10px", background: "transparent", border: "none", borderRadius: 8, fontSize: 13.5, fontWeight: 500, color: "var(--fg-2)", letterSpacing: "-0.005em" },
  navItemActive: { background: "var(--bg-1)", color: "var(--fg-0)", boxShadow: "inset 0 0 0 1px var(--line)" },
  navLabel: { flex: 1, minWidth: 0, textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  pulse: { minWidth: 20, height: 20, padding: "0 6px", display: "inline-grid", placeItems: "center", background: "var(--accent-soft)", color: "var(--accent-bright)", borderRadius: 999, fontSize: 11.5, fontWeight: 600, fontVariantNumeric: "tabular-nums" },
  badgeNum: { minWidth: 20, height: 20, padding: "0 6px", display: "inline-grid", placeItems: "center", background: "var(--bg-3)", color: "var(--fg-2)", borderRadius: 999, fontSize: 11.5, fontWeight: 600, fontVariantNumeric: "tabular-nums" },

  user: { display: "flex", alignItems: "center", gap: 10, margin: "0 12px 12px", padding: "10px 10px", border: "none", borderTop: "1px solid var(--line)", borderRadius: 0 },
  avatar: { width: 32, height: 32, borderRadius: "50%", background: "var(--accent-soft)", color: "var(--accent-bright)", fontSize: 12, fontWeight: 600, display: "grid", placeItems: "center", flexShrink: 0 },
};

const tb = {
  bar: { display: "flex", alignItems: "center", gap: 10, padding: "0 24px", borderBottom: "1px solid var(--line)", background: "var(--bg-0)", flexShrink: 0, height: 56 },
  crumbs: { display: "flex", alignItems: "center", gap: 8, fontSize: 13 },
  crumb: { color: "var(--fg-0)", fontWeight: 600, letterSpacing: "-0.01em" },
  crumbDim: { color: "var(--fg-3)" },
  spacer: { flex: 1 },
  iconBtn: { width: 36, height: 36, borderRadius: 10, background: "var(--bg-1)", border: "1px solid var(--line)", color: "var(--fg-2)", display: "grid", placeItems: "center", position: "relative" },
  menu: { position: "absolute", top: "calc(100% + 6px)", right: 0, background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 12, padding: 6, zIndex: 100, boxShadow: "var(--shadow-float)" },
  menuLabel: { fontSize: 12, fontWeight: 500, color: "var(--fg-3)", padding: "6px 10px 6px" },
};

const statusBar = {
  bar: { display: "flex", alignItems: "center", gap: 18, padding: "0 24px", height: 28, background: "var(--bg-0)", borderTop: "1px solid var(--line)", fontSize: 11.5, color: "var(--fg-3)", flexShrink: 0 },
  item: { display: "flex", alignItems: "center", gap: 6 },
  spacer: { flex: 1 },
};

// Botão de status do DB · mostra dot colorido + popover com detalhes
function DbStatusButton() {
  const status = (typeof useDbStatus === "function") ? useDbStatus() : { state: "offline", isOnline: false, error: null };
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const meta = {
    online:         { color: "var(--ok)",   label: "DB online",          desc: "Conectado ao Supabase · queries reais" },
    checking:       { color: "var(--info)", label: "Verificando…",        desc: "Healthcheck em andamento" },
    tables_missing: { color: "var(--warn)", label: "Schema não aplicado", desc: "Conectado ao projeto, mas as tabelas não existem · rode supabase/schema.sql" },
    error:          { color: "var(--crit)", label: "Erro de conexão",     desc: "Não foi possível conectar · veja o console" },
    offline:        { color: "var(--fg-3)", label: "DB offline",          desc: "Sem credenciais · usando MOCK" },
  }[status.state] || { color: "var(--fg-3)", label: status.state, desc: "" };

  const cfgUrl = window.SK_CONFIG?.supabaseUrl;
  const projRef = cfgUrl ? cfgUrl.match(/\/\/([^.]+)\./)?.[1] : null;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className="sk-iconbtn" style={tb.iconBtn} onClick={() => setOpen(!open)} aria-label={meta.label} title={meta.label}>
        <span style={{ width: 8, height: 8, borderRadius: 50, background: meta.color, boxShadow: `0 0 0 3px color-mix(in srgb, ${meta.color} 18%, transparent)` }} />
      </button>
      {open && (
        <div style={{ ...tb.menu, padding: 14, minWidth: 290 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <span style={{ width: 10, height: 10, borderRadius: 50, background: meta.color }} />
            <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg-0)" }}>{meta.label}</span>
          </div>
          <div style={{ fontSize: 12.5, color: "var(--fg-2)", lineHeight: 1.5, marginBottom: 10 }}>{meta.desc}</div>
          {projRef && (
            <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.04em", marginBottom: 6 }}>
              Projeto: <span style={{ color: "var(--fg-1)" }}>{projRef}</span>
            </div>
          )}
          {status.error && (
            <div style={{
              padding: "6px 8px", background: "var(--crit-soft)", border: "1px solid var(--crit-line)",
              borderRadius: 3, fontFamily: "var(--mono)", fontSize: 10, color: "var(--crit)",
              marginTop: 6, wordBreak: "break-word",
            }}>
              {String(status.error.message || status.error)}
            </div>
          )}
          {status.state === "tables_missing" && (
            <div style={{
              marginTop: 8, padding: "8px 10px",
              background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 3,
              fontSize: 11, color: "var(--fg-1)", lineHeight: 1.5,
            }}>
              Aplique o schema: abra o <strong>SQL Editor</strong> do Supabase e cole o conteúdo de <code style={{ fontFamily: "var(--mono)", fontSize: 10 }}>supabase/schema.sql</code>.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

Object.assign(window, { Sidebar, Topbar, StatusBar, Toasts, DbStatusButton, ROLE_LABEL });

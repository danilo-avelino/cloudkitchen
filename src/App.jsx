// App root — antes vivia inline em StockKitchen.html.
// Componentes (LoginPage, SuperAdmin, Sidebar, Topbar, *Page, TweaksPanel…)
// vêm dos arquivos legados via globals (window.LoginPage etc.) graças aos
// dynamic imports em src/main.jsx.

import React, { useState, useEffect, useRef } from "react";

const TWEAK_DEFAULS = /*EDITMODE-BEGIN*/{
  "theme": "light",
  "density": "default"
}/*EDITMODE-END*/;

// Roteamento por hash (#/faturamento, #/estoque…). Hash evita config de SPA
// fallback no host — funciona em qualquer estático sem 404 no refresh.
const PAGE_SLUGS = {
  dashboard: "dashboard",
  stock:     "estoque",
  production:  "producao",
  distribution: "distribuicao",
  recipes:   "fichas-tecnicas",
  revenue:   "faturamento",
  delivery:  "logistica",
  cardapio:  "cardapio",
  loyalty:   "cartao-fidelidade",
  pdv:       "pdv",
  staff:     "escala",
  requests:  "requisicoes",
  purchases: "compras",
  cmv:       "cmv",
  finance:   "financeiro",
  boletos:   "boletos",
  dre:       "dre",
  agents:    "agentes",
  settings:  "configuracoes",
  saas:      "admin",
};
const SLUG_TO_PAGE = Object.fromEntries(Object.entries(PAGE_SLUGS).map(([id, s]) => [s, id]));
// Endereços antigos: Transformados virou Produção; Central e Cadeia viraram Distribuição.
SLUG_TO_PAGE["transformados"] = "production";
SLUG_TO_PAGE["central"] = SLUG_TO_PAGE["cadeia-de-suprimentos"] = "distribution";
// Rota standalone (tela cheia, sem shell): página mobile de lançamento de requisição.
const MOBILE_SLUG = "mobile";
// Rota standalone (tela cheia, sem shell): TV do Bônus CMV · Nippon. Exige o módulo CMV.
const BONUS_SLUG = "bonus-nippon";
// Rota standalone (tela cheia, sem shell): só a Tela da cozinha do PDV. Exige o módulo PDV.
const KITCHEN_SLUG = "cozinha";
// Link da TV sem login: #/bonus-nippon?k=<chave>. Quem confere a chave é a edge function bonus-tv.
const bonusTvKey = () => (_hashSlug() === BONUS_SLUG && new URLSearchParams(window.location.hash.split("?")[1] || "").get("k")) || null;
// Programa do Windows: só o PDV, em tela cheia. Os outros módulos não abrem nele, nem pelo endereço.
const PDV_APP = new URLSearchParams(window.location.search).get("pdv") === "1";
// Aberto pelo programa do Windows que imprime as requisições: devolve o login daqui para ele (RequestPrinterConnect).
const PRINTER_LINK = (() => {
  const p = new URLSearchParams(window.location.search);
  const port = Number(p.get("impressora")), challenge = p.get("desafio") || "";
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && /^[0-9a-f]{64}$/.test(challenge) ? { port, challenge, device: p.get("pc") || "" } : null;
})();
const _hashSlug = () => window.location.hash.replace(/^#\/?/, "").split(/[/?#]/)[0].trim();
const pageFromHash = () => { try { return SLUG_TO_PAGE[_hashSlug()] || null; } catch { return null; } };

// Tema por usuário: a conta (Supabase Auth) é a fonte; o localStorage é só cache
// pra abrir já no tema certo, sem piscar.
const themeKey = (email) => `stockkitchen.theme.v1:${email}`;
const cachedTheme = (email) => {
  try { return (email && localStorage.getItem(themeKey(email))) || TWEAK_DEFAULS.theme; }
  catch { return TWEAK_DEFAULS.theme; }
};
const cacheTheme = (email, theme) => { try { localStorage.setItem(themeKey(email), theme); } catch {} };

export function App() {
  const [t, setTweakRaw] = useTweaks({ ...TWEAK_DEFAULS, theme: cachedTheme(getStoredSession()?.email) });
  const [scope, setScope] = useState("all");
  const [pageRaw, setPageRaw] = useState(() => pageFromHash() || "dashboard");
  const [rawHash, setRawHash] = useState(_hashSlug);
  const [opMenuOpen, setOpMenuOpen] = useState(false);
  const [toasts, setToasts] = useState([]);
  // Quando o link de recuperação de senha é aberto (?reset=1), forçamos a tela
  // de login mesmo que haja sessão local — assim o usuário cai direto no
  // formulário de "definir nova senha" da LoginPage.
  const isRecoveryUrl = (() => {
    try { return new URLSearchParams(window.location.search).get("reset") === "1"; }
    catch { return false; }
  })();
  const [user, setUser] = useState(() => isRecoveryUrl ? null : getStoredSession());

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", t.theme);
  }, [t.theme]);

  // PDV na madeira escura só no programa do Windows e no link da cozinha; no navegador segue o tema.
  const pdvWood = PDV_APP || rawHash === KITCHEN_SLUG;
  useEffect(() => {
    if (pdvWood) document.documentElement.setAttribute("data-pdv", "wood");
    else document.documentElement.removeAttribute("data-pdv");
  }, [pdvWood]);

  // Se o usuário trocar o tema antes da conta responder, a escolha dele prevalece.
  const themeTouched = useRef(false);
  const setTweak = (key, val) => {
    setTweakRaw(key, val);
    if (key !== "theme" || !user?.email) return;
    themeTouched.current = true;
    cacheTheme(user.email, val);
    window.dbSaveUserTheme?.(user.email, val).catch((e) => console.warn("Falha ao salvar o tema", e));
  };

  useEffect(() => {
    const email = user?.email;
    if (!email) return;
    let alive = true;
    themeTouched.current = false;
    setTweakRaw("theme", cachedTheme(email));
    window.dbGetUserTheme?.(email).then((theme) => {
      if (!alive || themeTouched.current || (theme !== "light" && theme !== "dark")) return;
      cacheTheme(email, theme);
      setTweakRaw("theme", theme);
    }).catch(() => {});
    return () => { alive = false; };
  }, [user?.email]);

  useEffect(() => {
    let counter = 0;
    window.showToast = (msg, opts = {}) => {
      const id = `t-${Date.now()}-${counter++}`;
      const { tone = "ok", meta = "agora", ttl = 3200 } = opts;
      setToasts((cur) => [...cur, { id, msg, tone, meta }]);
      setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== id)), ttl);
      return id;
    };
    return () => { delete window.showToast; };
  }, []);

  const handleLogin = (u) => {
    setUser(u);
    // No mobile o toast fica sobre a bottom nav e atrapalha a navegação — só no desktop.
    // Usa o MOBILE_QUERY de mobile-ui.jsx pra não divergir do shell escolhido.
    const isMobile = window.matchMedia?.(window.MOBILE_QUERY || "(max-width: 480px)").matches;
    if (isMobile) return;
    if (u.role === "superadmin") {
      window.showToast(`Bem-vindo, ${u.name} · acesso superadmin`, { tone: "ok", ttl: 4500 });
    } else {
      window.showToast(`Bem-vindo, ${u.name}`, { tone: "ok", ttl: 3000 });
    }
  };

  // Gate de acesso a páginas — se o usuário não tem o módulo, redireciona p/ um permitido
  const modules = typeof getAllowedModules === "function" ? getAllowedModules(user) : ["dashboard"];
  const allowedPages = PDV_APP ? ["pdv"] : modules;
  const page = allowedPages.includes(pageRaw) ? pageRaw : (allowedPages[0] || "dashboard");
  // Usuário "só-mobile": único módulo permitido é "requests" → entra direto na tela
  // mobile e não vê o "Abrir app completo" (não há mais nada pra abrir).
  const mobileOnly = allowedPages.every((m) => m === "requests" || m === "agents") && allowedPages[0] === "requests";
  const setPage = (next) => {
    if (!allowedPages.includes(next)) {
      window.showToast?.("Sem acesso a esse módulo. Fale com o admin.", { tone: "warn", ttl: 3500 });
      return;
    }
    setPageRaw(next);
    const slug = PAGE_SLUGS[next] || next;
    if (_hashSlug() !== slug) window.location.hash = `/${slug}`; // empurra entrada no histórico (voltar/avançar)
  };

  // URL → estado: back/forward do browser e edição manual da hash.
  useEffect(() => {
    const onHash = () => { setRawHash(_hashSlug()); const id = pageFromHash(); if (id) setPageRaw(id); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Estado → URL: mantém a hash em sincronia com a página efetiva (já passada pelo
  // gate de acesso). replaceState para não poluir o histórico em auto-correções
  // (hash vazia no load, slug inválido, ou redirect por falta de módulo).
  // Usuário só-mobile: força a rota standalone #/mobile ao logar / no load.
  useEffect(() => {
    if (!user || !mobileOnly || bonusTvKey()) return;
    if (rawHash !== MOBILE_SLUG) window.location.hash = `/${MOBILE_SLUG}`;
  }, [user, mobileOnly, rawHash]);

  useEffect(() => {
    if (!user) return;
    if (rawHash === MOBILE_SLUG || rawHash === BONUS_SLUG || rawHash === KITCHEN_SLUG || mobileOnly) return; // rota standalone — não força sync com a página do shell
    const slug = PAGE_SLUGS[page] || page;
    if (_hashSlug() !== slug) window.history.replaceState(null, "", `#/${slug}`);
  }, [page, user, rawHash, mobileOnly]);

  const handleLogout = () => {
    clearStoredSession();
    setUser(null);
    setPageRaw("dashboard");
    setScope("all");
  };

  // Troca o tenant ativo (usuários com acesso a mais de um). Atualiza a sessão
  // persistida com o role/módulos/nome do tenant escolhido e recarrega — assim
  // todas as páginas re-resolvem o contexto do zero via dbGetCurrentContext.
  const handleSwitchTenant = (tenantId) => {
    const t = (user?.tenants || []).find((x) => x.id === tenantId);
    if (!t || tenantId === user?.tenantId) return;
    window.dbSetActiveTenant?.(tenantId);
    const updated = {
      ...user,
      tenantId: t.id,
      tenantName: t.name,
      role: user.isSuperadmin ? user.role : t.role,
      modules: t.modules ?? null,
      ops: t.ops || [],
    };
    try {
      localStorage.setItem("stockkitchen.session.v1", JSON.stringify({
        ...updated, loggedAt: new Date().toISOString(),
      }));
    } catch {}
    window.location.reload();
  };

  const tvKey = bonusTvKey();
  if (tvKey) return <window.BonusNippon tvKey={tvKey} />;

  if (!user) {
    return (
      <>
        <LoginPage onLogin={handleLogin} />
        <Toasts toasts={toasts} />
      </>
    );
  }

  if (PRINTER_LINK) return <window.RequestPrinterConnect link={PRINTER_LINK} user={user} onLogout={handleLogout} />;

  if ((PDV_APP || rawHash === KITCHEN_SLUG) && !modules.includes("pdv")) {
    return (
      <>
        <PdvNoAccess user={user} onSwitchTenant={handleSwitchTenant} onLogout={handleLogout} />
        <Toasts toasts={toasts} />
      </>
    );
  }

  if (rawHash === KITCHEN_SLUG) {
    return (
      <>
        <window.PdvKitchenLink />
        <Toasts toasts={toasts} />
      </>
    );
  }

  // Rota standalone (#/mobile): tela cheia de lançamento de requisição, sem o shell.
  // Entra aqui pela hash #/mobile OU quando o usuário é só-mobile (entra direto).
  // Exige acesso ao módulo "requests"; senão volta pro app normal.
  if (rawHash === MOBILE_SLUG || mobileOnly) {
    if (allowedPages.includes("requests")) {
      return (
        <>
          <MobileRequests user={user} onLogout={handleLogout} canOpenApp={!mobileOnly} />
          <Toasts toasts={toasts} />
        </>
      );
    }
    window.location.hash = `/${PAGE_SLUGS[page] || "dashboard"}`;
  }

  if (rawHash === BONUS_SLUG) {
    if (allowedPages.includes("cmv") && typeof window.BonusNippon === "function") {
      return (
        <>
          <window.BonusNippon />
          <Toasts toasts={toasts} />
        </>
      );
    }
    window.location.hash = `/${PAGE_SLUGS[page] || "dashboard"}`;
  }

  return <AppShellRouter
    t={t} setTweak={setTweak} scope={scope} setScope={setScope}
    page={page} setPage={setPage} opMenuOpen={opMenuOpen} setOpMenuOpen={setOpMenuOpen}
    toasts={toasts} setToasts={setToasts} user={user} onLogout={handleLogout}
    onSwitchTenant={handleSwitchTenant}
  />;
}

// Programa do Windows com uma conta (ou unidade ativa) sem PDV: não mostra o resto do sistema.
function PdvNoAccess({ user, onSwitchTenant, onLogout }) {
  const units = (user.tenants || []).filter((x) => getAllowedModules({ ...user, tenantId: x.id, role: user.isSuperadmin ? user.role : x.role, modules: x.modules ?? null }).includes("pdv"));
  const btn = { height: 48, justifyContent: "center" };
  return (
    <div className="pdv-dark" style={{ height: "100vh", display: "grid", placeContent: "center", justifyItems: "center", gap: 18, padding: 24, textAlign: "center" }}>
      <h1 style={{ margin: 0, fontSize: 30, fontWeight: 700, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>Esta conta não abre o PDV aqui</h1>
      <div style={{ maxWidth: 460, fontSize: 16, lineHeight: 1.45 }}>{units.length ? "Escolha a unidade do PDV ou entre com outra conta." : "Peça ao administrador o acesso ao PDV ou entre com outra conta."}</div>
      <div style={{ display: "grid", gap: 10, minWidth: 280 }}>
        {units.map((x) => <CkBusyButton key={x.id} variant="primary" style={btn} onClick={() => onSwitchTenant(x.id)}>{x.name}</CkBusyButton>)}
        <CkBusyButton style={btn} onClick={onLogout}>Entrar com outra conta</CkBusyButton>
      </div>
    </div>
  );
}

// Escolhe o shell conforme a largura da tela: MobileApp (celular ≤480px) ou AppShell.
// Hook precisa viver num componente pra reagir ao resize (não pode ir no App acima
// do early-return de login/mobile).
function AppShellRouter(props) {
  const isMobile = typeof useIsMobile === "function" ? useIsMobile() : false;
  if (isMobile && !PDV_APP && typeof MobileApp === "function") {
    const { setToasts, opMenuOpen, setOpMenuOpen, ...rest } = props;
    return <MobileApp {...rest} />;
  }
  return <AppShell {...props} />;
}

function AppShell({ t, setTweak, scope, setScope, page, setPage, opMenuOpen, setOpMenuOpen, toasts, setToasts, user, onLogout, onSwitchTenant }) {
  useEffect(() => {
    if (!user?.name) return;
    const id = Date.now();
    const firstName = user.name.split(" ")[0];
    setToasts([{ id, msg: `Bem-vindo, ${firstName}`, meta: "agora", tone: "ok" }]);
    const x = setTimeout(() => setToasts((cur) => cur.filter((t) => t.id !== id)), 3500);
    return () => clearTimeout(x);
  }, [user?.name]);

  const setTheme = (v) => setTweak("theme", v);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem("sk_sidebar_collapsed") === "1"; } catch { return false; }
  });
  const toggleSidebar = () => setSidebarCollapsed((c) => {
    const next = !c;
    try { localStorage.setItem("sk_sidebar_collapsed", next ? "1" : "0"); } catch {}
    return next;
  });

  if (PDV_APP) return (
    <div data-screen-label="page-pdv" style={{ height: "100vh", overflow: "hidden", background: "var(--bg-0)" }}>
      <Pdv user={user} onLogout={onLogout} />
      <Toasts toasts={toasts} />
    </div>
  );

  return (
    <div data-screen-label={`page-${page}`} style={{ display: "flex", height: "100vh", overflow: "hidden", background: "var(--bg-0)" }}>
      {!sidebarCollapsed && (
        <Sidebar scope={scope} setScope={setScope} page={page} setPage={setPage} opMenuOpen={opMenuOpen} setOpMenuOpen={setOpMenuOpen} user={user} />
      )}

      <main style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>
        <Topbar page={page} scope={scope} theme={t.theme} setTheme={setTheme}
                user={user} onLogout={onLogout} onSwitchTenant={onSwitchTenant}
                sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} />

        <div key={`${page}-${scope}`} style={{ flex: 1, overflow: "auto", background: "var(--bg-0)", animation: "fadeUp 220ms ease both" }}>
          {page === "saas"      && <SuperAdmin user={user} onLogout={onLogout} embedded />}
          {page === "dashboard" && <Dashboard scope={scope} setPage={setPage} />}
          {page === "stock"     && <Stock scope={scope} />}
          {page === "production" && <Production scope={scope} />}
          {page === "distribution" && <Distribuicao scope={scope} />}
          {page === "recipes"   && <Recipes scope={scope} />}
          {page === "revenue"   && <Revenue scope={scope} />}
          {page === "delivery"  && <DeliveryTimes scope={scope} />}
          {page === "cardapio"  && <Cardapio scope={scope} />}
          {page === "loyalty"   && <Fidelidade />}
          {page === "pdv"       && <Pdv />}
          {page === "staff"     && <Escala />}
          {page === "requests"  && <Requests scope={scope} />}
          {page === "purchases" && <Purchases />}
          {page === "cmv"       && <CMV setPage={setPage} />}
          {page === "finance"   && <Finance />}
          {page === "boletos"   && <Boletos />}
          {page === "dre"       && <Dre />}
          {page === "agents"    && <Agents user={user} />}
          {page === "settings"  && <Settings />}
        </div>

        <StatusBar scope={scope} />
      </main>

      <Toasts toasts={toasts} />

      <TweaksPanel title="Tweaks">
        <TweakSection title="Aparência">
          <TweakRadio label="Tema" value={t.theme} onChange={(v) => setTweak("theme", v)} options={[
            { value: "dark", label: "Escuro" },
            { value: "light", label: "Claro" },
          ]} />
        </TweakSection>
      </TweaksPanel>
    </div>
  );
}

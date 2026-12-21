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
  supply:      "cadeia-de-suprimentos",
  distribution: "central",
  recipes:   "fichas-tecnicas",
  revenue:   "faturamento",
  delivery:  "logistica",
  cardapio:  "cardapio",
  crm:       "crm",
  loyalty:   "cartao-fidelidade",
  pdv:       "pdv",
  staff:     "escala",
  requests:  "requisicoes",
  purchases: "compras",
  cmv:       "cmv",
  finance:   "financeiro",
  boletos:   "boletos",
  dre:       "dre",
  settings:  "configuracoes",
  saas:      "admin",
};
const SLUG_TO_PAGE = Object.fromEntries(Object.entries(PAGE_SLUGS).map(([id, s]) => [s, id]));
// Slug legado: Transformados virou aba do módulo Produção (2026-07-12).
SLUG_TO_PAGE["transformados"] = "production";
// Rota standalone (tela cheia, sem shell): página mobile de lançamento de requisição.
const MOBILE_SLUG = "mobile";
// Rota standalone (tela cheia, sem shell): TV do Bônus CMV · Nippon. Exige o módulo CMV.
const BONUS_SLUG = "bonus-nippon";
// Programa do Windows: abre sempre no PDV, que ocupa a tela inteira; os outros módulos ficam a um toque.
const PDV_APP = new URLSearchParams(window.location.search).get("pdv") === "1";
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
  const allowedPages = typeof getAllowedModules === "function" ? getAllowedModules(user) : ["dashboard"];
  const page = allowedPages.includes(pageRaw) ? pageRaw : (allowedPages[0] || "dashboard");
  // Usuário "só-mobile": único módulo permitido é "requests" → entra direto na tela
  // mobile e não vê o "Abrir app completo" (não há mais nada pra abrir).
  const mobileOnly = allowedPages.length === 1 && allowedPages[0] === "requests";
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
    if (!user || !mobileOnly) return;
    if (rawHash !== MOBILE_SLUG) window.location.hash = `/${MOBILE_SLUG}`;
  }, [user, mobileOnly, rawHash]);

  useEffect(() => {
    if (!user) return;
    if (rawHash === MOBILE_SLUG || rawHash === BONUS_SLUG || mobileOnly) return; // rota standalone — não força sync com a página do shell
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

  if (!user) {
    return (
      <>
        <LoginPage onLogin={handleLogin} />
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

// Escolhe o shell conforme a largura da tela: MobileApp (celular ≤480px) ou AppShell.
// Hook precisa viver num componente pra reagir ao resize (não pode ir no App acima
// do early-return de login/mobile).
function AppShellRouter(props) {
  const isMobile = typeof useIsMobile === "function" ? useIsMobile() : false;
  if (isMobile && typeof MobileApp === "function") {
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

  const pdvApp = PDV_APP && getAllowedModules(user).includes("pdv");
  const [pdvMenu, setPdvMenu] = useState(false);
  useEffect(() => { setPdvMenu(false); }, [page]);
  if (pdvApp && page === "pdv") return (
    <div data-screen-label="page-pdv" style={{ height: "100vh", overflow: "hidden", background: "var(--bg-0)" }}>
      <Pdv onMenu={() => setPdvMenu(true)} />
      {pdvMenu && (
        <div style={{ position: "fixed", inset: 0, zIndex: 190, display: "flex", background: "rgba(22,24,27,0.5)" }}>
          <div role="dialog" aria-modal="true" aria-label="Outros módulos" style={{ display: "flex", background: "var(--bg-0)" }}>
            <Sidebar scope={scope} setScope={setScope} page={page} setPage={(p) => { setPdvMenu(false); setPage(p); }} opMenuOpen={opMenuOpen} setOpMenuOpen={setOpMenuOpen} user={user} />
          </div>
          <button type="button" className="btn" onClick={() => setPdvMenu(false)} style={{ margin: 14, height: 46, alignSelf: "flex-start" }}><I.X size={15} /> Voltar ao PDV</button>
        </div>
      )}
      <Toasts toasts={toasts} />
    </div>
  );

  return (
    <div data-screen-label={`page-${page}`} style={{ display: "flex", height: "100vh", overflow: "hidden", background: "var(--bg-0)" }}>
      {!sidebarCollapsed && (
        <Sidebar scope={scope} setScope={setScope} page={page} setPage={setPage} opMenuOpen={opMenuOpen} setOpMenuOpen={setOpMenuOpen} user={user} />
      )}

      <main style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden", minWidth: 0 }}>
        {pdvApp && (
          <div style={{ flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "8px 24px", background: "#1c1411" }}>
            <button type="button" onClick={() => setPage("pdv")} style={{ display: "inline-flex", alignItems: "center", gap: 9, height: 46, padding: "0 20px", border: 0, borderRadius: 13, background: "#ffdb70", color: "#1d1d1b", fontFamily: "inherit", fontSize: 15.5, fontWeight: 700, cursor: "pointer" }}><I.Chevron size={16} style={{ color: "inherit", transform: "rotate(90deg)" }} /> Voltar ao PDV</button>
            <span style={{ flex: 1 }} />
            <CkBusyButton onClick={pdvMinimize} style={{ height: 46, border: 0, background: "transparent", color: "#cdb9aa", fontSize: 14.5 }}>Minimizar</CkBusyButton>
          </div>
        )}
        <Topbar page={page} scope={scope} theme={t.theme} setTheme={setTheme}
                user={user} onLogout={onLogout} onSwitchTenant={onSwitchTenant}
                sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} />

        <div key={`${page}-${scope}`} style={{ flex: 1, overflow: "auto", background: "var(--bg-0)", animation: "fadeUp 220ms ease both" }}>
          {page === "saas"      && <SuperAdmin user={user} onLogout={onLogout} embedded />}
          {page === "dashboard" && <Dashboard scope={scope} setPage={setPage} />}
          {page === "stock"     && <Stock scope={scope} />}
          {page === "production" && <Production scope={scope} />}
          {page === "supply"     && <Suprimentos scope={scope} />}
          {page === "distribution" && <CentralDistribuicao scope={scope} />}
          {page === "recipes"   && <Recipes scope={scope} />}
          {page === "revenue"   && <Revenue scope={scope} />}
          {page === "delivery"  && <DeliveryTimes scope={scope} />}
          {page === "cardapio"  && <Cardapio scope={scope} />}
          {page === "crm"       && <CRM scope={scope} />}
          {page === "loyalty"   && <Fidelidade />}
          {page === "pdv"       && <Pdv />}
          {page === "staff"     && <Escala />}
          {page === "requests"  && <Requests scope={scope} />}
          {page === "purchases" && <Purchases />}
          {page === "cmv"       && <CMV setPage={setPage} />}
          {page === "finance"   && <Finance />}
          {page === "boletos"   && <Boletos />}
          {page === "dre"       && <Dre />}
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

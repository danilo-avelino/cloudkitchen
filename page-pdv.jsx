// page-pdv.jsx — PDV de mesas (id 'pdv', slug #/pdv).
//
//   Mesas       → salão: abrir mesa, lançar pedido, conta, pagamento (parcial ou total).
//   Cozinha     → KDS por setor: na fila → em produção (até kds_slots por vez) → pronto.
//   Caixa       → abrir, sangria/suprimento, contas fechadas e fechamento.
//   Cardápio    → itens de venda (marca, categoria, preço, setor, foto, esgotado).
//   Configurar  → marca que o cliente vê, mesas e QR codes, garçons (PIN), taxa de serviço.
//
// O cliente usa public/mesa.html (QR) ou public/cardapio.html (link, retirada) e o garçom public/garcom.html (link + PIN).
// Regras no banco; operação só pela edge fn `pdv`. Compartilhado com page-mobile-pdv.jsx via window.

import qrcode from "qrcode-generator";
import { pdvDishPhotos, pdvTotals, pdvSplit, pdvMoney, pdvParseList, pdvBillMode, pdvCashResult, pdvToPrint, pdvChecksToPrint, pdvCheckKey, pdvCallsToPrint, pdvCallKey, pdvCategories, pdvPickQty, pdvGroupQty, pdvMissing, pdvPicksKey, pdvPick, pdvPicked, pdvUnitPrice, pdvOptionLines, pdvFrom, pdvSoldOut, pdvParseOptions, pdvKitchenSum, pdvInk, pdvTicket, pdvQueue, pdvMaking, pdvBig, pdvWide, pdvHeld, pdvPlaces, pdvTimes, pdvRoute, pdvPrintLater, pdvBillAsked, pdvBillsToPrint, pdvNeemoMethod, pdvGuests, pdvGuestKey } from "./lib-pdv.js";
import { PDV_CANCEL_REASONS } from "./lib-pdv-sales.js";
import { PDV_LOGOS } from "./lib-pdv-logos.js";

const PDV_POLL_MS = 5000;
// Ações que fecham a janela: não esperam a tela recarregar. As outras esperam, para o botão não aceitar um segundo toque no dado antigo.
const PDV_QUICK = ["order", "cancel_item", "move_item", "move_tab", "cash_move"];
const PDV_BLACK = "#1d1d1b"; // topo do cliente e placa preta (public/mesa.html usa o mesmo)
const _pdvBRL = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const _pdvInput = (v) => (Number(v) || 0).toFixed(2).replace(".", ",");
const _pdvTime = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const _pdvDateTime = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const _pdvMin = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
const _pdvAgo = (iso) => { const m = _pdvMin(iso); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };
const _pdvPage = (file, key, value) => `${window.location.origin}${import.meta.env.BASE_URL}${file}?${key}=${value}`;
const pdvTableLink = (t) => _pdvPage("mesa.html", "m", t.token);
const pdvOnlineLink = (s) => _pdvPage("cardapio.html", "u", s.online_link);
const _pdvPhoneText = (p) => String(p).replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");
const pdvWaiterLink = (s) => _pdvPage("garcom.html", "u", s.waiter_link);
const pdvKitchenLink = () => `${window.location.origin}${window.location.pathname}#/cozinha`; // rota em src/App.jsx
// Janela oculta aberta pelo pdv-impressao.bat: imprime sozinha cada pedido novo.
// O programa da bandeja lê o título dela (PDV-…) para saber se está funcionando.
const PDV_AUTO_PRINT = new URLSearchParams(window.location.search).get("impressao") === "1";
const PDV_PRINTING = "PDV-IMPRIMINDO";
const PDV_APP = new URLSearchParams(window.location.search).get("pdv") === "1"; // janela visível do programa do Windows
if (PDV_AUTO_PRINT) {
  document.title = "PDV-SEM-LOGIN";
  // Login ou saída feitos na janela visível (mesmo perfil do Chrome).
  window.addEventListener("storage", (e) => {
    if (e.key !== "stockkitchen.session.v1" || (e.newValue && document.title.startsWith(PDV_PRINTING))) return;
    window.location.hash = "#/pdv";
    window.location.reload();
  });
}
const _pdvPhoto = (path) => `${window.SK_CONFIG?.supabaseUrl}/storage/v1/object/public/pdv-menu/${path}`;

const PDV_STATUS = {
  new:       { label: "Na fila",     tone: "accent" },
  preparing: { label: "Em produção", tone: "warn" },
  ready:     { label: "Pronto",      tone: "ok" },
  delivered: { label: "Entregue",    tone: "neutral" },
  cancelled: { label: "Cancelado",   tone: "crit" },
};
const PDV_ORIGIN = { qr: "Cliente (QR)", waiter: "Garçom", cashier: "Caixa", neemo: "Neemo", online: "Cardápio digital" };
// Quem pediu: nome da pessoa e/ou garçom/caixa (cliente do QR com nome dispensa a origem).
const _pdvWho = (o) => [o.guest, o.origin === "qr" && o.guest ? null : (o.by_name || PDV_ORIGIN[o.origin])].filter(Boolean).join(" · ");
const PDV_NEEMO_MS = 60000; // intervalo que a Neemo pede; o banco deixa só uma das telas abertas buscar
const PDV_NEEMO_KIND = { delivery: "Entrega", pickup: "Retirada", table: "Na mesa" };
const _pdvShortNeemo = (tab) => tab.label.replace("Pedido ", ""); // "57 · Entrega", onde o espaço é pouco

// =====================================================================
// Dados
// =====================================================================
function usePdvData() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [loading, setLoading] = useState(true);
  const [tid, setTid] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false); // a edge fn confere de novo
  const [cat, setCat] = useState(null);
  const [live, setLive] = useState({ cash: null, tabs: [], orders: [], moves: [], calls: [], loading: true });
  const [stale, setStale] = useState(false); // última atualização falhou
  const [past, setPast] = useState(null); // pedidos prontos dos outros caixas; null = não carregou
  const seq = useRef(0), shown = useRef(0); // consulta mais nova: enviada e mostrada na tela
  const stamp = useRef(null); // { tid, value } da última resposta usada

  const reloadCatalog = async (t = tid) => {
    const { data, error } = await dbPdvCatalog(t);
    if (error) { window.showToast?.(`Erro ao carregar o PDV: ${error.message}`, { tone: "crit" }); return; }
    setCat(data);
  };
  const reload = async (t = tid) => {
    if (!t) return;
    const n = ++seq.current;
    const { data, error } = await dbPdvLive(t, stamp.current?.tid === t ? stamp.current.value : null);
    if (n < shown.current) return; // resposta atrasada não sobrescreve a mais nova
    shown.current = n;
    setStale(!!error);
    if (error || data.same) return;
    stamp.current = { tid: t, value: data.stamp };
    setLive(data);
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
      setIsAdmin(["owner", "admin"].includes(ctx?.member?.role) || ctx?.profile?.is_superadmin === true);
      if (t) await Promise.all([reloadCatalog(t), reload(t)]);
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const ready = !!(tid && cat?.settings);
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => { if (PDV_AUTO_PRINT || !document.hidden) reload(tid); }, PDV_POLL_MS);
    const onShow = () => { if (!document.hidden) reload(tid); };
    document.addEventListener("visibilitychange", onShow);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onShow); };
  }, [ready, tid]);

  const cashId = live.cash?.id;
  useEffect(() => {
    if (!ready || !cashId || PDV_AUTO_PRINT) return;
    let cancelled = false;
    setPast(null);
    dbPdvPastTimes(tid, cashId).then(({ data }) => { if (!cancelled) setPast(data); });
    return () => { cancelled = true; };
  }, [ready, tid, cashId]);

  // Pedidos da Neemo: a edge fn busca e grava; aqui só se chama de tempos em tempos.
  const [neemo, setNeemo] = useState(null); // { on, ok_at, error }
  const neemoOn = !!cat?.settings?.neemo_on;
  const neemoSync = async (force) => {
    const { data, error } = await dbPdvCall(tid, "neemo_sync", { force: !!force });
    if (error) { if (force) window.showToast?.(error.message, { tone: "crit" }); return null; } // sem internet já tem aviso próprio
    setNeemo(data);
    if (data.added) await reload();
    return data;
  };
  useEffect(() => {
    setNeemo(null);
    if (!ready || !neemoOn || !cashId) return;
    neemoSync();
    const id = setInterval(() => neemoSync(), PDV_NEEMO_MS);
    return () => clearInterval(id);
  }, [ready, tid, neemoOn, cashId]);

  // Ação do caixa. Devolve os dados ou null (o erro já aparece no toast).
  const run = async (action, payload, okMsg) => {
    const { data, error } = await dbPdvCall(tid, action, payload);
    if (error) window.showToast?.(error.message, { tone: "crit" });
    else if (okMsg) window.showToast?.(okMsg, { tone: "ok" });
    const fresh = reload();
    if (error || !PDV_QUICK.includes(action)) await fresh;
    return error ? null : (data ?? true);
  };
  // Cadastro sob a RLS. Devolve true/false.
  const save = async (promise, okMsg) => {
    const { error } = await promise;
    if (error) {
      window.showToast?.(error.code === "23505" ? "Já existe um cadastro com esse nome." : `Erro ao salvar: ${error.message}`, { tone: "crit" });
      return false;
    }
    if (okMsg) window.showToast?.(okMsg, { tone: "ok" });
    await reloadCatalog();
    return true;
  };

  const view = useMemo(() => {
    const ordersOf = {};
    live.orders.forEach((o) => { (ordersOf[o.tab_id] = ordersOf[o.tab_id] || []).push(o); });
    const tabs = live.tabs.map((t) => {
      const orders = ordersOf[t.id] || [];
      return { ...t, orders, ...pdvTotals(t, orders.flatMap((o) => o.items), t.payments), readyCount: orders.filter((o) => o.status === "ready").length };
    });
    const callAt = Object.fromEntries(live.calls.map((c) => [c.id, c.call_at]));
    const open = tabs.filter((t) => t.status === "open");
    const byTable = Object.fromEntries(open.filter((t) => t.table_id).map((t) => [t.table_id, t]));
    return {
      tabs, open,
      closed: tabs.filter((t) => t.status === "closed" && t.orders.length).reverse(), // sem a mesa que abriu e não pediu nada
      tables: (cat?.tables || []).map((t) => ({ ...t, call_at: callAt[t.id] || null, tab: byTable[t.id] || null })),
      loose: open.filter((t) => !t.table_id),
      // pronto da Neemo sai da Cozinha: quem finaliza e recebe é o caixa, em Mesas
      kitchen: live.orders.filter((o) => ["new", "preparing", "ready"].includes(o.status) && !(o.origin === "neemo" && o.status === "ready")).map((o) => ({ ...o, tab: tabs.find((t) => t.id === o.tab_id) })),
      // últimos que a cozinha terminou, já entregues ou não (tablet da cozinha)
      recent: live.orders.filter((o) => o.ready_at && o.kds !== false && ["ready", "delivered"].includes(o.status))
        .sort((a, b) => b.ready_at.localeCompare(a.ready_at)).map((o) => ({ ...o, tab: tabs.find((t) => t.id === o.tab_id) })),
      photoOf: Object.fromEntries((cat?.items || []).map((i) => [i.id, i.photo_path])),
      opById: Object.fromEntries((cat?.ops || []).map((o) => [o.id, o])),
      methodById: Object.fromEntries((cat?.methods || []).map((m) => [m.id, m])),
    };
  }, [live, cat]);

  const times = useMemo(() => ({ today: pdvTimes(live.orders), all: pdvTimes(past ? [...past, ...live.orders] : []) }), [live, past]);

  usePdvAutoPrint(tid, live, view.tabs, view.tables, cat?.settings);
  usePdvPrinters(tid, cat?.settings);
  useEffect(() => {
    if (!PDV_AUTO_PRINT || loading) return;
    document.title = ready && !stale && !live.loading ? PDV_PRINTING : "PDV-SEM-CONEXAO";
    // Ninguém vê esta janela: se não carregou, tenta de novo sozinha.
    const id = ready ? null : setTimeout(() => window.location.reload(), 30000);
    return () => { clearTimeout(id); document.title = "PDV-SEM-LOGIN"; };
  }, [loading, ready, stale, live.loading]);

  return { loading, ready, tid, isAdmin, stale, ...(cat || {}), cash: live.cash, moves: live.moves, times, neemo, neemoSync, ...view, run, save, reload, reloadCatalog };
}

// Programa do Windows: quando sai versão nova (da tela ou do próprio programa), aparece uma janela com
// o botão Atualizar. Sem clique, atualiza sozinho com o PDV parado. Volta na mesma aba (e na Tela da
// cozinha, se estava nela). A janela oculta da impressão não pergunta: recarrega entre um cupom e outro.
let _pdvPrintingNow = false; // cupom saindo: recarregar agora perderia o papel
const PDV_CHECK_MS = 3 * 60000;
const PDV_LATER_MS = 60 * 60000; // "Depois": pergunta de novo em 1 hora
const _pdvEntry = (html) => /assets\/index-[\w-]+\.js/.exec(html)?.[0];
function _pdvTakeView() {
  try { const v = JSON.parse(sessionStorage.getItem("sk_pdv_view")); sessionStorage.removeItem("sk_pdv_view"); return v || {}; } catch { return {}; }
}
function usePdvAutoUpdate(view, stale) {
  const [ask, setAsk] = useState(null); // { update, later }
  const now = useRef(null);
  now.current = { view, stale };
  useEffect(() => {
    if (!PDV_APP && !PDV_AUTO_PRINT) return;
    const mine = _pdvEntry(document.querySelector('script[type="module"][src*="/assets/index-"]')?.src || "");
    if (!mine) return; // ambiente de desenvolvimento
    let touched = Date.now(), checked = Date.now(), fresh = null, program = false, quietUntil = 0, busy = false;
    const touch = () => { touched = Date.now(); };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"];
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    // Janela aberta por cima (a Tela da cozinha e a própria janela de atualizar não contam).
    const covered = () => { for (let el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2); el; el = el.parentElement) if (getComputedStyle(el).position === "fixed") return el.getAttribute("aria-label") !== "Tela da cozinha" && !el.closest("[data-pdv-update]"); return false; };
    const typing = () => [...document.querySelectorAll("input, textarea")].some((i) => !["checkbox", "radio", "file"].includes(i.type) && i.value);
    const calm = () => {
      if (now.current.stale) return false;
      if (PDV_AUTO_PRINT) return !_pdvPrintingNow;
      const idle = Date.now() - touched;
      return !covered() && ((idle > 5 * 60000 && !now.current.view.sel && !typing()) || idle > 20 * 60000);
    };
    const reload = () => {
      if (fresh) sessionStorage.setItem("sk_pdv_ran", JSON.stringify(fresh));
      sessionStorage.setItem("sk_pdv_view", JSON.stringify(now.current.view));
      window.location.reload();
    };
    const update = async () => {
      if (now.current.stale) { window.showToast?.("Sem conexão. Espere a internet voltar e tente de novo.", { tone: "warn" }); return; }
      // O programa fecha esta janela e abre a versão nova. Se em 1 minuto nada aconteceu, ao menos a tela recarrega.
      if (program && (await _pdvProgram("atualizar", {}))?.ok) await new Promise((r) => setTimeout(r, 60000));
      reload();
      await new Promise(() => {}); // mantém o botão travado até a página recarregar
    };
    const later = () => { quietUntil = Date.now() + PDV_LATER_MS; setAsk(null); };
    const check = async () => {
      if (Date.now() - checked < PDV_CHECK_MS) return;
      checked = Date.now();
      if (!fresh) {
        try {
          const found = _pdvEntry(await (await fetch(window.location.pathname, { cache: "no-store" })).text());
          // Um servidor atrasado ainda pode devolver a versão anterior: não volta para uma que já rodou aqui.
          const ran = JSON.parse(sessionStorage.getItem("sk_pdv_ran") || "[]");
          if (found && found !== mine && !ran.includes(found) && (await fetch(import.meta.env.BASE_URL + found, { cache: "no-store" })).ok) fresh = [...ran, mine].slice(-20);
        } catch { /* sem internet: tenta na próxima */ }
        // Saiu tela nova: o programa confere o arquivo dele agora, para as duas irem em um clique só.
        if (fresh && PDV_APP && await _pdvProgram("conferir")) await new Promise((r) => setTimeout(r, 5000));
      }
      if (PDV_APP) program = !!(await _pdvProgram("atualizacao"))?.update;
    };
    const tick = async () => {
      if (busy) return;
      busy = true;
      try { await check(); } finally { busy = false; }
      if (fresh && calm()) { reload(); return; }
      if (PDV_APP && (fresh || program) && !now.current.stale && Date.now() > quietUntil && Date.now() - touched > 3000 && !covered() && !typing()) setAsk((a) => a || { update, later });
    };
    const id = setInterval(tick, 10000);
    return () => { clearInterval(id); events.forEach((e) => window.removeEventListener(e, touch)); };
  }, []);
  return ask;
}

// Impressão automática: um cupom por pedido, na ordem de chegada. Os já impressos ficam
// gravados neste computador, então o que chegou com a janela fechada sai quando ela abrir.
// Conversa com o programa do Windows, no próprio computador. null = sem programa, ou versão antiga dele.
async function _pdvProgram(path, body) {
  try {
    const res = await fetch(`http://localhost:47813/${path}`, { method: body ? "POST" : "GET", body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// O programa conta quais impressoras existem; a lista aparece nas categorias do Cardápio.
function usePdvPrinters(tid, settings) {
  const known = useRef(null);
  known.current = settings?.printers;
  const ready = !!settings;
  useEffect(() => {
    if (!PDV_AUTO_PRINT || !tid || !ready) return;
    let sent = JSON.stringify(known.current);
    const send = async () => {
      const names = (await _pdvProgram("impressoras"))?.printers, text = JSON.stringify(names);
      if (names?.length && text !== sent && !(await dbPdvSaveSettings(tid, { printers: names })).error) sent = text;
    };
    send();
    const id = setInterval(send, 2 * 60000);
    return () => clearInterval(id);
  }, [tid, ready]);
}

function usePdvAutoPrint(tid, live, tabs, tables, settings) {
  const busy = useRef(false);
  const latest = useRef(null);
  latest.current = { orders: live.orders, tabs, tables }; // tabs já com os pedidos e os totais
  useEffect(() => {
    if (!PDV_AUTO_PRINT || !tid || !settings || live.loading || busy.current) return;
    const key = `sk_pdv_printed_${tid}`, billKey = `sk_pdv_bills_${tid}`, checkKey = `sk_pdv_checks_${tid}`, callKey = `sk_pdv_calls_${tid}`;
    const write = (ids) => localStorage.setItem(key, JSON.stringify(ids));
    const writeBills = (keys) => localStorage.setItem(billKey, JSON.stringify(keys));
    const writeChecks = (keys) => localStorage.setItem(checkKey, JSON.stringify(keys));
    const writeCalls = (keys) => localStorage.setItem(callKey, JSON.stringify(keys));
    const saved = localStorage.getItem(key);
    // Primeira vez: a mesa que já estava chamando não ganha aviso.
    if (!localStorage.getItem(callKey)) writeCalls(pdvCallsToPrint(tables, new Set()).map(pdvCallKey));
    // Primeira vez: o pedido que já estava pronto não ganha via de conferência.
    if (!localStorage.getItem(checkKey)) writeChecks(pdvChecksToPrint(live.orders, new Set()).map(pdvCheckKey));
    // Primeira vez: a conta que já estava pedida não sai de novo.
    if (!localStorage.getItem(billKey)) writeBills(pdvBillsToPrint(tabs, new Set()).map((b) => b.key));
    // Primeira vez: o que já estava na cozinha não sai de novo.
    if (!saved) { write(live.orders.filter((o) => !pdvPrintLater(o)).map((o) => o.id)); return; }
    const printed = new Set(JSON.parse(saved)), bills = new Set(JSON.parse(localStorage.getItem(billKey))), checks = new Set(JSON.parse(localStorage.getItem(checkKey))), calls = new Set(JSON.parse(localStorage.getItem(callKey)));
    busy.current = true;
    _pdvPrintingNow = true;
    (async () => {
      try {
        for (let o, c, k, b; (o = pdvToPrint(latest.current.orders, printed)[0]) || (c = pdvChecksToPrint(latest.current.orders, checks)[0]) || (k = pdvCallsToPrint(latest.current.tables, calls)[0]) || (b = pdvBillsToPrint(latest.current.tabs, bills)[0]);) {
          if (!o && !c && k) {
            calls.add(pdvCallKey(k));
            const keys = new Set(latest.current.tables.map(pdvCallKey));
            writeCalls([...calls].filter((x) => keys.has(x)));
            document.title = `${PDV_PRINTING}-CUPOM`;
            await pdvPrintWaiterCall(k);
            continue;
          }
          if (!o && !c) {
            bills.add(b.key);
            const open = new Set(latest.current.tabs.map((t) => t.id));
            writeBills([...bills].filter((k) => open.has(k.split(":")[1])));
            document.title = `${PDV_PRINTING}-CUPOM`;
            await (b.kind === "bill" ? pdvPrintBill({ settings }, b.tab) : pdvPrintBillCall(b.tab));
            continue;
          }
          // Marca antes de imprimir: se algo falhar, não fica repetindo cupom.
          if (o) {
            printed.add(o.id);
            const ids = new Set(latest.current.orders.map((x) => x.id));
            write([...printed].filter((id) => ids.has(id)));
          } else {
            checks.add(pdvCheckKey(c));
            const keys = new Set(latest.current.orders.map(pdvCheckKey));
            writeChecks([...checks].filter((k) => keys.has(k)));
          }
          document.title = `${PDV_PRINTING}-CUPOM`; // o programa espera para se atualizar
          const x = o || c;
          const order = { ...x, check: !o, tab: latest.current.tabs.find((t) => t.id === x.tab_id) };
          // Impressora da categoria: quem imprime é o programa. Se ele não conseguir, sai na padrão com um aviso, para o pedido não se perder.
          if (!x.printer || !(await _pdvProgram("imprimir", { printer: x.printer, lines: pdvOrderLines(order) }))?.ok) await pdvPrintOrder(order, x.printer);
        }
      } finally {
        busy.current = false;
        _pdvPrintingNow = false;
        if (document.title.endsWith("-CUPOM")) document.title = PDV_PRINTING;
      }
    })();
  }, [tid, live, !!settings]);
}

function _pdvDownload(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function pdvDownloadPrintBat() {
  const batUrl = `${window.location.origin}${import.meta.env.BASE_URL}pdv-impressao.bat`; // o programa confere este endereço para se atualizar
  let ico, bat;
  try {
    const [res, src] = await Promise.all([fetch(batUrl.replace(/bat$/, "ico")), fetch(batUrl, { cache: "no-store" })]);
    if (!res.ok || !src.ok) throw new Error(res.status);
    bat = await src.text();
    ico = btoa(Array.from(new Uint8Array(await res.arrayBuffer()), (b) => String.fromCharCode(b)).join(""));
  } catch {
    window.showToast?.("Não foi possível baixar. Confira a internet e tente de novo.", { tone: "crit" });
    return;
  }
  const url = `${window.location.origin}${window.location.pathname}#/pdv`;
  _pdvDownload(new Blob([bat.replace("__URL__", url).replace("__ICO__", ico).replace("__BAT__", batUrl).replace(/\r?\n/g, "\r\n")], { type: "application/octet-stream" }), "PDV Cloud Kitchen.bat");
}

// =====================================================================
// Impressão (iframe oculto: cupom de 80 mm)
// =====================================================================
const _pdvEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function pdvPrint(body) {
  // Mesma medida e fonte do romaneio de Requisições (.print-area em styles.css).
  // Altura mínima e traço no fim: a térmica corta o branco e o cupom curto saía minúsculo.
  const receipt = `@page{size:80mm auto;margin:0}body{width:80mm;min-height:50mm;padding:3mm 4mm;border-bottom:1px dashed #000;font:bold 11pt/1.32 "Courier New",Courier,monospace}h1{font-size:18px;text-align:center;margin:0 0 4px}
    .c{text-align:center}.r{display:flex;justify-content:space-between;gap:8px}.b{font-weight:700}.big{font-size:17px}hr{border:0;border-top:1px dashed #000;margin:6px 0}.n{padding-left:12px;font-weight:700}
    .one{font:bold 12px/1.2 Arial,Helvetica,sans-serif;white-space:nowrap}`;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;";
  const printed = new Promise((resolve) => { frame.onload = () => {
    const w = frame.contentWindow;
    // Uma linha só: a letra diminui até caber. Texto que não cabe nem na menor volta ao tamanho normal e quebra a linha, para nada sumir.
    for (const el of w.document.querySelectorAll(".one")) {
      let px = 12;
      while (el.scrollWidth > el.clientWidth && px > 9) el.style.fontSize = `${px -= 0.5}px`;
      if (el.scrollWidth > el.clientWidth) el.style.cssText = "white-space:normal";
    }
    const done = () => setTimeout(() => { frame.remove(); resolve(); }, 500);
    w.addEventListener("afterprint", done, { once: true });
    setTimeout(done, 60000); // sem afterprint o iframe ficaria na página
    w.focus();
    w.print();
  }; });
  frame.srcdoc = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;color:#000}${receipt}</style></head><body>${body}</body></html>`;
  document.body.appendChild(frame);
  return printed;
}

const _pdvOptHtml = (i) => pdvOptionLines(i.options).map((t) => `<div class="n">${_pdvEsc(t)}</div>`).join("");

// check = via de conferência: sai quando a cozinha marca pronto, para o garçom conferir.
const _pdvTicketInfo = (o) => `Pedido nº ${o.number} · ${o.sector} · ${o.check ? `Pronto ${_pdvTime(o.ready_at)}` : _pdvTime(o.created_at)}`;
const _pdvTicketBy = (o) => (o.origin === "qr" && o.guest ? null : o.check && !o.guest ? `Sem nome · lançado por ${o.by_name || PDV_ORIGIN[o.origin]}` : o.by_name || PDV_ORIGIN[o.origin]);
const _pdvTicketItem = (i) => `${i.qty}x ${i.name}`;

// O mesmo cupom em linhas, para o programa do Windows. s: 0 normal, 1 item, 2 título; c: no centro; n: recuado; hr: traço.
function pdvOrderLines(o) {
  const by = _pdvTicketBy(o);
  const lines = [
    ...(o.check ? [{ t: "CONFERÊNCIA", s: 1, c: true }] : []), { t: o.tab?.label || "", s: 2, c: true }, ...(o.guest ? [{ t: o.guest, s: 2, c: true }] : []), { t: _pdvTicketInfo(o), c: true },
    ...(by ? [{ t: by, c: true }] : []), { hr: true }, ...(o.notes ? [{ t: `OBS.: ${o.notes}`, s: 1 }, { hr: true }] : []),
    ...o.items.filter((i) => !i.cancelled_at).flatMap((i) => [{ t: _pdvTicketItem(i), s: 1 }, ...pdvOptionLines(i.options).map((t) => ({ t, n: true })), ...(i.notes ? [{ t: `>> ${i.notes}`, n: true }] : [])]),
  ];
  while (lines.length < 7) lines.push({ t: "\u00a0" }); // cupom curto: estica uns 2 cm
  return [...lines, { hr: true }];
}

// Via de conferência no menor papel possível: letra pequena, cada item em uma linha com as escolhas do cliente, sem o nome do grupo ("Escolha o sabor").
function pdvPrintCheck(o, missed) {
  const by = _pdvTicketBy(o), one = (t, cls = "") => `<div class="one ${cls}">${_pdvEsc(t)}</div>`;
  return pdvPrint(`<style>body{min-height:30mm;padding:2mm 4mm}hr{margin:3px 0}</style>${missed ? one(`Não saiu em ${missed}`, "c") : ""}${one(["CONFERÊNCIA", o.tab?.label, o.guest].filter(Boolean).join(" · "), "c")}${one(_pdvTicketInfo(o), "c")}${by ? one(by, "c") : ""}<hr>
    ${o.notes ? `${one(`OBS.: ${o.notes}`)}<hr>` : ""}
    ${o.items.filter((i) => !i.cancelled_at).map((i) => one([_pdvTicketItem(i), (i.options || []).map((x) => (x.qty > 1 ? `${x.qty}x ${x.name}` : x.name)).join(", ")].filter(Boolean).join(": ")) + (i.notes ? one(`>> ${i.notes}`, "n") : "")).join("")}`);
}

// missed = impressora da categoria que não respondeu.
function pdvPrintOrder(o, missed) {
  if (o.tab?.neemo) return pdvPrintNeemo(o.tab.neemo);
  if (o.check) return pdvPrintCheck(o, missed);
  const by = _pdvTicketBy(o);
  return pdvPrint(`${missed ? `<div class="c">Não saiu em ${_pdvEsc(missed)}</div>` : ""}<h1>${_pdvEsc(o.tab?.label)}</h1>${o.guest ? `<div class="c big b">${_pdvEsc(o.guest)}</div>` : ""}<div class="c">${_pdvEsc(_pdvTicketInfo(o))}</div>
    ${by ? `<div class="c">${_pdvEsc(by)}</div>` : ""}<hr>${o.notes ? `<div class="big b">OBS.: ${_pdvEsc(o.notes)}</div><hr>` : ""}
    ${o.items.filter((i) => !i.cancelled_at).map((i) => `<div class="big b">${_pdvEsc(_pdvTicketItem(i))}</div>${_pdvOptHtml(i)}${i.notes ? `<div class="n">&gt;&gt; ${_pdvEsc(i.notes)}</div>` : ""}`).join("")}`);
}

const _pdvAddress = (n) => [[n.street, n.house].filter(Boolean).join(", "), n.complement, n.neighborhood, [n.city, n.cep && `CEP ${n.cep}`].filter(Boolean).join(" · ")].filter(Boolean);
const _pdvNeemoPay = (n) => (n.online ? "Pago pelo aplicativo" : n.kind === "delivery" ? "Cobrar na entrega" : n.kind === "pickup" ? "Cobrar na retirada" : "Cobrar do cliente");
const _pdvNeemoChange = (n) => (n.change >= n.total ? "Troco para" : "Troco de"); // menor que o total só pode ser o troco em si
const _pdvNeemoSums = (n) => [["Subtotal", n.subtotal], n.kind === "delivery" || n.fee ? ["Taxa de entrega", n.fee] : null, n.extra ? [n.extraTitle || "Taxa extra", n.extra] : null,
  n.discount ? [`Desconto${n.coupon ? ` (${n.coupon})` : ""}`, -n.discount] : null].filter(Boolean);

// Comanda completa do pedido da Neemo: vai com o entregador ou no balcão.
function pdvPrintNeemo(n) {
  const row = (a, v, cls = "") => `<div class="r ${cls}"><span>${_pdvEsc(a)}</span><span>${_pdvBRL(v)}</span></div>`;
  const div = (t, cls = "") => (t ? `<div class="${cls}">${_pdvEsc(t)}</div>` : "");
  return pdvPrint(`<h1>${_pdvEsc((PDV_NEEMO_KIND[n.kind] || "").toUpperCase())}</h1><h1>Pedido nº ${_pdvEsc(n.number)}</h1><div class="c">Neemo${n.date ? ` · ${_pdvEsc(n.date)}` : ""}</div>
    ${n.scheduled ? div(`AGENDADO: ${n.scheduled}`, "c big") : ""}<hr>
    ${div(n.name, "big")}${div(n.phone && `Tel.: ${n.phone}`)}${div(n.cpf && `CPF na nota: ${n.cpf}`)}
    ${n.kind === "delivery" ? `<hr>${_pdvAddress(n).map((t) => div(t)).join("")}${div(n.reference && `Referência: ${n.reference}`)}` : ""}<hr>
    ${n.items.map((i) => row(`${i.qty}x ${i.name}`, i.total) + _pdvOptHtml(i) + div(i.notes && `>> ${i.notes}`, "n")).join("")}
    ${n.notes ? `<hr>${div(`Observação: ${n.notes}`)}` : ""}<hr>
    ${_pdvNeemoSums(n).map(([l, v]) => row(l, v)).join("")}${row("TOTAL", n.total, "b big")}<hr>
    ${div(_pdvNeemoPay(n), "big")}${div(n.payment)}${n.change ? row(_pdvNeemoChange(n), n.change) : ""}
    <hr><div class="c">Não é documento fiscal</div>`);
}

// split: true = separada, um papel por pessoa (cada impressão termina com o corte); senão, junta em um papel só.
async function pdvPrintBill(d, tab, split = tab.bill_split) {
  const row = (a, v, cls = "") => `<div class="r ${cls}"><span>${_pdvEsc(a)}</span><span>${_pdvBRL(v)}</span></div>`;
  const paper = ({ who, note, orders, sub, discount, service, total, paid, due }) => pdvPrint(`<h1>${_pdvEsc(d.settings.title)}</h1><div class="c">Conferência da conta · ${_pdvEsc(tab.label)}</div>
    ${split == null ? "" : `<div class="c">${pdvBillMode(split)}${note ? ` · ${note}` : ""}</div>`}<div class="c">${_pdvDateTime(new Date())}</div>${who ? `<h1>${_pdvEsc(who)}</h1>` : ""}<hr>
    ${orders.flatMap((o) => o.items).filter((i) => !i.cancelled_at).map((i) => row(`${i.qty}x ${i.name}`, i.line_total) + _pdvOptHtml(i)).join("")}<hr>
    ${row("Consumo", sub)}${discount ? row("Desconto", -discount) : ""}${service ? row(`Taxa de serviço (${Number(tab.service_pct)}%)`, service) : ""}
    ${row("TOTAL", total, "b big")}${paid ? row("Já pago", paid) + row("Falta pagar", due, "b") : ""}
    <hr><div class="c">Não é documento fiscal</div>`);
  const guests = split ? pdvGuests(tab) : [];
  if (!guests.length) return paper({ note: split && "pedidos sem nome", orders: tab.orders, sub: tab.subtotal, discount: tab.discount, service: tab.service, total: tab.total, paid: tab.paid, due: tab.due });
  for (const [n, g] of guests.entries()) {
    const discount = tab.service ? Math.round((tab.discount * 100 * g.subtotal) / tab.subtotal) / 100 : g.subtotal - g.total;
    await paper({ who: g.name || "Sem nome", note: `${n + 1} de ${guests.length}`, orders: tab.orders.filter((o) => pdvGuestKey(o.guest) === g.key),
      sub: g.subtotal, discount, service: tab.service ? g.total - g.subtotal + discount : 0, total: g.total, paid: g.paid, due: g.due });
  }
}

// O cliente chamou o garçom pelo QR code: aviso para a equipe.
const pdvPrintWaiterCall = (table) => pdvPrint(`<h1>${_pdvEsc(table.label)} chamou o garçom</h1><div class="c">${_pdvDateTime(table.call_at)}</div>`);

// O cliente pediu a conta pelo QR code: aviso para a equipe, sem valores, com a conta junta ou separada.
const pdvPrintBillCall = (tab) => pdvPrint(`<h1>${_pdvEsc(tab.label)} pediu a conta</h1>${tab.bill_split == null ? "" : `<h1>${pdvBillMode(tab.bill_split).toUpperCase()}</h1>`}<div class="c">${_pdvDateTime(tab.bill_requested_at)}</div>`);

// Relatório do caixa fechado: o que o sistema registrou contra o que foi informado. s = o caixa; r = cash_report.
function pdvPrintCash(d, s, r) {
  const { rows, ok, short, over, diff } = pdvCashResult(r.methods), one = (v) => `<div class="c">${_pdvEsc(v)}</div>`;
  const row = (a, v, cls = "") => `<div class="r ${cls}"><span>${_pdvEsc(a)}</span><span style="white-space:nowrap">${_pdvEsc(v)}</span></div>`;
  const off = (v) => (v == null ? "Não informado" : v === 0 ? "BATEU" : `${v < 0 ? "FALTOU" : "SOBROU"} ${_pdvBRL(Math.abs(v))}`);
  const kind = (k) => r.moves.filter((m) => m.kind === k).reduce((t, m) => t + Math.round(m.amount * 100), 0) / 100;
  const supply = kind("supply"), out = kind("withdrawal"), cash = r.methods[0]; // dinheiro vem sempre primeiro
  const total = (k) => rows.reduce((t, m) => t + Math.round((m[k] || 0) * 100), 0) / 100;
  return pdvPrint(`<h1>${_pdvEsc(d.settings.title)}</h1><h1>FECHAMENTO DO CAIXA</h1>${one(s.business_date.split("-").reverse().join("/"))}
    ${one(`Aberto ${_pdvTime(s.opened_at)} · ${r.opened_by || "Sem nome"}`)}${one(`Fechado ${_pdvTime(s.closed_at)} · ${r.closed_by || "Sem nome"}`)}<hr>
    ${rows.map((m) => `<div class="big b">${_pdvEsc(m.label)}</div>${row("Sistema", _pdvBRL(m.expected))}${row("Informado", m.counted == null ? "-" : _pdvBRL(m.counted))}${row("Resultado", off(m.off), "b")}<hr>`).join("")}
    ${row("Total sistema", _pdvBRL(total("expected")))}${row("Total informado", _pdvBRL(total("counted")))}<hr>
    ${cash && (r.opening || r.moves.length) ? `<div class="b">Dinheiro no sistema</div>${row("Abertura", _pdvBRL(r.opening))}${row("Vendas", _pdvBRL(Math.round((cash.expected - r.opening - supply + out) * 100) / 100))}${supply ? row("Suprimentos", `+ ${_pdvBRL(supply)}`) : ""}${out ? row("Sangrias", `- ${_pdvBRL(out)}`) : ""}<hr>` : ""}
    ${!short && !over ? "" : `${row("Total que faltou", _pdvBRL(short))}${row("Total que sobrou", _pdvBRL(over))}`}
    <div class="c b" style="margin:8px 0;padding:8px 4px;border:3px solid #000;font-size:24px;line-height:1.25">${ok ? "CAIXA BATEU" : "CAIXA QUEBROU"}${ok && !over ? "" : `<div style="font-size:18px">${!ok && diff >= 0 ? `Diferença final ${diff ? "+ " : ""}${_pdvBRL(diff)}` : off(diff)}</div>`}</div>`);
}

// inverted: código branco sobre fundo preto.
function pdvQrSvg(text, inverted) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  return inverted ? svg.replace(/fill="(white|black)"/g, (_, c) => `fill="${c === "white" ? PDV_BLACK : "white"}"`) : svg;
}

// QR codes em arquivo PDF: A4 com 12 placas de 62 x 71,5 mm (QR de 5 cm), encostadas para cortar uma vez só. Não usa window.print: na janela de impressão
// automática tudo iria para a térmica.
async function pdvQrPdf(d, tables) {
  const mm = 72 / 25.4, W = 210 * mm, H = 297 * mm, cw = 62 * mm, ch = 71.5 * mm, side = 50 * mm;
  const { name, slug, logo } = _pdvBrand(d), dark = d.settings.qr_dark, art = !logo && PDV_LOGOS[slug];
  // Logo enviado: JPEG com fundo preto, então só entra na placa preta (na branca sai o nome).
  let jpg = null;
  if (logo && dark) {
    try {
      const res = await fetch(_pdvPhoto(logo));
      if (!res.ok) throw new Error(res.status);
      const blob = await res.blob(), img = await createImageBitmap(blob);
      jpg = { w: img.width, h: img.height, data: Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join("") };
    } catch { window.showToast?.("Não foi possível baixar o logo. Confira a internet e tente de novo.", { tone: "crit" }); return; }
  }
  const ctx = document.createElement("canvas").getContext("2d");
  const rgb = (hex) => [1, 3, 5].map((k) => (parseInt(hex.slice(k, k + 2), 16) / 255).toFixed(3)).join(" ");
  const ink = dark ? "1 g\n" : `${rgb(PDV_BLACK)} rg\n`;
  // Helvetica do PDF só tem os caracteres do Windows-1252.
  const latin = (t) => String(t ?? "").normalize("NFC").replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/gu, "?");
  // align: 0 = x é a esquerda, 0.5 = o centro, 1 = a direita.
  const text = (raw, x, y, size, bold, align, max) => {
    const t = latin(raw);
    ctx.font = `${bold ? "bold " : ""}100px Helvetica, Arial, sans-serif`;
    const w = ctx.measureText(t).width / 100, fit = Math.min(size, max / (w || 1));
    return `BT /${bold ? "F2" : "F1"} ${fit.toFixed(2)} Tf ${(x - w * fit * align).toFixed(2)} ${y.toFixed(2)} Td (${t.replace(/[\\()]/g, "\\$&")}) Tj ET\n`;
  };
  // Marca à esquerda, na linha do nome da mesa (faixa de 3,2 a 8,2 mm do topo).
  const mark = (x, top) => {
    if (art) {
      const k = (26 * mm) / art.w; // o vetor usa y para baixo; o PDF, para cima
      return `q ${k.toFixed(4)} 0 0 ${(-k).toFixed(4)} ${x.toFixed(2)} ${(top - 5.7 * mm + (art.h * k) / 2).toFixed(2)} cm\n`
        + art.paths.map(([fill, p]) => (fill ? `${rgb(fill)} rg\n` : ink) + p.replace(/([MLC])([^MLCZ]*)/g, (_, op, n) => `${n.trim()} ${{ M: "m", L: "l", C: "c" }[op]}\n`).replace(/Z/g, "h\n") + "f\n").join("") + "Q\n";
    }
    if (jpg) {
      const k = Math.min((27 * mm) / jpg.w, (6.5 * mm) / jpg.h), w = jpg.w * k, h = jpg.h * k;
      return `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${(top - 5.7 * mm - h / 2).toFixed(2)} cm /Logo Do Q\n`;
    }
    return text(name, x, top - 7.3 * mm, 13, true, 0, 27 * mm);
  };
  // Frase em duas linhas parecidas.
  const words = pdvQrText(d).split(" "), wide = (a) => Math.abs(a.join(" ").length - words.join(" ").length / 2);
  let cut = 1;
  for (let i = 2; i < words.length; i++) if (wide(words.slice(0, i)) < wide(words.slice(0, cut))) cut = i;
  const lines = [words.slice(0, cut).join(" "), words.slice(cut).join(" ")];
  const pages = [];
  tables.forEach((t, n) => {
    const k = n % 12, x = (W - 3 * cw) / 2 + (k % 3) * cw, top = H - (H - 4 * ch) / 2 - Math.floor(k / 3) * ch, cx = x + cw / 2;
    const qr = qrcode(0, "M");
    qr.addData(pdvTableLink(t));
    qr.make();
    const count = qr.getModuleCount(), m = side / count, qx = cx - side / 2, qy = top - 11.2 * mm;
    const box = `${x.toFixed(2)} ${(top - ch).toFixed(2)} ${cw.toFixed(2)} ${ch.toFixed(2)} re`;
    let out = (dark ? `${rgb(PDV_BLACK)} rg ${box} f\n` : "") + `0.6 G 0.4 w [3 3] 0 d ${box} S\n`; // tracejado = linha de corte
    out += ink;
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) out += `${(qx + c * m).toFixed(3)} ${(qy - (r + 1) * m).toFixed(3)} ${(m + 0.02).toFixed(3)} ${(m + 0.02).toFixed(3)} re\n`;
    }
    out += "f\n" + text(t.label, qx + side, top - 7.4 * mm, 14, true, 1, 21 * mm) + lines.map((l, i) => text(l, cx, top - (66.1 + i * 3.1) * mm, 8, false, 0.5, side)).join("") + mark(qx, top);
    if (k === 0) pages.push("");
    pages[pages.length - 1] += out;
  });
  const font = (f) => `<</Type/Font/Subtype/Type1/BaseFont/${f}/Encoding/WinAnsiEncoding>>`;
  const first = jpg ? 6 : 5; // número do objeto da primeira página
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${first + i * 2} 0 R`).join(" ")}]>>`, font("Helvetica"), font("Helvetica-Bold")];
  if (jpg) objs.push(`<</Type/XObject/Subtype/Image/Width ${jpg.w}/Height ${jpg.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.data.length}>>\nstream\n${jpg.data}\nendstream`);
  pages.forEach((c, i) => objs.push(
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W.toFixed(2)} ${H.toFixed(2)}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>${jpg ? "/XObject<</Logo 5 0 R>>" : ""}>>/Contents ${first + 1 + i * 2} 0 R>>`,
    `<</Length ${c.length}>>\nstream\n${c}\nendstream`));
  let pdf = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const pos = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  const file = tables.length === 1 ? `QR code - ${tables[0].label.replace(/[\\/:*?"<>|]/g, "-")}.pdf` : "QR codes das mesas.pdf";
  _pdvDownload(new Blob([Uint8Array.from(pdf, (c) => c.charCodeAt(0))], { type: "application/pdf" }), file);
}

// =====================================================================
// Peças comuns
// =====================================================================
const PDV_LATE = 20, PDV_SLOW = 12; // minutos na cozinha: vermelho e amarelo
const PDV_D = {
  up: "M12 20V5M5 12L12 5L19 12", fall: "M12 4V19M5 12L12 19L19 12", chart: "M4 20V11M10 20V5M16 20V13M3 20H21", abc: "M3 4V20H21M3 20C6 9 11 5 21 4", grow: "M3 17L9 11L13 15L21 6M15 6H21V12", join: "M9 7a5 5 0 1 0 .01 0M15 7a5 5 0 1 0 .01 0", ban: "M12 3a9 9 0 1 0 .01 0M6 6L18 18", cal: "M4 6H20V20H4ZM4 10H20M8 3V7M16 3V7", pan: "M4 11H16V14a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5ZM16 12H21M8 4V7M12 4V7", list: "M4 6H20M4 12H14M4 18H10", down: "M5 12H19", full: "M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15",
  plus: "M12 5V19M5 12H19", minus: "M5 12H19", x: "M6 6L18 18M18 6L6 18", check: "M5 12L10 17L19 7", back: "M15 5L8 12L15 19", go: "M9 6L15 12L9 18",
  print: "M7 9V3H17V9M7 18H4V9H20V18H17M7 14H17V21H7Z", move: "M4 8H18L14 4M20 16H6L10 20", pct: "M6 18L18 6M7.5 5.5a2 2 0 1 0 .01 0M16.5 14.5a2 2 0 1 0 .01 0",
  call: "M6 16V11a6 6 0 0 1 12 0V16L19.5 18H4.5ZM10 21H14", bill: "M6 3H18V21L15 19L12 21L9 19L6 21ZM9 8H15M9 12H15", clock: "M12 7V12L15 14M12 3a9 9 0 1 0 .01 0",
  download: "M12 4V15M7 11L12 16L17 11M5 20H19", upload: "M12 16V4M7 9L12 4L17 9M5 20H19", link: "M10 14a4 4 0 0 0 6 0L19 11a4 4 0 0 0-6-6L12 6M14 10a4 4 0 0 0-6 0L5 13a4 4 0 0 0 6 6L12 18",
  out: "M14 4H5V20H14M10 12H21M17 8L21 12L17 16", table: "M3 9H21M5 9V20M19 9V20M7 5H17", people: "M12 11a4 4 0 1 0-.01 0M4 21a8 7 0 0 1 16 0", fire: "M12 3C13 8 18 9 18 14.5A6 6 0 0 1 6 14.5C6 12 7.5 11 8.5 9C9.5 11 10.5 11 11 11C11 8 11 6 12 3Z", brand: "M4 4H13L21 12L12 21L4 13ZM8.5 8.5H8.51", pc: "M3 4H21V16H3ZM8 20H16M12 16V20",
  pix: "M12 3L21 12L12 21L3 12ZM8 12L12 8L16 12L12 16Z", card: "M3 6H21V18H3ZM3 10H21M6 15H10", cash: "M3 6H21V18H3ZM12 9.5a2.5 2.5 0 1 0 .01 0", food: "M7 3V9a2.5 2.5 0 0 0 5 0V3M9.5 11.5V21M17 3C15 5 15 10 17 12V21",
};
const PdvIc = ({ d, size = 18, w = 1.8 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flex: "none", fill: "none", stroke: "currentColor", strokeWidth: w, strokeLinecap: "round", strokeLinejoin: "round" }}><path d={PDV_D[d]} /></svg>
);

// Mesma janela no desktop (Modal) e no celular (BottomSheet), nas cores do salão.
function PdvDialog({ mobile, title, subtitle, onClose, footer, width, children }) {
  return <div className="pdv-dark" style={{ display: "contents" }}>{mobile
    ? <BottomSheet title={title} subtitle={subtitle} onClose={onClose} footer={footer && <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>{footer}</div>}>{children}</BottomSheet>
    : <Modal title={title} subtitle={subtitle} onClose={onClose} width={width} footer={footer}>{children}</Modal>}</div>;
}

// Janela com campos e um botão que fecha quando dá certo (onSubmit devolve algo verdadeiro).
function PdvForm({ mobile, title, subtitle, onClose, label, back = "Cancelar", onSubmit, disabled, width = 440, danger, children }) {
  return (
    <PdvDialog mobile={mobile} title={title} subtitle={subtitle} onClose={onClose} width={width} footer={<>
      <button className="btn" onClick={onClose} style={{ height: 44 }}>{back}</button>
      <CkBusyButton variant={danger ? "danger" : "primary"} disabled={disabled} style={{ height: 44 }}
        onClick={async () => { if (await onSubmit()) onClose(); }}>{label}</CkBusyButton>
    </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>{children}</div>
    </PdvDialog>
  );
}

// Portal: precisa ficar por cima da Tela da cozinha, que também está no body.
function PdvUpdate({ update, later }) {
  return ReactDOM.createPortal(
    <div data-pdv-update="" style={{ display: "contents" }}>
      <PdvDialog title="Atualização do PDV" subtitle="Saiu uma versão nova." onClose={later} width={440} footer={<>
        <button type="button" className="btn" onClick={later} style={{ height: 48 }}>Depois</button>
        <CkBusyButton variant="primary" busyLabel="Atualizando…" onClick={update} style={{ height: 48, padding: "0 22px" }}>Atualizar agora</CkBusyButton>
      </>}>
        <div style={{ fontSize: 15, lineHeight: 1.45 }}>O PDV fecha e abre de novo em alguns segundos. As contas e os pedidos continuam salvos.</div>
      </PdvDialog>
    </div>, document.body);
}

// Tela inteira por cima do sistema (lançar pedido; conta e pagamento no celular).
// Portal: a página tem transform, que prenderia o position: fixed dentro dela.
function PdvFull({ label, children }) {
  return ReactDOM.createPortal(
    <div role="dialog" aria-modal="true" aria-label={label} className="pdv-dark" style={{ position: "fixed", inset: 0, zIndex: 200, backgroundColor: "var(--bg-0)", color: "var(--fg-1)", display: "flex", flexDirection: "column", paddingTop: "env(safe-area-inset-top)", animation: "fadeUp 160ms ease both" }}>{children}</div>,
    document.body);
}

const PdvIconBtn = ({ d, label, onClick, style }) => (
  <button type="button" className="btn" data-variant="ghost" aria-label={label} title={label} onClick={onClick} style={{ width: 44, height: 44, padding: 0, justifyContent: "center", flex: "none", ...style }}><PdvIc d={d} size={19} w={2} /></button>
);

// Moldura da conta e do pagamento: painel ao lado (desktop) ou tela inteira (celular).
function PdvFrame({ mobile, title, sub, onBack, onClose, footer, children }) {
  const body = (
    <>
      <div style={{ flex: "none", display: "flex", alignItems: "center", gap: 6, padding: mobile ? "8px 8px" : onBack ? "14px 14px 10px 8px" : "16px 14px 12px 22px", borderBottom: mobile ? "1px solid var(--line)" : 0 }}>
        {(mobile || onBack) && <PdvIconBtn d="back" label="Voltar" onClick={onBack || onClose} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.2, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{title}</h2>
          {sub && <div className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{sub}</div>}
        </div>
        {!mobile && !onBack && <PdvIconBtn d="x" label="Fechar painel" onClick={onClose} />}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: mobile ? 14 : "4px 22px 18px", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", alignContent: "start", gap: 14 }}>{children}</div>
      {footer && <div style={{ flex: "none", padding: mobile ? "12px 14px calc(14px + env(safe-area-inset-bottom))" : "14px 22px 20px", background: "var(--bg-1)", borderTop: "1px solid var(--line)", display: "grid", gap: 12 }}>{footer}</div>}
    </>
  );
  return mobile ? <PdvFull label={title}>{body}</PdvFull>
    : <aside aria-label={title} className="pdv-dark" style={{ width: 400, flex: "none", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--bg-1)", borderLeft: "1px solid var(--line)" }}>{body}</aside>;
}

function PdvEmpty({ title, children }) {
  return (
    <div style={{ padding: "36px 20px", textAlign: "center", border: "1px dashed var(--line-strong)", borderRadius: 16, color: "var(--fg-2)", fontSize: 14 }}>
      <div style={{ fontSize: 17, fontWeight: 600, color: "var(--fg-0)", marginBottom: 6 }}>{title}</div>
      {children}
    </div>
  );
}

// Tempos médios da cozinha: hoje (caixa aberto) e geral (últimos 30 dias).
const _pdvAvgTime = (s) => {
  if (s == null) return "–";
  const two = (n) => String(n).padStart(2, "0"), m = Math.floor(s / 60);
  return m < 100 ? `${m}:${two(s % 60)} min` : `${Math.floor(m / 60)}h${two(m % 60)}`;
};
function PdvTimes({ d, big }) {
  const W = PDV_WOOD;
  return (
    <div className="tnum" style={{ flex: "none", display: "grid", gridTemplateColumns: "1fr 1fr", gap: big ? 14 : 8 }}>
      {[["prep", "Preparo hoje", "Do início do preparo até ficar pronto"], ["wait", "Espera hoje", "Do pedido feito até ficar pronto"]].map(([k, l, hint]) => (
        <div key={k} title={`${hint}. Geral: média dos últimos 30 dias.`} style={{ padding: big ? "20px 24px" : "10px 13px", borderRadius: big ? 22 : 16, background: W.box, fontSize: big ? 18 : 13.5, color: W.dim }}>
          <span style={{ display: "block" }}>{l}</span><b style={{ display: "block", fontSize: big ? "clamp(34px, 4.4vw, 64px)" : 24, fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1.2, color: W.ink }}>{_pdvAvgTime(d.times.today[k])}</b><span>Geral: {_pdvAvgTime(d.times.all[k])}</span>
        </div>
      ))}
    </div>
  );
}

// Momento calmo (caixa fechado, cozinha sem pedido). fill = ocupa toda a área; times = mostra os tempos médios.
function PdvCalm({ d, title, fill, mobile, times, children }) {
  return (
    <div style={{ flex: fill ? 1 : undefined, minHeight: 0, minWidth: 0, display: "grid", alignContent: "center", gap: fill ? 30 : 20, padding: mobile ? "22px 18px" : fill ? "24px 5vw" : "30px 34px", borderRadius: 24, background: PDV_WOOD.bar, color: PDV_WOOD.ink }}>
      <div style={{ fontSize: fill ? 20 : 16, lineHeight: 1.4 }}><b style={{ display: "block", marginBottom: 6, fontSize: fill ? "clamp(30px, 4vw, 60px)" : mobile ? 28 : 36, fontWeight: 800, letterSpacing: "-0.045em", lineHeight: 1.05 }}>{title}</b>{children}</div>
      {times && <PdvTimes d={d} big={fill} />}
    </div>
  );
}

const PdvH2 = ({ children, style }) => <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)", ...style }}>{children}</h2>;
// Passa na frente: prioridade dada à mão ou categoria com prioridade.
const _pdvAhead = (o) => !!(o.priority_at || o.fast);

const _pdvCard = { background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 16, minWidth: 0 };

function PdvOptionText({ options, style }) {
  const lines = pdvOptionLines(options);
  return lines.length > 0 && <span style={{ display: "block", fontSize: 13, color: "var(--fg-3)", ...style }}>{lines.map((t) => <span key={t} style={{ display: "block" }}>{t}</span>)}</span>;
}

const _pdvRow = { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, fontSize: 14 };
function PdvLine({ label, value, strong, big }) {
  return (
    <div style={{ ..._pdvRow, color: strong ? "var(--fg-0)" : "var(--fg-2)", fontWeight: strong ? 600 : 400 }}>
      <span>{label}</span><span className="tnum" style={big ? { fontSize: 26, letterSpacing: "-0.03em", lineHeight: 1.2 } : undefined}>{value}</span>
    </div>
  );
}

const _pdvStep = { width: 44, height: 44, padding: 0, border: 0, background: "transparent", color: "var(--fg-0)", display: "grid", placeItems: "center", cursor: "pointer" };
function PdvStepper({ name, qty, onLess, onMore, moreOff }) {
  return (
    <span style={{ flex: "none", display: "inline-flex", alignItems: "center", border: "1px solid var(--line-strong)", borderRadius: 10, background: "var(--bg-1)" }}>
      <button type="button" aria-label={`Diminuir ${name}`} onClick={onLess} style={_pdvStep}><PdvIc d="minus" size={15} w={2} /></button>
      <b className="tnum" style={{ minWidth: 20, textAlign: "center", color: "var(--fg-0)" }}>{qty}</b>
      <button type="button" aria-label={`Aumentar ${name}`} disabled={moreOff} onClick={onMore} style={{ ..._pdvStep, opacity: moreOff ? 0.35 : 1 }}><PdvIc d="plus" size={15} w={2} /></button>
    </span>
  );
}

// Chave liga/desliga com trava de duplo clique e aviso de carregando.
// stack ("left" | "right"): "Carregando…" embaixo da chave, sem empurrar o que está em volta. gold: chave de prioridade.
function PdvSwitch({ on, label, text, tone, stack, gold, onToggle }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run = async () => { if (lock.current) return; lock.current = true; setBusy(true); try { await onToggle(); } finally { lock.current = false; setBusy(false); } };
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} aria-busy={busy} onClick={run} style={{ flex: "none", display: "inline-flex", alignItems: "center", position: "relative", gap: 8, minHeight: 44, padding: 0, border: 0, background: "transparent", fontFamily: "inherit", cursor: "pointer", fontSize: 13, fontWeight: 500, color: tone || "var(--fg-2)" }}>
      {(busy || text) && <span style={stack ? { position: "absolute", bottom: -8, [stack]: 0, fontSize: 11.5, lineHeight: 1.3 } : undefined}>{busy ? "Carregando…" : text}</span>}
      <span style={{ position: "relative", width: 48, height: 28, borderRadius: 14, background: on ? (gold ? "var(--accent-bright)" : "var(--ok)") : "var(--line-strong)", opacity: busy ? 0.6 : 1 }}>
        <span style={{ position: "absolute", top: 3, left: on ? 23 : 3, width: 22, height: 22, borderRadius: "50%", background: on && gold ? "var(--accent-fg)" : "#fff" }} />
      </span>
    </button>
  );
}

function PdvSearch({ value, onChange, height = 44, style }) {
  return (
    <label style={{ position: "relative", display: "flex", alignItems: "center", minWidth: 0, ...style }}>
      <span style={{ position: "absolute", left: 13, display: "grid", color: "var(--fg-3)", pointerEvents: "none" }}><I.Search size={16} style={{ color: "inherit" }} /></span>
      <input type="search" aria-label="Buscar item" placeholder="Buscar item" value={value} onChange={(e) => onChange(e.target.value)}
        style={{ width: "100%", height, padding: "0 12px 0 39px", borderRadius: 12, border: "1px solid var(--line)", background: "var(--bg-1)", color: "var(--fg-0)", fontFamily: "inherit", fontSize: 15 }} />
    </label>
  );
}

function PdvOpenCash({ d, mobile }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [name, setName] = useState(""); // o login é da loja: quem abriu é digitado
  const amount = value.trim() === "" ? 0 : pdvMoney(value);
  const waiting = d.open.length; // pedidos do QR code entram mesmo com o caixa fechado
  return (
    <>
      <PdvCalm mobile={mobile} title={waiting ? "Abra o caixa: já tem pedido" : "O caixa está fechado"}>
        <div style={{ marginBottom: 18 }}>{waiting ? `${waiting === 1 ? "1 mesa já pediu" : `${waiting} mesas já pediram`} pelo QR code. Abra o caixa para atender e receber.` : "Abra o caixa para liberar as mesas e os garçons. O QR code das mesas recebe pedidos mesmo assim."}</div>
        <button className="btn" onClick={() => setOpen(true)} style={{ height: 54, padding: "0 26px", border: 0, borderRadius: 16, background: PDV_WOOD.gold, color: PDV_WOOD.onGold, fontSize: 17, fontWeight: 700 }}>Abrir caixa</button>
      </PdvCalm>
      {open && (
        <PdvForm mobile={mobile} title="Abrir caixa" label="Abrir caixa" disabled={amount == null || !name.trim()} onClose={() => setOpen(false)}
          onSubmit={() => d.run("open_cash", { amount, name: name.trim() }, "Caixa aberto")}>
          <FormRow label="Responsável pela abertura" hint="Nome de quem está abrindo o caixa hoje.">
            <input className="input" autoFocus autoComplete="off" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Ana" style={{ height: 48, fontSize: 18 }} />
          </FormRow>
          <FormRow label="Dinheiro na gaveta (R$)" hint="Troco inicial. Deixe vazio se não houver.">
            <input className="input" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" style={{ height: 48, fontSize: 18 }} />
          </FormRow>
        </PdvForm>
      )}
    </>
  );
}

// =====================================================================
// Mesas
// =====================================================================
// Salão visto de cima: a mesa acende quando abre e mostra os pratos pedidos. Cores fixas (não seguem
// o tema claro/escuro), da paleta culinária do manual do Nippon.
// Valores em styles.css (--pw-*): madeira no programa do Windows, tema do sistema no navegador.
const PDV_WOOD = { bar: "var(--pw-bar)", floor: "var(--pw-floor)", line: "var(--pw-line)", ink: "var(--pw-ink)", dim: "var(--pw-dim)", box: "var(--pw-box)", table: "var(--pw-table)", edge: "var(--pw-edge)", lit: "var(--pw-lit)", gold: "var(--pw-gold)", onGold: "var(--pw-gold-fg)" };
const PDV_FLAG = {
  call:  { label: "Chamando", d: "call", bg: "#dd0c15", fg: "#ffffff", hot: true },
  bill:  { label: "Pediu a conta", d: "bill", bg: "#ffdb70", fg: "#1d1d1b", hot: true },
  ready: { label: "Prato pronto", d: "check", bg: "#a5c715", fg: "#1d1d1b", hot: true },
  late:  { label: "Atrasado", d: "clock", bg: "#f4951b", fg: "#1d1d1b", hot: true },
  make:  { label: "Em produção", d: "pan", bg: "#f7d9c4", fg: "#5e2410" },
  queue: { label: "Na fila", d: "list", bg: "var(--pw-cream)", fg: "#1d1d1b" },
};
const PDV_HOT = ["call", "bill", "ready", "late"];
// "Mesa 12" → número grande; outros nomes ("Varanda 3") mantêm a palavra em cima.
const _pdvShort = (label) => { const m = /^(.*?)\s*(\d+)$/.exec(label); return m ? { word: /^mesa$/i.test(m[1]) ? "" : m[1], num: m[2] } : { word: label, num: "" }; };

// Situação da mesa: o aviso mais urgente, desde quando, e o lugar na fila da cozinha (contando os que estão em produção).
function _pdvTableState(tab, callAt, places) {
  const orders = tab?.orders || [], of = (s) => orders.filter((o) => o.status === s);
  const waiting = [...of("new"), ...of("preparing")], late = waiting.filter((o) => _pdvMin(o.created_at) >= PDV_LATE).sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
  // Na mesa o pedido termina em pronto; só a retirada (cardápio digital) e a Neemo ainda têm saída para marcar.
  const ready = (tab?.online || tab?.neemo) && of("ready").sort((a, b) => (a.ready_at || "").localeCompare(b.ready_at || ""))[0];
  const place = Math.min(...of("new").map((o) => places[o.id] || Infinity)); // Infinity = nada na fila
  const key = callAt ? "call" : tab?.bill_requested_at ? "bill" : ready ? "ready" : late ? "late" : of("preparing").length ? "make" : waiting.length ? "queue" : null;
  const f = PDV_FLAG[key], since = { call: callAt, bill: tab?.bill_requested_at, ready: ready?.ready_at, late: late?.created_at }[key];
  return { key, ...f, name: key === "queue" && place < Infinity ? `${place}º na fila` : f?.label, since, ready, place: place < Infinity ? place : null };
}

const _pdvChair = (on, s) => <span key={s[0]} aria-hidden="true" style={{ position: "absolute", borderRadius: 9, background: on ? "var(--pw-lit-chair)" : "var(--pw-chair)", ...s[1] }} />;
const _pdvChairs = (on) => [["t", { left: "30%", right: "30%", top: -12, height: 9 }], ["b", { left: "30%", right: "30%", bottom: -12, height: 9 }], ["l", { top: "30%", bottom: "30%", left: -12, width: 9 }], ["r", { top: "30%", bottom: "30%", right: -12, width: 9 }]].map((s) => _pdvChair(on, s));

function PdvTable({ d, title, tab, st, round, selected, mobile, onClick }) {
  const { word, num } = _pdvShort(title), size = mobile ? 88 : 112, plate = mobile ? 32 : 43;
  const photos = tab ? [...new Set([...tab.orders].reverse().flatMap((o) => o.items).filter((i) => !i.cancelled_at).map((i) => d.photoOf[i.item_id]).filter(Boolean))].slice(0, 3) : [];
  const count = tab ? tab.orders.flatMap((o) => o.items).filter((i) => !i.cancelled_at).length : 0;
  const W = PDV_WOOD, tag = { position: "absolute", top: -12, display: "grid", placeItems: "center", borderRadius: 12, fontWeight: 800, letterSpacing: "-0.03em", color: "var(--pw-tag-fg)" };
  const status = st.key ? st.name : tab ? _pdvBRL(tab.total) : "livre";
  return (
    <div style={{ display: "grid", justifyItems: "center", alignContent: "start", gap: 19, padding: "15px 0 0", minWidth: 0 }}>
      <button type="button" className="pdv-table" onClick={onClick} aria-pressed={!!selected} aria-label={`${title}: ${st.key ? `${st.name}${tab ? `, ${_pdvBRL(tab.total)}` : ""}` : status}`} style={{
        position: "relative", width: size, height: size, padding: 0, border: 0, borderRadius: round ? "50%" : mobile ? 19 : 22, fontFamily: "inherit", cursor: "pointer",
        background: tab ? W.lit : W.table, color: tab ? "var(--pw-lit-fg)" : "var(--pw-table-fg)",
        boxShadow: selected ? "0 0 0 4px var(--pw-sel), 0 0 60px var(--pw-glow-sel)" : st.hot ? `0 0 0 4px ${st.bg}, 0 0 64px ${st.bg}66` : tab ? "0 0 58px var(--pw-glow)" : `inset 0 0 0 2px ${W.edge}`,
      }}>
        {!round && _pdvChairs(!!tab)}
        {tab ? (
          <>
            <span aria-hidden="true" style={{ position: "absolute", inset: 0, display: "flex", flexWrap: "wrap", alignItems: "center", alignContent: "center", justifyContent: "center", gap: mobile ? 4 : 5, padding: photos.length > 2 && !round ? "14px 6px 2px" : 8 }}>
              {photos.map((p) => <PdvImg key={p} path={p} name="" style={{ width: round ? size * 0.66 : plate, height: round ? size * 0.66 : plate, borderRadius: "50%", border: "3px solid #fff", ...(round && p !== photos[0] ? { display: "none" } : {}) }} />)}
              {!photos.length && <span style={{ fontSize: mobile ? 12.5 : 14, fontWeight: 700, lineHeight: 1.2, textAlign: "center" }}>{count ? `${count} ${count === 1 ? "item" : "itens"}` : <>Aguardando<br />pedido</>}</span>}
            </span>
            <span className="tnum" style={{ ...tag, ...(round ? { left: "50%", transform: "translateX(-50%)", width: "max-content", maxWidth: size + 34, height: 32, padding: "0 12px", fontSize: 14.5 } : { left: -10, minWidth: mobile ? 34 : 40, height: mobile ? 34 : 40, padding: "0 8px", fontSize: num ? (mobile ? 17 : 20) : 13 }), background: "var(--pw-tag)" }}>
              <span style={{ maxWidth: size + 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tab.neemo ? _pdvShortNeemo(tab) : round ? title : num || word}</span>
            </span>
            {st.place && st.key !== "queue" && <span className="tnum" title={`Outro pedido desta mesa está em ${st.place}º na fila`} style={{ ...tag, right: -12, minWidth: 36, height: 34, padding: "0 7px", fontSize: 15, background: "var(--pw-place)" }}>{st.place}º</span>}
          </>
        ) : <span className="tnum" style={{ fontSize: num ? (mobile ? 34 : 44) : 15, fontWeight: 700, letterSpacing: num ? "-0.05em" : 0, lineHeight: 1, overflowWrap: "anywhere", padding: 6, display: "block" }}>{word && num && <span style={{ display: "block", fontSize: 12, letterSpacing: 0, marginBottom: 3 }}>{word}</span>}{num || word}</span>}
      </button>
      <div className="tnum" style={{ minHeight: 44, textAlign: "center", lineHeight: 1.3, color: W.ink, maxWidth: "100%" }}>
        {st.key ? <span className={st.key === "call" ? "pdv-pulse" : undefined} style={{ display: "inline-flex", alignItems: "center", gap: mobile ? 4 : 6, height: 26, padding: mobile ? "0 7px" : "0 10px", borderRadius: 9, background: st.bg, color: st.fg, fontSize: mobile ? 12.5 : 13.5, fontWeight: 700, whiteSpace: "nowrap" }}><PdvIc d={st.d} size={14} w={2.2} />{st.name}</span>
          : tab && <span style={{ display: "block", fontSize: mobile ? 14.5 : 16, fontWeight: 700 }}>{count ? _pdvBRL(tab.total) : "Sem pedido"}</span>}
        {tab && <span style={{ display: "block", fontSize: mobile ? 12 : 13, color: W.dim, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{st.key ? `${_pdvBRL(tab.total)} · ${_pdvAgo(tab.opened_at)}` : `${_pdvAgo(tab.opened_at)}${tab.opened_by_name ? ` · ${tab.opened_by_name}` : ""}`}</span>}
      </div>
    </div>
  );
}

// Quanto ampliar as mesas para o salão preencher a tela sem precisar rolar (1 = tamanho normal).
function usePdvFit(count) {
  const ref = useRef(null);
  const [fit, setFit] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const calc = () => {
      const w = el.clientWidth - 56, h = el.clientHeight - 36;
      let k = 1.8;
      while (k > 1 && Math.ceil(count / Math.max(1, Math.floor((w / k + 12) / 178))) * 206 * k > h) k -= 0.05;
      setFit(Math.max(1, +k.toFixed(2)));
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [count, ref.current]);
  return [ref, fit];
}

// onOpen(id, pagar): abre a conta; com pagar = true já no pagamento.
function PdvFloor({ d, mobile, selected, onOpen, panel }) {
  const [free, setFree] = useState(null);   // mesa livre tocada
  const [loose, setLoose] = useState(false);
  const [name, setName] = useState("");
  const [room, fit] = usePdvFit(d.tables.length + d.loose.length);
  const W = PDV_WOOD;
  const stage = { background: `repeating-linear-gradient(90deg, var(--pw-stage) 0 ${mobile ? 78 : 118}px, var(--pw-seam) ${mobile ? 78 : 118}px ${mobile ? 80 : 120}px)` };
  if (!d.cash) return <div style={{ ...stage, flex: 1, overflowY: "auto", padding: mobile ? 16 : 40 }}><div style={{ maxWidth: 960, margin: "0 auto" }}><PdvOpenCash d={d} mobile={mobile} /></div></div>;

  const openTab = async (payload) => {
    const id = await d.run("open_tab", payload);
    if (id) onOpen(id);
    return id;
  };
  const openTable = (t) => (t.tab ? onOpen(t.tab.id) : setFree(t));
  const sectors = [...new Set(d.kitchen.map((o) => o.sector))].sort();
  const places = pdvPlaces(d.kitchen);
  const spots = [...d.tables.map((t) => ({ id: t.id, label: t.label, tab: t.tab, table: t, st: _pdvTableState(t.tab, t.call_at, places) })), ...d.loose.map((t) => ({ id: t.id, label: t.label, tab: t, round: true, st: _pdvTableState(t, null, places) }))];
  const hot = spots.filter((x) => x.st.hot).sort((a, b) => PDV_HOT.indexOf(a.st.key) - PDV_HOT.indexOf(b.st.key) || (a.st.since || "").localeCompare(b.st.since || ""));
  const busy = d.tables.filter((t) => t.tab).length, open = busy + d.loose.length;
  const received = d.tabs.flatMap((t) => t.payments).filter((p) => !p.voided_at).reduce((s, p) => s + Number(p.amount), 0);
  const head = open ? `${open} ${open === 1 ? "conta aberta" : "contas abertas"}` : "Nenhuma conta aberta";
  const sub = hot.length ? `${hot.length} esperando por você` : open ? "Tudo em dia no salão" : "Toque em uma mesa para abrir.";
  const newTab = () => { setName(""); setLoose(true); };

  const title = <div style={{ padding: mobile ? "18px 20px 14px" : "24px 26px 16px" }}><h2 style={{ margin: 0, fontSize: mobile ? 30 : "clamp(27px, 1.8vw, 34px)", fontWeight: 800, letterSpacing: "-0.045em", lineHeight: 1.05 }}>{head}</h2><p style={{ margin: "5px 0 0", fontSize: 16, color: W.dim }}>{sub}</p></div>;
  const alerts = hot.map((x) => (
    <div key={x.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 10px 9px 13px", borderRadius: 18, background: x.st.bg, color: x.st.fg }}>
      <PdvIc d={x.st.d} size={22} w={2} />
      <button type="button" onClick={() => (x.table ? openTable(x.table) : onOpen(x.tab.id))} style={{ flex: 1, minWidth: 0, minHeight: 46, padding: 0, border: 0, background: "transparent", color: "inherit", fontFamily: "inherit", textAlign: "left", lineHeight: 1.25, cursor: "pointer" }}>
        <b style={{ display: "block", fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{x.label}</b><span className="tnum" style={{ fontSize: 14 }}>{x.st.label}{x.st.since ? ` · ${_pdvAgo(x.st.since)}` : ""}</span>
      </button>
      {x.st.key === "call" ? <CkBusyButton style={_pdvDark} onClick={() => d.run("clear_call", { table: x.table.id })}>Já atendi</CkBusyButton>
        : x.st.key === "ready" && x.tab.neemo ? <button type="button" className="btn" style={_pdvDark} onClick={() => onOpen(x.tab.id)}>Finalizar</button>
        : x.st.key === "ready" ? <CkBusyButton style={_pdvDark} onClick={() => d.run("status", { order: x.st.ready.id, status: "delivered" })}>Entregar</CkBusyButton>
        : <button type="button" className="btn" style={_pdvDark} onClick={() => onOpen(x.tab.id, x.st.key === "bill")}>{x.st.key === "bill" ? "Receber" : "Ver"}</button>}
    </div>
  ));
  const counts = (
    <div className="tnum" style={{ flex: "none", display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
      {[["Livres", d.tables.length - busy], ["Ocupadas", busy], ["Comandas", d.loose.length]].map(([l, v]) => <div key={l} style={{ padding: "10px 13px", borderRadius: 16, background: W.box }}><b style={{ display: "block", fontSize: 24, fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1.1 }}>{v}</b><span style={{ fontSize: 13.5, color: W.dim }}>{l}</span></div>)}
    </div>
  );
  // Contas abertas, da mais antiga para a mais nova; as que pedem atenção já estão nos avisos acima.
  const accounts = spots.filter((x) => x.tab && !x.st.hot).sort((a, b) => a.tab.opened_at.localeCompare(b.tab.opened_at)).map((x) => (
    <button key={x.id} type="button" className="tnum" onClick={() => onOpen(x.tab.id)} style={{ flex: "none", display: "flex", alignItems: "center", gap: 12, minHeight: 58, padding: "8px 14px", border: 0, borderRadius: 16, background: W.box, color: W.ink, fontFamily: "inherit", textAlign: "left", lineHeight: 1.3, cursor: "pointer" }}>
      <span style={{ flex: 1, minWidth: 0 }}><b style={{ display: "block", fontSize: 16.5, fontWeight: 700, letterSpacing: "-0.02em", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.label}</b><span style={{ fontSize: 13.5, color: W.dim }}>{_pdvAgo(x.tab.opened_at)} · {x.st.name || (x.tab.orders.length ? "Servida" : "Sem pedido")}</span></span>
      <b style={{ fontSize: 16.5, fontWeight: 700, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>{_pdvBRL(x.tab.due)}</b>
    </button>
  ));
  // Esteira da cozinha: quem está em produção (cheio) e a fila (contorno), na ordem.
  const belts = sectors.map((s) => {
    const list = d.kitchen.filter((o) => o.sector === s && places[o.id]).sort((a, b) => places[a.id] - places[b.id]);
    if (!list.length) return null;
    const making = list.filter((o) => o.status === "preparing").length;
    return (
      <section key={s} aria-label={`Fila: ${s}`} style={mobile ? { margin: "0 16px 18px", padding: 14, borderRadius: 20, background: W.bar } : { margin: "14px 18px 0", paddingTop: 14, borderTop: `1px solid ${W.line}` }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, padding: "0 4px 10px" }}><h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{s}</h3><span className="tnum" style={{ fontSize: 13.5, color: W.dim }}>{making} em produção · {list.length - making} na fila</span></div>
        <div style={{ display: "flex", gap: 7, overflowX: "auto", scrollbarWidth: "none" }}>
          {list.map((o) => { const on = o.status === "preparing"; return (
            <button key={o.id} type="button" className="tnum" onClick={() => d.open.some((t) => t.id === o.tab_id) && onOpen(o.tab_id)} aria-label={`${places[o.id]}º ${on ? "em produção" : "na fila"}: ${o.tab?.label}`} style={{ flex: "none", minWidth: 74, maxWidth: 130, height: 56, padding: "0 11px", borderRadius: 14, fontFamily: "inherit", textAlign: "left", lineHeight: 1.2, cursor: "pointer", border: `1.5px solid ${on ? "#f7d9c4" : _pdvAhead(o) ? W.gold : W.edge}`, background: on ? "#f7d9c4" : "transparent", color: on ? "#5e2410" : W.ink }}>
              <b style={{ display: "block", fontSize: 18, fontWeight: 800, letterSpacing: "-0.03em" }}>{places[o.id]}º</b><span style={{ display: "block", fontSize: 13, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{o.tab?.neemo ? _pdvShortNeemo(o.tab) : o.tab?.label}</span>
            </button>); })}
        </div>
      </section>
    );
  });
  const grid = (
    <div style={{ display: "grid", gridTemplateColumns: mobile ? "repeat(3, minmax(0, 1fr))" : "repeat(auto-fill, minmax(166px, 1fr))", gap: mobile ? "12px 4px" : "8px 12px" }}>
      {spots.map((x) => <PdvTable key={x.id} d={d} title={x.label} tab={x.tab} st={x.st} round={x.round} mobile={mobile} selected={!!x.tab && x.tab.id === selected} onClick={() => (x.table ? openTable(x.table) : onOpen(x.tab.id))} />)}
    </div>
  );
  const noTables = d.tables.length === 0 && <div style={{ padding: "26px 20px", textAlign: "center", fontSize: 15, color: W.dim }}><b style={{ display: "block", fontSize: 19, color: W.ink }}>Nenhuma mesa cadastrada</b>Cadastre as mesas em Configurar. Enquanto isso, dá para vender no balcão.</div>;
  const gold = { height: 54, justifyContent: "center", borderRadius: 16, border: 0, background: W.gold, color: W.onGold, fontSize: 15.5, fontWeight: 700 };
  const dialogs = (
    <>
      {free && (
        <PdvForm mobile={mobile} title={`Abrir ${free.label}?`} label="Abrir mesa" onClose={() => setFree(null)} onSubmit={() => openTab({ table: free.id })}>
          {free.call_at && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14, color: "var(--fg-1)" }}>
              <span style={{ flex: 1 }}>Esta mesa está chamando o garçom desde {_pdvTime(free.call_at)}.</span>
              <CkBusyButton style={{ height: 44 }} onClick={async () => { if (await d.run("clear_call", { table: free.id })) setFree(null); }}>Já atendi</CkBusyButton>
            </div>
          )}
          <div style={{ fontSize: 14, color: "var(--fg-2)" }}>Com a mesa aberta, garçom e caixa já podem lançar pedidos.{d.settings.qr_ordering && " O cliente não precisa esperar: o pedido pelo QR code abre a mesa."}</div>
        </PdvForm>
      )}
      {loose && (
        <PdvForm mobile={mobile} title="Nova comanda" label="Abrir comanda" disabled={!name.trim()} onClose={() => setLoose(false)} onSubmit={() => openTab({ label: name })}>
          <FormRow label="Nome ou número" hint="Sem taxa de serviço; dá para incluir na conta.">
            <input className="input" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Balcão - João" style={{ height: 44 }} />
          </FormRow>
        </PdvForm>
      )}
    </>
  );

  if (mobile) return (
    <div style={{ minHeight: "100%", display: "flex", flexDirection: "column", background: W.floor, color: W.ink }}>
      {title}
      <div style={{ display: "grid", gap: 8, padding: "0 16px 18px" }}>{counts}<PdvTimes d={d} />{alerts}<button type="button" className="btn" onClick={newTab} style={gold}><PdvIc d="plus" size={16} w={2.4} /> Nova comanda no balcão</button></div>
      {belts}
      <div style={{ ...stage, flex: 1, padding: "6px 14px 26px" }}>{noTables}{grid}</div>
      {dialogs}
    </div>
  );
  return (
    <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", background: W.floor, color: W.ink }}>
      <div ref={room} style={{ ...stage, flex: 1, minWidth: 0, overflowY: "auto", padding: "16px 28px 20px" }}>{noTables}<div style={{ zoom: fit }}>{grid}</div></div>
      {!panel && (
        <aside aria-label="Agora" style={{ flex: "none", width: "clamp(336px, 21vw, 400px)", display: "flex", flexDirection: "column", minHeight: 0, background: W.bar, borderLeft: `1px solid ${W.line}` }}>
          {title}
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "0 18px", display: "flex", flexDirection: "column", gap: 10 }}>{counts}<PdvTimes d={d} />{alerts}{accounts}</div>
          {belts}
          <div className="tnum" style={{ margin: "14px 18px 18px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {[d.isAdmin && ["Recebido", received], ["Em aberto", d.open.reduce((s, t) => s + t.due, 0)]].filter(Boolean).map(([l, v]) => <div key={l} className="pdv-tall" style={{ gridColumn: d.isAdmin ? undefined : "1 / -1", minWidth: 0, padding: "13px 14px", borderRadius: 18, background: W.box }}><span style={{ fontSize: 13.5, color: W.dim }}>{l}</span><b style={{ display: "block", fontSize: 20, fontWeight: 700, letterSpacing: "-0.035em", whiteSpace: "nowrap" }}>{_pdvBRL(v)}</b></div>)}
            <button type="button" className="btn" onClick={newTab} style={{ ...gold, gridColumn: "1 / -1" }}>Nova comanda no balcão</button>
          </div>
        </aside>
      )}
      {dialogs}
    </div>
  );
}
const _pdvDark = { flex: "none", height: 46, padding: "0 17px", borderRadius: 13, border: 0, background: "#1d1d1b", color: "#fff", fontWeight: 700 };

// Pedido da Neemo: consulta, impressão e, quando pronto, forma de pagamento e saída. Mudar ou cancelar é na Neemo.
function PdvNeemoTab({ d, tab, mobile, onClose }) {
  const n = tab.neemo, o = tab.orders[0], big = { height: 54, justifyContent: "center", fontSize: 16, fontWeight: 600, borderRadius: 12 };
  const paid = tab.payments.find((p) => !p.voided_at), sent = n.kind === "delivery" ? "Saiu para entrega" : "Entregue";
  const canEnd = tab.status === "open" && o?.status === "ready", guess = pdvNeemoMethod(n);
  const [method, setMethod] = useState(d.methods.find((m) => m.slug === guess)?.id || null);
  const asking = canEnd && tab.due > 0, noPay = asking && !method;
  const payInfo = [_pdvNeemoPay(n), n.payment, n.change > 0 && `${_pdvNeemoChange(n)} ${_pdvBRL(n.change)}`];
  const note = paid ? `Entrou no caixa como ${d.methodById[paid.payment_method_id]?.label || "pagamento"}.` : tab.status === "open" ? `Entra no caixa ao tocar em “${sent}”${canEnd ? "" : ", depois que a Cozinha marcar pronto"}.` : "Não entrou no caixa.";
  const part = (title, rows) => rows.some(Boolean) && <section style={{ display: "grid", gap: 3, fontSize: 14.5, lineHeight: 1.45, color: "var(--fg-1)", overflowWrap: "anywhere" }}><PdvH2>{title}</PdvH2>{rows.filter(Boolean).map((t, k) => <span key={k}>{t}</span>)}</section>;
  return (
    <PdvFrame mobile={mobile} title={tab.label} sub={`Neemo · chegou às ${_pdvTime(tab.opened_at)}`} onClose={onClose} footer={<>
      <div style={{ display: "grid", gap: 4 }}>
        {_pdvNeemoSums(n).map(([l, v]) => <PdvLine key={l} label={l} value={_pdvBRL(v)} />)}
        <PdvLine label="Total" value={_pdvBRL(n.total)} strong big />
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <CkBusyButton style={{ ...big, flex: 1 }} onClick={() => pdvPrintNeemo(n)}><PdvIc d="print" /> {canEnd ? "Imprimir" : "Imprimir comanda"}</CkBusyButton>
        {canEnd && <CkBusyButton variant="primary" busyLabel="Carregando…" disabled={noPay} style={{ ...big, flex: 1.5 }} onClick={async () => { if (await d.run("status", { order: o.id, status: "delivered", method }, `${tab.label}: concluído`)) onClose(); }}>{noPay ? "Escolha o pagamento" : sent}</CkBusyButton>}
      </div>
    </>}>
      {o && <div><CkPill tone={PDV_STATUS[o.status].tone}>{PDV_STATUS[o.status].label}</CkPill></div>}
      <PdvOrderNote tab={tab} />
      {asking && <section style={{ display: "grid", gap: 10 }}>
        <PdvH2>Forma de pagamento</PdvH2>
        <span style={{ fontSize: 14, color: "var(--fg-2)" }}>{payInfo.filter(Boolean).join(" · ")}</span>
        <PdvMethods d={d} value={method} onChange={setMethod} mobile={mobile} />
      </section>}
      {part("Cliente", [n.name, n.phone, n.cpf && `CPF na nota: ${n.cpf}`])}
      {n.kind === "delivery" && part("Endereço", [..._pdvAddress(n), n.reference && `Referência: ${n.reference}`])}
      {!asking && part("Pagamento", payInfo)}
      <section style={{ display: "grid", gap: 10 }}>
        <PdvH2>Itens</PdvH2>
        {n.items.map((i, k) => <div key={k} style={{ ..._pdvRow, fontSize: 14.5, color: "var(--fg-0)" }}><span style={{ minWidth: 0, overflowWrap: "anywhere" }}><b className="tnum">{i.qty}x</b> {i.name}<PdvOptionText options={i.options} />{i.notes && <span style={{ display: "block", fontSize: 13, fontWeight: 600, color: "var(--warn)" }}>{i.notes}</span>}</span><span className="tnum" style={{ whiteSpace: "nowrap" }}>{_pdvBRL(i.total)}</span></div>)}
      </section>
      <span style={{ fontSize: 13, lineHeight: 1.4, color: "var(--fg-3)" }}>{note} Para mudar ou cancelar, use a Neemo.</span>
      {canEnd && <CkBusyButton busyLabel="Carregando…" style={{ height: 46, justifyContent: "center" }} title="Marcado como pronto sem querer" onClick={() => d.run("status", { order: o.id, status: "preparing" }, `${tab.label} voltou para a Cozinha`)}>Voltar para a Cozinha</CkBusyButton>}
    </PdvFrame>
  );
}

// Conta aberta (ou fechada, só para consulta): pedidos, ajustes e pagamento.
function PdvTab({ d, tab, mobile, startPay, onClose }) {
  const [paying, setPaying] = useState(!!startPay); // { who } = já com a pessoa escolhida
  const [dialog, setDialog] = useState(null); // order | bill | askBill | print | move | {remove: item}
  const [reason, setReason] = useState("");
  const [guests, setGuests] = useState(null);
  const isOpen = tab.status === "open";
  const table = d.tables.find((t) => t.id === tab.table_id);
  const payments = tab.payments.filter((p) => !p.voided_at);
  const orders = [...tab.orders].reverse();
  const active = tab.orders.flatMap((o) => o.items).filter((i) => !i.cancelled_at).length;
  const cooking = tab.orders.filter((o) => o.status === "new" || o.status === "preparing"); // ainda dá para adiantar
  const urgent = cooking.length > 0 && cooking.every((o) => o.priority_at);
  const isEmpty = active === 0 && !payments.length; // sem nada para cobrar: qualquer um fecha
  const close = () => setDialog(null);
  const byGuest = pdvGuests(tab);

  if (tab.neemo) return <PdvNeemoTab key={tab.id} d={d} tab={tab} mobile={mobile} onClose={onClose} />;
  if (paying && isOpen && tab.due > 0) return <PdvPay d={d} tab={tab} mobile={mobile} startWho={paying.who} onBack={() => setPaying(false)} onPaid={onClose} />;

  const act = (icon, label, onClick) => (
    <button key={label} type="button" className="btn" onClick={onClick} style={{ flexDirection: "column", justifyContent: "center", gap: 5, height: 60, padding: "0 4px", borderRadius: 12, fontSize: 12.5, color: "var(--fg-2)" }}><PdvIc d={icon} />{label}</button>
  );
  const actions = [isOpen && tab.subtotal > 0 && !pdvBillAsked(tab) && act("bill", "Pedir a conta", () => setDialog("askBill")), act("print", "Imprimir", () => setDialog("print")), isOpen && act("move", "Mudar mesa", () => setDialog("move")), isOpen && d.isAdmin && act("pct", "Taxa e desconto", () => setDialog("bill"))].filter(Boolean);
  const big = { height: 54, justifyContent: "center", fontSize: 16, fontWeight: 600, borderRadius: 12 };
  const priorityBtn = isOpen && cooking.length > 0 && (
    <CkBusyButton style={{ width: "100%", height: 48, justifyContent: "center", borderRadius: 12, fontSize: 15, fontWeight: 600, ...(urgent ? { color: "var(--fg-2)" } : { borderColor: "var(--pw-attn)", color: "var(--pw-attn)" }) }}
      onClick={() => d.run("tab_priority", { tab: tab.id, on: !urgent }, urgent ? `${tab.label} voltou para a ordem de chegada` : `${tab.label} passou na frente na cozinha`)}>
      <PdvIc d={urgent ? "x" : "up"} size={16} w={2.2} /> {urgent ? "Tirar prioridade" : "Dar prioridade na cozinha"}
    </CkBusyButton>);
  const orderBtn = isOpen && <button className="btn" data-variant="primary" onClick={() => setDialog("order")} style={{ ...big, flex: mobile ? 1 : undefined }}><PdvIc d="plus" w={2} /> Lançar pedido</button>;
  const payBtn = isOpen && (tab.due > 0
    ? <button className="btn" onClick={() => setPaying(true)} style={{ ...big, flex: 1, background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" }}>Receber</button>
    : !d.isAdmin && !payments.length && !isEmpty ? <span style={{ flex: 1, alignSelf: "center", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>Só um administrador fecha conta sem cobrar.</span>
    : <CkBusyButton onClick={async () => {
      if (tab.subtotal > 0 && !tab.online) { setGuests(tab.people || null); setDialog("close"); return; } // com consumo, pede as pessoas
      if (await d.run("close_tab", { tab: tab.id }, "Conta fechada")) onClose();
    }} style={{ ...big, flex: 1 }}>{isEmpty ? (tab.table_id ? "Fechar mesa" : "Fechar comanda") : payments.length ? "Fechar conta" : "Fechar conta sem cobrar"}</CkBusyButton>);

  return (
    <PdvFrame mobile={mobile} title={tab.label} onClose={onClose}
      sub={isOpen ? `Aberta há ${_pdvAgo(tab.opened_at)}${tab.opened_by_name ? ` · ${tab.opened_by_name}` : ""}` : `Fechada às ${_pdvTime(tab.closed_at)}${tab.people ? ` · ${tab.people} ${tab.people === 1 ? "pessoa" : "pessoas"}` : ""}`}
      footer={<>
        <div style={{ display: "grid", gap: 4 }}>
          <PdvLine label="Consumo" value={_pdvBRL(tab.subtotal)} />
          {tab.discount > 0 && <PdvLine label="Desconto" value={`− ${_pdvBRL(tab.discount)}`} />}
          {tab.service > 0 && <PdvLine label={`Taxa de serviço (${Number(tab.service_pct)}%)`} value={_pdvBRL(tab.service)} />}
          {payments.length > 0 && <PdvLine label="Total" value={_pdvBRL(tab.total)} />}
          {payments.map((p) => (
            <div key={p.id} style={{ ..._pdvRow, alignItems: "center", color: "var(--ok)" }}>
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>Pago{p.guest ? ` · ${p.guest}` : ""} · {d.methodById[p.payment_method_id]?.label || "Outro"} · {_pdvTime(p.created_at)}</span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span className="tnum">− {_pdvBRL(p.amount)}</span>
                {isOpen && <CkBusyButton size="sm" style={{ minHeight: 36 }} onClick={() => { setReason(""); setDialog({ refund: p }); }}>Estornar</CkBusyButton>}
              </span>
            </div>
          ))}
          {tab.due < 0 && <PdvLine label="Recebido a mais" value={_pdvBRL(-tab.due)} />}
          <PdvLine label={isOpen && payments.length ? "Falta pagar" : "Total"} value={_pdvBRL(isOpen && payments.length ? Math.max(0, tab.due) : tab.total)} strong big />
        </div>
        {isOpen ? <div style={{ display: "flex", gap: 8 }}>{mobile && orderBtn}{payBtn}</div>
          : <CkBusyButton style={big} onClick={() => d.run("reopen_tab", { tab: tab.id }, "Conta reaberta")}>Reabrir conta</CkBusyButton>}
      </>}>
      {table?.call_at && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 8px 8px 14px", borderRadius: 12, background: "var(--crit)", color: "var(--on-tone)", fontSize: 14, fontWeight: 600 }}>
          <PdvIc d="call" w={2} /><span className="tnum" style={{ flex: 1 }}>Chamando desde {_pdvTime(table.call_at)}</span>
          <CkBusyButton style={{ height: 44 }} onClick={() => d.run("clear_call", { table: table.id })}>Já atendi</CkBusyButton>
        </div>
      )}
      {tab.online && (
        <div style={{ ..._pdvCard, display: "flex", alignItems: "center", gap: 10, padding: "8px 8px 8px 14px", fontSize: 14 }}>
          <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}><b style={{ display: "block", fontSize: 16, fontWeight: 600, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{tab.online.name}</b><span className="tnum" style={{ color: "var(--fg-3)" }}>{_pdvPhoneText(tab.online.phone)} · Cardápio digital</span></span>
          <CkBusyButton style={{ height: 44 }} onClick={() => _pdvCopy(tab.online.phone, "Telefone copiado")}>Copiar telefone</CkBusyButton>
        </div>
      )}
      {isOpen && tab.bill_requested_at && <div className="tnum" style={{ padding: "12px 14px", borderRadius: 12, background: "var(--attn)", color: "var(--attn-fg)", fontSize: 14, fontWeight: 600 }}>Conta pedida às {_pdvTime(tab.bill_requested_at)}{tab.bill_split != null && ` · ${pdvBillMode(tab.bill_split)}`}</div>}
      {!mobile && orderBtn}
      {priorityBtn}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${actions.length}, minmax(0, 1fr))`, gap: 8 }}>{actions}</div>

      {byGuest.length > 0 && (
        <section aria-label="Por pessoa" style={{ ..._pdvCard, padding: "10px 10px 4px 14px" }}>
          <PdvH2 style={{ fontSize: 14 }}>Por pessoa</PdvH2>
          {byGuest.map((g, n) => (
            <div key={g.key} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 52, borderTop: n ? "1px solid var(--line)" : 0, fontSize: 14 }}>
              <span style={{ flex: 1, minWidth: 0, fontWeight: 600, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{g.name || "Sem nome"}</span>
              <span className="tnum" style={{ textAlign: "right", color: "var(--fg-0)" }}>{_pdvBRL(g.total)}{g.due > 0 && g.due < g.total && <span style={{ display: "block", fontSize: 13, color: "var(--fg-3)" }}>falta {_pdvBRL(g.due)}</span>}</span>
              {!(g.due > 0) ? <span style={{ flex: "none", minWidth: 96, textAlign: "center", fontWeight: 600, color: "var(--ok)" }}>Pago</span>
                : isOpen && <CkBusyButton style={{ flex: "none", minWidth: 96, height: 44, justifyContent: "center", fontWeight: 600 }} onClick={() => setPaying({ who: g.key })}>Receber</CkBusyButton>}
            </div>
          ))}
        </section>
      )}

      <div style={mobile ? { ..._pdvCard, padding: "0 16px" } : undefined}>
        {orders.length === 0 && <div style={{ padding: "28px 0", textAlign: "center", fontSize: 14, color: "var(--fg-3)", borderTop: mobile ? 0 : "1px solid var(--line)" }}>Nenhum pedido ainda.</div>}
        {orders.map((o, n) => {
          const ready = o.status === "ready", st = o.kds === false && o.status === "delivered" ? { label: "Enviado", tone: "neutral" } : PDV_STATUS[o.status];
          const at = o.status === "new" ? pdvQueue(d.kitchen.filter((x) => x.sector === o.sector)).findIndex((x) => x.id === o.id) + 1 : 0;
          return (
            <section key={o.id} style={{ padding: "12px 0", borderTop: mobile && n === 0 ? 0 : "1px solid var(--line)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, paddingBottom: 4 }}>
                <span className="tnum" style={{ flex: 1, fontSize: 13, color: "var(--fg-3)" }}><b style={{ fontWeight: 600, color: "var(--fg-0)" }}>Nº {o.number}</b> · {_pdvTime(o.created_at)} · {o.sector} · {_pdvWho(o)}</span>
                {_pdvAhead(o) && cooking.includes(o) && <span title="Prioridade na cozinha" role="img" aria-label="Prioridade na cozinha" style={{ display: "inline-flex", color: "var(--pw-attn)" }}><PdvIc d="up" size={16} w={2.6} /></span>}
                <CkPill tone={st.tone} style={{ height: 24, borderRadius: 8, ...(ready ? { background: "var(--ok)", color: "var(--on-tone)" } : {}) }}>{at ? `${at}º da fila` : st.label}</CkPill>
              </div>
              {o.notes && <div style={{ paddingBottom: 4, fontSize: 13, fontWeight: 600, color: "var(--warn)", overflowWrap: "anywhere" }}>Obs.: {o.notes}</div>}
              {o.items.map((i) => (
                <div key={i.id} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "7px 0", fontSize: 14, color: i.cancelled_at ? "var(--fg-3)" : "var(--fg-0)" }}>
                  <b className="tnum" style={{ flex: "none", width: 26, fontWeight: 600, color: "var(--fg-3)" }}>{i.qty}x</b>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ textDecoration: i.cancelled_at ? "line-through" : undefined }}>{i.name}</span>
                    <PdvOptionText options={i.options} />
                    {i.cancelled_at ? <span style={{ display: "block", fontSize: 13 }}>{i.moved_to ? `Transferido para ${i.moved_to}` : "Cancelado"}: {i.cancel_reason}</span>
                      : i.notes && <span style={{ display: "block", fontSize: 13, fontWeight: 600, color: "var(--warn)" }}>{i.notes}</span>}
                    {i.moved_from && <span style={{ display: "block", fontSize: 13, color: "var(--fg-3)" }}>Veio de {i.moved_from}</span>}
                  </span>
                  <span className="tnum" style={{ textDecoration: i.cancelled_at ? "line-through" : undefined }}>{_pdvBRL(i.line_total)}</span>
                  {isOpen && !i.cancelled_at && <PdvIconBtn d="x" label={`Cancelar ou transferir ${i.name}`} onClick={() => setDialog({ remove: i })} style={{ margin: "-11px -13px -11px -8px", color: "var(--fg-3)" }} />}
                </div>
              ))}
              {isOpen && cooking.includes(o) && <CkBusyButton style={{ width: "100%", height: 44, marginTop: 6, justifyContent: "center", fontWeight: 600 }} onClick={() => setDialog({ notes: o })}>{o.notes || o.items.some((i) => i.notes && !i.cancelled_at) ? "Editar observações" : "Adicionar observação"}</CkBusyButton>}
              {isOpen && ready && tab.online && <CkBusyButton style={{ width: "100%", height: 44, marginTop: 6, justifyContent: "center", fontWeight: 600, borderColor: "var(--ok)", color: "var(--ok)" }} onClick={() => d.run("status", { order: o.id, status: "delivered" })}>Marcar entregue</CkBusyButton>}
            </section>
          );
        })}
      </div>

      {dialog === "order" && <PdvOrderEntry d={d} tab={tab} mobile={mobile} onClose={close} />}
      {dialog === "close" && (
        <PdvForm mobile={mobile} title={`Fechar ${tab.label}`} label="Fechar conta" disabled={!guests} onClose={close}
          onSubmit={async () => { const ok = await d.run("close_tab", { tab: tab.id, people: guests }, "Conta fechada"); if (ok) onClose(); return ok; }}>
          <PdvPeople tab={tab} value={guests} onChange={setGuests} />
        </PdvForm>
      )}
      {dialog === "askBill" && <PdvBillMode mobile={mobile} title={`Pedir a conta · ${tab.label}`} tab={tab} onClose={close}
        onPick={(split) => d.run("request_bill", { tab: tab.id, split }, `${pdvBillMode(split)}: vai sair na impressora do caixa`)} />}
      {dialog === "print" && <PdvBillMode mobile={mobile} title={`Imprimir a conta · ${tab.label}`} tab={tab} onClose={close} onPick={(split) => { pdvPrintBill(d, tab, split); return true; }} />}
      {dialog === "bill" && <PdvBillEdit d={d} tab={tab} mobile={mobile} onClose={close} />}
      {dialog === "move" && (
        <PdvDialog mobile={mobile} title={`Mudar ${tab.label} de lugar`} subtitle="Escolha uma mesa livre. Pedidos e pagamentos vão junto." onClose={close}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {d.tables.filter((t) => !t.tab).map((t) => (
              <CkBusyButton key={t.id} style={{ height: 48 }} onClick={async () => { if (await d.run("move_tab", { tab: tab.id, table: t.id }, `Conta movida para ${t.label}`)) close(); }}>{t.label}</CkBusyButton>
            ))}
            {d.tables.every((t) => t.tab) && <span style={{ fontSize: 14, color: "var(--fg-3)" }}>Nenhuma mesa livre.</span>}
          </div>
        </PdvDialog>
      )}
      {dialog?.refund && (
        <PdvForm mobile={mobile} title="Estornar pagamento" subtitle={`${d.methodById[dialog.refund.payment_method_id]?.label || "Outro"} · ${_pdvBRL(dialog.refund.amount)}`} label="Estornar" danger
          disabled={!reason.trim()} onClose={close} onSubmit={() => d.run("void_payment", { payment: dialog.refund.id, reason }, "Pagamento estornado no PDV")}>
          <FormRow label="Motivo"><input className="input" autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: forma de pagamento errada" style={{ height: 44 }} /></FormRow>
        </PdvForm>
      )}
      {dialog?.notes && <PdvOrderNotes d={d} o={dialog.notes} mobile={mobile} onClose={close} />}
      {dialog?.remove && <PdvRemoveItem d={d} tab={tab} item={dialog.remove} mobile={mobile} last={active === 1 && !payments.length} onClose={close} onEmptied={onClose} />}
    </PdvFrame>
  );
}

// Observações de um pedido que ainda está na cozinha: a geral e a de cada item, como no link do garçom.
// Dos itens só vai o que mudou.
function PdvOrderNotes({ d, o, mobile, onClose }) {
  const [obs, setObs] = useState(o.notes || "");
  const [byItem, setByItem] = useState({});
  const items = Object.entries(byItem).filter(([id, v]) => v !== (o.items.find((i) => i.id === id).notes || "")).map(([id, notes]) => ({ id, notes }));
  return (
    <PdvForm mobile={mobile} title={`Observações · nº ${o.number}`} label="Salvar observações" disabled={!items.length && obs === (o.notes || "")} onClose={onClose}
      onSubmit={() => d.run("order_notes", { order: o.id, notes: obs, items }, "Observações enviadas para a cozinha")}>
      <FormRow label="Observações do pedido"><textarea className="input" autoFocus rows={2} maxLength={200} value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Ex.: alergia a camarão, servir tudo junto" style={{ height: "auto", padding: 10 }} /></FormRow>
      {o.items.filter((i) => !i.cancelled_at).map((i) => (
        <FormRow key={i.id} label={`${i.qty}x ${i.name}`}><input className="input" maxLength={200} value={byItem[i.id] ?? i.notes ?? ""} onChange={(e) => setByItem({ ...byItem, [i.id]: e.target.value })} placeholder="Observação (ex.: sem cebola)" style={{ height: 44 }} /></FormRow>
      ))}
    </PdvForm>
  );
}

// Tirar um item da conta: cancelar ou passar para outra mesa. Os dois exigem motivo.
function PdvRemoveItem({ d, tab, item, mobile, last, onClose, onEmptied }) {
  const [move, setMove] = useState(false);
  const [to, setTo] = useState(null); // { table } ou { tab } (comanda sem mesa), com o nome
  const [typed, setTyped] = useState("");
  const [why, setWhy] = useState(null); // motivo pronto do cancelamento; "" = outro, escrito à mão
  const reason = move || why === "" ? typed : why || "";
  const places = [
    ...d.tables.filter((t) => t.id !== tab.table_id).map((t) => ({ id: t.id, label: t.label, open: !!t.tab, send: { table: t.id } })),
    ...d.loose.filter((t) => t.id !== tab.id && !t.neemo).map((t) => ({ id: t.id, label: t.label, open: true, send: { tab: t.id } })),
  ];
  const chosen = { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" };
  const submit = async () => { // o banco fecha a conta que ficou sem nenhum item
    const done = move ? `Item transferido para ${to.label}` : "Item cancelado";
    const ok = await d.run(move ? "move_item" : "cancel_item", { line: item.id, reason, ...(move ? to.send : {}) }, last ? `${done}. ${tab.label} ficou sem itens e foi fechada.` : done);
    if (ok && last) onEmptied();
    return ok;
  };
  return (
    <PdvForm mobile={mobile} title={move ? "Transferir item" : "Cancelar item"} subtitle={`${item.qty}x ${item.name} · ${_pdvBRL(item.line_total)}`}
      label={move ? "Transferir item" : "Cancelar item"} back="Voltar" danger={!move} disabled={!reason.trim() || (move && !to)} onClose={onClose} onSubmit={submit}>
      <div role="group" aria-label="O que fazer com o item" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        {[[false, "x", "Cancelar item"], [true, "move", "Transferir de mesa"]].map(([v, icon, label]) => (
          <button key={label} type="button" className="btn" aria-pressed={move === v} onClick={() => setMove(v)} style={{ height: 48, padding: "0 8px", justifyContent: "center", fontWeight: 600, ...(move === v ? chosen : {}) }}><PdvIc d={icon} size={16} w={2} />{label}</button>
        ))}
      </div>
      {move && (
        <div role="group" aria-label="Mesa de destino" style={{ display: "grid", gap: 8 }}>
          <span style={{ fontSize: 13, color: "var(--fg-2)" }}>Para qual mesa? Se estiver livre, ela é aberta.</span>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(88px, 1fr))", gap: 8, maxHeight: 232, overflowY: "auto" }}>
            {places.map((p) => (
              <button key={p.id} type="button" className="btn" aria-pressed={to?.id === p.id} onClick={() => setTo(p)} style={{ flexDirection: "column", justifyContent: "center", gap: 1, height: 52, minWidth: 0, padding: "0 6px", lineHeight: 1.2, ...(to?.id === p.id ? chosen : {}) }}>
                <b style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 }}>{p.label}</b><span style={{ fontSize: 12, opacity: 0.8 }}>{p.open ? "Ocupada" : "Livre"}</span>
              </button>
            ))}
          </div>
          {places.length === 0 && <span style={{ fontSize: 14, color: "var(--fg-3)" }}>Não há outra mesa cadastrada.</span>}
        </div>
      )}
      {last && <div style={{ fontSize: 14, color: "var(--fg-2)" }}>É o único item: a conta de {tab.label} fecha sozinha.</div>}
      {!move && (
        <div role="group" aria-label="Motivo do cancelamento" style={{ display: "grid", gap: 8 }}>
          <span style={{ fontSize: 13, color: "var(--fg-2)" }}>Motivo (obrigatório)</span>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {[...PDV_CANCEL_REASONS, ""].map((r) => <button key={r} type="button" className="btn" aria-pressed={why === r} onClick={() => setWhy(r)} style={{ height: 46, padding: "0 8px", justifyContent: "center", fontWeight: 600, ...(why === r ? chosen : {}) }}>{r || "Outro motivo"}</button>)}
          </div>
        </div>
      )}
      {(move || why === "") && <FormRow label={move ? "Motivo (obrigatório)" : "Qual motivo?"}><input key={String(move)} className="input" autoFocus maxLength={200} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={move ? "Ex.: cliente mudou de mesa" : "Ex.: veio errado da cozinha"} style={{ height: 44 }} /></FormRow>}
    </PdvForm>
  );
}

// Conta junta ou separada. onPick(split) devolve algo verdadeiro quando deu certo, e a janela fecha.
function PdvBillMode({ mobile, title, tab, onPick, onClose }) {
  const lock = useRef(false); // tocar nas duas opções não pede duas contas
  const pick = async (split) => {
    if (lock.current) return;
    lock.current = true;
    try { if (await onPick(split)) onClose(); } finally { lock.current = false; }
  };
  const noNames = !pdvGuests(tab).length;
  return (
    <PdvDialog mobile={mobile} title={title} subtitle={tab.bill_split == null ? undefined : `Já pedida: ${pdvBillMode(tab.bill_split).toLowerCase()}`} width={440} onClose={onClose}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {[[false, "Conta junta", "Uma conta só para a mesa"], [true, "Conta separada", "Um papel para cada pessoa"]].map(([split, label, hint]) => (
          <CkBusyButton key={label} style={{ flexDirection: "column", justifyContent: "center", gap: 4, height: 92, padding: "0 8px", borderRadius: 12, whiteSpace: "normal", textAlign: "center" }} onClick={() => pick(split)}>
            <b style={{ fontSize: 16, fontWeight: 600 }}>{label}</b><span style={{ fontSize: 13, fontWeight: 400, color: "var(--fg-3)" }}>{hint}</span>
          </CkBusyButton>
        ))}
      </div>
      {noNames && <div style={{ marginTop: 12, fontSize: 13, color: "var(--fg-2)" }}>Os pedidos desta mesa estão sem nome. A conta separada sai em um papel só, e a divisão é feita no caixa.</div>}
    </PdvDialog>
  );
}

function PdvBillEdit({ d, tab, mobile, onClose }) {
  const [pct, setPct] = useState(String(Number(tab.service_pct)).replace(".", ","));
  const [disc, setDisc] = useState(tab.discount ? _pdvInput(tab.discount) : "");
  const servicePct = pct.trim() === "" ? 0 : pdvMoney(pct), discount = disc.trim() === "" ? 0 : pdvMoney(disc);
  return (
    <PdvForm mobile={mobile} title="Taxa e desconto" label="Salvar" onClose={onClose} disabled={servicePct == null || discount == null}
      onSubmit={() => d.run("set_bill", { tab: tab.id, servicePct, discount })}>
      <FormRow label="Taxa de serviço (%)" hint="A taxa é opcional para o cliente. Use 0 para retirar.">
        <input className="input" inputMode="decimal" value={pct} onFocus={(e) => e.target.select()} onChange={(e) => setPct(e.target.value)} style={{ height: 44 }} />
      </FormRow>
      <FormRow label="Desconto (R$)"><input className="input" inputMode="decimal" value={disc} onFocus={(e) => e.target.select()} onChange={(e) => setDisc(e.target.value)} placeholder="0,00" style={{ height: 44 }} /></FormRow>
    </PdvForm>
  );
}

const PDV_METHOD_ICON = { pix: "pix", dinheiro: "cash", voucher: "food", vale: "food" };
const PdvMethods = ({ d, value, onChange, mobile }) => (
  <div role="radiogroup" aria-label="Forma de pagamento" style={{ display: "grid", gridTemplateColumns: `repeat(${mobile ? 2 : 3}, minmax(0, 1fr))`, gap: 8 }}>
    {d.methods.map((m) => {
      const on = value === m.id;
      return (
        <button key={m.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(m.id)} style={{
          display: "flex", flexDirection: mobile ? "row" : "column", alignItems: mobile ? "center" : "flex-start", justifyContent: mobile ? "flex-start" : "space-between", gap: 10, minHeight: mobile ? 56 : 78, padding: 11, minWidth: 0,
          borderRadius: 12, fontFamily: "inherit", fontSize: 13.5, fontWeight: 600, textAlign: "left", cursor: "pointer",
          border: `1.5px solid ${on ? "var(--accent-bright)" : "var(--line)"}`, background: on ? "var(--accent-soft)" : "var(--bg-1)", color: on ? "var(--accent-bright)" : "var(--fg-0)",
        }}><PdvIc d={PDV_METHOD_ICON[m.slug] || "card"} size={21} w={1.7} /><span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{m.label}</span></button>
      );
    })}
  </div>
);

// Pessoas que estavam na mesa: obrigatório para fechar, só para o ticket médio. Nada a ver com a divisão.
function PdvPeople({ tab, value, onChange, style }) {
  const [more, setMore] = useState(value > 6 ? String(value) : ""); // o que foi digitado
  const chip = (n) => {
    const on = value === n && !more;
    return <button key={n} type="button" className="btn tnum" aria-pressed={on} aria-label={`${n} ${n === 1 ? "pessoa" : "pessoas"} na mesa`} onClick={() => { setMore(""); onChange(n); }} style={{ height: 46, minWidth: 0, padding: 0, justifyContent: "center", fontSize: 16, fontWeight: 600, ...(on ? { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" } : {}) }}>{n}</button>;
  };
  const { avg } = pdvTicket([{ ...tab, people: value }]);
  return (
    <div role="group" aria-label="Pessoas na mesa" style={{ display: "grid", gap: 10, ...style }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}><PdvH2 style={{ fontSize: 14 }}>Quantas pessoas havia na mesa?</PdvH2><span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{avg != null ? `Ticket médio: ${_pdvBRL(avg)} por pessoa` : "Só para o ticket médio. Não divide a conta."}</span></div>
        {!value && <CkPill tone="warn" style={{ height: 24, borderRadius: 8 }}>Obrigatório</CkPill>}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr)) minmax(0, 1.4fr)", gap: 6 }}>
        {[1, 2, 3, 4, 5, 6].map(chip)}
        <input className="input tnum" aria-label="Número de pessoas na mesa" title="Mais de 6: digite" inputMode="numeric" value={more} onFocus={(e) => e.target.select()} onChange={(e) => { const t = e.target.value.replace(/\D/g, "").slice(0, 2); setMore(t); onChange(parseInt(t, 10) || null); }} placeholder="7+" style={{ minWidth: 0, width: "100%", height: 46, padding: 0, fontSize: 16, fontWeight: 600, textAlign: "center" }} />
      </div>
    </div>
  );
}

function PdvPay({ d, tab, mobile, startWho, onBack, onPaid }) {
  const [guests, setGuests] = useState(tab.people || null); // pessoas na mesa (ticket médio)
  const [method, setMethod] = useState(null);
  const [people, setPeople] = useState(1); // divisão do pagamento
  const byGuest = pdvGuests(tab);
  const [who, setWho] = useState(startWho ?? null); // chave da pessoa; null = todos / outro valor
  const payer = byGuest.find((g) => g.key === who);
  const [value, setValue] = useState(_pdvInput(payer ? payer.due : tab.due));
  const [received, setReceived] = useState("");
  const key = useRef(crypto.randomUUID()); // reenvio do mesmo pagamento não duplica
  const change = (fn) => (v) => { key.current = crypto.randomUUID(); fn(v); };
  const amount = pdvMoney(value);
  const extra = Math.max(0, Math.round((amount - tab.due) * 100) / 100); // troco ou gorjeta que o cliente deixou
  const isCash = d.methodById[method]?.slug === "dinheiro";
  const back = isCash && pdvMoney(received) != null && amount != null ? pdvMoney(received) - amount : null;
  const paidN = tab.payments.filter((p) => !p.voided_at).length;
  const needGuests = !guests && !tab.online && amount >= tab.due; // este pagamento fecha a conta (retirada não tem pessoas na mesa)

  const split = change((n) => { setWho(null); setPeople(n); setValue(_pdvInput(pdvSplit(tab.due, n))); });
  const pick = change((g) => { setWho(g ? g.key : null); setPeople(1); setValue(_pdvInput(g ? g.due : tab.due)); });
  const submit = async () => {
    const out = await d.run("pay", { tab: tab.id, method, amount, key: key.current, people: guests, guest: payer?.name ?? null, extra });
    if (!out) return;
    window.showToast?.(out.closed ? `${tab.label} · conta paga e fechada` : `Pagamento de ${_pdvBRL(amount)} recebido`, { tone: "ok" });
    if (out.closed) { onPaid(); return; }
    // Conta dividida: prepara a parte da próxima pessoa.
    key.current = crypto.randomUUID();
    const due = Math.round((tab.due - amount) * 100) / 100, left = Math.max(1, people - 1);
    setWho(null); setPeople(left); setValue(_pdvInput(pdvSplit(due, left))); setMethod(null); setReceived("");
  };
  const big = { width: 44, height: 44, padding: 0, justifyContent: "center" };
  const notes = amount ? [["Valor exato", amount], ...[50, 100, 200].filter((v) => v > amount).map((v) => [`R$ ${v}`, v])] : [];

  return (
    <PdvFrame mobile={mobile} title={`Receber · ${tab.label}`} onBack={onBack} onClose={onBack} footer={
      <CkBusyButton variant="primary" disabled={!method || !amount || needGuests || (back != null && back < 0)} onClick={submit} style={{ height: 56, justifyContent: "center", fontSize: 17, borderRadius: 12 }}>
        {needGuests ? "Informe quantas pessoas" : !method ? "Escolha a forma de pagamento" : `Confirmar ${amount ? _pdvBRL(amount) : ""}${extra ? ` (${_pdvBRL(extra)} a mais)` : ""}`}
      </CkBusyButton>}>
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, color: "var(--fg-3)" }}>Falta pagar</div>
            <div className="tnum" style={{ fontSize: 36, fontWeight: 600, letterSpacing: "-0.04em", lineHeight: 1.1, color: "var(--fg-0)" }}>{_pdvBRL(tab.due)}</div>
          </div>
          <div className="tnum" style={{ textAlign: "right", fontSize: 13, color: "var(--fg-3)", paddingBottom: 4 }}>Total {_pdvBRL(tab.total)}{tab.paid > 0 && <div style={{ fontWeight: 600, color: "var(--ok)" }}>Já pago {_pdvBRL(tab.paid)}</div>}</div>
        </div>
        <div aria-hidden="true" style={{ height: 8, borderRadius: 4, background: "var(--bg-3)", overflow: "hidden" }}><div style={{ width: `${tab.total ? (tab.paid / tab.total) * 100 : 0}%`, height: "100%", background: "var(--ok)" }} /></div>
      </div>

      {byGuest.length > 0 && (
        <div role="group" aria-label="Quem está pagando?" style={{ display: "grid", gap: 10 }}>
          <PdvH2 style={{ fontSize: 14 }}>Quem está pagando?</PdvH2>
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${mobile ? 2 : 3}, minmax(0, 1fr))`, gap: 8 }}>
            {[...byGuest, null].map((g) => {
              const on = g ? payer?.key === g.key : !payer, paid = !!g && !(g.due > 0);
              return (
                <button key={g ? g.key : "*"} type="button" className="btn" aria-pressed={on} disabled={paid} onClick={() => pick(g)} style={{ flexDirection: "column", justifyContent: "center", gap: 2, minWidth: 0, height: "auto", minHeight: 52, padding: "6px 8px", whiteSpace: "normal", lineHeight: 1.25, ...(on ? { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" } : {}) }}>
                  <b style={{ maxWidth: "100%", fontWeight: 600, overflowWrap: "anywhere" }}>{g ? g.name || "Sem nome" : "Todos / outro valor"}</b>
                  {g && <span className="tnum" style={{ fontSize: 13, opacity: 0.8 }}>{paid ? "Pago" : _pdvBRL(g.due)}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!tab.online && <PdvPeople tab={tab} value={guests} onChange={setGuests} style={{ paddingBottom: 4 }} />}

      <div style={{ display: "grid", gap: 12, padding: 14, borderRadius: 14, background: mobile ? "var(--bg-1)" : "var(--bg-2)", border: mobile ? "1px solid var(--line)" : 0, fontSize: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ flex: 1, fontWeight: 600, color: "var(--fg-0)" }}>Dividir o pagamento por</span>
          <button className="btn" aria-label="Menos uma pessoa" disabled={people <= 1} onClick={() => split(people - 1)} style={big}><PdvIc d="minus" size={16} w={2} /></button>
          <span className="tnum" style={{ minWidth: 76, textAlign: "center", fontWeight: 600, color: "var(--fg-0)" }}>{people} {people === 1 ? "pessoa" : "pessoas"}</span>
          <button className="btn" aria-label="Mais uma pessoa" disabled={people >= 30} onClick={() => split(people + 1)} style={big}><PdvIc d="plus" size={16} w={2} /></button>
        </div>
        {people > 1 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {Array.from({ length: Math.min(people, 8) }, (_, i) => <span key={i} style={{ display: "inline-flex", alignItems: "center", height: 30, padding: "0 11px", borderRadius: 8, fontSize: 13, border: "1px solid var(--line)", fontWeight: i ? 500 : 600, background: i ? "transparent" : "var(--accent-soft)", color: i ? "var(--fg-2)" : "var(--accent-bright)" }}>Pessoa {paidN + i + 1}</span>)}
          </div>
        )}
        <label style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ flex: 1, fontWeight: 600, color: "var(--fg-0)" }}>{people > 1 ? "Parte desta pessoa" : "Valor deste pagamento"} (R$)</span>
          <input className="input tnum" inputMode="decimal" value={value} onFocus={(e) => e.target.select()} onChange={(e) => change(setValue)(e.target.value)} style={{ width: 140, height: 48, fontSize: 19, fontWeight: 600, textAlign: "right" }} />
        </label>
        {extra > 0 && <div role="alert" style={{ fontSize: 13, color: "var(--warn)" }}>{_pdvBRL(extra)} a mais que a conta. Confirme só se o cliente deixou como troco ou gorjeta. Se você vai devolver troco, use o valor recebido em dinheiro.</div>}
      </div>

      <div style={{ display: "grid", gap: 10 }}>
        <PdvH2 style={{ fontSize: 14 }}>Forma de pagamento</PdvH2>
        <PdvMethods d={d} value={method} onChange={change(setMethod)} mobile={mobile} />
      </div>
      {isCash && (
        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {notes.map(([label, v]) => <button key={label} type="button" className="btn" aria-pressed={pdvMoney(received) === v} onClick={() => setReceived(_pdvInput(v))} style={{ height: 44, fontWeight: 600, ...(pdvMoney(received) === v ? { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" } : {}) }}>{label}</button>)}
          </div>
          <FormRow label="Valor recebido (R$)" hint={back == null ? "Opcional, para calcular o troco." : back < 0 ? "Valor recebido menor que o pagamento." : null}>
            <input className="input tnum" inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} placeholder="0,00" style={{ height: 48, fontSize: 17 }} />
          </FormRow>
          {back != null && back >= 0 && <div className="tnum" style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", padding: "12px 14px", borderRadius: 12, background: "var(--ok-soft)", color: "var(--ok)", fontWeight: 600 }}><span>Troco</span><span style={{ fontSize: 22, letterSpacing: "-0.02em" }}>{_pdvBRL(back)}</span></div>}
          {back > 0 && amount >= tab.due && <button type="button" className="btn" onClick={() => change(setValue)(received)} style={{ height: 44, justifyContent: "center", fontWeight: 600 }}>Cliente deixou o troco</button>}
        </div>
      )}
    </PdvFrame>
  );
}

// =====================================================================
// Lançar pedido
// =====================================================================
const _pdvPriceText = (i) => { const p = pdvFrom(i); return `${p.from ? "a partir de " : ""}${_pdvBRL(p.price)}`; };
const PdvImg = ({ path, name, style }) => (path
  ? <img src={_pdvPhoto(path)} alt="" loading="lazy" style={{ objectFit: "cover", display: "block", flex: "none", ...style }} />
  : <span aria-hidden="true" style={{ background: "var(--bg-3)", display: "grid", placeItems: "center", color: "var(--fg-3)", fontSize: 20, fontWeight: 600, flex: "none", ...style }}>{name.slice(0, 1)}</span>);

// Escolha dos complementos de um item, por cima do cardápio.
function PdvOptions({ item, mobile, onBack, onAdd }) {
  const [picks, setPicks] = useState([]);
  const missing = pdvMissing(item, picks);
  const rule = (g) => (g.min === g.max ? `Escolha ${g.min}` : g.min ? (g.max >= 50 ? `Escolha pelo menos ${g.min}` : `Escolha de ${g.min} a ${g.max}`) : g.max >= 50 ? "Opcional" : `Opcional, até ${g.max}`);
  const groups = item.options.map((g) => {
    const n = pdvGroupQty(g, picks), full = g.max > 1 && n >= g.max, done = n > 0 && n >= g.min;
    return (
      <section key={g.id} style={{ padding: "16px 0", borderTop: "1px solid var(--line)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, paddingBottom: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>{g.name}</h3>
            <span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{rule(g)}{g.max > 1 && n > 0 ? ` · ${n} ${n === 1 ? "escolhido" : "escolhidos"}` : ""}</span>
          </div>
          <CkPill tone={done ? "ok" : g.min ? "warn" : "neutral"} style={{ height: 24, borderRadius: 8 }}>{done ? "Escolhido" : g.min ? "Obrigatório" : "Opcional"}</CkPill>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "repeat(2, minmax(0, 1fr))", gap: 8 }}>
          {g.options.map((o) => {
            const q = pdvPickQty(picks, o.id), off = !o.available || (full && !q), one = g.max === 1;
            return (
              <div key={o.id} style={{ display: "flex", alignItems: "center", minHeight: 52, borderRadius: 12, border: `1.5px solid ${q ? "var(--accent-bright)" : "var(--line)"}`, background: q ? "var(--accent-soft)" : "var(--bg-1)", opacity: off ? 0.5 : 1 }}>
                <button type="button" disabled={off} aria-pressed={q > 0} onClick={() => setPicks(pdvPick(g, picks, o.id, one && q && !g.min ? -1 : 1))} style={{ flex: 1, minWidth: 0, minHeight: 52, display: "flex", alignItems: "center", gap: 11, padding: "6px 12px", border: 0, background: "transparent", color: "var(--fg-0)", fontFamily: "inherit", fontSize: 14.5, fontWeight: 500, textAlign: "left", cursor: off ? "default" : "pointer" }}>
                  <span style={{ flex: "none", width: 22, height: 22, borderRadius: one ? "50%" : 6, border: `2px solid ${q ? "var(--accent-bright)" : "var(--line-strong)"}`, background: q ? "var(--accent-bright)" : "transparent", color: "var(--accent-fg)", display: "grid", placeItems: "center" }}>{q > 0 && <PdvIc d="check" size={13} w={3} />}</span>
                  {o.photo && <PdvImg path={o.photo} name={o.name} style={{ width: 40, height: 40, borderRadius: 8 }} />}
                  <span style={{ flex: 1, minWidth: 0 }}>{o.name}{(!o.available || o.price > 0) && <span className="tnum" style={{ display: "block", fontSize: 13, fontWeight: 400, color: "var(--fg-2)" }}>{o.available ? `+ ${_pdvBRL(o.price)}` : "Esgotado"}</span>}</span>
                </button>
                {q > 0 && !one && <span style={{ paddingRight: 4 }}><PdvStepper name={o.name} qty={q} moreOff={full} onLess={() => setPicks(pdvPick(g, picks, o.id, -1))} onMore={() => setPicks(pdvPick(g, picks, o.id, 1))} /></span>}
              </div>
            );
          })}
        </div>
      </section>
    );
  });
  const add = (
    <button className="btn" data-variant="primary" disabled={missing.length > 0} onClick={() => onAdd(picks)} style={{ width: "100%", minHeight: 54, justifyContent: "center", fontSize: 16, borderRadius: 12, whiteSpace: "normal" }}>
      {missing.length ? `Falta escolher: ${missing[0].name}` : `Adicionar · ${_pdvBRL(pdvUnitPrice(item, picks))}`}
    </button>
  );
  if (mobile) return (
    <div role="dialog" aria-modal="true" aria-label={item.name} style={{ position: "absolute", inset: 0, zIndex: 2, display: "flex", flexDirection: "column", background: "var(--bg-1)" }}>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <PdvImg path={item.photo_path} name={item.name} style={{ width: "100%", height: 210 }} />
        <div style={{ padding: "0 16px" }}>
          <div style={{ padding: "16px 0 14px" }}>
            <h2 style={{ margin: 0, fontSize: 24, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.15, color: "var(--fg-0)" }}>{item.name}</h2>
            {item.description && <p style={{ margin: "4px 0 0", fontSize: 14, color: "var(--fg-3)" }}>{item.description}</p>}
          </div>
          {groups}
        </div>
      </div>
      <button type="button" aria-label="Voltar ao cardápio" onClick={onBack} style={{ position: "absolute", top: 12, right: 12, width: 46, height: 46, border: 0, borderRadius: "50%", background: "#fff", color: "#16181b", display: "grid", placeItems: "center", cursor: "pointer" }}><PdvIc d="x" size={19} w={2} /></button>
      <div style={{ flex: "none", padding: "10px 14px calc(14px + env(safe-area-inset-bottom))", borderTop: "1px solid var(--line)" }}>{add}</div>
    </div>
  );
  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 2, background: "rgba(22,24,27,0.45)", display: "flex", alignItems: "center", justifyContent: "center", padding: 28 }}>
      <div role="dialog" aria-modal="true" aria-label={item.name} style={{ width: 940, maxWidth: "100%", maxHeight: "100%", display: "flex", overflow: "hidden", borderRadius: 20, background: "var(--bg-1)" }}>
        <div style={{ flex: "0 0 36%", minWidth: 0, background: "var(--bg-3)", color: "var(--fg-0)", overflowY: "auto" }}>
          <PdvImg path={item.photo_path} name={item.name} style={{ width: "100%", aspectRatio: "8 / 7" }} />
          <div style={{ padding: "20px 24px 24px" }}>
            <h2 style={{ margin: 0, fontSize: 25, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.15 }}>{item.name}</h2>
            {item.description && <p style={{ margin: "8px 0 0", fontSize: 14.5, color: "var(--fg-2)" }}>{item.description}</p>}
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", padding: "10px 10px 6px 24px" }}><strong style={{ flex: 1, fontSize: 15, color: "var(--fg-0)" }}>Monte o item</strong><PdvIconBtn d="x" label="Voltar ao cardápio" onClick={onBack} /></div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "0 24px" }}>{groups}</div>
          <div style={{ padding: "14px 24px 20px", borderTop: "1px solid var(--line)" }}>{add}</div>
        </div>
      </div>
    </div>
  );
}

// Cardápio inteiro numa tela: as categorias levam até a seção; itens escolhidos ao lado (celular: em outra etapa).
function PdvOrderEntry({ d, tab, mobile, onClose }) {
  const [cat, setCat] = useState(d.items[0]?.category);
  const [q, setQ] = useState("");
  const [cart, setCart] = useState([]); // [{ id, qty, notes, options: [{ id, qty }] }]
  const [choosing, setChoosing] = useState(null); // item com complementos
  const [review, setReview] = useState(false); // celular: conferência
  const [priority, setPriority] = useState(false);
  const [guest, setGuest] = useState(""); // nome de quem pediu
  const key = useRef(crypto.randomUUID());
  const box = useRef(null), chips = useRef(null);
  const askGuest = !tab.neemo && !tab.online;
  const needGuest = askGuest && !!tab.table_id; // mesa: o nome separa a conta. Comanda avulsa já é de uma pessoa.
  const names = pdvGuests(tab).filter((g) => g.name).map((g) => g.name);
  const rename = (v) => { key.current = crypto.randomUUID(); setGuest(v); };
  const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const term = norm(q.trim()); // a busca olha o cardápio inteiro
  const cats = pdvCategories(d.items);
  const sections = cats.map((c) => ({ ...c, items: d.items.filter((i) => i.category === c.name && (!term || norm(`${i.name} ${i.category}`).includes(term))) })).filter((c) => c.items.length);
  const byId = Object.fromEntries(d.items.map((i) => [i.id, i]));
  const lines = cart.map((l, n) => ({ ...l, n, item: byId[l.id] })).filter((l) => l.item);
  const total = lines.reduce((s, l) => s + l.qty * pdvUnitPrice(l.item, l.options), 0), count = lines.reduce((s, l) => s + l.qty, 0);
  const edit = (next) => { key.current = crypto.randomUUID(); setCart(next); };
  const add = (i, options = []) => {
    const same = (l) => l.id === i.id && !l.notes && pdvPicksKey(l.options) === pdvPicksKey(options);
    edit(cart.some(same) ? cart.map((l) => (same(l) ? { ...l, qty: Math.min(99, l.qty + 1) } : l)) : [...cart, { id: i.id, qty: 1, notes: "", options }]);
  };
  const patch = (n, p) => edit(cart.map((l, k) => (k === n ? { ...l, ...p } : l)).filter((l) => l.qty > 0));

  const jump = (name) => {
    setQ(""); setCat(name);
    requestAnimationFrame(() => { const el = [...(box.current?.children || [])].find((x) => x.dataset.cat === name); if (el) box.current.scrollTop = el.offsetTop - box.current.offsetTop; });
  };
  const onScroll = () => {
    const b = box.current, seen = [...b.children].filter((x) => x.dataset.cat && x.offsetTop - b.offsetTop <= b.scrollTop + 80).pop();
    if (seen && seen.dataset.cat !== cat) setCat(seen.dataset.cat);
  };
  useEffect(() => { const on = chips.current?.querySelector("[aria-pressed=true]"); if (on) chips.current.scrollLeft = on.offsetLeft - (chips.current.clientWidth - on.offsetWidth) / 2; }, [cat]);
  // Esc volta uma etapa; não descarta itens já escolhidos.
  useEffect(() => {
    const onKey = (e) => { if (e.key !== "Escape") return; if (choosing) setChoosing(null); else if (review) setReview(false); else if (!cart.length) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choosing, review, cart.length, onClose]);

  const noName = needGuest && cart.length > 0 && !guest.trim();
  const send = async () => {
    const out = await d.run("order", { tab: tab.id, key: key.current, items: cart, priority, guest: (askGuest && guest.trim()) || null });
    if (!out) { d.reloadCatalog(); return; } // pode ter esgotado: atualiza o cardápio
    window.showToast?.(`Pedido nº ${out.number} enviado para o preparo`, { tone: "ok" });
    onClose();
  };

  const menu = (
    <div ref={box} onScroll={onScroll} style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: "auto", padding: mobile ? "0 14px 20px" : "0 20px 40px" }}>
      {sections.map((c) => (
        <section key={c.name} data-cat={c.name}>
          <h2 style={{ margin: 0, padding: "18px 0 10px", fontSize: 18, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--fg-0)" }}>{c.name}</h2>
          <div style={{ display: "grid", gridTemplateColumns: mobile ? "repeat(2, minmax(0, 1fr))" : "repeat(auto-fill, minmax(168px, 1fr))", gap: mobile ? 10 : 12 }}>
            {c.items.map((i) => {
              const off = pdvSoldOut(i), n = cart.reduce((s, l) => s + (l.id === i.id ? l.qty : 0), 0);
              return (
                <button key={i.id} type="button" disabled={off} title={i.description || undefined} onClick={() => (i.options?.length ? setChoosing(i) : add(i))} style={{
                  position: "relative", display: "flex", flexDirection: "column", minWidth: 0, padding: 0, overflow: "hidden", borderRadius: 14, fontFamily: "inherit", textAlign: "left", cursor: off ? "default" : "pointer",
                  border: `1.5px solid ${n ? "var(--fg-0)" : "var(--line)"}`, background: "var(--bg-1)", color: "var(--fg-0)", opacity: off ? 0.5 : 1,
                }}>
                  <PdvImg path={i.photo_path} name={i.name} style={{ width: "100%", aspectRatio: mobile ? "3 / 2" : "4 / 3" }} />
                  {n > 0 && <span className="tnum" style={{ position: "absolute", top: 8, right: 8, minWidth: 30, height: 30, padding: "0 9px", borderRadius: 15, background: "var(--fg-0)", color: "var(--bg-1)", fontSize: 14, fontWeight: 700, display: "grid", placeItems: "center" }}>{n}</span>}
                  <span style={{ flex: 1, width: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 4, padding: "9px 11px 11px" }}>
                    <span style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.25, overflowWrap: "anywhere" }}>{i.name}</span>
                    <span className="tnum" style={{ fontSize: 13.5, color: off ? "var(--crit)" : "var(--fg-1)" }}>{off ? "Esgotado" : _pdvPriceText(i)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {!d.items.length && <div style={{ paddingTop: 24 }}><PdvEmpty title="Cardápio vazio">Cadastre os itens na aba Cardápio.</PdvEmpty></div>}
      {d.items.length > 0 && !sections.length && <div style={{ padding: "60px 0", textAlign: "center", fontSize: 14, color: "var(--fg-3)" }}>Nada encontrado.</div>}
    </div>
  );
  const cartList = (
    <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: mobile ? "0 16px" : "0 20px", background: "var(--bg-1)" }}>
      {lines.length === 0 && <div style={{ padding: "48px 20px", textAlign: "center", fontSize: 14, color: "var(--fg-3)" }}>Toque nos itens do cardápio para montar o pedido.</div>}
      {lines.map((l) => (
        <div key={l.n} style={{ display: "grid", gap: 8, padding: "12px 0", borderTop: "1px solid var(--line)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <PdvImg path={l.item.photo_path} name={l.item.name} style={{ width: 44, height: 44, borderRadius: 9 }} />
            <span style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}>
              <span style={{ display: "block", fontSize: 14.5, fontWeight: 600, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{l.item.name}</span>
              <PdvOptionText options={pdvPicked(l.item, l.options)} />
              <span className="tnum" style={{ fontSize: 13.5, color: "var(--fg-2)" }}>{_pdvBRL(l.qty * pdvUnitPrice(l.item, l.options))}</span>
            </span>
            <PdvStepper name={l.item.name} qty={l.qty} onLess={() => patch(l.n, { qty: l.qty - 1 })} onMore={() => patch(l.n, { qty: Math.min(99, l.qty + 1) })} />
          </div>
          <input className="input" aria-label={`Observação de ${l.item.name}`} maxLength={200} value={l.notes} onChange={(e) => patch(l.n, { notes: e.target.value })} placeholder="Observação (ex.: sem cebola)" style={{ width: "100%", height: 44, fontSize: 14 }} />
        </div>
      ))}
    </div>
  );
  const who = askGuest && (
    <div style={{ flex: "none", display: "grid", gap: 8, padding: mobile ? "12px 16px" : "0 20px 14px", background: "var(--bg-1)" }}>
      <label style={{ display: "grid", gap: 6, fontSize: 14, fontWeight: 600, color: "var(--fg-0)" }}>{needGuest ? "Nome do cliente" : "Nome do cliente (opcional)"}
        <input className="input" maxLength={40} autoComplete="off" value={guest} onChange={(e) => rename(e.target.value)} placeholder="Ex.: Ana" style={{ width: "100%", height: 44, fontSize: 15, fontWeight: 400 }} />
      </label>
      {names.length > 0 && (
        <div role="group" aria-label="Nomes da mesa" style={{ display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 94, overflowY: "auto" }}>
          {names.map((name) => {
            const on = pdvGuestKey(guest) === pdvGuestKey(name);
            return <button key={name} type="button" className="btn" aria-pressed={on} onClick={() => rename(on ? "" : name)} style={{ height: 44, maxWidth: "100%", overflow: "hidden", fontWeight: 600, ...(on ? { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" } : {}) }}>{name}</button>;
          })}
        </div>
      )}
    </div>
  );
  const foot = (
    <div style={{ flex: "none", display: "grid", gap: 12, padding: mobile ? "12px 16px calc(14px + env(safe-area-inset-bottom))" : "14px 20px 20px", background: "var(--bg-1)", borderTop: "1px solid var(--line)" }}>
      <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, cursor: "pointer" }}>
        <span style={{ flex: 1, lineHeight: 1.35 }}><b style={{ display: "block", fontSize: 14, fontWeight: 600, color: "var(--fg-0)" }}>Prioridade na cozinha</b><span style={{ fontSize: 13, color: "var(--fg-3)" }}>Entra na frente da fila</span></span>
        <input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} style={{ width: 24, height: 24, accentColor: "var(--accent-bright)" }} />
      </label>
      <PdvLine label="Total do pedido" value={_pdvBRL(total)} strong big />
      <CkBusyButton variant="primary" disabled={!cart.length || noName} onClick={send} style={{ height: 56, justifyContent: "center", fontSize: 17, borderRadius: 12 }}>{noName ? "Informe o nome do cliente" : "Enviar para o preparo"}</CkBusyButton>
    </div>
  );
  const head = (title, sub, onBack, right) => (
    <header style={{ flex: "none", display: "flex", alignItems: "center", gap: 10, padding: mobile ? "8px 14px 8px 6px" : "12px 20px 12px 12px", background: "var(--bg-1)", borderBottom: "1px solid var(--line)" }}>
      <PdvIconBtn d="back" label="Voltar" onClick={onBack} />
      <div style={{ flex: 1, minWidth: 0, lineHeight: 1.25 }}>
        <h1 style={{ margin: 0, fontSize: 21, fontWeight: 600, letterSpacing: "-0.025em", color: "var(--fg-0)", overflowWrap: "anywhere" }}>{title}</h1>
        <span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{sub}</span>
      </div>
      {right}
    </header>
  );
  const nItems = `${count} ${count === 1 ? "item" : "itens"}`;
  const options = choosing && <PdvOptions key={choosing.id} item={choosing} mobile={mobile} onBack={() => setChoosing(null)} onAdd={(o) => { add(choosing, o); setChoosing(null); }} />;

  if (mobile) return (
    <PdvFull label={`Pedido · ${tab.label}`}>
      {review ? <>{head("Conferir pedido", `${tab.label} · ${nItems}`, () => setReview(false))}{who}{cartList}{foot}</> : (
        <>
          {head("Novo pedido", tab.label, onClose)}
          <nav ref={chips} aria-label="Categorias" style={{ flex: "none", position: "relative", display: "flex", gap: 7, padding: "10px 14px", overflowX: "auto", scrollbarWidth: "none", borderBottom: "1px solid var(--line)" }}>
            {cats.map((c) => <button key={c.name} type="button" className="btn" aria-pressed={!term && cat === c.name} onClick={() => jump(c.name)} style={{ flex: "none", height: 44, padding: "0 16px", borderRadius: 12, fontSize: 14.5, fontWeight: 600, ...(!term && cat === c.name ? { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" } : { color: "var(--fg-2)" }) }}>{c.name}</button>)}
          </nav>
          <PdvSearch value={q} onChange={setQ} height={48} style={{ flex: "none", margin: "12px 14px 0" }} />
          {menu}
          {count > 0 && (
            <div style={{ flex: "none", padding: "10px 14px calc(14px + env(safe-area-inset-bottom))", background: "var(--bg-1)", borderTop: "1px solid var(--line)" }}>
              <button type="button" className="btn tnum" data-variant="primary" onClick={() => setReview(true)} style={{ width: "100%", height: 56, padding: "0 18px", gap: 10, borderRadius: 14, fontSize: 16 }}>
                <span style={{ minWidth: 28, height: 28, padding: "0 8px", borderRadius: 9, background: "var(--accent-fg)", color: "var(--accent-bright)", display: "grid", placeItems: "center" }}>{count}</span>
                <span style={{ flex: 1, textAlign: "left" }}>Conferir pedido</span><span>{_pdvBRL(total)}</span>
              </button>
            </div>
          )}
        </>
      )}
      {options}
    </PdvFull>
  );
  return (
    <PdvFull label={`Pedido · ${tab.label}`}>
      {head(tab.label, `Novo pedido · conta em ${_pdvBRL(tab.total)}`, onClose, <PdvSearch value={q} onChange={setQ} style={{ flex: "0 1 420px" }} />)}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        <nav aria-label="Categorias" style={{ flex: "none", width: 216, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4, padding: "14px 10px", borderRight: "1px solid var(--line)" }}>
          {cats.map((c) => {
            const on = !term && cat === c.name;
            return (
              <button key={c.name} type="button" aria-pressed={on} onClick={() => jump(c.name)} style={{ flex: "none", display: "flex", alignItems: "center", gap: 11, minHeight: 58, padding: "6px 10px 6px 7px", border: 0, borderRadius: 12, fontFamily: "inherit", fontSize: 14, fontWeight: 600, lineHeight: 1.2, textAlign: "left", cursor: "pointer", background: on ? "var(--fg-0)" : "transparent", color: on ? "var(--bg-1)" : "var(--fg-2)" }}>
                <PdvImg path={c.photo} name={c.name} style={{ width: 46, height: 46, borderRadius: 9 }} /><span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{c.name}</span>
              </button>
            );
          })}
        </nav>
        {menu}
        <aside aria-label="Itens do pedido" style={{ flex: "none", width: "clamp(300px, 27vw, 380px)", display: "flex", flexDirection: "column", background: "var(--bg-1)", borderLeft: "1px solid var(--line)" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", padding: "18px 20px 12px" }}><PdvH2 style={{ fontSize: 18 }}>Pedido</PdvH2><span className="tnum" style={{ fontSize: 14, color: "var(--fg-3)" }}>{nItems}</span></div>
          {who}
          {cartList}
          {foot}
        </aside>
      </div>
      {options}
    </PdvFull>
  );
}

// =====================================================================
// Cozinha
// =====================================================================
function _pdvBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.frequency.value = 880; gain.gain.value = 0.25;
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.35);
    osc.onended = () => ctx.close();
  } catch { /* navegador sem áudio: segue só o visual */ }
}

// Tela da cozinha: a área se divide pelos pedidos em produção e nunca sobra espaço vazio.
// Escolhe as colunas que deixam cada pedido maior (pedido longo pede cartão mais alto); a última linha se estica.
// room: vagas ao todo; a comanda grande abre em 2 lugares (em 2 colunas) quando sobra vaga e, até lá, rola.
// slots (aba Cozinha): a área se divide pelo limite de pedidos, e a vaga livre guarda o lugar dela.
// fit (tela cheia e tablet): nada de rolar a grade, todos os lugares cabem na tela.
function PdvKdsGrid({ d, orders, room, print, slots = 0, fit }) {
  const ref = useRef(null);
  const [cols, setCols] = useState(1);
  const wide = pdvWide(orders, room), used = orders.length + wide.size;
  const free = orders.length ? Math.max(0, slots - used) : 0;
  const crowd = fit && used >= 5; // 5 ou mais na tela: menos espaço entre os cartões e dentro deles
  const n = used + free, gap = crowd ? 10 : 14;
  const spans = [...orders.map((o) => (wide.has(o.id) ? 2 : 1)), ...Array(free).fill(1)].join("");
  const rowsOf = (c) => { let rows = 1, at = 0; for (const s of spans) { const w = Math.min(Number(s), c); if (at + w > c) { rows++; at = 0; } at += w; } return rows; };
  const rows = rowsOf(cols);
  const need = 150 + 32 * Math.max(3, ...orders.map((o) => {
    const lines = o.items.reduce((s, i) => s + 1 + (i.notes ? 1 : 0) + (i.options?.length ? 1 : 0), o.notes ? 1 + Math.ceil(o.notes.length / 40) : 0);
    return wide.has(o.id) ? Math.ceil(lines / 2) : pdvBig(o) ? Math.min(lines, 12) : lines;
  }));
  useEffect(() => {
    const calc = () => {
      const { offsetWidth: w, clientHeight: h } = ref.current; // offset: a barra de rolagem não muda a conta
      const score = (c) => Math.min(w / c / 300, h / rowsOf(c) / need);
      let best = 1;
      for (let c = 2; c <= n && w / c >= 215; c++) if (score(c) > score(best)) best = c;
      setCols(n <= 4 && w / n >= 215 ? n : best); // até 4 cabem em pé, uma do lado da outra
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [spans, need]);
  const cell = (span = 1) => ({ flex: `${span} 1 calc((100% - ${(cols - 1) * gap}px) / ${cols} * ${span} + ${(span - 1) * gap}px - 1px)`, height: `calc((100% - ${(rows - 1) * gap}px) / ${rows})` });
  return (
    <div ref={ref} style={{ flex: 1, minHeight: 0, overflowY: slots ? "auto" : undefined }}>
      <div style={{ height: "100%", minHeight: slots && !fit && rows > 1 ? rows * Math.min(440, need + 20) : undefined, display: "flex", flexWrap: "wrap", alignContent: "flex-start", gap }}>
        {orders.map((o) => <PdvKdsTicket key={o.id} d={d} o={o} detail={!!slots} print={print} wide={wide.has(o.id)} low={crowd && rows > 1} wrap={crowd && rows === 1} style={cell(wide.has(o.id) ? Math.min(2, cols) : 1)} />)}
        {Array.from({ length: free }, (_, i) => <div key={i} style={{ ...cell(), boxSizing: "border-box", display: "grid", placeItems: "center", padding: 16, fontSize: 18, color: "var(--fg-3)", border: "1.5px dashed var(--line-strong)", borderRadius: 20 }}>Vaga livre</div>)}
        {n === 0 && <div style={{ flex: 1, height: "100%", display: "flex" }}><PdvCalm d={d} fill times title="Cozinha livre">O próximo pedido aparece aqui e toca um aviso.</PdvCalm></div>}
      </div>
    </div>
  );
}

// Item que mudou de mesa: a cozinha vê para onde foi ou de onde veio, e não faz o prato de novo.
const PdvMoved = ({ i, style }) => (i.moved_to || i.moved_from)
  ? <span style={{ display: "block", fontWeight: 700, ...style }}><span style={{ display: "inline-block" /* não herda o riscado */ }}>{i.moved_to ? `Foi para ${i.moved_to}` : `Veio de ${i.moved_from}`}</span></span> : null;

// Observação geral do pedido; na Neemo, também o horário marcado (as do item já aparecem no item).
const _pdvNoteRows = (tab, o) => { const n = tab?.neemo; return [n?.scheduled && `Agendado: ${n.scheduled}`, n?.notes, o?.notes].filter(Boolean); };
const PdvOrderNote = ({ tab, o }) => {
  const rows = _pdvNoteRows(tab, o);
  return rows.length > 0 && <div style={{ gridColumn: "1 / -1", padding: "0.35em 0.6em", borderRadius: "0.4em", background: "var(--attn)", color: "var(--attn-fg)", fontSize: "0.85em", fontWeight: 700, lineHeight: 1.3, overflowWrap: "anywhere" }}>{rows.map((t) => <span key={t} style={{ display: "block" }}>{t}</span>)}</div>;
};

const _pdvReady = { background: "#a5c715", borderColor: "#a5c715", color: "#1d1d1b" }; // o verde de "Prato pronto" do salão

// Nos 2 primeiros minutos em produção, o selo fica no lugar do tempo de espera.
const _pdvIsNew = (o) => _pdvMin(o.started_at || o.created_at) < 2;
const PdvNew = ({ style }) => <span style={{ flex: "none", padding: "0.3em 0.65em", borderRadius: "0.5em", background: "#1d1d1b", color: "#fff", fontWeight: 800, letterSpacing: "0.02em", lineHeight: 1, ...style }}>Novo</span>;


// Item na cozinha: nome alinhado à esquerda e a quantidade depois, em destaque quando é mais de um.
// Embaixo, só o que o cliente escolheu, sem o nome do grupo ("Escolha o sabor").
const PdvKdsQty = ({ n }) => <b className="tnum" style={{ whiteSpace: "nowrap", fontWeight: 800, ...(n > 1 ? { padding: "0 0.35em", borderRadius: "0.3em", background: "var(--fg-0)", color: "var(--bg-1)" } : {}) }}>{n}x</b>;
const _pdvKeep = (t) => String(t ?? "").replace(/\([^)]*\)/g, (m) => m.replace(/ /g, "\u00a0")); // "(2 und)" não quebra no meio
// Tocar no item abre as fotos do prato.
function PdvKdsItem({ d, i, style }) {
  const [photos, setPhotos] = useState(null);
  return (
    <div style={{ minWidth: 0, lineHeight: 1.25, color: i.cancelled_at ? "var(--fg-3)" : "var(--fg-0)", textDecoration: i.cancelled_at ? "line-through" : undefined, ...style }}>
      <button type="button" title="Ver foto" onClick={() => setPhotos(pdvDishPhotos(d.items.find((x) => x.id === i.item_id), i))} style={{ display: "block", width: "100%", margin: 0, padding: 0, border: 0, background: "none", font: "inherit", color: "inherit", textAlign: "left", textDecoration: "inherit", cursor: "pointer" }}>
        <span data-name="" style={{ display: "block", fontWeight: 700 }}>{_pdvKeep(i.name)} <PdvKdsQty n={i.qty} /></span>
        {i.options?.length > 0 && <span style={{ display: "block", fontSize: "0.88em", fontWeight: 500, color: "var(--fg-1)" }}>{i.options.map((x, k) => <span key={k}><span style={{ display: "inline-block" }}>{_pdvKeep(x.name)}{x.qty > 1 && <> <PdvKdsQty n={x.qty} /></>}{k < i.options.length - 1 && ","}</span> </span>)}</span>}
      </button>
      {i.notes && <span style={{ display: "table", marginTop: "0.2em", padding: "0.1em 0.45em", borderRadius: "0.35em", background: "var(--attn)", color: "var(--attn-fg)", fontSize: "0.88em", fontWeight: 700 }}>{i.notes}</span>}
      <PdvMoved i={i} style={{ fontSize: "0.85em" }} />
      {photos && <PdvDishPhotos name={i.name} photos={photos} onClose={() => setPhotos(null)} />}
    </div>
  );
}

// Fotos grandes do prato, lado a lado quando são vários sabores. Um toque em qualquer lugar fecha.
function PdvDishPhotos({ name, photos, onClose }) {
  const [opened] = useState(Date.now);
  const close = () => { if (Date.now() - opened > 400) onClose(); }; // o segundo toque de um toque duplo não fecha
  useEffect(() => {
    const key = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const cols = Math.ceil(Math.sqrt(photos.length * Math.max(0.5, window.innerWidth / window.innerHeight) * 0.8)), n = Math.min(photos.length, Math.max(1, cols));
  const rows = Math.ceil(photos.length / n);
  return ReactDOM.createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Foto de ${name}`} className="pdv-dark" onClick={close} style={{ position: "fixed", inset: 0, zIndex: 300, boxSizing: "border-box", padding: 20, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, background: "rgba(0,0,0,0.85)", color: "#fff", cursor: "pointer", userSelect: "none" }}>
      <b style={{ fontSize: 26, lineHeight: 1.2, textAlign: "center" }}>{name}</b>
      {photos.length === 0 && <span style={{ fontSize: 20 }}>Sem foto cadastrada</span>}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${n}, auto)`, justifyContent: "center", gap: 14 }}>
        {photos.map((x) => (
          <figure key={x.name} style={{ margin: 0, width: `min(calc((100vw - ${40 + 14 * (n - 1)}px) / ${n}), calc((100vh - ${130 + 50 * rows}px) / ${rows}), 560px)` }}>
            <div style={{ position: "relative", aspectRatio: "1", borderRadius: 18, overflow: "hidden", background: "#2a2a2a", display: "grid", placeItems: "center", fontSize: 16 }}>Carregando…<img src={_pdvPhoto(x.photo)} alt={x.name} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} /></div>
            {photos.length > 1 && <figcaption style={{ paddingTop: 8, fontSize: 19, fontWeight: 700, lineHeight: 1.25, textAlign: "center" }}>{x.name}</figcaption>}
          </figure>
        ))}
      </div>
      <span style={{ fontSize: 16, opacity: 0.8 }}>Toque para fechar</span>
    </div>, document.body);
}

// Cartão da tela da cozinha: a letra é a maior que cabe; só encolhe quando o pedido é longo.
// detail (aba Cozinha): mostra também número, hora e quem pediu. print: botão de imprimir, só no PDV.
// wide: comanda grande aberta, com os itens em 2 colunas. Grande e ainda fechada (waiting): letra legível e rolagem.
// low: cartão baixo (duas linhas de cartões cheias): cabeçalho e margens menores, sobra mais para os itens.
// wrap: cartão estreito (5 ou mais lado a lado): letra até 18.
function PdvKdsTicket({ d, o, detail, print, wide, low, wrap, style }) {
  const waiting = !wide && pdvBig(o), least = waiting ? 18 : 12;
  const body = useRef(null);
  const [more, setMore] = useState(false);
  const text = JSON.stringify([o.notes, o.items.map((i) => [i.qty, i.name, i.options, i.notes, i.cancelled_at, i.moved_to])]);
  useEffect(() => {
    const el = body.current;
    let live = true;
    const fit = () => {
      if (!live) return;
      const fits = (px) => { el.style.fontSize = px + "px"; return el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth; };
      const biggest = (ok, lo, hi) => { while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (ok(mid)) lo = mid; else hi = mid - 1; } return lo; };
      const top = Math.max(least, Math.min(wrap ? 18 : 30, Math.floor(el.clientWidth / 7)));
      // Cada nome em uma linha, com a letra de 18 a 30. Se não der, o nome quebra (nunca é cortado) com letra até 24.
      el.classList.remove("pdv-tight");
      el.classList.add("pdv-one");
      let lo = biggest(fits, 17, Math.max(17, top));
      if (lo < 18) {
        el.classList.remove("pdv-one");
        const size = () => biggest(fits, least, Math.min(24, top));
        lo = size();
        if (lo < 18) { el.classList.add("pdv-tight"); lo = size(); } // pedido grande: antes de a letra ficar pequena, sai o espaço entre os itens
      } else if (lo > 18) lo--; // scrollWidth arredonda
      setMore(!fits(lo)); // no mínimo e ainda maior que o cartão: rola, com aviso
    };
    fit();
    document.fonts?.ready.then(fit);
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => { live = false; ro.disconnect(); };
  }, [text, wide, least, wrap]);
  const min = _pdvMin(o.created_at), late = min >= PDV_LATE, slow = !late && min >= PDV_SLOW;
  const time = min < 100 ? [min, "min"] : [_pdvAgo(o.created_at), ""];
  return (
    <article className="pdv-paper" style={{ containerType: "size", minWidth: 0, boxSizing: "border-box", overflow: "hidden", borderRadius: 20, background: "var(--bg-1)", border: `2px solid ${late ? "var(--crit)" : "var(--line-strong)"}`, display: "flex", flexDirection: "column", ...style }}>
      <div style={{ flex: "none", display: "flex", alignItems: "center", gap: 10, padding: low ? "4px 12px" : "clamp(8px, 2cqh, 18px) clamp(12px, 4cqw, 26px)", background: late ? "var(--crit)" : slow ? "var(--attn)" : "var(--bg-3)", color: late ? "var(--on-tone)" : slow ? "var(--attn-fg)" : "var(--fg-0)" }}>
        <h3 style={{ margin: 0, flex: 1, minWidth: 0, fontSize: "clamp(22px, min(11cqw, 11cqh), 60px)", fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.1, overflowWrap: "break-word", ...(low ? { display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 8 } : {}) }}>{o.tab?.label}{_pdvAhead(o) && <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: "clamp(14px, 0.42em, 24px)", letterSpacing: 0 }}><PdvIc d="up" size={18} w={2.8} />Prioridade</span>}{detail && <span className="tnum" style={{ display: "block", flex: "1 1 130px", fontSize: "clamp(12.5px, 3.4cqw, 18px)", fontWeight: 400, letterSpacing: 0, lineHeight: 1.3 }}>Nº {o.number} · {_pdvTime(o.created_at)} · {o.sector} · {_pdvWho(o)}</span>}</h3>
        {_pdvIsNew(o) ? <PdvNew style={{ fontSize: "clamp(18px, min(7.5cqw, 9cqh), 40px)" }} /> : <span className="tnum" style={{ fontSize: "clamp(28px, min(13cqw, 13cqh), 76px)", fontWeight: 700, letterSpacing: "-0.04em", lineHeight: 1, whiteSpace: "nowrap" }}>{time[0]}{time[1] && <span style={{ fontSize: "0.42em", fontWeight: 500, letterSpacing: 0 }}> {time[1]}</span>}</span>}
      </div>
      <div ref={body} style={{ flex: 1, minHeight: 0, overflow: "auto", display: "grid", ...(wide ? { gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gridTemplateRows: `repeat(${Math.ceil(o.items.length / 2) + (_pdvNoteRows(o.tab, o).length ? 1 : 0)}, auto)`, gridAutoFlow: "column" } : { gridTemplateColumns: "minmax(0, 1fr)" }), alignContent: "start", gap: "0.55em", padding: low ? "4px 12px" : "clamp(8px, 2.5cqh, 22px) clamp(12px, 4cqw, 26px)" }}>
        <PdvOrderNote tab={o.tab} o={o} />
        {o.items.map((i) => <PdvKdsItem key={i.id} d={d} i={i} />)}
      </div>
      <div style={{ position: "relative", flex: "none", display: "flex", gap: 8, padding: low ? "3px 8px 6px" : "clamp(6px, 1.5cqh, 14px) clamp(10px, 3cqw, 20px) clamp(8px, 2cqh, 20px)" }}>
        <CkBusyButton variant="primary" style={{ flex: 1, height: "clamp(44px, 12cqh, 92px)", justifyContent: "center", fontSize: "clamp(17px, min(6cqw, 5cqh), 32px)", fontWeight: 700, borderRadius: 14, ..._pdvReady }} onClick={() => d.run("status", { order: o.id, status: "ready" })}>Marcar pronto</CkBusyButton>
        {detail && print && <button type="button" className="btn" aria-label="Imprimir pedido" title="Imprimir pedido" style={{ width: "clamp(52px, 12cqh, 92px)", height: "clamp(44px, 12cqh, 92px)", padding: 0, justifyContent: "center", borderRadius: 14 }} onClick={() => pdvPrintOrder(o)}><PdvIc d="print" size={22} /></button>}
        {more && <span style={{ position: "absolute", right: 10, bottom: "100%", display: "inline-flex", alignItems: "center", height: 26, padding: "0 10px", borderRadius: 9, background: "var(--fg-0)", color: "var(--bg-1)", fontSize: 13.5, fontWeight: 700, pointerEvents: "none" }}>Tem mais: role ↓</span>}
      </div>
    </article>
  );
}

// Pedido em produção no celular: cartão grande com o tempo de espera do cliente e o botão de pronto.
function PdvTicket({ d, o, print }) {
  const min = _pdvMin(o.created_at), late = min >= PDV_LATE, slow = !late && min >= PDV_SLOW;
  const time = min < 100 ? [min, "min"] : [_pdvAgo(o.created_at), ""];
  return (
    <article className="pdv-paper" style={{ overflow: "hidden", borderRadius: 20, background: "var(--bg-1)", border: `2px solid ${late ? "var(--crit)" : "var(--line)"}`, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: late ? "var(--crit)" : slow ? "var(--attn)" : "var(--bg-3)", color: late ? "var(--on-tone)" : slow ? "var(--attn-fg)" : "var(--fg-0)" }}>
        <div style={{ flex: 1, minWidth: 0, lineHeight: 1.25 }}>
          <h3 style={{ margin: 0, fontSize: 24, fontWeight: 800, letterSpacing: "-0.035em", overflowWrap: "anywhere" }}>{o.tab?.label}</h3>
          <span className="tnum" style={{ fontSize: 12.5 }}>Nº {o.number} · {_pdvTime(o.created_at)} · {o.sector} · {_pdvWho(o)}</span>
          {_pdvAhead(o) && <span style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 13, fontWeight: 700 }}><PdvIc d="up" size={14} w={2.6} />Prioridade</span>}
        </div>
        {_pdvIsNew(o) ? <PdvNew style={{ fontSize: 20 }} /> : <span className="tnum" style={{ fontSize: 36, fontWeight: 800, letterSpacing: "-0.045em", lineHeight: 1, whiteSpace: "nowrap" }}>{time[0]}{time[1] && <span style={{ fontSize: 14, fontWeight: 500, letterSpacing: 0 }}> {time[1]}</span>}</span>}
      </div>
      <div style={{ flex: 1, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", alignContent: "start", gap: 10, padding: 14 }}>
        <PdvOrderNote tab={o.tab} o={o} />
        {o.items.map((i) => <PdvKdsItem key={i.id} d={d} i={i} style={{ fontSize: 18 }} />)}
      </div>
      <div style={{ display: "flex", gap: 8, padding: "0 14px 14px" }}>
        <CkBusyButton variant="primary" style={{ flex: 1, height: 54, justifyContent: "center", fontSize: 17, fontWeight: 700, borderRadius: 14, ..._pdvReady }} onClick={() => d.run("status", { order: o.id, status: "ready" })}>Marcar pronto</CkBusyButton>
        {print && <button type="button" className="btn" aria-label="Imprimir pedido" title="Imprimir pedido" style={{ width: 52, height: 52, padding: 0, justifyContent: "center", borderRadius: 12 }} onClick={() => pdvPrintOrder(o)}><PdvIc d="print" size={19} /></button>}
      </div>
    </article>
  );
}

// Liga ou tira a prioridade de um pedido que está na fila.
const PdvPriority = ({ d, o }) => (
  <CkBusyButton style={{ minHeight: 44, justifyContent: "center", ...(o.priority_at ? { color: "var(--fg-2)" } : { fontWeight: 600 }) }}
    onClick={() => d.run("priority", { order: o.id, on: !o.priority_at }, o.priority_at ? `Nº ${o.number} voltou para a ordem de chegada` : `Nº ${o.number} é o próximo da fila`)}>
    <PdvIc d={o.priority_at ? "x" : "up"} size={15} w={2.2} /> {o.priority_at ? "Tirar prioridade" : "Dar prioridade"}
  </CkBusyButton>
);

// Quadro "Total a preparar" no alto da cozinha: desligado porque a equipe não usa. true = volta.
const PDV_KDS_SUM = false;

// Cozinha (KDS): no máximo kds_slots pedidos em produção por setor. O banco inicia o próximo
// da fila quando abre uma vaga; aqui só se marca pronto.
// link: aberta pelo endereço próprio da cozinha, sem nenhum controle do caixa. No tablet, a largura toda é das comandas: fila e prontos ficam no PDV.
function PdvKitchen({ d, mobile, full, onFull, link }) {
  const [sector, setSector] = useState(() => { try { return localStorage.getItem("sk_pdv_sector") || "all"; } catch { return "all"; } });
  const [col, setCol] = useState("making"); // celular mostra uma parte por vez
  // Sem novidade no banco a tela não redesenha: isto mantém os minutos andando e tira o selo de novo.
  const [, redraw] = useState(0);
  useEffect(() => { const id = setInterval(() => redraw((n) => n + 1), 10000); return () => clearInterval(id); }, []);
  const pick = (s) => { setSector(s); try { localStorage.setItem("sk_pdv_sector", s); } catch {} };
  const sectors = [...new Set([...d.items.filter((i) => pdvRoute(d.settings.routes, i.category).kds).map((i) => i.sector), ...d.kitchen.map((o) => o.sector)])].sort();
  const current = sector === "all" || sectors.includes(sector) ? sector : "all";
  const orders = d.kitchen.filter((o) => current === "all" || o.sector === current);
  const by = (k) => (a, b) => (a[k] || a.created_at).localeCompare(b[k] || b.created_at);
  const making = pdvMaking(orders);
  const ready = orders.filter((o) => o.status === "ready" && o.tab?.status === "open").sort(by("ready_at")).reverse().slice(0, 12); // os últimos, para desfazer
  const queue = pdvQueue(orders);
  const slots = d.settings.kds_slots, one = sectors.length <= 1 || current !== "all"; // vagas são por setor

  const [showRecent, setShowRecent] = useState(false);
  // Apito quando um pedido entra em produção com a tela aberta; a lista de prontos fecha sozinha.
  const seen = useRef(null);
  const ids = making.map((o) => o.id).join();
  useEffect(() => {
    const now = ids ? ids.split(",") : [];
    if (seen.current && now.some((id) => !seen.current.has(id))) { _pdvBeep(); setShowRecent(false); }
    seen.current = new Set([...(seen.current || []), ...now]);
  }, [ids]);

  // Caixa fechado com pedido do QR code: a cozinha trabalha, com o aviso para abrir o caixa em cima (menos na tela cheia).
  if (!d.cash && !d.kitchen.length) return link
    ? <PdvCalm d={d} fill={!mobile} mobile={mobile} title="O caixa está fechado">Os pedidos aparecem aqui sozinhos e tocam um aviso.</PdvCalm>
    : <PdvOpenCash d={d} mobile={mobile} />;
  const sum = pdvKitchenSum(orders), total = sum.reduce((n, s) => n + s.qty, 0);
  const pos = pdvPlaces(d.kitchen); // o mesmo lugar que aparece na mesa: conta os que estão em produção
  const tight = full && !mobile && making.length >= 5; // muitas comandas: o total vira uma faixa baixa
  const title = (label, n, sub) => <div style={{ display: "flex", alignItems: "baseline", gap: 9 }}><PdvH2 style={{ fontSize: 22, fontWeight: 800, letterSpacing: "-0.035em" }}>{label}</PdvH2><span className="tnum" style={{ fontSize: 14.5, color: "var(--fg-3)" }}>{sub || n}</span></div>;
  const empty = (t) => <div style={{ padding: "26px 16px", textAlign: "center", fontSize: 14, color: "var(--fg-3)", border: "1.5px dashed var(--line-strong)", borderRadius: 16 }}>{t}</div>;
  const lines = (o) => o.items.filter((i) => !i.cancelled_at).map((i) => <PdvKdsItem key={i.id} d={d} i={i} style={{ fontSize: 15 }} />);

  const slotsView = <div title="Quando um fica pronto, o próximo da fila começa sozinho." style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, fontSize: 14, color: "var(--fg-2)" }}>Pedidos ao mesmo tempo{sectors.length > 1 ? ", por setor" : ""} <PdvSlots d={d} /></div>;

  const heldView = pdvHeld(orders, slots).map(({ big, waiting }) => (
    <div key={big[0].id} role="status" style={{ flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "9px 14px", borderRadius: 13, background: "var(--attn)", color: "var(--attn-fg)", fontSize: 16, lineHeight: 1.3 }}>
      <PdvIc d="clock" size={20} w={2.2} />
      <span><b>{big.map((o) => `${o.tab?.label} (${o.items.filter((i) => !i.cancelled_at).length} itens)`).join(" e ")}</b> {big.length > 1 ? "ocupam" : "ocupa"} 2 vagas{big.length > 1 ? " cada" : ""} e {big.length > 1 ? "seguram" : "segura"} <b>{waiting} {waiting === 1 ? "pedido" : "pedidos"} na fila</b>. {waiting === 1 ? "Ele entra" : "O próximo entra"} quando abrir espaço.</span>
    </div>
  ));

  const makingView = !mobile ? (
    <section aria-label="Em produção" style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", gap: tight ? 6 : 10 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>{title("Em produção", making.length, (one ? `${making.length} de ${slots}` : `${making.length} · até ${slots} por setor`) + (link && queue.length ? ` · ${queue.length} na fila` : ""))}</div>
        {link && <CkBusyButton style={{ height: 46, borderRadius: 13, fontWeight: 600 }} onClick={() => setShowRecent(true)}><PdvIc d="check" size={16} w={2.2} /> Prontos</CkBusyButton>}
        {!full && slotsView}
        {!full && <button type="button" className="btn" data-variant="primary" onClick={onFull} style={{ height: 46, borderRadius: 13 }}><PdvIc d="full" size={16} w={2} /> Tela da cozinha</button>}
      </div>
      {heldView}
      <PdvKdsGrid d={d} orders={making} print={!link} fit={full} room={one ? slots : slots * sectors.length} slots={full && !link ? 0 : one ? slots : 1} />
    </section>
  ) : (
    <section aria-label="Em produção" style={{ display: "grid", gap: 14, minWidth: 0, alignContent: "start" }}>
      {!link && slotsView}
      {heldView}
      {making.map((o) => <PdvTicket key={o.id} d={d} o={o} print={!link} />)}
      {making.length === 0 && (queue.length > 0 ? empty("Nada em produção") : <PdvCalm d={d} mobile times title="Cozinha livre">O próximo pedido aparece aqui e toca um aviso.</PdvCalm>)}
    </section>
  );
  const queueView = (
    <section aria-label="Fila" style={{ display: "grid", gap: 10, minWidth: 0, alignContent: "start" }}>
      {!mobile && title("Fila", queue.length)}
      {queue.length === 0 && empty("Fila vazia")}
      {queue.map((o) => (
        <article key={o.id} style={{ ..._pdvCard, padding: 12, display: "grid", gap: 8, borderColor: _pdvAhead(o) ? "var(--attn)" : "var(--line)", borderWidth: 1.5 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className="tnum" aria-label={`Posição ${pos[o.id]}`} style={{ flex: "none", minWidth: 46, height: 44, padding: "0 8px", borderRadius: 13, display: "grid", placeItems: "center", fontSize: 20, fontWeight: 800, letterSpacing: "-0.03em", background: _pdvAhead(o) ? "var(--attn)" : "var(--pw-cream)", color: "#1d1d1b" }}>{pos[o.id]}º</span>
            <div style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}><b style={{ display: "block", fontSize: 18, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--fg-0)", overflowWrap: "anywhere" }}>{o.tab?.label}</b><span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>Nº {o.number}{one ? "" : ` · ${o.sector}`} · há {_pdvAgo(o.created_at)}</span></div>
            {_pdvAhead(o) && <CkPill tone="warn" style={{ height: 24, borderRadius: 8 }}>Prioridade</CkPill>}
          </div>
          <PdvOrderNote tab={o.tab} o={o} />
          <div style={{ display: "grid", gap: 4 }}>{lines(o)}</div>
          {!full && !link && <PdvPriority d={d} o={o} />}
        </article>
      ))}
    </section>
  );
  const readyView = (
    <section aria-label="Prontos" style={{ display: "grid", gap: 10, minWidth: 0, alignContent: "start" }}>
      {!mobile && title("Prontos", ready.length)}
      {ready.length === 0 && empty("Nenhum pedido pronto")}
      {ready.map((o) => (
        <article key={o.id} className="pdv-lime" style={{ ..._pdvCard, borderRadius: 18, padding: 12, display: "grid", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}><b style={{ flex: 1, minWidth: 0, fontSize: 18, fontWeight: 800, letterSpacing: "-0.02em", color: "var(--fg-0)", overflowWrap: "anywhere" }}>{o.tab?.label}</b><span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>Nº {o.number}{o.ready_at ? ` · pronto há ${_pdvAgo(o.ready_at)}` : ""}</span></div>
          {!full && <div style={{ display: "grid", gap: 4 }}>{lines(o)}</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <CkBusyButton style={{ height: 46 }} title="Marcado como pronto sem querer" onClick={() => d.run("status", { order: o.id, status: "preparing" })}>Desfazer</CkBusyButton>
          </div>
        </article>
      ))}
    </section>
  );

  // Tablet da cozinha: os últimos prontos tomam a tela até fechar ou entrar um pedido novo em produção.
  if (showRecent && link && !mobile) {
    const last = d.recent.filter((o) => current === "all" || o.sector === current).slice(0, 12);
    return (
      <section aria-label="Últimos prontos" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>{title("Últimos prontos", last.length)}</div>
          <CkBusyButton style={{ height: 46, borderRadius: 13, fontWeight: 600 }} onClick={() => setShowRecent(false)}><PdvIc d="x" size={16} w={2} /> Fechar</CkBusyButton>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 12, alignContent: "start" }}>
          {last.length === 0 && empty("Nenhum pedido pronto")}
          {last.map((o) => (
            <article key={o.id} style={{ ..._pdvCard, borderRadius: 18, padding: 14, display: "grid", gap: 8, alignContent: "start" }}>
              <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}><b style={{ flex: 1, minWidth: 0, fontSize: 20, fontWeight: 800, letterSpacing: "-0.02em", color: "var(--fg-0)", overflowWrap: "anywhere" }}>{o.tab?.label}</b><span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>Nº {o.number} · há {_pdvAgo(o.ready_at)}</span></div>
              <div style={{ display: "grid", gap: 4 }}>{lines(o)}</div>
            </article>
          ))}
        </div>
      </section>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: tight ? 8 : full ? 12 : 16,...(full ? { flex: 1, minHeight: 0 } : mobile ? {} : { height: "100%", minHeight: 560 }) }}>
      {!d.cash && !full && !link && <div style={{ flex: "none" }}><PdvOpenCash d={d} mobile={mobile} /></div>}
      {sectors.length > 1 && <CkChips style={{ padding: 0, borderBottom: 0 }} value={current} onChange={pick} tabs={[{ id: "all", label: "Todos os setores" }, ...sectors.map((s) => ({ id: s, label: s }))]} />}
      {mobile && <CkSeg full ariaLabel="Situação" value={col} onChange={setCol} options={[{ id: "making", label: "Em produção", count: making.length }, { id: "queue", label: "Fila", count: queue.length }, { id: "ready", label: "Prontos", count: ready.length }]} />}
      {PDV_KDS_SUM && (sum.length > 0 || !mobile) && (
        <section aria-label="Total a preparar" className={full ? "pdv-kds-sum" : undefined} style={{ ..._pdvCard, flex: "none", display: "flex", flexDirection: tight ? "row" : "column", alignItems: tight ? "center" : undefined, gap: 10, maxHeight: tight ? "16vh" : "28vh", boxSizing: "border-box", padding: mobile ? 12 : tight ? "5px 12px" :"12px 16px 16px" }}>
          {title(tight ? "Total" : "Total a preparar", 0, sum.length ? `${total} ${total === 1 ? "item" : "itens"}${tight ? "" : " em produção"}` : tight ? "" : "Nenhum item em produção")}
          {sum.length > 0 && <div style={{ minHeight: 0, overflowY: "auto", ...(tight ? { flex: 1, alignSelf: "stretch", display: "flex", flexWrap: "wrap", alignContent: "safe center" } : { display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${mobile ? "100%" : "230px"}, 1fr))` }), gap: tight ? 5 : 8 }}>
            {sum.map((s) => (
              <div key={s.name} style={{ display: "flex", alignItems: "center", gap: tight ? 6 : 12, minHeight: mobile ? 44 : tight ? 30 : 60, boxSizing: "border-box", padding: tight ? "2px 9px" : "6px 14px", borderRadius: tight ? 9 : 13, background: "var(--bg-2)" }}>
                <b className="tnum" style={{ flex: "none", minWidth: tight ? 0 : 40, fontSize: mobile ? 24 : tight ? 19 : 32, fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1, color: "var(--accent-bright)" }}>{s.qty}x</b>
                <span style={{ minWidth: 0, fontSize: mobile ? 16 : tight ? 14 : 18, fontWeight: 600, lineHeight: 1.2, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{s.name}</span>
              </div>
            ))}
          </div>}
        </section>
      )}
      {mobile ? { making: makingView, queue: queueView, ready: readyView }[col] : (
        <div className="pdv-kds">{makingView}{!link && <div className="pdv-kds-side">{queueView}{readyView}</div>}</div>
      )}
    </div>
  );
}

// Quantos pedidos a cozinha faz ao mesmo tempo. No máximo 6: o que cabe inteiro no tablet da cozinha (o banco também recusa mais).
const PDV_MAX_SLOTS = 6;
function PdvSlots({ d }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const n = d.settings.kds_slots;
  const change = async (v) => {
    if (lock.current || v < 1 || v > PDV_MAX_SLOTS) return;
    lock.current = true; setBusy(true);
    try { if (await d.run("kds_slots", { slots: v }, `A cozinha faz ${v} ${v === 1 ? "pedido" : "pedidos"} ao mesmo tempo`)) await d.reloadCatalog(); }
    finally { lock.current = false; setBusy(false); }
  };
  const btn = (label, d2, v, off) => <button type="button" aria-label={label} disabled={off || busy} onClick={() => change(v)} style={{ ..._pdvStep, opacity: off || busy ? 0.35 : 1 }}><PdvIc d={d2} size={16} w={2} /></button>;
  return (
    <span role="group" aria-label="Pedidos ao mesmo tempo" aria-busy={busy} style={{ flex: "none", display: "inline-flex", alignItems: "center", border: "1px solid var(--line-strong)", borderRadius: 11, background: "var(--bg-1)" }}>
      {btn("Fazer um a menos", "minus", n - 1, n <= 1)}
      <b className="tnum" style={{ minWidth: busy ? 92 : 30, textAlign: "center", fontSize: busy ? 13 : 19, color: "var(--fg-0)" }}>{busy ? "Carregando…" : n}</b>
      {btn("Fazer um a mais", "plus", n + 1, n >= PDV_MAX_SLOTS)}
    </span>
  );
}

// Tela da cozinha para monitor ou tablet: tela cheia, sem os controles do caixa, e sem apagar.
// Sem onClose (link da cozinha) não há para onde sair: no lugar fica o botão de tela cheia, que o navegador só libera com um toque.
// No link, quem tem o módulo Requisições abre a mesma tela da loja (aba do PDV) por cima; a cozinha segue montada para apitar pedido novo.
function PdvKds({ d, mobile, onClose }) {
  const isFull = usePdvFull();
  const [req, setReq] = useState(false);
  const canReq = !onClose && window.getAllowedModules(getSession()).includes("requests");
  const making = pdvMaking(d.kitchen).length;
  useEffect(() => {
    let wake = null, off = false;
    const hold = () => { if (!document.hidden) navigator.wakeLock?.request("screen").then((w) => { if (off) w.release(); else wake = w; }).catch(() => {}); };
    if (onClose) document.documentElement.requestFullscreen?.().catch(() => {}); // sem permissão, fica só por cima do sistema
    hold();
    document.addEventListener("visibilitychange", hold); // o navegador solta a trava ao trocar de aba
    return () => { off = true; document.removeEventListener("visibilitychange", hold); wake?.release().catch(() => {}); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  }, []);
  return (
    <PdvFull label="Tela da cozinha">
      <header style={{ flex: "none", display: "flex", alignItems: "center", gap: 14, padding: mobile ? "8px 14px 8px 18px" : "4px 14px 4px 18px", background: "var(--bg-1)", borderBottom: "1px solid var(--line)" }}>
        <h1 style={{ margin: 0, flex: 1, fontSize: 24, fontWeight: 600, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>{req ? "Requisições" : "Cozinha"}</h1>
        {d.stale && <span role="status" style={{ fontSize: 15, fontWeight: 600, color: "var(--crit)" }}>Sem conexão: a fila pode estar desatualizada</span>}
        {canReq && (req
          ? <CkBusyButton variant="primary" style={{ height: 46, fontWeight: 600 }} onClick={() => setReq(false)}><PdvIc d="back" size={16} w={2} /> Voltar para a cozinha{making > 0 ? ` · ${making} em produção` : ""}</CkBusyButton>
          : <CkBusyButton style={{ height: 46, fontWeight: 600 }} onClick={() => { if (mobile) window.location.hash = "/mobile"; else setReq(true); }}><PdvIc d="plus" size={16} w={2} /> Requisição</CkBusyButton>)}
        {onClose
          ? <button type="button" className="btn" onClick={onClose} style={{ height: 46 }}><PdvIc d="x" size={16} w={2} /> Sair da tela da cozinha</button>
          : !isFull && document.fullscreenEnabled && <CkBusyButton style={{ height: 46 }} onClick={() => document.documentElement.requestFullscreen().catch(() => {})}><PdvIc d="full" size={16} w={2} /> Tela cheia</CkBusyButton>}
      </header>
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflowY: !mobile && (req || d.cash || d.kitchen.length) ? "hidden" : "auto", padding: mobile ? "12px 16px 16px" : "8px 12px 10px" }}><PdvKitchen d={d} full={!mobile} mobile={mobile} link={!onClose} />
        {req && <div className="pdv-dark pdv-requests" style={{ position: "absolute", inset: 0, zIndex: 1 }}><window.Requests scope="all" pdv /></div>}
      </div>
    </PdvFull>
  );
}

// Endereço próprio da cozinha (#/cozinha): só esta tela, sem o resto do PDV nem o menu do sistema.
function PdvKitchenLink() {
  const d = usePdvData();
  // Só celular: o useIsMobile também pega tablet, e o da cozinha usa a tela do computador. Girar ou imprimir não troca a tela.
  const small = () => Math.min(window.screen.width, window.screen.height, window.innerWidth) <= 480;
  const [mobile, setMobile] = useState(small);
  // O tablet pode abrir com a largura ainda errada: ao aparecer a certa, sai do modo celular. Nunca o contrário.
  useEffect(() => {
    if (!mobile) return;
    const check = () => { if (!small()) setMobile(false); };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [mobile]);
  if (d.loading) return <PageLoading label="Carregando a cozinha…" />;
  if (!d.ready) return <div style={{ padding: 32 }}><PendingFeature variant="block" label="Tela da cozinha" hint="Disponível só nas unidades com o PDV ligado e com o banco de dados online." /></div>;
  return <PdvKds d={d} mobile={mobile} />;
}

// =====================================================================
// Caixa
// =====================================================================
// Conferência de um caixa fechado: contado contra esperado e tudo o que mexeu no dinheiro. Só administrador.
function PdvCashReport({ r, onPrint }) {
  if (r === "error") return <span style={{ fontSize: 14, color: "var(--crit)" }}>Não foi possível carregar a conferência. Feche e abra este caixa de novo.</span>;
  if (!r) return <span style={{ fontSize: 14, color: "var(--fg-3)" }}>Carregando…</span>;
  const head = (t) => <b style={{ marginTop: 10, fontSize: 14, fontWeight: 700, color: "var(--fg-0)" }}>{t}</b>;
  const cell = { textAlign: "right", whiteSpace: "nowrap" };
  const list = (title, rows, sign) => rows.length > 0 && <>{head(`${title} (${rows.length})`)}{rows.map((x, n) => (
    <div key={n} style={{ ..._pdvRow, fontSize: 13.5, color: "var(--fg-1)", lineHeight: 1.35 }}>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{[x.tab, x.name || (x.kind === "supply" ? "Suprimento" : "Sangria")].filter(Boolean).join(" · ")}<span className="tnum" style={{ display: "block", fontSize: 13, color: "var(--fg-3)" }}>{_pdvTime(x.at)} · {x.by || "Sem nome"} · {x.reason || "Sem motivo"}</span></span>
      <span className="tnum" style={{ whiteSpace: "nowrap" }}>{sign ? (x.kind === "supply" ? "+ " : "− ") : ""}{_pdvBRL(x.amount)}</span>
    </div>))}</>;
  return (
    <>
      <PdvLine label="Aberto por" value={r.opened_by || "Sem nome"} />
      <PdvLine label="Fechado por" value={r.closed_by || "Sem nome"} />
      <table className="tnum" style={{ width: "100%", marginTop: 8, borderCollapse: "collapse", fontSize: 13.5, color: "var(--fg-1)" }}>
        <thead><tr style={{ fontSize: 12.5, color: "var(--fg-3)" }}><th style={{ textAlign: "left", fontWeight: 500 }}>Forma</th>{["Esperado", "Contado", "Diferença"].map((t) => <th key={t} style={{ ...cell, fontWeight: 500 }}>{t}</th>)}</tr></thead>
        <tbody>{r.methods.map((m) => {
          const off = m.counted == null ? null : Math.round((m.counted - m.expected) * 100) / 100;
          return <tr key={m.label} style={{ borderTop: "1px solid var(--line-soft)", height: 32 }}><td>{m.label}</td><td style={cell}>{_pdvBRL(m.expected)}</td><td style={cell}>{m.counted == null ? "—" : _pdvBRL(m.counted)}</td>
            <td style={{ ...cell, fontWeight: 700, color: off == null ? "var(--fg-3)" : off === 0 ? "var(--ok)" : off < 0 ? "var(--crit)" : "var(--warn)" }}>{off == null ? "—" : off === 0 ? "Bateu" : `${off < 0 ? "−" : "+"} ${_pdvBRL(Math.abs(off))}`}</td></tr>;
        })}</tbody>
      </table>
      {list("Sangrias e suprimentos", r.moves, true)}
      {list("Itens cancelados", r.cancelled)}
      {list("Itens transferidos", r.moved || [])}
      {list("Pagamentos estornados", r.voided)}
      <CkBusyButton busyLabel="Carregando…" onClick={onPrint} style={{ height: 44, justifyContent: "center", marginTop: 10 }}><PdvIc d="print" size={16} /> Imprimir relatório</CkBusyButton>
    </>
  );
}

function PdvCash({ d, mobile, onOpen }) {
  const [move, setMove] = useState(null);     // supply | withdrawal
  const [closing, setClosing] = useState(false);
  const [counted, setCounted] = useState({}); // por forma de pagamento
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState("");
  const [history, setHistory] = useState([]);
  const loadHistory = async () => {
    if (!d.isAdmin) return; // operador não vê o resultado dos fechamentos
    const { data, error } = await dbPdvClosedSessions(d.tid);
    if (error) window.showToast?.(`Erro ao carregar os caixas fechados: ${error.message}`, { tone: "crit" });
    else setHistory(data);
  };
  const [reports, setReports] = useState({});
  const loadReport = async (id) => {
    if (reports[id] && reports[id] !== "error") return;
    setReports((r) => ({ ...r, [id]: null }));
    const { data, error } = await dbPdvCall(d.tid, "cash_report", { session: id });
    setReports((r) => ({ ...r, [id]: error ? "error" : data }));
  };
  useEffect(() => { loadHistory(); setCounted({}); }, [d.cash?.id]);

  const payments = d.tabs.flatMap((t) => t.payments).filter((p) => !p.voided_at);
  const received = payments.reduce((s, p) => s + Number(p.amount), 0);
  const byMethod = d.methods.map((m) => { const list = payments.filter((p) => p.payment_method_id === m.id); return { ...m, n: list.length, total: list.reduce((s, p) => s + Number(p.amount), 0) }; }).filter((m) => m.total > 0).sort((a, b) => b.total - a.total);
  const cash = byMethod.find((m) => m.slug === "dinheiro");
  const moves = d.moves.reduce((s, m) => s + (m.kind === "supply" ? 1 : -1) * Number(m.amount), 0);
  const expected = Math.round((Number(d.cash?.opening_amount || 0) + (cash?.total || 0) + moves) * 100) / 100;
  const sum = (list, k) => list.reduce((s, t) => s + t[k], 0);
  const amount = pdvMoney(value);
  // Caixa cego: a contagem é feita sem mostrar o esperado nem a diferença, também para o administrador.
  const drawerMethod = d.methods.find((m) => m.slug === "dinheiro"), others = d.methods.filter((m) => m.slug !== "dinheiro");
  const money = (m) => ((counted[m.slug] || "").trim() ? pdvMoney(counted[m.slug]) : m === drawerMethod ? null : 0);
  const count = drawerMethod ? money(drawerMethod) : 0, wrong = others.some((m) => money(m) == null);
  const ticket = pdvTicket(d.closed), served = d.closed.filter((t) => t.subtotal > 0).length;
  const startMove = (kind) => { setValue(""); setNotes(""); setMove(kind); };
  const paidWith = (t) => { if (!d.isAdmin) return null; const l = [...new Set(t.payments.filter((p) => !p.voided_at).map((p) => d.methodById[p.payment_method_id]?.label || "Outro"))]; return l.length > 1 ? `${l.length} formas` : l[0] || "Sem cobrança"; };
  const hero = (label, v) => <div style={{ minWidth: 0, padding: "12px 14px", borderRadius: 16, background: "var(--bg-2)" }}><div style={{ fontSize: 13.5, color: "var(--fg-3)" }}>{label}</div><div className="tnum" style={{ color: "var(--fg-0)", fontSize: 23, fontWeight: 700, letterSpacing: "-0.035em", lineHeight: 1.2 }}>{v}</div></div>;
  const tints = ["#ffdb70", "#f4951b", "#a5c715", "#f7d9c4", "#dd0c15", "#fff6ea"];
  const plates = (t) => [...new Set(t.orders.flatMap((o) => o.items).filter((i) => !i.cancelled_at).map((i) => d.photoOf[i.item_id]).filter(Boolean))].slice(0, mobile ? 1 : 3);
  const drawer = (label, note, v) => <div className="tnum" style={{ display: "flex", alignItems: "baseline", gap: 10, padding: "9px 0", borderTop: "1px solid var(--line-soft)", fontSize: 14 }}><span style={{ flex: 1, minWidth: 0, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{label} <span style={{ fontSize: 13, color: "var(--fg-3)" }}>{note}</span></span><span style={{ fontWeight: 500, color: "var(--fg-0)", whiteSpace: "nowrap" }}>{v}</span></div>;
  const step = (n, on, children) => <li style={{ display: "flex", gap: 12 }}><span className="tnum" style={{ flex: "none", width: 28, height: 28, borderRadius: "50%", background: on ? "var(--attn)" : "var(--bg-3)", color: on ? "var(--attn-fg)" : "var(--fg-0)", display: "grid", placeItems: "center", fontWeight: 700, fontSize: 14 }}>{n}</span><div style={{ flex: 1, minWidth: 0, display: "grid", gap: 8, paddingTop: 3 }}>{children}</div></li>;
  const strong = { fontSize: 14, fontWeight: 600, color: "var(--fg-0)" };
  const pad = { ..._pdvCard, borderRadius: 22, padding: "18px 20px" };

  const previous = d.isAdmin && (
    <section style={{ ..._pdvCard, overflow: "hidden" }}>
      <PdvH2 style={{ padding: "18px 20px 12px" }}>Caixas anteriores</PdvH2>
      {history.length === 0 && <div style={{ padding: "0 20px 20px", fontSize: 14, color: "var(--fg-3)" }}>Nenhum caixa fechado ainda.</div>}
      {history.map((s) => {
        const off = Number(s.counted_cash) - Number(s.expected_cash), ok = Math.abs(off) < 0.01;
        return (
          <details key={s.id} onToggle={(e) => e.currentTarget.open && loadReport(s.id)} style={{ borderTop: "1px solid var(--line-soft)", padding: "0 20px" }}>
            <summary className="tnum" style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 56, cursor: "pointer", fontSize: 14, listStyle: "none" }}>
              <span style={{ flex: 1, lineHeight: 1.35 }}><b style={{ display: "block", fontWeight: 600, color: "var(--fg-0)" }}>{s.business_date.split("-").reverse().join("/")}</b><span style={{ fontSize: 13, color: "var(--fg-3)" }}>{_pdvTime(s.opened_at)} às {_pdvTime(s.closed_at)}</span></span>
              <span style={{ textAlign: "right", lineHeight: 1.35 }}><b style={{ display: "block", fontWeight: 600, color: "var(--fg-0)" }}>{_pdvBRL(s.summary?.total)}</b><span style={{ fontSize: 13, fontWeight: 600, color: ok ? "var(--ok)" : off < 0 ? "var(--crit)" : "var(--warn)" }}>{ok ? "Bateu" : `${off < 0 ? "Faltou" : "Sobrou"} ${_pdvBRL(Math.abs(off))}`}</span></span>
            </summary>
            <div style={{ display: "grid", gap: 6, padding: "4px 0 14px" }}>
              <PdvLine label={`Consumo (${s.summary?.tabs || 0} contas)`} value={_pdvBRL(s.summary?.subtotal)} />
              {s.summary?.ticket != null && <PdvLine label={`Ticket médio (${s.summary.people} ${s.summary.people === 1 ? "pessoa" : "pessoas"})`} value={_pdvBRL(s.summary.ticket)} />}
              <PdvLine label="Descontos" value={`− ${_pdvBRL(s.summary?.discount)}`} />
              <PdvLine label="Taxa de serviço" value={_pdvBRL(s.summary?.service)} />
              {s.summary?.extra > 0 && <PdvLine label="Recebido a mais (troco ou gorjeta)" value={_pdvBRL(s.summary.extra)} />}
              <PdvCashReport r={reports[s.id]} onPrint={() => pdvPrintCash(d, s, reports[s.id])} />
            </div>
          </details>
        );
      })}
    </section>
  );

  if (!d.cash) return <div style={{ display: "grid", gap: 18 }}><PdvOpenCash d={d} mobile={mobile} />{previous}</div>;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: mobile ? 14 : 18 }}>
      <div style={{ flex: "999 1 500px", minWidth: 0, maxWidth: "100%", display: "grid", gap: mobile ? 14 : 18 }}>
        <section style={{ ..._pdvCard, borderRadius: 24, padding: mobile ? "20px 18px 18px" : "24px 26px 22px", display: "grid", gridTemplateColumns: mobile || !d.isAdmin ? "repeat(2, minmax(0, 1fr))" : "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
          <div style={{ gridColumn: "1 / -1", marginBottom: 6 }}><div style={{ fontSize: 16, color: "var(--fg-2)" }}>{d.isAdmin ? "Recebido neste caixa" : "Contas fechadas"}</div><div className="tnum" style={{ color: "var(--fg-0)", fontSize: mobile ? 48 : "clamp(48px, 5vw, 76px)", fontWeight: 800, letterSpacing: "-0.055em", lineHeight: 1.05 }}>{d.isAdmin ? _pdvBRL(received) : served}</div></div>
          {hero("Em aberto", _pdvBRL(sum(d.open, "due")))}
          {d.isAdmin && hero("Contas fechadas", String(served))}
          {hero("Pessoas atendidas", String(ticket.people))}
          {d.isAdmin && hero("Ticket médio por pessoa", ticket.avg == null ? "—" : _pdvBRL(ticket.avg))}
        </section>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))", gap: mobile ? 14 : 18 }}>
          {d.isAdmin && <section style={{ ...pad, display: "grid", gap: 14, alignContent: "start" }}>
            <PdvH2>Formas de pagamento</PdvH2>
            {byMethod.length === 0 && <span style={{ fontSize: 14, color: "var(--fg-3)" }}>Nenhum pagamento ainda.</span>}
            {byMethod.map((m, n) => (
              <div key={m.id} style={{ display: "grid", gap: 7, fontSize: 15 }}>
                <div className="tnum" style={{ display: "flex", justifyContent: "space-between", gap: 10, color: "var(--fg-0)" }}><span>{m.label} <span style={{ color: "var(--fg-3)" }}>{Math.round((m.total / received) * 100)}%</span></span><b style={{ fontSize: 17, fontWeight: 700 }}>{_pdvBRL(m.total)}</b></div>
                <div aria-hidden="true" style={{ height: 14, borderRadius: 7, background: "var(--bg-3)" }}><div style={{ width: `${(m.total / byMethod[0].total) * 100}%`, height: "100%", borderRadius: 7, background: tints[n % tints.length] }} /></div>
              </div>
            ))}
          </section>}
          <section style={{ ...pad, display: "flex", flexDirection: "column", gap: 12 }}>
            <div><PdvH2>{d.isAdmin ? "Dinheiro na gaveta" : "Movimentos da gaveta"}</PdvH2>{d.isAdmin && <div className="tnum" style={{ fontSize: 40, fontWeight: 800, letterSpacing: "-0.05em", lineHeight: 1.2, color: "var(--accent-bright)" }}>{_pdvBRL(expected)}</div>}</div>
            <div style={{ flex: 1 }}>
              {drawer("Abertura", _pdvDateTime(d.cash.opened_at), _pdvBRL(d.cash.opening_amount))}
              {d.isAdmin && drawer("Vendas em dinheiro", cash ? `${cash.n} ${cash.n === 1 ? "pagamento" : "pagamentos"}` : "", `+ ${_pdvBRL(cash?.total)}`)}
              {d.moves.map((m) => <Fragment key={m.id}>{drawer(m.kind === "supply" ? "Suprimento" : "Sangria", `${_pdvTime(m.created_at)}${m.notes ? ` · ${m.notes}` : ""}`, `${m.kind === "supply" ? "+" : "−"} ${_pdvBRL(m.amount)}`)}</Fragment>)}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <button className="btn" onClick={() => startMove("withdrawal")} style={{ height: 46, justifyContent: "center", fontWeight: 600 }}><PdvIc d="minus" size={15} w={2} /> Sangria</button>
              <button className="btn" onClick={() => startMove("supply")} style={{ height: 46, justifyContent: "center", fontWeight: 600 }}><PdvIc d="plus" size={15} w={2} /> Suprimento</button>
            </div>
          </section>
        </div>
        <section style={{ ..._pdvCard, overflow: "hidden" }}>
          <PdvH2 style={{ padding: "18px 20px 12px" }}>Contas fechadas</PdvH2>
          {d.closed.length === 0 && <div style={{ padding: "0 20px 20px", fontSize: 14, color: "var(--fg-3)" }}>Nenhuma conta fechada neste caixa.</div>}
          {d.closed.map((t) => (
            <button key={t.id} type="button" className="sk-row-hover" onClick={() => onOpen(t.id)} style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 54, padding: "6px 20px", border: 0, borderTop: "1px solid var(--line-soft)", background: "transparent", fontFamily: "inherit", fontSize: 14, cursor: "pointer", color: "var(--fg-0)", textAlign: "left" }}>
              {plates(t).length > 0 && <span aria-hidden="true" style={{ flex: "none", display: "flex", paddingLeft: 10 }}>{plates(t).map((p) => <PdvImg key={p} path={p} name="" style={{ width: 40, height: 40, marginLeft: -10, borderRadius: "50%", border: "2.5px solid #fff" }} />)}</span>}
              <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}><b style={{ display: "block", fontSize: 16, fontWeight: 700, overflowWrap: "anywhere" }}>{t.label}</b><span className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{[_pdvTime(t.closed_at), paidWith(t)].filter(Boolean).join(" · ")}{pdvTicket([t]).avg != null && ` · ${t.people} ${t.people === 1 ? "pessoa" : "pessoas"} · ${_pdvBRL(pdvTicket([t]).avg)} cada`}</span></span>
              <b className="tnum" style={{ fontSize: 17, fontWeight: 700 }}>{_pdvBRL(t.total)}</b><span style={{ display: "grid", color: "var(--fg-3)" }}><PdvIc d="go" size={15} w={2} /></span>
            </button>
          ))}
        </section>
      </div>

      <div style={{ flex: "1 1 320px", minWidth: 0, maxWidth: "100%", display: "grid", gap: mobile ? 14 : 18 }}>
        <section style={{ ...pad, padding: "20px 22px 22px", display: "grid", gap: 18 }}>
          <PdvH2 style={{ fontSize: 24, fontWeight: 800, letterSpacing: "-0.04em" }}>Fechar o caixa</PdvH2>
          <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 18 }}>
            {step(1, d.open.length > 0, d.open.length === 0 ? <span style={{ ...strong, color: "var(--ok)" }}>Todas as contas estão fechadas</span> : <>
              <span style={strong}>{d.open.length === 1 ? "Feche a conta aberta" : `Feche as ${d.open.length} contas abertas`}</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{d.open.map((t) => <button key={t.id} type="button" className="btn" onClick={() => onOpen(t.id)} style={{ minHeight: mobile ? 44 : 36, whiteSpace: "normal", textAlign: "left" }}>{t.label}</button>)}</div>
            </>)}
            {step(2, d.open.length === 0 && count == null, <>
              <label style={{ display: "grid", gap: 8 }}><span style={strong}>Conte o dinheiro da gaveta</span>
                <input className="input tnum" aria-label="Dinheiro contado (R$)" inputMode="decimal" value={counted.dinheiro || ""} onChange={(e) => setCounted({ ...counted, dinheiro: e.target.value })} placeholder="0,00" style={{ width: "100%", height: 50, fontSize: 20, fontWeight: 600 }} /></label>
              <span style={{ ...strong, marginTop: 6 }}>Totais da maquininha e dos aplicativos</span>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                {others.map((m) => <label key={m.id} style={{ display: "grid", gap: 4, minWidth: 0, fontSize: 13.5, color: "var(--fg-2)" }}>{m.label}
                  <input className="input tnum" aria-label={`${m.label} contado (R$)`} aria-invalid={money(m) == null} inputMode="decimal" value={counted[m.slug] || ""} onChange={(e) => setCounted({ ...counted, [m.slug]: e.target.value })} placeholder="0,00" style={{ width: "100%", height: 44, fontSize: 16, ...(money(m) == null ? { borderColor: "var(--crit)" } : {}) }} /></label>)}
              </div>
              <span style={{ fontSize: 13, color: "var(--fg-3)" }}>Vazio conta como zero.</span>
            </>)}
            {step(3, d.open.length === 0 && count != null, <>
              <span style={strong}>{d.isAdmin ? "Lance no Faturamento" : "Envie para conferência"}</span>
              <span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>{d.isAdmin ? "Vai por marca e forma de pagamento, sem a taxa de serviço e sem o que foi recebido a mais. O resultado aparece em Caixas anteriores." : "O administrador confere o resultado."} O relatório sai na impressora. Depois não dá para mudar nem reabrir.</span>
              <button type="button" className="btn" data-variant="primary" disabled={d.open.length > 0 || count == null || wrong} onClick={() => setClosing(true)} style={{ height: 52, justifyContent: "center", fontSize: 15.5, borderRadius: 12 }}>Fechar caixa</button>
            </>)}
          </ol>
        </section>
        {previous}
      </div>

      {move && (
        <PdvForm mobile={mobile} title={move === "supply" ? "Suprimento" : "Sangria"} subtitle={move === "supply" ? "Dinheiro colocado na gaveta." : "Dinheiro retirado da gaveta."} label="Registrar"
          disabled={!amount || !notes.trim()} onClose={() => setMove(null)} onSubmit={() => d.run("cash_move", { kind: move, amount, notes }, "Movimento registrado")}>
          <FormRow label="Valor (R$)"><input className="input tnum" autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" style={{ height: 48, fontSize: 18 }} /></FormRow>
          <FormRow label="Motivo"><input className="input" maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={move === "supply" ? "Ex.: troco" : "Ex.: levado para o cofre"} style={{ height: 44 }} /></FormRow>
        </PdvForm>
      )}
      {closing && (
        <PdvForm mobile={mobile} title="Fechar o caixa?" subtitle="Confira a contagem. Depois não dá para mudar nem reabrir." label={d.isAdmin ? "Fechar caixa e lançar no Faturamento" : "Fechar e enviar"} onClose={() => setClosing(false)}
          onSubmit={async () => { const cashier = d.cash, ok = await d.run("close_cash", { counted: count, counts: Object.fromEntries(others.map((m) => [m.slug, money(m)])) }, d.isAdmin ? "Caixa fechado e lançado no Faturamento" : "Caixa fechado e enviado para conferência");
            if (!ok) return ok;
            loadHistory();
            if (ok.report) pdvPrintCash(d, { ...cashier, closed_at: new Date().toISOString() }, ok.report);
            else window.showToast?.("O caixa fechou, mas o relatório não saiu. O administrador imprime em Caixas anteriores.", { tone: "crit" });
            return ok;
          }}>
          <PdvLine label="Dinheiro contado" value={_pdvBRL(count)} strong />
          {others.map((m) => <PdvLine key={m.id} label={m.label} value={_pdvBRL(money(m))} strong />)}
          {d.isAdmin && <div style={{ fontSize: 13.5, color: "var(--fg-2)" }}>
            Vai para o Faturamento de {d.cash.business_date.split("-").reverse().join("/")}, por marca e forma de pagamento: {_pdvBRL(sum(d.closed, "subtotal") - sum(d.closed, "discount"))}. A taxa de serviço ({_pdvBRL(sum(d.closed, "service"))}) não entra. Não lance essas vendas de novo à mão.
          </div>}
        </PdvForm>
      )}
    </div>
  );
}

// =====================================================================
// Cardápio
// =====================================================================
// Reduz a foto para 900 px em JPEG antes de enviar.
async function _pdvShrink(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 900 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("imagem inválida"))), "image/jpeg", 0.82));
}

// Item novo entra no fim: não muda a ordem nem a foto das categorias.
const _pdvNextSort = (d) => Math.max(-1, ...d.items.map((i) => i.sort_order)) + 1;

// Item novo nasce na marca do PDV.
const _pdvDefaultOp = (d) => (d.opById[d.settings.operation_id] || d.ops[0])?.id || "";

function PdvItemForm({ d, item, category = "", mobile, onClose, onDelete }) {
  const [f, setF] = useState({ name: "", category, description: "", sector: "Cozinha", featured: false, sort_order: _pdvNextSort(d), ...item, operation_id: item?.operation_id || _pdvDefaultOp(d), price: item ? _pdvInput(item.price) : "",
    options: (item?.options || []).map((g) => ({ ...g, min: String(g.min), max: String(g.max), options: g.options.map((o) => ({ ...o, price: _pdvInput(o.price) })) })) });
  const options = pdvParseOptions(f.options);
  const [file, setFile] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const price = pdvMoney(f.price);

  const submit = async () => {
    const row = {
      name: f.name.trim(), category: f.category.trim(), description: f.description?.trim() || null, sector: f.sector.trim(),
      operation_id: f.operation_id, sort_order: parseInt(f.sort_order, 10) || 0, price, options, featured: f.featured,
    };
    if (file) {
      try {
        const { data, error } = await dbPdvUploadPhoto(d.tid, await _pdvShrink(file));
        if (error) throw error;
        row.photo_path = data;
      } catch (e) { window.showToast?.(`Não foi possível enviar a foto: ${e.message}`, { tone: "crit" }); return false; }
    }
    return d.save(dbPdvSave(d.tid, "pdv_items", item ? { id: item.id, ...row } : [row]), "Item salvo");
  };

  return (
    <PdvForm mobile={mobile} title={item ? "Editar item" : "Novo item"} label="Salvar" width={680} onClose={onClose} onSubmit={submit}
      disabled={!f.name.trim() || !f.category.trim() || !f.sector.trim() || !f.operation_id || price == null || !options}>
      <FormRow label="Nome"><input className="input" autoFocus maxLength={120} value={f.name} onChange={set("name")} /></FormRow>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
        <FormRow label="Preço (R$)"><input className="input" inputMode="decimal" value={f.price} onChange={set("price")} placeholder="0,00" /></FormRow>
        <FormRow label="Marca" hint="Recebe o faturamento."><select className="input" value={f.operation_id} onChange={set("operation_id")}>{d.ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></FormRow>
        <FormRow label="Categoria"><input className="input" list="pdv-cats" maxLength={60} value={f.category} onChange={set("category")} placeholder="Ex.: Pratos" /></FormRow>
        <FormRow label="Setor de preparo" hint="Para onde o pedido vai."><input className="input" list="pdv-sectors" maxLength={40} value={f.sector} onChange={set("sector")} /></FormRow>
      </div>
      <PdvLists d={d} />
      <FormRow label="Descrição"><textarea className="input" rows={2} maxLength={400} value={f.description || ""} onChange={set("description")} style={{ height: "auto", padding: 10 }} /></FormRow>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
        <FormRow label="Foto" hint={file ? file.name : f.photo_path ? "Já tem foto. Escolha outra para trocar." : null}><input type="file" accept="image/*" onChange={(e) => setFile(e.target.files[0] || null)} style={{ fontSize: 13, maxWidth: "100%" }} /></FormRow>
        <FormRow label="Ordem" hint="Menor aparece primeiro."><input className="input" type="number" value={f.sort_order} onChange={set("sort_order")} /></FormRow>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, fontSize: 14, color: "var(--fg-0)", cursor: "pointer" }}>
        <input type="checkbox" checked={f.featured} onChange={(e) => setF({ ...f, featured: e.target.checked })} style={{ width: 20, height: 20 }} />
        <span>Mostrar em destaque no celular do cliente<span style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>Aparece em "Para começar", no topo do cardápio.</span></span>
      </label>
      <PdvOptionsEditor groups={f.options} mobile={mobile} onChange={(options) => setF({ ...f, options })} />
      {!options && <div role="alert" style={{ fontSize: 13.5, color: "var(--crit)" }}>Complementos: confira nomes, preços e se o mínimo não passa do máximo.</div>}
      {item && <button type="button" className="btn" data-variant="danger" onClick={onDelete} style={{ height: 44, alignSelf: "flex-start" }}>Excluir item</button>}
    </PdvForm>
  );
}

// Grupos de complementos no cadastro do item. Números ficam como texto até salvar.
function PdvOptionsEditor({ groups, mobile, onChange }) {
  const patchG = (n, p) => onChange(groups.map((g, k) => (k === n ? { ...g, ...p } : g)));
  const patchO = (n, m, p) => patchG(n, { options: groups[n].options.map((o, k) => (k === m ? { ...o, ...p } : o)) });
  const newOption = () => ({ id: crypto.randomUUID(), name: "", price: "", available: true });
  const h = mobile ? 44 : 36;
  const lab = { fontSize: 12.5, color: "var(--fg-2)" };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div>
        <strong style={{ fontSize: 14, color: "var(--fg-0)" }}>Complementos</strong>
        <span style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>Ex.: sabor, molho, adicional. Mínimo 0 deixa o grupo opcional. O preço soma ao do item.</span>
      </div>
      {groups.map((g, n) => (
        <div key={g.id} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 8 }}>
            <label style={{ ...lab, flex: "1 1 180px" }}>Grupo<input className="input" maxLength={80} value={g.name} onChange={(e) => patchG(n, { name: e.target.value })} placeholder="Ex.: Escolha o molho" style={{ width: "100%", height: h }} /></label>
            <label style={lab}>Mínimo<input className="input tnum" inputMode="numeric" value={g.min} onChange={(e) => patchG(n, { min: e.target.value })} style={{ display: "block", width: 70, height: h }} /></label>
            <label style={lab}>Máximo<input className="input tnum" inputMode="numeric" value={g.max} onChange={(e) => patchG(n, { max: e.target.value })} style={{ display: "block", width: 70, height: h }} /></label>
            <button type="button" className="btn" style={{ height: h }} onClick={() => onChange(groups.filter((_, k) => k !== n))}>Excluir grupo</button>
          </div>
          {g.options.map((o, m) => (
            <div key={o.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <input className="input" aria-label="Opção" maxLength={120} value={o.name} onChange={(e) => patchO(n, m, { name: e.target.value })} placeholder="Opção" style={{ flex: "1 1 160px", minWidth: 0, height: h }} />
              <input className="input tnum" aria-label={`Preço de ${o.name || "opção"} (R$)`} inputMode="decimal" value={o.price} onChange={(e) => patchO(n, m, { price: e.target.value })} placeholder="0,00" style={{ width: 84, height: h }} />
              <button type="button" className="btn" style={{ height: h, width: 98, justifyContent: "center", color: o.available ? undefined : "var(--crit)" }} onClick={() => patchO(n, m, { available: !o.available })}>{o.available ? "Disponível" : "Esgotado"}</button>
              <button type="button" className="btn" aria-label={`Excluir ${o.name || "opção"}`} style={{ height: h, width: h, justifyContent: "center" }} onClick={() => patchG(n, { options: g.options.filter((_, k) => k !== m) })}><I.X size={13} /></button>
            </div>
          ))}
          <button type="button" className="btn" style={{ height: h, alignSelf: "flex-start" }} onClick={() => patchG(n, { options: [...g.options, newOption()] })}><I.Plus size={13} /> Opção</button>
        </div>
      ))}
      {groups.length < 20 && <button type="button" className="btn" style={{ height: h, alignSelf: "flex-start" }} onClick={() => onChange([...groups, { id: crypto.randomUUID(), name: "", min: "0", max: "1", options: [newOption()] }])}><I.Plus size={13} /> Grupo de complementos</button>}
    </div>
  );
}

function PdvLists({ d }) {
  return (
    <>
      <datalist id="pdv-cats">{[...new Set(d.items.map((i) => i.category))].map((c) => <option key={c} value={c} />)}</datalist>
      <datalist id="pdv-sectors">{[...new Set(["Cozinha", "Bar", ...d.items.map((i) => i.sector)])].map((c) => <option key={c} value={c} />)}</datalist>
    </>
  );
}

// Cadastro rápido: uma lista colada do Excel ou do WhatsApp.
function PdvPasteForm({ d, category = "", mobile, onClose }) {
  const [f, setF] = useState({ text: "", category, sector: "Cozinha", operation_id: _pdvDefaultOp(d) });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const { items, errors } = pdvParseList(f.text);
  return (
    <PdvForm mobile={mobile} title="Colar lista de itens" subtitle="Um item por linha: nome; preço; descrição (opcional)." label={items.length ? `Cadastrar ${items.length} ${items.length === 1 ? "item" : "itens"}` : "Cadastrar"} width={560} onClose={onClose}
      disabled={!items.length || errors.length > 0 || !f.category.trim() || !f.sector.trim() || !f.operation_id}
      onSubmit={() => d.save(dbPdvSave(d.tid, "pdv_items", items.map((i, n) => ({ ...i, category: f.category.trim(), sector: f.sector.trim(), operation_id: f.operation_id, sort_order: _pdvNextSort(d) + n }))), "Itens cadastrados")}>
      <textarea className="input" aria-label="Lista de itens" autoFocus rows={8} value={f.text} onChange={set("text")} placeholder={"Carne de sol; 47,90; com macaxeira\nSuco de laranja; 9,90"} style={{ height: "auto", padding: 10 }} />
      {errors.length > 0 && <div role="alert" style={{ fontSize: 13.5, color: "var(--crit)" }}>Sem nome ou preço válido na linha {errors.join(", ")}.</div>}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <FormRow label="Categoria"><input className="input" list="pdv-cats" maxLength={60} value={f.category} onChange={set("category")} /></FormRow>
        <FormRow label="Setor de preparo"><input className="input" list="pdv-sectors" maxLength={40} value={f.sector} onChange={set("sector")} /></FormRow>
        <FormRow label="Marca"><select className="input" value={f.operation_id} onChange={set("operation_id")}>{d.ops.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></FormRow>
      </div>
      <PdvLists d={d} />
    </PdvForm>
  );
}

const _pdvOptCount = (i) => (i.options?.length ? `${i.options.length} ${i.options.length === 1 ? "grupo" : "grupos"} de complementos` : null);

const _pdvRouteText = (r) => [r.kds && "Tela da cozinha", r.print && (r.printer || "Impressora padrão")].filter(Boolean).join(" + ").concat(r.fast ? " · Prioridade" : "") || "Só entra na conta";
// Onde o cliente não vê a categoria.
const _pdvHiddenText = (r) => (r.hide_qr || r.hide_online ? `Oculta no ${[r.hide_qr && "QR code", r.hide_online && "cardápio digital"].filter(Boolean).join(" e no ")}` : "");

// Sem a lista de impressoras do computador do caixa.
const PdvPrinterHelp = ({ mobile }) => (
  <div style={{ display: "grid", gap: 10, padding: 14, borderRadius: 14, border: "1px solid var(--line-strong)", fontSize: 14, lineHeight: 1.45, color: "var(--fg-2)" }}>
    <span><b style={{ color: "var(--fg-0)" }}>Para escolher outra impressora:</b> baixe o programa do Windows no computador ligado às impressoras, abra o arquivo e entre com seu login. Se já usa o programa, baixe de novo: a versão antiga não envia a lista. Os nomes aparecem aqui em uns 2 minutos; depois, recarregue a página.</span>
    {!mobile && <CkBusyButton style={{ height: 44, justifySelf: "start", fontWeight: 600 }} onClick={pdvDownloadPrintBat}><PdvIc d="download" size={16} w={2} /> Baixar para Windows</CkBusyButton>}
  </div>
);

// Configurações de uma categoria: para onde vai o pedido e onde o cliente não a vê.
function PdvRouteForm({ d, category, mobile, onClose }) {
  const [r, setR] = useState(() => pdvRoute(d.settings.routes, category));
  const printers = d.settings.printers, missing = r.printer && !printers.includes(r.printer);
  const row = (key, label, hint) => (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <span style={{ flex: 1, lineHeight: 1.4 }}><b style={{ display: "block", fontSize: 15.5, fontWeight: 600, color: "var(--fg-0)" }}>{label}</b><span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>{hint}</span></span>
      <PdvSwitch gold={key === "fast"} on={r[key]} label={label} onToggle={() => setR({ ...r, [key]: !r[key] })} />
    </div>
  );
  return (
    <PdvForm mobile={mobile} title={category} subtitle="Configurações da categoria" label="Salvar" onClose={onClose}
      onSubmit={() => d.save(dbPdvSaveSettings(d.tid, { routes: { ...d.settings.routes, [category]: r.print ? r : { ...r, printer: null } } }), "Categoria salva")}>
      {row("kds", "Tela da cozinha", "Entra na fila e no preparo.")}
      {r.kds && row("fast", "Prioridade", "Passa na frente das outras categorias na fila da cozinha.")}
      {row("print", "Imprimir", "Sai um cupom com os itens.")}
      {r.print && (
        <FormRow label="Impressora" hint={printers.length ? "Impressoras do computador onde o programa do Windows está aberto." : "Nenhuma impressora recebida ainda."}>
          <select className="input" value={r.printer || ""} onChange={(e) => setR({ ...r, printer: e.target.value || null })} style={{ height: 48, fontSize: 16 }}>
            <option value="">Impressora padrão do programa</option>
            {missing && <option value={r.printer}>{r.printer} (não encontrada)</option>}
            {printers.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </FormRow>
      )}
      {r.print && !printers.length && (
        <PdvPrinterHelp mobile={mobile} />
      )}
      <div style={{ fontSize: 14, color: r.kds || r.print ? "var(--fg-3)" : "var(--warn)" }}>{r.kds || r.print ? "Vale para os próximos pedidos." : "O item só entra na conta. Ninguém recebe aviso para preparar ou servir."}</div>
      {row("hide_qr", "Ocultar do QR code", "Não aparece para o cliente no cardápio das mesas.")}
      {row("hide_online", "Ocultar do cardápio digital", "Não aparece para o cliente no link de pedidos.")}
      {(r.hide_qr || r.hide_online) && <div style={{ fontSize: 14, color: "var(--fg-3)" }}>O garçom e o caixa continuam vendendo os itens.</div>}
    </PdvForm>
  );
}

function PdvMenu({ d, mobile }) {
  const [route, setRoute] = useState(null); // categoria cujo destino está aberto
  const [edit, setEdit] = useState(null);  // item | "new" | "paste"
  const [del, setDel] = useState(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const term = q.trim().toLowerCase(); // a busca olha o cardápio inteiro
  const cats = pdvCategories(d.items);
  const open = cats.some((c) => c.name === cat) ? cat : "all"; // a categoria some quando perde o último item
  const pick = (c) => { setCat(c); setQ(""); };
  const list = d.items.filter((i) => (term ? `${i.name} ${i.category}`.toLowerCase().includes(term) : open === "all" || i.category === open));
  const toggle = (i) => d.save(dbPdvSave(d.tid, "pdv_items", { id: i.id, available: !i.available }), i.available ? `${i.name} marcado como esgotado` : `${i.name} disponível`);
  const brand = (i) => d.opById[i.operation_id]?.name || "—";
  const groups = open === "all" && !term ? cats.map((c) => [c.name, list.filter((i) => i.category === c.name)]) : [[term ? "Resultado da busca" : open, list]];
  const routeButton = (c) => (
    <button type="button" className="btn" onClick={() => setRoute(c)} aria-label={`Configurar ${c}: ${_pdvRouteText(pdvRoute(d.settings.routes, c))}`} style={{ minWidth: 0, maxWidth: "100%", height: 44, gap: 8, ...(mobile ? { width: "100%" } : {}) }}>
      <PdvIc d="print" size={16} /><span style={{ flex: 1, minWidth: 0, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{_pdvRouteText(pdvRoute(d.settings.routes, c))}</span><b style={{ fontWeight: 700 }}>Alterar</b>
    </button>
  );
  const hidden = (c) => { const t = _pdvHiddenText(pdvRoute(d.settings.routes, c)); return t && <span style={{ fontSize: 13.5, fontWeight: 600, color: "var(--warn)" }}>{t}</span>; };
  const buttons = (
    <div style={{ display: "flex", gap: 8 }}>
      <button className="btn" style={{ height: 44, flex: mobile ? 1 : undefined, justifyContent: "center" }} onClick={() => setEdit("paste")}>Colar lista</button>
      <button className="btn" data-variant="primary" style={{ height: 44, flex: mobile ? 1 : undefined, justifyContent: "center" }} onClick={() => setEdit("new")}><PdvIc d="plus" size={15} w={2} /> Novo item</button>
    </div>
  );
  const empty = list.length === 0 && <div style={{ padding: "32px 16px", textAlign: "center", fontSize: 14, color: "var(--fg-3)" }}>{term ? "Nada encontrado." : "Nenhum item cadastrado. Comece por Novo item ou Colar lista."}</div>;
  const tabs = [{ name: "all", label: "Todos", count: d.items.length }, ...cats.map((c) => ({ ...c, label: c.name }))];
  const isOn = (c) => !term && open === c.name;

  return (
    <div>
      {mobile ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {buttons}
          <PdvSearch value={q} onChange={setQ} height={48} />
          <nav aria-label="Categorias" style={{ display: "flex", gap: 7, margin: "0 -14px", padding: "0 14px", overflowX: "auto", scrollbarWidth: "none" }}>
            {tabs.map((c) => <button key={c.name} type="button" className="btn" aria-pressed={isOn(c)} onClick={() => pick(c.name)} style={{ flex: "none", height: 44, padding: "0 15px", borderRadius: 12, fontSize: 14.5, fontWeight: 600, ...(isOn(c) ? { background: "var(--fg-0)", borderColor: "var(--fg-0)", color: "var(--bg-1)" } : { color: "var(--fg-2)" }) }}>{c.label}</button>)}
          </nav>
          {open !== "all" && !term && routeButton(open)}
          {open !== "all" && !term && hidden(open)}
          <section style={{ ..._pdvCard, overflow: "hidden" }}>
            {empty}
            {list.map((i, n) => (
              <div key={i.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderTop: n ? "1px solid var(--line-soft)" : 0 }}>
                <button type="button" aria-label={`Editar ${i.name}`} onClick={() => setEdit(i)} style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 12, padding: 0, border: 0, background: "transparent", fontFamily: "inherit", fontSize: 14.5, textAlign: "left", cursor: "pointer", color: "var(--fg-0)" }}>
                  <PdvImg path={i.photo_path} name={i.name} style={{ width: 84, height: 84, borderRadius: 16, filter: i.available ? undefined : "grayscale(1) brightness(.6)" }} />
                  <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}>
                    <span style={{ display: "block", fontSize: 16, fontWeight: 700, letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{i.name}</span>
                    <span className="tnum" style={{ display: "block", fontSize: 16, fontWeight: 700, color: i.available ? "var(--accent-bright)" : "var(--crit)" }}>{i.available ? _pdvPriceText(i) : "Esgotado"}</span>
                    <span style={{ fontSize: 13, color: "var(--fg-3)" }}>{i.sector}</span>
                  </span>
                </button>
                <PdvSwitch on={i.available} label={`${i.name} disponível`} onToggle={() => toggle(i)} />
              </div>
            ))}
          </section>
        </div>
      ) : (
        <div style={{ display: "flex", alignItems: "flex-start", gap: 24 }}>
          <nav aria-label="Categorias" style={{ flex: "0 0 232px", display: "grid", gap: 4, position: "sticky", top: 0 }}>
            {tabs.map((c) => (
              <button key={c.name} type="button" aria-pressed={isOn(c)} onClick={() => pick(c.name)} style={{ display: "flex", alignItems: "center", gap: 11, width: "100%", minHeight: 54, padding: "5px 13px 5px 6px", border: 0, borderRadius: 16, fontFamily: "inherit", fontSize: 15.5, fontWeight: isOn(c) ? 700 : 500, lineHeight: 1.2, textAlign: "left", cursor: "pointer", background: isOn(c) ? "var(--accent-bright)" : "transparent", color: isOn(c) ? "var(--accent-fg)" : "var(--fg-1)" }}>
                <PdvImg path={c.photo} name={c.label} style={{ width: 42, height: 42, borderRadius: "50%", border: "2.5px solid #fff", boxSizing: "border-box" }} />
                <span style={{ flex: 1, minWidth: 0 }}>{c.label}</span><span className="tnum" style={{ fontSize: 14 }}>{c.count}</span>
              </button>
            ))}
          </nav>
          <section style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
              <div style={{ flex: "1 1 220px" }}><PdvH2 style={{ fontSize: 30, fontWeight: 800, letterSpacing: "-0.045em", lineHeight: 1.1 }}>Itens do salão</PdvH2><span style={{ fontSize: 14, color: "var(--fg-3)" }}>O mesmo preço no caixa, no garçom e no QR code</span></div>
              <PdvSearch value={q} onChange={setQ} style={{ flex: "0 1 260px" }} />
              {buttons}
            </div>
            {empty}
            {groups.map(([name, items]) => items.length > 0 && (
              <div key={name} style={{ marginTop: 22 }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 14px", marginBottom: 10 }}><h3 style={{ margin: 0, fontSize: 19, fontWeight: 700, letterSpacing: "-0.03em", color: "var(--fg-0)" }}>{name}</h3>{!term && routeButton(name)}{!term && hidden(name)}</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(224px, 1fr))", gap: 14 }}>
                  {items.map((i) => (
                    <article key={i.id} style={{ ..._pdvCard, borderRadius: 22, overflow: "hidden", display: "flex", flexDirection: "column" }}>
                      <div style={{ position: "relative" }}>
                        <PdvImg path={i.photo_path} name={i.name} style={{ width: "100%", height: 150, fontSize: 48, filter: i.available ? undefined : "grayscale(1) brightness(.55)" }} />
                        {(i.featured || !i.available) && <span style={{ position: "absolute", left: 10, top: 10, height: 28, padding: "0 11px", borderRadius: 10, display: "inline-flex", alignItems: "center", fontSize: 13.5, fontWeight: 700, background: i.available ? "#ffdb70" : "#dd0c15", color: i.available ? "#1d1d1b" : "#fff" }}>{i.available ? "Destaque" : "Esgotado"}</span>}
                      </div>
                      <div style={{ flex: 1, padding: "12px 14px 0", lineHeight: 1.35 }}>
                        <div style={{ fontSize: 16.5, fontWeight: 700, letterSpacing: "-0.02em", color: "var(--fg-0)" }}>{i.name}</div>
                        <div className="tnum" style={{ fontSize: 21, fontWeight: 800, letterSpacing: "-0.04em", color: "var(--accent-bright)" }}>{_pdvPriceText(i)}</div>
                        {i.description && <div title={i.description} style={{ marginTop: 3, fontSize: 13.5, color: "var(--fg-3)", overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>{i.description}</div>}
                        <div style={{ marginTop: 3, fontSize: 13, color: "var(--fg-2)" }}>{[brand(i), i.sector, _pdvOptCount(i)].filter(Boolean).join(" · ")}</div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 14px 12px" }}>
                        <PdvSwitch on={i.available} label={`${i.name} disponível`} text={i.available ? "Disponível" : "Esgotado"} tone={i.available ? undefined : "var(--crit)"} onToggle={() => toggle(i)} />
                        <button className="btn" onClick={() => setEdit(i)} style={{ flex: "none", height: 44 }}>Editar</button>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            ))}
          </section>
        </div>
      )}
      {route && <PdvRouteForm d={d} category={route} mobile={mobile} onClose={() => setRoute(null)} />}
      {edit === "paste" ? <PdvPasteForm d={d} category={open === "all" ? "" : open} mobile={mobile} onClose={() => setEdit(null)} />
        : edit && <PdvItemForm d={d} item={edit === "new" ? null : edit} category={open === "all" ? "" : open} mobile={mobile} onClose={() => setEdit(null)} onDelete={() => { setDel(edit); setEdit(null); }} />}
      {del && (
        <PdvForm mobile={mobile} title={`Excluir ${del.name}?`} label="Excluir" danger onClose={() => setDel(null)}
          onSubmit={() => d.save(dbPdvSave(d.tid, "pdv_items", { id: del.id, archived_at: new Date().toISOString() }), "Item excluído")}>
          <div style={{ fontSize: 14, color: "var(--fg-2)" }}>Sai do cardápio. As vendas já feitas continuam no histórico.</div>
        </PdvForm>
      )}
    </div>
  );
}

// =====================================================================
// Configurar: menu com um assunto por vez (mesas, garçons, cozinha, atendimento, marca, computador)
// =====================================================================
async function _pdvCopy(text, what = "Link copiado") {
  try { await navigator.clipboard.writeText(text); window.showToast?.(what, { tone: "ok" }); }
  catch { window.showToast?.("Não foi possível copiar", { tone: "warn" }); }
}

function PdvQr({ text, size = 200 }) {
  return <div style={{ width: size, padding: 12, background: "#fff", borderRadius: 12 }} dangerouslySetInnerHTML={{ __html: pdvQrSvg(text) }} />;
}

// Marca como o cliente vê: logo enviado (JPEG com o fundo preto do topo), letreiro do manual ou só o nome.
function PdvBrandMark({ name, slug, logo, dark, width = 150 }) {
  const art = PDV_LOGOS[slug];
  if (logo && dark) return <img src={_pdvPhoto(logo)} alt={name} style={{ display: "block", maxWidth: width, maxHeight: 48, objectFit: "contain" }} />;
  if (art && !logo) return (
    <svg role="img" aria-label={name} viewBox={`0 0 ${art.w} ${art.h}`} style={{ display: "block", width, flex: "none" }}>{art.paths.map(([fill, p]) => <path key={p} d={p} fill={fill || "currentColor"} />)}</svg>
  );
  return <span style={{ fontSize: 21, fontWeight: 700, letterSpacing: "-0.03em", lineHeight: 1.15, overflowWrap: "anywhere" }}>{name}</span>;
}

const _pdvBrand = (d) => ({ name: d.settings.title, slug: d.opById[d.settings.operation_id]?.slug, logo: d.settings.logo_path });
const pdvQrText = (d) => `Leia o QR Code para ver o cardápio com fotos${d.settings.qr_ordering ? " e pedir" : ""}`;

const PdvChoice = ({ on, color, label, onClick }) => (
  <button type="button" aria-pressed={on} onClick={onClick} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 48, minWidth: 0, padding: "6px 12px", borderRadius: 12, fontFamily: "inherit", fontSize: 14.5, fontWeight: 600, textAlign: "left", cursor: "pointer", border: `1.5px solid ${on ? "var(--accent-bright)" : "var(--line)"}`, background: on ? "var(--accent-soft)" : "var(--bg-1)", color: "var(--fg-0)" }}>
    <span aria-hidden="true" style={{ flex: "none", width: 20, height: 20, borderRadius: 6, background: color, boxShadow: "0 0 0 1px var(--line-strong)" }} />
    <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{label}</span>
    {on && <span style={{ display: "grid", color: "var(--accent-bright)" }}><PdvIc d="check" size={16} w={2.6} /></span>}
  </button>
);

// O logo fica sempre sobre o topo preto: achata em JPEG com esse fundo (o bucket só aceita JPEG).
async function _pdvLogoJpeg(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, 800 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext("2d");
  g.fillStyle = PDV_BLACK; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("imagem inválida"))), "image/jpeg", 0.92));
}

const _pdvCols = { display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 18 };

function PdvBrandCard({ d, style }) {
  const s = d.settings, input = useRef(null);
  const [b, setB] = useState({ operation_id: s.operation_id, button_color: s.button_color, logo_path: s.logo_path });
  const op = d.opById[b.operation_id];
  const name = op?.name || s.title, bg = b.button_color === "brand" && op?.color ? op.color : PDV_BLACK;
  const dirty = ["operation_id", "button_color", "logo_path"].some((k) => b[k] !== s[k]);
  const [sending, setSending] = useState(false);
  const send = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file || sending) return;
    setSending(true);
    try {
      const { data, error } = await dbPdvUploadPhoto(d.tid, await _pdvLogoJpeg(file));
      if (error) throw error;
      setB((x) => ({ ...x, logo_path: data }));
    } catch (err) { window.showToast?.(`Não foi possível enviar o logo: ${err.message}`, { tone: "crit" }); }
    finally { setSending(false); }
  };
  const two = { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 };
  const strong = { fontSize: 14, fontWeight: 600, color: "var(--fg-0)" };
  return (
    <div style={_pdvCols}>
    <section style={{ ..._pdvCard, ...style, flex: "1 1 min(440px, 100%)", display: "grid", gap: 16 }}>
      <div><PdvH2>Marca do PDV</PdvH2><span style={{ fontSize: 13, color: "var(--fg-3)" }}>As vendas continuam indo para a marca de cada item.</span></div>
      <div role="group" aria-label="Marca" style={two}>
        {d.ops.map((o) => <PdvChoice key={o.id} on={o.id === b.operation_id} color={o.color} label={o.name} onClick={() => o.id !== b.operation_id && setB({ operation_id: o.id, button_color: "black", logo_path: null })} />)}
      </div>
      {op && (
        <div style={{ display: "grid", gap: 8 }}>
          <span style={strong}>Cor dos botões</span>
          <div role="group" aria-label="Cor dos botões" style={two}>
            <PdvChoice on={b.button_color === "black"} color={PDV_BLACK} label="Preto" onClick={() => setB({ ...b, button_color: "black" })} />
            <PdvChoice on={b.button_color === "brand"} color={op.color} label="Cor da marca" onClick={() => setB({ ...b, button_color: "brand" })} />
          </div>
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <span style={{ flex: 1, minWidth: 130, lineHeight: 1.35 }}><span style={{ ...strong, display: "block" }}>Logo</span><span style={{ fontSize: 13, color: "var(--fg-3)" }}>{b.logo_path ? "Imagem enviada" : PDV_LOGOS[op?.slug] ? "Do manual da marca" : "Sem logo, aparece só o nome"}</span></span>
        {b.logo_path && <button type="button" className="btn" style={{ height: 44 }} onClick={() => setB({ ...b, logo_path: null })}>Remover</button>}
        <button type="button" className="btn" disabled={sending} aria-busy={sending} style={{ height: 44 }} onClick={() => input.current.click()}><PdvIc d="upload" size={16} w={2} /> {sending ? "Carregando…" : b.logo_path || PDV_LOGOS[op?.slug] ? "Trocar logo" : "Enviar logo"}</button>
        <input ref={input} type="file" aria-label="Arquivo do logo" accept="image/png,image/jpeg,image/webp" hidden onChange={send} />
      </div>
      <CkBusyButton variant="primary" disabled={!dirty || sending || !op} style={{ height: 46, justifySelf: "start" }} onClick={() => d.save(dbPdvSaveSettings(d.tid, { ...b, title: name.slice(0, 60) }), "Marca salva")}>Salvar marca</CkBusyButton>
    </section>
    <section style={{ ..._pdvCard, ...style, flex: "1 1 320px", display: "grid", gap: 14 }}>
      <PdvH2>Como fica no celular do cliente</PdvH2>
        <div aria-hidden="true" style={{ overflow: "hidden", borderRadius: 14, border: "1px solid var(--line)", background: "#fff" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, minHeight: 60, padding: "10px 16px", background: PDV_BLACK, color: "#fff" }}><PdvBrandMark name={name} slug={op?.slug} logo={b.logo_path} dark width={124} /><span style={{ flex: 1, fontSize: 15, fontWeight: 600, whiteSpace: "nowrap" }}>{d.tables[0]?.label || "Mesa 1"}</span><PdvIc d="call" w={2} /></div>
          <div style={{ padding: "12px 14px" }}><div style={{ display: "grid", placeItems: "center", height: 42, borderRadius: 11, background: bg, color: pdvInk(bg), fontSize: 14.5, fontWeight: 600 }}>Conferir pedido</div></div>
        </div>
    </section>
    </div>
  );
}

// Impressora de uma categoria, direto na linha da tabela.
function PdvRoutePrinter({ r, category, printers, onPick }) {
  const [busy, setBusy] = useState(false);
  const names = r.printer && !printers.includes(r.printer) ? [r.printer, ...printers] : printers;
  const pick = async (e) => {
    if (busy) return;
    const v = e.target.value;
    setBusy(true);
    try { await onPick(v === "no" ? { print: false, printer: null } : { print: true, printer: v.slice(2) || null }); } finally { setBusy(false); }
  };
  return (
    <select className="input" aria-label={`Impressora de ${category}`} aria-busy={busy} disabled={busy} value={busy ? "busy" : r.print ? `p:${r.printer || ""}` : "no"} onChange={pick} style={{ width: "100%", minWidth: 0, height: 44, fontSize: 14.5 }}>
      {busy && <option value="busy">Carregando…</option>}
      <option value="p:">Impressora padrão</option>
      {names.map((p) => <option key={p} value={`p:${p}`}>{p}{printers.includes(p) ? "" : " (não encontrada)"}</option>)}
      <option value="no">Não imprimir</option>
    </select>
  );
}

// Destino e prioridade de cada categoria, com um exemplo de fila que segue as escolhas.
function PdvKitchenSetup({ d, mobile, card, onEdit }) {
  const s = d.settings, cats = pdvCategories(d.items);
  // As categorias ficam num campo só: grava uma por vez, sempre em cima da última gravação.
  const last = useRef(s.routes), chain = useRef(Promise.resolve());
  useEffect(() => { last.current = s.routes; }, [s.routes]);
  const change = (name, patch, msg) => (chain.current = chain.current.then(async () => {
    const routes = { ...last.current, [name]: { ...pdvRoute(last.current, name), ...patch } };
    if (await d.save(dbPdvSaveSettings(d.tid, { routes }), msg)) last.current = routes;
  }).catch(() => window.showToast?.("Não foi possível salvar. Tente de novo.", { tone: "crit" })));
  if (!cats.length) return <section style={{ ...card, fontSize: 14, color: "var(--fg-3)" }}>Nenhuma categoria ainda. Cadastre os itens em Cardápio.</section>;

  const list = cats.map((c) => ({ name: c.name, r: pdvRoute(s.routes, c.name) }));
  const first = list.filter((c) => c.r.fast).slice(0, 2);
  const sample = [...list.filter((c) => c.r.kds && !c.r.fast).slice(0, 5 - first.length), ...first];
  const queue = pdvQueue(sample.map((c, n) => ({ status: "new", number: n + 1, created_at: `20:0${n * 2}`, fast: c.r.fast, cat: c.name, tab: `Mesa ${[4, 12, 9, 7, 2][n]}` })));
  const dim = { fontSize: 13.5, lineHeight: 1.45, color: "var(--fg-3)" };
  const name = { fontSize: 15.5, fontWeight: 600, color: "var(--fg-0)", overflowWrap: "anywhere" };
  const cols = { display: "grid", gridTemplateColumns: "minmax(116px, 1fr) 104px minmax(176px, 1fr) 104px", gap: 16, alignItems: "center" };
  const fast = ({ name: n, r }) => (r.kds
    ? <PdvSwitch stack={mobile ? "right" : "left"} gold on={r.fast} label={`Prioridade para ${n}`} onToggle={() => change(n, { fast: !r.fast }, r.fast ? `${n} volta para a ordem de chegada` : `${n} passa na frente na cozinha`)} />
    : <span style={{ fontSize: 13, lineHeight: 1.3, color: "var(--fg-3)", ...(mobile ? { width: 96, textAlign: "right" } : {}) }}>Não passa na cozinha</span>);

  return (
    <div style={_pdvCols}>
      <section style={{ ...card, flex: "1 1 min(600px, 100%)", display: "grid", gap: 14 }}>
        {mobile ? (
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", paddingBottom: 8, ...dim, fontWeight: 600 }}><span>Categoria</span><span>Prioridade</span></div>
            {list.map((c) => (
              <div key={c.name} style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 68, borderTop: "1px solid var(--line-soft)" }}>
                <button type="button" aria-label={`Alterar destino de ${c.name}`} onClick={() => onEdit(c.name)} style={{ flex: 1, minWidth: 0, minHeight: 60, padding: 0, border: 0, background: "transparent", fontFamily: "inherit", textAlign: "left", lineHeight: 1.35, cursor: "pointer" }}>
                  <span style={{ ...name, display: "block" }}>{c.name}</span>
                  <span style={{ fontSize: 13, color: "var(--fg-3)" }}>{_pdvRouteText({ ...c.r, fast: false })} · <b style={{ fontWeight: 600, color: "var(--accent-bright)" }}>Alterar</b></span>
                </button>
                {fast(c)}
              </div>
            ))}
          </div>
        ) : (
          <div>
            <div aria-hidden="true" style={{ ...cols, paddingBottom: 10, ...dim, fontWeight: 600 }}><span>Categoria</span><span>Tela da cozinha</span><span>Impressora</span><span>Prioridade</span></div>
            {list.map((c) => (
              <div key={c.name} style={{ ...cols, minHeight: 62, borderTop: "1px solid var(--line-soft)", background: c.r.fast ? "rgba(255, 219, 112, 0.07)" : undefined, margin: "0 -10px", padding: "0 10px" }}>
                <span style={name}>{c.name}</span>
                <PdvSwitch stack="left" on={c.r.kds} label={`${c.name} na tela da cozinha`} onToggle={() => change(c.name, { kds: !c.r.kds }, c.r.kds ? `${c.name} não vai mais para a tela da cozinha` : `${c.name} vai para a tela da cozinha`)} />
                <PdvRoutePrinter r={c.r} category={c.name} printers={s.printers} onPick={(patch) => change(c.name, patch, `Impressora de ${c.name} salva`)} />
                {fast(c)}
              </div>
            ))}
          </div>
        )}
        {list.some((c) => !c.r.kds && !c.r.print) && <span style={{ ...dim, color: "var(--warn)" }}>Sem tela da cozinha e sem impressora, o item só entra na conta: ninguém recebe aviso para preparar ou servir.</span>}
        {!mobile && !s.printers.length && <PdvPrinterHelp />}
      </section>
      {queue.length > 0 && (
        <section style={{ ...card, flex: "1 1 300px", display: "grid", gap: 14 }}>
          <div><PdvH2>Como fica a fila</PdvH2><span style={dim}>Exemplo com as suas escolhas.</span></div>
          <ol style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 8 }}>
            {queue.map((o, n) => (
              <li key={o.cat} style={{ display: "flex", alignItems: "center", gap: 12, minHeight: 58, padding: "7px 12px 7px 8px", borderRadius: 14, background: "var(--bg-2)", border: `1.5px solid ${o.fast ? "var(--attn)" : "var(--line)"}` }}>
                <span className="tnum" style={{ flex: "none", minWidth: 42, height: 42, borderRadius: 12, display: "grid", placeItems: "center", fontSize: 18, fontWeight: 800, background: o.fast ? "var(--attn)" : "var(--pw-cream)", color: "#1d1d1b" }}>{n + 1}º</span>
                <span style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}><b style={{ display: "block", fontWeight: 700, color: "var(--fg-0)" }}>{o.tab}</b><span style={{ fontSize: 13.5, color: "var(--fg-3)", overflowWrap: "anywhere" }}>{o.cat}</span></span>
                <span className="tnum" style={{ fontSize: 13.5, color: "var(--fg-3)" }}>{o.created_at}</span>
                {o.fast && <span role="img" aria-label="Prioridade" style={{ display: "grid", color: "var(--pw-attn)" }}><PdvIc d="up" w={2.8} /></span>}
              </li>
            ))}
          </ol>
          <span style={dim}>O que já está em produção não para. Entre pedidos com prioridade, vale a ordem de chegada.</span>
          <span style={dim}>Se o pedido misturar categorias com e sem prioridade, a cozinha recebe um card para cada, com o mesmo número.</span>
        </section>
      )}
    </div>
  );
}

// Token da Neemo. Ele só vai: depois de salvo, a tela nunca o recebe de volta.
function PdvNeemoSetup({ d, mobile, card }) {
  const [token, setToken] = useState("");
  const [ask, setAsk] = useState(false);
  const s = d.settings, on = s.neemo_on, ok = d.neemo?.ok_at || s.neemo_ok_at, error = d.neemo ? d.neemo.error : s.neemo_error;
  const h = { height: mobile ? 48 : 44, justifyContent: "center" };
  const call = async (action, payload, msg) => { const done = await d.run(action, payload, msg); if (done) await d.reloadCatalog(); return done; };
  return (
    <>
      <section style={{ ...card, display: "grid", gap: 14, fontSize: 14, lineHeight: 1.5, color: "var(--fg-2)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}><PdvH2 style={{ flex: 1 }}>Conexão</PdvH2><CkPill tone={!on ? "neutral" : error ? "crit" : "ok"}>{!on ? "Desligada" : error ? "Com problema" : "Ligada"}</CkPill></div>
        {on && error && <span role="alert" style={{ fontWeight: 600, color: "var(--crit)" }}>{error}</span>}
        {on && <span className="tnum">{d.cash ? `Última busca: ${ok ? _pdvDateTime(ok) : "ainda não"}. Busca de novo a cada minuto, com o PDV aberto.` : "O caixa está fechado: os pedidos entram quando ele abrir."}</span>}
        {d.isAdmin ? <>
          <FormRow label={on ? "Trocar o token" : "Token da Neemo"} hint="No painel da Neemo: Configurações > Integração > Nova integração. Copie a coluna Token_account.">
            <input className="input" type="password" autoComplete="off" spellCheck={false} value={token} onChange={(e) => setToken(e.target.value)} placeholder="Cole aqui" style={{ height: 46, fontSize: 15 }} />
          </FormRow>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <CkBusyButton variant="primary" busyLabel="Carregando…" style={h} disabled={!token.trim()} onClick={async () => { if (await call("neemo_connect", { token: token.trim() }, "Neemo conectada")) setToken(""); }}>{on ? "Trocar token" : "Conectar"}</CkBusyButton>
            {on && d.cash && <CkBusyButton busyLabel="Carregando…" style={h} onClick={async () => { const r = await d.neemoSync(true); if (r && !r.error) window.showToast?.(r.added ? `${r.added} ${r.added === 1 ? "pedido novo" : "pedidos novos"}` : "Nenhum pedido novo", { tone: "ok" }); }}>Buscar agora</CkBusyButton>}
            {on && <button type="button" className="btn" style={h} onClick={() => setAsk(true)}>Desconectar</button>}
          </div>
        </> : <span>Só um administrador muda a conexão.</span>}
      </section>
      <section style={{ ...card, display: "grid", gap: 8, fontSize: 14, lineHeight: 1.5, color: "var(--fg-2)" }}>
        <PdvH2>Como funciona</PdvH2>
        <span>Com o caixa aberto, o pedido novo é aceito sozinho e aparece na Cozinha como “Pedido 123 · Entrega” ou “Retirada”. Com o caixa fechado, aceite na Neemo.</span>
        <span>Ao marcar pronto, a comanda completa sai na impressora padrão, com endereço, itens, valores e pagamento. O pedido sai da Cozinha e espera em Mesas para ser finalizado.</span>
        <span>A Neemo é avisada quando a retirada fica pronta ou é entregue e quando a entrega sai.</span>
        <span>Em Mesas, confira a forma de pagamento e toque em “Saiu para entrega” ou “Entregue”: o total com a taxa de entrega entra no caixa. No cartão, escolha débito ou crédito.</span>
        <span>No fechamento do caixa, vai para o Faturamento junto com as mesas. Não lance essas vendas à mão.</span>
        <span>Cancelou na Neemo antes de sair, ele some da Cozinha e não entra no caixa.</span>
      </section>
      {ask && <PdvForm mobile={mobile} title="Desconectar a Neemo?" label="Desconectar" danger onClose={() => setAsk(false)} onSubmit={() => call("neemo_disconnect", {}, "Neemo desconectada")}>
        <span>Os pedidos novos param de chegar na Cozinha. Os que já estão nela continuam.</span>
      </PdvForm>}
    </>
  );
}

function PdvSetup({ d, mobile, user, onLogout }) {
  const [sec, setSec] = useState(mobile ? null : "tables"); // no celular, null = a lista de assuntos
  const top = useRef(null), moved = useRef(false);
  useEffect(() => { if (moved.current) top.current?.scrollIntoView({ block: "start" }); moved.current = true; }, [sec]);
  const [dialog, setDialog] = useState(null); // { tables } | { table } | { waiter } | { waiterQr }
  const [f, setF] = useState({});
  const s = d.settings;
  const [taxa, setTaxa] = useState(String(Number(s.service_pct)).replace(".", ","));
  const [sel, setSel] = useState(null);
  const table = d.tables.find((t) => t.id === sel) || d.tables[0];
  const pct = pdvMoney(taxa);
  const close = () => setDialog(null);
  const open = (dlg, init = {}) => { setF(init); setDialog(dlg); };
  const h = { height: mobile ? 48 : 44, justifyContent: "center" };
  const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);
  const card = { ..._pdvCard, padding: mobile ? 16 : 20 };
  const field = { height: 46, fontSize: 15 };
  const dark = s.qr_dark;

  const addTables = () => {
    const n = parseInt(f.count, 10), from = parseInt(f.from, 10);
    const rows = Array.from({ length: n }, (_, i) => ({ label: `${f.prefix.trim()} ${from + i}`, sort_order: from + i }));
    return d.save(dbPdvSave(d.tid, "pdv_tables", rows), n === 1 ? "Mesa cadastrada" : "Mesas cadastradas");
  };
  const newTables = () => open({ tables: true }, { prefix: "Mesa", from: String(Math.max(0, ...d.tables.map((t) => t.sort_order)) + 1), count: "1" });
  const [savingBg, setSavingBg] = useState(false);
  const setDark = async (v) => { if (savingBg || v === dark) return; setSavingBg(true); await d.save(dbPdvSaveSettings(d.tid, { qr_dark: v })); setSavingBg(false); };

  const tables = (
    <div style={{ display: "grid", gap: 14 }}>
      {local && <div style={{ fontSize: 13, color: "var(--warn)" }}>Você está no endereço de testes (localhost). Baixe os QR codes pelo endereço oficial do sistema, senão eles não abrem no celular do cliente.</div>}
      <div style={_pdvCols}>
        <div style={{ flex: "1 1 min(400px, 100%)", minWidth: 0, display: "grid", gap: 18 }}>
          <section style={{ ...card, display: "grid", gap: 14 }}>
          <div><PdvH2>Mesas</PdvH2><span style={{ fontSize: 13, color: "var(--fg-3)" }}>{table ? "Toque em uma mesa para ver a placa dela." : "Nenhuma mesa cadastrada."}</span></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(56px, 1fr))", gap: 8 }}>
            {d.tables.map((t) => { const on = t.id === table?.id, { word, num } = _pdvShort(t.label); return (
              <button key={t.id} type="button" className="tnum" aria-label={t.label} aria-pressed={on} onClick={() => setSel(t.id)} style={{ height: 54, minWidth: 0, padding: 2, borderRadius: 12, fontFamily: "inherit", fontWeight: 600, cursor: "pointer", overflow: "hidden", border: `1px solid ${on ? "var(--fg-0)" : "var(--line)"}`, background: on ? "var(--fg-0)" : "var(--bg-1)", color: on ? "var(--bg-1)" : "var(--fg-2)", fontSize: num ? 18 : 12, lineHeight: 1.1 }}>
                {word && <span style={{ display: "block", fontSize: 11 }}>{word}</span>}{num}
              </button>); })}
            <button type="button" className="btn" aria-label="Adicionar mesas" title="Adicionar mesas" onClick={newTables} style={{ height: 54, padding: 0, justifyContent: "center", borderRadius: 12, borderStyle: "dashed", borderColor: "var(--line-strong)" }}><PdvIc d="plus" w={2} /></button>
          </div>
          </section>
          {table && (
            <section style={{ ...card, display: "grid", gap: 14 }}>
              <div><PdvH2>Placa com QR code</PdvH2><span style={{ fontSize: 13, color: "var(--fg-3)" }}>O fundo vale para todas as mesas.</span></div>
              <div style={{ display: "grid", gap: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: "var(--fg-0)" }}>Fundo da placa{savingBg && <span style={{ fontWeight: 400, color: "var(--fg-3)" }}> · Carregando…</span>}</span>
                <div role="group" aria-label="Fundo da placa" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
                  <PdvChoice on={!dark} color="#fff" label="Branco" onClick={() => setDark(false)} />
                  <PdvChoice on={dark} color={PDV_BLACK} label="Preto" onClick={() => setDark(true)} />
                </div>
                {dark && <span style={{ fontSize: 13, lineHeight: 1.4, color: "var(--warn)" }}>Alguns celulares antigos não leem QR code branco no preto. Imprima um e teste antes de fazer todos.</span>}
              </div>
              <CkBusyButton style={{ ...h, fontWeight: 600 }} onClick={() => pdvQrPdf(d, d.tables)}><PdvIc d="download" size={16} w={2} /> Baixar todos em PDF</CkBusyButton>
              <span style={{ fontSize: 13, lineHeight: 1.4, color: "var(--fg-3)" }}>12 placas por folha A4, cada QR com 5 x 5 cm. Imprima em tamanho real (100%), sem ajustar à página.</span>
            </section>
          )}
        </div>
        {table && (
          <section style={{ ...card, flex: "1 1 300px", display: "grid", justifyItems: "center", alignContent: "start", gap: 14 }}>
            <div style={{ width: 236, padding: "15px 22px 13px", display: "grid", justifyItems: "center", gap: 11, textAlign: "center", border: `1px solid ${dark ? PDV_BLACK : "var(--line)"}`, background: dark ? PDV_BLACK : "#fff", color: dark ? "#fff" : PDV_BLACK }}>
              <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <PdvBrandMark {..._pdvBrand(d)} dark={dark} width={100} />
                <div style={{ minWidth: 0, fontSize: 18, fontWeight: 700, lineHeight: 1.1, overflowWrap: "break-word", textAlign: "right" }}>{table.label}</div>
              </div>
              <div style={{ width: "100%" }} dangerouslySetInnerHTML={{ __html: pdvQrSvg(pdvTableLink(table), dark) }} />
              <div style={{ fontSize: 11.5, lineHeight: 1.3, textWrap: "balance" }}>{pdvQrText(d)}</div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
              <CkBusyButton style={h} onClick={() => pdvQrPdf(d, [table])}>Baixar PDF</CkBusyButton>
              <CkBusyButton style={h} onClick={() => _pdvCopy(pdvTableLink(table))}>Copiar link</CkBusyButton>
              <button type="button" className="btn" style={h} onClick={() => open({ table }, { label: table.label })}>Editar</button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
  const waiters = (
    <section style={{ ...card, display: "grid", gap: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <button className="btn" data-variant="primary" style={{ ...h, fontWeight: 600 }} onClick={() => open({ waiter: {} }, { name: "", pin: "" })}><PdvIc d="plus" size={15} w={2} /> Novo garçom</button>
        <button className="btn" style={h} onClick={() => open({ waiterQr: true })}><PdvIc d="link" size={15} w={2} /> Link do garçom</button>
      </div>
      <div>
        {d.waiters.length === 0 && <span style={{ fontSize: 14, color: "var(--fg-3)" }}>Nenhum garçom cadastrado.</span>}
        {d.waiters.map((w) => (
          <div key={w.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, minHeight: 60, padding: "8px 0", borderTop: "1px solid var(--line-soft)", fontSize: 14 }}>
            <span aria-hidden="true" style={{ flex: "none", width: 40, height: 40, borderRadius: "50%", background: "var(--accent-soft)", color: "var(--accent-bright)", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 600, opacity: w.active ? 1 : 0.5 }}>{w.name.slice(0, 2).toUpperCase()}</span>
            <span style={{ flex: 1, minWidth: 90, lineHeight: 1.35 }}><b style={{ display: "block", fontWeight: 600, color: "var(--fg-0)" }}>{w.name}</b><span style={{ fontSize: 13, color: "var(--fg-3)" }}>{w.active ? "Ativo" : "Não entra no celular"}</span></span>
            <button className="btn" style={h} onClick={() => open({ waiter: w }, { name: w.name, pin: "" })}>Editar</button>
            <CkBusyButton style={h} onClick={async () => { await d.run("waiter_save", { id: w.id, name: w.name, active: !w.active }); await d.reloadCatalog(); }}>{w.active ? "Desativar" : "Ativar"}</CkBusyButton>
          </div>
        ))}
      </div>
    </section>
  );
  const printing = (
    <section style={{ ...card, display: "grid", gap: 12, fontSize: 14, lineHeight: 1.5, color: "var(--fg-2)" }}>
      <PdvH2>Programa para Windows</PdvH2>
      <span>Abre o PDV maximizado e imprime os pedidos sozinho.</span>
      {PDV_AUTO_PRINT && <span style={{ color: "var(--ok)", fontWeight: 600 }}>Ligada nesta janela.</span>}
      {mobile ? <span>Instale no computador Windows ligado à impressora: abra o PDV nele e entre em Configurar.</span> : (
        <>
          <ol style={{ margin: 0, paddingLeft: 20, display: "grid", gap: 6 }}>
            <li>No computador ligado à impressora, baixe o arquivo e salve na área de trabalho.</li>
            <li>Abra o arquivo, escolha a impressora padrão e salve. Para usar outra em uma categoria, vá em Cozinha e impressão.</li>
            <li>Entre com seu login. O PDV abre maximizado; se fechar a janela, o programa continua imprimindo, com a baleia perto do relógio.</li>
            <li>Quando sai uma versão nova, aparece uma janela para atualizar. Sem clique, ele se atualiza sozinho quando o PDV está parado.</li>
          </ol>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <CkBusyButton style={{ ...h, fontWeight: 600 }} onClick={pdvDownloadPrintBat}><PdvIc d="download" size={16} w={2} /> Baixar para Windows</CkBusyButton>
            <span style={{ flex: "1 1 180px", fontSize: 13, color: "var(--fg-3)" }}>Use em um computador só, senão cada pedido sai duas vezes.</span>
          </div>
        </>
      )}
    </section>
  );
  const settings = (
    <div style={{ display: "grid", gap: 14 }}>
      <section style={{ ...card, display: "grid", gap: 14 }}>
        <FormRow label="Taxa de serviço das mesas (%)" hint="Vale para as próximas mesas abertas."><input className="input tnum" inputMode="decimal" value={taxa} onChange={(e) => setTaxa(e.target.value)} style={{ ...field, width: 110 }} /></FormRow>
        <CkBusyButton variant="primary" style={{ ...h, justifySelf: "start" }} disabled={pct == null || pct > 30 || pct === Number(s.service_pct)}
          onClick={() => d.save(dbPdvSaveSettings(d.tid, { service_pct: pct }), "Taxa salva")}>Salvar taxa</CkBusyButton>
      </section>
      <section style={{ ...card, display: "flex", alignItems: "center", gap: 14 }}>
        <span style={{ flex: 1, lineHeight: 1.4 }}><PdvH2>Pedido pelo QR code</PdvH2><span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>O cliente pede sem esperar o garçom: a mesa abre sozinha e o pedido vai direto para o preparo.</span></span>
        <PdvSwitch stack="right" on={s.qr_ordering} label="Pedido pelo QR code" onToggle={() => d.save(dbPdvSaveSettings(d.tid, { qr_ordering: !s.qr_ordering }), s.qr_ordering ? "Pedido pelo QR code desligado" : "Pedido pelo QR code ligado")} />
      </section>
      <PendingFeature variant="block" label="Nota fiscal (NFC-e), maquininha e Pix integrados" hint="Por enquanto o PDV só registra a forma de pagamento. A nota continua no emissor atual." />
    </div>
  );
  const online = (
    <>
      <section style={{ ...card, display: "flex", alignItems: "center", gap: 14 }}>
        <span style={{ flex: 1, lineHeight: 1.4 }}><PdvH2>Pedidos pelo cardápio digital</PdvH2><span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>O cliente abre o link, informa nome e telefone e pede para retirar. Só aceita pedido com o caixa aberto.</span></span>
        <PdvSwitch stack="right" on={s.online_ordering} label="Pedidos pelo cardápio digital" onToggle={() => d.save(dbPdvSaveSettings(d.tid, { online_ordering: !s.online_ordering }), s.online_ordering ? "Cardápio digital desligado" : "Cardápio digital ligado")} />
      </section>
      <section style={{ ...card, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 18 }}>
        <PdvQr text={pdvOnlineLink(s)} size={150} />
        <div style={{ flex: "1 1 240px", minWidth: 0, display: "grid", gap: 10 }}>
          <PdvH2>Link para enviar aos clientes</PdvH2>
          <span style={{ fontSize: 14, color: "var(--fg-2)", overflowWrap: "anywhere" }}>{pdvOnlineLink(s)}</span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <CkBusyButton variant="primary" style={h} onClick={() => _pdvCopy(pdvOnlineLink(s))}>Copiar link</CkBusyButton>
          </div>
        </div>
      </section>
      <PendingFeature variant="block" label="Entrega e pagamento pelo cardápio digital" hint="Por enquanto o cliente só retira e paga no balcão." />
    </>
  );
  const kitchenLink = (
    <section style={{ ...card, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 18 }}>
      <PdvQr text={pdvKitchenLink()} size={150} />
      <div style={{ flex: "1 1 240px", minWidth: 0, display: "grid", gap: 10 }}>
        <PdvH2>Link da tela da cozinha</PdvH2>
        <span style={{ fontSize: 13.5, lineHeight: 1.45, color: "var(--fg-3)" }}>Abra no tablet ou monitor da cozinha: mostra só os pedidos, sem o resto do PDV. Na primeira vez, entre com um login que tenha acesso ao PDV.</span>
        <span style={{ fontSize: 14, color: "var(--fg-2)", overflowWrap: "anywhere" }}>{pdvKitchenLink()}</span>
        <div><CkBusyButton variant="primary" style={h} onClick={() => _pdvCopy(pdvKitchenLink())}>Copiar link</CkBusyButton></div>
      </div>
    </section>
  );
  const brand = <PdvBrandCard key={[s.operation_id, s.button_color, s.logo_path].join()} d={d} style={card} />;
  const narrow = (x) => <div style={{ display: "grid", gap: 14, maxWidth: 760 }}>{x}</div>;
  const nFast = pdvCategories(d.items).filter((c) => pdvRoute(s.routes, c.name).fast).length, nWait = d.waiters.filter((w) => w.active).length;
  const sections = [
    { id: "tables", icon: "table", label: "Mesas e QR codes", now: `${d.tables.length} ${d.tables.length === 1 ? "mesa" : "mesas"}`, about: "Cadastre as mesas e baixe a placa de cada uma.", body: () => tables },
    { id: "waiters", icon: "people", label: "Garçons", now: `${nWait} ${nWait === 1 ? "ativo" : "ativos"}`, about: "Entram pelo celular com o link e o PIN.", body: () => narrow(waiters) },
    { id: "kitchen", icon: "fire", label: "Cozinha e impressão", now: nFast ? `${nFast} com prioridade` : "Por categoria", about: "Para onde vai cada categoria do cardápio e quais passam na frente. Vale para os próximos pedidos.", body: () => <>{kitchenLink}<PdvKitchenSetup d={d} mobile={mobile} card={card} onEdit={(route) => open({ route })} /></> },
    { id: "service", icon: "pct", label: "Atendimento", now: `Taxa de ${String(Number(s.service_pct)).replace(".", ",")}%`, about: "Taxa de serviço e pedido pelo QR code.", body: () => narrow(settings) },
    { id: "online", icon: "food", label: "Cardápio digital", now: s.online_ordering ? "Ligado" : "Desligado", about: "Pedido por link, para retirar. Usa o mesmo cardápio do QR code das mesas.", body: () => narrow(online) },
    { id: "neemo", icon: "link", label: "Neemo", now: !s.neemo_on ? "Desligada" : (d.neemo ? d.neemo.error : s.neemo_error) ? "Com problema" : "Ligada", about: "Pedidos de entrega e retirada do aplicativo, direto na Cozinha.", body: () => narrow(<PdvNeemoSetup d={d} mobile={mobile} card={card} />) },
    { id: "brand", icon: "brand", label: "Marca", now: s.title, about: "O que o cliente vê no cardápio, no QR code e na conta impressa.", body: () => brand },
    { id: "pc", icon: "pc", label: "Computador do caixa", now: "Programa para Windows", about: "Programa que abre o PDV e imprime os pedidos.", body: () => narrow(printing) },
  ];
  const cur = sections.find((x) => x.id === sec);
  const head = cur && <div><h2 style={{ margin: 0, fontSize: mobile ? 22 : 30, fontWeight: 800, letterSpacing: "-0.04em", lineHeight: 1.1, color: "var(--fg-0)" }}>{cur.label}</h2><div style={{ marginTop: 5, fontSize: 14.5, lineHeight: 1.45, color: "var(--fg-3)" }}>{cur.about}</div></div>;
  const item = { display: "flex", alignItems: "center", width: "100%", border: 0, fontFamily: "inherit", textAlign: "left", cursor: "pointer" };

  return (
    <div ref={top} style={{ scrollMarginTop: 20 }}>
      {mobile ? (cur ? (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14 }}>
          <button type="button" className="btn" onClick={() => setSec(null)} style={{ height: 44, justifySelf: "start" }}><PdvIc d="back" size={16} w={2.2} /> Configurar</button>
          {head}{cur.body()}
        </div>
      ) : (
        <nav aria-label="Assuntos" style={{ ..._pdvCard, overflow: "hidden" }}>
          {sections.map((x, n) => (
            <button key={x.id} type="button" onClick={() => setSec(x.id)} style={{ ...item, gap: 14, minHeight: 74, padding: "10px 14px", borderTop: n ? "1px solid var(--line)" : 0, background: "transparent", color: "var(--fg-0)" }}>
              <span aria-hidden="true" style={{ flex: "none", width: 44, height: 44, borderRadius: 13, display: "grid", placeItems: "center", background: "var(--bg-2)", color: "var(--accent-bright)" }}><PdvIc d={x.icon} size={20} w={2} /></span>
              <span style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}><b style={{ display: "block", fontSize: 16.5, fontWeight: 600 }}>{x.label}</b><span className="tnum" style={{ fontSize: 14, color: "var(--fg-3)" }}>{x.now}</span></span>
              <PdvIc d="go" w={2} />
            </button>
          ))}
        </nav>
      )) : (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 28 }}>
          <nav aria-label="Assuntos" style={{ flex: "0 0 268px", display: "grid", gap: 4, position: "sticky", top: 0 }}>
            {sections.map((x) => { const on = x.id === sec; return (
              <button key={x.id} type="button" aria-current={on ? "page" : undefined} onClick={() => setSec(x.id)} style={{ ...item, gap: 13, minHeight: 64, padding: "8px 14px", borderRadius: 16, background: on ? "var(--accent-bright)" : "transparent", color: on ? "var(--accent-fg)" : "var(--fg-0)" }}>
                <PdvIc d={x.icon} size={20} w={2} />
                <span style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}><b style={{ display: "block", fontSize: 15.5, fontWeight: on ? 700 : 600 }}>{x.label}</b><span className="tnum" style={{ fontSize: 13.5, color: on ? "inherit" : "var(--fg-3)" }}>{x.now}</span></span>
              </button>); })}
            {onLogout && (
              <button type="button" onClick={() => open({ logout: true })} style={{ ...item, gap: 13, minHeight: 64, marginTop: 10, padding: "8px 14px", borderRadius: 16, border: "1px solid var(--line-strong)", background: "transparent", color: "var(--fg-0)" }}>
                <PdvIc d="out" size={20} w={2} />
                <span style={{ flex: 1, minWidth: 0, lineHeight: 1.3 }}><b style={{ display: "block", fontSize: 15.5, fontWeight: 600 }}>Sair da conta</b><span style={{ fontSize: 13.5, color: "var(--fg-3)", overflowWrap: "anywhere" }}>{user?.name || user?.email}</span></span>
              </button>
            )}
          </nav>
          <div style={{ flex: "999 1 520px", minWidth: 0, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 18 }}>{head}{cur.body()}</div>
        </div>
      )}

      {dialog?.logout && (
        <PdvForm mobile={mobile} title="Sair da conta?" label="Sair da conta" onClose={close} onSubmit={() => { onLogout(); }}>
          <span>O PDV só volta a abrir neste computador quando alguém entrar com e-mail e senha.</span>
        </PdvForm>
      )}
      {dialog?.route && <PdvRouteForm d={d} category={dialog.route} mobile={mobile} onClose={close} />}
      {dialog?.tables && (
        <PdvForm mobile={mobile} title="Adicionar mesas" label="Adicionar" onClose={close} onSubmit={addTables}
          disabled={!f.prefix.trim() || !(parseInt(f.from, 10) >= 0) || !(parseInt(f.count, 10) >= 1 && parseInt(f.count, 10) <= 100)}>
          <FormRow label="Nome" hint="Ex.: Mesa, Varanda, Balcão."><input className="input" maxLength={20} value={f.prefix} onChange={(e) => setF({ ...f, prefix: e.target.value })} style={field} /></FormRow>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <FormRow label="Quantas"><input className="input" type="number" min={1} max={100} value={f.count} onChange={(e) => setF({ ...f, count: e.target.value })} style={field} /></FormRow>
            <FormRow label="A partir do número"><input className="input" type="number" min={0} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} style={field} /></FormRow>
          </div>
        </PdvForm>
      )}
      {dialog?.table && (() => {
        const t = d.tables.find((x) => x.id === dialog.table.id);
        if (!t) return null;
        return (
          <PdvForm mobile={mobile} title={t.label} label="Salvar nome" disabled={!f.label.trim() || f.label.trim() === t.label} onClose={close}
            onSubmit={() => d.save(dbPdvSave(d.tid, "pdv_tables", { id: t.id, label: f.label.trim() }), "Mesa salva")}>
            <FormRow label="Nome da mesa"><input className="input" maxLength={30} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} style={field} /></FormRow>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <CkBusyButton style={h} title="O QR code impresso deixa de funcionar" onClick={() => d.save(dbPdvSave(d.tid, "pdv_tables", { id: t.id, token: crypto.randomUUID() }), "QR code novo gerado. Imprima de novo: o antigo parou de funcionar.")}>Gerar outro QR</CkBusyButton>
              <CkBusyButton style={h} variant="danger" onClick={async () => { if (await d.save(dbPdvSave(d.tid, "pdv_tables", { id: t.id, active: false }), "Mesa excluída")) close(); }}>Excluir mesa</CkBusyButton>
            </div>
            <span style={{ fontSize: 13, color: "var(--fg-3)" }}>Gerar outro QR faz a placa já impressa parar de funcionar.</span>
          </PdvForm>
        );
      })()}
      {dialog?.waiter && (
        <PdvForm mobile={mobile} title={dialog.waiter.id ? "Editar garçom" : "Novo garçom"} label="Salvar" onClose={close}
          disabled={f.name.trim().length < 2 || !(f.pin.length === 4 || (dialog.waiter.id && !f.pin))}
          onSubmit={async () => { const ok = await d.run("waiter_save", { id: dialog.waiter.id, name: f.name, pin: f.pin || null }, "Garçom salvo"); if (ok) await d.reloadCatalog(); return ok; }}>
          <FormRow label="Nome"><input className="input" autoFocus maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} style={field} /></FormRow>
          <FormRow label="PIN de 4 números" hint={dialog.waiter.id ? "Deixe vazio para manter. Um PIN novo desconecta o celular do garçom." : "Cada garçom usa o seu."}>
            <input className="input" inputMode="numeric" autoComplete="off" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, "").slice(0, 4) })} style={field} />
          </FormRow>
        </PdvForm>
      )}
      {dialog?.waiterQr && (
        <PdvDialog mobile={mobile} title="Link do garçom" subtitle="Aponte a câmera do celular do garçom e entre com o PIN." onClose={close}>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
            <PdvQr text={pdvWaiterLink(s)} />
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
              <CkBusyButton style={h} onClick={() => _pdvCopy(pdvWaiterLink(s))}>Copiar link</CkBusyButton>
              <CkBusyButton style={h} title="O link antigo deixa de funcionar" onClick={() => d.save(dbPdvSaveSettings(d.tid, { waiter_link: crypto.randomUUID() }), "Link novo gerado. O antigo parou de funcionar.")}>Gerar outro link</CkBusyButton>
            </div>
          </div>
        </PdvDialog>
      )}
    </div>
  );
}

// =====================================================================
// Página
// =====================================================================
const pdvTabsOf = (d) => [
  { id: "floor", label: "Mesas", count: d.open.length || undefined, tone: d.tables.some((t) => t.call_at) ? "crit" : undefined },
  { id: "kitchen", label: "Cozinha", count: d.kitchen.filter((o) => o.status !== "ready").length || undefined },
  { id: "cash", label: "Caixa" },
  ...(d.isAdmin ? [{ id: "sales", label: "Vendas" }] : []), // como no Caixa, operador não vê resultado
  { id: "menu", label: "Cardápio" },
  { id: "setup", label: "Configurar" },
];

// Programa do Windows (pdv-impressao.bat abre ?pdv=1): a janela tem os botões do Windows. Em tela cheia (F11) eles somem e o Minimizar fica aqui.
// O programa lê o título da janela a cada segundo; este pede para minimizar.
async function pdvMinimize() {
  const old = document.title;
  document.title = "PDV-MINIMIZAR";
  await new Promise((r) => setTimeout(r, 2500));
  document.title = old;
}

const PDV_FULL = window.matchMedia("(display-mode: fullscreen)");
function usePdvFull() {
  const [full, setFull] = useState(PDV_FULL.matches);
  useEffect(() => { const on = () => setFull(PDV_FULL.matches); PDV_FULL.addEventListener("change", on); return () => PDV_FULL.removeEventListener("change", on); }, []);
  return full;
}

const _pdvBar = { display: "inline-flex", alignItems: "center", gap: 8, height: 44, padding: "0 13px", border: 0, borderRadius: 12, background: "transparent", fontFamily: "inherit", fontSize: 14.5, whiteSpace: "nowrap", cursor: "pointer" };

// user e onLogout: só no programa do Windows. Ele não abre os outros módulos, então a tela de
// Requisições entra como mais uma seção, para quem tem acesso a ela.
function Pdv({ user, onLogout }) {
  const d = usePdvData();
  const [kept] = useState(_pdvTakeView); // de antes de uma atualização automática
  const [tab, setTab] = useState(kept.tab || "floor");
  const [sel, setSel] = useState(kept.sel || null); // { id, pay }
  const [kds, setKds] = useState(!!kept.kds); // tela da cozinha
  const update = usePdvAutoUpdate({ tab, sel, kds }, d.stale);
  const full = usePdvFull();

  if (d.loading) return <PageLoading label="Carregando o PDV…" />;
  if (!d.ready) return <div style={{ padding: 32 }}><PendingFeature variant="block" label="PDV" hint="Disponível só nas unidades com o PDV ligado e com o banco de dados online." /></div>;
  const current = d.tabs.find((t) => t.id === sel?.id);
  const panel = current && (tab === "floor" ? current.status === "open" : tab === "cash");
  const open = (id, pay) => setSel({ id, pay: !!pay });
  const tabs = pdvTabsOf(d);
  if (PDV_APP && window.getAllowedModules(user).includes("requests")) tabs.splice(3, 0, { id: "requests", label: "Requisições" });

  // Ocupa a altura da página: cada lado rola sozinho e o total da conta fica sempre à vista.
  return (
    <div style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column" }}>
      <header style={{ flex: "none", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, minHeight: 64, padding: "8px 24px", background: PDV_WOOD.bar, color: PDV_WOOD.ink, borderBottom: `1px solid ${PDV_WOOD.line}` }}>
        <img src={import.meta.env.BASE_URL + "icon.png"} alt="" style={{ width: 30, height: 30, objectFit: "contain" }} />
        <h1 style={{ margin: 0, padding: "0 16px 0 2px", fontSize: 22, fontWeight: 700, letterSpacing: "-0.03em" }}>PDV</h1>
        <nav aria-label="Seções do PDV" style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          {tabs.map((t) => {
            const on = t.id === tab, crit = t.tone === "crit";
            return (
              <button key={t.id} type="button" aria-current={on ? "page" : undefined} onClick={() => { setTab(t.id); setSel(null); }} style={{ ..._pdvBar, padding: "0 16px", fontSize: 15, fontWeight: on ? 700 : 500, background: on ? PDV_WOOD.gold : "transparent", color: on ? PDV_WOOD.onGold : PDV_WOOD.dim }}>
                {t.label}
                {t.count != null && <span className="tnum" style={{ minWidth: 22, height: 22, padding: "0 6px", borderRadius: 11, fontSize: 12, fontWeight: 700, display: "inline-grid", placeItems: "center", background: crit ? "#dd0c15" : on ? "rgba(29,29,27,.14)" : PDV_WOOD.line, color: crit ? "#fff" : "inherit" }}>{t.count}</span>}
              </button>
            );
          })}
        </nav>
        <span style={{ flex: 1 }} />
        <span className="tnum" role="status" style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: d.stale ? 700 : 400, color: d.stale ? "var(--pw-crit)" : PDV_WOOD.dim }}>
          <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: "50%", background: d.stale ? "#ff5a4a" : d.cash ? "#a5c715" : PDV_WOOD.edge }} />
          {d.stale ? "Sem conexão: os dados podem estar desatualizados" : d.cash ? `Caixa aberto às ${_pdvTime(d.cash.opened_at)}` : "Caixa fechado"}
        </span>
        {d.neemo?.error && <span role="alert" style={{ fontSize: 14, fontWeight: 700, color: "var(--pw-crit)" }}>Neemo: {d.neemo.error}</span>}
        {PDV_AUTO_PRINT && <CkPill tone="ok">Impressão automática ligada: deixe esta janela no PDV</CkPill>}
        {PDV_APP && full && <CkBusyButton onClick={pdvMinimize} style={{ ..._pdvBar, color: PDV_WOOD.dim }}><PdvIc d="down" size={18} /> Minimizar</CkBusyButton>}
      </header>
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {tab === "floor" && <PdvFloor d={d} selected={panel ? current.id : null} panel={!!panel} onOpen={open} />}
        {tab === "requests" && <div className="pdv-dark pdv-requests" style={{ flex: 1, minWidth: 0 }}><window.Requests scope="all" pdv /></div>}
        {tab !== "floor" && tab !== "requests" && <div key={tab} className="pdv-dark" style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: "20px 28px 32px" }}>
          {tab === "cash" && <PdvCash d={d} onOpen={open} />}
          {tab === "kitchen" && !kds && <PdvKitchen d={d} onFull={() => setKds(true)} />}
          {tab === "sales" && d.isAdmin && <window.PdvSales d={d} onMenu={() => setTab("menu")} />}
          {tab === "menu" && <PdvMenu d={d} />}
          {tab === "setup" && <PdvSetup d={d} user={user} onLogout={onLogout} />}
        </div>}
        {kds && <PdvKds d={d} onClose={() => setKds(false)} />}
        {update && <PdvUpdate {...update} />}
        {panel && <PdvTab key={`${current.id}-${sel.pay}`} d={d} tab={current} startPay={sel.pay} onClose={() => setSel(null)} />}
      </div>
    </div>
  );
}

export { PdvIc, PdvH2, PdvDialog, _pdvCard, _pdvBRL }; // usados em page-pdv-sales.jsx
Object.assign(window, { Pdv, PdvKitchenLink, usePdvData, pdvTabsOf, PdvFloor, PdvTab, PdvKitchen, PdvCash, PdvMenu, PdvSetup });

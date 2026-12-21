// page-pdv.jsx — PDV de mesas (id 'pdv', slug #/pdv).
//
//   Mesas       → salão: abrir mesa, lançar pedido, conta, pagamento (parcial ou total).
//   Cozinha     → pedidos por setor de preparo: novo → em preparo → pronto → entregue.
//   Caixa       → abrir, sangria/suprimento, contas fechadas e fechamento.
//   Cardápio    → itens de venda (marca, categoria, preço, setor, foto, esgotado).
//   Configurar  → mesas e QR codes, garçons (PIN), taxa de serviço.
//
// O cliente usa public/mesa.html (QR) e o garçom public/garcom.html (link + PIN).
// Regras no banco; operação só pela edge fn `pdv`. Compartilhado com page-mobile-pdv.jsx via window.

import qrcode from "qrcode-generator";
import { pdvTotals, pdvSplit, pdvMoney, pdvParseList, pdvToPrint, pdvCategories, pdvPickQty, pdvGroupQty, pdvMissing, pdvPicksKey, pdvPick, pdvPicked, pdvUnitPrice, pdvOptionLines, pdvFrom, pdvSoldOut, pdvParseOptions } from "./lib-pdv.js";
import printBat from "./pdv-impressao.bat?raw";
import printIco from "./pdv-impressao.ico?url";

const PDV_POLL_MS = 5000;
const _pdvBRL = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const _pdvInput = (v) => (Number(v) || 0).toFixed(2).replace(".", ",");
const _pdvTime = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const _pdvDateTime = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const _pdvMin = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
const _pdvAgo = (iso) => { const m = _pdvMin(iso); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`; };
const _pdvPage = (file, key, value) => `${window.location.origin}${import.meta.env.BASE_URL}${file}?${key}=${value}`;
const pdvTableLink = (t) => _pdvPage("mesa.html", "m", t.token);
const pdvWaiterLink = (s) => _pdvPage("garcom.html", "u", s.waiter_link);
// Janela oculta aberta pelo pdv-impressao.bat: imprime sozinha cada pedido novo.
// O programa da bandeja lê o título dela (PDV-…) para saber se está funcionando.
const PDV_AUTO_PRINT = new URLSearchParams(window.location.search).get("impressao") === "1";
const PDV_PRINTING = "PDV-IMPRIMINDO";
if (PDV_AUTO_PRINT) {
  document.title = "PDV-SEM-LOGIN";
  // Login ou saída feitos na janela visível (mesmo perfil do Chrome).
  window.addEventListener("storage", (e) => {
    if (e.key !== "stockkitchen.session.v1" || (e.newValue && document.title === PDV_PRINTING)) return;
    window.location.hash = "#/pdv";
    window.location.reload();
  });
}
const _pdvPhoto = (path) => `${window.SK_CONFIG?.supabaseUrl}/storage/v1/object/public/pdv-menu/${path}`;

const PDV_STATUS = {
  new:       { label: "Novo",       tone: "accent", next: "preparing", action: "Iniciar preparo" },
  preparing: { label: "Em preparo", tone: "warn",   next: "ready",     action: "Marcar pronto" },
  ready:     { label: "Pronto",     tone: "ok",     next: "delivered", action: "Entregue" },
  delivered: { label: "Entregue",   tone: "neutral" },
  cancelled: { label: "Cancelado",  tone: "crit" },
};
const PDV_ORIGIN = { qr: "Cliente (QR)", waiter: "Garçom", cashier: "Caixa" };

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
  const seq = useRef(0);

  const reloadCatalog = async (t = tid) => {
    const { data, error } = await dbPdvCatalog(t);
    if (error) { window.showToast?.(`Erro ao carregar o PDV: ${error.message}`, { tone: "crit" }); return; }
    setCat(data);
  };
  const reload = async (t = tid) => {
    if (!t) return;
    const n = ++seq.current;
    const { data, error } = await dbPdvLive(t);
    if (n !== seq.current) return; // resposta atrasada não sobrescreve a mais nova
    setStale(!!error);
    if (!error) setLive(data);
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

  // Ação do caixa. Devolve os dados ou null (o erro já aparece no toast).
  const run = async (action, payload, okMsg) => {
    const { data, error } = await dbPdvCall(tid, action, payload);
    if (error) window.showToast?.(error.message, { tone: "crit" });
    else if (okMsg) window.showToast?.(okMsg, { tone: "ok" });
    await reload();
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
      closed: tabs.filter((t) => t.status === "closed").reverse(),
      tables: (cat?.tables || []).map((t) => ({ ...t, call_at: callAt[t.id] || null, tab: byTable[t.id] || null })),
      loose: open.filter((t) => !t.table_id),
      kitchen: live.orders.filter((o) => ["new", "preparing", "ready"].includes(o.status)).map((o) => ({ ...o, tab: tabs.find((t) => t.id === o.tab_id) })),
      opById: Object.fromEntries((cat?.ops || []).map((o) => [o.id, o])),
      methodById: Object.fromEntries((cat?.methods || []).map((m) => [m.id, m])),
    };
  }, [live, cat]);

  usePdvAutoPrint(tid, live);
  useEffect(() => {
    if (!PDV_AUTO_PRINT || loading) return;
    document.title = ready && !stale && !live.loading ? PDV_PRINTING : "PDV-SEM-CONEXAO";
    // Ninguém vê esta janela: se não carregou, tenta de novo sozinha.
    const id = ready ? null : setTimeout(() => window.location.reload(), 30000);
    return () => { clearTimeout(id); document.title = "PDV-SEM-LOGIN"; };
  }, [loading, ready, stale, live.loading]);

  return { loading, ready, tid, isAdmin, stale, ...(cat || {}), cash: live.cash, moves: live.moves, ...view, run, save, reload, reloadCatalog };
}

// Impressão automática: um cupom por pedido, na ordem de chegada. Os já impressos ficam
// gravados neste computador, então o que chegou com a janela fechada sai quando ela abrir.
function usePdvAutoPrint(tid, live) {
  const busy = useRef(false);
  const latest = useRef(live);
  latest.current = live;
  useEffect(() => {
    if (!PDV_AUTO_PRINT || !tid || live.loading || busy.current) return;
    const key = `sk_pdv_printed_${tid}`;
    const write = (ids) => localStorage.setItem(key, JSON.stringify(ids));
    const saved = localStorage.getItem(key);
    // Primeira vez: o que já estava na cozinha não sai de novo.
    if (!saved) { write(live.orders.map((o) => o.id)); return; }
    const printed = new Set(JSON.parse(saved));
    busy.current = true;
    (async () => {
      try {
        for (let o; (o = pdvToPrint(latest.current.orders, printed)[0]);) {
          // Marca antes de imprimir: se algo falhar, não fica repetindo cupom.
          printed.add(o.id);
          const ids = new Set(latest.current.orders.map((x) => x.id));
          write([...printed].filter((id) => ids.has(id)));
          await pdvPrintOrder({ ...o, tab: latest.current.tabs.find((t) => t.id === o.tab_id) });
        }
      } finally { busy.current = false; }
    })();
  }, [tid, live]);
}

function _pdvDownload(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function pdvDownloadPrintBat() {
  let ico;
  try {
    const res = await fetch(printIco);
    if (!res.ok) throw new Error(res.status);
    ico = btoa(Array.from(new Uint8Array(await res.arrayBuffer()), (b) => String.fromCharCode(b)).join(""));
  } catch {
    window.showToast?.("Não foi possível baixar. Confira a internet e tente de novo.", { tone: "crit" });
    return;
  }
  const url = `${window.location.origin}${window.location.pathname}#/pdv`;
  _pdvDownload(new Blob([printBat.replace("__URL__", url).replace("__ICO__", ico).replace(/\r?\n/g, "\r\n")], { type: "application/octet-stream" }), "PDV - Impressao automatica.bat");
}

// =====================================================================
// Impressão (iframe oculto: cupom de 80 mm)
// =====================================================================
const _pdvEsc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function pdvPrint(body) {
  // Mesma medida e fonte do romaneio de Requisições (.print-area em styles.css).
  const receipt = `@page{size:80mm auto;margin:0}body{width:80mm;padding:3mm 4mm;font:bold 11pt/1.32 "Courier New",Courier,monospace}h1{font-size:18px;text-align:center;margin:0 0 4px}
    .c{text-align:center}.r{display:flex;justify-content:space-between;gap:8px}.b{font-weight:700}.big{font-size:17px}hr{border:0;border-top:1px dashed #000;margin:6px 0}.n{padding-left:12px;font-weight:700}`;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;";
  const printed = new Promise((resolve) => { frame.onload = () => {
    const w = frame.contentWindow;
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

function pdvPrintOrder(o) {
  return pdvPrint(`<h1>${_pdvEsc(o.tab?.label)}</h1><div class="c">Pedido nº ${o.number} · ${_pdvEsc(o.sector)} · ${_pdvTime(o.created_at)}</div>
    <div class="c">${_pdvEsc(o.by_name || PDV_ORIGIN[o.origin])}</div><hr>
    ${o.items.filter((i) => !i.cancelled_at).map((i) => `<div class="big b">${i.qty}x ${_pdvEsc(i.name)}</div>${_pdvOptHtml(i)}${i.notes ? `<div class="n">&gt;&gt; ${_pdvEsc(i.notes)}</div>` : ""}`).join("")}`);
}

function pdvPrintBill(d, tab) {
  const lines = tab.orders.flatMap((o) => o.items).filter((i) => !i.cancelled_at);
  const row = (a, v, cls = "") => `<div class="r ${cls}"><span>${_pdvEsc(a)}</span><span>${_pdvBRL(v)}</span></div>`;
  pdvPrint(`<h1>${_pdvEsc(d.settings.title)}</h1><div class="c">Conferência da conta · ${_pdvEsc(tab.label)}</div><div class="c">${_pdvDateTime(new Date())}</div><hr>
    ${lines.map((i) => row(`${i.qty}x ${i.name}`, i.line_total) + _pdvOptHtml(i)).join("")}<hr>
    ${row("Consumo", tab.subtotal)}${tab.discount ? row("Desconto", -tab.discount) : ""}${tab.service ? row(`Serviço opcional (${Number(tab.service_pct)}%)`, tab.service) : ""}
    ${row("TOTAL", tab.total, "b big")}${tab.paid ? row("Já pago", tab.paid) + row("Falta pagar", tab.due, "b") : ""}
    <hr><div class="c">Não é documento fiscal</div>`);
}

function pdvQrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}

// QR codes em arquivo PDF (A4, 6 por folha). Não usa window.print: na janela de impressão
// automática tudo iria para a térmica.
function pdvQrPdf(d, tables) {
  const mm = 72 / 25.4, W = 210 * mm, H = 297 * mm, cw = 91 * mm, ch = 87 * mm;
  const ctx = document.createElement("canvas").getContext("2d");
  // Helvetica do PDF só tem os caracteres do Windows-1252.
  const latin = (t) => String(t ?? "").normalize("NFC").replace(/[\u2013\u2014]/g, "-").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/gu, "?");
  const text = (raw, x, y, size, bold) => {
    const t = latin(raw);
    ctx.font = `${bold ? "bold " : ""}100px Helvetica, Arial, sans-serif`;
    const w = ctx.measureText(t).width / 100, fit = Math.min(size, (cw - 10 * mm) / (w || 1));
    return `BT /${bold ? "F2" : "F1"} ${fit.toFixed(2)} Tf ${(x - (w * fit) / 2).toFixed(2)} ${y.toFixed(2)} Td (${t.replace(/[\\()]/g, "\\$&")}) Tj ET\n`;
  };
  const pages = [];
  tables.forEach((t, n) => {
    const k = n % 6, x = 10 * mm + (k % 2) * (cw + 8 * mm), top = H - 10 * mm - Math.floor(k / 2) * (ch + 8 * mm), cx = x + cw / 2;
    const qr = qrcode(0, "M");
    qr.addData(pdvTableLink(t));
    qr.make();
    const count = qr.getModuleCount(), m = (52 * mm) / count, qx = cx - 26 * mm, qy = top - 18 * mm;
    let out = `0.6 G 0.5 w [3 3] 0 d ${x.toFixed(2)} ${(top - ch).toFixed(2)} ${cw.toFixed(2)} ${ch.toFixed(2)} re S\n0 g\n`;
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) out += `${(qx + c * m).toFixed(3)} ${(qy - (r + 1) * m).toFixed(3)} ${(m + 0.02).toFixed(3)} ${(m + 0.02).toFixed(3)} re\n`;
    }
    out += "f\n" + text(t.label, cx, top - 13 * mm, 24, true)
      + text(`Aponte a câmera para ver o cardápio${d.settings.qr_ordering ? " e pedir" : ""}`, cx, top - 76 * mm, 10)
      + text(d.settings.title, cx, top - 82 * mm, 10);
    if (k === 0) pages.push("");
    pages[pages.length - 1] += out;
  });
  const font = (name) => `<</Type/Font/Subtype/Type1/BaseFont/${name}/Encoding/WinAnsiEncoding>>`;
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}]>>`, font("Helvetica"), font("Helvetica-Bold")];
  pages.forEach((c, i) => objs.push(
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W.toFixed(2)} ${H.toFixed(2)}]/Resources<</Font<</F1 3 0 R/F2 4 0 R>>>>/Contents ${6 + i * 2} 0 R>>`,
    `<</Length ${c.length}>>\nstream\n${c}\nendstream`));
  let pdf = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const pos = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return pos; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  const name = tables.length === 1 ? `QR code - ${tables[0].label.replace(/[\\/:*?"<>|]/g, "-")}.pdf` : "QR codes das mesas.pdf";
  _pdvDownload(new Blob([Uint8Array.from(pdf, (c) => c.charCodeAt(0))], { type: "application/pdf" }), name);
}

// =====================================================================
// Peças comuns
// =====================================================================
// Mesma janela no desktop (Modal) e no celular (BottomSheet).
function PdvDialog({ mobile, title, subtitle, onClose, footer, width, children }) {
  return mobile
    ? <BottomSheet title={title} subtitle={subtitle} onClose={onClose} footer={footer && <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>{footer}</div>}>{children}</BottomSheet>
    : <Modal title={title} subtitle={subtitle} onClose={onClose} width={width} footer={footer}>{children}</Modal>;
}

// Janela com campos e um botão que fecha quando dá certo (onSubmit devolve algo verdadeiro).
function PdvForm({ mobile, title, subtitle, onClose, label, onSubmit, disabled, width = 440, danger, children }) {
  return (
    <PdvDialog mobile={mobile} title={title} subtitle={subtitle} onClose={onClose} width={width} footer={<>
      <button className="btn" onClick={onClose} style={mobile ? { height: 44 } : undefined}>Cancelar</button>
      <CkBusyButton variant={danger ? "danger" : "primary"} disabled={disabled} style={mobile ? { height: 44 } : undefined}
        onClick={async () => { if (await onSubmit()) onClose(); }}>{label}</CkBusyButton>
    </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>{children}</div>
    </PdvDialog>
  );
}

function PdvEmpty({ title, children }) {
  return (
    <div style={{ padding: "36px 20px", textAlign: "center", border: "1px dashed var(--line-strong)", borderRadius: 14, color: "var(--fg-2)", fontSize: 14 }}>
      <div style={{ fontSize: 16, fontWeight: 600, color: "var(--fg-0)", marginBottom: 6 }}>{title}</div>
      {children}
    </div>
  );
}

function PdvOptionText({ options, style }) {
  const lines = pdvOptionLines(options);
  return lines.length > 0 && <span style={{ display: "block", fontSize: 12.5, color: "var(--fg-2)", ...style }}>{lines.map((t) => <span key={t} style={{ display: "block" }}>{t}</span>)}</span>;
}

const _pdvRow = { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, fontSize: 14 };
function PdvLine({ label, value, strong, big }) {
  return (
    <div style={{ ..._pdvRow, color: strong ? "var(--fg-0)" : "var(--fg-2)", fontWeight: strong ? 600 : 400, fontSize: big ? 18 : 14 }}>
      <span>{label}</span><span className="tnum">{value}</span>
    </div>
  );
}

function PdvOpenCash({ d, mobile }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const amount = value.trim() === "" ? 0 : pdvMoney(value);
  return (
    <PdvEmpty title="O caixa está fechado">
      <div style={{ marginBottom: 14 }}>Abra o caixa para liberar as mesas, os garçons e os pedidos pelo QR code.</div>
      <button className="btn" data-variant="primary" onClick={() => setOpen(true)} style={{ height: 44 }}>Abrir caixa</button>
      {open && (
        <PdvForm mobile={mobile} title="Abrir caixa" label="Abrir caixa" disabled={amount == null} onClose={() => setOpen(false)}
          onSubmit={() => d.run("open_cash", { amount }, "Caixa aberto")}>
          <FormRow label="Dinheiro na gaveta (R$)" hint="Troco inicial. Deixe vazio se não houver.">
            <input className="input" autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" />
          </FormRow>
        </PdvForm>
      )}
    </PdvEmpty>
  );
}

// =====================================================================
// Mesas
// =====================================================================
function PdvTile({ title, tab, callAt, selected, onClick }) {
  const flag = callAt ? { tone: "crit", label: "Chamando" } : tab?.bill_requested_at ? { tone: "warn", label: "Pediu a conta" } : tab?.readyCount ? { tone: "ok", label: "Pronto p/ servir" } : null;
  return (
    <button type="button" onClick={onClick} aria-pressed={selected} style={{
      display: "flex", flexDirection: "column", alignItems: "flex-start", justifyContent: "space-between", gap: 8, minHeight: 112, padding: "12px 14px",
      borderRadius: 14, textAlign: "left", fontFamily: "inherit", cursor: "pointer", color: "var(--fg-0)", minWidth: 0,
      background: tab ? "var(--bg-1)" : "transparent",
      border: `${selected ? 2 : 1}px ${tab || callAt ? "solid" : "dashed"} ${selected ? "var(--fg-0)" : flag ? `var(--${flag.tone})` : "var(--line-strong)"}`,
    }}>
      <span style={{ fontSize: 16, fontWeight: 600, overflowWrap: "anywhere" }}>{title}</span>
      {flag && <CkPill tone={flag.tone} dot>{flag.label}</CkPill>}
      {tab
        ? <span className="tnum" style={{ width: "100%", ..._pdvRow, fontSize: 13 }}><strong style={{ fontSize: 15 }}>{_pdvBRL(tab.total)}</strong><span style={{ color: "var(--fg-3)" }}>{_pdvAgo(tab.opened_at)}</span></span>
        : <span style={{ fontSize: 13, color: "var(--fg-3)" }}>Livre</span>}
    </button>
  );
}

function PdvFloor({ d, mobile, selected, onOpen }) {
  const [free, setFree] = useState(null);   // mesa livre tocada
  const [loose, setLoose] = useState(false);
  const [name, setName] = useState("");
  if (!d.cash) return <PdvOpenCash d={d} mobile={mobile} />;

  const openTab = async (payload) => {
    const id = await d.run("open_tab", payload);
    if (id) onOpen(id);
    return id;
  };
  const grid = { display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${mobile ? 140 : 156}px, 1fr))`, gap: 10 };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {d.tables.length === 0
        ? <PdvEmpty title="Nenhuma mesa cadastrada">Cadastre as mesas em Configurar. Enquanto isso, dá para vender no balcão.</PdvEmpty>
        : <div style={grid}>{d.tables.map((t) => <PdvTile key={t.id} title={t.label} tab={t.tab} callAt={t.call_at} selected={!!t.tab && t.tab.id === selected}
            onClick={() => (t.tab ? onOpen(t.tab.id) : setFree(t))} />)}</div>}
      <div>
        <div style={{ ..._pdvRow, alignItems: "center", marginBottom: 10 }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>Balcão e comandas</h2>
          <button className="btn" onClick={() => { setName(""); setLoose(true); }} style={mobile ? { height: 40 } : undefined}><I.Plus size={14} /> Nova comanda</button>
        </div>
        {d.loose.length === 0
          ? <div style={{ fontSize: 13.5, color: "var(--fg-3)" }}>Nenhuma comanda avulsa aberta.</div>
          : <div style={grid}>{d.loose.map((t) => <PdvTile key={t.id} title={t.label} tab={t} selected={t.id === selected} onClick={() => onOpen(t.id)} />)}</div>}
      </div>

      {free && (
        <PdvForm mobile={mobile} title={`Abrir ${free.label}?`} label="Abrir mesa" onClose={() => setFree(null)} onSubmit={() => openTab({ table: free.id })}>
          {free.call_at && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14, color: "var(--fg-1)" }}>
              <span style={{ flex: 1 }}>Esta mesa está chamando o garçom desde {_pdvTime(free.call_at)}.</span>
              <CkBusyButton size="sm" onClick={async () => { if (await d.run("clear_call", { table: free.id })) setFree(null); }}>Já atendi</CkBusyButton>
            </div>
          )}
          <div style={{ fontSize: 14, color: "var(--fg-2)" }}>Com a mesa aberta, garçom, caixa{d.settings.qr_ordering ? " e cliente (pelo QR code)" : ""} já podem lançar pedidos.</div>
        </PdvForm>
      )}
      {loose && (
        <PdvForm mobile={mobile} title="Nova comanda" label="Abrir comanda" disabled={!name.trim()} onClose={() => setLoose(false)} onSubmit={() => openTab({ label: name })}>
          <FormRow label="Nome ou número" hint="Sem taxa de serviço; dá para incluir na conta.">
            <input className="input" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Balcão - João" />
          </FormRow>
        </PdvForm>
      )}
    </div>
  );
}

// Conta aberta (ou fechada, só para consulta): pedidos, ajustes e pagamento.
function PdvTab({ d, tab, mobile, onClose }) {
  const [dialog, setDialog] = useState(null); // order | pay | bill | move | {cancel: item}
  const [reason, setReason] = useState("");
  const isOpen = tab.status === "open";
  const table = d.tables.find((t) => t.id === tab.table_id);
  const payments = tab.payments.filter((p) => !p.voided_at);
  const orders = [...tab.orders].reverse();
  const h = mobile ? { height: 44 } : undefined;
  const close = () => setDialog(null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {table?.call_at && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10, background: "var(--crit-soft)", color: "var(--crit)", fontSize: 14, fontWeight: 500 }}>
          <span style={{ flex: 1 }}>Mesa chamando desde {_pdvTime(table.call_at)}</span>
          <CkBusyButton size="sm" onClick={() => d.run("clear_call", { table: table.id })}>Já atendi</CkBusyButton>
        </div>
      )}
      {isOpen && (
        <>
          <button className="btn" data-variant="primary" onClick={() => setDialog("order")} style={{ height: 48, justifyContent: "center", fontSize: 15 }}><I.Plus size={16} style={{ color: "inherit" }} /> Lançar pedido</button>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button className="btn" style={h} onClick={() => pdvPrintBill(d, tab)}><I.Print size={14} /> Imprimir conta</button>
            {d.isAdmin && <button className="btn" style={h} onClick={() => setDialog("bill")}>Taxa e desconto</button>}
            <button className="btn" style={h} onClick={() => setDialog("move")}>Mudar de mesa</button>
          </div>
        </>
      )}

      {orders.length === 0 && <div style={{ padding: "18px 0", textAlign: "center", fontSize: 14, color: "var(--fg-3)" }}>Nenhum pedido ainda.</div>}
      {orders.map((o) => {
        const st = PDV_STATUS[o.status];
        return (
          <div key={o.id} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "10px 12px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span className="tnum" style={{ flex: 1, fontSize: 12.5, color: "var(--fg-3)" }}>nº {o.number} · {o.sector} · {_pdvTime(o.created_at)} · {o.by_name || PDV_ORIGIN[o.origin]}</span>
              <CkPill tone={st.tone}>{st.label}</CkPill>
              {isOpen && o.status === "ready" && <CkBusyButton size="sm" onClick={() => d.run("status", { order: o.id, status: "delivered" })}>Entregue</CkBusyButton>}
            </div>
            {o.items.map((i) => (
              <div key={i.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "4px 0", fontSize: 14, color: i.cancelled_at ? "var(--fg-3)" : "var(--fg-0)" }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ textDecoration: i.cancelled_at ? "line-through" : undefined }}><b className="tnum">{i.qty}x</b> {i.name}</span>
                  <PdvOptionText options={i.options} />
                  {(i.notes || i.cancelled_at) && <span style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>{i.cancelled_at ? `Cancelado: ${i.cancel_reason}` : i.notes}</span>}
                </span>
                <span className="tnum" style={{ textDecoration: i.cancelled_at ? "line-through" : undefined }}>{_pdvBRL(i.line_total)}</span>
                {isOpen && !i.cancelled_at && (
                  <button className="btn" data-variant="ghost" data-size="sm" aria-label={`Cancelar ${i.name}`} title="Cancelar item" onClick={() => { setReason(""); setDialog({ cancel: i }); }}><I.X size={13} /></button>
                )}
              </div>
            ))}
          </div>
        );
      })}

      <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
        <PdvLine label="Consumo" value={_pdvBRL(tab.subtotal)} />
        {tab.discount > 0 && <PdvLine label="Desconto" value={`− ${_pdvBRL(tab.discount)}`} />}
        {tab.service > 0 && <PdvLine label={`Taxa de serviço (${Number(tab.service_pct)}%)`} value={_pdvBRL(tab.service)} />}
        <PdvLine label="Total" value={_pdvBRL(tab.total)} strong big />
        {payments.map((p) => (
          <div key={p.id} style={{ ..._pdvRow, alignItems: "center", color: "var(--fg-2)" }}>
            <span>Pago · {d.methodById[p.payment_method_id]?.label || "Outro"} · {_pdvTime(p.created_at)}</span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className="tnum">{_pdvBRL(p.amount)}</span>
              {isOpen && <CkBusyButton size="sm" onClick={() => d.run("void_payment", { payment: p.id }, "Pagamento estornado no PDV")}>Estornar</CkBusyButton>}
            </span>
          </div>
        ))}
        {isOpen && payments.length > 0 && <PdvLine label="Falta pagar" value={_pdvBRL(tab.due)} strong />}
      </div>
      {isOpen && (tab.due > 0
        ? <button className="btn" data-variant="primary" onClick={() => setDialog("pay")} style={{ height: 48, justifyContent: "center", fontSize: 15 }}>Receber {_pdvBRL(tab.due)}</button>
        : !d.isAdmin && !payments.length ? <span style={{ textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>Só um administrador fecha conta sem cobrar.</span>
        : <CkBusyButton onClick={async () => { if (await d.run("close_tab", { tab: tab.id }, "Conta fechada")) onClose(); }} style={{ height: 48, justifyContent: "center", fontSize: 15 }}>{payments.length ? "Fechar conta" : "Fechar conta sem cobrar"}</CkBusyButton>)}
      {!isOpen && (
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn" style={h} onClick={() => pdvPrintBill(d, tab)}><I.Print size={14} /> Imprimir conta</button>
          <CkBusyButton style={h} onClick={() => d.run("reopen_tab", { tab: tab.id }, "Conta reaberta")}>Reabrir conta</CkBusyButton>
        </div>
      )}

      {dialog === "order" && <PdvOrderEntry d={d} tab={tab} mobile={mobile} onClose={close} />}
      {dialog === "pay" && <PdvPay d={d} tab={tab} mobile={mobile} onClose={close} onPaid={onClose} />}
      {dialog === "bill" && <PdvBillEdit d={d} tab={tab} mobile={mobile} onClose={close} />}
      {dialog === "move" && (
        <PdvDialog mobile={mobile} title={`Mudar ${tab.label} de lugar`} subtitle="Escolha uma mesa livre. Pedidos e pagamentos vão junto." onClose={close}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {d.tables.filter((t) => !t.tab).map((t) => (
              <CkBusyButton key={t.id} style={{ height: 44 }} onClick={async () => { if (await d.run("move_tab", { tab: tab.id, table: t.id }, `Conta movida para ${t.label}`)) close(); }}>{t.label}</CkBusyButton>
            ))}
            {d.tables.every((t) => t.tab) && <span style={{ fontSize: 14, color: "var(--fg-3)" }}>Nenhuma mesa livre.</span>}
          </div>
        </PdvDialog>
      )}
      {dialog?.cancel && (
        <PdvForm mobile={mobile} title="Cancelar item" subtitle={`${dialog.cancel.qty}x ${dialog.cancel.name} · ${_pdvBRL(dialog.cancel.line_total)}`} label="Cancelar item" danger
          disabled={!reason.trim()} onClose={close} onSubmit={() => d.run("cancel_item", { line: dialog.cancel.id, reason }, "Item cancelado")}>
          <FormRow label="Motivo"><input className="input" autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: lançado errado" /></FormRow>
        </PdvForm>
      )}
    </div>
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
        <input className="input" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} />
      </FormRow>
      <FormRow label="Desconto (R$)"><input className="input" inputMode="decimal" value={disc} onChange={(e) => setDisc(e.target.value)} placeholder="0,00" /></FormRow>
    </PdvForm>
  );
}

function PdvPay({ d, tab, mobile, onClose, onPaid }) {
  const [method, setMethod] = useState(null);
  const [people, setPeople] = useState(1);
  const [value, setValue] = useState(_pdvInput(tab.due));
  const [received, setReceived] = useState("");
  const key = useRef(crypto.randomUUID()); // reenvio do mesmo pagamento não duplica
  const change = (fn) => (v) => { key.current = crypto.randomUUID(); fn(v); };
  const amount = pdvMoney(value);
  const isCash = d.methodById[method]?.slug === "dinheiro";
  const back = isCash && pdvMoney(received) != null && amount != null ? pdvMoney(received) - amount : null;

  const split = change((n) => { setPeople(n); setValue(_pdvInput(pdvSplit(tab.due, n))); });
  const submit = async () => {
    const out = await d.run("pay", { tab: tab.id, method, amount, key: key.current });
    if (!out) return false;
    window.showToast?.(out.closed ? `${tab.label} · conta paga e fechada` : `Pagamento de ${_pdvBRL(amount)} recebido`, { tone: "ok" });
    if (out.closed) { onPaid(); return true; }
    // Conta dividida: prepara a parte da próxima pessoa.
    key.current = crypto.randomUUID();
    const due = Math.round((tab.due - amount) * 100) / 100, left = Math.max(1, people - 1);
    setPeople(left); setValue(_pdvInput(pdvSplit(due, left))); setMethod(null); setReceived("");
    return false;
  };

  return (
    <PdvForm mobile={mobile} title={`Receber · ${tab.label}`} subtitle={`Falta pagar ${_pdvBRL(tab.due)}`} label={amount ? `Confirmar ${_pdvBRL(amount)}` : "Confirmar"} width={480}
      disabled={!method || !amount || amount > tab.due || (back != null && back < 0)} onClose={onClose} onSubmit={submit}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span style={{ flex: 1, fontSize: 14, color: "var(--fg-1)" }}>Dividir por</span>
        <button className="btn" aria-label="Menos uma pessoa" disabled={people <= 1} onClick={() => split(people - 1)} style={{ width: 44, height: 44, justifyContent: "center" }}>−</button>
        <span className="tnum" style={{ minWidth: 76, textAlign: "center", fontSize: 15, fontWeight: 600 }}>{people} {people === 1 ? "pessoa" : "pessoas"}</span>
        <button className="btn" aria-label="Mais uma pessoa" disabled={people >= 30} onClick={() => split(people + 1)} style={{ width: 44, height: 44, justifyContent: "center" }}>+</button>
      </div>
      <FormRow label="Valor deste pagamento (R$)" hint={amount > tab.due ? "Maior que o que falta pagar. Para troco, use o campo de valor recebido." : null}>
        <input className="input" inputMode="decimal" value={value} onChange={(e) => change(setValue)(e.target.value)} style={{ fontSize: 20, fontWeight: 600, height: 48 }} />
      </FormRow>
      <div role="radiogroup" aria-label="Forma de pagamento" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
        {d.methods.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={method === m.id} className="btn" data-variant={method === m.id ? "primary" : undefined}
            onClick={() => change(setMethod)(m.id)} style={{ height: 48, justifyContent: "center" }}>{m.label}</button>
        ))}
      </div>
      {isCash && (
        <FormRow label="Valor recebido (R$)" hint={back == null ? "Opcional, para calcular o troco." : back < 0 ? "Valor recebido menor que o pagamento." : null}>
          <input className="input" inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value)} placeholder="0,00" />
        </FormRow>
      )}
      {back != null && back >= 0 && <PdvLine label="Troco" value={_pdvBRL(back)} strong big />}
    </PdvForm>
  );
}

// Blocos com foto (categorias e itens). cells = [{ key, photo, title, sub, desc?, badge?, disabled?, onClick }]
function PdvPhotoGrid({ cells, mobile }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${mobile ? "100px" : "clamp(130px, 9.6vw, 200px)"}, 1fr))`, gap: 10 }}>
      {cells.map((c) => (
        <button key={c.key} type="button" disabled={c.disabled} onClick={c.onClick} title={c.desc || undefined} style={{
          position: "relative", display: "flex", flexDirection: "column", padding: 0, overflow: "hidden", borderRadius: 12,
          border: `1px solid ${c.badge ? "var(--fg-0)" : "var(--line)"}`, background: "var(--bg-1)", color: "var(--fg-0)", fontFamily: "inherit",
          textAlign: "left", cursor: c.disabled ? "default" : "pointer", opacity: c.disabled ? 0.5 : 1,
        }}>
          {c.photo
            ? <img src={_pdvPhoto(c.photo)} alt="" loading="lazy" style={{ width: "100%", aspectRatio: "4 / 3", objectFit: "cover", display: "block" }} />
            : <span style={{ width: "100%", aspectRatio: "4 / 3", background: "var(--bg-3)", display: "grid", placeItems: "center", color: "var(--fg-3)", fontSize: 22, fontWeight: 600 }}>{c.title.slice(0, 1)}</span>}
          {c.badge > 0 && <span className="tnum" style={{ position: "absolute", top: 8, right: 8, minWidth: 26, height: 26, padding: "0 8px", borderRadius: 13, background: "var(--fg-0)", color: "var(--bg-1)", fontSize: 13, fontWeight: 700, display: "grid", placeItems: "center" }}>{c.badge}</span>}
          <span style={{ padding: "8px 10px 10px", fontSize: 13, fontWeight: 600, lineHeight: 1.25, overflowWrap: "anywhere", hyphens: "auto" }}>
            {c.title}
            {c.desc && <span style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", marginTop: 3, fontSize: 12, fontWeight: 400, color: "var(--fg-3)" }}>{c.desc}</span>}
            <span className="tnum" style={{ display: "block", marginTop: 3, fontSize: 12.5, fontWeight: c.desc == null ? 400 : 600, color: c.desc == null ? "var(--fg-3)" : "var(--fg-0)" }}>{c.sub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

const PdvCategories = ({ items, mobile, onPick }) => (
  <PdvPhotoGrid mobile={mobile} cells={pdvCategories(items).map((c) => ({ key: c.name, photo: c.photo, title: c.name, sub: `${c.count} ${c.count === 1 ? "item" : "itens"}`, onClick: () => onPick(c.name) }))} />
);

const _pdvPriceText = (i) => { const p = pdvFrom(i); return `${p.from ? "a partir de " : ""}${_pdvBRL(p.price)}`; };

// Escolha dos complementos de um item, no lugar da lista do cardápio.
function PdvOptions({ item, mobile, onBack, onAdd }) {
  const [picks, setPicks] = useState([]);
  const missing = pdvMissing(item, picks);
  const rule = (g) => (g.min === g.max ? `Escolha ${g.min}` : g.min ? (g.max >= 50 ? `Escolha pelo menos ${g.min}` : `Escolha de ${g.min} a ${g.max}`) : g.max >= 50 ? "Opcional" : `Opcional, até ${g.max}`);
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
        <button className="btn" onClick={onBack} style={{ height: 44 }}>← Voltar</button>
        {item.photo_path && <img src={_pdvPhoto(item.photo_path)} alt="" style={{ width: 64, height: 48, borderRadius: 8, objectFit: "cover", flex: "none" }} />}
        <div style={{ minWidth: 0 }}>
          <strong style={{ display: "block", fontSize: 15, color: "var(--fg-0)" }}>{item.name}</strong>
          {item.description && <span style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>{item.description}</span>}
        </div>
      </div>
      {item.options.map((g) => {
        const n = pdvGroupQty(g, picks), full = g.max > 1 && n >= g.max;
        return (
          <section key={g.id} style={{ marginBottom: 18 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 8, marginBottom: 8 }}>
              <strong style={{ fontSize: 14, color: "var(--fg-0)" }}>{g.name}</strong>
              <span className="tnum" style={{ fontSize: 12.5, fontWeight: n < g.min ? 600 : 400, color: n < g.min ? "var(--warn)" : "var(--fg-3)" }}>{rule(g)}{g.max > 1 && n > 0 ? ` · ${n} ${n === 1 ? "escolhido" : "escolhidos"}` : ""}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
              {g.options.map((o) => {
                const q = pdvPickQty(picks, o.id), off = !o.available || (full && !q);
                return (
                  <div key={o.id} style={{ display: "flex", alignItems: "center", minHeight: 48, borderRadius: 10, overflow: "hidden", border: `1px solid ${q ? "var(--fg-0)" : "var(--line)"}`, background: q ? "var(--bg-2)" : "var(--bg-1)", opacity: off ? 0.5 : 1 }}>
                    <button type="button" disabled={off} aria-pressed={q > 0} onClick={() => setPicks(pdvPick(g, picks, o.id, g.max === 1 && q && !g.min ? -1 : 1))} style={{ flex: 1, minWidth: 0, minHeight: 48, display: "flex", alignItems: "center", gap: 10, padding: "6px 12px 6px 8px", border: 0, background: "transparent", color: "var(--fg-0)", fontFamily: "inherit", fontSize: 14, textAlign: "left", cursor: off ? "default" : "pointer" }}>
                      {o.photo && <img src={_pdvPhoto(o.photo)} alt="" loading="lazy" style={{ width: 40, height: 40, borderRadius: 8, objectFit: "cover", flex: "none" }} />}
                      <span style={{ flex: 1, minWidth: 0, paddingLeft: o.photo ? 0 : 4 }}>
                        {o.name}
                        {(!o.available || o.price > 0) && <span className="tnum" style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>{o.available ? `+ ${_pdvBRL(o.price)}` : "Esgotado"}</span>}
                      </span>
                      {q > 0 && <b className="tnum">{g.max === 1 ? "✓" : `${q}x`}</b>}
                    </button>
                    {q > 0 && g.max > 1 && <button type="button" className="btn" aria-label={`Tirar um ${o.name}`} onClick={() => setPicks(pdvPick(g, picks, o.id, -1))} style={{ width: 40, height: 40, marginRight: 4, justifyContent: "center" }}>−</button>}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      <div style={{ position: "sticky", bottom: 0, padding: "10px 0 2px", background: "var(--bg-1)" }}>
        <button className="btn" data-variant="primary" disabled={missing.length > 0} onClick={() => onAdd(picks)} style={{ width: "100%", height: 48, justifyContent: "center", fontSize: 15 }}>
          {missing.length ? `Falta escolher: ${missing[0].name}` : `Adicionar ${_pdvBRL(pdvUnitPrice(item, picks))}`}
        </button>
      </div>
    </div>
  );
}

// Volta aos blocos + uma aba por categoria.
function PdvCategoryTabs({ items, value, onPick, style }) {
  const box = useRef(null);
  useEffect(() => { box.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ inline: "center", block: "nearest" }); }, [value]);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flex: "none", minWidth: 0, ...style }}>
      <button type="button" className="btn" onClick={() => onPick("all")} style={{ height: 36, flex: "none" }}>← Categorias</button>
      <div ref={box} style={{ minWidth: 0 }}><CkChips tabs={pdvCategories(items).map((c) => ({ id: c.name, label: c.name }))} value={value} onChange={onPick} style={{ padding: 0, borderBottom: 0 }} /></div>
    </div>
  );
}

// Lançamento de pedido: cardápio de um lado, itens escolhidos do outro.
function PdvOrderEntry({ d, tab, mobile, onClose }) {
  const [cat, setCat] = useState("all");
  const [q, setQ] = useState("");
  const [cart, setCart] = useState([]); // [{ id, qty, notes, options: [{ id, qty }] }]
  const [choosing, setChoosing] = useState(null); // item com complementos
  const key = useRef(crypto.randomUUID());
  const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const term = norm(q.trim()); // a busca olha o cardápio inteiro
  const pick = (c) => { setCat(c); setQ(""); };
  const shown = d.items.filter((i) => (term ? norm(`${i.name} ${i.category}`).includes(term) : i.category === cat));
  const byId = Object.fromEntries(d.items.map((i) => [i.id, i]));
  const total = cart.reduce((s, l) => s + (byId[l.id] ? l.qty * pdvUnitPrice(byId[l.id], l.options) : 0), 0);
  const edit = (next) => { key.current = crypto.randomUUID(); setCart(next); };
  const add = (i, options = []) => {
    const same = (l) => l.id === i.id && !l.notes && pdvPicksKey(l.options) === pdvPicksKey(options);
    edit(cart.some(same) ? cart.map((l) => (same(l) ? { ...l, qty: Math.min(99, l.qty + 1) } : l)) : [...cart, { id: i.id, qty: 1, notes: "", options }]);
  };
  const patch = (n, p) => edit(cart.map((l, k) => (k === n ? { ...l, ...p } : l)).filter((l) => l.qty > 0));

  const send = async () => {
    const out = await d.run("order", { tab: tab.id, key: key.current, items: cart });
    if (!out) { d.reloadCatalog(); return false; } // pode ter esgotado: atualiza o cardápio
    window.showToast?.(`Pedido nº ${out.number} enviado para o preparo`, { tone: "ok" });
    return true;
  };

  const scroll = mobile ? { maxHeight: "56vh", overflowY: "auto" } : { flex: 1, minHeight: 0, overflowY: "auto" };
  const pane = { display: "flex", flexDirection: "column", gap: 10, minWidth: 0, minHeight: 0 };
  return (
    <PdvForm mobile={mobile} title={`Pedido · ${tab.label}`} label={cart.length ? `Enviar ${_pdvBRL(total)}` : "Enviar"} width="96vw" disabled={!cart.length} onClose={onClose} onSubmit={send}>
      {d.items.length === 0 && <PdvEmpty title="Cardápio vazio">Cadastre os itens na aba Cardápio.</PdvEmpty>}
      {d.items.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "minmax(0, 1fr) clamp(280px, 26vw, 380px)", gap: 18, height: mobile ? undefined : "calc(92vh - 170px)" }}>
          <div style={pane}>
            {choosing ? (
              <div style={scroll}><PdvOptions key={choosing.id} item={choosing} mobile={mobile} onBack={() => setChoosing(null)} onAdd={(options) => { add(choosing, options); setChoosing(null); }} /></div>
            ) : (
              <>
                <div style={{ display: "flex", flex: "none" }}><CkSearch value={q} onChange={setQ} placeholder="Buscar item" width="100%" /></div>
                {!term && cat !== "all" && <PdvCategoryTabs items={d.items} value={cat} onPick={pick} style={{ padding: 0 }} />}
                <div style={scroll}>
                  {!term && cat === "all" ? <PdvCategories items={d.items} mobile={mobile} onPick={pick} /> : (
                    <PdvPhotoGrid mobile={mobile} cells={shown.map((i) => ({
                      key: i.id, photo: i.photo_path, title: i.name, desc: i.description || "", sub: pdvSoldOut(i) ? "Esgotado" : _pdvPriceText(i), disabled: pdvSoldOut(i),
                      badge: cart.reduce((s, l) => s + (l.id === i.id ? l.qty : 0), 0), onClick: () => (i.options?.length ? setChoosing(i) : add(i)),
                    }))} />
                  )}
                  {(term || cat !== "all") && shown.length === 0 && <div style={{ padding: 24, textAlign: "center", fontSize: 14, color: "var(--fg-3)" }}>Nada encontrado.</div>}
                </div>
              </>
            )}
          </div>
          <div style={{ ...pane, overflowY: mobile ? undefined : "auto" }}>
            <strong style={{ fontSize: 14, color: "var(--fg-0)" }}>Itens do pedido</strong>
            {cart.length === 0 && <span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>Toque nos itens do cardápio para adicionar.</span>}
            {cart.map((l, n) => byId[l.id] && (
              <div key={n} style={{ flex: "none", border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 14, color: "var(--fg-0)" }}>{byId[l.id].name}<span className="tnum" style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>{_pdvBRL(l.qty * pdvUnitPrice(byId[l.id], l.options))}</span></span>
                  <button className="btn" aria-label="Diminuir" onClick={() => patch(n, { qty: l.qty - 1 })} style={{ width: 40, height: 40, justifyContent: "center" }}>−</button>
                  <b className="tnum" style={{ minWidth: 20, textAlign: "center" }}>{l.qty}</b>
                  <button className="btn" aria-label="Aumentar" onClick={() => patch(n, { qty: Math.min(99, l.qty + 1) })} style={{ width: 40, height: 40, justifyContent: "center" }}>+</button>
                </div>
                <PdvOptionText options={pdvPicked(byId[l.id], l.options)} style={{ marginBottom: 8 }} />
                <input className="input" aria-label={`Observação de ${byId[l.id].name}`} maxLength={200} value={l.notes} onChange={(e) => patch(n, { notes: e.target.value })} placeholder="Observação (ex.: sem cebola)" style={{ width: "100%" }} />
              </div>
            ))}
          </div>
        </div>
      )}
    </PdvForm>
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

function PdvKitchen({ d, mobile }) {
  const [sector, setSector] = useState(() => { try { return localStorage.getItem("sk_pdv_sector") || "all"; } catch { return "all"; } });
  const [col, setCol] = useState("new"); // celular mostra uma coluna por vez
  const pick = (s) => { setSector(s); try { localStorage.setItem("sk_pdv_sector", s); } catch {} };
  const sectors = [...new Set([...d.items.map((i) => i.sector), ...d.kitchen.map((o) => o.sector)])].sort();
  const current = sector === "all" || sectors.includes(sector) ? sector : "all";
  const orders = d.kitchen.filter((o) => current === "all" || o.sector === current);

  // Apito a cada pedido novo que chega com a tela aberta.
  const seen = useRef(null);
  const newIds = orders.filter((o) => o.status === "new").map((o) => o.id).join();
  useEffect(() => {
    const ids = newIds ? newIds.split(",") : [];
    if (seen.current && ids.some((id) => !seen.current.has(id))) _pdvBeep();
    seen.current = new Set([...(seen.current || []), ...ids]);
  }, [newIds]);

  if (!d.cash) return <PdvOpenCash d={d} mobile={mobile} />;
  const cols = ["new", "preparing", "ready"].map((id) => ({ id, label: PDV_STATUS[id].label, list: orders.filter((o) => o.status === id) }));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {sectors.length > 1 && <CkChips style={{ padding: 0, borderBottom: 0 }} value={current} onChange={pick} tabs={[{ id: "all", label: "Todos os setores" }, ...sectors.map((s) => ({ id: s, label: s }))]} />}
      {mobile && <CkSeg full ariaLabel="Situação" value={col} onChange={setCol} options={cols.map((c) => ({ id: c.id, label: c.label, count: c.list.length }))} />}
      <div style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "repeat(3, minmax(0, 1fr))", gap: 14, alignItems: "start" }}>
        {cols.filter((c) => !mobile || c.id === col).map((c) => (
          <section key={c.id} aria-label={c.label} style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
            {!mobile && <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>{c.label} <span className="tnum" style={{ color: "var(--fg-3)" }}>{c.list.length}</span></h2>}
            {c.list.length === 0 && <div style={{ padding: "24px 12px", textAlign: "center", fontSize: 13.5, color: "var(--fg-3)", border: "1px dashed var(--line)", borderRadius: 12 }}>Nenhum pedido</div>}
            {c.list.map((o) => {
              const min = _pdvMin(o.created_at), late = o.status !== "ready" && min >= 20;
              return (
                <article key={o.id} style={{ background: "var(--bg-1)", border: `1px solid ${late ? "var(--crit)" : "var(--line)"}`, borderRadius: 14, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                    <strong style={{ flex: 1, minWidth: 0, fontSize: 18, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{o.tab?.label}</strong>
                    <span className="tnum" style={{ fontSize: 14, fontWeight: 600, color: late ? "var(--crit)" : "var(--fg-2)" }}>{min} min</span>
                  </div>
                  <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>nº {o.number} · {o.sector} · {o.by_name || PDV_ORIGIN[o.origin]}</span>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {o.items.map((i) => (
                      <div key={i.id} style={{ fontSize: 16, color: i.cancelled_at ? "var(--fg-3)" : "var(--fg-0)", textDecoration: i.cancelled_at ? "line-through" : undefined }}>
                        <b className="tnum">{i.qty}x</b> {i.name}
                        <PdvOptionText options={i.options} style={{ fontSize: 14 }} />
                        {i.notes && <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: "var(--warn)" }}>{i.notes}</span>}
                      </div>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <CkBusyButton variant="primary" style={{ flex: 1, height: 44, justifyContent: "center" }} onClick={() => d.run("status", { order: o.id, status: PDV_STATUS[o.status].next })}>{PDV_STATUS[o.status].action}</CkBusyButton>
                    <button className="btn" aria-label="Imprimir pedido" title="Imprimir pedido" style={{ width: 44, height: 44, justifyContent: "center" }} onClick={() => pdvPrintOrder(o)}><I.Print size={15} /></button>
                  </div>
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </div>
  );
}

// =====================================================================
// Caixa
// =====================================================================
function PdvCash({ d, mobile, onOpen }) {
  const [move, setMove] = useState(null);     // supply | withdrawal
  const [closing, setClosing] = useState(false);
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState("");
  const [history, setHistory] = useState([]);
  const loadHistory = async () => {
    const { data, error } = await dbPdvClosedSessions(d.tid);
    if (error) window.showToast?.(`Erro ao carregar os caixas fechados: ${error.message}`, { tone: "crit" });
    else setHistory(data);
  };
  useEffect(() => { loadHistory(); }, [d.cash?.id]);

  const payments = d.tabs.flatMap((t) => t.payments).filter((p) => !p.voided_at);
  const byMethod = d.methods.map((m) => ({ ...m, total: payments.filter((p) => p.payment_method_id === m.id).reduce((s, p) => s + Number(p.amount), 0) })).filter((m) => m.total > 0);
  const cashIn = byMethod.find((m) => m.slug === "dinheiro")?.total || 0;
  const moves = d.moves.reduce((s, m) => s + (m.kind === "supply" ? 1 : -1) * Number(m.amount), 0);
  const expected = Number(d.cash?.opening_amount || 0) + cashIn + moves;
  const sum = (list, k) => list.reduce((s, t) => s + t[k], 0);
  const amount = pdvMoney(value);
  const start = (fn) => { setValue(""); setNotes(""); fn(); };
  const h = mobile ? { height: 44 } : undefined;
  const Kpis = mobile ? CkMKpis : CkKpiRow;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {!d.cash && <PdvOpenCash d={d} mobile={mobile} />}
      {d.cash && (
        <>
          <Kpis style={{ padding: 0 }} items={[
            { label: "Recebido", value: _pdvBRL(payments.reduce((s, p) => s + Number(p.amount), 0)) },
            { label: "Em aberto nas mesas", value: _pdvBRL(sum(d.open, "due")) },
            { label: "Contas fechadas", value: String(d.closed.filter((t) => t.subtotal > 0).length) },
            { label: "Dinheiro esperado na gaveta", value: _pdvBRL(expected) },
          ]} />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button className="btn" style={h} onClick={() => start(() => setMove("withdrawal"))}>Sangria</button>
            <button className="btn" style={h} onClick={() => start(() => setMove("supply"))}>Suprimento</button>
            <button className="btn" data-variant="primary" style={h} disabled={d.open.length > 0} onClick={() => start(() => setClosing(true))}>Fechar caixa</button>
            {d.open.length > 0 && <span style={{ alignSelf: "center", fontSize: 13, color: "var(--fg-3)" }}>Contas ainda abertas: {d.open.map((t) => t.label).join(", ")}</span>}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "repeat(2, minmax(0, 1fr))", gap: 14, alignItems: "start" }}>
            <CkCard title="Movimento" sub={`Aberto em ${_pdvDateTime(d.cash.opened_at)}`} bodyStyle={{ gap: 8 }}>
              <PdvLine label="Abertura" value={_pdvBRL(d.cash.opening_amount)} />
              {byMethod.map((m) => <PdvLine key={m.id} label={m.label} value={_pdvBRL(m.total)} />)}
              {d.moves.map((m) => <PdvLine key={m.id} label={`${m.kind === "supply" ? "Suprimento" : "Sangria"} · ${_pdvTime(m.created_at)}${m.notes ? ` · ${m.notes}` : ""}`} value={`${m.kind === "supply" ? "+" : "−"} ${_pdvBRL(m.amount)}`} />)}
            </CkCard>
            <CkCard title="Contas fechadas" flush>
              {d.closed.length === 0 && <div style={{ padding: "8px 20px 20px", fontSize: 13.5, color: "var(--fg-3)" }}>Nenhuma conta fechada neste caixa.</div>}
              {d.closed.map((t) => (
                <button key={t.id} type="button" className="sk-row-hover" onClick={() => onOpen(t.id)} style={{ ..._pdvRow, minHeight: 44, alignItems: "center", padding: "8px 20px", border: 0, borderTop: "1px solid var(--line-soft)", background: "transparent", fontFamily: "inherit", cursor: "pointer", color: "var(--fg-0)", textAlign: "left" }}>
                  <span>{t.label} <span className="tnum" style={{ color: "var(--fg-3)", fontSize: 12.5 }}>{_pdvTime(t.closed_at)}</span></span>
                  <span className="tnum">{_pdvBRL(t.total)}</span>
                </button>
              ))}
            </CkCard>
          </div>
        </>
      )}

      <CkCard title="Caixas anteriores" flush>
        {history.length === 0 && <div style={{ padding: "8px 20px 20px", fontSize: 13.5, color: "var(--fg-3)" }}>Nenhum caixa fechado ainda.</div>}
        {history.map((s) => {
          const diff = Number(s.counted_cash) - Number(s.expected_cash);
          return (
            <details key={s.id} style={{ borderTop: "1px solid var(--line-soft)", padding: "10px 20px" }}>
              <summary style={{ cursor: "pointer", fontSize: 14, color: "var(--fg-0)", minHeight: 28 }}>
                <span className="tnum">{s.business_date.split("-").reverse().join("/")} · {_pdvTime(s.opened_at)} às {_pdvTime(s.closed_at)} · <b>{_pdvBRL(s.summary?.total)}</b></span>
                {Math.abs(diff) >= 0.01 && <CkPill tone={diff < 0 ? "crit" : "warn"} style={{ marginLeft: 8 }}>{diff < 0 ? "Faltou" : "Sobrou"} {_pdvBRL(Math.abs(diff))}</CkPill>}
              </summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: "10px 0 4px", maxWidth: 420 }}>
                <PdvLine label={`Consumo (${s.summary?.tabs || 0} contas)`} value={_pdvBRL(s.summary?.subtotal)} />
                <PdvLine label="Descontos" value={`− ${_pdvBRL(s.summary?.discount)}`} />
                <PdvLine label="Taxa de serviço" value={_pdvBRL(s.summary?.service)} />
                {(s.summary?.methods || []).map((m) => <PdvLine key={m.label} label={m.label} value={_pdvBRL(m.amount)} />)}
                <PdvLine label="Dinheiro esperado / contado" value={`${_pdvBRL(s.expected_cash)} / ${_pdvBRL(s.counted_cash)}`} />
              </div>
            </details>
          );
        })}
      </CkCard>

      {move && (
        <PdvForm mobile={mobile} title={move === "supply" ? "Suprimento" : "Sangria"} subtitle={move === "supply" ? "Dinheiro colocado na gaveta." : "Dinheiro retirado da gaveta."} label="Registrar"
          disabled={!amount} onClose={() => setMove(null)} onSubmit={() => d.run("cash_move", { kind: move, amount, notes }, "Movimento registrado")}>
          <FormRow label="Valor (R$)"><input className="input" autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" /></FormRow>
          <FormRow label="Motivo"><input className="input" maxLength={200} value={notes} onChange={(e) => setNotes(e.target.value)} /></FormRow>
        </PdvForm>
      )}
      {closing && (
        <PdvForm mobile={mobile} title="Fechar caixa" subtitle="Conte o dinheiro da gaveta antes de confirmar. Não dá para reabrir." label="Fechar caixa e lançar no Faturamento" disabled={amount == null}
          onClose={() => setClosing(false)} onSubmit={async () => { const ok = await d.run("close_cash", { counted: amount }, "Caixa fechado e lançado no Faturamento"); if (ok) loadHistory(); return ok; }}>
          <PdvLine label="Dinheiro esperado" value={_pdvBRL(expected)} strong />
          <FormRow label="Dinheiro contado (R$)"><input className="input" autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" /></FormRow>
          {amount != null && Math.abs(amount - expected) >= 0.01 && <PdvLine label={amount < expected ? "Falta" : "Sobra"} value={_pdvBRL(Math.abs(amount - expected))} strong />}
          <div style={{ fontSize: 13.5, color: "var(--fg-2)" }}>
            Vai para o Faturamento de {d.cash.business_date.split("-").reverse().join("/")}, por marca e forma de pagamento: {_pdvBRL(sum(d.closed, "subtotal") - sum(d.closed, "discount"))}. A taxa de serviço ({_pdvBRL(sum(d.closed, "service"))}) não entra. Não lance essas vendas de novo à mão.
          </div>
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

function PdvItemForm({ d, item, category = "", mobile, onClose }) {
  const [f, setF] = useState({ name: "", category, description: "", sector: "Cozinha", sort_order: _pdvNextSort(d), ...item, operation_id: item?.operation_id || d.ops[0]?.id || "", price: item ? _pdvInput(item.price) : "",
    options: (item?.options || []).map((g) => ({ ...g, min: String(g.min), max: String(g.max), options: g.options.map((o) => ({ ...o, price: _pdvInput(o.price) })) })) });
  const options = pdvParseOptions(f.options);
  const [file, setFile] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const price = pdvMoney(f.price);

  const submit = async () => {
    const row = {
      name: f.name.trim(), category: f.category.trim(), description: f.description?.trim() || null, sector: f.sector.trim(),
      operation_id: f.operation_id, sort_order: parseInt(f.sort_order, 10) || 0, price, options,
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
      <PdvOptionsEditor groups={f.options} mobile={mobile} onChange={(options) => setF({ ...f, options })} />
      {!options && <div role="alert" style={{ fontSize: 13.5, color: "var(--crit)" }}>Complementos: confira nomes, preços e se o mínimo não passa do máximo.</div>}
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
  const [f, setF] = useState({ text: "", category, sector: "Cozinha", operation_id: d.ops[0]?.id || "" });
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

function PdvMenu({ d, mobile }) {
  const [edit, setEdit] = useState(null);  // item | "new" | "paste"
  const [del, setDel] = useState(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const term = q.trim().toLowerCase(); // a busca olha o cardápio inteiro
  const open = d.items.some((i) => i.category === cat) ? cat : "all"; // a categoria some quando perde o último item
  const pick = (c) => { setCat(c); setQ(""); };
  const tiles = !term && open === "all" && d.items.length > 0;
  const chips = !term && open !== "all" && <PdvCategoryTabs items={d.items} value={open} onPick={pick} style={{ padding: mobile ? "0 0 12px" : "0 16px 12px" }} />;
  const list = d.items.filter((i) => (term ? `${i.name} ${i.category}`.toLowerCase().includes(term) : i.category === open));
  const toggle = (i) => d.save(dbPdvSave(d.tid, "pdv_items", { id: i.id, available: !i.available }), i.available ? `${i.name} marcado como esgotado` : `${i.name} disponível`);
  const thumb = (i) => i.photo_path
    ? <img src={_pdvPhoto(i.photo_path)} alt="" loading="lazy" style={{ width: 40, height: 40, borderRadius: 8, objectFit: "cover", display: "block" }} />
    : <span style={{ width: 40, height: 40, borderRadius: 8, background: "var(--bg-3)", display: "block" }} />;
  const buttons = (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 8 }}>
      <button className="btn" style={mobile ? { height: 44 } : undefined} onClick={() => setEdit("paste")}>Colar lista</button>
      <button className="btn" data-variant="primary" style={mobile ? { height: 44 } : undefined} onClick={() => setEdit("new")}><I.Plus size={14} style={{ color: "inherit" }} /> Novo item</button>
    </span>
  );
  const empty = q ? "Nada encontrado." : "Nenhum item cadastrado. Comece por Novo item ou Colar lista.";

  return (
    <div>
      {mobile ? (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 12 }}>{buttons}<div style={{ display: "flex" }}><CkSearch value={q} onChange={setQ} placeholder="Buscar item" width="100%" /></div></div>
          {chips}
          {tiles ? <PdvCategories items={d.items} mobile onPick={pick} /> : <CkMList style={{ margin: 0 }} empty={empty} rows={list.map((i) => ({
            key: i.id, title: i.name, sub: `${i.category} · ${d.opById[i.operation_id]?.name || "—"} · ${i.sector}`, value: _pdvPriceText(i), valueSub: i.available ? null : <CkPill tone="crit">Esgotado</CkPill>,
            actions: [{ label: "Editar", onClick: () => setEdit(i) }, { label: i.available ? "Esgotar" : "Repor", onClick: () => toggle(i) }, { label: "Excluir", onClick: () => setDel(i) }],
          }))} />}
        </>
      ) : (
        <CkTableCard style={{ padding: 0 }} title="Cardápio" sub="Preços do salão. Vale para o caixa, o garçom e o QR code." right={<><CkSearch value={q} onChange={setQ} placeholder="Buscar item" />{buttons}</>}
          cols="40px minmax(180px, 2fr) minmax(110px, 1fr) minmax(110px, 1fr) 100px 100px 270px" minWidth={960} empty={empty}
          head={tiles ? null : [{ label: "" }, { label: "Item" }, { label: "Categoria" }, { label: "Marca" }, { label: "Setor" }, { label: "Preço", align: "right" }, { label: "", align: "right" }]}
          rows={list.map((i) => ({ key: i.id, cells: [
            thumb(i), <CkCell2 main={i.name} sub={[_pdvOptCount(i), i.description].filter(Boolean).join(" · ")} />, i.category, <CkDotName color={d.opById[i.operation_id]?.color} name={d.opById[i.operation_id]?.name || "—"} />, i.sector,
            <span className="tnum">{_pdvPriceText(i)}</span>,
            <span style={{ display: "inline-flex", gap: 6 }}>
              <CkBusyButton size="sm" onClick={() => toggle(i)} style={i.available ? undefined : { color: "var(--crit)" }}>{i.available ? "Disponível" : "Esgotado"}</CkBusyButton>
              <button className="btn" data-size="sm" onClick={() => setEdit(i)}>Editar</button>
              <button className="btn" data-size="sm" onClick={() => setDel(i)}>Excluir</button>
            </span>,
          ] }))}>
          {tiles ? <div style={{ padding: "4px 16px 16px" }}><PdvCategories items={d.items} onPick={pick} /></div> : chips}
        </CkTableCard>
      )}
      {edit === "paste" ? <PdvPasteForm d={d} category={open === "all" ? "" : open} mobile={mobile} onClose={() => setEdit(null)} />
        : edit && <PdvItemForm d={d} item={edit === "new" ? null : edit} category={open === "all" ? "" : open} mobile={mobile} onClose={() => setEdit(null)} />}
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
// Configurar: mesas/QR, garçons e ajustes
// =====================================================================
async function _pdvCopy(text) {
  try { await navigator.clipboard.writeText(text); window.showToast?.("Link copiado", { tone: "ok" }); }
  catch { window.showToast?.("Não foi possível copiar o link", { tone: "warn" }); }
}

function PdvQr({ text, size = 200 }) {
  return <div style={{ width: size, padding: 12, background: "#fff", borderRadius: 12 }} dangerouslySetInnerHTML={{ __html: pdvQrSvg(text) }} />;
}

function PdvSetup({ d, mobile }) {
  const [dialog, setDialog] = useState(null); // { tables } | { table } | { waiter } | { waiterQr }
  const [f, setF] = useState({});
  const s = d.settings;
  const [cfg, setCfg] = useState({ title: s.title, service_pct: String(Number(s.service_pct)).replace(".", ","), qr_ordering: s.qr_ordering });
  const pct = pdvMoney(cfg.service_pct);
  const close = () => setDialog(null);
  const open = (dlg, init = {}) => { setF(init); setDialog(dlg); };
  const h = mobile ? { height: 44 } : undefined;
  const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);

  const addTables = () => {
    const n = parseInt(f.count, 10), from = parseInt(f.from, 10);
    const rows = Array.from({ length: n }, (_, i) => ({ label: `${f.prefix.trim()} ${from + i}`, sort_order: from + i }));
    return d.save(dbPdvSave(d.tid, "pdv_tables", rows), n === 1 ? "Mesa cadastrada" : "Mesas cadastradas");
  };
  const listRow = { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "8px 0", borderTop: "1px solid var(--line-soft)", fontSize: 14, color: "var(--fg-0)" };

  return (
    <div style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr)" : "repeat(2, minmax(0, 1fr))", gap: 14, alignItems: "start" }}>
      <CkCard title="Mesas e QR codes" sub="Cada mesa tem seu QR code fixo.">
        {local && <div style={{ marginBottom: 10, fontSize: 13, color: "var(--warn)" }}>Você está no endereço de testes (localhost). Imprima os QR codes pelo endereço oficial do sistema, senão eles não abrem no celular do cliente.</div>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <button className="btn" data-variant="primary" style={h} onClick={() => open({ tables: true }, { prefix: "Mesa", from: String(Math.max(0, ...d.tables.map((t) => t.sort_order)) + 1), count: "1" })}><I.Plus size={14} style={{ color: "inherit" }} /> Adicionar mesas</button>
          <CkBusyButton style={h} disabled={!d.tables.length} onClick={() => pdvQrPdf(d, d.tables)}><I.Print size={14} /> Baixar todos os QR codes (PDF)</CkBusyButton>
        </div>
        {d.tables.length === 0 && <span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>Nenhuma mesa cadastrada.</span>}
        {d.tables.map((t) => (
          <div key={t.id} style={listRow}>
            <span style={{ flex: 1, minWidth: 90 }}>{t.label}</span>
            <button className="btn" data-size="sm" style={h} onClick={() => open({ table: t }, { label: t.label })}>QR code e nome</button>
          </div>
        ))}
      </CkCard>

      <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
        <CkCard title="Garçons" sub="Entram pelo celular com o link da unidade e o PIN. Não precisam de conta no sistema.">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            <button className="btn" data-variant="primary" style={h} onClick={() => open({ waiter: {} }, { name: "", pin: "" })}><I.Plus size={14} style={{ color: "inherit" }} /> Novo garçom</button>
            <button className="btn" style={h} onClick={() => open({ waiterQr: true })}>Link do garçom</button>
          </div>
          {d.waiters.length === 0 && <span style={{ fontSize: 13.5, color: "var(--fg-3)" }}>Nenhum garçom cadastrado.</span>}
          {d.waiters.map((w) => (
            <div key={w.id} style={listRow}>
              <span style={{ flex: 1, minWidth: 90 }}>{w.name}</span>
              {!w.active && <CkPill>Inativo</CkPill>}
              <button className="btn" data-size="sm" style={h} onClick={() => open({ waiter: w }, { name: w.name, pin: "" })}>Editar</button>
              <CkBusyButton size="sm" style={h} onClick={async () => { await d.run("waiter_save", { id: w.id, name: w.name, active: !w.active }); await d.reloadCatalog(); }}>{w.active ? "Desativar" : "Ativar"}</CkBusyButton>
            </div>
          ))}
        </CkCard>

        <CkCard title="Impressão automática" sub="Cada pedido novo sai na impressora térmica assim que chega." bodyStyle={{ gap: 10, fontSize: 13.5, lineHeight: 1.5, color: "var(--fg-1)" }}>
          {PDV_AUTO_PRINT && <span style={{ color: "var(--ok)", fontWeight: 600 }}>Ligada nesta janela.</span>}
          {mobile ? <span>Configure no computador Windows ligado à impressora: abra o PDV nele e entre em Configurar.</span> : (
            <>
              <ol style={{ margin: 0, paddingLeft: 18 }}>
                <li>No computador ligado à impressora, baixe o arquivo e salve na área de trabalho.</li>
                <li>Abra o arquivo, escolha a impressora térmica e salve.</li>
                <li>Entre com seu login. Pode fechar a janela: o programa continua imprimindo, com a baleia perto do relógio.</li>
              </ol>
              <CkBusyButton style={{ alignSelf: "flex-start" }} onClick={pdvDownloadPrintBat}><I.Print size={14} /> Baixar para Windows</CkBusyButton>
              <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Use em um computador só, senão cada pedido sai duas vezes.</span>
            </>
          )}
        </CkCard>

        <CkCard title="Ajustes" bodyStyle={{ gap: 14 }}>
          <FormRow label="Nome no cardápio e na conta"><input className="input" maxLength={60} value={cfg.title} onChange={(e) => setCfg({ ...cfg, title: e.target.value })} /></FormRow>
          <FormRow label="Taxa de serviço das mesas (%)" hint="Vale para as próximas mesas abertas."><input className="input" inputMode="decimal" value={cfg.service_pct} onChange={(e) => setCfg({ ...cfg, service_pct: e.target.value })} /></FormRow>
          <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, fontSize: 14, color: "var(--fg-0)", cursor: "pointer" }}>
            <input type="checkbox" checked={cfg.qr_ordering} onChange={(e) => setCfg({ ...cfg, qr_ordering: e.target.checked })} style={{ width: 20, height: 20 }} />
            Cliente faz pedido pelo QR code (vai direto para o preparo)
          </label>
          <CkBusyButton variant="primary" style={{ alignSelf: "flex-start", ...h }} disabled={!cfg.title.trim() || pct == null || pct > 30}
            onClick={() => d.save(dbPdvSaveSettings(d.tid, { title: cfg.title.trim(), service_pct: pct, qr_ordering: cfg.qr_ordering }), "Ajustes salvos")}>Salvar ajustes</CkBusyButton>
          <PendingFeature variant="block" label="Nota fiscal (NFC-e), maquininha e Pix integrados" hint="Por enquanto o PDV só registra a forma de pagamento. A nota continua no emissor atual." />
        </CkCard>
      </div>

      {dialog?.tables && (
        <PdvForm mobile={mobile} title="Adicionar mesas" label="Adicionar" onClose={close} onSubmit={addTables}
          disabled={!f.prefix.trim() || !(parseInt(f.from, 10) >= 0) || !(parseInt(f.count, 10) >= 1 && parseInt(f.count, 10) <= 100)}>
          <FormRow label="Nome" hint="Ex.: Mesa, Varanda, Balcão."><input className="input" maxLength={20} value={f.prefix} onChange={(e) => setF({ ...f, prefix: e.target.value })} /></FormRow>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <FormRow label="Quantas"><input className="input" type="number" min={1} max={100} value={f.count} onChange={(e) => setF({ ...f, count: e.target.value })} /></FormRow>
            <FormRow label="A partir do número"><input className="input" type="number" min={0} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></FormRow>
          </div>
        </PdvForm>
      )}
      {dialog?.table && (() => {
        const t = d.tables.find((x) => x.id === dialog.table.id);
        if (!t) return null;
        return (
          <PdvForm mobile={mobile} title={t.label} label="Salvar nome" disabled={!f.label.trim() || f.label.trim() === t.label} onClose={close}
            onSubmit={() => d.save(dbPdvSave(d.tid, "pdv_tables", { id: t.id, label: f.label.trim() }), "Mesa salva")}>
            <div style={{ display: "flex", justifyContent: "center" }}><PdvQr text={pdvTableLink(t)} /></div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
              <CkBusyButton style={h} onClick={() => pdvQrPdf(d, [t])}><I.Print size={14} /> Baixar PDF</CkBusyButton>
              <CkBusyButton style={h} onClick={() => _pdvCopy(pdvTableLink(t))}>Copiar link</CkBusyButton>
              <CkBusyButton style={h} title="O QR code impresso deixa de funcionar" onClick={() => d.save(dbPdvSave(d.tid, "pdv_tables", { id: t.id, token: crypto.randomUUID() }), "QR code novo gerado. Imprima de novo: o antigo parou de funcionar.")}>Gerar outro QR</CkBusyButton>
              <CkBusyButton style={h} onClick={async () => { if (await d.save(dbPdvSave(d.tid, "pdv_tables", { id: t.id, active: false }), "Mesa excluída")) close(); }}>Excluir mesa</CkBusyButton>
            </div>
            <FormRow label="Nome da mesa"><input className="input" maxLength={30} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></FormRow>
          </PdvForm>
        );
      })()}
      {dialog?.waiter && (
        <PdvForm mobile={mobile} title={dialog.waiter.id ? "Editar garçom" : "Novo garçom"} label="Salvar" onClose={close}
          disabled={f.name.trim().length < 2 || !(f.pin.length === 4 || (dialog.waiter.id && !f.pin))}
          onSubmit={async () => { const ok = await d.run("waiter_save", { id: dialog.waiter.id, name: f.name, pin: f.pin || null }, "Garçom salvo"); if (ok) await d.reloadCatalog(); return ok; }}>
          <FormRow label="Nome"><input className="input" autoFocus maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></FormRow>
          <FormRow label="PIN de 4 números" hint={dialog.waiter.id ? "Deixe vazio para manter. Um PIN novo desconecta o celular do garçom." : "Cada garçom usa o seu."}>
            <input className="input" inputMode="numeric" autoComplete="off" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, "").slice(0, 4) })} />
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
  { id: "menu", label: "Cardápio" },
  { id: "setup", label: "Configurar" },
];

function Pdv() {
  const d = usePdvData();
  const [tab, setTab] = useState("floor");
  const [sel, setSel] = useState(null);

  if (d.loading) return <PageLoading label="Carregando o PDV…" />;
  if (!d.ready) return <div style={{ padding: 32 }}><PendingFeature variant="block" label="PDV" hint="Disponível só nas unidades com o PDV ligado e com o banco de dados online." /></div>;
  const current = d.tabs.find((t) => t.id === sel);
  const panel = current && (tab === "floor" ? current.status === "open" : tab === "cash");

  return (
    <div style={{ paddingBottom: 32 }}>
      <CkPageHead eyebrow={d.stale ? "Sem conexão: os dados podem estar desatualizados" : d.cash ? `Caixa aberto às ${_pdvTime(d.cash.opened_at)}` : "Caixa fechado"} title="PDV" actions={PDV_AUTO_PRINT && <CkPill tone="ok">Impressão automática ligada: deixe esta janela no PDV</CkPill>} />
      <CkTabs tabs={pdvTabsOf(d)} value={tab} onChange={(t) => { setTab(t); setSel(null); }} />
      <div style={{ padding: "20px 32px 0" }}>
        {(tab === "floor" || tab === "cash") && (
          <div style={{ display: "grid", gridTemplateColumns: panel ? "minmax(0, 1fr) 400px" : "minmax(0, 1fr)", gap: 20, alignItems: "start" }}>
            {tab === "floor" ? <PdvFloor d={d} selected={sel} onOpen={setSel} /> : <PdvCash d={d} onOpen={setSel} />}
            {panel && (
              <CkCard title={current.label} sub={`Aberta há ${_pdvAgo(current.opened_at)}${current.opened_by_name ? ` por ${current.opened_by_name}` : ""}`}
                right={<button className="btn" data-variant="ghost" data-size="sm" aria-label="Fechar painel" onClick={() => setSel(null)}><I.X size={15} /></button>}>
                <PdvTab key={current.id} d={d} tab={current} onClose={() => setSel(null)} />
              </CkCard>
            )}
          </div>
        )}
        {tab === "kitchen" && <PdvKitchen d={d} />}
        {tab === "menu" && <PdvMenu d={d} />}
        {tab === "setup" && <PdvSetup d={d} />}
      </div>
    </div>
  );
}

Object.assign(window, { Pdv, usePdvData, pdvTabsOf, PdvFloor, PdvTab, PdvKitchen, PdvCash, PdvMenu, PdvSetup, _pdvAgo });

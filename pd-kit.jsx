// Peças de Produção e Distribuição: botões, contadores, etiqueta, romaneio e
// formatação. Usadas pelas telas do computador e do celular.
import "./pd.css";
import qrcode from "qrcode-generator";

// ---------- Texto e número ----------
export const pdParse = (raw) => {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const s = String(raw ?? "").trim();
  if (!s) return 0;
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? n : 0;
};
export const pdNum = (v, max = 3) => (Number(v) || 0).toLocaleString("pt-BR", { maximumFractionDigits: max });
export const pdMoney = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pdPlural = (n, one, many) => `${pdNum(n)} ${Number(n) === 1 ? one : many}`;
export const pdLots = (n) => pdPlural(n, "lote", "lotes");
export const pdItems = (n) => pdPlural(n, "item", "itens");

// 0,2 kg vira "200 g"; unidade some quando é contagem.
export function pdQty(qty, unit) {
  const u = String(unit || "un").toLowerCase();
  const q = Number(qty) || 0;
  if (u === "kg" && Math.abs(q) > 0 && Math.abs(q) < 1) return `${pdNum(q * 1000, 0)} g`;
  if (u === "l" && Math.abs(q) > 0 && Math.abs(q) < 1) return `${pdNum(q * 1000, 0)} ml`;
  return u === "un" ? pdNum(q) : `${pdNum(q)} ${u}`;
}
// Quantidade de um produzido: o que é contado em unidade são porções.
export const pdMakes = (qty, item) => (!item || item.unit === "un" ? pdPlural(qty, "porção", "porções") : pdQty(qty, item.unit));
export function pdPortion(item) {
  if (!item || item.unit !== "un") return item ? `Em ${item.unit}` : "";
  const kg = String(item.portionUnit || "kg") === "g" ? item.portionQty / 1000 : item.portionQty;
  return item.portionQty > 0 ? `Porção ${pdQty(kg, "kg")}` : "Porção sem peso cadastrado";
}
export const pdElapsed = (iso, now = Date.now()) => {
  const min = Math.max(Math.round((now - new Date(iso).getTime()) / 60000), 0);
  if (min < 60) return `${min} min`;
  if (min < 60 * 24) return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
  const d = Math.floor(min / 1440);
  return d === 1 ? "1 dia" : `${d} dias`;
};
export const pdDate = (iso) => (iso ? new Date(String(iso).length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("pt-BR") : "");
export const pdDateLong = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }).replace("-feira", "");
export const pdDateShort = (iso) => {
  const s = new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
  return `${s[0].toUpperCase()}${s.slice(1)} ${Number(iso.slice(8, 10))}`;
};
export const pdTime = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
export const pdMonthLabel = (ym) => {
  const s = new Date(`${ym}-15T12:00:00`).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return s[0].toUpperCase() + s.slice(1);
};
export const pdShiftMonth = (ym, n) => {
  const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export const pdToast = (msg, tone = "ok", ttl) => window.showToast?.(msg, { tone, ttl: ttl || (tone === "crit" ? 7000 : 3500) });
// Mostra o erro do banco em português e devolve true quando houve erro.
export function pdFail(error, what) {
  if (!error) return false;
  console.error(`[pd] ${what}`, error);
  pdToast(`${what}: ${error.message || error}`, "crit");
  return true;
}
const RESP_KEY = "pd.responsavel";
export const pdLastResponsible = () => { try { return localStorage.getItem(RESP_KEY) || ""; } catch { return ""; } };
export const pdSaveResponsible = (v) => { try { if (v) localStorage.setItem(RESP_KEY, v); } catch { /* aparelho sem armazenamento */ } };

// ---------- Peças ----------
// Botão com trava de duplo clique e "Carregando…". size: g (56) | m (44) | i (ícone).
export function PdBtn({ onClick, children, size = "m", variant, full, disabled, title, icon, style, pressed }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const run = async (e) => {
    if (lock.current) return;
    const p = onClick?.(e);
    if (!p?.then) return;
    lock.current = true;
    setBusy(true);
    try { await p; } finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const Ico = icon ? window.I[icon] : null;
  return (
    <button type="button" className={`btn btn-${size}${full ? " btn-full" : ""}`} data-variant={variant} disabled={disabled || busy}
      aria-busy={busy} aria-label={size === "i" ? title : undefined} aria-pressed={pressed} title={title} onClick={run} style={style}>
      {busy && size !== "i" ? "Carregando…" : <>{Ico && <Ico size={size === "g" ? 20 : 17} />}{children}</>}
    </button>
  );
}

export const PdChip = ({ tone = "", children }) => <span className={`pd-chip ${tone}`}>{children}</span>;
export const PdStatus = ({ tone = "ok", children }) => (
  <span className={`pd-st ${tone}`}><i aria-hidden="true">{tone === "ok" ? "✓" : "!"}</i><span>{children}</span></span>
);
export const PdMeter = ({ pct, tone = "", label }) => (
  <span className="pd-meter" role="img" aria-label={label || `${Math.round(pct)}%`}><i className={tone} style={{ width: `${Math.max(Math.min(pct, 100), 0)}%` }} /></span>
);
const FIO = ["Pedido", "Produzir", "Separar", "Enviar", "Conferir"];
// step = etapa atual (0 a 4); 5 = tudo feito. problem pinta a etapa atual.
export const PdFio = ({ step, problem }) => (
  <ol className="pd-fio" aria-label={`Etapa: ${FIO[step] || "Concluído"}`}>
    {FIO.map((s, i) => <li key={s} className={i < step ? "f" : i === step ? (problem ? "x" : "a") : ""}>{s}</li>)}
  </ol>
);

// Contador: toque ou digite. value sempre número.
export function PdStepper({ value, onChange, step = 1, min = 0, compact, label }) {
  const [text, setText] = useState(null); // null = mostrando o valor de fora
  const commit = (n) => onChange(Math.max(Math.round(n * 1000) / 1000, min));
  return (
    <span className={`pd-stp${compact ? " c" : ""}`} role="group" aria-label={label}>
      <button type="button" aria-label="Menos" disabled={value <= min} onClick={() => { setText(null); commit(value - step); }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M5 12 H19" /></svg></button>
      <input inputMode="decimal" aria-label={label || "Quantidade"} value={text ?? pdNum(value)}
        onFocus={(e) => { setText(value ? pdNum(value) : ""); const el = e.target; setTimeout(() => el.select(), 0); }}
        onChange={(e) => { setText(e.target.value); commit(pdParse(e.target.value)); }}
        onBlur={() => setText(null)} />
      <button type="button" aria-label="Mais" onClick={() => { setText(null); commit(value + step); }}><I.Plus size={18} /></button>
    </span>
  );
}

// Teclado numérico grande para contar porções com a mão molhada.
export function PdKeypad({ value, onChange }) {
  const press = (k) => {
    if (k === "C") return onChange("");
    if (k === "<") return onChange(value.slice(0, -1));
    if (k === "," && (value.includes(",") || !value)) return undefined;
    if (value.replace(",", "").length >= 6) return undefined;
    return onChange(value === "0" && k !== "," ? k : value + k);
  };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
      {["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0", "<"].map((k) => (
        <button key={k} type="button" className="pd-key" aria-label={k === "<" ? "Apagar" : k === "," ? "Vírgula" : k} onClick={() => press(k)}>
          {k === "<" ? <I.X size={22} /> : k}
        </button>
      ))}
    </div>
  );
}

export const PdSeg = ({ options, value, onChange, label }) => (
  <div className="pd-seg" role="group" aria-label={label}>
    {options.map((o) => <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>{o.label}</button>)}
  </div>
);

export const PdEmpty = ({ title, children, action }) => (
  <div className="pd-box pd-empty"><h3 className="t2">{title}</h3>{children && <p>{children}</p>}{action}</div>
);

export const PdMonthNav = ({ month, onChange, children }) => (
  <div className="pd-row pd-wrap" style={{ marginBottom: 14 }}>
    <h2 className="t1 grow">{pdMonthLabel(month)}</h2>
    {children}
    <PdBtn size="i" title="Mês anterior" onClick={() => onChange(pdShiftMonth(month, -1))}><I.Chevron size={18} style={{ transform: "rotate(90deg)" }} /></PdBtn>
    <PdBtn size="i" title="Próximo mês" onClick={() => onChange(pdShiftMonth(month, 1))}><I.ChevronR size={18} /></PdBtn>
  </div>
);

// Janela: modal no computador, tela cheia no celular. Só fecha no X, no botão ou no Esc.
export function PdSheet({ m, title, subtitle, onClose, footer, width = 560, children }) {
  const Shell = m ? window.FullSheet : window.Modal;
  const body = <div className={`pd${m ? " pd-m" : ""}`}>{children}</div>;
  const foot = footer && <div className={`pd${m ? " pd-m" : ""}`} style={{ display: "flex", flexWrap: "wrap", gap: 10, justifyContent: "flex-end", width: "100%" }}>{footer}</div>;
  return m
    ? <Shell title={title} subtitle={subtitle} onBack={onClose} footer={foot}>{body}</Shell>
    : <Shell title={title} subtitle={subtitle} onClose={onClose} footer={foot} width={width}>{body}</Shell>;
}

// ---------- Impressão (iframe oculto, como no PDV) ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function pdPrint(css, body) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;";
  const printed = new Promise((resolve) => {
    frame.onload = () => {
      const w = frame.contentWindow;
      const done = () => setTimeout(() => { frame.remove(); resolve(); }, 500);
      w.addEventListener("afterprint", done, { once: true });
      setTimeout(done, 60000); // sem afterprint o iframe ficaria na página
      w.focus();
      w.print();
    };
  });
  frame.srcdoc = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;color:#000;font-family:Arial,Helvetica,sans-serif}${css}</style></head><body>${body}</body></html>`;
  document.body.appendChild(frame);
  return printed;
}

const lotUrl = (code) => `${window.location.origin}${window.location.pathname}#/producao?lote=${encodeURIComponent(code)}`;
function qrSvg(text, size) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 2, margin: 0, scalable: true }).replace("<svg ", `<svg style="width:${size};height:${size};flex:none" `);
}

const STORAGE_LABEL = { refrigerado: "Refrigerado até 4 °C", congelado: "Congelado a −18 °C", ambiente: "Temperatura ambiente" };
// label: { name, code, madeAt, expiresAt, storage, responsible, unitName }
export function PdLabel({ label }) {
  return (
    <div className="pd-label" aria-label="Prévia da etiqueta">
      <div className="nm">{label.name}</div>
      <div className="dt">
        <div>Preparo<div style={{ fontSize: 16, fontWeight: 600 }}>{pdDate(label.madeAt)}</div></div>
        <div>Validade<div style={{ fontSize: 21, fontWeight: 700, lineHeight: 1.05 }}>{label.expiresAt ? pdDate(label.expiresAt) : "—"}</div></div>
      </div>
      <div className="ft">
        <div style={{ flex: 1, display: "grid", gap: 2, alignContent: "start" }}>
          <b>{STORAGE_LABEL[label.storage] || ""}</b>
          <span>Responsável: {label.responsible || "—"}</span>
          <span>Lote {label.code || "sai ao fechar"}</span>
          <span>{label.unitName}</span>
        </div>
        <span style={{ width: 66, height: 66, flex: "none" }} dangerouslySetInnerHTML={{ __html: qrSvg(lotUrl(label.code || "L000000-0"), "66px") }} />
      </div>
    </div>
  );
}

// Uma página de 60 × 40 mm por etiqueta. list: [{ label, copies }]
export function pdPrintLabels(list) {
  const one = (l) => `<section><div class="nm">${esc(l.name)}</div>
    <div class="dt"><div>Preparo<b>${esc(pdDate(l.madeAt))}</b></div><div>Validade<b class="v">${esc(l.expiresAt ? pdDate(l.expiresAt) : "—")}</b></div></div>
    <div class="ft"><div><b>${esc(STORAGE_LABEL[l.storage] || "")}</b><br>Resp.: ${esc(l.responsible || "—")}<br>Lote ${esc(l.code)}<br>${esc(l.unitName)}</div>${qrSvg(lotUrl(l.code), "12mm")}</div></section>`;
  const body = list.flatMap(({ label, copies }) => Array.from({ length: Math.min(Math.max(Math.round(copies), 0), 500) }, () => one(label))).join("");
  if (!body) return Promise.resolve();
  return pdPrint(`@page{size:60mm 40mm;margin:0}
    section{width:60mm;height:39.5mm;padding:2.2mm 2.6mm;overflow:hidden;page-break-after:always;display:flex;flex-direction:column;font-size:7pt;line-height:1.2}
    section:last-child{page-break-after:auto}.nm{font-size:11pt;font-weight:700;line-height:1.05;max-height:9mm;overflow:hidden}
    .dt{display:flex;gap:2mm;margin-top:1.2mm;padding:1mm 0;border-top:.4mm solid #000;border-bottom:.4mm solid #000}.dt>div{flex:1}.dt b{display:block;font-size:9pt}.dt b.v{font-size:12pt;line-height:1}
    .ft{flex:1;display:flex;gap:2mm;margin-top:1mm;align-items:flex-start}.ft>div{flex:1}`, body);
}

// Romaneio: cabe na bobina de 80 mm e na folha A4 (largura fluida).
export function pdPrintManifest(transfer, lotById) {
  const rows = transfer.items.filter((i) => i.qty > 0).map((i) => {
    const lot = lotById?.get(i.lotId);
    return `<tr><td>${esc(i.name)}${lot ? `<br><small>Lote ${esc(lot.code)}${lot.expiresAt ? ` · vence ${esc(pdDate(lot.expiresAt))}` : ""}</small>` : ""}</td><td class="r"><b>${esc(pdQty(i.qty, i.unit))}</b></td><td class="c">☐</td></tr>`;
  }).join("");
  const short = transfer.items.filter((i) => i.orderedQty != null && i.orderedQty > i.qty);
  return pdPrint(DOC_CSS, `<h1>Romaneio ${esc(transfer.code)}</h1>
    <p><b>De:</b> ${esc(transfer.fromName)}<br><b>Para:</b> ${esc(transfer.toName)}<br><b>Entrega:</b> ${esc(pdDate(transfer.deliveryDate || transfer.sentAt || new Date().toISOString()))}</p>
    <table><thead><tr><th>Item</th><th class="r">Enviado</th><th class="c">OK</th></tr></thead><tbody>${rows}</tbody></table>
    ${short.length ? `<p><b>Ficou faltando:</b><br>${short.map((i) => `${esc(i.name)}: ${esc(pdQty(i.orderedQty - i.qty, i.unit))}`).join("<br>")}</p>` : ""}
    ${transfer.notes ? `<p><b>Recado:</b> ${esc(transfer.notes)}</p>` : ""}
    <p class="as">Quem levou</p><p class="as">Quem recebeu</p>`);
}

const DOC_CSS = `@page{margin:5mm}body{font-size:10pt;line-height:1.35}h1{font-size:14pt;margin:0 0 2mm}p{margin:0 0 3mm}
  table{width:100%;border-collapse:collapse;margin-bottom:4mm}th,td{padding:1.4mm 1mm;border-bottom:.2mm solid #000;text-align:left;vertical-align:top}.r{text-align:right;white-space:nowrap}.c{text-align:center}
  small{font-size:8pt}.as{margin-top:11mm;border-top:.3mm solid #000;padding-top:1mm}`;

// Rastreio de um lote, para anexar num recolhimento ou mostrar à fiscalização.
export function pdPrintTrace({ title, facts, from, to }) {
  const li = (rows) => (rows.length ? rows.map((r) => `<tr><td>${esc(r.name)}${r.note ? `<br><small>${esc(r.note)}</small>` : ""}</td><td class="r">${esc(r.qty)}</td></tr>`).join("") : "<tr><td>Nada registrado</td></tr>");
  return pdPrint(DOC_CSS, `<h1>${esc(title)}</h1><p>${facts.map(esc).join("<br>")}</p>
    <b>De onde veio</b><table>${li(from)}</table><b>Para onde foi</b><table>${li(to)}</table>`);
}

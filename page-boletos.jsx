// page-boletos.jsx — Boletos (contas a pagar a partir do upload).
//
// Quem tem o módulo `boletos` (ex.: estoque) envia PDF/foto ou a linha digitável
// e só enxerga os próprios envios. Quem tem Financeiro vê a fila inteira:
//   Revisar          → leitura incompleta/inválida (corrige e cadastra)
//   Fornecedores     → CNPJ novo aguardando aprovação de uma PESSOA (agente não aprova)
//   A pagar          → despesa criada no Financeiro; copiar linha, marcar agendado/pago
//   Histórico        → pagos e recusados
// Regras ficam no banco (bill_advance etc.); a leitura é a edge fn bill-extract (Haiku).
// Agendamento: pela Stone (edge fn stone-payments, quando configurada e com conta
// vinculada) ou manual (marcar agendado/pago). A aprovação final é sempre no app do banco.
// A parte da Stone está escondida (BOL_STONE_VISIVEL) a pedido do dono.
// Excluir: o dono, qualquer boleto (RPC bill_delete); quem enviou, só antes do cadastro.
// Compartilhado com page-mobile-boletos.jsx via window (useBoletosData, BoletoUploadModal…).

import { PERIODOS, FILTRO_PADRAO, intervalo, atrasado, filtrarBoletos } from "./lib-boletos-filtro.js";

const _bolBRL = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _bolDate = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "—");
const _bolToday = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10); // São Paulo
const _bolDays = (iso) => (iso ? Math.round((new Date(iso + "T00:00:00") - new Date(_bolToday() + "T00:00:00")) / 86400000) : null);
const _bolCnpj = (d) => {
  const s = String(d || "").replace(/\D/g, "");
  if (s.length === 14) return s.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  if (s.length === 11) return s.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return s || "—";
};
// Linha digitável em blocos legíveis (o banco guarda só dígitos).
const _bolLine = (d) => {
  const s = String(d || "");
  if (s.length === 47) return `${s.slice(0, 5)}.${s.slice(5, 10)} ${s.slice(10, 15)}.${s.slice(15, 21)} ${s.slice(21, 26)}.${s.slice(26, 32)} ${s.slice(32, 33)} ${s.slice(33)}`;
  if (s.length === 48) return s.match(/.{1,12}/g).join(" ");
  return s || "—";
};

// Busca livre: beneficiário/fornecedor, descrição, NF, categoria, CNPJ, linha
// digitável, valor ("65,38", "1.234,56", "65") e datas ("15/12", "12/2026").
function bolMatch(b, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const text = [b.beneficiary_name, b.supplier?.name, b.description, b.invoice_number, b.subcategory?.name,
    b.file_name, b.status_reason, BOL_STATUS[b.status]?.label].filter(Boolean).join(" ").toLowerCase();
  if (text.includes(q)) return true;
  const d = q.replace(/\D/g, "");
  if (d.length >= 3 && [b.beneficiary_cnpj, b.supplier?.cnpj, b.digitable_line, b.invoice_number].some((v) => String(v || "").replace(/\D/g, "").includes(d))) return true;
  if (/^[\d.,\s]+$/.test(q)) {
    const n = Number(q.replace(/\s/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
    if (Number.isFinite(n) && n > 0 && b.amount != null) {
      const a = Number(b.amount);
      if (Math.abs(a - n) < 0.005 || (Number.isInteger(n) && !q.includes(",") && Math.floor(a) === n)) return true;
    }
  }
  if (q.includes("/")) {
    const dates = [b.due_date, b.competence_date, b.issue_date, b.scheduled_for].filter(Boolean).map(_bolDate);
    if (dates.some((x) => x.includes(q))) return true;
  }
  return false;
}

const BOL_STATUS = {
  uploaded:          { label: "Lendo",               tone: "info" },
  needs_review:      { label: "Revisar",             tone: "warn" },
  awaiting_supplier: { label: "Fornecedor novo",     tone: "warn" },
  ready:             { label: "A pagar",             tone: "accent" },
  scheduled:         { label: "Agendado",            tone: "info" },
  paid:              { label: "Pago",                tone: "ok" },
  rejected:          { label: "Recusado",            tone: "neutral" },
};

function BolStatusPill({ bill }) {
  const m = BOL_STATUS[bill.status] || { label: bill.status, tone: "neutral" };
  const d = _bolDays(bill.due_date);
  if ((bill.status === "ready") && d != null && d < 0) return <CkPill tone="crit" dot>Atrasado {-d}d</CkPill>;
  if (bill.status === "scheduled" && bill.payment_provider === "stone") {
    const s = BOL_STONE_STATUS[bill.payment_status];
    if (s) return <CkPill tone={s.tone} dot>{s.label}</CkPill>;
  }
  return <CkPill tone={m.tone} dot>{m.label}</CkPill>;
}

// Status do pagamento na Stone (bills.payment_status) enquanto agendado.
const BOL_STONE_STATUS = {
  CREATED:        { label: "Aprovar no app Stone", tone: "warn" },
  MONEY_RESERVED: { label: "Stone · reservado",    tone: "info" },
  APPROVED:       { label: "Stone · aprovado",     tone: "info" },
  SCHEDULED:      { label: "Stone · agendado",     tone: "info" },
};

// Dados da página (desktop e celular).
function useBoletosData(user) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tid, setTid] = useState(null);
  const [loading, setLoading] = useState(true);
  const [bills, setBills] = useState([]);
  const [subs, setSubs] = useState([]);
  const allowed = typeof getAllowedModules === "function" ? getAllowedModules(user || window.getStoredSession?.()) : [];
  const canFinance = allowed.includes("finance");
  const [isOwner, setIsOwner] = useState(false); // dono da unidade ativa: pode excluir boletos

  const reload = async (t = tid) => {
    if (!t) return;
    const { data, error } = await dbBillsList(t);
    if (error) { window.showToast?.(`Erro ao carregar boletos: ${error.message}`, { tone: "crit" }); return; }
    setBills(data);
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
      setIsOwner(ctx?.member?.role === "owner");
      if (t) {
        const [b, s] = await Promise.all([dbBillsList(t), canFinance ? dbListDreSubcategories(t) : Promise.resolve({ data: [] })]);
        if (cancelled) return;
        setBills(b.data || []);
        setSubs((s.data || []).filter((x) => !x.autofeed));
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  // Boletos em leitura: atualiza sozinho enquanto houver algum "Lendo".
  useEffect(() => {
    if (!tid || !bills.some((b) => b.status === "uploaded")) return;
    const id = setTimeout(() => reload(), 8000);
    return () => clearTimeout(id);
  }, [tid, bills]);

  const groups = useMemo(() => {
    const by = (st) => bills.filter((b) => st.includes(b.status));
    const toPay = by(["ready", "scheduled"]).sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)));
    const review = by(["uploaded", "needs_review"]);
    const pendingSup = by(["awaiting_supplier"]);
    const history = by(["paid", "rejected"]);
    const suppliers = [];
    const seen = new Map();
    for (const b of pendingSup) {
      const key = b.supplier_id || b.id;
      if (!seen.has(key)) { seen.set(key, { supplier: b.supplier, supplierId: b.supplier_id, bills: [] }); suppliers.push(seen.get(key)); }
      seen.get(key).bills.push(b);
    }
    return { toPay, review, pendingSup, history, suppliers };
  }, [bills]);

  return { dbStatus, tid, loading, bills, subs, canFinance, isOwner, reload, groups };
}

// ---------- Busca e filtro numa linha só (desktop e celular) ----------
// Abre sempre no padrão: em aberto que vence até a próxima sexta, com os atrasados.
function useBolFiltro(data) {
  const [filtro, setFiltro] = useState(FILTRO_PADRAO);
  const rows = useMemo(() => filtrarBoletos(data.bills, filtro, _bolToday()), [data.bills, filtro]);
  const tudo = useMemo(() => filtrarBoletos(data.bills, { ...filtro, agendados: true, pagos: true }, _bolToday()), [data.bills, filtro]); // para os contadores
  return { filtro, setFiltro, rows, tudo };
}
const _bolFaixa = (periodo) => {
  const { de, ate } = intervalo(periodo, _bolToday()), d = (x) => _bolDate(x).slice(0, 5);
  return de && ate ? (de === ate ? d(de) : `${d(de)} a ${d(ate)}`) : ate ? `até ${d(ate)}` : de ? `desde ${d(de)}` : "";
};
// Quantidade, total e quantos estão atrasados na lista.
function BolResumo({ rows }) {
  const n = rows.filter((b) => b.status === "ready" && atrasado(b, _bolToday())).length;
  return (
    <span className="tnum" role="status" style={{ fontSize: 13, color: "var(--fg-3)" }}>
      {rows.length} {rows.length === 1 ? "boleto" : "boletos"}{n > 0 && <> · <span style={{ color: "var(--crit)", fontWeight: 600 }}>{n} {n === 1 ? "atrasado" : "atrasados"}</span></>} · <strong style={{ fontWeight: 600, color: "var(--fg-0)" }}>{_bolBRL(rows.reduce((s, b) => s + (Number(b.amount) || 0), 0))}</strong>
    </span>
  );
}
// Sem `filtro` (outras abas), só a busca.
function BolBarra({ q, setQ, filtro: f, mobile }) {
  const [aberto, setAberto] = useState(false);
  const caixa = useRef(null);
  useEffect(() => {
    if (!aberto || mobile) return; // no celular quem fecha é o Modal
    const fora = (e) => { if (!caixa.current?.contains(e.target)) setAberto(false); };
    const esc = (e) => { if (e.key === "Escape") setAberto(false); };
    document.addEventListener("mousedown", fora); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", fora); document.removeEventListener("keydown", esc); };
  }, [aberto, mobile]);

  const alt = mobile ? 44 : 38, borda = "1px solid var(--line)";
  const filtro = f?.filtro || FILTRO_PADRAO, set = (patch) => f.setFiltro((x) => ({ ...x, ...patch }));
  const limpar = () => { f.setFiltro(FILTRO_PADRAO); setAberto(false); };
  const mudou = Object.keys(FILTRO_PADRAO).some((k) => filtro[k] !== FILTRO_PADRAO[k]);
  const invertido = filtro.periodo === "datas" && filtro.de && filtro.ate && filtro.de > filtro.ate;
  const extras = Number(filtro.agendados) + Number(filtro.pagos);
  const conta = (st) => (f?.tudo || []).filter((b) => b.status === st).length;
  const ativo = (on) => (on ? { background: "linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg-1)", color: "var(--accent-bright)", borderColor: "var(--accent-line)" } : null);
  const botao = { height: alt, borderRadius: 10, whiteSpace: "nowrap", fontSize: mobile ? 14 : 13 };

  const datas = (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
        {[["de", "Vencimento de"], ["ate", "Vencimento até"]].map(([k, label]) => (
          <input key={k} className="input" type="date" aria-label={label} value={filtro[k]} onChange={(e) => set({ periodo: "datas", [k]: e.target.value })} style={{ width: "100%", minWidth: 0, height: mobile ? 44 : 34, fontSize: mobile ? 14 : 12.5 }} />
        ))}
      </div>
      {invertido && <div role="alert" style={{ marginTop: 6, fontSize: 12.5, color: "var(--crit)" }}>A data inicial é depois da final.</div>}
    </>
  );
  const periodos = PERIODOS.filter((p) => p.id !== "datas");
  const alternar = (k, label, st) => (
    <button key={k} type="button" className="btn" aria-pressed={filtro[k]} aria-label={`Exibir ${label.toLowerCase()}`} onClick={() => set({ [k]: !filtro[k] })} style={{ ...botao, ...ativo(filtro[k]), ...(mobile ? { justifyContent: "center" } : null) }}>
      {filtro[k] && <I.Check size={13} style={{ color: "inherit", stroke: "currentColor" }} />}{label} <span className="tnum" style={{ fontSize: 12, fontWeight: 400 }}>{conta(st)}</span>
    </button>
  );

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: mobile ? "12px 14px 0" : "16px 32px 0" }}>
      <div style={{ position: "relative", flex: "1 1 160px", minWidth: 0 }}>
        <span aria-hidden="true" style={{ position: "absolute", left: 12, top: 0, height: alt, display: "flex", alignItems: "center", color: "var(--fg-3)", pointerEvents: "none" }}><I.Search size={15} /></span>
        <input type="search" className="input" aria-label="Buscar por fornecedor, NF, valor, CNPJ, linha digitável ou data" value={q} onChange={(e) => setQ(e.target.value)}
          placeholder={mobile && f ? "Buscar boleto" : "Buscar fornecedor, NF, valor, CNPJ, data…"} style={{ width: "100%", height: alt, paddingLeft: 36, borderRadius: 10, fontSize: mobile ? 15 : 13 }} />
      </div>
      {f && (
        <div ref={caixa} style={{ position: "relative", flex: "none" }}>
          <button type="button" className="btn" aria-haspopup="dialog" aria-expanded={aberto} title="Período do vencimento" onClick={() => setAberto((v) => !v)} style={{ ...botao, padding: "0 12px" }}>
            <I.Calendar size={15} /> {PERIODOS.find((p) => p.id === filtro.periodo).curto}
            {!mobile && <span className="tnum" style={{ fontWeight: 400, color: "var(--fg-3)" }}>{filtro.periodo === "sexta" ? _bolFaixa(filtro).slice(4) : _bolFaixa(filtro)}</span>}
            {mobile && extras > 0 && <span className="tnum" style={{ minWidth: 22, height: 20, padding: "0 5px", display: "grid", placeItems: "center", borderRadius: 10, background: "var(--accent-bright)", color: "var(--accent-fg)", fontSize: 12, fontWeight: 600 }}>+{extras}</span>}
            <I.Chevron size={13} />
          </button>
          {aberto && !mobile && (
            <div role="dialog" aria-label="Período do vencimento" style={{ position: "absolute", right: 0, top: alt + 6, zIndex: 50, width: 312, padding: 6, background: "var(--bg-1)", border: borda, borderRadius: 14, boxShadow: "var(--shadow-float)" }}>
              {periodos.map((p) => (
                <button key={p.id} type="button" className="btn" data-variant="ghost" aria-pressed={filtro.periodo === p.id} onClick={() => { set({ periodo: p.id, de: "", ate: "" }); setAberto(false); }}
                  style={{ width: "100%", height: 36, justifyContent: "space-between", padding: "0 10px", borderRadius: 9, ...(filtro.periodo === p.id ? { background: "var(--accent-soft)", color: "var(--accent-bright)" } : null) }}>
                  {p.label}<span className="tnum" style={{ fontSize: 12, fontWeight: 400, color: "var(--fg-3)" }}>{_bolFaixa({ periodo: p.id }) || "sem limite"}</span>
                </button>
              ))}
              <div style={{ marginTop: 6, padding: "10px 10px 8px", borderTop: "1px solid var(--line-soft)" }}>
                <div style={{ marginBottom: 7, fontSize: 12, fontWeight: 500, color: "var(--fg-3)" }}>Escolher datas</div>
                {datas}
              </div>
            </div>
          )}
        </div>
      )}
      {f && !mobile && <>
        {alternar("agendados", "Agendados", "scheduled")}
        {alternar("pagos", "Pagos", "paid")}
        {mudou && <button type="button" className="btn" data-variant="ghost" aria-label="Voltar ao filtro padrão" title="Voltar ao filtro padrão" onClick={limpar} style={{ width: 38, height: alt, padding: 0, justifyContent: "center", flex: "none" }}><I.X size={14} /></button>}
      </>}
      {f && mobile && aberto && (
        <Modal title="Filtrar boletos" subtitle="Pelo vencimento" onClose={() => setAberto(false)}
          footer={<>
            <CkBusyButton style={{ height: 44 }} disabled={!mudou} onClick={limpar}>Limpar</CkBusyButton>
            <CkBusyButton variant="primary" style={{ height: 44, flex: 1, justifyContent: "center" }} onClick={() => setAberto(false)}>Ver {f.rows.length} {f.rows.length === 1 ? "boleto" : "boletos"}</CkBusyButton>
          </>}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
              {periodos.map((p) => (
                <button key={p.id} type="button" className="btn" aria-pressed={filtro.periodo === p.id} onClick={() => set({ periodo: p.id, de: "", ate: "" })}
                  style={{ ...botao, padding: "0 6px", justifyContent: "center", ...ativo(filtro.periodo === p.id) }}>{p.id === "sexta" ? "Até a próxima sexta" : p.label}</button>
              ))}
            </div>
            <div>{datas}</div>
            <div style={{ paddingTop: 12, borderTop: "1px solid var(--line-soft)" }}>
              <div style={{ marginBottom: 7, fontSize: 13, fontWeight: 500, color: "var(--fg-3)" }}>Exibir também</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>{alternar("agendados", "Agendados", "scheduled")}{alternar("pagos", "Pagos", "paid")}</div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------- Ações compartilhadas ----------
async function bolCopyLine(bill) {
  try { await navigator.clipboard.writeText(bill.digitable_line || ""); window.showToast?.("Linha digitável copiada", { tone: "ok" }); }
  catch { window.showToast?.("Não foi possível copiar", { tone: "crit" }); }
}
// Pagamentos de hoje: "A pagar" com vencimento até hoje. Os atrasados entram, então
// na segunda aparecem também os do fim de semana. Agendados ficam de fora.
// Mesma regra da tool boletos_pagamentos_hoje (edge fn mcp).
const bolDueToday = (bills) => bills.filter((b) => b.status === "ready" && b.digitable_line && b.due_date && b.due_date <= _bolToday());
// Copia só as linhas digitáveis, uma por linha, para colar no banco ou no WhatsApp.
function BolCopyTodayButton({ bills, ...btn }) {
  const due = bolDueToday(bills);
  const copy = async () => {
    try { await navigator.clipboard.writeText(due.map((b) => b.digitable_line).join("\n")); }
    catch { window.showToast?.("Não foi possível copiar", { tone: "crit" }); return; }
    const late = due.filter((b) => _bolDays(b.due_date) < 0).length;
    const total = due.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    window.showToast?.(`${due.length} boleto(s) copiado(s) · ${_bolBRL(total)}${late ? ` · ${late} atrasado(s)` : ""}`, { tone: "ok", ttl: 5000 });
  };
  return (
    <CkBusyButton {...btn} onClick={copy} disabled={!due.length} busyLabel="Copiando…"
      title={due.length ? "Copia as linhas digitáveis dos boletos que vencem até hoje" : "Nenhum boleto vence hoje"}>
      Copiar pagamentos de hoje ({due.length})
    </CkBusyButton>
  );
}
// Abre o papel guardado (boleto, nota ou comprovante) num modal próprio, por cima de qualquer tela ou modal.
function bolOpenFile(bill, campo = "file_path") {
  if (document.getElementById("bol-arquivo")) return; // duplo clique
  const el = document.createElement("div");
  el.id = "bol-arquivo";
  el.style.cssText = "position:relative;z-index:400"; // acima do FullSheet do celular (300)
  document.body.append(el);
  const root = ReactDOM.createRoot(el);
  root.render(<BoletoArquivoModal bill={bill} campo={campo} onClose={() => { root.unmount(); el.remove(); }} />);
}
async function bolPng(blob) {
  const img = await createImageBitmap(blob), c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  c.getContext("2d").drawImage(img, 0, 0);
  img.close();
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("imagem inválida"))), "image/png"));
}
function BoletoArquivoModal({ bill, campo, onClose }) {
  const [arq, setArq] = useState(null); // { blob, url }
  const [erro, setErro] = useState(false);
  const nota = campo === "invoice_file_path", comprovante = campo === "receipt_file_path";
  const tipo = nota ? "Nota" : comprovante ? "Comprovante" : "Boleto", quem = bill.supplier?.name || bill.beneficiary_name || "";
  useEffect(() => {
    let saiu = false, url = null;
    (async () => {
      try {
        const link = await dbBillFileUrl(bill[campo]), res = link && await fetch(link);
        if (!res?.ok) throw new Error();
        const blob = await res.blob();
        if (saiu) return;
        url = URL.createObjectURL(blob); setArq({ blob, url });
      } catch { if (!saiu) setErro(true); }
    })();
    // Esc fecha só este modal, não o que está por baixo.
    const esc = (e) => { if (e.key === "Escape") { e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener("keydown", esc, true);
    return () => { saiu = true; if (url) URL.revokeObjectURL(url); window.removeEventListener("keydown", esc, true); };
  }, []);
  const pdf = arq?.blob.type === "application/pdf";
  const copiar = async () => {
    try {
      // A promessa vai direto no ClipboardItem: o iPhone só aceita copiar no mesmo toque.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": bolPng(arq.blob) })]);
      window.showToast?.("Imagem copiada", { tone: "ok" });
    } catch { window.showToast?.("Este navegador não deixou copiar a imagem. Use Salvar.", { tone: "crit" }); }
  };
  const salvar = async () => {
    const ext = { "application/pdf": "pdf", "image/png": "png", "image/webp": "webp" }[arq.blob.type] || "jpg";
    const a = document.createElement("a");
    a.href = arq.url;
    a.download = `${[tipo, nota && bill.invoice_number, quem, !nota && bill.due_date].filter(Boolean).join(" ").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 100)}.${ext}`;
    document.body.append(a); a.click(); a.remove();
    await new Promise((ok) => setTimeout(ok, 800)); // segura o botão: um segundo clique baixaria de novo
  };
  return (
    <Modal title={tipo} subtitle={quem} onClose={onClose} width={760}
      footer={<>
        {!pdf && <CkBusyButton onClick={copiar} disabled={!arq} busyLabel="Copiando…">Copiar</CkBusyButton>}
        <CkBusyButton variant="primary" onClick={salvar} disabled={!arq} busyLabel="Salvando…">Salvar</CkBusyButton>
      </>}>
      {erro ? <div role="alert" style={{ fontSize: 13.5, color: "var(--crit)" }}>Não foi possível abrir o arquivo. Ele pode ter sido apagado, ou a internet falhou.</div>
        : !arq ? <div role="status" style={{ padding: "48px 0", textAlign: "center", fontSize: 13.5, color: "var(--fg-2)" }}>Carregando…</div>
        : !pdf ? <img src={arq.url} alt={tipo} style={{ display: "block", maxWidth: "100%", margin: "0 auto", borderRadius: 8 }} />
        : window.innerWidth <= 480 ? <div style={{ fontSize: 13.5, color: "var(--fg-2)" }}>Este arquivo é um PDF. Toque em Salvar para abrir no celular.</div>
        : <iframe src={arq.url} title="PDF" style={{ display: "block", width: "100%", height: "65vh", border: 0 }} />}
    </Modal>
  );
}
// Papéis guardados: a foto do boleto e a da nota/pedido que veio com ele no lote.
const bolArquivos = (b) => [
  b.file_path && { label: "Ver boleto", busyLabel: "Abrindo…", onClick: () => bolOpenFile(b) },
  b.invoice_file_path && { label: "Ver nota", busyLabel: "Abrindo…", onClick: () => bolOpenFile(b, "invoice_file_path") },
].filter(Boolean);
function BolArquivos({ bill, children }) {
  const a = bolArquivos(bill);
  if (!a.length) return children;
  return (
    <div style={{ minWidth: 0 }}>
      {children}
      <span onClick={(e) => e.stopPropagation()} style={{ display: "inline-flex", gap: 6, marginTop: 5 }}>
        {a.map((x) => <CkBusyButton key={x.label} size="sm" variant="ghost" onClick={x.onClick} busyLabel={x.busyLabel}>{x.label}</CkBusyButton>)}
      </span>
    </div>
  );
}
// ---------- Comprovante de pagamento ----------
const BOL_COMPROVANTE_TIPOS = "application/pdf,image/jpeg,image/png,image/webp";
const bolComprovanteErro = (f) => (!BOL_COMPROVANTE_TIPOS.split(",").includes(f.type) ? "Use PDF, JPG, PNG ou WEBP" : f.size > 10 * 1024 * 1024 ? "Arquivo acima de 10 MB" : null);
// Ver, anexar ou trocar. O envio começa assim que o arquivo é escolhido.
function BolComprovante({ bill: inicial, onChange }) {
  const [bill, setBill] = useState(inicial);
  const [enviando, setEnviando] = useState(false);
  const trava = useRef(false), input = useRef(null);
  const tem = !!bill.receipt_file_path;
  const enviar = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // permite escolher o mesmo arquivo de novo
    if (!file || trava.current) return;
    const erro = bolComprovanteErro(file);
    if (erro) { window.showToast?.(erro, { tone: "crit" }); return; }
    trava.current = true; setEnviando(true);
    try {
      const { data: path, error } = await dbBillReceiptAttach(bill, file);
      if (error) { window.showToast?.(`Erro ao enviar o comprovante: ${error.message}`, { tone: "crit", ttl: 5000 }); return; }
      setBill({ ...bill, receipt_file_path: path });
      window.showToast?.(tem ? "Comprovante trocado" : "Comprovante anexado", { tone: "ok" });
      await onChange?.();
    } finally { trava.current = false; setEnviando(false); }
  };
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {tem && <CkBusyButton onClick={() => bolOpenFile(bill, "receipt_file_path")} disabled={enviando} busyLabel="Abrindo…">Ver comprovante</CkBusyButton>}
      <button type="button" className="btn" data-variant={tem ? undefined : "primary"} disabled={enviando} aria-busy={enviando} onClick={() => input.current?.click()}>
        {enviando ? "Enviando…" : tem ? "Trocar comprovante" : "Anexar comprovante"}
      </button>
      <input ref={input} type="file" accept={BOL_COMPROVANTE_TIPOS} onChange={enviar} aria-label="Arquivo do comprovante" style={{ display: "none" }} />
      <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>PDF ou imagem, até 10 MB</span>
    </div>
  );
}
function BoletoComprovanteModal({ data, bill, onClose }) {
  return (
    <Modal title="Comprovante de pagamento" subtitle={`${bill.supplier?.name || bill.beneficiary_name || "Boleto"} · ${_bolBRL(bill.amount)}`} onClose={onClose} width={480}
      footer={<button className="btn" onClick={onClose}>Fechar</button>}>
      <BolComprovante bill={bill} onChange={() => data.reload()} />
    </Modal>
  );
}
// Dentro do lançamento do Financeiro: só aparece se a despesa veio de um boleto.
function BolComprovanteDaDespesa({ entryId }) {
  const [bill, setBill] = useState(null);
  useEffect(() => {
    let saiu = false;
    setBill(null);
    dbBillByFinanceEntry(entryId).then((r) => { if (!saiu) setBill(r.data); });
    return () => { saiu = true; };
  }, [entryId]);
  if (!bill) return null;
  return (
    <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line-soft)" }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg-1)", marginBottom: 8 }}>Comprovante de pagamento</div>
      <BolComprovante key={bill.id} bill={bill} />
    </div>
  );
}
async function bolSetStatus(data, bill, status, opts, okMsg) {
  const { error } = await dbBillSetStatus(bill.id, status, opts);
  if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 5000 }); return false; }
  await data.reload();
  window.showToast?.(okMsg, { tone: "ok" });
  return true;
}
async function bolApproveSupplier(data, supplierId, subcategoryId) {
  const { data: n, error } = await dbSupplierApprovePayment(supplierId, true, subcategoryId);
  if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 5000 }); return false; }
  await data.reload();
  window.showToast?.(`Fornecedor aprovado · ${n || 0} boleto(s) cadastrado(s)`, { tone: "ok" });
  return true;
}
// Fornecedor novo: aprova e classifica de uma vez. Os próximos boletos dele entram sozinhos.
function BoletoFornecedorModal({ data, grupo, onClose }) {
  const [sub, setSub] = useState(grupo.bills.find((b) => b.subcategory_id)?.subcategory_id || grupo.supplier?.default_subcategory_id || "");
  const aprovar = async () => { if (await bolApproveSupplier(data, grupo.supplierId, sub)) onClose(); };
  return (
    <Modal title="Aprovar fornecedor" subtitle={`${grupo.supplier?.name || grupo.bills[0].beneficiary_name || "Fornecedor"} · CNPJ ${_bolCnpj(grupo.supplier?.cnpj || grupo.bills[0].beneficiary_cnpj)}`} onClose={onClose} width={480}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={aprovar} disabled={!sub} busyLabel="Aprovando…">Aprovar e classificar</CkBusyButton>
      </>}>
      <div style={{ display: "grid", gap: 14 }}>
        {grupo.bills.map((b) => (
          <BolArquivos key={b.id} bill={b}><div className="tnum" style={{ fontSize: 13.5 }}><strong>{_bolBRL(b.amount)}</strong> · vence {_bolDate(b.due_date)}</div></BolArquivos>
        ))}
        <FormRow label="Categoria da DRE" hint="Vale para estes boletos e para os próximos deste fornecedor">
          <select className="input" value={sub} onChange={(e) => setSub(e.target.value)}>
            <option value="">Selecione…</option>
            {data.subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </FormRow>
      </div>
    </Modal>
  );
}
// Mensagem pós-envio conforme onde o boleto parou.
function bolSubmitToast(bill, extractError) {
  if (extractError) return window.showToast?.(`Boleto salvo; a leitura não terminou (${extractError.message}). Ele fica na fila.`, { tone: "warn", ttl: 6000 });
  const msg = {
    ready: "Boleto cadastrado no contas a pagar",
    awaiting_supplier: "Boleto recebido · fornecedor novo aguardando aprovação",
    needs_review: "Boleto recebido · precisa de revisão do Financeiro",
    rejected: bill?.status_reason || "Boleto recusado",
    uploaded: "Boleto recebido · lendo",
  }[bill?.status] || "Boleto enviado";
  window.showToast?.(msg, { tone: bill?.status === "rejected" ? "warn" : "ok", ttl: 5000 });
}

// ---------- Modal: enviar boleto ----------
function BoletoUploadModal({ tid, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [line, setLine] = useState("");
  const [desc, setDesc] = useState("");
  const digits = line.replace(/\D/g, "");
  const lineOk = !digits || [44, 47, 48].includes(digits.length);
  const valid = (file || digits) && lineOk;
  const tooBig = file && file.size > 10 * 1024 * 1024;

  const submit = async () => {
    const res = await dbBillSubmit(tid, { file, digitableLine: digits, description: desc });
    if (res.error) { window.showToast?.(`Erro ao enviar: ${res.error.message}`, { tone: "crit", ttl: 5000 }); return; }
    bolSubmitToast(res.data, res.extractError);
    await onDone?.();
    onClose();
  };

  return (
    <Modal title="Upload de boleto" subtitle="PDF ou imagem do boleto. A leitura e o cadastro são automáticos." onClose={onClose} width={520}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={submit} disabled={!valid || tooBig} busyLabel="Enviando e lendo…">Enviar</CkBusyButton>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <FormRow label="Arquivo" hint={tooBig ? "Arquivo acima de 10 MB" : "PDF, JPG, PNG ou WEBP"}>
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(e) => setFile(e.target.files?.[0] || null)}
            style={{ fontSize: 13, color: "var(--fg-1)" }} />
        </FormRow>
        <FormRow label="Linha digitável (opcional)" hint={lineOk ? "Cole se tiver em texto — ajuda a conferir a leitura" : `${digits.length} dígitos · esperado 47 (boleto) ou 48 (conta de consumo)`}>
          <input className="input" inputMode="numeric" value={line} onChange={(e) => setLine(e.target.value)} placeholder="00000.00000 00000.000000 00000.000000 0 00000000000000" />
        </FormRow>
        <FormRow label="Descrição (opcional)">
          <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Ex.: Hortifruti semana 50" />
        </FormRow>
      </div>
    </Modal>
  );
}

// ---------- Modal: revisar boleto (Financeiro) ----------
function BoletoReviewModal({ data, bill, onClose }) {
  const [f, setF] = useState({
    digitable_line: bill.digitable_line || "",
    amount: bill.amount != null ? String(bill.amount).replace(".", ",") : "",
    due_date: bill.due_date || "",
    competence_date: bill.competence_date || "",
    issue_date: bill.issue_date || "",
    invoice_number: bill.invoice_number || "",
    beneficiary_name: bill.beneficiary_name || bill.supplier?.name || "",
    beneficiary_cnpj: bill.beneficiary_cnpj || bill.supplier?.cnpj || "",
    subcategory_id: bill.subcategory_id || "",
    description: bill.description || "",
  });
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  // Competência = emissão da NF; sem NF, o vencimento. Acompanha as duas datas
  // até o usuário mexer nela direto.
  const [compTouched, setCompTouched] = useState(!!bill.nfe_key); // nota lida: a competência é o mês da nota
  const setDate = (k) => (e) => {
    const v = e.target.value;
    setF((p) => {
      const n = { ...p, [k]: v };
      if (!compTouched) n.competence_date = n.issue_date || n.due_date || "";
      return n;
    });
  };

  const save = async () => {
    const amount = f.amount.trim() ? Number(f.amount.replace(/\./g, "").replace(",", ".")) : null;
    if (f.amount.trim() && !Number.isFinite(amount)) { window.showToast?.("Valor inválido", { tone: "crit" }); return; }
    const fields = {
      digitable_line: f.digitable_line.replace(/\D/g, ""), amount: amount ?? "",
      due_date: f.due_date, competence_date: f.competence_date, issue_date: f.issue_date,
      invoice_number: f.invoice_number.trim(),
      beneficiary_name: f.beneficiary_name.trim(), subcategory_id: f.subcategory_id, description: f.description.trim(),
    };
    // Só manda o CNPJ se mudou: trocar CNPJ refaz o vínculo com o fornecedor.
    const cnpj = f.beneficiary_cnpj.replace(/\D/g, "");
    if (cnpj !== String(bill.beneficiary_cnpj || "").replace(/\D/g, "")) fields.beneficiary_cnpj = cnpj;
    const { data: b, error } = await dbBillReview(bill.id, fields);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 5000 }); return; }
    await data.reload();
    bolSubmitToast(b);
    if (b?.status !== "needs_review") onClose();
  };
  const reject = async () => {
    if (await bolSetStatus(data, bill, "rejected", { reason: reason.trim() }, "Boleto recusado")) onClose();
  };
  // Lê o arquivo de novo com a IA (sobrescreve os campos lidos).
  const reread = async () => {
    const { data: b, error } = await dbBillExtract(bill.id, { reread: true });
    if (error) { window.showToast?.(`Erro ao reler: ${error.message}`, { tone: "crit", ttl: 5000 }); return; }
    await data.reload();
    bolSubmitToast(b);
    onClose();
  };

  return (
    <Modal title="Revisar boleto" subtitle={bill.status_reason || bill.extraction_error || "Confira os dados lidos"} onClose={onClose} width={620}
      footer={rejecting ? <>
        <button className="btn" onClick={() => setRejecting(false)}>Voltar</button>
        <CkBusyButton variant="danger" onClick={reject} disabled={!reason.trim()} busyLabel="Recusando…">Confirmar recusa</CkBusyButton>
      </> : <>
        <button className="btn" onClick={() => setRejecting(true)} style={{ marginRight: "auto" }}>Recusar</button>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={save} busyLabel="Salvando…">Salvar e cadastrar</CkBusyButton>
      </>}>
      {rejecting ? (
        <FormRow label="Motivo da recusa">
          <input className="input" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: cobrança em duplicidade" />
        </FormRow>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14 }}>
          {(bill.file_path || bill.invoice_file_path) && (
            <div style={{ gridColumn: "1 / -1" }}>
              <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                {bolArquivos(bill).map((x) => <CkBusyButton key={x.label} size="sm" onClick={x.onClick} busyLabel={x.busyLabel}><I.Eye size={14} /> {x.label}</CkBusyButton>)}
                {bill.file_path && <CkBusyButton size="sm" onClick={reread} busyLabel="Lendo de novo…">Ler de novo com IA</CkBusyButton>}
              </span>
            </div>
          )}
          <div style={{ gridColumn: "1 / -1" }}>
            <FormRow label="Linha digitável" hint="Valor e vencimento são conferidos contra o código">
              <input className="input tnum" inputMode="numeric" value={f.digitable_line} onChange={set("digitable_line")} />
            </FormRow>
          </div>
          <FormRow label="Valor (R$)"><input className="input tnum" inputMode="decimal" value={f.amount} onChange={set("amount")} /></FormRow>
          <FormRow label="Vencimento"><input className="input" type="date" value={f.due_date} onChange={setDate("due_date")} /></FormRow>
          <FormRow label="Nº da nota fiscal"><input className="input tnum" value={f.invoice_number} onChange={set("invoice_number")} placeholder="Sem NF (conta de consumo)" /></FormRow>
          <FormRow label="Emissão da NF" hint="Vazio em conta de consumo sem NF">
            <input className="input" type="date" value={f.issue_date} onChange={setDate("issue_date")} />
          </FormRow>
          <FormRow label="Beneficiário"><input className="input" value={f.beneficiary_name} onChange={set("beneficiary_name")} /></FormRow>
          <FormRow label="CNPJ/CPF do beneficiário" hint="Define o fornecedor — confira no boleto">
            <input className="input tnum" inputMode="numeric" value={f.beneficiary_cnpj} onChange={set("beneficiary_cnpj")} />
          </FormRow>
          <FormRow label="Categoria da DRE">
            <select className="input" value={f.subcategory_id} onChange={set("subcategory_id")}>
              <option value="">Selecione…</option>
              {data.subs.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </FormRow>
          <FormRow label="Competência" hint="Emissão da NF; sem NF, o vencimento">
            <input className="input" type="date" value={f.competence_date} onChange={(e) => { setCompTouched(true); set("competence_date")(e); }} />
          </FormRow>
          <div style={{ gridColumn: "1 / -1" }}>
            <FormRow label="Descrição"><input className="input" value={f.description} onChange={set("description")} /></FormRow>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- Stone: agendamento pela API (edge fn stone-payments) ----------
// Retorno do consentimento da Stone (STONE_REDIRECT_URI aponta para /app/):
// guarda os parâmetros, limpa a URL e abre Boletos, que conclui o vínculo.
(function bolCaptureStoneConsent() {
  try {
    const sp = new URLSearchParams(window.location.search);
    const result = sp.get("consent_result");
    if (!result) return;
    let raw = window.location.search;
    try { raw = decodeURIComponent(raw); } catch {}
    const session = (raw.match(/[0-9a-f-]{36}\.[0-9a-f-]{36}\.\d+\.[0-9a-f]{32}/i) || [])[0] || null;
    sessionStorage.setItem("ck_stone_consent", JSON.stringify({ result, resourceId: sp.get("resource_id"), session }));
    window.history.replaceState(null, "", window.location.pathname + "#/boletos");
  } catch { /* sem sessionStorage: o usuário conecta de novo */ }
})();

// Escondida em 2026-12-29: sem faixa, sem botões e sem consulta à edge fn.
const BOL_STONE_VISIVEL = false;

// Situação da integração para a unidade: { configured, consentReady, account, access }.
function useStoneStatus(data) {
  const [st, setSt] = useState(null);
  const synced = useRef(false);
  const load = async () => {
    const r = await dbStonePayments("status", { tenantId: data.tid });
    if (!r.error) setSt(r.data);
    return r.error ? null : r.data;
  };

  useEffect(() => {
    if (!BOL_STONE_VISIVEL || !data.tid || !data.canFinance) return;
    let cancelled = false;
    (async () => {
      await load();
      const pend = sessionStorage.getItem("ck_stone_consent");
      if (!pend || cancelled) return;
      sessionStorage.removeItem("ck_stone_consent");
      const c = JSON.parse(pend);
      if (c.result !== "approved" && c.result !== "already_granted") {
        window.showToast?.("A conta Stone não foi autorizada", { tone: "warn", ttl: 5000 });
        return;
      }
      if (!c.resourceId || !c.session) {
        window.showToast?.("A Stone não devolveu a conta autorizada. Tente conectar de novo.", { tone: "warn", ttl: 6000 });
        return;
      }
      const r = await dbStonePayments("link_account", { tenantId: data.tid, resourceId: c.resourceId, session: c.session });
      if (r.error) { window.showToast?.(`Erro ao vincular a conta Stone: ${r.error.message}`, { tone: "crit", ttl: 6000 }); return; }
      window.showToast?.(`Conta Stone vinculada · ${r.data?.account?.label || ""}`, { tone: "ok", ttl: 5000 });
      await load();
    })();
    return () => { cancelled = true; };
  }, [data.tid, data.canFinance]);

  // Ao abrir: relê na Stone os boletos agendados por ela (aprovados, pagos, recusados…).
  useEffect(() => {
    if (synced.current || !st?.configured || !st?.account) return;
    if (!data.bills.some((b) => b.status === "scheduled" && b.payment_provider === "stone")) return;
    synced.current = true;
    dbStonePayments("sync", { tenantId: data.tid }).then((r) => { if (!r.error && r.data?.synced) data.reload(); });
  }, [st, data.bills]);

  const ready = !!(st?.configured && st?.account && st?.access?.operate);
  return { st, ready, reload: load };
}

async function bolStoneConnect(stone) {
  const r = await dbStonePayments("consent_link", { tenantId: stone.tid });
  if (r.error) { window.showToast?.(`Erro: ${r.error.message}`, { tone: "crit", ttl: 6000 }); return; }
  window.location.href = r.data.url;
}

async function bolStoneSync(data) {
  const r = await dbStonePayments("sync", { tenantId: data.tid });
  if (r.error) { window.showToast?.(`Erro ao consultar a Stone: ${r.error.message}`, { tone: "crit", ttl: 6000 }); return; }
  await data.reload();
  window.showToast?.(r.data?.synced ? `Status atualizado · ${r.data.synced} boleto(s)` : "Nenhum boleto agendado pela Stone", { tone: "ok" });
}

async function bolStoneCancel(data, bill) {
  const r = await dbStonePayments("cancel", { billId: bill.id });
  await data.reload();
  if (r.error) { window.showToast?.(r.error.message, { tone: "crit", ttl: 8000 }); return false; }
  window.showToast?.("Agendamento cancelado na Stone · voltou para a pagar", { tone: "ok" });
  return true;
}

// Faixa da integração no topo de "A pagar" (desktop e celular).
function StoneBar({ data, stone, style }) {
  const st = stone.st;
  if (!st) return null;
  const box = { display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 12.5, color: "var(--fg-2)", padding: "10px 14px", background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 10, ...style };
  if (!st.configured) {
    return (
      <div style={box}>
        <strong style={{ color: "var(--fg-1)" }}>Agendar pela Stone</strong> <CkPill tone="neutral">em breve</CkPill>
        <span>Aguardando as credenciais da Stone. Por enquanto, agende no app do banco e marque aqui.</span>
      </div>
    );
  }
  if (!st.account) {
    return (
      <div style={box}>
        <strong style={{ color: "var(--fg-1)" }}>Stone</strong>
        <span style={{ flex: 1, minWidth: 200 }}>Conecte a conta Stone da unidade para agendar os boletos direto daqui. A aprovação continua no app da Stone.</span>
        {st.access?.manage
          ? <CkBusyButton size="sm" variant="primary" disabled={!st.consentReady} title={st.consentReady ? undefined : "Falta configurar o endereço de retorno (STONE_REDIRECT_URI)"}
              busyLabel="Abrindo a Stone…" onClick={() => bolStoneConnect({ tid: data.tid })}>Conectar conta Stone</CkBusyButton>
          : <span>Peça a uma pessoa com acesso ao Financeiro para conectar.</span>}
      </div>
    );
  }
  return (
    <div style={box}>
      <strong style={{ color: "var(--fg-1)" }}>Stone</strong>
      <span style={{ flex: 1, minWidth: 200 }}>{st.account.label}{st.env === "sandbox" ? " · ambiente de testes" : ""} · pagamentos agendados aqui ficam aguardando aprovação no app da Stone.</span>
      <CkBusyButton size="sm" busyLabel="Consultando…" onClick={() => bolStoneSync(data)}>Atualizar status</CkBusyButton>
    </div>
  );
}

// ---------- Modal: agendar na Stone ----------
function StoneScheduleModal({ data, bill, onClose }) {
  const today = _bolToday();
  const [date, setDate] = useState(bill.due_date && bill.due_date > today ? bill.due_date : today);
  const go = async () => {
    const r = await dbStonePayments("schedule", { billId: bill.id, date });
    await data.reload();
    if (r.error) { window.showToast?.(r.error.message, { tone: "crit", ttl: 8000 }); return; }
    const when = r.data?.payment?.scheduled_to ? `p/ ${_bolDate(r.data.payment.scheduled_to)}` : "para pagamento imediato";
    window.showToast?.(`Agendado na Stone ${when} · aprove no app da Stone`, { tone: "ok", ttl: 6000 });
    if (r.data?.amount_differs && r.data?.amount_to_pay != null) {
      window.showToast?.(`A Stone vai cobrar ${_bolBRL(r.data.amount_to_pay)} (juros/multa/desconto)`, { tone: "warn", ttl: 8000 });
    }
    onClose();
  };
  return (
    <Modal title="Agendar na Stone" subtitle={`${bill.supplier?.name || bill.beneficiary_name || "Boleto"} · ${_bolBRL(bill.amount)} · vence ${_bolDate(bill.due_date)}`} onClose={onClose} width={460}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={go} disabled={!date || date < today} busyLabel="Agendando na Stone…">Agendar na Stone</CkBusyButton>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <FormRow label="Data do pagamento" hint="Fim de semana ou feriado passa para o próximo dia útil">
          <input className="input" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>
        <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>
          A Stone confere o boleto e o CNPJ do beneficiário antes de criar o pagamento. Ele só sai depois que o dono aprovar no app da Stone (menu "Aprovar transações").
        </span>
      </div>
    </Modal>
  );
}

// ---------- Mais detalhes ----------
// O que não cabe na lista: linha digitável, NF, CNPJ, categoria, nota e excluir.
function BoletoDetalhesModal({ bill: b, onDelete, onClose }) {
  const dt = (v) => (v ? new Date(v).toLocaleDateString("pt-BR") : null);
  const campos = [
    ["Valor", b.amount != null && _bolBRL(b.amount)],
    ["Vencimento", b.due_date && _bolDate(b.due_date)],
    ["Competência", b.competence_date && `${_bolDate(b.competence_date)} · ${b.issue_date ? "emissão da NF" : b.nfe_key ? "mês da NF" : "sem NF, vencimento"}`],
    ["CNPJ/CPF", (b.beneficiary_cnpj || b.supplier?.cnpj) && _bolCnpj(b.beneficiary_cnpj || b.supplier.cnpj)],
    ["Nota fiscal", b.invoice_number],
    ["Categoria da DRE", b.subcategory?.name],
    ["Descrição", b.description],
    ["Agendado para", b.status === "scheduled" && b.scheduled_for && _bolDate(b.scheduled_for)],
    ["Pago em", b.status === "paid" && dt(b.paid_at)],
    ["Observação", b.status_reason || b.payment_error],
    ["Enviado em", dt(b.created_at) && `${dt(b.created_at)}${b.uploaded_via === "agent" ? " · via agente" : ""}`],
  ].filter(([, v]) => v);
  const arquivos = [...bolArquivos(b), b.receipt_file_path && { label: "Ver comprovante", busyLabel: "Abrindo…", onClick: () => bolOpenFile(b, "receipt_file_path") }].filter(Boolean);
  return (
    <Modal title={b.supplier?.name || b.beneficiary_name || "Boleto"} subtitle={<BolStatusPill bill={b} />} onClose={onClose} width={560}
      footer={<>
        {onDelete && <button className="btn" data-variant="danger" onClick={() => { onClose(); onDelete(b); }} style={{ marginRight: "auto" }}>Excluir</button>}
        <button className="btn" onClick={onClose}>Fechar</button>
      </>}>
      <div style={{ display: "grid", gap: 16 }}>
        {b.digitable_line && (
          <div>
            <div style={{ fontSize: 12, color: "var(--fg-3)", marginBottom: 4 }}>Linha digitável</div>
            <div className="tnum" style={{ fontSize: 13.5, overflowWrap: "anywhere", marginBottom: 8 }}>{_bolLine(b.digitable_line)}</div>
            <CkBusyButton size="sm" onClick={() => bolCopyLine(b)} busyLabel="Copiando…">Copiar</CkBusyButton>
          </div>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
          {campos.map(([l, v]) => (
            <div key={l} style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, color: "var(--fg-3)" }}>{l}</div>
              <div className="tnum" style={{ fontSize: 13.5, color: "var(--fg-0)", overflowWrap: "anywhere" }}>{v}</div>
            </div>
          ))}
        </div>
        {arquivos.length > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {arquivos.map((x) => <CkBusyButton key={x.label} size="sm" onClick={x.onClick} busyLabel={x.busyLabel}>{x.label}</CkBusyButton>)}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------- Excluir (só o dono) ----------
function BolDeleteButton({ bill, onDelete }) {
  return (
    <button type="button" className="btn" data-variant="ghost" data-size="sm" title="Excluir boleto" aria-label="Excluir boleto"
      onClick={(e) => { e.stopPropagation(); onDelete(bill); }}><I.Trash size={14} /></button>
  );
}

function BoletoDeleteModal({ data, bill, onClose }) {
  const go = async () => {
    const { error } = await dbBillDelete(bill);
    if (error) { window.showToast?.(`Erro ao excluir: ${error.message}`, { tone: "crit", ttl: 6000 }); return; }
    await data.reload();
    window.showToast?.("Boleto excluído", { tone: "warn" });
    onClose();
  };
  const noFinanceiro = ["ready", "scheduled", "paid"].includes(bill.status);
  return (
    <Modal title="Excluir boleto?" subtitle={`${bill.supplier?.name || bill.beneficiary_name || bill.file_name || "Boleto"}${bill.amount != null ? ` · ${_bolBRL(bill.amount)}` : ""}${bill.due_date ? ` · vence ${_bolDate(bill.due_date)}` : ""}`} onClose={onClose} width={440}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="danger" onClick={go} busyLabel="Excluindo…">Excluir boleto</CkBusyButton>
      </>}>
      <div style={{ display: "grid", gap: 10, fontSize: 13.5, color: "var(--fg-1)" }}>
        <span>Não dá para desfazer.{noFinanceiro ? " A despesa deste boleto também sai do Financeiro e da DRE." : ""}</span>
        {bill.status === "scheduled" && <span style={{ color: "var(--warn)", fontWeight: 600 }}>Este boleto está agendado. Excluir aqui não cancela o pagamento: cancele também no app do banco.</span>}
        {bill.status === "paid" && <span style={{ color: "var(--warn)", fontWeight: 600 }}>Este boleto já foi pago. Se ele estiver na conciliação bancária, o vínculo com o extrato também se perde.</span>}
      </div>
    </Modal>
  );
}

// ---------- Página desktop ----------
function Boletos({ user }) {
  const data = useBoletosData(user);
  const stone = useStoneStatus(data);
  const [tab, setTab] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [loteOpen, setLoteOpen] = useState(false);
  const [reviewBill, setReviewBill] = useState(null);
  const [payBill, setPayBill] = useState(null);
  const [stoneBill, setStoneBill] = useState(null);
  const [delBill, setDelBill] = useState(null);
  const [aprovar, setAprovar] = useState(null);
  const [compBill, setCompBill] = useState(null); // comprovante
  const [detBill, setDetBill] = useState(null); // mais detalhes
  const [q, setQ] = useState("");
  const filtro = useBolFiltro(data);

  if (data.loading) return <PageLoading label="Carregando boletos…" />;
  if (!data.dbStatus.isOnline || !data.tid) {
    return <div style={{ padding: 32 }}><PendingFeature variant="block" label="Boletos" hint="Disponível só com o banco de dados online." /></div>;
  }

  const { toPay, review, history, suppliers, pendingSup } = data.groups;
  const myUploads = data.bills;
  const tabs = data.canFinance ? [
    { id: "pay", label: "A pagar", count: toPay.length },
    { id: "review", label: "Revisar", count: review.length, tone: review.length ? "crit" : undefined },
    { id: "suppliers", label: "Fornecedores novos", count: suppliers.length, tone: suppliers.length ? "crit" : undefined },
    { id: "history", label: "Histórico", count: history.length },
  ] : [{ id: "mine", label: "Meus envios", count: myUploads.length }];
  const cur = tabs.some((t) => t.id === tab) ? tab : tabs[0].id;

  const ready = toPay.filter((b) => b.status === "ready");
  const overdue = ready.filter((b) => (_bolDays(b.due_date) ?? 0) < 0);
  const week = toPay.filter((b) => { const d = _bolDays(b.due_date); return d != null && d >= 0 && d <= 7; });
  const sum = (arr) => arr.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  // Abas e KPIs contam tudo; as listas mostram só o que casa com a busca.
  const F = (arr) => arr.filter((b) => bolMatch(b, q));
  const subLine = (b) => [b.description || b.subcategory?.name, b.invoice_number && `NF ${b.invoice_number}`].filter(Boolean).join(" · ");
  // Uma linha só, com reticências; o nome inteiro aparece ao passar o mouse e em Detalhes.
  const nome = (txt) => <span title={txt} style={{ display: "block", fontWeight: 500, color: "var(--fg-0)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{txt || "—"}</span>;
  // Qual nota e qual parcela (o lote grava "… 1/2" no fim da descrição).
  const parcela = (b) => { const m = b.description?.match(/^Boleto .* (\d+\/\d+)$/); return m && `parcela ${m[1]}`; };
  const nf = (b) => [b.invoice_number && `NF ${b.invoice_number}`, parcela(b)].filter(Boolean).join(" · ");
  const acoes = (...botoes) => <span onClick={(e) => e.stopPropagation()} style={{ display: "flex", flexWrap: "wrap", gap: 5, justifyContent: "flex-end" }}>{botoes}</span>;
  const detalhes = (b) => <button key="det" className="btn" data-size="sm" onClick={() => setDetBill(b)}>Detalhes</button>;
  const emptyMsg = (msg) => (q ? `Nada encontrado para “${q}”.` : msg);
  const payRows = F(filtro.rows);

  return (
    <div style={{ paddingBottom: 32 }}>
      <CkPageHead eyebrow="Contas a pagar" title="Boletos" actions={<>
        {data.canFinance && <BolCopyTodayButton bills={toPay} />}
        <button className="btn" data-variant="primary" onClick={() => setLoteOpen(true)}><I.Camera size={14} style={{ color: "inherit", stroke: "currentColor" }} /> Foto do boleto</button>
        <button className="btn" data-variant="primary" onClick={() => setUploadOpen(true)}><I.Plus size={14} style={{ color: "inherit", stroke: "currentColor" }} /> Upload de boleto</button>
      </>} />

      {data.canFinance && (
        <CkKpiRow items={[
          { label: "A pagar", value: _bolBRL(sum(toPay)), sub: `${toPay.length} boleto(s)` },
          { label: "Vence em 7 dias", value: _bolBRL(sum(week)), sub: `${week.length} boleto(s)`, tone: week.length ? "warn" : undefined },
          { label: "Atrasados", value: _bolBRL(sum(overdue)), sub: `${overdue.length} boleto(s)`, tone: overdue.length ? "crit" : undefined },
          { label: "Aguardando ação", value: String(review.length + pendingSup.length), sub: `${review.length} revisar · ${pendingSup.length} fornecedor novo`, tone: review.length + pendingSup.length ? "warn" : undefined },
        ]} />
      )}

      <CkTabs tabs={tabs} value={cur} onChange={setTab} style={{ marginTop: 20 }} />
      <BolBarra q={q} setQ={setQ} filtro={cur === "pay" ? { ...filtro, rows: payRows, tudo: F(filtro.tudo) } : null} />
      {cur === "pay" && <StoneBar data={data} stone={stone} style={{ margin: "16px 32px 0" }} />}
      {cur === "pay" && (
        <CkTableCard title="A pagar" right={<BolResumo rows={payRows} />} sub={stone.ready ? "Agende pela Stone ou marque o que foi feito no banco. A aprovação final do pagamento é sempre do dono, no app do banco." : "Agende no app do banco e marque aqui. A aprovação final do pagamento é sempre do dono, no banco."}
          dense cols={`76px 76px minmax(110px, 1fr) 92px 112px minmax(170px, ${stone.ready ? 430 : 300}px)`}
          head={[{ label: "Vencimento" }, { label: "Competência" }, { label: "Beneficiário" }, { label: "Valor", align: "right" }, { label: "Status" }, { label: "", align: "right" }]}
          empty={q ? `Nada encontrado para “${q}” neste filtro.` : "Nenhum boleto neste filtro."}
          rows={payRows.map((b) => ({
            key: b.id,
            cells: [
              <span className="tnum" style={{ fontWeight: 500 }}>{_bolDate(b.due_date)}</span>,
              <span className="tnum" style={{ color: "var(--fg-2)" }}>{_bolDate(b.competence_date)}</span>,
              <CkCell2 tnum main={nome(b.supplier?.name || b.beneficiary_name)} sub={nf(b)} />,
              <span className="tnum" style={{ fontWeight: 600, whiteSpace: "nowrap" }}>{_bolBRL(b.amount)}</span>,
              <CkCell2 tnum main={<BolStatusPill bill={b} />} sub={b.status === "scheduled" && b.scheduled_for ? `p/ ${_bolDate(b.scheduled_for)}` : b.status === "paid" && b.paid_at ? `em ${new Date(b.paid_at).toLocaleDateString("pt-BR")}` : null} />,
              b.status === "paid" ? acoes(
                <button key="com" className="btn" data-size="sm" onClick={() => setCompBill(b)}>{b.receipt_file_path ? "Comprovante ✓" : "Anexar comprovante"}</button>,
                detalhes(b),
              ) : acoes(
                <CkBusyButton key="cop" size="sm" onClick={() => bolCopyLine(b)} disabled={!b.digitable_line} busyLabel="…" title="Copiar linha digitável">Copiar</CkBusyButton>,
                b.status === "ready" && stone.ready && <button key="sto" className="btn" data-size="sm" onClick={() => setStoneBill(b)}>Agendar na Stone</button>,
                b.status === "scheduled"
                  && (b.payment_provider === "stone" && b.payment_external_id
                    ? <CkBusyButton key="age" size="sm" onClick={() => bolStoneCancel(data, b)} busyLabel="Cancelando…">Cancelar na Stone</CkBusyButton>
                    : <CkBusyButton key="age" size="sm" onClick={() => bolSetStatus(data, b, "ready", { reason: "Desagendado manualmente" }, "Voltou para a pagar")} busyLabel="…">Desagendar</CkBusyButton>),
                <button key="pag" className="btn" data-size="sm" data-variant="primary" onClick={() => setPayBill(b)}>Pago</button>,
                detalhes(b),
              ),
            ],
          }))} />
      )}

      {cur === "review" && (
        <CkTableCard title="Revisar" sub="Leitura incompleta, linha digitável inválida ou dado divergente. Clique para corrigir."
          dense cols={`minmax(76px, 110px) minmax(110px, 1.3fr) minmax(130px, 2fr) 92px 112px${data.isOwner ? " 36px" : ""}`}
          head={[{ label: "Enviado" }, { label: "Beneficiário" }, { label: "Motivo" }, { label: "Valor", align: "right" }, { label: "Status" }, ...(data.isOwner ? [{ label: "", align: "right" }] : [])]}
          empty={emptyMsg("Nada para revisar.")}
          rows={F(review).map((b) => ({
            key: b.id, onClick: b.status === "uploaded" ? undefined : () => setReviewBill(b),
            cells: [
              <CkCell2 tnum main={new Date(b.created_at).toLocaleDateString("pt-BR")} sub={b.uploaded_via === "agent" ? "via agente" : b.file_name} />,
              <CkCell2 main={b.beneficiary_name || "—"} sub={[b.beneficiary_cnpj && _bolCnpj(b.beneficiary_cnpj), b.invoice_number && `NF ${b.invoice_number}`].filter(Boolean).join(" · ")} />,
              <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{b.status === "uploaded" ? "Lendo o arquivo…" : (b.status_reason || b.extraction_error || "—")}</span>,
              <span className="tnum">{b.amount != null ? _bolBRL(b.amount) : "—"}</span>,
              <BolStatusPill bill={b} />,
              ...(data.isOwner ? [<BolDeleteButton bill={b} onDelete={setDelBill} />] : []),
            ],
          }))} />
      )}

      {cur === "suppliers" && (
        <div style={{ padding: "16px 32px 0", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 12.5, color: "var(--fg-2)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>
            Confira o CNPJ no boleto e no seu cadastro antes de aprovar — é a principal proteção contra boleto falso. Aprovado e classificado, os próximos boletos desse CNPJ entram direto no contas a pagar. Agentes de IA não aprovam fornecedores.
          </div>
          {suppliers.length > 0 && q && !suppliers.some((g) => g.bills.some((b) => bolMatch(b, q))) && <CkCard><span style={{ fontSize: 13, color: "var(--fg-3)" }}>{emptyMsg("")}</span></CkCard>}
          {suppliers.length === 0 && <CkCard><span style={{ fontSize: 13, color: "var(--fg-3)" }}>Nenhum fornecedor aguardando aprovação.</span></CkCard>}
          {suppliers.filter((g) => g.bills.some((b) => bolMatch(b, q))).map((g) => (
            <CkCard key={g.supplierId || g.bills[0].id} title={g.supplier?.name || g.bills[0].beneficiary_name || "Fornecedor"}
              sub={`CNPJ ${_bolCnpj(g.supplier?.cnpj || g.bills[0].beneficiary_cnpj)} · ${g.bills.length} boleto(s) · ${_bolBRL(sum(g.bills))}`}
              right={g.supplierId && <button className="btn" data-variant="primary" data-size="sm" onClick={() => setAprovar(g)}>Aprovar e classificar</button>}>
              {g.bills.map((b) => (
                <div key={b.id} className="sk-row-hover" onClick={() => setReviewBill(b)} style={{ display: "flex", gap: 12, alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--line-soft)", fontSize: 13, cursor: "pointer" }}>
                  <span className="tnum" style={{ width: 90 }}>{_bolDate(b.due_date)}</span>
                  <span className="tnum" style={{ width: 130, color: "var(--fg-3)", fontSize: 12 }}>comp. {_bolDate(b.competence_date)}</span>
                  <span style={{ flex: 1, minWidth: 0, color: "var(--fg-2)" }}>{subLine(b) || "—"}</span>
                  <span className="tnum" style={{ fontWeight: 600 }}>{_bolBRL(b.amount)}</span>
                  {data.isOwner && <BolDeleteButton bill={b} onDelete={setDelBill} />}
                </div>
              ))}
            </CkCard>
          ))}
        </div>
      )}

      {cur === "history" && (
        <CkTableCard title="Histórico" dense cols="76px 76px minmax(110px, 1fr) 92px 112px minmax(170px, 230px)"
          head={[{ label: "Vencimento" }, { label: "Competência" }, { label: "Beneficiário" }, { label: "Valor", align: "right" }, { label: "Status" }, { label: "", align: "right" }]}
          empty={emptyMsg("Nada por aqui ainda.")}
          rows={F(history).map((b) => ({
            key: b.id, onClick: () => setDetBill(b),
            cells: [
              <span className="tnum">{_bolDate(b.due_date)}</span>,
              <span className="tnum" style={{ color: "var(--fg-2)" }}>{_bolDate(b.competence_date)}</span>,
              <CkCell2 tnum main={nome(b.supplier?.name || b.beneficiary_name)} sub={nf(b)} />,
              <span className="tnum" style={{ whiteSpace: "nowrap" }}>{b.amount != null ? _bolBRL(b.amount) : "—"}</span>,
              <CkCell2 tnum main={<BolStatusPill bill={b} />} sub={b.status === "paid" && b.paid_at ? `em ${new Date(b.paid_at).toLocaleDateString("pt-BR")}` : null} />,
              acoes(
                b.status === "paid" && <button key="com" className="btn" data-size="sm" onClick={() => setCompBill(b)}>{b.receipt_file_path ? "Comprovante ✓" : "Anexar comprovante"}</button>,
                detalhes(b),
              ),
            ],
          }))} />
      )}

      {cur === "mine" && (
        <CkTableCard title="Meus envios" sub="Você vê só os boletos que enviou. O Financeiro cuida do cadastro e do pagamento."
          dense cols="minmax(76px, 110px) minmax(110px, 1.5fr) minmax(110px, 1.5fr) 92px 128px 70px"
          head={[{ label: "Enviado" }, { label: "Beneficiário" }, { label: "Situação" }, { label: "Valor", align: "right" }, { label: "Status" }, { label: "", align: "right" }]}
          empty={emptyMsg("Você ainda não enviou boletos.")}
          rows={F(myUploads).map((b) => ({
            key: b.id,
            cells: [
              <CkCell2 tnum main={new Date(b.created_at).toLocaleDateString("pt-BR")} sub={b.file_name} />,
              <CkCell2 main={b.beneficiary_name || "—"} sub={[b.due_date && `vence ${_bolDate(b.due_date)}`, b.competence_date && `comp. ${_bolDate(b.competence_date)}`, b.invoice_number && `NF ${b.invoice_number}`].filter(Boolean).join(" · ")} />,
              <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{b.status_reason || (b.status === "ready" ? "No contas a pagar" : "—")}</span>,
              <span className="tnum">{b.amount != null ? _bolBRL(b.amount) : "—"}</span>,
              <BolStatusPill bill={b} />,
              ["uploaded", "needs_review"].includes(b.status)
                ? <CkBusyButton size="sm" busyLabel="…" onClick={async () => {
                    const { error } = await dbBillDelete(b);
                    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return; }
                    await data.reload(); window.showToast?.("Envio excluído", { tone: "warn" });
                  }}>Excluir</CkBusyButton>
                : null,
            ],
          }))} />
      )}

      {loteOpen && <window.BoletoLoteModal data={data} onClose={() => setLoteOpen(false)} />}
      {uploadOpen && <BoletoUploadModal tid={data.tid} onClose={() => setUploadOpen(false)} onDone={() => data.reload()} />}
      {reviewBill && <BoletoReviewModal data={data} bill={reviewBill} onClose={() => setReviewBill(null)} />}
      {payBill && <BoletoPayModal data={data} bill={payBill} onClose={() => setPayBill(null)} />}
      {stoneBill && <StoneScheduleModal data={data} bill={stoneBill} onClose={() => setStoneBill(null)} />}
      {aprovar && <BoletoFornecedorModal data={data} grupo={aprovar} onClose={() => setAprovar(null)} />}
      {detBill && <BoletoDetalhesModal bill={detBill} onDelete={data.isOwner ? setDelBill : null} onClose={() => setDetBill(null)} />}
      {compBill && <BoletoComprovanteModal data={data} bill={compBill} onClose={() => setCompBill(null)} />}
      {delBill && <BoletoDeleteModal data={data} bill={delBill} onClose={() => setDelBill(null)} />}
    </div>
  );
}

// ---------- Modal: marcar pago / agendado ----------
// Abre em "Pago hoje"; quem só agendou no banco troca a opção. Já agendado: só resta marcar pago.
function BoletoPayModal({ data, bill, onClose }) {
  const [status, setStatus] = useState("paid");
  const [date, setDate] = useState(_bolToday());
  const escolher = (s) => { setStatus(s); setDate(s === "paid" ? _bolToday() : (bill.due_date || _bolToday())); };
  const isPaid = status === "paid";
  const [file, setFile] = useState(null);
  const fileErro = isPaid && file && bolComprovanteErro(file);
  const go = async () => {
    if (!await bolSetStatus(data, bill, status, { date }, isPaid ? "Boleto marcado como pago" : "Boleto marcado como agendado")) return;
    if (isPaid && file) {
      const { error } = await dbBillReceiptAttach(bill, file);
      if (error) window.showToast?.(`Boleto pago, mas o comprovante não subiu (${error.message}). Anexe pelo Histórico.`, { tone: "crit", ttl: 8000 });
      else await data.reload();
    }
    onClose();
  };
  return (
    <Modal title={bill.status === "scheduled" ? "Marcar como pago" : "Pago ou agendado?"} subtitle={`${bill.supplier?.name || bill.beneficiary_name || "Boleto"} · ${_bolBRL(bill.amount)}`} onClose={onClose} width={420}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={go} disabled={!date || !!fileErro} busyLabel="Salvando…">{isPaid ? "Marcar pago" : "Marcar agendado"}</CkBusyButton>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {bill.status !== "scheduled" && (
          <div role="group" aria-label="Situação do pagamento" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            {[["paid", "Pago hoje"], ["scheduled", "Agendado"]].map(([s, label]) => (
              <button key={s} type="button" className="btn" data-variant={status === s ? "primary" : undefined} aria-pressed={status === s}
                onClick={() => escolher(s)} style={{ justifyContent: "center", minHeight: 40 }}>{label}</button>
            ))}
          </div>
        )}
        <FormRow label={isPaid ? "Data do pagamento" : "Data agendada no banco"}>
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>
        {isPaid && (
          <FormRow label="Comprovante (opcional)" hint={fileErro || "PDF ou imagem, até 10 MB. Dá para anexar depois, no Histórico."}>
            <input type="file" accept={BOL_COMPROVANTE_TIPOS} onChange={(e) => setFile(e.target.files?.[0] || null)}
              style={{ fontSize: 13, color: "var(--fg-1)", maxWidth: "100%" }} />
          </FormRow>
        )}
        {!isPaid && <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>O pagamento só sai depois que o dono aprovar no app do banco.</span>}
      </div>
    </Modal>
  );
}

Object.assign(window, {
  Boletos, useBoletosData, useBolFiltro, BolBarra, BolResumo, BoletoUploadModal, BoletoReviewModal, BoletoPayModal, BoletoDeleteModal, BoletoComprovanteModal, BoletoDetalhesModal, BolComprovanteDaDespesa, BolStatusPill,
  useStoneStatus, StoneBar, StoneScheduleModal, bolStoneCancel, BOL_STONE_STATUS,
  bolCopyLine, BolCopyTodayButton, bolOpenFile, bolArquivos, bolMatch, bolSetStatus, bolApproveSupplier, BoletoFornecedorModal, bolSubmitToast,
  _bolBRL, _bolDate, _bolDays, _bolCnpj, _bolLine, BOL_STATUS,
});

// page-boletos.jsx — Boletos (contas a pagar a partir do upload).
//
// Quem tem o módulo `boletos` (ex.: estoque) envia PDF/foto ou a linha digitável
// e só enxerga os próprios envios. Quem tem Financeiro vê a fila inteira:
//   Revisar          → leitura incompleta/inválida (corrige e cadastra)
//   Fornecedores     → CNPJ novo aguardando aprovação de uma PESSOA (agente não aprova)
//   A pagar          → despesa criada no Financeiro; copiar linha, marcar agendado/pago
//   Histórico        → pagos e recusados
// Regras ficam no banco (bill_advance etc.); a leitura é a edge fn bill-extract (Haiku).
// O agendamento no banco ainda é manual: a aprovação final é sempre no app do banco.
// Compartilhado com page-mobile-boletos.jsx via window (useBoletosData, BoletoUploadModal…).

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
  return <CkPill tone={m.tone} dot>{m.label}</CkPill>;
}

// Dados da página (desktop e celular).
function useBoletosData(user) {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [tid, setTid] = useState(null);
  const [loading, setLoading] = useState(true);
  const [bills, setBills] = useState([]);
  const [subs, setSubs] = useState([]);
  const allowed = typeof getAllowedModules === "function" ? getAllowedModules(user || window.getStoredSession?.()) : [];
  const canFinance = allowed.includes("finance");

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

  return { dbStatus, tid, loading, bills, subs, canFinance, reload, groups };
}

// ---------- Ações compartilhadas ----------
async function bolCopyLine(bill) {
  try { await navigator.clipboard.writeText(bill.digitable_line || ""); window.showToast?.("Linha digitável copiada", { tone: "ok" }); }
  catch { window.showToast?.("Não foi possível copiar", { tone: "crit" }); }
}
async function bolOpenFile(bill) {
  const url = await dbBillFileUrl(bill.file_path);
  if (url) window.open(url, "_blank", "noopener"); else window.showToast?.("Arquivo indisponível", { tone: "crit" });
}
async function bolSetStatus(data, bill, status, opts, okMsg) {
  const { error } = await dbBillSetStatus(bill.id, status, opts);
  if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 5000 }); return false; }
  await data.reload();
  window.showToast?.(okMsg, { tone: "ok" });
  return true;
}
async function bolApproveSupplier(data, supplierId) {
  const { data: n, error } = await dbSupplierApprovePayment(supplierId, true);
  if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit", ttl: 5000 }); return false; }
  await data.reload();
  window.showToast?.(`Fornecedor aprovado · ${n || 0} boleto(s) cadastrado(s)`, { tone: "ok" });
  return true;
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
    <Modal title="Enviar boleto" subtitle="PDF ou foto do boleto. A leitura e o cadastro são automáticos." onClose={onClose} width={520}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={submit} disabled={!valid || tooBig} busyLabel="Enviando e lendo…">Enviar</CkBusyButton>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <FormRow label="Arquivo" hint={tooBig ? "Arquivo acima de 10 MB" : "PDF, JPG, PNG ou WEBP · no celular abre a câmera"}>
          <input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" capture="environment"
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
    beneficiary_name: bill.beneficiary_name || bill.supplier?.name || "",
    beneficiary_cnpj: bill.beneficiary_cnpj || bill.supplier?.cnpj || "",
    subcategory_id: bill.subcategory_id || "",
    description: bill.description || "",
  });
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  const save = async () => {
    const amount = f.amount.trim() ? Number(f.amount.replace(/\./g, "").replace(",", ".")) : null;
    if (f.amount.trim() && !Number.isFinite(amount)) { window.showToast?.("Valor inválido", { tone: "crit" }); return; }
    const fields = {
      digitable_line: f.digitable_line.replace(/\D/g, ""), amount: amount ?? "",
      due_date: f.due_date, competence_date: f.competence_date,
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
          {bill.file_path && (
            <div style={{ gridColumn: "1 / -1" }}>
              <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                <CkBusyButton size="sm" onClick={() => bolOpenFile(bill)} busyLabel="Abrindo…"><I.Eye size={14} /> Ver arquivo</CkBusyButton>
                <CkBusyButton size="sm" onClick={reread} busyLabel="Lendo de novo…">Ler de novo com IA</CkBusyButton>
              </span>
            </div>
          )}
          <div style={{ gridColumn: "1 / -1" }}>
            <FormRow label="Linha digitável" hint="Valor e vencimento são conferidos contra o código">
              <input className="input tnum" inputMode="numeric" value={f.digitable_line} onChange={set("digitable_line")} />
            </FormRow>
          </div>
          <FormRow label="Valor (R$)"><input className="input tnum" inputMode="decimal" value={f.amount} onChange={set("amount")} /></FormRow>
          <FormRow label="Vencimento"><input className="input" type="date" value={f.due_date} onChange={set("due_date")} /></FormRow>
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
          <FormRow label="Competência" hint="Vazio = data de emissão ou vencimento">
            <input className="input" type="date" value={f.competence_date} onChange={set("competence_date")} />
          </FormRow>
          <div style={{ gridColumn: "1 / -1" }}>
            <FormRow label="Descrição"><input className="input" value={f.description} onChange={set("description")} /></FormRow>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- Página desktop ----------
function Boletos({ user }) {
  const data = useBoletosData(user);
  const [tab, setTab] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [reviewBill, setReviewBill] = useState(null);
  const [payBill, setPayBill] = useState(null); // { bill, status }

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

  return (
    <div style={{ paddingBottom: 32 }}>
      <CkPageHead eyebrow="Contas a pagar" title="Boletos" actions={
        <button className="btn" data-variant="primary" onClick={() => setUploadOpen(true)}><I.Plus size={14} /> Enviar boleto</button>
      } />

      {data.canFinance && (
        <CkKpiRow items={[
          { label: "A pagar", value: _bolBRL(sum(toPay)), sub: `${toPay.length} boleto(s)` },
          { label: "Vence em 7 dias", value: _bolBRL(sum(week)), sub: `${week.length} boleto(s)`, tone: week.length ? "warn" : undefined },
          { label: "Atrasados", value: _bolBRL(sum(overdue)), sub: `${overdue.length} boleto(s)`, tone: overdue.length ? "crit" : undefined },
          { label: "Aguardando ação", value: String(review.length + pendingSup.length), sub: `${review.length} revisar · ${pendingSup.length} fornecedor novo`, tone: review.length + pendingSup.length ? "warn" : undefined },
        ]} />
      )}

      <CkTabs tabs={tabs} value={cur} onChange={setTab} style={{ marginTop: 20 }} />

      {cur === "pay" && (
        <CkTableCard title="A pagar" sub="Agende no app do banco e marque aqui. A aprovação final do pagamento é sempre do dono, no banco."
          cols="110px minmax(200px, 1.4fr) minmax(260px, 1.6fr) 120px 130px 230px" minWidth={1080}
          head={[{ label: "Vencimento" }, { label: "Beneficiário" }, { label: "Linha digitável" }, { label: "Valor", align: "right" }, { label: "Status" }, { label: "", align: "right" }]}
          empty="Nenhum boleto a pagar."
          rows={toPay.map((b) => ({
            key: b.id,
            cells: [
              <CkCell2 tnum main={_bolDate(b.due_date)} sub={b.status === "scheduled" && b.scheduled_for ? `agendado p/ ${_bolDate(b.scheduled_for)}` : null} />,
              <CkCell2 main={b.supplier?.name || b.beneficiary_name || "—"} sub={b.description || b.subcategory?.name} />,
              <span className="tnum" style={{ fontSize: 12, color: "var(--fg-2)", wordBreak: "break-all" }}>{_bolLine(b.digitable_line)}</span>,
              <span className="tnum" style={{ fontWeight: 600 }}>{_bolBRL(b.amount)}</span>,
              <BolStatusPill bill={b} />,
              <span style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }}>
                <CkBusyButton size="sm" onClick={() => bolCopyLine(b)} busyLabel="…" title="Copiar linha digitável">Copiar</CkBusyButton>
                {b.status === "ready"
                  ? <button className="btn" data-size="sm" onClick={() => setPayBill({ bill: b, status: "scheduled" })}>Agendado</button>
                  : <CkBusyButton size="sm" onClick={() => bolSetStatus(data, b, "ready", { reason: "Desagendado manualmente" }, "Voltou para a pagar")} busyLabel="…">Desagendar</CkBusyButton>}
                <button className="btn" data-size="sm" data-variant="primary" onClick={() => setPayBill({ bill: b, status: "paid" })}>Pago</button>
              </span>,
            ],
          }))} />
      )}

      {cur === "review" && (
        <CkTableCard title="Revisar" sub="Leitura incompleta, linha digitável inválida ou dado divergente. Clique para corrigir."
          cols="130px minmax(200px, 1.3fr) minmax(260px, 2fr) 120px 110px" minWidth={900}
          head={[{ label: "Enviado" }, { label: "Beneficiário" }, { label: "Motivo" }, { label: "Valor", align: "right" }, { label: "Status" }]}
          empty="Nada para revisar."
          rows={review.map((b) => ({
            key: b.id, onClick: b.status === "uploaded" ? undefined : () => setReviewBill(b),
            cells: [
              <CkCell2 tnum main={new Date(b.created_at).toLocaleDateString("pt-BR")} sub={b.uploaded_via === "agent" ? "via agente" : b.file_name} />,
              <CkCell2 main={b.beneficiary_name || "—"} sub={b.beneficiary_cnpj ? _bolCnpj(b.beneficiary_cnpj) : null} />,
              <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{b.status === "uploaded" ? "Lendo o arquivo…" : (b.status_reason || b.extraction_error || "—")}</span>,
              <span className="tnum">{b.amount != null ? _bolBRL(b.amount) : "—"}</span>,
              <BolStatusPill bill={b} />,
            ],
          }))} />
      )}

      {cur === "suppliers" && (
        <div style={{ padding: "16px 32px 0", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 12.5, color: "var(--fg-2)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>
            Confira o CNPJ no boleto e no seu cadastro antes de aprovar — é a principal proteção contra boleto falso. Aprovado, os próximos boletos desse CNPJ entram direto no contas a pagar. Agentes de IA não aprovam fornecedores.
          </div>
          {suppliers.length === 0 && <CkCard><span style={{ fontSize: 13, color: "var(--fg-3)" }}>Nenhum fornecedor aguardando aprovação.</span></CkCard>}
          {suppliers.map((g) => (
            <CkCard key={g.supplierId || g.bills[0].id} title={g.supplier?.name || g.bills[0].beneficiary_name || "Fornecedor"}
              sub={`CNPJ ${_bolCnpj(g.supplier?.cnpj || g.bills[0].beneficiary_cnpj)} · ${g.bills.length} boleto(s) · ${_bolBRL(sum(g.bills))}`}
              right={g.supplierId && <CkBusyButton variant="primary" size="sm" busyLabel="Aprovando…" onClick={() => bolApproveSupplier(data, g.supplierId)}>Aprovar fornecedor</CkBusyButton>}>
              {g.bills.map((b) => (
                <div key={b.id} className="sk-row-hover" onClick={() => setReviewBill(b)} style={{ display: "flex", gap: 12, alignItems: "center", padding: "8px 0", borderTop: "1px solid var(--line-soft)", fontSize: 13, cursor: "pointer" }}>
                  <span className="tnum" style={{ width: 90 }}>{_bolDate(b.due_date)}</span>
                  <span style={{ flex: 1, minWidth: 0, color: "var(--fg-2)" }}>{b.description || b.subcategory?.name || "—"}</span>
                  <span className="tnum" style={{ fontWeight: 600 }}>{_bolBRL(b.amount)}</span>
                </div>
              ))}
            </CkCard>
          ))}
        </div>
      )}

      {cur === "history" && (
        <CkTableCard title="Histórico" cols="110px minmax(200px, 1.5fr) minmax(200px, 1.5fr) 120px 110px" minWidth={800}
          head={[{ label: "Vencimento" }, { label: "Beneficiário" }, { label: "Detalhe" }, { label: "Valor", align: "right" }, { label: "Status" }]}
          empty="Nada por aqui ainda."
          rows={history.map((b) => ({
            key: b.id, onClick: b.file_path ? () => bolOpenFile(b) : undefined,
            cells: [
              <span className="tnum">{_bolDate(b.due_date)}</span>,
              <CkCell2 main={b.supplier?.name || b.beneficiary_name || "—"} sub={b.description} />,
              <span style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{b.status === "paid" ? `Pago em ${b.paid_at ? new Date(b.paid_at).toLocaleDateString("pt-BR") : "—"}` : (b.status_reason || "—")}</span>,
              <span className="tnum">{b.amount != null ? _bolBRL(b.amount) : "—"}</span>,
              <BolStatusPill bill={b} />,
            ],
          }))} />
      )}

      {cur === "mine" && (
        <CkTableCard title="Meus envios" sub="Você vê só os boletos que enviou. O Financeiro cuida do cadastro e do pagamento."
          cols="130px minmax(200px, 1.5fr) minmax(200px, 1.5fr) 120px 140px 90px" minWidth={900}
          head={[{ label: "Enviado" }, { label: "Beneficiário" }, { label: "Situação" }, { label: "Valor", align: "right" }, { label: "Status" }, { label: "", align: "right" }]}
          empty="Você ainda não enviou boletos."
          rows={myUploads.map((b) => ({
            key: b.id,
            cells: [
              <CkCell2 tnum main={new Date(b.created_at).toLocaleDateString("pt-BR")} sub={b.file_name} />,
              <CkCell2 main={b.beneficiary_name || "—"} sub={b.due_date ? `vence ${_bolDate(b.due_date)}` : null} />,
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

      {uploadOpen && <BoletoUploadModal tid={data.tid} onClose={() => setUploadOpen(false)} onDone={() => data.reload()} />}
      {reviewBill && <BoletoReviewModal data={data} bill={reviewBill} onClose={() => setReviewBill(null)} />}
      {payBill && <BoletoPayModal data={data} bill={payBill.bill} status={payBill.status} onClose={() => setPayBill(null)} />}
    </div>
  );
}

// ---------- Modal: marcar agendado / pago ----------
function BoletoPayModal({ data, bill, status, onClose }) {
  const [date, setDate] = useState(status === "paid" ? _bolToday() : (bill.due_date || _bolToday()));
  const isPaid = status === "paid";
  const go = async () => {
    if (await bolSetStatus(data, bill, status, { date }, isPaid ? "Boleto marcado como pago" : "Boleto marcado como agendado")) onClose();
  };
  return (
    <Modal title={isPaid ? "Marcar como pago" : "Marcar como agendado"} subtitle={`${bill.supplier?.name || bill.beneficiary_name || "Boleto"} · ${_bolBRL(bill.amount)}`} onClose={onClose} width={420}
      footer={<>
        <button className="btn" onClick={onClose}>Cancelar</button>
        <CkBusyButton variant="primary" onClick={go} disabled={!date} busyLabel="Salvando…">{isPaid ? "Marcar pago" : "Marcar agendado"}</CkBusyButton>
      </>}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <FormRow label={isPaid ? "Data do pagamento" : "Data agendada no banco"}>
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>
        {!isPaid && <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>O pagamento só sai depois que o dono aprovar no app do banco.</span>}
      </div>
    </Modal>
  );
}

Object.assign(window, {
  Boletos, useBoletosData, BoletoUploadModal, BoletoReviewModal, BoletoPayModal, BolStatusPill,
  bolCopyLine, bolOpenFile, bolSetStatus, bolApproveSupplier, bolSubmitToast,
  _bolBRL, _bolDate, _bolDays, _bolCnpj, _bolLine, BOL_STATUS,
});

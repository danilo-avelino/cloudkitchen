// page-mobile-boletos.jsx — Boletos no celular (≤480px).
// Mesmo fluxo do desktop (page-boletos.jsx): quem não é do Financeiro vê só
// "Meus envios" + botão de enviar (câmera); o Financeiro tem A pagar / Revisar /
// Fornecedores / Histórico. Hook e modais vêm do desktop via window.

function MobileBoletos({ user }) {
  const data = window.useBoletosData(user);
  const stone = window.useStoneStatus(data);
  const [view, setView] = useState(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [loteOpen, setLoteOpen] = useState(false);
  const [reviewBill, setReviewBill] = useState(null);
  const [payBill, setPayBill] = useState(null);
  const [stoneBill, setStoneBill] = useState(null);
  const [delBill, setDelBill] = useState(null);
  const [aprovar, setAprovar] = useState(null);
  const [detBill, setDetBill] = useState(null); // mais detalhes
  const [compBill, setCompBill] = useState(null); // comprovante
  const [q, setQ] = useState("");
  const filtro = window.useBolFiltro(data);

  if (data.loading) return <PageLoading label="Carregando boletos…" variant="cards" />;
  if (!data.dbStatus.isOnline || !data.tid) {
    return <MobilePage><div style={{ padding: 24 }}><div style={{ fontSize: 12.5, color: "var(--warn)", padding: "12px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 8 }}>Boletos só ficam disponíveis com o banco de dados online.</div></div></MobilePage>;
  }

  const { BolStatusPill, BoletoUploadModal, BoletoReviewModal, BoletoPayModal, BoletoDeleteModal, BolCopyTodayButton, BolBarra, BolResumo, StoneBar, StoneScheduleModal, _bolBRL, _bolDate, _bolDays, _bolCnpj } = window;
  const { toPay, review, history, suppliers, pendingSup } = data.groups;
  const tabs = data.canFinance ? [
    { id: "pay", label: "A pagar", count: toPay.length },
    { id: "review", label: "Revisar", count: review.length },
    { id: "suppliers", label: "Fornecedores", count: suppliers.length },
    { id: "history", label: "Histórico" },
  ] : [{ id: "mine", label: "Meus envios", count: data.bills.length }];
  const cur = tabs.some((t) => t.id === view) ? view : tabs[0].id;
  const sum = (arr) => arr.reduce((s, b) => s + (Number(b.amount) || 0), 0);
  const overdue = toPay.filter((b) => b.status === "ready" && (_bolDays(b.due_date) ?? 0) < 0);
  const name = (b) => b.supplier?.name || b.beneficiary_name || "Boleto";
  const F = (arr) => arr.filter((b) => window.bolMatch(b, q));
  const meta = (b) => [b.competence_date && `comp. ${_bolDate(b.competence_date)}`, b.invoice_number && `NF ${b.invoice_number}`].filter(Boolean).join(" · ");
  const join = (...xs) => xs.filter(Boolean).join(" · ");
  // Lixeira na linha, só para o dono; a confirmação abre no modal.
  const excluir = (b) => (data.isOwner ? [{ label: <span role="img" aria-label="Excluir boleto" style={{ display: "inline-flex" }}><I.Trash size={17} /></span>, onClick: () => setDelBill(b) }] : []);
  const detalhes = (b) => ({ label: "Detalhes", onClick: () => setDetBill(b) }); // ver boleto, nota, linha digitável, excluir…
  const emptyMsg = (msg) => (q ? `Nada encontrado para “${q}”.` : msg);
  const payRows = F(filtro.rows);

  return (
    <MobilePage>
      <SegTabs value={cur} onChange={setView} options={tabs} />
      <MobileScroll>
        <BolBarra mobile q={q} setQ={setQ} filtro={cur === "pay" ? { ...filtro, rows: payRows, tudo: F(filtro.tudo) } : null} />
        {cur === "pay" && (
          <>
            <CkMKpis items={[
              { label: "A pagar", value: _bolBRL(sum(toPay)), sub: `${toPay.length} boleto(s)` },
              { label: "Atrasados", value: _bolBRL(sum(overdue)), sub: `${overdue.length} · ${review.length + pendingSup.length} aguardando`, tone: overdue.length ? "crit" : undefined },
            ]} />
            <div style={{ margin: "12px 14px 0", display: "grid" }}><BolCopyTodayButton bills={toPay} /></div>
            <StoneBar data={data} stone={stone} style={{ margin: "12px 14px 0" }} />
            <CkMTitle>{stone.ready ? "Agende pela Stone ou marque o que fez no banco" : "Agende no app do banco e marque aqui"}</CkMTitle>
            <div style={{ padding: "0 16px 10px" }}><BolResumo rows={payRows} /></div>
            <CkMList empty={q ? `Nada encontrado para “${q}” neste filtro.` : "Nenhum boleto neste filtro."} rows={payRows.map((b) => ({
              key: b.id, title: name(b),
              sub: join(`vence ${_bolDate(b.due_date)}`, meta(b), b.description, b.status === "ready" && b.payment_error && `Stone: ${b.payment_error}`),
              value: _bolBRL(b.amount), valueSub: <BolStatusPill bill={b} />,
              actions: b.status === "paid" ? [
                { label: b.receipt_file_path ? "Comprovante ✓" : "Anexar comprovante", onClick: () => setCompBill(b) },
                detalhes(b),
              ] : [
                { label: "Copiar", onClick: () => window.bolCopyLine(b), busyLabel: "…" },
                b.status === "ready" && stone.ready && { label: "Agendar na Stone", onClick: () => setStoneBill(b) },
                b.status === "scheduled"
                  && (b.payment_provider === "stone" && b.payment_external_id
                    ? { label: "Cancelar na Stone", busyLabel: "Cancelando…", onClick: () => window.bolStoneCancel(data, b) }
                    : { label: "Desagendar", busyLabel: "…", onClick: () => window.bolSetStatus(data, b, "ready", { reason: "Desagendado manualmente" }, "Voltou para a pagar") }),
                { label: "Pago", primary: true, onClick: () => setPayBill(b) },
                detalhes(b),
              ].filter(Boolean),
            }))} />
          </>
        )}

        {cur === "review" && (
          <>
            <CkMTitle>Toque para corrigir e cadastrar</CkMTitle>
            <CkMList empty={emptyMsg("Nada para revisar.")} rows={F(review).map((b) => ({
              key: b.id, title: join(b.beneficiary_name || b.file_name || "Boleto", b.invoice_number && `NF ${b.invoice_number}`),
              sub: b.status === "uploaded" ? "Lendo o arquivo…" : (b.status_reason || b.extraction_error || "—"),
              value: b.amount != null ? _bolBRL(b.amount) : null, valueSub: <BolStatusPill bill={b} />,
              onClick: b.status === "uploaded" ? undefined : () => setReviewBill(b),
              actions: data.isOwner ? [...(b.status === "uploaded" ? [] : [{ label: "Corrigir", onClick: () => setReviewBill(b) }]), ...excluir(b)] : [],
            }))} />
          </>
        )}

        {cur === "suppliers" && (
          <>
            <div style={{ margin: "12px 14px 0", fontSize: 12.5, color: "var(--fg-2)", padding: "10px 12px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10 }}>
              Confira o CNPJ no boleto antes de aprovar. Aprovado e classificado, os próximos boletos dele entram direto no contas a pagar. Agentes de IA não aprovam.
            </div>
            <CkMTitle>Fornecedores novos</CkMTitle>
            <CkMList empty={emptyMsg("Nenhum fornecedor aguardando.")} rows={suppliers.filter((g) => g.bills.some((b) => window.bolMatch(b, q))).map((g) => ({
              key: g.supplierId || g.bills[0].id,
              title: g.supplier?.name || g.bills[0].beneficiary_name || "Fornecedor",
              sub: `CNPJ ${_bolCnpj(g.supplier?.cnpj || g.bills[0].beneficiary_cnpj)} · ${g.bills.length} boleto(s)`,
              value: _bolBRL(sum(g.bills)),
              actions: g.supplierId ? [{ label: "Aprovar e classificar", primary: true, onClick: () => setAprovar(g) }] : [],
            }))} />
            {data.isOwner && pendingSup.length > 0 && <>
              <CkMTitle>Boletos esperando a aprovação</CkMTitle>
              <CkMList empty={emptyMsg("")} rows={F(pendingSup).map((b) => ({
                key: b.id, title: name(b), sub: join(`vence ${_bolDate(b.due_date)}`, meta(b)), value: _bolBRL(b.amount), actions: excluir(b),
              }))} />
            </>}
          </>
        )}

        {cur === "history" && (
          <CkMList style={{ marginTop: 12 }} empty={emptyMsg("Nada por aqui ainda.")} rows={F(history).map((b) => ({
            key: b.id, title: name(b),
            sub: join(b.status === "paid" ? `Pago em ${b.paid_at ? new Date(b.paid_at).toLocaleDateString("pt-BR") : "—"}` : (b.status_reason || "Recusado"), meta(b)),
            value: b.amount != null ? _bolBRL(b.amount) : null, valueSub: <BolStatusPill bill={b} />,
            onClick: () => setDetBill(b),
            actions: [
              ...(b.status === "paid" ? [{ label: b.receipt_file_path ? "Comprovante ✓" : "Anexar comprovante", onClick: () => setCompBill(b) }] : []),
              detalhes(b),
            ],
          }))} />
        )}

        {cur === "mine" && (
          <>
            <CkMTitle>Você vê só os boletos que enviou</CkMTitle>
            <CkMList empty={emptyMsg("Você ainda não enviou boletos.")} rows={F(data.bills).map((b) => ({
              key: b.id, title: b.beneficiary_name || b.file_name || "Boleto",
              sub: b.status_reason || join(b.due_date ? `vence ${_bolDate(b.due_date)}` : new Date(b.created_at).toLocaleDateString("pt-BR"), meta(b)),
              value: b.amount != null ? _bolBRL(b.amount) : null, valueSub: <BolStatusPill bill={b} />,
              actions: ["uploaded", "needs_review"].includes(b.status) ? [{
                label: "Excluir", busyLabel: "Excluindo…", onClick: async () => {
                  const { error } = await dbBillDelete(b);
                  if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return; }
                  await data.reload(); window.showToast?.("Envio excluído", { tone: "warn" });
                },
              }] : [],
            }))} />
          </>
        )}
        <div style={{ height: 16 }} />
      </MobileScroll>

      <MobileBottomBar>
        <MPrimaryButton onClick={() => setLoteOpen(true)}><I.Camera size={18} style={{ color: "inherit", stroke: "currentColor" }} /> Foto do boleto</MPrimaryButton>
        <div style={{ height: 8 }} />
        <MPrimaryButton onClick={() => setUploadOpen(true)}><I.Plus size={18} style={{ color: "inherit", stroke: "currentColor" }} /> Upload de boleto</MPrimaryButton>
      </MobileBottomBar>

      {loteOpen && <window.BoletoLoteModal data={data} mobile onClose={() => setLoteOpen(false)} />}
      {uploadOpen && <BoletoUploadModal tid={data.tid} onClose={() => setUploadOpen(false)} onDone={() => data.reload()} />}
      {reviewBill && <BoletoReviewModal data={data} bill={reviewBill} onClose={() => setReviewBill(null)} />}
      {payBill && <BoletoPayModal data={data} bill={payBill} onClose={() => setPayBill(null)} />}
      {stoneBill && <StoneScheduleModal data={data} bill={stoneBill} onClose={() => setStoneBill(null)} />}
      {aprovar && <window.BoletoFornecedorModal data={data} grupo={aprovar} onClose={() => setAprovar(null)} />}
      {detBill && <window.BoletoDetalhesModal bill={detBill} onDelete={data.isOwner ? setDelBill : null} onClose={() => setDetBill(null)} />}
      {compBill && <window.BoletoComprovanteModal data={data} bill={compBill} onClose={() => setCompBill(null)} />}
      {delBill && <BoletoDeleteModal data={data} bill={delBill} onClose={() => setDelBill(null)} />}
    </MobilePage>
  );
}

window.MobileBoletos = MobileBoletos;

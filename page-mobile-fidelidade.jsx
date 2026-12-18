// page-mobile-fidelidade.jsx — Cartão Fidelidade no celular (≤480px).
// Mesmo fluxo do desktop (page-fidelidade.jsx); hook e resgate vêm de lá via window.

function MobileFidelidade() {
  const data = window.useLoyaltyData();
  const [view, setView] = useState("redeem");
  const [q, setQ] = useState("");
  const [del, setDel] = useState(null);

  if (data.loading) return <PageLoading label="Carregando cartão fidelidade…" variant="cards" />;
  if (!data.program) {
    return <MobilePage><div style={{ padding: 16 }}><PendingFeature variant="block" label="Cartão Fidelidade" hint="Disponível só nas unidades com programa ativo e com o banco de dados online." /></div></MobilePage>;
  }

  const { LoyaltyRedeem, LoyaltyTagNotice, LoyaltyDeleteDialog, _loyDate, _loyDateTime, _loyPhone } = window;
  const required = data.program.visits_required;
  const tabs = [
    { id: "redeem", label: "Resgatar" },
    { id: "customers", label: "Clientes", count: data.customers.length },
    { id: "history", label: "Resgates", count: data.history.length },
    data.isAdmin && { id: "tags", label: "Plaquinhas" },
  ].filter(Boolean);

  return (
    <MobilePage>
      <SegTabs value={view} onChange={setView} options={tabs} />
      <MobileScroll>
        {view === "redeem" && (
          <>
            <div style={{ padding: "12px 14px 0" }}><LoyaltyRedeem data={data} /></div>
            <CkMKpis items={[
              { label: "Clientes", value: String(data.customers.length) },
              { label: "Visitas em 30 dias", value: String(data.visits30) },
              { label: "Prêmios em aberto", value: String(data.open.length) },
              { label: "Resgates no mês", value: String(data.redeemedMonth) },
            ]} />
          </>
        )}

        {view === "customers" && (
          <>
            <CkMSearch value={q} onChange={setQ} placeholder="Buscar nome ou telefone" />
            <CkMList style={{ marginTop: 12 }} empty={q ? `Nada encontrado para “${q}”.` : "Nenhum cliente cadastrado ainda."}
              rows={data.customers.filter((c) => window.loyMatch(c, q)).map((c) => ({
                key: c.id, title: c.name,
                sub: `${_loyPhone(c.phone)} · ${c.last_point_at ? _loyDateTime(c.last_point_at) : "sem visitas"}`,
                value: data.openByCustomer.has(c.id) ? null : `${c.points}/${required}`,
                valueSub: data.openByCustomer.has(c.id) ? <CkPill tone="accent" dot>Prêmio</CkPill> : null,
                actions: data.isAdmin ? [{ label: "Excluir", onClick: () => setDel(c) }] : [],
              }))} />
          </>
        )}

        {view === "history" && (
          <CkMList style={{ marginTop: 12 }} empty="Nenhum prêmio resgatado ainda." rows={data.history.map((r) => ({
            key: r.id, title: data.byId[r.customer_id]?.name || "—",
            sub: r.status === "redeemed"
              ? [_loyDateTime(r.redeemed_at), data.staff[r.redeemed_by] && `por ${data.staff[r.redeemed_by]}`].filter(Boolean).join(" · ")
              : `Venceu em ${_loyDate(r.expires_at)}`,
            valueSub: window.loyRewardPill(r),
          }))} />
        )}

        {view === "tags" && data.isAdmin && (
          <>
            <LoyaltyTagNotice data={data} style={{ margin: "12px 14px 0" }} />
            <CkMList style={{ marginTop: 12 }} rows={data.tags.map((t) => ({
              key: t.id, title: t.label, sub: t.mode === "open" ? "link fixo, só para teste" : "assinada (NTAG 424 DNA)",
              valueSub: <CkPill tone={t.active ? "ok" : "neutral"} dot>{t.active ? "Ativa" : "Desativada"}</CkPill>,
              actions: [
                { label: "Copiar link", onClick: () => window.loyCopyLink(t) },
                { label: t.active ? "Desativar" : "Ativar", onClick: () => window.loyToggleTag(data, t) },
              ],
            }))} />
          </>
        )}
        <div style={{ height: 16 }} />
      </MobileScroll>

      {del && <LoyaltyDeleteDialog data={data} customer={del} onClose={() => setDel(null)} />}
    </MobilePage>
  );
}

window.MobileFidelidade = MobileFidelidade;

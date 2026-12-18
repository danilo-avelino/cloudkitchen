// page-fidelidade.jsx — Cartão Fidelidade (id 'loyalty', slug #/cartao-fidelidade).
//
//   Resgatar    → o caixa digita o código do prêmio (ex.: K7M4) ou o telefone,
//                 confere o nome do cliente e dá baixa.
//   Clientes    → cadastro, pontos e última visita.
//   Resgates    → prêmios usados e vencidos.
//   Plaquinhas  → links das tags NFC (só dono/admin).
// O cliente usa public/fidelidade.html. Regras no banco; escrita pela edge fn `loyalty`.
// Compartilhado com page-mobile-fidelidade.jsx via window.

const _loyDate = (iso) => (iso ? new Date(iso).toLocaleDateString("pt-BR") : "—");
const _loyDateTime = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const _loyPhone = (p) => String(p || "").replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");
const loyTagLink = (tag) => `${window.location.origin}${import.meta.env.BASE_URL}fidelidade.html?t=${tag.id}`;

function useLoyaltyData() {
  const dbStatus = (typeof useDbStatus === "function") ? useDbStatus() : { isOnline: false, state: "offline" };
  const [loading, setLoading] = useState(true);
  const [tid, setTid] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false); // dono/admin: plaquinhas e exclusão (espelha a RLS)
  const [d, setD] = useState({ program: null, customers: [], rewards: [], tags: [], visits30: 0, staff: {} });

  const reload = async (t = tid) => {
    if (!t) return;
    const { data, error } = await dbLoyaltyLoad(t);
    if (error) { window.showToast?.(`Erro ao carregar o cartão fidelidade: ${error.message}`, { tone: "crit" }); return; }
    setD(data);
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
      setIsAdmin(["owner", "admin"].includes(ctx?.member?.role));
      await reload(t);
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [dbStatus.state, dbStatus.isOnline]);

  const view = useMemo(() => {
    const byId = Object.fromEntries(d.customers.map((c) => [c.id, c]));
    const now = new Date().toISOString();
    const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
    const open = d.rewards.filter((r) => r.status === "available" && r.expires_at > now);
    return {
      byId, open,
      openByCustomer: new Set(open.map((r) => r.customer_id)),
      // Vencimento só é gravado na próxima visita do cliente; aqui já aparece como vencido.
      history: d.rewards.filter((r) => !open.includes(r)),
      redeemedMonth: d.rewards.filter((r) => r.status === "redeemed" && new Date(r.redeemed_at) >= month).length,
    };
  }, [d]);

  return { ...d, ...view, loading, tid, isAdmin, dbStatus, reload };
}

const loyMatch = (c, q) => {
  const s = q.trim().toLowerCase(), digits = s.replace(/\D/g, "");
  return !s || c.name.toLowerCase().includes(s) || (digits.length >= 3 && c.phone.includes(digits));
};

const LOY_LOOKUP = {
  ok:        { tone: "ok",   label: "Pode usar" },
  not_yet:   { tone: "warn", label: "Ainda não vale" },
  redeemed:  { tone: "crit", label: "Prêmio já utilizado" },
  expired:   { tone: "crit", label: "Prêmio vencido" },
  no_reward: { tone: "warn", label: "Sem prêmio para usar" },
};

// Resgate no caixa (desktop e celular).
function LoyaltyRedeem({ data }) {
  const [mode, setMode] = useState("code"); // code | phone
  const [value, setValue] = useState("");
  const [res, setRes] = useState(null);
  const [err, setErr] = useState(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const reset = () => { setRes(null); setErr(null); setChecked(false); setValue(""); };
  const ready = mode === "code" ? value.length === 4 : value.replace(/\D/g, "").length >= 10;

  const lookup = async () => {
    if (busy || !ready) return;
    setBusy(true); setErr(null); setRes(null); setChecked(false);
    try {
      const { data: out, error } = await dbLoyaltyCall("lookup", { programId: data.program.id, [mode]: value });
      if (error) { setErr(error.message); return; }
      if (out.status === "locked") { setErr("Muitas tentativas erradas. Aguarde 10 minutos para tentar de novo."); return; }
      if (out.status === "not_found") { setErr(mode === "code" ? "Código não encontrado. Confira com o cliente ou busque pelo telefone." : "Nenhum cliente com esse telefone."); return; }
      setRes(out);
    } finally { setBusy(false); }
  };

  const redeem = async () => {
    const { data: out, error } = await dbLoyaltyCall("redeem", { programId: data.program.id, rewardId: res.reward.id });
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return; }
    if (out.status !== "redeemed") { setRes(null); setErr("Este prêmio não está mais disponível. Busque de novo para ver a situação."); return; }
    window.showToast?.(`Resgate confirmado · ${res.customer.name}`, { tone: "ok" });
    reset();
    await data.reload();
  };

  const st = res && LOY_LOOKUP[res.status];
  const detail = res && {
    ok: `Vale até ${_loyDate(res.reward?.expires_at)}.`,
    not_yet: `Vale a partir de ${_loyDateTime(res.reward?.usable_from)}.`,
    redeemed: `Usado em ${_loyDateTime(res.reward?.redeemed_at)}.`,
    expired: `Venceu em ${_loyDate(res.reward?.expires_at)}.`,
    no_reward: `Cartão com ${res.customer.points} de ${res.required} visitas.`,
  }[res.status];

  return (
    <CkCard title="Resgatar prêmio" sub="Digite o código que o cliente mostrar, ou busque pelo telefone.">
      <CkSeg full ariaLabel="Buscar por" value={mode} onChange={(m) => { setMode(m); reset(); }}
        options={[{ id: "code", label: "Código" }, { id: "phone", label: "Telefone" }]} />
      <form onSubmit={(e) => { e.preventDefault(); lookup(); }} style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <input className="input" autoFocus autoComplete="off" aria-label={mode === "code" ? "Código do prêmio" : "Telefone do cliente"}
          value={value} placeholder={mode === "code" ? "K7M4" : "(85) 99999-9999"} inputMode={mode === "code" ? "text" : "tel"}
          onChange={(e) => { setRes(null); setErr(null); setValue(mode === "code" ? e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) : e.target.value.slice(0, 20)); }}
          style={{ flex: 1, minWidth: 0, height: 52, fontSize: mode === "code" ? 24 : 18, fontWeight: 600, letterSpacing: mode === "code" ? "0.16em" : 0 }} />
        <button type="submit" className="btn" data-variant="primary" disabled={busy || !ready} aria-busy={busy} style={{ height: 52, padding: "0 20px" }}>
          {busy ? "Carregando…" : "Buscar"}
        </button>
      </form>

      {err && <div role="alert" style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, fontSize: 13.5, color: "var(--crit)", background: "var(--crit-soft)" }}>{err}</div>}

      {res && (
        <div style={{ marginTop: 16, paddingTop: 16, borderTop: "1px solid var(--line)", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--fg-0)", overflowWrap: "anywhere" }}>{res.customer.name}</div>
              <div className="tnum" style={{ fontSize: 13, color: "var(--fg-3)" }}>{_loyPhone(res.customer.phone)}</div>
            </div>
            <CkPill tone={st.tone} dot>{st.label}</CkPill>
          </div>
          <div style={{ fontSize: 14, color: "var(--fg-1)" }}>{res.reward && <strong>{res.reward.label}. </strong>}{detail}</div>
          {res.status === "ok" && (
            <>
              <label style={{ display: "flex", alignItems: "center", gap: 10, minHeight: 44, fontSize: 14, cursor: "pointer", color: "var(--fg-0)" }}>
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} style={{ width: 20, height: 20 }} />
                Conferi o nome com o cliente e lancei o desconto
              </label>
              <CkBusyButton variant="primary" disabled={!checked} onClick={redeem} busyLabel="Carregando…" style={{ height: 48, justifyContent: "center", fontSize: 15 }}>Confirmar resgate</CkBusyButton>
            </>
          )}
        </div>
      )}
    </CkCard>
  );
}

async function loyCopyLink(tag) {
  try { await navigator.clipboard.writeText(loyTagLink(tag)); window.showToast?.("Link copiado", { tone: "ok" }); }
  catch { window.showToast?.("Não foi possível copiar o link", { tone: "warn" }); }
}

async function loyToggleTag(data, tag) {
  const { error } = await dbLoyaltySetTagActive(tag.id, !tag.active);
  if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return; }
  await data.reload();
  window.showToast?.(tag.active ? "Plaquinha desativada" : "Plaquinha ativada", { tone: "ok" });
}

function LoyaltyTagNotice({ data, style }) {
  if (!data.tags.some((t) => t.mode === "open" && t.active)) return null;
  return (
    <div style={{ fontSize: 13, color: "var(--fg-1)", padding: "10px 14px", background: "var(--warn-soft)", border: "1px solid var(--warn-line)", borderRadius: 10, ...style }}>
      Há uma plaquinha de teste ativa. O link dela é fixo e pode ser reaberto de casa. Desative antes de abrir o cartão para os clientes.
    </div>
  );
}

function LoyaltyDeleteDialog({ data, customer, onClose }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    const { error } = await dbLoyaltyDeleteCustomer(customer.id);
    setBusy(false);
    if (error) { window.showToast?.(`Erro: ${error.message}`, { tone: "crit" }); return; }
    onClose();
    await data.reload();
    window.showToast?.("Cliente excluído", { tone: "warn" });
  };
  return <ConfirmDialog open title="Excluir cliente" busy={busy} confirmLabel={busy ? "Carregando…" : "Excluir"}
    message={`Excluir ${customer.name}? Os pontos, visitas e prêmios também são apagados. Não dá para desfazer.`}
    onConfirm={go} onCancel={onClose} />;
}

function loyRewardPill(r) {
  return r.status === "redeemed" ? <CkPill tone="ok" dot>Resgatado</CkPill> : <CkPill tone="neutral" dot>Vencido</CkPill>;
}

function Fidelidade() {
  const data = useLoyaltyData();
  const [tab, setTab] = useState("redeem");
  const [q, setQ] = useState("");
  const [del, setDel] = useState(null);

  if (data.loading) return <PageLoading label="Carregando cartão fidelidade…" />;
  if (!data.program) {
    return <div style={{ padding: 32 }}><PendingFeature variant="block" label="Cartão Fidelidade" hint="Disponível só nas unidades com programa ativo e com o banco de dados online." /></div>;
  }

  const tabs = [
    { id: "redeem", label: "Resgatar" },
    { id: "customers", label: "Clientes", count: data.customers.length },
    { id: "history", label: "Resgates", count: data.history.length },
    data.isAdmin && { id: "tags", label: "Plaquinhas", count: data.tags.length },
  ].filter(Boolean);
  const customers = data.customers.filter((c) => loyMatch(c, q));

  return (
    <div style={{ paddingBottom: 32 }}>
      <CkPageHead eyebrow={`${data.program.visits_required} visitas = ${data.program.reward_label}`} title="Cartão Fidelidade" />
      <CkKpiRow items={[
        { label: "Clientes", value: String(data.customers.length) },
        { label: "Visitas em 30 dias", value: String(data.visits30) },
        { label: "Prêmios em aberto", value: String(data.open.length) },
        { label: "Resgates no mês", value: String(data.redeemedMonth) },
      ]} />
      <CkTabs tabs={tabs} value={tab} onChange={setTab} style={{ marginTop: 20 }} />

      {tab === "redeem" && <div style={{ padding: "20px 32px 0", maxWidth: 584 }}><LoyaltyRedeem data={data} /></div>}

      {tab === "customers" && (
        <CkTableCard title="Clientes" right={<CkSearch value={q} onChange={setQ} placeholder="Buscar nome ou telefone" />}
          cols={`minmax(180px, 1.6fr) 150px 150px 150px 120px${data.isAdmin ? " 90px" : ""}`} minWidth={860}
          head={[{ label: "Cliente" }, { label: "Telefone" }, { label: "Cartão" }, { label: "Último movimento" }, { label: "Promoções" }, data.isAdmin && { label: "", align: "right" }].filter(Boolean)}
          empty={q ? `Nada encontrado para “${q}”.` : "Nenhum cliente cadastrado ainda."}
          rows={customers.map((c) => ({
            key: c.id,
            cells: [
              <CkCell2 main={c.name} sub={`desde ${_loyDate(c.created_at)}`} />,
              <span className="tnum">{_loyPhone(c.phone)}</span>,
              data.openByCustomer.has(c.id) ? <CkPill tone="accent" dot>Prêmio em aberto</CkPill> : <span className="tnum">{c.points} de {data.program.visits_required}</span>,
              <span className="tnum">{_loyDateTime(c.last_point_at)}</span>,
              c.marketing_opt_in ? "Aceita" : "Não",
              data.isAdmin && <button className="btn" data-size="sm" onClick={() => setDel(c)}>Excluir</button>,
            ].filter((x) => x !== false),
          }))} />
      )}

      {tab === "history" && (
        <CkTableCard title="Resgates" sub="Prêmios usados e vencidos." cols="minmax(180px, 1.4fr) minmax(160px, 1.2fr) 160px minmax(140px, 1fr) 130px" minWidth={820}
          head={[{ label: "Cliente" }, { label: "Prêmio" }, { label: "Data" }, { label: "Baixa feita por" }, { label: "Situação" }]}
          empty="Nenhum prêmio resgatado ainda."
          rows={data.history.map((r) => ({
            key: r.id,
            cells: [
              data.byId[r.customer_id]?.name || "—", r.label,
              <span className="tnum">{r.status === "redeemed" ? _loyDateTime(r.redeemed_at) : _loyDate(r.expires_at)}</span>,
              r.status === "redeemed" ? (data.staff[r.redeemed_by] || "—") : "—",
              loyRewardPill(r),
            ],
          }))} />
      )}

      {tab === "tags" && data.isAdmin && (
        <>
          <LoyaltyTagNotice data={data} style={{ margin: "16px 32px 0" }} />
          <CkTableCard title="Plaquinhas" sub="Grave o link na tag NFC ou gere um QR code com ele."
            cols="minmax(160px, 1fr) minmax(260px, 2fr) 110px 190px" minWidth={820}
            head={[{ label: "Nome" }, { label: "Link" }, { label: "Situação" }, { label: "", align: "right" }]}
            rows={data.tags.map((t) => ({
              key: t.id,
              cells: [
                <CkCell2 main={t.label} sub={t.mode === "open" ? "link fixo, só para teste" : "assinada (NTAG 424 DNA)"} />,
                <span style={{ fontSize: 12.5, color: "var(--fg-2)", wordBreak: "break-all" }}>{loyTagLink(t)}</span>,
                <CkPill tone={t.active ? "ok" : "neutral"} dot>{t.active ? "Ativa" : "Desativada"}</CkPill>,
                <span style={{ display: "inline-flex", gap: 6 }}>
                  <CkBusyButton size="sm" onClick={() => loyCopyLink(t)}>Copiar link</CkBusyButton>
                  <CkBusyButton size="sm" onClick={() => loyToggleTag(data, t)}>{t.active ? "Desativar" : "Ativar"}</CkBusyButton>
                </span>,
              ],
            }))} />
        </>
      )}

      {del && <LoyaltyDeleteDialog data={data} customer={del} onClose={() => setDel(null)} />}
    </div>
  );
}

Object.assign(window, {
  Fidelidade, useLoyaltyData, LoyaltyRedeem, LoyaltyTagNotice, LoyaltyDeleteDialog,
  loyMatch, loyCopyLink, loyToggleTag, loyRewardPill, _loyDate, _loyDateTime, _loyPhone,
});

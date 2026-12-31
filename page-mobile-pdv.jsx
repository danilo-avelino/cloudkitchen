// page-mobile-pdv.jsx — PDV no celular (≤480px).
// Mesmas peças do desktop (page-pdv.jsx) com `mobile`; a conta abre em tela cheia.

function MobilePdv() {
  const d = window.usePdvData();
  const [tab, setTab] = useState("floor");
  const [sel, setSel] = useState(null); // { id, pay }

  if (d.loading) return <PageLoading label="Carregando o PDV…" variant="cards" />;
  if (!d.ready) return <MobilePage><div style={{ padding: 16 }}><PendingFeature variant="block" label="PDV" hint="Disponível só nas unidades com o PDV ligado e com o banco de dados online." /></div></MobilePage>;

  const { PdvFloor, PdvTab, PdvKitchen, PdvCash, PdvMenu, PdvSetup, PdvSales } = window;
  const current = d.tabs.find((t) => t.id === sel?.id);
  const open = (id, pay) => setSel({ id, pay: !!pay });

  return (
    <MobilePage>
      <CkChips tabs={window.pdvTabsOf(d)} value={tab} onChange={setTab} />
      <MobileScroll>
        <div className={tab === "floor" ? undefined : "pdv-dark"} style={tab === "floor" ? { minHeight: "100%", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", background: "var(--pw-floor)" } : { minHeight: "100%", boxSizing: "border-box", padding: "14px 14px 28px" }}>
          {d.stale && <div role="status" style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 10, fontSize: 13.5, color: "var(--warn)", background: "var(--warn-soft)" }}>Sem conexão: os dados podem estar desatualizados.</div>}
          {d.neemo?.error && <div role="alert" style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 10, fontSize: 13.5, color: "var(--crit)", background: "var(--crit-soft)" }}>Neemo: {d.neemo.error}</div>}
          {tab === "floor" && <PdvFloor d={d} mobile onOpen={open} />}
          {tab === "kitchen" && <PdvKitchen d={d} mobile />}
          {tab === "cash" && <PdvCash d={d} mobile onOpen={open} />}
          {tab === "sales" && d.isAdmin && <PdvSales d={d} mobile onMenu={() => setTab("menu")} />}
          {tab === "menu" && <PdvMenu d={d} mobile />}
          {tab === "setup" && <PdvSetup d={d} mobile />}
        </div>
      </MobileScroll>
      {current && (
        <PdvTab key={`${current.id}-${sel.pay}`} d={d} tab={current} startPay={sel.pay} mobile onClose={() => setSel(null)} />
      )}
    </MobilePage>
  );
}

window.MobilePdv = MobilePdv;

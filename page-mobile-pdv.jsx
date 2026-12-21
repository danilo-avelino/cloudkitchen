// page-mobile-pdv.jsx — PDV no celular (≤480px).
// Mesmas peças do desktop (page-pdv.jsx) com `mobile`; a conta abre em tela cheia.

function MobilePdv() {
  const d = window.usePdvData();
  const [tab, setTab] = useState("floor");
  const [sel, setSel] = useState(null);

  if (d.loading) return <PageLoading label="Carregando o PDV…" variant="cards" />;
  if (!d.ready) return <MobilePage><div style={{ padding: 16 }}><PendingFeature variant="block" label="PDV" hint="Disponível só nas unidades com o PDV ligado e com o banco de dados online." /></div></MobilePage>;

  const { PdvFloor, PdvTab, PdvKitchen, PdvCash, PdvMenu, PdvSetup } = window;
  const current = d.tabs.find((t) => t.id === sel);

  return (
    <MobilePage>
      <CkChips tabs={window.pdvTabsOf(d)} value={tab} onChange={setTab} />
      <MobileScroll>
        <div style={{ padding: "14px 14px 28px" }}>
          {d.stale && <div role="status" style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 10, fontSize: 13.5, color: "var(--warn)", background: "var(--warn-soft)" }}>Sem conexão: os dados podem estar desatualizados.</div>}
          {tab === "floor" && <PdvFloor d={d} mobile onOpen={setSel} />}
          {tab === "kitchen" && <PdvKitchen d={d} mobile />}
          {tab === "cash" && <PdvCash d={d} mobile onOpen={setSel} />}
          {tab === "menu" && <PdvMenu d={d} mobile />}
          {tab === "setup" && <PdvSetup d={d} mobile />}
        </div>
      </MobileScroll>
      {current && (
        <FullSheet title={current.label} subtitle={`Aberta há ${window._pdvAgo(current.opened_at)}`} onBack={() => setSel(null)}>
          <div style={{ padding: "0 0 24px" }}><PdvTab key={current.id} d={d} tab={current} mobile onClose={() => setSel(null)} /></div>
        </FullSheet>
      )}
    </MobilePage>
  );
}

window.MobilePdv = MobilePdv;

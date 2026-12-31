// Produção no celular: as mesmas seções de page-production.jsx, empilhadas.
import { useProducao, ProdView, ProdOffline, PROD_TABS, prodLotFromUrl } from "./page-production.jsx";

function MobileProduction() {
  const d = useProducao();
  const [lot] = useState(prodLotFromUrl);
  const [view, setView] = useState(lot ? "lotes" : "hoje");
  if (d.loading) return <PageLoading label="Carregando produção…" />;
  if (d.offline || !d.tid) return <ProdOffline />;
  return (
    <MobilePage>
      <CkChips tabs={PROD_TABS} value={view} onChange={setView} />
      <MobileScroll><div className="pd pd-m"><div className="pd-body"><ProdView m view={view} d={d} goTo={setView} lot={lot} /></div></div></MobileScroll>
    </MobilePage>
  );
}

window.MobileProduction = MobileProduction;

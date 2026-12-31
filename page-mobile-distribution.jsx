// Distribuição no celular: as mesmas seções de page-distribution.jsx, empilhadas.
import { useDistribuicao, distTabs, DistView, DistOffline } from "./page-distribution.jsx";

function MobileDistribution() {
  const d = useDistribuicao();
  const [pick, setPick] = useState(null);
  if (d.loading) return <PageLoading label="Carregando distribuição…" />;
  if (d.offline || !d.tid) return <DistOffline />;
  const tabs = distTabs(d);
  const view = tabs.some((t) => t.id === pick) ? pick : tabs[0]?.id;
  return (
    <MobilePage>
      {tabs.length > 0 && <CkChips tabs={tabs} value={view} onChange={setPick} />}
      <MobileScroll><div className="pd pd-m"><div className="pd-body"><DistView m view={view} d={d} goTo={setPick} /></div></div></MobileScroll>
    </MobilePage>
  );
}

window.MobileDistribution = MobileDistribution;

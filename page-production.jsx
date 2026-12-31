// Produção · do que falta fazer até a etiqueta no pote.
// Hoje (o que produzir e o que está no fogo) · Agenda · Lotes · Receitas · Resultado.
//
// Ciclo de uma ordem: criada (draft) → insumos saem do estoque (issued) →
// porções contadas (completed). O banco faz custo, baixa, entrada e lote.
// O celular usa as mesmas seções: page-mobile-production.jsx só muda a moldura.
import {
  isoDay, addDays, STORAGE, MAX_CHILLED_DAYS, expiryDate, shelfDaysOf, lotStatus, useFirst,
  scaleRecipe, missingInputs, maxBatches, recipeCost, planProduction, reasonText, yieldByItem,
  toStockUnit, recipeTeams, forTeam,
} from "./lib-production.js";
import {
  pdParse, pdNum, pdMoney, pdLots, pdQty, pdMakes, pdPortion, pdElapsed, pdDate,
  pdToast, pdFail, pdLastResponsible, pdSaveResponsible,
  PdBtn, PdChip, PdStatus, PdMeter, PdStepper, PdKeypad, PdSeg, PdEmpty, PdMonthNav, PdSheet, PdLabel,
  pdPrintLabels, pdPrintTrace,
} from "./pd-kit.jsx";

export const PROD_TABS = [
  { id: "hoje", label: "Hoje" }, { id: "agenda", label: "Agenda" }, { id: "lotes", label: "Lotes" },
  { id: "receitas", label: "Receitas" }, { id: "resultado", label: "Resultado" },
];

// ---------------------------------------------------------------------
// Dados da tela, iguais no computador e no celular
// ---------------------------------------------------------------------
export function useProducao() {
  const db = window.useDbStatus();
  const [s, setS] = useState({ loading: true });

  const reload = async () => {
    const ctx = await dbGetCurrentContext();
    const tid = ctx?.tenant?.id;
    if (!tid) return setS({ loading: false });
    const [oRes, iRes, cRes, rRes, sRes, lRes, tRes] = await Promise.all([
      dbListProductionOrders(tid), dbListStockItems(tid), dbListStockCategories(tid),
      dbListProductionRecipes(tid), dbListProductionSchedules(tid), dbListStockLots(tid), dbListProductionTeams(tid),
    ]);
    const failed = [oRes, iRes, rRes, sRes, lRes, tRes].find((r) => r?.error);
    if (failed) pdFail(failed.error, "A Produção não carregou por completo");
    const items = iRes?.data || [];
    const demand = await dbProductionDemand(tid, items.filter((i) => i.itemKind === "transformed").map((i) => i.id));
    pdFail(demand.error, "Os pedidos das unidades não carregaram");
    setS({
      loading: false, tid, uid: ctx.user?.id, unitName: ctx.tenant.name,
      items, byId: new Map(items.map((i) => [i.id, i])),
      orders: (oRes?.data || []).map((o) => prodOrderWithLiveWeights(o, items)),
      categories: cRes?.data || [], recipes: rRes?.data || [],
      teams: tRes?.data || [], schedules: sRes?.data || [], lots: lRes?.data || [], demand: demand.data || [],
      userName: (ctx.profile?.full_name || ctx.profile?.name || "").split(" ").slice(0, 2).join(" "),
    });
  };

  useEffect(() => {
    if (db.state === "checking") return;
    if (!db.isOnline) { setS({ loading: false, offline: true }); return; }
    reload();
  }, [db.state, db.isOnline]);

  const plan = useMemo(() => (s.tid ? planProduction(s) : { rows: [], orphans: [] }), [s]);
  return { ...s, plan, reload };
}

// Equipe escolhida neste aparelho: o tablet da estação abre sempre na dela.
const TEAM_KEY = "pd.equipe";
const readTeam = () => { try { return localStorage.getItem(TEAM_KEY) || null; } catch { return null; } };
const saveTeam = (id) => { try { if (id) localStorage.setItem(TEAM_KEY, id); else localStorage.removeItem(TEAM_KEY); } catch { /* aparelho sem armazenamento */ } };

function TeamBar({ d, m, team, onPick }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="pd-teams" role="group" aria-label="Equipe">
      {d.teams.length > 0 && [{ id: null, name: "Todas" }, ...d.teams].map((t) => (
        <button key={t.id || "all"} type="button" aria-pressed={team === t.id} onClick={() => onPick(t.id)}>{t.name}</button>
      ))}
      <PdBtn variant="ghost" icon={d.teams.length ? "Edit" : "Plus"} onClick={() => setOpen(true)}>{d.teams.length ? "Editar equipes" : "Criar equipes"}</PdBtn>
      {open && <TeamsSheet d={d} m={m} onClose={() => setOpen(false)} />}
    </div>
  );
}

function TeamsSheet({ d, m, onClose }) {
  const [names, setNames] = useState({}); // id → nome digitado
  const [fresh, setFresh] = useState("");
  const [drop, setDrop] = useState(null);
  const Confirm = window.ConfirmDialog;
  const changed = d.teams.filter((t) => names[t.id] != null && names[t.id].trim() !== t.name);
  const create = async () => {
    const { error } = await dbSaveProductionTeam(d.tid, { name: fresh, sort: Math.max(0, ...d.teams.map((t) => t.sort)) + 1 });
    if (pdFail(error, "A equipe não foi criada")) return;
    setFresh("");
    await d.reload();
  };
  const save = async () => {
    for (const t of changed) if (pdFail((await dbSaveProductionTeam(d.tid, { id: t.id, name: names[t.id] })).error, `${t.name} não mudou de nome`)) return;
    pdToast("Equipes salvas.");
    onClose();
    await d.reload();
  };
  const remove = async () => {
    const { error } = await dbSaveProductionTeam(d.tid, { id: drop.id, active: false });
    setDrop(null);
    if (!pdFail(error, "A equipe não foi tirada")) await d.reload();
  };
  return (
    <PdSheet m={m} width={520} title="Equipes da cozinha" subtitle="Cada receita diz quais equipes fazem. O aparelho lembra a equipe escolhida." onClose={onClose}
      footer={<><PdBtn size="g" onClick={onClose}>Fechar</PdBtn><PdBtn size="g" variant="primary" disabled={!changed.length || changed.some((t) => !names[t.id].trim())} onClick={save}>Salvar nomes</PdBtn></>}>
      <div style={{ display: "grid", gap: 10 }}>
        {d.teams.map((t) => (
          <div key={t.id} className="pd-row">
            <input className="pd-fld" maxLength={40} value={names[t.id] ?? t.name} onChange={(e) => setNames({ ...names, [t.id]: e.target.value })} aria-label={`Nome da equipe ${t.name}`} />
            <PdBtn size="i" title={`Tirar ${t.name}`} onClick={() => setDrop(t)}><I.X size={16} /></PdBtn>
          </div>
        ))}
        <div className="pd-row" style={{ marginTop: d.teams.length ? 8 : 0 }}>
          <input className="pd-fld" maxLength={40} value={fresh} onChange={(e) => setFresh(e.target.value)} placeholder="Nova equipe, ex.: Nippon Dia" aria-label="Nome da nova equipe" />
          <PdBtn icon="Plus" disabled={!fresh.trim()} onClick={create}>Criar</PdBtn>
        </div>
      </div>
      <Confirm open={!!drop} title={`Tirar a equipe ${drop?.name}?`} confirmLabel="Tirar equipe" cancelLabel="Voltar"
        message="As produções antigas continuam com o nome dela. Receita que só ela fazia passa a aparecer para todas." onConfirm={remove} onCancel={() => setDrop(null)} />
    </PdSheet>
  );
}

export const ProdOffline = () => (
  <div className="pd"><div className="pd-body"><PdEmpty title="Sem conexão com o banco">A Produção volta assim que a conexão voltar.</PdEmpty></div></div>
);

// Nome que aparece para a cozinha: item quando a receita faz uma coisa só.
const recipeTitle = (recipe, byId) => (recipe.outputs.length === 1 && byId.get(recipe.outputs[0].itemId)?.name) || recipe.name;
const orderTitle = (o) => (o.outputs.length ? o.outputs.map((l) => l.name).join(" + ") : "Produção sem receita");
const orderMakes = (o, byId) => o.outputs.filter((l) => l.expectedQty).map((l) => pdMakes(l.expectedQty, byId.get(l.itemId))).join(" + ");
const Picker = ({ m, items, value, onChange, disabledIds, placeholder }) => {
  const C = m ? window.MStockPicker : window.StockItemPicker; // carregam depois deste arquivo
  return <C items={items} value={value} onChange={onChange} disabledIds={disabledIds} placeholder={placeholder} />;
};

// ---------------------------------------------------------------------
// Hoje
// ---------------------------------------------------------------------
export function ProdHoje({ d, m, goTo }) {
  const [start, setStart] = useState(null);   // { recipe, batches } | {} (escolher)
  const [closing, setClosing] = useState(null);
  const open = d.orders.filter((o) => o.status === "draft" || o.status === "issued")
    .sort((a, b) => (a.status === "issued" ? 0 : 1) - (b.status === "issued" ? 0 : 1) || new Date(a.createdAt) - new Date(b.createdAt));
  const first = useFirst(d.lots.filter((l) => d.byId.get(l.itemId)?.itemKind === "transformed")).slice(0, 8);
  const { rows, orphans } = d.plan;

  const doing = open.length > 0 && (
    <section>
      <h2 className="t1" style={{ marginBottom: 12 }}>Em andamento</h2>
      <div style={{ display: "grid", gap: 12 }}>{open.map((o) => <OrderCard key={o.id} o={o} d={d} onClose={() => setClosing(o)} />)}</div>
    </section>
  );

  return (
    <div className="pd-cols" style={{ gridTemplateColumns: "minmax(0, 1fr) 336px" }}>
      {m && doing}
      <section>
        <div className="pd-row" style={{ marginBottom: 12 }}>
          <h2 className="t1 grow">Falta produzir</h2>
          {d.recipes.length > 0 && <PdBtn icon="Plus" onClick={() => setStart({})}>Outro item</PdBtn>}
        </div>
        {d.recipes.length === 0 ? (
          <PdEmpty title={d.allRecipes.length ? "Esta equipe ainda não tem receita" : "Comece pela primeira receita"}
            action={<PdBtn size="g" variant="primary" icon="Plus" onClick={() => goTo("receitas")}>Criar receita</PdBtn>}>
            A receita diz o que entra e quantas porções saem. Com ela o sistema calcula o que falta produzir, baixa os insumos e soma o que ficou pronto.
          </PdEmpty>
        ) : rows.length + orphans.length === 0 ? (
          <PdEmpty title="Nada faltando agora">Os pedidos estão cobertos e nenhum item está abaixo do mínimo.</PdEmpty>
        ) : (
          <div className="pd-box pd-div">
            {rows.map((r, i) => <PlanRow key={r.recipe.id} row={r} d={d} primary={i === 0} onStart={(batches) => setStart({ recipe: r.recipe, batches })} />)}
            {orphans.map((x) => (
              <article key={x.item.id} className="pd-plan">
                <div><h3 className="t1">{x.item.name}</h3><p>{pdPortion(x.item)}</p></div>
                <Level item={x.item} have={x.have} asked={x.asked?.qty} />
                <PdStatus tone="warn">Falta a receita deste item</PdStatus>
                <PdBtn size="g" onClick={() => goTo("receitas")}>Criar receita</PdBtn>
              </article>
            ))}
          </div>
        )}
      </section>
      <aside style={{ display: "grid", gap: 26 }}>
        {!m && doing}
        {first.length > 0 && (
          <section>
            <h2 className="t1" style={{ marginBottom: 12 }}>Usar primeiro</h2>
            <div className="pd-box pd-div">
              {first.map((l) => {
                const st = lotStatus(l.expiresAt);
                const it = d.byId.get(l.itemId);
                return (
                  <div key={l.id} className="pd-row" style={{ padding: "13px 16px" }}>
                    <div className="grow"><p className="t3">{it?.name}</p><p className="sm">Restam {pdMakes(l.qtyLeft, it)}</p></div>
                    <PdChip tone={st.level === "expired" || st.level === "today" ? "crit" : "warn"}>{st.label}</PdChip>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </aside>
      {start && <StartSheet d={d} m={m} initial={start} onClose={() => setStart(null)} />}
      {closing && <CloseSheet d={d} m={m} order={closing} onClose={() => setClosing(null)} />}
    </div>
  );
}

function Level({ item, have, asked }) {
  const target = Math.max(Number(item.max) || 0, Number(item.reorder) || 0, asked || 0);
  const pct = target > 0 ? (have / target) * 100 : 0;
  return (
    <div>
      <p><span className="big">{pdQty(have, item.unit)}</span>{target > 0 && ` de\u00a0${pdNum(target)}`}</p>
      {target > 0 && <div style={{ marginTop: 6 }}><PdMeter pct={pct} tone={have < item.reorder * 0.5 || have <= 0 ? "crit" : "warn"} /></div>}
    </div>
  );
}

function PlanRow({ row, d, primary, onStart }) {
  const { recipe, batches, reasons, outputs, missing } = row;
  const can = missing.length ? maxBatches(recipe, d.byId) : batches;
  const worst = missing[0];
  const texts = [...new Set(reasons.map((r) => reasonText(r, pdNum)))];
  return (
    <article className="pd-plan">
      <div>
        <h3 className="t1">{recipeTitle(recipe, d.byId)}</h3>
        <p>{!d.team && recipe.teamIds.length > 0 && recipeTeams(recipe, d.teams).length < d.teams.length ? `${recipeTeams(recipe, d.teams).map((t) => t.name).join(" e ")}. ` : ""}{outputs.length === 1 ? pdPortion(outputs[0].item) : `Rende ${outputs.map((o) => o.item.name).join(" e ")}`}</p>
        <p className="k" style={{ fontSize: 16, marginTop: 8 }}>{texts.slice(0, 3).join(". ")}{texts.length > 3 ? ` e mais ${texts.length - 3}` : ""}</p>
      </div>
      <Level item={outputs[0].item} have={outputs[0].have} asked={d.demand.filter((x) => x.itemId === outputs[0].item.id).reduce((s, x) => s + x.qty, 0)} />
      <div>
        <p className="t2">{pdLots(batches)}{outputs.some((o) => o.makes) ? ` = ${outputs.filter((o) => o.makes).map((o) => pdMakes(o.makes, o.item)).join(" + ")}` : ""}</p>
        <div style={{ marginTop: 8 }}>
          {missing.length === 0 ? <PdStatus>Tem tudo</PdStatus> : (
            <PdStatus tone="warn">
              {missing.length === 1 ? `Faltam ${pdQty(worst.missing, worst.unit)} de ${worst.name}` : `Faltam ${missing.length} insumos: ${missing.map((x) => x.name).slice(0, 2).join(", ")}${missing.length > 2 ? "…" : ""}`}.
              {can > 0 ? ` Dá para ${pdLots(can)}` : ""}
            </PdStatus>
          )}
        </div>
      </div>
      <PdBtn size="g" variant={primary ? "primary" : undefined} onClick={() => onStart(can > 0 ? can : batches)}>
        {can > 0 && can < batches ? `Produzir ${pdNum(can)}` : "Produzir"}
      </PdBtn>
    </article>
  );
}

function OrderCard({ o, d, onClose }) {
  const [asking, setAsking] = useState(false);
  const Confirm = window.ConfirmDialog;
  const issued = o.status === "issued";
  const begin = async () => {
    const { error } = await dbIssueProductionOrder(o.id, d.uid);
    if (!pdFail(error, "Não deu para começar")) pdToast("Insumos baixados do estoque. Bom trabalho!");
    await d.reload();
  };
  const cancel = async () => {
    const { error } = issued ? await dbCancelProductionOrder(o.id) : await dbDeleteProductionOrder(o.id);
    setAsking(false);
    if (!pdFail(error, "Não deu para cancelar")) pdToast(issued ? "Produção cancelada. Os insumos voltaram ao estoque." : "Produção cancelada.");
    await d.reload();
  };
  return (
    <article className="pd-box pd-pad">
      <h3 className="t2">{orderTitle(o)}</h3>
      <p className="k" style={{ marginTop: 4, fontSize: 15 }}>
        {issued ? `Na produção há ${pdElapsed(o.issuedAt)}` : o.separatedAt ? "Insumos separados, pode começar" : "Esperando o estoque separar"}
      </p>
      <p>{[o.batches && pdLots(o.batches), orderMakes(o, d.byId)].filter(Boolean).join(", ")}{o.responsible ? `. ${o.responsible}` : ""}{o.teamName ? ` (${o.teamName})` : ""}</p>
      <div style={{ marginTop: 14, display: "grid", gap: 8 }}>
        {issued
          ? <PdBtn size="g" variant="primary" full onClick={onClose}>Contar e fechar</PdBtn>
          : <PdBtn size="g" variant={o.separatedAt ? "primary" : undefined} full onClick={begin}>Começar</PdBtn>}
        <PdBtn variant="ghost" full onClick={() => setAsking(true)}>Cancelar produção</PdBtn>
      </div>
      <Confirm open={asking} title="Cancelar esta produção?" confirmLabel="Cancelar produção" cancelLabel="Voltar"
        message={issued ? "Os insumos que saíram voltam para o estoque." : "O pedido de insumos sai da fila do estoque."}
        onConfirm={cancel} onCancel={() => setAsking(false)} />
    </article>
  );
}

// ---------- Começar uma produção ----------
function StartSheet({ d, m, initial, onClose }) {
  const [recipe, setRecipe] = useState(initial.recipe || null);
  const [batches, setBatches] = useState(initial.batches || 1);
  const [edited, setEdited] = useState({}); // itemId → texto digitado na balança
  const [who, setWho] = useState(pdLastResponsible() || d.userName || "");
  const [q, setQ] = useState("");
  const [teamPick, setTeamPick] = useState(d.team);
  const teams = recipe ? recipeTeams(recipe, d.teams) : [];
  const team = teams.find((t) => t.id === teamPick) || (teams.length === 1 ? teams[0] : null);

  if (!recipe) {
    const list = d.recipes.filter((r) => recipeTitle(r, d.byId).toLowerCase().includes(q.trim().toLowerCase()));
    return (
      <PdSheet m={m} title="O que vai produzir?" onClose={onClose} width={640}>
        <input className="pd-fld" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar receita" aria-label="Buscar receita" />
        <div className="pd-box pd-div pd-list" style={{ marginTop: 12, overflow: "hidden" }}>
          {list.map((r) => (
            <button key={r.id} type="button" onClick={() => { setRecipe(r); setBatches(1); }}>
              <span className="t3">{recipeTitle(r, d.byId)}</span><br />
              <span className="sm">1 lote = {r.outputs.map((o) => pdMakes(o.expectedQty, d.byId.get(o.itemId))).join(" + ")}</span>
            </button>
          ))}
          {list.length === 0 && <p style={{ padding: 16 }}>Nenhuma receita com esse nome.</p>}
        </div>
      </PdSheet>
    );
  }

  const scaled = scaleRecipe(recipe, batches);
  const inputs = scaled.inputs.map((l) => ({ ...l, name: d.byId.get(l.itemId)?.name || "Insumo removido", qty: edited[l.itemId] != null ? pdParse(edited[l.itemId]) : l.qty }));
  const short = missingInputs({ inputs }, 1, d.byId);
  const shortOf = new Map(short.map((x) => [x.itemId, x]));
  const valid = batches > 0 && inputs.length > 0 && inputs.every((l) => l.qty > 0 && d.byId.has(l.itemId)) && who.trim() && (!teams.length || team);

  const go = async (now) => {
    const { data, error } = await dbInsertProductionOrder(d.tid, {
      recipeId: recipe.id, batches, plannedFor: isoDay(), responsible: who.trim(), teamId: team?.id, inputs,
      outputs: scaled.outputs.map((o) => ({ ...o, name: d.byId.get(o.itemId)?.name || recipe.name })),
    });
    if (error) {
      if (data?.id) await dbDeleteProductionOrder(data.id); // cabeçalho sem linhas não serve
      pdFail(error, "Não deu para criar a produção");
      return;
    }
    pdSaveResponsible(who.trim());
    if (now) {
      const r = await dbIssueProductionOrder(data.id, d.uid);
      if (pdFail(r.error, "A produção foi criada, mas os insumos não saíram do estoque")) { await d.reload(); onClose(); return; }
      pdToast("Produção começou. Os insumos já saíram do estoque.");
    } else pdToast("Pedido de insumos enviado para o estoque (Requisições).");
    await d.reload();
    onClose();
  };

  return (
    <PdSheet m={m} title={`Produzir ${recipeTitle(recipe, d.byId)}`} onClose={onClose} width={720}
      footer={<>
        <PdBtn size="g" disabled={!valid} onClick={() => go(false)} full={m}>Pedir ao estoque</PdBtn>
        <PdBtn size="g" variant="primary" disabled={!valid} onClick={() => go(true)} full={m}>Já peguei tudo, começar</PdBtn>
      </>}>
      <div className="pd-row pd-wrap" style={{ gap: 20 }}>
        <PdStepper value={batches} min={0} onChange={(v) => { setBatches(v); setEdited({}); }} label="Lotes" />
        <p className="t2 grow">{pdLots(batches)}{scaled.outputs.some((o) => o.expectedQty) && ` = ${scaled.outputs.filter((o) => o.expectedQty).map((o) => pdMakes(o.expectedQty, d.byId.get(o.itemId))).join(" + ")}`}</p>
      </div>
      <h3 className="t2" style={{ margin: "22px 0 8px" }}>Insumos</h3>
      <div className="pd-box pd-div">
        {inputs.map((l) => {
          const lack = shortOf.get(l.itemId);
          return (
            <label key={l.itemId} className="pd-row" style={{ padding: "8px 16px" }}>
              <span className="grow"><b className="b" style={{ fontSize: 15 }}>{l.name}</b><br />
                {lack ? <PdStatus tone="warn">Tem {pdQty(lack.have, l.unit)}, faltam {pdQty(lack.missing, l.unit)}</PdStatus>
                  : <span className="sm">Tem {pdQty(d.byId.get(l.itemId)?.qty, l.unit)}</span>}
              </span>
              <input className="pd-fld r" inputMode="decimal" style={{ width: 104 }} value={edited[l.itemId] ?? pdNum(l.qty)}
                onChange={(e) => setEdited({ ...edited, [l.itemId]: e.target.value })} aria-label={`Quantidade de ${l.name}`} />
              <span style={{ width: 24 }}>{l.unit}</span>
            </label>
          );
        })}
      </div>
      <p className="sm" style={{ marginTop: 8 }}>Pesou diferente? Corrija aqui antes de começar. O que sobrar volta ao estoque quando fechar.</p>
      {teams.length > 0 && <div className="pd-lab" style={{ marginTop: 16 }}>{team ? "Equipe" : "Escolha a equipe para começar"}
        <div className="pd-row pd-wrap" style={{ gap: 8 }}>{teams.map((t) => <PdBtn key={t.id} pressed={team?.id === t.id} variant={team?.id === t.id ? "primary" : undefined} onClick={() => setTeamPick(t.id)}>{t.name}</PdBtn>)}</div>
      </div>}
      <label className="pd-lab" style={{ marginTop: 16 }}>Quem vai fazer
        <input className="pd-fld" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Nome do responsável" />
      </label>
    </PdSheet>
  );
}

// ---------- Contar e fechar ----------
function CloseSheet({ d, m, order, onClose }) {
  const recipe = d.allRecipes.find((r) => r.id === order.recipeId) || null;
  const [lines, setLines] = useState(() => order.outputs.map((o) => ({
    itemId: o.itemId, name: o.name, expectedQty: o.expectedQty, refValue: o.refValue, count: "",
    storage: recipe?.storage || "refrigerado", expiresAt: expiryDate(shelfDaysOf(recipe, recipe?.storage || "refrigerado")) || "", copies: null,
  })));
  const [active, setActive] = useState(0);
  const [left, setLeft] = useState({});
  const [who, setWho] = useState(order.responsible || pdLastResponsible() || d.userName || "");
  const cur = lines[active];
  const item = cur && d.byId.get(cur.itemId);
  const set = (patch) => setLines(lines.map((l, i) => (i === active ? { ...l, ...patch } : l)));
  const qtyOf = (l) => pdParse(l.count);
  // Uma etiqueta por porção; o que é pesado leva uma por lote.
  const copiesOf = (l) => l.copies ?? (d.byId.get(l.itemId)?.unit === "un" ? Math.round(qtyOf(l)) : qtyOf(l) > 0 ? 1 : 0);
  const copies = lines.reduce((s, l) => s + copiesOf(l), 0);

  const leftovers = order.inputs.map((i) => ({ id: i.id, qty: pdParse(left[i.id]) }));
  const tooMuch = order.inputs.find((i) => pdParse(left[i.id]) > i.qty);
  const cost = (order.totalInputCost || 0) - order.inputs.reduce((s, i) => s + pdParse(left[i.id]) * i.unitCost, 0);
  const got = cur ? qtyOf(cur) : 0;
  const single = lines.length === 1;
  const counted = lines.length > 0 && lines.every((l) => l.count !== "") && lines.some((l) => qtyOf(l) > 0);
  const ready = counted && !tooMuch && who.trim();

  const finish = async () => {
    const { error } = await dbCompleteProductionOrder(order.id, {
      responsible: who.trim(), leftovers,
      outputs: lines.map((l) => ({ itemId: l.itemId, name: l.name, returnedQty: qtyOf(l), expectedQty: l.expectedQty, refValue: l.refValue, expiresAt: l.expiresAt || null, storage: l.storage })),
    }, d.uid);
    if (pdFail(error, "Não deu para fechar")) return;
    pdSaveResponsible(who.trim());
    const lots = (await dbListLotsByOrder(order.id)).data;
    pdToast(`Pronto: ${lines.filter((l) => qtyOf(l) > 0).map((l) => `${pdMakes(qtyOf(l), d.byId.get(l.itemId))} de ${l.name}`).join(", ")} no estoque.`);
    onClose();
    d.reload();
    await pdPrintLabels(lines.map((l) => {
      const lot = lots.find((x) => x.itemId === l.itemId);
      return { copies: lot ? copiesOf(l) : 0, label: { name: l.name, code: lot?.code, madeAt: lot?.madeAt, expiresAt: lot?.expiresAt, storage: lot?.storage, responsible: who.trim(), unitName: d.unitName } };
    }));
  };

  if (!cur) {
    return (
      <PdSheet m={m} title="O que foi produzido?" onClose={onClose}>
        <Picker m={m} items={d.items.filter((i) => i.itemKind === "transformed")} value="" placeholder="Escolha o item produzido"
          onChange={(id) => setLines([{ itemId: id, name: d.byId.get(id)?.name, expectedQty: null, count: "", storage: "refrigerado", expiresAt: "", copies: null }])} />
      </PdSheet>
    );
  }

  const storages = Object.keys(STORAGE).filter((k) => k !== "ambiente" || recipe?.storage === "ambiente");
  return (
    <PdSheet m={m} width={1120} onClose={onClose} title={`Fechar produção: ${orderTitle(order)}`}
      subtitle={`${order.batches ? `${pdLots(order.batches)}, na` : "Na"} produção há ${pdElapsed(order.issuedAt)}${order.responsible ? `. ${order.responsible}` : ""}`}
      footer={<>
        <PdBtn size="g" onClick={onClose}>Voltar</PdBtn>
        <PdBtn size="g" variant="primary" icon={ready && copies > 0 ? "Print" : undefined} disabled={!ready} onClick={finish} style={{ minWidth: m ? 0 : 340, flex: m ? 1 : undefined }}>
          {tooMuch ? "A sobra passou do que saiu" : !counted ? (single ? "Conte as porções para fechar" : "Conte todos os itens para fechar") : !who.trim() ? "Falta o responsável" : copies > 0 ? `Fechar e imprimir ${copies === 1 ? "1 etiqueta" : `${copies} etiquetas`}` : "Fechar sem etiqueta"}
        </PdBtn>
      </>}>
      <div className="pd-cols" style={{ gridTemplateColumns: "320px minmax(0, 1fr) 340px", gap: 30 }}>
        <section>
          {!single && <div style={{ marginBottom: 12 }}><PdSeg label="Item contado" value={active} onChange={setActive} options={lines.map((l, i) => ({ id: i, label: `${l.name}${l.count !== "" ? " ✓" : ""}` }))} /></div>}
          <h3 className="t2" style={{ marginBottom: 10 }}>{item?.unit === "un" ? "Quantas porções saíram?" : `Quantos ${item?.unit} saíram?`}</h3>
          <div className="pd-count" role="status"><b>{cur.count}</b>{cur.count === "" && <i />}</div>
          <p className="pd-row k" style={{ justifyContent: "space-between", margin: "8px 0 12px" }}>
            <span>{cur.count === "" ? "Conte antes de olhar o esperado" : got === 0 ? "Nada aproveitado" : ""}</span>
            {cur.count !== "" && cur.expectedQty && <span>Esperado: {pdNum(cur.expectedQty)}</span>}
          </p>
          <PdKeypad value={cur.count} onChange={(v) => set({ count: v, copies: null })} />
        </section>
        <section>
          <h3 className="t2" style={{ marginBottom: 10 }}>Sobrou insumo?</h3>
          <div style={{ display: "grid", gap: 10 }}>
            {order.inputs.map((i) => (
              <label key={i.id} className="pd-row">
                <span className="grow"><b className="b">{i.name}</b><br /><span className="sm">Saiu: {pdQty(i.qty, i.unit)}</span></span>
                <input className="pd-fld r" inputMode="decimal" placeholder="0" value={left[i.id] || ""} onChange={(e) => setLeft({ ...left, [i.id]: e.target.value })}
                  style={{ width: 96, borderColor: pdParse(left[i.id]) > i.qty ? "var(--crit)" : undefined }} aria-label={`Sobra de ${i.name}`} />
                <span style={{ width: 22 }}>{i.unit}</span>
              </label>
            ))}
          </div>
          <p className="sm" style={{ marginTop: 8 }}>A sobra volta ao estoque e sai do custo.</p>
          <dl className="pd-div" style={{ marginTop: 16, borderTop: "1px solid var(--line)" }}>
            {cur.expectedQty > 0 && <div className="pd-kv"><dt>Rendimento</dt><dd className="b">{got > 0 ? `${Math.round((got / cur.expectedQty) * 100)}%` : "—"}</dd></div>}
            <div className="pd-kv"><dt>{single ? "Custo por porção" : "Custo do lote inteiro"}</dt>
              <dd className="r"><b className="b" style={{ fontSize: 17 }}>{single ? (got > 0 ? pdMoney(cost / got) : "—") : pdMoney(cost)}</b>
                {single && cur.expectedQty > 0 && order.totalInputCost > 0 && <><br /><span className="sm">Esperado: {pdMoney(order.totalInputCost / cur.expectedQty)}</span></>}</dd></div>
          </dl>
          <label className="pd-lab" style={{ marginTop: 6 }}>Responsável
            <input className="pd-fld" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Nome na etiqueta" />
          </label>
        </section>
        <section>
          <h3 className="t2" style={{ marginBottom: 10 }}>Etiqueta 60 × 40 mm</h3>
          <PdLabel label={{ name: cur.name, madeAt: isoDay(), expiresAt: cur.expiresAt, storage: cur.storage, responsible: who, unitName: d.unitName }} />
          <p className="b" style={{ margin: "16px 0 8px" }}>Como vai guardar?</p>
          <PdSeg label="Como vai guardar" value={cur.storage} options={storages.map((k) => ({ id: k, label: k === "ambiente" ? "Ambiente" : STORAGE[k] }))}
            onChange={(k) => set({ storage: k, expiresAt: expiryDate(shelfDaysOf(recipe, k)) || "" })} />
          <div className="pd-row" style={{ marginTop: 12, alignItems: "end" }}>
            <label className="pd-lab grow">Validade<input type="date" className="pd-fld" value={cur.expiresAt} min={isoDay()} onChange={(e) => set({ expiresAt: e.target.value })} /></label>
            <div className="pd-lab">Etiquetas<PdStepper compact value={copiesOf(cur)} onChange={(v) => set({ copies: Math.round(v) })} label="Etiquetas" /></div>
          </div>
          {!cur.expiresAt && <div style={{ marginTop: 10 }}><PdStatus tone="warn">Sem prazo na receita. Escolha a validade aqui.</PdStatus></div>}
          {cur.storage === "refrigerado" && cur.expiresAt && cur.expiresAt > isoDay(addDays(new Date(), MAX_CHILLED_DAYS)) &&
            <div style={{ marginTop: 10 }}><PdStatus tone="warn">Passa de {MAX_CHILLED_DAYS} dias, o limite da Anvisa para refrigerado a 4 °C.</PdStatus></div>}
        </section>
      </div>
    </PdSheet>
  );
}

// ---------------------------------------------------------------------
// Agenda: o que se faz em cada dia da semana
// ---------------------------------------------------------------------
const WEEK = [[1, "Segunda"], [2, "Terça"], [3, "Quarta"], [4, "Quinta"], [5, "Sexta"], [6, "Sábado"], [0, "Domingo"]];
export function ProdAgenda({ d, m, goTo }) {
  const today = new Date().getDay();
  const [day, setDay] = useState(today);
  const [edit, setEdit] = useState(null); // { recipe, weekday, batches }
  const at = (r, wd) => d.schedules.find((s) => s.recipeId === r.id && s.weekday === wd)?.batches || 0;
  const makes = (r, n) => scaleRecipe(r, n).outputs.filter((o) => o.expectedQty).map((o) => pdMakes(o.expectedQty, d.byId.get(o.itemId))).join(" + ");
  const doneToday = (r) => d.orders.some((o) => o.recipeId === r.id && o.status === "completed" && isoDay(o.completedAt) === isoDay());

  if (d.recipes.length === 0) {
    return <PdEmpty title="A agenda usa as receitas" action={<PdBtn size="g" variant="primary" onClick={() => goTo("receitas")}>Criar receita</PdBtn>}>Cadastre a primeira receita e depois diga em que dias ela é feita.</PdEmpty>;
  }
  const cell = (r, wd) => {
    const n = at(r, wd);
    return (
      <button type="button" className="pd-cell" data-on={n > 0 ? "1" : undefined} onClick={() => setEdit({ recipe: r, weekday: wd, batches: n || 1 })}
        aria-label={`${recipeTitle(r, d.byId)}, ${WEEK.find((w) => w[0] === wd)[1]}: ${n > 0 ? pdLots(n) : "nada marcado"}`}>
        {n > 0 ? <><b>{pdLots(n)}{wd === today && doneToday(r) ? " ✓" : ""}</b>{makes(r, n)}</> : "+"}
      </button>
    );
  };
  return (
    <>
      <div style={{ marginBottom: 14 }}><h2 className="t1">Semana da cozinha</h2><p>Toque no dia para marcar. No dia marcado, a receita aparece em Hoje mesmo sem ninguém pedir.</p></div>
      {m ? (
        <>
          <div className="pd-days" style={{ marginBottom: 14 }}>
            {WEEK.map(([wd, name]) => <button key={wd} type="button" data-on={wd === day ? "1" : undefined} aria-pressed={wd === day} onClick={() => setDay(wd)}>{name.slice(0, 3)}</button>)}
          </div>
          <div style={{ display: "grid", gap: 10 }}>
            {d.recipes.map((r) => <div key={r.id} className="pd-box pd-pad"><p className="t3" style={{ marginBottom: 8 }}>{recipeTitle(r, d.byId)}</p>{cell(r, day)}</div>)}
          </div>
        </>
      ) : (
        <div className="pd-box pd-scroll">
          <table className="pd-tb pd-week">
            <thead><tr><th style={{ width: "20%" }}>Receita</th>{WEEK.map(([wd, name]) => <th key={wd} data-today={wd === today ? "1" : undefined}>{name}{wd === today ? ", hoje" : ""}</th>)}</tr></thead>
            <tbody>{d.recipes.map((r) => (
              <tr key={r.id}><th style={{ fontSize: 15 }}>{recipeTitle(r, d.byId)}</th>{WEEK.map(([wd]) => <td key={wd} data-today={wd === today ? "1" : undefined}>{cell(r, wd)}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {edit && (
        <PdSheet m={m} width={460} title={recipeTitle(edit.recipe, d.byId)} subtitle={`Toda ${WEEK.find((w) => w[0] === edit.weekday)[1].toLowerCase()}`} onClose={() => setEdit(null)}
          footer={<>
            {at(edit.recipe, edit.weekday) > 0 && <PdBtn size="g" onClick={() => save(0)}>Tirar deste dia</PdBtn>}
            <PdBtn size="g" variant="primary" disabled={!(edit.batches > 0)} onClick={() => save(edit.batches)}>Salvar</PdBtn>
          </>}>
          <div className="pd-row" style={{ gap: 18 }}>
            <PdStepper value={edit.batches} onChange={(v) => setEdit({ ...edit, batches: v })} label="Lotes" />
            <p className="t2">{pdLots(edit.batches)} = {makes(edit.recipe, edit.batches)}</p>
          </div>
        </PdSheet>
      )}
    </>
  );
  async function save(n) {
    const { error } = await dbSetProductionSchedule(d.tid, edit.recipe.id, edit.weekday, n);
    if (pdFail(error, "A agenda não foi salva")) return;
    setEdit(null);
    await d.reload();
  }
}

// ---------------------------------------------------------------------
// Lotes: o que tem, quando vence, de onde veio e para onde foi
// ---------------------------------------------------------------------
export function ProdLotes({ d, m, initialQuery = "" }) {
  const [q, setQ] = useState(initialQuery);
  const [old, setOld] = useState(null);      // lista completa, carregada sob pedido
  const [trace, setTrace] = useState(null);
  const [drop, setDrop] = useState(null);
  const [all, setAll] = useState(false);     // inclui insumos recebidos com lote
  const nq = q.trim().toLowerCase();
  const rows = (old || d.lots)
    .filter((l) => all || l.source !== "transfer" || d.byId.get(l.itemId)?.itemKind === "transformed")
    .filter((l) => !nq || l.code.toLowerCase().includes(nq) || (d.byId.get(l.itemId)?.name || "").toLowerCase().includes(nq))
    .sort((a, b) => (b.qtyLeft > 0) - (a.qtyLeft > 0) || (a.expiresAt || "9999").localeCompare(b.expiresAt || "9999"));
  const loadOld = async () => {
    const { data, error } = await dbListStockLots(d.tid, { open: false, limit: 5000 });
    if (!pdFail(error, "Os lotes antigos não carregaram")) setOld(data);
  };
  const reprint = (l) => pdPrintLabels([{ copies: 1, label: { name: d.byId.get(l.itemId)?.name, code: l.code, madeAt: l.madeAt, expiresAt: l.expiresAt, storage: l.storage, responsible: l.responsible, unitName: d.unitName } }]);
  const actions = (l) => (
    <span className="pd-row pd-wrap" style={{ gap: 6, justifyContent: m ? "flex-start" : "flex-end" }}>
      <PdBtn onClick={() => reprint(l)}>Etiqueta</PdBtn>
      <PdBtn onClick={() => setTrace(l)}>Rastrear</PdBtn>
      {l.qtyLeft > 0 && <PdBtn onClick={() => setDrop(l)}>Descartar</PdBtn>}
    </span>
  );
  const chip = (l) => {
    if (l.qtyLeft <= 0) return <PdChip>Acabou</PdChip>;
    const st = lotStatus(l.expiresAt);
    return <PdChip tone={{ expired: "crit", today: "crit", soon: "warn", ok: "" }[st.level] || ""}>{st.label}</PdChip>;
  };
  const rest = (l) => {
    const it = d.byId.get(l.itemId);
    return <><span className="k">Resta {pdQty(l.qtyLeft, it?.unit)} de {pdMakes(l.qtyInitial, it)}</span><div style={{ marginTop: 6 }}><PdMeter pct={(l.qtyLeft / (l.qtyInitial || 1)) * 100} /></div></>;
  };

  return (
    <>
      <div className="pd-row pd-wrap" style={{ marginBottom: 14 }}>
        <h2 className="t1 grow">Lotes{old ? "" : " com saldo"}</h2>
        <input className="pd-fld" style={{ width: m ? "100%" : 300 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar item ou código do lote" aria-label="Buscar lote" />
        {!old && <PdBtn onClick={loadOld}>Ver os que já acabaram</PdBtn>}
        <label className="pd-row" style={{ gap: 8 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Mostrar insumos</label>
      </div>
      {rows.length === 0 ? (
        <PdEmpty title={nq ? "Nenhum lote com essa busca" : "Nenhum lote ainda"} action={nq && !old ? <PdBtn onClick={loadOld}>Procurar nos que já acabaram</PdBtn> : null}>
          {nq ? null : "Cada produção fechada vira um lote com código, validade e responsável. Quem vence antes sai antes, sozinho."}
        </PdEmpty>
      ) : m ? (
        <div style={{ display: "grid", gap: 10 }}>
          {rows.slice(0, 200).map((l) => (
            <article key={l.id} className="pd-box pd-pad" style={{ display: "grid", gap: 10 }}>
              <div className="pd-row"><div className="grow"><p className="t3">{d.byId.get(l.itemId)?.name || "Item removido"}</p><p className="sm">{l.code}, feito em {pdDate(l.madeAt)}</p></div>{chip(l)}</div>
              <div>{rest(l)}</div>{actions(l)}
            </article>
          ))}
        </div>
      ) : (
        <div className="pd-box pd-scroll">
          <table className="pd-tb" style={{ minWidth: 820 }}>
            <thead><tr><th>Item e lote</th><th>Validade</th><th style={{ width: "22%" }}>Resta</th><th style={{ width: 340 }} /></tr></thead>
            <tbody>{rows.slice(0, 300).map((l) => (
              <tr key={l.id} data-on={trace?.id === l.id ? "1" : undefined}>
                <th><span style={{ fontSize: 15 }}>{d.byId.get(l.itemId)?.name || "Item removido"}</span><br /><span className="sm" style={{ fontWeight: 400 }}>{l.code}, feito em {pdDate(l.madeAt)}{l.responsible ? ` por ${l.responsible}` : ""}{l.originName ? `, veio de ${l.originName}` : ""}</span></th>
                <td>{chip(l)}</td><td>{rest(l)}</td><td>{actions(l)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {trace && <TraceSheet d={d} m={m} lot={trace} onClose={() => setTrace(null)} />}
      {drop && <DiscardSheet d={d} m={m} lot={drop} onClose={() => setDrop(null)} onDone={async () => { setDrop(null); if (old) await loadOld(); await d.reload(); }} />}
    </>
  );
}

function TraceSheet({ d, m, lot, onClose }) {
  const [t, setT] = useState(null);
  const it = d.byId.get(lot.itemId);
  const ops = window.MOCK?.OPERATIONS || [];
  useEffect(() => {
    let dead = false;
    dbTraceStockLot(lot.id).then(({ data, error }) => { if (!dead) { pdFail(error, "O rastreio não carregou"); setT(data || []); } });
    return () => { dead = true; };
  }, [lot.id]);
  const order = d.orders.find((o) => o.id === lot.orderId);
  const from = order ? order.inputs.map((i) => ({ name: i.name, qty: pdQty(i.qty - i.returnedQty, i.unit) }))
    : lot.originName ? [{ name: `Recebido de ${lot.originName}`, qty: pdQty(lot.qtyInitial, it?.unit) }] : [];
  const where = (x) => {
    const op = ops.find((o) => o.id === x.operationId)?.name;
    if (x.toName) return x.toName;
    if (x.lossReason || x.kind === "loss" || x.kind === "expiration") return `Descartado${x.lossReason ? ` (${window.wasteReasonMeta?.(x.lossReason).label || x.lossReason})` : ""}`;
    if (x.kind === "adjust") return "Ajuste de contagem";
    if (x.refType === "production_order") return "Usado em outra produção";
    return op || (x.qty > 0 ? "Voltou ao lote" : "Saída do estoque");
  };
  const to = (t || []).filter((x) => x.refType !== "production_order" || x.refId !== lot.orderId).filter((x) => !(x.qty > 0 && x.kind === "in"))
    .map((x) => ({ name: where(x), note: [pdDate(x.at), x.refCode].filter(Boolean).join(", "), qty: pdQty(Math.abs(x.qty), it?.unit) }));
  if (lot.qtyLeft > 0) to.push({ name: "Ainda no estoque", note: "", qty: pdQty(lot.qtyLeft, it?.unit) });
  const facts = [`Lote ${lot.code}`, `Preparo ${pdDate(lot.madeAt)}`, lot.expiresAt ? `Validade ${pdDate(lot.expiresAt)}` : "Sem validade", lot.responsible && `Responsável: ${lot.responsible}`, d.unitName].filter(Boolean);
  const List = ({ rows }) => <div className="pd-div">{rows.length ? rows.map((r, i) => <div key={i} className="pd-kv"><span><span className="k">{r.name}</span>{r.note && <><br /><span className="sm">{r.note}</span></>}</span><b className="b">{r.qty}</b></div>) : <p style={{ padding: "10px 0" }}>Nada registrado.</p>}</div>;
  return (
    <PdSheet m={m} title={it?.name || "Lote"} subtitle={facts.slice(0, 4).join(" · ")} onClose={onClose}
      footer={<PdBtn size="g" icon="Print" disabled={!t} onClick={() => pdPrintTrace({ title: `Rastreio: ${it?.name || ""}`, facts, from, to })}>Imprimir rastreio</PdBtn>}>
      <h3 className="t2">De onde veio</h3><List rows={from} />
      <h3 className="t2" style={{ marginTop: 20 }}>Para onde foi</h3>{t ? <List rows={to} /> : <p>Carregando…</p>}
    </PdSheet>
  );
}

const DISCARD = [{ id: "vencido", label: "Venceu" }, { id: "danificado", label: "Queimou, caiu ou contaminou" }, { id: "estragado", label: "Estragou antes" }];
function DiscardSheet({ d, m, lot, onClose, onDone }) {
  const it = d.byId.get(lot.itemId);
  const [qty, setQty] = useState(lot.qtyLeft);
  const [reason, setReason] = useState(lotStatus(lot.expiresAt).level === "expired" ? "vencido" : null);
  const go = async () => {
    const { error } = await dbDiscardStockLot(d.tid, lot, { qty, reason, unitCost: it?.cost }, d.uid);
    if (pdFail(error, "O descarte não foi registrado")) return;
    pdToast(`Descarte de ${pdMakes(qty, it)} registrado. Aparece também em Estoque, Desperdícios.`);
    await onDone();
  };
  return (
    <PdSheet m={m} width={520} title={`Descartar ${it?.name || ""}`} subtitle={`Lote ${lot.code}, resta ${pdMakes(lot.qtyLeft, it)}`} onClose={onClose}
      footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="solid-danger" disabled={!reason || !(qty > 0) || qty > lot.qtyLeft} onClick={go}>Descartar {pdMakes(qty, it)}</PdBtn></>}>
      <div className="pd-row" style={{ gap: 18 }}><PdStepper value={qty} onChange={setQty} label="Quantidade a descartar" /><p>{it?.cost > 0 ? `Perda de ${pdMoney(qty * it.cost)}` : ""}</p></div>
      {qty > lot.qtyLeft && <div style={{ marginTop: 10 }}><PdStatus tone="crit">O lote só tem {pdMakes(lot.qtyLeft, it)}</PdStatus></div>}
      <h3 className="t2" style={{ margin: "20px 0 8px" }}>O que aconteceu?</h3>
      <div style={{ display: "grid", gap: 8 }}>{DISCARD.map((r) => <PdBtn key={r.id} size="g" full pressed={reason === r.id} variant={reason === r.id ? "primary" : undefined} onClick={() => setReason(r.id)}>{r.label}</PdBtn>)}</div>
    </PdSheet>
  );
}

// ---------------------------------------------------------------------
// Receitas
// ---------------------------------------------------------------------
const blankRecipe = (over) => ({ id: null, name: "", teamIds: [], notes: "", storage: "refrigerado", shelfDays: null, shelfFrozenDays: null, inputs: [], outputs: [], ...over });
export function ProdReceitas({ d, m }) {
  const [draft, setDraft] = useState(null);      // receita aberta no editor
  const [adopt, setAdopt] = useState(null);
  const [preps, setPreps] = useState(null);
  const [adding, setAdding] = useState(false);   // celular: mostra "Nova receita"
  useEffect(() => {
    let dead = false;
    dbListPreparations(d.tid).then(({ data }) => { if (!dead) setPreps(data || []); });
    return () => { dead = true; };
  }, [d.tid]);

  // Itens de categorias de produção que ainda não têm receita: já existem no
  // estoque, só falta dizer como são feitos.
  const withRecipe = new Set(d.allRecipes.flatMap((r) => r.outputs.map((o) => o.itemId)));
  const candidates = d.items.filter((i) => !withRecipe.has(i.id) && (i.itemKind === "transformed" || /produ[cç]/i.test(i.cat || "")))
    .sort((a, b) => (b.itemKind === "transformed") - (a.itemKind === "transformed") || a.name.localeCompare(b.name));

  const fromPrep = (p) => {
    const inputs = [], skipped = [];
    for (const l of p.items || []) {
      const item = d.byId.get(l.stockItemId);
      const qty = item ? toStockUnit(l.qty, l.unit, item) : null;
      if (qty > 0) inputs.push({ itemId: item.id, qty, unit: item.unit });
      else skipped.push(l[0]);
    }
    setDraft(blankRecipe({ teamIds: d.team ? [d.team] : [], name: p.name, notes: p.instructions || p.notes || "", inputs, skipped, prepYield: `${pdNum(p.yieldQty)} ${p.yieldUnit || ""}`.trim() }));
  };
  const pickItem = (i) => (i.itemKind === "transformed" ? setDraft(blankRecipe({ teamIds: d.team ? [d.team] : [], name: i.name, outputs: [{ itemId: i.id, expectedQty: null }] })) : setAdopt(i));

  const newPanel = (
    <aside style={{ display: "grid", gap: 20 }}>
      <h2 className="t1">Nova receita</h2>
      <PdBtn size="g" full icon="Plus" onClick={() => setDraft(blankRecipe({ teamIds: d.team ? [d.team] : [] }))}>Começar do zero</PdBtn>
      {candidates.length > 0 && (
        <section><h3 className="t2" style={{ marginBottom: 8 }}>Já existem no estoque</h3>
          <div className="pd-box pd-div" style={{ maxHeight: 360, overflow: "auto" }}>
            {candidates.map((i) => <div key={i.id} className="pd-row" style={{ padding: "8px 10px 8px 14px" }}><span className="grow k">{i.name}</span><PdBtn onClick={() => pickItem(i)}>Usar</PdBtn></div>)}
          </div></section>
      )}
      {preps?.length > 0 && (
        <section><h3 className="t2" style={{ marginBottom: 8 }}>Preparos das Fichas técnicas</h3>
          <div className="pd-box pd-div" style={{ maxHeight: 360, overflow: "auto" }}>
            {preps.map((p) => <div key={p.id} className="pd-row" style={{ padding: "8px 10px 8px 14px" }}><span className="grow k">{p.name}</span><PdBtn onClick={() => fromPrep(p)}>Usar</PdBtn></div>)}
          </div></section>
      )}
    </aside>
  );
  const editor = draft && <RecipeEditor key={draft.id || draft.name} d={d} m={m} initial={draft} onClose={() => setDraft(null)} />;
  const list = d.recipes.length > 0 && (
    <div className="pd-box pd-div pd-list" style={{ overflow: "hidden" }}>
      {d.recipes.map((r) => (
        <button key={r.id} type="button" aria-current={draft?.id === r.id} onClick={() => setDraft(r)}>
          <span className="t3">{recipeTitle(r, d.byId)}</span><br />
          <span className="sm">1 lote = {r.outputs.map((o) => (o.expectedQty ? pdMakes(o.expectedQty, d.byId.get(o.itemId)) : "—")).join(" + ")}</span>
        </button>
      ))}
    </div>
  );

  return (
    <>
      {m ? (
        <>
          {list}
          {list && !adding ? <div style={{ marginTop: 14 }}><PdBtn size="g" full variant="primary" icon="Plus" onClick={() => setAdding(true)}>Nova receita</PdBtn></div> : <div style={{ marginTop: list ? 24 : 0 }}>{newPanel}</div>}
          {draft && <PdSheet m title={draft.id ? "Receita" : "Nova receita"} onClose={() => setDraft(null)}>{editor}</PdSheet>}
        </>
      ) : (
        <div className="pd-cols" style={{ gridTemplateColumns: list ? "260px minmax(0, 1fr) 300px" : "minmax(0, 1fr) 300px" }}>
          {list}
          {editor || <PdEmpty title={list ? "Escolha uma receita" : "Nenhuma receita ainda"}>{list ? "Ou comece uma nova pela coluna da direita." : "Escolha à direita um item que a cozinha já faz, um preparo das Fichas técnicas, ou comece do zero."}</PdEmpty>}
          {newPanel}
        </div>
      )}
      {adopt && <AdoptSheet d={d} m={m} item={adopt} onClose={() => setAdopt(null)}
        onDone={async () => { const i = adopt; setAdopt(null); await d.reload(); setDraft(blankRecipe({ teamIds: d.team ? [d.team] : [], name: i.name, outputs: [{ itemId: i.id, expectedQty: null }] })); }} />}
    </>
  );
}

// Passar um item do estoque para "produzido aqui". A contagem é obrigatória:
// hoje esses itens só têm saída e o saldo está negativo.
function AdoptSheet({ d, m, item, onClose, onDone }) {
  const [counted, setCounted] = useState("");
  const [grams, setGrams] = useState("");
  const [min, setMin] = useState(item.reorder > 0 ? pdNum(item.reorder) : "");
  const [max, setMax] = useState(item.max > 0 ? pdNum(item.max) : "");
  const un = item.unit === "un";
  const go = async () => {
    const { error } = await dbAdoptProducedItem(d.tid, item, {
      counted: pdParse(counted), portionQty: un && pdParse(grams) > 0 ? pdParse(grams) / 1000 : null,
      reorder: pdParse(min), max: pdParse(max),
    }, d.uid);
    if (pdFail(error, "O item não foi atualizado")) return;
    pdToast(`${item.name} agora é produzido aqui.`);
    await onDone();
  };
  const F = ({ label, value, set, ph, hint }) => <label className="pd-lab">{label}<input className="pd-fld" inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} placeholder={ph} />{hint && <span className="sm">{hint}</span>}</label>;
  return (
    <PdSheet m={m} width={560} title={`${item.name} é feito aqui`} onClose={onClose}
      footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" disabled={counted.trim() === ""} onClick={go}>Salvar e montar a receita</PdBtn></>}>
      {item.qty < 0 && <div style={{ marginBottom: 16 }}><PdStatus tone="warn">O sistema mostra {pdQty(item.qty, item.unit)} porque só as saídas eram lançadas. A contagem de agora corrige isso.</PdStatus></div>}
      <div style={{ display: "grid", gridTemplateColumns: m ? "1fr" : "1fr 1fr", gap: 16 }}>
        {F({ label: `Quanto tem agora (${item.unit})`, value: counted, set: setCounted, ph: "Conte e digite" })}
        {un && F({ label: "Peso da porção (g)", value: grams, set: setGrams, ph: item.portionQty ? pdNum(item.portionQty * 1000) : "Ex.: 200" })}
        {F({ label: "Mínimo", value: min, set: setMin, ph: "0", hint: "Abaixo disso aparece em Hoje" })}
        {F({ label: "Máximo", value: max, set: setMax, ph: "0", hint: "Até onde repor" })}
      </div>
    </PdSheet>
  );
}

function RecipeEditor({ d, m, initial, onClose }) {
  const [r, setR] = useState(() => ({
    ...initial,
    shelfDays: initial.shelfDays ? String(initial.shelfDays) : "", shelfFrozenDays: initial.shelfFrozenDays ? String(initial.shelfFrozenDays) : "",
    inputs: initial.inputs.map((l) => ({ ...l, text: pdNum(l.qty) })),
    outputs: initial.outputs.map((l) => ({ ...l, text: l.expectedQty ? pdNum(l.expectedQty) : "", ref: l.refValue ? pdNum(l.refValue) : "" })),
  }));
  const [newItem, setNewItem] = useState(false);
  const [asking, setAsking] = useState(false);
  const Confirm = window.ConfirmDialog;
  const set = (patch) => setR({ ...r, ...patch });
  const setLine = (key, i, patch) => set({ [key]: r[key].map((l, k) => (k === i ? { ...l, ...patch } : l)) });
  const produced = d.items.filter((i) => i.itemKind === "transformed");
  const cost = recipeCost({ inputs: r.inputs.map((l) => ({ itemId: l.itemId, qty: pdParse(l.text) })) }, d.byId);
  const main = r.outputs[0];
  const mainQty = main ? pdParse(main.text) : 0;
  const noCost = r.inputs.filter((l) => !(d.byId.get(l.itemId)?.cost > 0.01));
  const problem = r.outputs.length === 0 ? "Diga o que a receita produz"
    : r.outputs.some((l) => !(pdParse(l.text) > 0)) ? "Diga quanto rende um lote"
    : r.inputs.length === 0 ? "Coloque os insumos"
    : r.inputs.some((l) => !(pdParse(l.text) > 0)) ? "Falta a quantidade de um insumo" : null;

  const save = async () => {
    const { data, error } = await dbSaveProductionRecipe(d.tid, {
      id: r.id, teamIds: r.teamIds, name: r.name.trim() || d.byId.get(main.itemId)?.name || "Receita", notes: r.notes.trim(), storage: r.storage,
      shelfDays: pdParse(r.shelfDays), shelfFrozenDays: pdParse(r.shelfFrozenDays),
      inputs: r.inputs.map((l) => ({ itemId: l.itemId, qty: pdParse(l.text), unit: d.byId.get(l.itemId)?.unit || l.unit })),
      outputs: r.outputs.map((l) => ({ itemId: l.itemId, expectedQty: pdParse(l.text), refValue: pdParse(l.ref) })),
    });
    if (pdFail(error, "A receita não foi salva")) return;
    pdToast("Receita salva.");
    await d.reload();
    if (!r.id && data?.id) onClose();
  };
  const remove = async () => {
    const { error } = await dbDeleteProductionRecipe(r.id);
    setAsking(false);
    if (pdFail(error, "A receita não foi excluída")) return;
    pdToast("Receita excluída. As produções antigas continuam no histórico.");
    onClose();
    await d.reload();
  };
  const del = (key, i, name) => <PdBtn size="i" title={`Tirar ${name}`} onClick={() => set({ [key]: r[key].filter((_, k) => k !== i) })}><I.X size={16} /></PdBtn>;

  return (
    <article className={m ? undefined : "pd-box"} style={{ padding: m ? 0 : 22, display: "grid", gap: 24 }}>
      <label className="pd-lab">Nome da receita<input className="pd-fld" style={{ fontSize: 18, fontWeight: 600, height: 50 }} value={r.name} onChange={(e) => set({ name: e.target.value })} placeholder="Ex.: Carne de sol porcionada" /></label>
      {d.teams.length > 0 && <div className="pd-lab">Equipes que fazem
        <div className="pd-row pd-wrap" style={{ gap: 8 }}>{d.teams.map((t) => { const on = r.teamIds.includes(t.id); return <PdBtn key={t.id} pressed={on} variant={on ? "primary" : undefined} onClick={() => set({ teamIds: on ? r.teamIds.filter((x) => x !== t.id) : [...r.teamIds, t.id] })}>{t.name}</PdBtn>; })}</div>
        {!d.teams.some((t) => r.teamIds.includes(t.id)) && <span className="sm">Nenhuma marcada: aparece para todas.</span>}
      </div>}
      {r.skipped?.length > 0 && <PdStatus tone="warn">Ficaram de fora porque não estão ligados ao estoque ou falta o peso da unidade: {r.skipped.join(", ")}. Coloque abaixo.</PdStatus>}

      <section>
        <h3 className="t2">Um lote rende</h3>
        {r.prepYield && <p className="sm">No preparo da Ficha técnica: {r.prepYield}</p>}
        <div style={{ display: "grid", gap: 8, margin: "10px 0" }}>
          {r.outputs.map((l, i) => {
            const it = d.byId.get(l.itemId);
            return (
              <div key={l.itemId} className="pd-row pd-wrap">
                <span className="grow k" style={{ minWidth: 120 }}><b className="b">{it?.name || "Item removido"}</b><br /><span className="sm">{pdPortion(it)}</span></span>
                <input className="pd-fld r" style={{ width: 96 }} inputMode="decimal" value={l.text} onChange={(e) => setLine("outputs", i, { text: e.target.value })} placeholder="20" aria-label={`Quanto rende de ${it?.name}`} />
                <span style={{ width: 58 }}>{it?.unit === "un" ? "porções" : it?.unit}</span>
                {r.outputs.length > 1 && <label className="pd-row" style={{ gap: 6 }} title="Divide o custo do lote entre os itens"><span className="sm">Vale R$</span><input className="pd-fld r" style={{ width: 88 }} inputMode="decimal" value={l.ref} onChange={(e) => setLine("outputs", i, { ref: e.target.value })} placeholder="0" aria-label={`Valor de referência de ${it?.name}`} /></label>}
                {del("outputs", i, it?.name)}
              </div>
            );
          })}
        </div>
        <div className="pd-row pd-wrap">
          <div style={{ flex: "1 1 220px" }}><Picker m={m} items={produced} value="" disabledIds={r.outputs.map((l) => l.itemId)} placeholder={r.outputs.length ? "Sai mais alguma coisa?" : "Escolha o que sai pronto"}
            onChange={(id) => set({ outputs: [...r.outputs, { itemId: id, text: "", ref: "" }], name: r.name || d.byId.get(id)?.name || "" })} /></div>
          <PdBtn icon="Plus" onClick={() => setNewItem(true)}>Item novo</PdBtn>
        </div>
      </section>

      <section>
        <h3 className="t2">Vai em cada lote</h3>
        <div className="pd-div" style={{ margin: "6px 0 10px" }}>
          {r.inputs.map((l, i) => {
            const it = d.byId.get(l.itemId);
            return (
              <div key={l.itemId} className="pd-row" style={{ padding: "8px 0" }}>
                <span className="grow k">{it?.name || "Insumo removido"}<br /><span className="sm">{it?.cost > 0.01 ? pdMoney(pdParse(l.text) * it.cost) : "Sem custo no estoque"}</span></span>
                <input className="pd-fld r" style={{ width: 96 }} inputMode="decimal" value={l.text} onChange={(e) => setLine("inputs", i, { text: e.target.value })} aria-label={`Quantidade de ${it?.name}`} />
                <span style={{ width: 24 }}>{it?.unit || l.unit}</span>
                {del("inputs", i, it?.name)}
              </div>
            );
          })}
        </div>
        <Picker m={m} items={d.items.filter((i) => !r.outputs.some((o) => o.itemId === i.id))} value="" disabledIds={r.inputs.map((l) => l.itemId)} placeholder="Colocar insumo"
          onChange={(id) => set({ inputs: [...r.inputs, { itemId: id, text: "", unit: d.byId.get(id)?.unit }] })} />
        <div className="pd-kv" style={{ borderTop: "1px solid var(--line)", marginTop: 14 }}>
          <span>{r.outputs.length === 1 && mainQty > 0 ? `Custo por porção (lote ${pdMoney(cost)})` : "Custo do lote"}</span>
          <b className="t2">{pdMoney(r.outputs.length === 1 && mainQty > 0 ? cost / mainQty : cost)}</b>
        </div>
        {noCost.length > 0 && r.inputs.length > 0 && <PdStatus tone="warn">{noCost.length === 1 ? "1 insumo está" : `${noCost.length} insumos estão`} sem custo no estoque. O custo da porção vai sair menor que o real.</PdStatus>}
      </section>

      <section>
        <h3 className="t2" style={{ marginBottom: 10 }}>Validade</h3>
        <div className="pd-row pd-wrap" style={{ gap: 16, alignItems: "end" }}>
          {r.storage !== "ambiente" ? <>
            <label className="pd-lab">Refrigerado (dias)<input className="pd-fld" style={{ width: 130 }} inputMode="numeric" value={r.shelfDays} onChange={(e) => set({ shelfDays: e.target.value })} placeholder="Ex.: 3" /></label>
            <label className="pd-lab">Congelado (dias)<input className="pd-fld" style={{ width: 130 }} inputMode="numeric" value={r.shelfFrozenDays} onChange={(e) => set({ shelfFrozenDays: e.target.value })} placeholder="Ex.: 90" /></label>
          </> : <label className="pd-lab">Fora da geladeira (dias)<input className="pd-fld" style={{ width: 150 }} inputMode="numeric" value={r.shelfDays} onChange={(e) => set({ shelfDays: e.target.value })} placeholder="Ex.: 30" /></label>}
          <div className="pd-lab">Costuma guardar<PdSeg label="Costuma guardar" value={r.storage} onChange={(k) => set({ storage: k })} options={[{ id: "refrigerado", label: "Refrigerado" }, { id: "congelado", label: "Congelado" }, { id: "ambiente", label: "Ambiente" }]} /></div>
        </div>
        {r.storage !== "ambiente" && pdParse(r.shelfDays) > MAX_CHILLED_DAYS && <div style={{ marginTop: 10 }}><PdStatus tone="warn">A Anvisa (RDC 216) limita o refrigerado a {MAX_CHILLED_DAYS} dias a 4 °C. Confirme o prazo com o responsável técnico.</PdStatus></div>}
      </section>

      <label className="pd-lab">Modo de preparo<textarea className="pd-fld" rows={5} value={r.notes || ""} onChange={(e) => set({ notes: e.target.value })} placeholder="Um passo por linha" /></label>

      <div className="pd-row pd-wrap" style={{ justifyContent: "flex-end" }}>
        {r.id && <PdBtn size="g" variant="ghost" onClick={() => setAsking(true)}>Excluir</PdBtn>}
        <span className="grow" />
        <PdBtn size="g" variant="primary" disabled={!!problem} onClick={save} full={m}>{problem || "Salvar receita"}</PdBtn>
      </div>
      <Confirm open={asking} title="Excluir esta receita?" confirmLabel="Excluir" message="O item continua no estoque e o histórico de produção fica guardado." onConfirm={remove} onCancel={() => setAsking(false)} />
      {newItem && <NewProducedSheet d={d} m={m} name={r.name} onClose={() => setNewItem(false)}
        onDone={async (item) => { await d.reload(); setNewItem(false); setR((cur) => ({ ...cur, name: cur.name || item.name, outputs: [...cur.outputs, { itemId: item.id, text: "", ref: "" }] })); }} />}
    </article>
  );
}

function NewProducedSheet({ d, m, name: startName, onClose, onDone }) {
  const [name, setName] = useState(startName || "");
  const [unit, setUnit] = useState("un");
  const [grams, setGrams] = useState("");
  const [min, setMin] = useState("");
  const [max, setMax] = useState("");
  const [cat, setCat] = useState(() => d.categories.find((c) => /produ[cç]/i.test(c.name))?.id || "");
  const twin = d.items.find((i) => i.name.trim().toLowerCase() === name.trim().toLowerCase());
  const go = async () => {
    const g = unit === "un" ? pdParse(grams) : 0;
    const { data, error } = await dbInsertStockItem(d.tid, {
      name: name.trim(), unit, itemKind: "transformed", qty: 0, cost: 0, catId: cat || null,
      portionQty: g > 0 ? g / 1000 : null, portionUnit: g > 0 ? "kg" : null, reorder: pdParse(min), max: pdParse(max) || null,
    });
    if (pdFail(error, "O item não foi criado")) return;
    await onDone(data);
  };
  return (
    <PdSheet m={m} width={560} title="Item novo no estoque" onClose={onClose}
      footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" disabled={!name.trim() || !!twin} onClick={go}>Criar item</PdBtn></>}>
      <div style={{ display: "grid", gap: 16 }}>
        <label className="pd-lab">Nome<input className="pd-fld" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Carne de sol 200 g" /></label>
        {twin && <PdStatus tone="warn">Já existe um item com esse nome. Use ele em "Já existem no estoque".</PdStatus>}
        <div className="pd-lab">Conta por<PdSeg label="Conta por" value={unit} onChange={setUnit} options={[{ id: "un", label: "Porção ou pote" }, { id: "kg", label: "Quilo" }, { id: "l", label: "Litro" }]} /></div>
        <div style={{ display: "grid", gridTemplateColumns: m ? "1fr" : "repeat(3, 1fr)", gap: 16 }}>
          {unit === "un" && <label className="pd-lab">Peso da porção (g)<input className="pd-fld" inputMode="decimal" value={grams} onChange={(e) => setGrams(e.target.value)} placeholder="200" /></label>}
          <label className="pd-lab">Mínimo<input className="pd-fld" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder="0" /></label>
          <label className="pd-lab">Máximo<input className="pd-fld" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="0" /></label>
        </div>
        <label className="pd-lab">Categoria<select className="pd-fld" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Sem categoria</option>{d.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
    </PdSheet>
  );
}

// ---------------------------------------------------------------------
// Resultado: rendeu quanto devia? onde o dinheiro escapou?
// ---------------------------------------------------------------------
export function ProdResultado({ d, m }) {
  const [month, setMonth] = useState(isoDay().slice(0, 7));
  const [x, setX] = useState(null); // { orders, moves, div }
  const [pick, setPick] = useState(null);
  useEffect(() => {
    let dead = false;
    setX(null);
    const from = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1);
    (async () => {
      const [o, mv, dv] = await Promise.all([
        dbListProductionOrders(d.tid, { limit: 1000 }),
        dbListStockMovements(d.tid, from.toISOString(), to.toISOString(), { limit: 50000 }),
        dbSupplyDivergences(d.tid),
      ]);
      if (dead) return;
      pdFail(o.error || mv.error, "O resultado não carregou por completo");
      setX({ orders: o.data || [], moves: mv.data || [], div: dv.data?.lines || [] });
    })();
    return () => { dead = true; };
  }, [d.tid, month]);

  const nav = <PdMonthNav month={month} onChange={setMonth} />;
  if (!x) return <>{nav}<window.PageLoading label="Carregando resultado…" variant="table" /></>;

  const closed = x.orders.filter((o) => o.status === "completed" && isoDay(o.completedAt).startsWith(month));
  const mine = (o) => !d.team || o.teamId === d.team;
  const done = closed.filter(mine);
  const yields = yieldByItem(done);
  const made = new Set(d.items.filter((i) => i.itemKind === "transformed" && !d.foreignItems.has(i.id)).map((i) => i.id));
  const loss = (ok) => x.moves.filter((v) => made.has(v.itemId) && (v.kind === "loss" || v.kind === "expiration") && ok(v)).reduce((s, v) => s + Math.abs(v.delta) * (v.unitCost || d.byId.get(v.itemId)?.cost || 0), 0);
  const expired = (v) => v.lossReason === "vencido" || v.kind === "expiration";
  const causes = [
    ["Rendeu menos que o esperado", yields.reduce((s, y) => s + y.lost, 0)],
    ["Venceu antes de usar", loss(expired)],
    d.team ? null : ["Diferença no recebimento", x.div.filter((l) => l.fromTenantId === d.tid && l.deltaValue < 0 && isoDay(l.receivedAt).startsWith(month)).reduce((s, l) => s - l.deltaValue, 0)],
    ["Queimou, caiu ou contaminou", loss((v) => !expired(v))],
  ].filter(Boolean).sort((a, b) => b[1] - a[1]);
  const byTeam = d.team ? [] : d.teams.map((t) => {
    const own = closed.filter((o) => o.teamId === t.id), y = yieldByItem(own);
    const exp = y.reduce((s, v) => s + v.expected, 0);
    return { ...t, runs: own.length, cost: own.reduce((s, o) => s + (o.totalInputCost || 0), 0), lost: y.reduce((s, v) => s + v.lost, 0), pct: exp > 0 ? Math.round(y.reduce((s, v) => s + (v.got / v.expected), 0) / y.length * 100) : null };
  }).filter((t) => t.runs > 0);
  const total = causes.reduce((s, c) => s + c[1], 0);

  const costs = new Map();
  for (const o of x.orders) if (o.status === "completed" && mine(o)) for (const l of o.outputs) if (l.unitCost > 0) {
    if (!costs.has(l.itemId)) costs.set(l.itemId, []);
    costs.get(l.itemId).push({ at: o.completedAt, v: l.unitCost });
  }
  const names = [...costs.entries()].filter(([, v]) => v.length > 1).sort((a, b) => b[1].length - a[1].length).slice(0, 6).map(([id]) => id);
  const sel = names.includes(pick) ? pick : names[0];

  return (
    <>
      {nav}
      {done.length === 0 && total === 0 ? <PdEmpty title="Nenhuma produção fechada neste mês">O resultado aparece quando as porções forem contadas em Hoje.</PdEmpty> : (
        <div className="pd-cols" style={{ gridTemplateColumns: "minmax(0, 1fr) 400px", alignItems: "stretch", gap: 24 }}>
          <section className="pd-box pd-scroll" style={{ paddingTop: 16 }}>
            <h3 className="t2" style={{ padding: "0 16px 8px" }}>Rendimento: o que saiu contra o que devia sair</h3>
            <table className="pd-tb">
              <thead><tr><th>Item</th><th className="r pd-hide">Esperado</th><th className="r pd-hide">Saiu</th><th style={{ width: "28%" }} aria-label="Real sobre o esperado" /><th className="r" aria-label="Porcentagem" /></tr></thead>
              <tbody>{yields.map((y) => (
                <tr key={y.itemId}><th style={{ fontSize: 15, height: 48 }}>{y.name}<br /><span className="sm" style={{ fontWeight: 400 }}>{y.runs === 1 ? "1 produção" : `${y.runs} produções`}</span></th>
                  <td className="r pd-hide">{pdNum(y.expected, 1)}</td><td className="r k pd-hide">{pdNum(y.got, 1)}</td>
                  <td><PdMeter pct={y.pct} /></td>
                  <td className="r"><PdChip tone={y.pct >= 97 ? "ok" : y.pct >= 92 ? "warn" : "crit"}>{y.pct}%</PdChip></td></tr>
              ))}</tbody>
            </table>
          </section>
          <section className="pd-box pd-pad">
            <h3 className="t2">Dinheiro perdido</h3>
            <p className="big" style={{ margin: "4px 0 10px" }}>{pdMoney(total)}</p>
            <div className="pd-div" style={{ borderTop: "1px solid var(--line)" }}>
              {causes.map(([label, v]) => (
                <div key={label} style={{ padding: "10px 0 12px" }}><p className="pd-row" style={{ justifyContent: "space-between", fontSize: 15 }}><span className="k">{label}</span><b className="b">{pdMoney(v)}</b></p>
                  <div style={{ marginTop: 6 }}><PdMeter pct={causes[0][1] > 0 ? (v / causes[0][1]) * 100 : 0} tone="crit" /></div></div>
              ))}
            </div>
          </section>
        </div>
      )}
      {byTeam.length > 0 && (
        <section className="pd-box pd-scroll" style={{ marginTop: 20, paddingTop: 16 }}>
          <h3 className="t2" style={{ padding: "0 16px 8px" }}>Por equipe</h3>
          <table className="pd-tb">
            <thead><tr><th>Equipe</th><th className="r">Produções</th><th className="r pd-hide">Insumos usados</th><th className="r">Perda no rendimento</th><th className="r">Rendimento</th></tr></thead>
            <tbody>{byTeam.map((t) => (
              <tr key={t.id}><th style={{ fontSize: 15, height: 48 }}>{t.name}</th><td className="r">{t.runs}</td><td className="r pd-hide">{pdMoney(t.cost)}</td><td className="r">{pdMoney(t.lost)}</td>
                <td className="r">{t.pct == null ? "—" : <PdChip tone={t.pct >= 97 ? "ok" : t.pct >= 92 ? "warn" : "crit"}>{t.pct}%</PdChip>}</td></tr>
            ))}</tbody>
          </table>
        </section>
      )}
      {sel && (
        <section className="pd-box pd-pad" style={{ marginTop: 20 }}>
          <div className="pd-row pd-wrap" style={{ marginBottom: 10 }}>
            <h3 className="t2 grow">Custo por porção</h3>
            {names.map((id) => <PdBtn key={id} pressed={id === sel} variant={id === sel ? "primary" : undefined} onClick={() => setPick(id)}>{d.byId.get(id)?.name || "Item removido"}</PdBtn>)}
          </div>
          <CostLine points={costs.get(sel).slice(0, 24).reverse()} m={m} />
        </section>
      )}
    </>
  );
}

function CostLine({ points, m }) {
  const W = m ? 340 : 1000, H = 190, L = 64, B = 26;
  const vals = points.map((p) => p.v);
  const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.2 || hi * 0.1 || 1;
  const x = (i) => L + 8 + (i * (W - L - 24)) / Math.max(points.length - 1, 1);
  const y = (v) => 14 + (1 - (v - (lo - pad)) / (hi - lo + 2 * pad)) * (H - B - 20);
  const last = points[points.length - 1], first = points[0];
  const diff = Math.round(((last.v - first.v) / first.v) * 100);
  return (
    <>
      <p>{pdMoney(last.v)} na última produção{diff ? `, ${Math.abs(diff)}% ${diff > 0 ? "mais cara" : "mais barata"} que em ${pdDate(first.at)}` : ""}.</p>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Custo por porção ao longo das produções" style={{ display: "block", marginTop: 8 }}>
        {[lo, hi].map((v, i) => (i && hi === lo ? null : <g key={i}><line x1={L} x2={W} y1={y(v)} y2={y(v)} stroke="var(--line)" /><text x="0" y={y(v) + 4} fontSize="12.5" fill="var(--fg-2)">{pdMoney(v)}</text></g>))}
        <polyline points={points.map((p, i) => `${x(i)},${y(p.v)}`).join(" ")} fill="none" stroke="var(--accent-bright)" strokeWidth="2.5" strokeLinejoin="round" />
        {points.map((p, i) => <circle key={i} cx={x(i)} cy={y(p.v)} r="4.5" fill="var(--accent-bright)" stroke="var(--bg-1)" strokeWidth="2"><title>{`${pdDate(p.at)}: ${pdMoney(p.v)}`}</title></circle>)}
        <text x={x(0)} y={H - 4} fontSize="12.5" fill="var(--fg-2)">{pdDate(first.at).slice(0, 5)}</text>
        <text x={W - 4} y={H - 4} fontSize="12.5" textAnchor="end" fill="var(--fg-2)">{pdDate(last.at).slice(0, 5)}</text>
      </svg>
    </>
  );
}

// ---------------------------------------------------------------------
// Moldura: qual seção mostrar. O QR da etiqueta abre #/producao?lote=CÓDIGO.
// ---------------------------------------------------------------------
export const prodLotFromUrl = () => new URLSearchParams(window.location.hash.split("?")[1] || "").get("lote") || "";
export function ProdView({ view, d, m, goTo, lot }) {
  const Section = { hoje: ProdHoje, agenda: ProdAgenda, lotes: ProdLotes, receitas: ProdReceitas, resultado: ProdResultado }[view];
  const [saved, setSaved] = useState(readTeam);
  const team = d.teams.some((t) => t.id === saved) ? saved : null;
  const mine = useMemo(() => ({ ...forTeam(d, team), team, allRecipes: d.recipes }), [d, team]);
  return (
    <>
      <TeamBar d={d} m={m} team={team} onPick={(id) => { saveTeam(id); setSaved(id); }} />
      <Section key={team || "todas"} d={mine} m={m} goTo={goTo} initialQuery={lot} />
    </>
  );
}

function Production() {
  const d = useProducao();
  const [lot] = useState(prodLotFromUrl);
  const [view, setView] = useState(lot ? "lotes" : "hoje");
  if (d.loading) return <PageLoading label="Carregando produção…" variant="table" />;
  if (d.offline || !d.tid) return <ProdOffline />;
  return (
    <>
      <CkPageHead title="Produção" />
      <CkTabs tabs={PROD_TABS} value={view} onChange={setView} />
      <div className="pd"><div className="pd-body"><ProdView view={view} d={d} goTo={setView} lot={lot} /></div></div>
    </>
  );
}

window.Production = Production;

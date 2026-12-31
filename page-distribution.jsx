// Distribuição · do pedido da unidade até a conferência na chegada.
// Central: Entregas (com Separar) · Unidades · Contas.
// Unidade: Pedir · Receber · Contas. O mesmo módulo mostra o lado certo.
// O celular usa as mesmas seções: page-mobile-distribution.jsx só muda a moldura.
import { LOAD_WEEK, orderWindows, suggestOrder, upcomingLoadDates } from "./lib-supply-load.js";
import { isoDay, addDays, parseDay, pickLot, lotStatus, consolidateOrders, dayText, round3 } from "./lib-production.js";
import {
  pdParse, pdNum, pdMoney, pdItems, pdQty, pdElapsed, pdDate, pdDateLong, pdDateShort, pdTime,
  pdToast, pdFail, PdBtn, PdChip, PdStatus, PdMeter, PdFio, PdStepper, PdSeg, PdEmpty, PdMonthNav, PdSheet,
  pdPrintManifest,
} from "./pd-kit.jsx";

const TAB = {
  entregas: { id: "entregas", label: "Entregas" }, unidades: { id: "unidades", label: "Unidades" }, contas: { id: "contas", label: "Contas" },
  pedir: { id: "pedir", label: "Pedir" }, receber: { id: "receber", label: "Receber" }, extrato: { id: "extrato", label: "Minha conta" },
};

// ---------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------
export function useDistribuicao() {
  const db = window.useDbStatus();
  const [s, setS] = useState({ loading: true });

  const reload = async () => {
    const ctx = await dbGetCurrentContext();
    const tid = ctx?.tenant?.id;
    if (!tid) return setS({ loading: false });
    const isCentral = ctx.tenant.kind === "distribution_center";
    const [ov, iRes, tRes, rRes, lotRes] = await Promise.all([
      dbSupplyOverview(tid), dbListStockItems(tid), dbSupplyListTransfers(tid), dbSupplyListRequests(tid), dbListStockLots(tid),
    ]);
    const failed = [ov, iRes, tRes, rRes, lotRes].find((r) => r?.error);
    if (failed) pdFail(failed.error, "A Distribuição não carregou por completo");
    const nets = (ov.data?.asMember || []).filter((n) => n.status === "active");
    const net = nets[0] || null;
    const [units, delivery, myDelivery, lines] = await Promise.all([
      isCentral ? dbSupplyUnitsSummary(tid) : { data: [] },
      isCentral ? dbSupplyDelivery(tid) : { data: {} },
      net ? dbSupplyDelivery(net.centralId, tid) : { data: {} },
      net ? dbSupplyOrderLines(net.centralId, tid) : { data: [] },
    ]);
    pdFail(units.error || lines.error, "As unidades não carregaram");
    const items = iRes?.data || [];
    const lots = lotRes?.data || [];
    setS({
      loading: false, tid, uid: ctx.user?.id, unitName: ctx.tenant.name, isCentral,
      code: ov.data?.tenant?.supplyCode, members: ov.data?.asCentral || [],
      invites: (ov.data?.asMember || []).filter((n) => n.status === "invited"), net,
      items, byId: new Map(items.map((i) => [i.id, i])), lots, lotById: new Map(lots.map((l) => [l.id, l])),
      transfers: tRes?.data || [], requests: rRes?.data || [],
      units: units.data || [], delivery: delivery.data || {}, myDelivery: myDelivery.data?.[tid] || null, lines: lines.data || [],
    });
  };

  useEffect(() => {
    if (db.state === "checking") return;
    if (!db.isOnline) { setS({ loading: false, offline: true }); return; }
    reload();
  }, [db.state, db.isOnline]);

  return { ...s, reload };
}

export function distTabs(d) {
  const tabs = d.isCentral ? [TAB.entregas, TAB.unidades, TAB.contas] : [];
  const toReceive = d.transfers.filter((t) => t.toTenantId === d.tid && t.status === "sent").length;
  if (d.net) tabs.push(TAB.pedir, { ...TAB.receber, count: toReceive || undefined }, d.isCentral ? { ...TAB.extrato } : { ...TAB.extrato, label: "Contas" });
  else if (d.isCentral && toReceive) tabs.push({ ...TAB.receber, count: toReceive });
  return tabs;
}

export const DistOffline = () => <div className="pd"><div className="pd-body"><PdEmpty title="Sem conexão com o banco">A Distribuição volta assim que a conexão voltar.</PdEmpty></div></div>;

const goHash = (slug) => { window.location.hash = `/${slug}`; };
const fmtCode = (c) => (c && c.length === 8 ? `${c.slice(0, 4)} ${c.slice(4)}` : c || "—");
const Picker = ({ m, items, value = "", onChange, disabledIds, placeholder }) => {
  const C = m ? window.MStockPicker : window.StockItemPicker; // carregam depois deste arquivo
  return <C items={items} value={value} onChange={onChange} disabledIds={disabledIds} placeholder={placeholder} />;
};
const diffLines = (t) => t.items.filter((i) => i.receivedQty != null && Math.abs(i.receivedQty - i.qty) > 0.0001);
const REASONS = [{ id: "faltou", label: "Não veio" }, { id: "avaria", label: "Chegou avariado" }, { id: "contagem", label: "Erro de contagem" }, { id: "outro", label: "Outro" }];
const reasonLabel = (id) => (id === "sobra" ? "Veio a mais" : REASONS.find((r) => r.id === id)?.label || "Sem motivo");

// Convite recebido de uma central; aparece em qualquer aba.
function Invites({ d }) {
  const answer = async (inv, yes) => {
    const { error } = await dbSupplyRespondInvite(inv.centralId, d.tid, yes);
    if (pdFail(error, "O convite não foi respondido")) return;
    pdToast(yes ? `Sua unidade agora recebe de ${inv.centralName}.` : "Convite recusado.");
    await d.reload();
  };
  return d.invites.map((inv) => (
    <div key={inv.centralId} className="pd-box pd-pad pd-row pd-wrap" style={{ marginBottom: 16, borderColor: "var(--accent-line)" }}>
      <p className="t3 grow">{inv.centralName} quer abastecer a sua unidade.</p>
      <PdBtn onClick={() => answer(inv, false)}>Recusar</PdBtn>
      <PdBtn variant="primary" onClick={() => answer(inv, true)}>Aceitar</PdBtn>
    </div>
  ));
}

// =====================================================================
// CENTRAL · Entregas
// =====================================================================
const NO_DATE = "sem-data";
// Etapa de cada unidade no dia: 0 pedido, 1 produzir, 2 separar, 3 enviar, 4 conferir, 5 feito.
function unitStage({ request, transfer, short }) {
  if (transfer?.status === "received") return { step: transfer.divergenceValue || diffLines(transfer).length ? 4 : 5, problem: diffLines(transfer).length > 0 };
  if (transfer?.status === "sent") return { step: 4 };
  if (transfer) return { step: 2 };
  if (!request) return { step: 0 };
  return short.length ? { step: 1 } : { step: 2 };
}

export function DistEntregas({ d, m, goTo }) {
  const today = isoDay();
  const [byItem, setByItem] = useState(false);
  const [loading, setLoading] = useState(null);   // transferência em separação
  const [sending, setSending] = useState(false);
  const active = d.members.filter((x) => x.status === "active");

  const requests = d.requests.filter((r) => r.supplierTenantId === d.tid && (r.status === "pending" || r.status === "approved" || r.status === "fulfilled"));
  const outgoing = d.transfers.filter((t) => t.fromTenantId === d.tid && t.status !== "cancelled");
  const dateOf = (x) => x.deliveryDate || (x.sentAt ? isoDay(x.sentAt) : null) || (d.requests.find((r) => r.id === x.requestId)?.deliveryDate) || NO_DATE;
  const openReq = requests.filter((r) => r.status !== "fulfilled" && !outgoing.some((t) => t.requestId === r.id && t.status !== "draft"));

  const dates = useMemo(() => {
    const set = new Set();
    for (const u of active) for (const x of upcomingLoadDates(d.delivery[u.tenantId]?.loadDays, new Date(), 3)) set.add(isoDay(x));
    for (const r of openReq) if (!r.deliveryDate || r.deliveryDate >= today) set.add(r.deliveryDate || NO_DATE);
    for (const t of outgoing) { const x = dateOf(t); if (x >= today && x !== NO_DATE) set.add(x); if (t.status === "draft" && x === NO_DATE) set.add(x); }
    if (set.size === 0) set.add(today);
    return [...set].sort((a, b) => (a === NO_DATE ? -1 : b === NO_DATE ? 1 : a.localeCompare(b))).slice(0, 7);
  }, [d]);
  const [picked, setPicked] = useState(null);
  const date = dates.includes(picked) ? picked : dates.find((x) => openReq.some((r) => dateOf(r) === x)) || dates[0];

  if (loading) {
    const t = d.transfers.find((x) => x.id === loading);
    if (t?.status === "draft") return <DistSeparar d={d} m={m} transfer={t} onBack={() => setLoading(null)} />;
  }
  if (active.length === 0) {
    return <PdEmpty title="Nenhuma unidade na rede" action={<PdBtn size="g" variant="primary" onClick={() => goTo("unidades")}>Incluir unidade</PdBtn>}>Inclua a primeira unidade para ela poder pedir e você separar a carga.</PdEmpty>;
  }

  const dayReq = openReq.filter((r) => dateOf(r) === date);
  const board = consolidateOrders(dayReq, d.items);
  const missingById = new Map(board.filter((b) => b.missing > 0).map((b) => [b.itemId, b.missing]));
  const weekday = date === NO_DATE ? null : parseDay(date).getDay();

  const start = async (request) => {
    const lines = request.items.map((l) => {
      const have = Math.max(d.byId.get(l.supplierItemId)?.qty || 0, 0);
      return { fromItemId: l.supplierItemId, name: d.byId.get(l.supplierItemId)?.name || l.name, qty: Math.min(l.qty, have), orderedQty: l.qty, unit: l.unit };
    });
    const { data, error } = await dbSupplyCreateTransfer({ centralId: request.centralId, fromTenantId: d.tid, toTenantId: request.requesterTenantId, requestId: request.id, deliveryDate: request.deliveryDate, notes: request.notes, items: lines });
    if (error) { if (data?.id) await dbSupplyDeleteTransfer(data.id); pdFail(error, "A separação não começou"); return; }
    if (request.status === "pending") pdFail((await dbSupplyUpdateRequestStatus(request.id, "approved", { userId: d.uid })).error, "O pedido não mudou para Separando");
    await d.reload();
    setLoading(data.id);
  };
  // Sem pedido da unidade: a central monta pela falta e pelo consumo.
  const startFromStock = async (unit) => {
    const { data: lines, error } = await dbSupplyOrderLines(d.tid, unit.tenantId);
    if (pdFail(error, "O estoque da unidade não carregou")) return;
    const cfg = d.delivery[unit.tenantId] || {};
    const when = date === NO_DATE ? null : parseDay(date);
    const items = lines.map((l) => ({ l, need: suggestOrder(l, { loadDays: cfg.loadDays, loadDate: when }) })).filter((x) => x.need > 0)
      .map(({ l, need }) => ({ fromItemId: l.centralItemId, name: l.name, orderedQty: need, qty: Math.min(need, Math.max(d.byId.get(l.centralItemId)?.qty || 0, 0)), unit: l.unit }));
    if (items.length === 0) { pdToast(`${unit.name} está abastecida, nada para mandar.`); return; }
    const res = await dbSupplyCreateTransfer({ centralId: d.tid, fromTenantId: d.tid, toTenantId: unit.tenantId, deliveryDate: date === NO_DATE ? null : date, items });
    if (res.error) { if (res.data?.id) await dbSupplyDeleteTransfer(res.data.id); pdFail(res.error, "A carga não foi montada"); return; }
    await d.reload();
    setLoading(res.data.id);
  };

  const cards = active.map((u) => {
    const mine = outgoing.filter((t) => t.toTenantId === u.tenantId && dateOf(t) === date);
    const transfer = mine.find((t) => t.status === "draft") || mine[0] || null;
    const request = transfer?.status === "draft" ? null : dayReq.find((r) => r.requesterTenantId === u.tenantId) || null;
    const delivers = weekday != null && (d.delivery[u.tenantId]?.loadDays || []).includes(weekday);
    if (!transfer && !request && !delivers) return null;
    const short = (request?.items || []).filter((l) => missingById.has(l.supplierItemId)).map((l) => ({ name: l.name, qty: Math.min(l.qty, missingById.get(l.supplierItemId)), unit: l.unit }));
    return { u, request, transfer: request ? null : transfer, short };
  }).filter(Boolean);

  // O que ficou para trás: carga na rua, conferida com diferença, pedido vencido.
  const weekAgo = isoDay(addDays(new Date(), -7));
  const leftovers = [
    ...outgoing.filter((t) => dateOf(t) !== date && (t.status === "sent" || (t.status === "draft" && !dates.includes(dateOf(t))) || (t.status === "received" && diffLines(t).length && isoDay(t.receivedAt) >= weekAgo)))
      .map((t) => ({ key: t.id, name: t.toName, when: dateOf(t), transfer: t })),
    ...openReq.filter((r) => dateOf(r) !== NO_DATE && r.deliveryDate < today && !outgoing.some((t) => t.requestId === r.id)).map((r) => ({ key: r.id, name: r.requesterName, when: r.deliveryDate, request: r })),
  ];

  return (
    <>
      <div className="pd-row pd-wrap" style={{ gap: 14, marginBottom: 16 }}>
        <h2 className="t1 grow">{date === NO_DATE ? "Pedidos sem data de entrega" : `Entregas de ${pdDateLong(date)}`}</h2>
        <div className="pd-row pd-wrap" style={{ gap: 6 }}>
          {dates.map((x) => <PdBtn key={x} pressed={x === date} variant={x === date ? "primary" : undefined} onClick={() => setPicked(x)}>{x === NO_DATE ? "Sem data" : x === today ? "Hoje" : pdDateShort(x)}</PdBtn>)}
        </div>
        <PdSeg label="Ver" value={byItem} onChange={setByItem} options={[{ id: false, label: "Por unidade" }, { id: true, label: "Por item" }]} />
      </div>

      {byItem ? <ItemBoard d={d} m={m} board={board} units={active.filter((u) => dayReq.some((r) => r.requesterTenantId === u.tenantId))} /> : cards.length === 0 ? (
        <PdEmpty title="Nenhuma entrega neste dia" action={<PdBtn onClick={() => goTo("unidades")}>Ver dias de entrega</PdBtn>}>Os dias de entrega de cada unidade ficam em Unidades.</PdEmpty>
      ) : (
        <div className="pd-cards">{cards.map((c) => (
          <UnitCard key={c.u.tenantId} c={c} d={d} date={date} onSeparate={() => setLoading(c.transfer.id)} onStart={() => start(c.request)} onStock={() => startFromStock(c.u)} onItems={() => setByItem(true)} />
        ))}</div>
      )}

      <div className="pd-row pd-wrap" style={{ margin: "28px 0 12px" }}>
        <h2 className="t1 grow">{leftovers.length ? "Ainda abertas de outros dias" : ""}</h2>
        <PdBtn icon="Truck" onClick={() => setSending(true)}>Enviar sem pedido</PdBtn>
      </div>
      {leftovers.length > 0 && <div className="pd-box pd-div">{leftovers.map((x) => <OpenRow key={x.key} x={x} d={d} onStart={() => start(x.request)} onSeparate={() => setLoading(x.transfer.id)} />)}</div>}
      {sending && <SendSheet d={d} m={m} centralId={d.tid} dests={active.map((u) => ({ id: u.tenantId, name: u.name }))} onClose={() => setSending(false)} />}
    </>
  );
}

function UnitCard({ c, d, date, onSeparate, onStart, onStock, onItems }) {
  const { u, request, transfer, short } = c;
  const st = unitStage(c);
  const picked = transfer?.items.filter((i) => i.pickedAt).length || 0;
  const cfg = d.delivery[u.tenantId];
  const win = !request && !transfer && cfg && date !== NO_DATE ? orderWindows(cfg, new Date(), 7).find((w) => isoDay(w.date) === date) : null;
  let head, sub, body = null, actions;
  const print = () => pdPrintManifest(transfer, d.lotById);
  if (transfer?.status === "draft") {
    const lack = transfer.items.filter((i) => i.orderedQty != null && i.orderedQty > i.qty + 0.0001);
    head = `Separando ${picked} de ${transfer.items.length}`;
    sub = `Começou às ${pdTime(transfer.createdAt)}`;
    body = lack.map((i) => ({ name: i.name, note: `Faltam ${pdQty(i.orderedQty - i.qty, i.unit)}` }));
    actions = <PdBtn size="g" variant="primary" full onClick={onSeparate}>Continuar separação</PdBtn>;
  } else if (transfer?.status === "sent") {
    head = "A caminho"; sub = `Saiu ${dayText(isoDay(transfer.sentAt))} às ${pdTime(transfer.sentAt)}, ${pdItems(transfer.items.filter((i) => i.qty > 0).length)}`;
    actions = <PdBtn size="g" full icon="Print" onClick={print}>Imprimir romaneio</PdBtn>;
  } else if (transfer?.status === "received") {
    const df = diffLines(transfer);
    head = df.length ? `Recebido com ${df.length === 1 ? "1 diferença" : `${df.length} diferenças`}` : "Recebido, tudo certo";
    sub = `Conferido ${dayText(isoDay(transfer.receivedAt))} às ${pdTime(transfer.receivedAt)}`;
    body = df.map((i) => ({ name: i.name, note: `Enviado ${pdQty(i.qty, i.unit)}, chegou ${pdQty(i.receivedQty, i.unit)}` }));
    actions = <PdBtn size="g" full icon="Print" onClick={print}>Imprimir romaneio</PdBtn>;
  } else if (request) {
    head = short.length ? `Falta estoque para ${pdItems(short.length)}` : "Pronto para separar";
    sub = `Pedido ${request.isAuto ? "automático feito" : "enviado"} ${dayText(isoDay(request.requestedAt))} às ${pdTime(request.requestedAt)}`;
    body = short.map((s) => ({ name: s.name, note: `Faltam ${pdQty(s.qty, s.unit)}` }));
    if (request.notes) body.push({ name: `“${request.notes}”`, note: "" });
    actions = <>
      {short.length > 0 && <PdBtn size="g" full onClick={onItems}>Ver o que falta</PdBtn>}
      <PdBtn size="g" variant={short.length ? undefined : "primary"} full onClick={onStart}>{short.length ? "Separar o que tem" : "Separar"}</PdBtn>
    </>;
  } else {
    head = win ? `Aguardando pedido até ${dayText(isoDay(win.closesAt))}, ${pdTime(win.closesAt)}` : "Não mandou pedido";
    sub = win ? null : "O horário de pedir já passou";
    actions = <PdBtn size="g" full onClick={onStock}>Montar pelo estoque dela</PdBtn>;
  }
  return (
    <article className="pd-box pd-card">
      <h3 className="t1" style={{ fontSize: 20 }}>{u.name}</h3>
      <p>{transfer ? pdItems(transfer.items.length) : request ? `Pediu ${pdItems(request.items.length)}` : "Sem pedido para este dia"}</p>
      <div style={{ marginTop: 16 }}><PdFio step={st.step} problem={st.problem} /></div>
      <p className="t1" style={{ marginTop: 20 }}>{head}</p>
      {sub && <p style={{ fontSize: 15, marginTop: 4 }}>{sub}</p>}
      <div className="grow pd-div" style={{ margin: "12px 0 16px" }}>
        {(body || []).slice(0, 4).map((x, i) => <div key={i} className="pd-row" style={{ justifyContent: "space-between", padding: "6px 0" }}><span className="k">{x.name}</span><span className="r">{x.note}</span></div>)}
        {body?.length > 4 && <p style={{ padding: "6px 0" }}>e mais {body.length - 4}</p>}
      </div>
      <div style={{ display: "grid", gap: 8 }}>{actions}</div>
    </article>
  );
}

function OpenRow({ x, d, onStart, onSeparate }) {
  const t = x.transfer;
  const df = t?.status === "received" ? diffLines(t) : [];
  const [title, text, step] = !t ? ["Pedido não atendido", pdItems(x.request.items.length), 2]
    : t.status === "draft" ? ["Separação parada", pdItems(t.items.length), 2]
    : t.status === "sent" ? ["Ainda não conferida", `Saiu há ${pdElapsed(t.sentAt)}, ${pdItems(t.items.length)}`, 4]
    : [`Recebido com ${df.length === 1 ? "1 diferença" : `${df.length} diferenças`}`, df.map((i) => `${i.name}: ${reasonLabel(i.divergenceReason).toLowerCase()} (${pdNum(Math.abs(i.receivedQty - i.qty))})`).join(". "), 4];
  return (
    <article className="pd-open">
      <div><h3 className="t2">{x.name}</h3><p>{x.when === NO_DATE ? "Sem data" : pdDateShort(x.when)}</p></div>
      <div><p className="t2">{title}</p><p>{text}</p></div>
      <PdFio step={step} problem={df.length > 0} />
      {!t ? <PdBtn size="g" onClick={onStart}>Separar</PdBtn> : t.status === "draft" ? <PdBtn size="g" onClick={onSeparate}>Continuar</PdBtn>
        : <PdBtn size="g" icon="Print" onClick={() => pdPrintManifest(t, d.lotById)}>Romaneio</PdBtn>}
    </article>
  );
}

function ItemBoard({ d, m, board, units }) {
  if (board.length === 0) return <PdEmpty title="Nenhum pedido aberto neste dia">Quando as unidades pedirem, a soma aparece aqui item por item.</PdEmpty>;
  const action = (r) => (r.missing <= 0 ? <PdStatus>Tem tudo</PdStatus>
    : r.itemKind === "transformed" ? <PdBtn onClick={() => goHash("producao")}>Ver na Produção</PdBtn>
    : <PdBtn onClick={() => goHash("compras")}>Ir para Compras</PdBtn>);
  if (m) {
    return <div className="pd-box pd-div">{board.map((r) => (
      <div key={r.key} className="pd-pad" style={{ display: "grid", gap: 6 }}><p className="t3">{r.name}</p><p>Pediram {pdQty(r.total, r.unit)}, tem {pdQty(r.have, r.unit)}</p>
        {r.missing > 0 && <PdStatus tone="crit">Faltam {pdQty(r.missing, r.unit)}</PdStatus>}{r.missing > 0 && action(r)}</div>
    ))}</div>;
  }
  return (
    <div className="pd-box pd-scroll">
      <table className="pd-tb" style={{ minWidth: 700 }}>
        <thead><tr><th>Item</th>{units.map((u) => <th key={u.tenantId} className="r">{u.name}</th>)}<th className="r">Total</th><th className="r">Tem na central</th><th className="r">Falta</th><th /></tr></thead>
        <tbody>{board.map((r) => (
          <tr key={r.key}><th style={{ fontSize: 15, height: 56 }}>{r.name}</th>
            {units.map((u) => <td key={u.tenantId} className="r">{r.byUnit[u.tenantId] ? pdQty(r.byUnit[u.tenantId], r.unit) : ""}</td>)}
            <td className="r b">{pdQty(r.total, r.unit)}</td><td className="r">{pdQty(r.have, r.unit)}</td>
            <td className="r">{r.missing > 0 ? <PdChip tone="crit">{pdQty(r.missing, r.unit)}</PdChip> : ""}</td><td className="r">{action(r)}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

// ---------- Separar a carga ----------
function DistSeparar({ d, m, transfer, onBack }) {
  const [qty, setQty] = useState({}); // id → quantidade ajustada
  const [asking, setAsking] = useState(null); // 'send' | 'drop'
  const Confirm = window.ConfirmDialog;
  const pend = transfer.items.filter((i) => !i.pickedAt);
  const done = transfer.items.filter((i) => i.pickedAt);
  const qOf = (i) => qty[i.id] ?? i.qty;
  const lotOf = (i) => pickLot(d.lots, i.fromItemId);

  const pick = async (i, picked) => {
    const q = qOf(i);
    const lot = lotOf(i);
    // O lote só é fixado quando cobre tudo; senão o banco tira do que vence antes.
    const { error } = await dbSupplyPickItem(i.id, { qty: q, lotId: lot && lot.qtyLeft >= q ? lot.id : null, picked });
    if (!pdFail(error, "O item não foi marcado")) await d.reload();
  };
  const send = async () => {
    for (const i of pend) {
      const { error } = await dbSupplyPickItem(i.id, { qty: 0, lotId: null, picked: true });
      if (pdFail(error, "A carga não saiu")) return;
    }
    const { error } = await dbSupplySendTransfer(transfer.id, d.uid);
    setAsking(null);
    if (pdFail(error, "A carga não saiu")) { await d.reload(); return; }
    pdToast(`Carga de ${transfer.toName} a caminho. O estoque da central já baixou.`);
    const sent = { ...transfer, sentAt: new Date().toISOString(), items: transfer.items.map((i) => ({ ...i, qty: i.pickedAt ? i.qty : 0 })) };
    onBack();
    d.reload();
    await pdPrintManifest(sent, d.lotById);
  };
  const drop = async () => {
    const { error } = await dbSupplyDeleteTransfer(transfer.id);
    setAsking(null);
    if (pdFail(error, "A separação não foi desfeita")) return;
    onBack();
    await d.reload();
  };
  const add = async (id) => {
    const it = d.byId.get(id);
    const { error } = await dbSupplyAddTransferItems(transfer.id, [{ fromItemId: id, name: it.name, qty: 1, unit: it.unit }], transfer.items.length);
    if (!pdFail(error, "O item não entrou na carga")) await d.reload();
  };
  const nothing = done.every((i) => i.qty <= 0);

  return (
    <>
      <div className="pd-row pd-wrap" style={{ marginBottom: 14 }}>
        <PdBtn onClick={onBack}>Voltar para Entregas</PdBtn>
        <h2 className="t1 grow">Carga de {transfer.toName}</h2>
        <PdBtn variant="ghost" onClick={() => setAsking("drop")}>Desfazer separação</PdBtn>
      </div>
      {transfer.notes && <p className="k" style={{ marginBottom: 12, fontSize: 15 }}>Recado: “{transfer.notes}”</p>}
      {pend.length > 0 && (
        <div className="pd-box pd-div">
          {pend.map((i) => {
            const q = qOf(i), lot = lotOf(i), st = lot && lotStatus(lot.expiresAt), it = d.byId.get(i.fromItemId);
            const have = Math.max(it?.qty || 0, 0);
            const lack = i.orderedQty != null ? round3(i.orderedQty - q) : 0;
            return (
              <article key={i.id} className="pd-pick">
                <h3 className="t2" style={{ fontSize: 19 }}>{i.name}</h3>
                <div><p>{i.orderedQty != null ? "Pediram" : "Mandar"}</p><p className="t1">{pdQty(i.orderedQty ?? i.qty, i.unit)}</p></div>
                <div>{lot ? <><p>Use primeiro</p><p className="k" style={{ fontSize: 16 }}><b className="b">{lot.code}</b></p>
                  {st.level === "ok" || st.level === "none" ? <p>{st.label}</p> : <PdStatus tone={st.level === "soon" ? "warn" : "crit"}>{st.label}</PdStatus>}</> : <p>Tem {pdQty(have, i.unit)} na central</p>}</div>
                <div><PdStepper value={q} onChange={(v) => setQty({ ...qty, [i.id]: v })} label={`Quantidade de ${i.name}`} />
                  {q > have ? <div style={{ marginTop: 5 }}><PdStatus tone="crit">Só tem {pdQty(have, i.unit)}</PdStatus></div> : lack > 0 && <div style={{ marginTop: 5 }}><PdStatus tone="warn">Faltam {pdQty(lack, i.unit)}</PdStatus></div>}</div>
                <PdBtn size="g" icon="Check" disabled={q > have} onClick={() => pick(i, true)}>{q > 0 ? "Separei" : "Não tem"}</PdBtn>
              </article>
            );
          })}
        </div>
      )}
      {done.length > 0 && <>
        <h2 className="t1" style={{ margin: "20px 0 10px" }}>Já separado</h2>
        <div className="pd-box pd-div">{done.map((i) => (
          <div key={i.id} className="pd-row" style={{ padding: "6px 16px" }}><span className="grow"><PdStatus tone={i.qty > 0 ? "ok" : "warn"}>{i.name}</PdStatus></span><b className="b">{i.qty > 0 ? pdQty(i.qty, i.unit) : "Não vai"}</b><PdBtn variant="ghost" onClick={() => pick(i, false)}>Corrigir</PdBtn></div>
        ))}</div>
      </>}
      <div style={{ maxWidth: 420, marginTop: 16 }}><Picker m={m} items={d.items} disabledIds={transfer.items.map((i) => i.fromItemId)} placeholder="Colocar outro item na carga" onChange={add} /></div>
      <footer className="pd-box pd-pad pd-row pd-wrap" style={{ marginTop: 20, position: "sticky", bottom: 12, boxShadow: "var(--shadow-float)" }}>
        <div className="grow" style={{ minWidth: 200 }}><p className="t2" style={{ marginBottom: 6 }}>{done.length} de {pdItems(transfer.items.length)}</p><PdMeter pct={(done.length / (transfer.items.length || 1)) * 100} tone="acc" /></div>
        <PdBtn size="g" variant="primary" icon="Truck" full={m} disabled={nothing} onClick={() => (pend.length ? setAsking("send") : send())}>{nothing ? "Separe o primeiro item" : "Despachar e imprimir romaneio"}</PdBtn>
      </footer>
      <Confirm open={asking === "send"} tone="neutral" title="Despachar com itens faltando?" confirmLabel="Despachar assim" cancelLabel="Continuar separando"
        message={`${pend.map((i) => i.name).slice(0, 4).join(", ")}${pend.length > 4 ? ` e mais ${pend.length - 4}` : ""} ${pend.length === 1 ? "vai como falta" : "vão como falta"} no romaneio.`} onConfirm={send} onCancel={() => setAsking(null)} />
      <Confirm open={asking === "drop"} title="Desfazer esta separação?" confirmLabel="Desfazer" cancelLabel="Voltar" message={transfer.requestId ? "O pedido da unidade continua aberto e volta para a fila." : "A carga some da lista. Nada saiu do estoque ainda."} onConfirm={drop} onCancel={() => setAsking(null)} />
    </>
  );
}

// ---------- Envio avulso: da central, entre unidades ou de volta para a central ----------
function SendSheet({ d, m, centralId, dests, onClose }) {
  const [to, setTo] = useState(dests.length === 1 ? dests[0].id : "");
  const [rows, setRows] = useState([]); // { id, qty }
  const [note, setNote] = useState("");
  const bad = rows.some((r) => !(r.qty > 0) || r.qty > (d.byId.get(r.id)?.qty || 0));
  const go = async () => {
    const { data, error } = await dbSupplyCreateTransfer({ centralId, fromTenantId: d.tid, toTenantId: to, notes: note.trim(), deliveryDate: isoDay(),
      items: rows.map((r) => ({ fromItemId: r.id, name: d.byId.get(r.id).name, qty: r.qty, unit: d.byId.get(r.id).unit })) });
    const sent = error ? { error } : await dbSupplySendTransfer(data.id, d.uid);
    if (sent.error) { if (data?.id) await dbSupplyDeleteTransfer(data.id); pdFail(sent.error, "O envio não saiu"); return; }
    pdToast("Envio a caminho. Quem recebe confere na chegada.");
    const name = dests.find((x) => x.id === to)?.name;
    onClose();
    d.reload();
    await pdPrintManifest({ code: data.code, fromName: d.unitName, toName: name, notes: note.trim(), items: rows.map((r) => ({ name: d.byId.get(r.id).name, qty: r.qty, unit: d.byId.get(r.id).unit })) });
  };
  return (
    <PdSheet m={m} width={640} title="Enviar itens" subtitle="Sai do seu estoque agora e entra no destino depois da conferência." onClose={onClose}
      footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" disabled={!to || !rows.length || bad} onClick={go}>Enviar e imprimir romaneio</PdBtn></>}>
      <label className="pd-lab">Para<select className="pd-fld" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Escolha</option>{dests.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <div className="pd-div" style={{ margin: "14px 0" }}>
        {rows.map((r) => { const it = d.byId.get(r.id); return (
          <div key={r.id} className="pd-row" style={{ padding: "8px 0" }}><span className="grow"><b className="b">{it.name}</b><br />{r.qty > it.qty ? <PdStatus tone="crit">Só tem {pdQty(it.qty, it.unit)}</PdStatus> : <span className="sm">Tem {pdQty(it.qty, it.unit)}</span>}</span>
            <PdStepper compact value={r.qty} onChange={(v) => setRows(rows.map((x) => (x.id === r.id ? { ...x, qty: v } : x)))} label={it.name} />
            <PdBtn size="i" title={`Tirar ${it.name}`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}><I.X size={16} /></PdBtn></div>); })}
      </div>
      <Picker m={m} items={d.items.filter((i) => i.qty > 0)} disabledIds={rows.map((r) => r.id)} placeholder="Colocar item" onChange={(id) => setRows([...rows, { id, qty: 1 }])} />
      <label className="pd-lab" style={{ marginTop: 14 }}>Recado<input className="pd-fld" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opcional" /></label>
    </PdSheet>
  );
}

// =====================================================================
// CENTRAL · Unidades
// =====================================================================
const cutoffText = (c) => {
  if (!c?.loadDays?.length) return "Sem dias de entrega";
  const n = c.cutoffDays;
  return `Pedido até ${n === 0 ? "o próprio dia" : n === 1 ? "a véspera" : `${n} dias antes`}${c.cutoffTime ? `, ${c.cutoffTime}` : ""}`;
};
export function DistUnidades({ d, m }) {
  const [sel, setSel] = useState(null);
  const [sheet, setSheet] = useState(null); // 'invite' | 'days' | 'add' | 'remove'
  const active = d.members.filter((x) => x.status === "active");
  const invited = d.members.filter((x) => x.status === "invited");
  const unit = active.find((u) => u.tenantId === sel) || null;
  const Confirm = window.ConfirmDialog;
  const remove = async () => {
    const { error } = await dbSupplyRemoveMember(d.tid, unit.tenantId);
    setSheet(null);
    if (pdFail(error, "A unidade não saiu da rede")) return;
    pdToast(`${unit.name} saiu da rede.`);
    setSel(null);
    await d.reload();
  };
  return (
    <>
      <div className="pd-row" style={{ marginBottom: 14 }}><h2 className="t1 grow">Unidades atendidas</h2><PdBtn icon="Plus" onClick={() => setSheet("invite")}>Incluir unidade</PdBtn></div>
      {active.length + invited.length === 0 && <PdEmpty title="Nenhuma unidade na rede">Cada unidade tem um código de 8 dígitos, que aparece na tela de Distribuição dela. Com ele você manda o convite.</PdEmpty>}
      <div className="pd-cards">
        {active.map((u) => {
          const s = d.units.find((x) => x.tenantId === u.tenantId) || { ok: 0, below: 0, out: 0, items: 0 };
          const cfg = d.delivery[u.tenantId];
          const words = [s.ok && `${s.ok} em dia`, s.below && `${s.below} abaixo do mínimo`, s.out && `${s.out} ${s.out === 1 ? "zerado" : "zerados"}`].filter(Boolean).join(", ");
          return (
            <article key={u.tenantId} className="pd-box pd-pad" style={sel === u.tenantId ? { borderColor: "var(--accent-bright)", boxShadow: "inset 0 0 0 1px var(--accent-bright)" } : undefined}>
              <div className="pd-row" style={{ minHeight: 44 }}><h3 className="t2 grow">{u.name}</h3><PdBtn pressed={sel === u.tenantId} onClick={() => setSel(sel === u.tenantId ? null : u.tenantId)}>{sel === u.tenantId ? "Fechar" : "Ver catálogo"}</PdBtn></div>
              <div style={{ margin: "12px 0 16px" }}>
                <div className="pd-health" aria-hidden="true"><i style={{ flex: s.ok, background: "var(--ok)" }} /><i style={{ flex: s.below, background: "var(--warn)" }} /><i style={{ flex: s.out, background: "var(--crit)" }} /></div>
                <p className="k" style={{ fontSize: 15, marginTop: 8 }}>{words || "Catálogo vazio"}</p>
              </div>
              <div className="pd-days" role="img" aria-label={`Entregas: ${LOAD_WEEK.filter((w) => cfg?.loadDays?.includes(w.d)).map((w) => w.long).join(", ") || "nenhum dia"}`}>
                {LOAD_WEEK.map((w) => <span key={w.d} data-on={cfg?.loadDays?.includes(w.d) ? "1" : undefined}>{w.short}</span>)}
              </div>
              <p style={{ marginTop: 10 }}>{cutoffText(cfg)}{cfg?.auto ? ". Pedido automático ligado" : ""}</p>
            </article>
          );
        })}
        {invited.map((u) => <article key={u.tenantId} className="pd-box pd-pad"><h3 className="t2">{u.name}</h3><p style={{ marginTop: 6 }}>Convite enviado. Falta a unidade aceitar na tela de Distribuição dela.</p></article>)}
      </div>
      {unit && <Catalog key={unit.tenantId} d={d} m={m} unit={unit} openSheet={setSheet} adding={sheet === "add"} closeSheet={() => setSheet(null)} />}
      {sheet === "invite" && <InviteSheet d={d} m={m} onClose={() => setSheet(null)} />}
      {sheet === "days" && unit && <DaysSheet d={d} m={m} unit={unit} onClose={() => setSheet(null)} />}
      <Confirm open={sheet === "remove" && !!unit} title={`Tirar ${unit?.name} da rede?`} confirmLabel="Tirar da rede" message="Ela para de pedir e de receber desta central. O histórico e as contas continuam guardados." onConfirm={remove} onCancel={() => setSheet(null)} />
    </>
  );
}

function InviteSheet({ d, m, onClose }) {
  const [code, setCode] = useState("");
  const go = async () => {
    const { data, error } = await dbSupplyLookupByCode(d.tid, code);
    if (pdFail(error, "O código não foi conferido")) return;
    if (!data) { pdToast("Nenhuma unidade tem esse código.", "crit"); return; }
    const res = await dbSupplyInvite(d.tid, code);
    if (pdFail(res.error, "O convite não foi enviado")) return;
    pdToast(`Convite enviado para ${data.tenant_name}.`);
    onClose();
    await d.reload();
  };
  return (
    <PdSheet m={m} width={480} title="Incluir unidade" onClose={onClose} footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" disabled={code.replace(/\D/g, "").length < 8} onClick={go}>Enviar convite</PdBtn></>}>
      <label className="pd-lab">Código da unidade<input className="pd-fld" style={{ fontSize: 20, height: 52, letterSpacing: "0.08em" }} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} placeholder="0000 0000" /></label>
      <p style={{ marginTop: 10 }}>O código aparece na unidade em Distribuição e em Configurações.</p>
    </PdSheet>
  );
}

function DaysSheet({ d, m, unit, onClose }) {
  const cfg = d.delivery[unit.tenantId] || {};
  const [days, setDays] = useState(cfg.loadDays || []);
  const [cut, setCut] = useState(cfg.loadDays?.length ? cfg.cutoffDays : 1);
  const [time, setTime] = useState(cfg.cutoffTime || "18:00");
  const [auto, setAuto] = useState(!!cfg.auto);
  const go = async () => {
    const { error } = await dbSupplySetDelivery(d.tid, unit.tenantId, { loadDays: days, cutoffDays: cut, cutoffTime: time, auto });
    if (pdFail(error, "Os dias não foram salvos")) return;
    pdToast("Dias de entrega salvos.");
    onClose();
    await d.reload();
  };
  return (
    <PdSheet m={m} width={520} title="Dias e hora limite" subtitle={unit.name} onClose={onClose} footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" onClick={go}>Salvar</PdBtn></>}>
      <p className="b" style={{ marginBottom: 8 }}>Dias de entrega</p>
      <div className="pd-days">{LOAD_WEEK.map((w) => <button key={w.d} type="button" data-on={days.includes(w.d) ? "1" : undefined} aria-pressed={days.includes(w.d)} onClick={() => setDays(days.includes(w.d) ? days.filter((x) => x !== w.d) : [...days, w.d])}>{w.short}</button>)}</div>
      <p className="b" style={{ margin: "20px 0 8px" }}>O pedido fecha</p>
      <PdSeg label="O pedido fecha" value={cut} onChange={setCut} options={[{ id: 0, label: "No dia" }, { id: 1, label: "Na véspera" }, { id: 2, label: "2 dias antes" }]} />
      <label className="pd-lab" style={{ marginTop: 16, width: 160 }}>Até que horas<input type="time" className="pd-fld" value={time} onChange={(e) => setTime(e.target.value)} /></label>
      <p className="b" style={{ margin: "20px 0 8px" }}>Pedido automático</p>
      <PdSeg label="Pedido automático" value={auto} onChange={setAuto} options={[{ id: false, label: "Desligado" }, { id: true, label: "Ligado" }]} />
      <p className="sm" style={{ marginTop: 8 }}>{!auto ? "A unidade faz o pedido." : days.length ? "Às 6h do dia em que o pedido fecha, o sistema pede o que falta. A unidade pode mudar até a hora limite." : "Todo dia às 6h, o sistema pede até o máximo os itens que chegaram ao mínimo."}</p>
    </PdSheet>
  );
}

const AUTO = [["off", "Manual"], ["weekly", "Semanal"], ["monthly", "Mensal"]];
function Catalog({ d, m, unit, openSheet, adding, closeSheet }) {
  const [rows, setRows] = useState(null);
  const [edits, setEdits] = useState({}); // unitItemId → { min, max, auto }
  const load = async () => {
    const { data, error } = await dbSupplyUnitAssortment(d.tid, unit.tenantId);
    pdFail(error, "O catálogo não carregou");
    setRows((data || []).filter((r) => r.isActive).sort((a, b) => (a.qty > a.reorder) - (b.qty > b.reorder) || a.name.localeCompare(b.name)));
    setEdits({});
  };
  useEffect(() => { load(); }, [unit.tenantId]);
  const val = (r) => edits[r.unitItemId] || { min: pdNum(r.reorder), max: r.max ? pdNum(r.max) : "", auto: r.autoMinMode };
  const edit = (r, patch) => setEdits({ ...edits, [r.unitItemId]: { ...val(r), ...patch } });
  const wrong = Object.values(edits).some((e) => pdParse(e.max) > 0 && pdParse(e.max) < pdParse(e.min));
  const save = async () => {
    for (const r of rows.filter((x) => edits[x.unitItemId])) {
      const e = edits[r.unitItemId];
      const { error } = await dbSupplyAssortmentSet(d.tid, unit.tenantId, r.unitItemId, { min: pdParse(e.min), max: pdParse(e.max) || null, autoMode: e.auto });
      if (pdFail(error, `${r.name} não foi salvo`)) return;
    }
    pdToast("Catálogo salvo.");
    await load();
    await d.reload();
  };
  const drop = async (r) => {
    const { error } = await dbSupplyAssortmentRemove(d.tid, unit.tenantId, r.unitItemId);
    if (pdFail(error, "O item não saiu do catálogo")) return;
    pdToast(`${r.name} saiu do catálogo. Continua no estoque da unidade.`);
    await load();
    await d.reload();
  };
  const status = (r) => (r.qty <= 0 ? <PdStatus tone="crit">Zerado</PdStatus> : r.qty < r.reorder ? <PdStatus tone="warn">Abaixo do mínimo</PdStatus> : <PdStatus>Em dia</PdStatus>);
  const field = (r, key) => <input className="pd-fld r" style={{ width: 92 }} inputMode="decimal" value={val(r)[key]} disabled={val(r).auto !== "off"} onChange={(e) => edit(r, { [key]: e.target.value })} aria-label={`${key === "min" ? "Mínimo" : "Máximo"} de ${r.name}`} placeholder="0" />;
  const auto = (r) => <select className="pd-fld" style={{ width: 118 }} value={val(r).auto} onChange={(e) => edit(r, { auto: e.target.value })} aria-label={`Como calcular o mínimo de ${r.name}`}>{AUTO.map(([id, l]) => <option key={id} value={id}>{l}</option>)}{!AUTO.some(([id]) => id === val(r).auto) && <option value={val(r).auto}>Personalizado</option>}</select>;
  return (
    <section style={{ marginTop: 28 }}>
      <div className="pd-row pd-wrap" style={{ marginBottom: 12 }}>
        <h2 className="t1 grow">Catálogo de {unit.name}</h2>
        <PdBtn variant="ghost" onClick={() => openSheet("remove")}>Tirar da rede</PdBtn>
        <PdBtn onClick={() => openSheet("days")}>Dias e hora limite</PdBtn>
        <PdBtn icon="Plus" onClick={() => openSheet("add")}>Incluir item</PdBtn>
        <PdBtn variant="primary" disabled={!Object.keys(edits).length || wrong} onClick={save}>{wrong ? "Máximo menor que o mínimo" : "Salvar"}</PdBtn>
      </div>
      {!rows ? <p>Carregando…</p> : rows.length === 0 ? <PdEmpty title="Catálogo vazio">O catálogo diz o que esta unidade pode pedir e quanto ela deve ter. O item incluído nasce no estoque dela.</PdEmpty> : m ? (
        <div className="pd-box pd-div">{rows.map((r) => (
          <div key={r.unitItemId} className="pd-pad" style={{ display: "grid", gap: 10 }}><div className="pd-row"><b className="t3 grow">{r.name}</b>{status(r)}</div><p>Tem {pdQty(r.qty, r.unit)}{r.inTransit > 0 ? `, ${pdQty(r.inTransit, r.unit)} a caminho` : ""}</p>
            <div className="pd-row pd-wrap"><label className="pd-lab">Mínimo{field(r, "min")}</label><label className="pd-lab">Máximo{field(r, "max")}</label><label className="pd-lab">Cálculo{auto(r)}</label></div></div>
        ))}</div>
      ) : (
        <div className="pd-box pd-scroll"><table className="pd-tb" style={{ minWidth: 900 }}>
          <thead><tr><th>Item</th><th>Situação</th><th className="r">Tem</th><th style={{ width: "16%" }}>Até o máximo</th><th className="r">Mínimo</th><th className="r">Máximo</th><th>Cálculo</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.unitItemId}><th style={{ fontSize: 15 }}>{r.name}{r.inTransit > 0 && <><br /><span className="sm" style={{ fontWeight: 400 }}>{pdQty(r.inTransit, r.unit)} a caminho</span></>}</th><td>{status(r)}</td><td className="r k">{pdQty(r.qty, r.unit)}</td>
              <td>{r.max > 0 && <PdMeter pct={(r.qty / r.max) * 100} tone={r.qty <= 0 ? "crit" : r.qty < r.reorder ? "warn" : "ok"} />}</td>
              <td className="r">{field(r, "min")}</td><td className="r">{field(r, "max")}</td><td>{auto(r)}</td><td className="r"><PdBtn size="i" title={`Tirar ${r.name} do catálogo`} onClick={() => drop(r)}><I.X size={16} /></PdBtn></td></tr>
          ))}</tbody></table></div>
      )}
      {adding && <AddItemsSheet d={d} m={m} unit={unit} have={new Set((rows || []).map((r) => r.centralItemId))} onClose={closeSheet} onDone={async () => { closeSheet(); await load(); await d.reload(); }} />}
    </section>
  );
}

function AddItemsSheet({ d, m, unit, have, onClose, onDone }) {
  const [q, setQ] = useState("");
  const [on, setOn] = useState({}); // centralItemId → { min, max }
  const free = d.items.filter((i) => !have.has(i.id));
  const list = free.filter((i) => `${i.name} ${i.cat}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (b.itemKind === "transformed") - (a.itemKind === "transformed") || a.name.localeCompare(b.name));
  const others = d.members.filter((u) => u.status === "active" && u.tenantId !== unit.tenantId);
  const copy = async (id) => {
    if (!id) return;
    const { data, error } = await dbSupplyUnitAssortment(d.tid, id);
    if (pdFail(error, "O outro catálogo não carregou")) return;
    const next = { ...on };
    for (const r of data) if (r.isActive && !have.has(r.centralItemId)) next[r.centralItemId] = { min: pdNum(r.reorder), max: r.max ? pdNum(r.max) : "" };
    setOn(next);
  };
  const n = Object.keys(on).length;
  const go = async () => {
    const { error } = await dbSupplyAssortmentAdd(d.tid, unit.tenantId, Object.entries(on).map(([id, v]) => ({ centralItemId: id, min: pdParse(v.min), max: pdParse(v.max) || null })));
    if (pdFail(error, "Os itens não foram incluídos")) return;
    pdToast(`${pdItems(n)} no catálogo de ${unit.name}.`);
    await onDone();
  };
  return (
    <PdSheet m={m} width={680} title={`Incluir no catálogo de ${unit.name}`} onClose={onClose} footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" disabled={!n} onClick={go}>{n ? `Incluir ${pdItems(n)}` : "Escolha os itens"}</PdBtn></>}>
      <div className="pd-row pd-wrap" style={{ marginBottom: 12 }}>
        <input className="pd-fld" style={{ flex: "1 1 220px", width: "auto" }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar item ou categoria" aria-label="Buscar item" />
        {others.length > 0 && <select className="pd-fld" style={{ width: "auto", maxWidth: 260 }} value="" onChange={(e) => copy(e.target.value)} aria-label="Copiar de outra unidade"><option value="">Copiar de outra unidade</option>{others.map((u) => <option key={u.tenantId} value={u.tenantId}>{u.name}</option>)}</select>}
      </div>
      <div className="pd-box pd-div">
        {list.slice(0, 120).map((i) => (
          <div key={i.id} className="pd-row" style={{ padding: "6px 12px" }}>
            <button type="button" className="pd-check" style={{ width: 40, height: 40 }} aria-pressed={!!on[i.id]} aria-label={`Incluir ${i.name}`}
              onClick={() => setOn((cur) => { const next = { ...cur }; if (next[i.id]) delete next[i.id]; else next[i.id] = { min: "", max: "" }; return next; })}><I.Check size={18} /></button>
            <span className="grow"><b className="b">{i.name}</b><br /><span className="sm">{i.itemKind === "transformed" ? "Produzido aqui" : i.cat}</span></span>
            {on[i.id] && ["min", "max"].map((k) => <label key={k} className="pd-lab" style={{ gap: 2 }}>{k === "min" ? "Mínimo" : "Máximo"}<input className="pd-fld r" style={{ width: 78, height: 38 }} inputMode="decimal" value={on[i.id][k]} onChange={(e) => setOn({ ...on, [i.id]: { ...on[i.id], [k]: e.target.value } })} placeholder="0" /></label>)}
          </div>
        ))}
        {list.length > 120 && <p className="pd-pad">Mostrando 120 de {list.length}. Use a busca.</p>}
        {list.length === 0 && <p className="pd-pad">{free.length ? "Nada com essa busca." : "Todos os itens da central já estão neste catálogo."}</p>}
      </div>
    </PdSheet>
  );
}

// =====================================================================
// Contas · da rede (central) ou da própria unidade
// =====================================================================
const KIND = { transfer_in: "Entrega", transfer_out: "Devolução", adjustment: "Ajuste" };
export function DistContas({ d, m, own }) {
  const centralId = own ? d.net.centralId : d.tid;
  const [month, setMonth] = useState(isoDay().slice(0, 7));
  const [rows, setRows] = useState(null);
  const [sel, setSel] = useState(null);
  const [adjust, setAdjust] = useState(false);
  const load = async () => {
    const { data, error } = await dbSupplyListLedger(d.tid, { centralId, limit: 1000 });
    pdFail(error, "As contas não carregaram");
    setRows((data || []).filter((r) => !own || r.tenantId === d.tid));
  };
  useEffect(() => { load(); }, [centralId, own]);
  if (!rows) return <p>Carregando…</p>;
  const inMonth = rows.filter((r) => isoDay(r.createdAt).startsWith(month));
  const units = own ? [{ tenantId: d.tid, name: d.unitName }] : d.members.filter((u) => u.status === "active" || inMonth.some((r) => r.tenantId === u.tenantId));
  const sum = (id) => inMonth.filter((r) => r.tenantId === id).reduce((s, r) => s + r.delta, 0);
  const list = units.map((u) => ({ ...u, total: sum(u.tenantId) })).sort((a, b) => b.total - a.total);
  const cur = list.find((u) => u.tenantId === sel) || list[0];
  const top = Math.max(...list.map((u) => u.total), 0);
  const mine = inMonth.filter((r) => r.tenantId === cur?.tenantId);
  const tr = (id) => d.transfers.find((t) => t.id === id);
  const diffs = d.transfers.filter((t) => t.status === "received" && t.centralId === centralId && isoDay(t.receivedAt).startsWith(month) && (t.toTenantId === cur?.tenantId)).flatMap((t) => diffLines(t).map((i) => ({ t, i })));

  return (
    <>
      <PdMonthNav month={month} onChange={setMonth}>{!own && cur && <PdBtn onClick={() => setAdjust(true)}>Lançar ajuste</PdBtn>}</PdMonthNav>
      {list.length === 0 ? <PdEmpty title="Nenhuma unidade na rede">As contas aparecem depois da primeira entrega conferida.</PdEmpty> : (
        <div className="pd-cols" style={{ gridTemplateColumns: own ? "minmax(0, 1fr)" : "340px minmax(0, 1fr)" }}>
          {!own && <section className="pd-box pd-div pd-list" style={{ overflow: "hidden" }}>{list.map((u) => (
            <button key={u.tenantId} type="button" aria-current={u.tenantId === cur.tenantId} onClick={() => setSel(u.tenantId)}>
              <span className="pd-row" style={{ justifyContent: "space-between", marginBottom: 8 }}><span className="t3">{u.name}</span><b className="t3">{pdMoney(u.total)}</b></span><PdMeter pct={top > 0 ? (u.total / top) * 100 : 0} /></button>
          ))}</section>}
          <div style={{ display: "grid", gap: 24 }}>
            <section className="pd-box pd-scroll">
              <div className="pd-row pd-pad" style={{ justifyContent: "space-between" }}><h3 className="t2">{own ? `Recebido de ${d.net.centralName}` : `Extrato de ${cur.name}`}</h3><b className="t1">{pdMoney(cur.total)}</b></div>
              {mine.length === 0 ? <p className="pd-pad">Nenhum lançamento neste mês.</p> : <table className="pd-tb">
                <thead><tr><th>Lançamento</th><th className="r pd-hide">Itens</th><th className="r pd-hide">Enviado</th><th className="r pd-hide">Diferença</th><th className="r">Valor</th></tr></thead>
                <tbody>{mine.map((r) => { const t = tr(r.transferId); return (
                  <tr key={r.id}><th>{KIND[r.kind] || r.kind} {pdDate(r.createdAt).slice(0, 5)}<br /><span className="sm" style={{ fontWeight: 400 }}>{r.notes || t?.code || ""}</span></th>
                    <td className="r pd-hide">{t ? t.items.filter((i) => i.qty > 0).length : ""}</td><td className="r pd-hide">{t?.totalValue != null ? pdMoney(t.totalValue) : ""}</td>
                    <td className="r pd-hide">{t?.divergenceValue ? pdMoney(t.divergenceValue) : ""}</td><td className="r b">{pdMoney(r.delta)}</td></tr>); })}</tbody></table>}
            </section>
            {diffs.length > 0 && <section><h3 className="t2" style={{ marginBottom: 8 }}>Diferenças no recebimento</h3><div className="pd-box pd-div">{diffs.map(({ t, i }) => (
              <div key={i.id} className="pd-row pd-wrap pd-pad"><span className="grow"><b className="b">{i.name}</b><br /><span className="sm">{pdDate(t.receivedAt)}, {reasonLabel(i.divergenceReason).toLowerCase()}. Enviado {pdQty(i.qty, i.unit)}, chegou {pdQty(i.receivedQty, i.unit)}</span></span>
                <b className="b">{pdMoney((i.receivedQty - i.qty) * i.unitCost)}</b></div>))}</div>
              <p className="sm" style={{ marginTop: 8 }}>A conta já usa o que chegou de verdade. A diferença fica como perda da central.</p></section>}
          </div>
        </div>
      )}
      {adjust && <AdjustSheet d={d} m={m} unit={cur} onClose={() => setAdjust(false)} onDone={load} />}
    </>
  );
}

function AdjustSheet({ d, m, unit, onClose, onDone }) {
  const [sign, setSign] = useState(1);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const v = pdParse(value);
  const go = async () => {
    const { error } = await dbSupplyLedgerAdjust(d.tid, unit.tenantId, sign * v, note.trim());
    if (pdFail(error, "O ajuste não foi lançado")) return;
    pdToast("Ajuste lançado.");
    onClose();
    await onDone();
  };
  return (
    <PdSheet m={m} width={480} title="Lançar ajuste" subtitle={unit.name} onClose={onClose} footer={<><PdBtn size="g" onClick={onClose}>Voltar</PdBtn><PdBtn size="g" variant="primary" disabled={!(v > 0) || !note.trim()} onClick={go}>Lançar {v > 0 ? pdMoney(sign * v) : ""}</PdBtn></>}>
      <PdSeg label="Tipo" value={sign} onChange={setSign} options={[{ id: 1, label: "Cobrar a mais" }, { id: -1, label: "Descontar" }]} />
      <label className="pd-lab" style={{ marginTop: 16 }}>Valor (R$)<input className="pd-fld" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" /></label>
      <label className="pd-lab" style={{ marginTop: 16 }}>Motivo<input className="pd-fld" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: frete dividido" /></label>
      <p className="sm" style={{ marginTop: 12 }}>O lançamento não pode ser apagado. Para corrigir, lance outro ao contrário.</p>
    </PdSheet>
  );
}

// =====================================================================
// UNIDADE · Pedir
// =====================================================================
export function DistPedir({ d, m, goTo }) {
  const cfg = d.myDelivery;
  const windows = useMemo(() => (cfg?.loadDays?.length ? orderWindows(cfg, new Date(), 3) : []), [d]);
  const [date, setDate] = useState(null);
  const win = windows.find((w) => isoDay(w.date) === date) || windows[0] || null;
  const day = win ? isoDay(win.date) : null;
  const mine = d.requests.filter((r) => r.requesterTenantId === d.tid && r.supplierTenantId === d.net.centralId);
  const existing = mine.find((r) => (r.status === "pending" || r.status === "approved") && (r.deliveryDate || null) === day) || null;
  const last = mine.find((r) => r.id !== existing?.id && r.status !== "cancelled" && r.items.length > 0);
  const [q, setQ] = useState({});
  const [extra, setExtra] = useState([]);     // itens fora do catálogo
  const [catalog, setCatalog] = useState(null);
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const Confirm = window.ConfirmDialog;

  // Pedido já enviado abre com o que foi pedido; pedido novo começa pela sugestão.
  const suggest = (l) => suggestOrder(existing ? { ...l, ordered: 0 } : l, { loadDays: cfg?.loadDays, loadDate: win?.date });
  useEffect(() => {
    const known = new Set(d.lines.map((l) => l.centralItemId));
    if (existing) {
      setQ(Object.fromEntries(existing.items.map((i) => [i.supplierItemId, i.qty])));
      setExtra(existing.items.filter((i) => !known.has(i.supplierItemId)).map((i) => ({ centralItemId: i.supplierItemId, name: i.name, unit: i.unit })));
      setNote(existing.notes || "");
    } else {
      setQ(Object.fromEntries(d.lines.map((l) => [l.centralItemId, suggest(l)]).filter(([, v]) => v > 0)));
      setExtra([]);
      setNote("");
    }
  }, [d.lines, day, existing?.id]);
  useEffect(() => {
    let dead = false;
    dbSupplyCatalog(d.tid, d.net.centralId).then(({ data }) => { if (!dead) setCatalog(data || []); });
    return () => { dead = true; };
  }, [d.net.centralId]);

  const rows = [...d.lines, ...extra.map((e) => ({ ...e, category: "Fora do catálogo", qty: null, cost: 0 }))];
  const cats = [...new Set(rows.map((l) => l.category || "Outros"))].sort((a, b) => a.localeCompare(b));
  const chosen = rows.filter((l) => q[l.centralItemId] > 0);
  const total = chosen.reduce((s, l) => s + q[l.centralItemId] * (l.cost || 0), 0);
  const useLast = () => {
    const known = new Set(d.lines.map((l) => l.centralItemId));
    setQ(Object.fromEntries(last.items.map((i) => [i.supplierItemId, i.qty])));
    setExtra(last.items.filter((i) => !known.has(i.supplierItemId)).map((i) => ({ centralItemId: i.supplierItemId, name: i.name, unit: i.unit })));
    pdToast("Pedido anterior copiado. Confira antes de enviar.");
  };
  const send = async () => {
    const items = chosen.map((l) => ({ supplierItemId: l.centralItemId, name: l.name, qty: q[l.centralItemId], unit: l.unit }));
    const { data, error } = existing
      ? await dbSupplyUpdateRequest(existing.id, { deliveryDate: day, notes: note.trim(), items })
      : await dbSupplyCreateRequest({ centralId: d.net.centralId, requesterId: d.tid, supplierId: d.net.centralId, deliveryDate: day, notes: note.trim(), items });
    if (error) { if (!existing && data?.id) await dbSupplyUpdateRequestStatus(data.id, "cancelled", { userId: d.uid }); pdFail(error, "O pedido não foi enviado"); return; }
    pdToast(existing ? "Pedido atualizado." : `Pedido enviado${day ? ` para ${dayText(day)}` : ""}.`);
    await d.reload();
  };
  const cancel = async () => {
    const { error } = await dbSupplyUpdateRequestStatus(existing.id, "cancelled", { userId: d.uid });
    setAsking(false);
    if (!pdFail(error, "O pedido não foi cancelado")) pdToast("Pedido cancelado.");
    await d.reload();
  };

  const coming = d.transfers.find((t) => t.toTenantId === d.tid && t.status === "sent");
  const locked = existing?.status === "approved";
  return (
    <div className="pd-cols" style={{ gridTemplateColumns: "minmax(0, 1fr) 336px" }}>
      <section>
        <div className="pd-row pd-wrap" style={{ marginBottom: 12 }}>
          <h2 className="t1 grow">{day ? `Entrega de ${pdDateLong(day)}` : `Pedido para ${d.net.centralName}`}</h2>
          {windows.length > 1 && <div className="pd-row" style={{ gap: 6 }}>{windows.map((w) => { const x = isoDay(w.date); return <PdBtn key={x} pressed={x === day} variant={x === day ? "primary" : undefined} onClick={() => setDate(x)}>{pdDateShort(x)}</PdBtn>; })}</div>}
          {last && !locked && <PdBtn onClick={useLast}>Usar o último pedido</PdBtn>}
        </div>
        {coming && <div className="pd-box pd-pad pd-row pd-wrap" style={{ marginBottom: 14 }}><p className="t3 grow">Tem uma entrega a caminho para conferir.</p><PdBtn variant="primary" onClick={() => goTo("receber")}>Conferir</PdBtn></div>}
        {rows.length === 0 ? <PdEmpty title="O catálogo ainda está vazio">A central escolhe o que cada unidade recebe. Enquanto isso, peça um item avulso abaixo.</PdEmpty> : (
          <div className="pd-box" style={{ overflow: "hidden" }}>
            <div className="pd-order pd-hd pd-hide" style={{ minHeight: 36, borderBottom: "1px solid var(--line)" }}><span>Item</span><span className="r">Tem</span><span className="r">Mínimo</span><span className="r">Sugestão</span><span className="r">Pedir</span></div>
            {cats.map((c) => (
              <div key={c} className="pd-div"><h3 className="b" style={{ padding: "12px 16px 4px", fontSize: 14 }}>{c}</h3>
                {rows.filter((l) => (l.category || "Outros") === c).map((l) => {
                  const low = l.qty != null && l.qty < l.reorder;
                  const sg = l.qty == null ? 0 : suggest(l);
                  return (
                    <div key={l.centralItemId} className="pd-order">
                      <div style={{ lineHeight: 1.3 }}><b className="b" style={{ fontSize: 15.5 }}>{l.name}</b>
                        {l.inTransit > 0 && <><br /><span className="sm">{pdQty(l.inTransit, l.unit)} a caminho</span></>}
                        {m && l.qty != null && <><br /><span className="sm">{low ? "Só tem" : "Tem"} {pdQty(l.qty, l.unit)}, mínimo {pdNum(l.reorder)}</span></>}</div>
                      <span className="r k pd-hide" style={{ fontSize: 16 }}>{l.qty == null ? "" : low ? <PdStatus tone={l.qty <= 0 ? "crit" : "warn"}>{pdQty(l.qty, l.unit)}</PdStatus> : pdQty(l.qty, l.unit)}</span>
                      <span className="r pd-hide">{l.qty == null ? "" : pdNum(l.reorder)}</span><span className="r pd-hide">{sg > 0 ? pdQty(sg, l.unit) : ""}</span>
                      <span className="r">{locked ? <b className="b" style={{ fontSize: 16 }}>{q[l.centralItemId] ? pdQty(q[l.centralItemId], l.unit) : ""}</b> : <PdStepper compact value={q[l.centralItemId] || 0} onChange={(v) => setQ((cur) => ({ ...cur, [l.centralItemId]: v }))} label={`Pedir ${l.name}`} />}</span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        {!locked && catalog?.length > 0 && <div style={{ maxWidth: 420, marginTop: 14 }}><Picker m={m} items={catalog.map((c) => ({ ...c, cat: c.category }))} disabledIds={rows.map((l) => l.centralItemId)} placeholder="Pedir outro item da central"
          onChange={(id) => { const c = catalog.find((x) => x.id === id); setExtra([...extra, { centralItemId: id, name: c.name, unit: c.unit }]); setQ((cur) => ({ ...cur, [id]: 1 })); }} /></div>}
      </section>
      <aside className="pd-box pd-side" style={{ padding: 20 }}>
        <h2 className="t1">{locked ? "Pedido em separação" : existing ? (existing.isAuto ? "Pedido automático" : "Pedido enviado") : "Seu pedido"}</h2>
        <p className="k" style={{ fontSize: 16, marginTop: 4 }}>
          {locked ? "A central já está separando. Para mudar, fale com ela." : win ? `${existing ? "Dá para mudar" : "Envie"} até ${dayText(isoDay(win.closesAt))}, ${pdTime(win.closesAt)}` : existing ? "Dá para mudar até a central começar a separar" : "Sem dia de entrega combinado"}
        </p>
        <div style={{ marginTop: 16 }}><PdFio step={locked ? 2 : existing ? 1 : 0} /></div>
        <ul className="pd-div" style={{ listStyle: "none", margin: "18px 0 0", padding: 0, borderTop: "1px solid var(--line)" }}>
          {chosen.map((l) => <li key={l.centralItemId} className="pd-row" style={{ justifyContent: "space-between", padding: "9px 0", fontSize: 15 }}><span className="k">{l.name}</span><b className="b">{pdQty(q[l.centralItemId], l.unit)}</b></li>)}
          {chosen.length === 0 && <li style={{ padding: "12px 0" }}>Nada escolhido ainda.</li>}
        </ul>
        {chosen.length > 0 && <div className="pd-kv" style={{ borderTop: "1px solid var(--line)" }}><span>{pdItems(chosen.length)}, a preço de custo</span><b className="b" style={{ fontSize: 17 }}>{pdMoney(total)}</b></div>}
        {!locked && <>
          <label className="pd-lab" style={{ margin: "6px 0 16px" }}>Recado para a central<input className="pd-fld" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ex.: entregar pela rua lateral" /></label>
          <PdBtn size="g" variant="primary" full disabled={!chosen.length} onClick={send}>{existing ? "Salvar mudanças" : "Enviar pedido"}</PdBtn>
          {existing && <div style={{ marginTop: 8 }}><PdBtn variant="ghost" full onClick={() => setAsking(true)}>Cancelar pedido</PdBtn></div>}
        </>}
      </aside>
      <Confirm open={asking} title="Cancelar este pedido?" confirmLabel="Cancelar pedido" cancelLabel="Voltar" message="A central deixa de separar esta carga." onConfirm={cancel} onCancel={() => setAsking(false)} />
    </div>
  );
}

// =====================================================================
// UNIDADE · Receber
// =====================================================================
export function DistReceber({ d, m }) {
  const arriving = d.transfers.filter((t) => t.toTenantId === d.tid && t.status === "sent");
  const past = d.transfers.filter((t) => t.status === "received" && (t.toTenantId === d.tid || t.fromTenantId === d.tid)).slice(0, 15);
  const mySent = d.transfers.filter((t) => t.fromTenantId === d.tid && t.status === "sent");
  const [sel, setSel] = useState(null);
  const [sending, setSending] = useState(false);
  const cur = arriving.find((t) => t.id === sel) || arriving[0];
  const dests = d.net ? [{ id: d.net.centralId, name: `${d.net.centralName} (central)` }, ...(d.net.peers || []).map((p) => ({ id: p.tenantId, name: p.name }))] : [];
  return (
    <>
      {arriving.length > 1 && <div className="pd-row pd-wrap" style={{ marginBottom: 14 }}>{arriving.map((t) => <PdBtn key={t.id} pressed={t.id === cur.id} variant={t.id === cur.id ? "primary" : undefined} onClick={() => setSel(t.id)}>{t.fromName}, {pdDate(t.sentAt).slice(0, 5)}</PdBtn>)}</div>}
      {cur ? <Receive key={cur.id} d={d} m={m} t={cur} /> : <PdEmpty title="Nada chegando agora">Quando a carga sair da central, ela aparece aqui para você conferir.</PdEmpty>}
      <div className="pd-row pd-wrap" style={{ margin: "30px 0 12px" }}><h2 className="t1 grow">Entregas anteriores</h2>{dests.length > 0 && <PdBtn icon="Truck" onClick={() => setSending(true)}>Devolver ou enviar itens</PdBtn>}</div>
      {mySent.length + past.length === 0 ? <p>Nenhuma entrega ainda.</p> : (
        <div className="pd-box pd-div">{[...mySent, ...past].map((t) => { const df = diffLines(t); const out = t.fromTenantId === d.tid; return (
          <div key={t.id} className="pd-row pd-wrap pd-pad"><span className="grow"><b className="t3">{out ? `Para ${t.toName}` : `De ${t.fromName}`}</b><br /><span>{pdDate(t.receivedAt || t.sentAt)}, {pdItems(t.items.filter((i) => i.qty > 0).length)}, {pdMoney(t.receivedValue ?? t.totalValue)}</span></span>
            {t.status === "sent" ? <PdChip tone="info">A caminho</PdChip> : df.length ? <PdChip tone="warn">{df.length === 1 ? "1 diferença" : `${df.length} diferenças`}</PdChip> : <PdStatus>Tudo certo</PdStatus>}
            <PdBtn icon="Print" onClick={() => pdPrintManifest(t, d.lotById)}>Romaneio</PdBtn></div>); })}</div>
      )}
      {sending && <SendSheet d={d} m={m} centralId={d.net.centralId} dests={dests} onClose={() => setSending(false)} />}
    </>
  );
}

function Receive({ d, m, t }) {
  const items = t.items.filter((i) => i.qty > 0);
  const [ops, setOps] = useState([]);
  const [rows, setRows] = useState(null); // id → { ok, qty, op, reason }
  const [note, setNote] = useState("");
  useEffect(() => {
    let dead = false;
    (async () => {
      const [o, lk] = await Promise.all([dbListOperations(d.tid), dbSupplyItemLinks(t.centralId, d.tid)]);
      if (dead) return;
      const list = o?.data || [];
      setOps(list);
      // Cada item lembra se da última vez foi direto para uma cozinha.
      setRows(Object.fromEntries(items.map((i) => {
        const dest = d.byId.get(lk.data?.[i.fromItemId]) || d.items.find((x) => x.unit === i.unit && x.name.trim().toLowerCase() === i.name.trim().toLowerCase());
        const op = dest?.autoDirectKitchen && list.some((x) => x.id === dest.directKitchenOperationId) ? dest.directKitchenOperationId : "";
        return [i.id, { ok: false, qty: i.qty, op, reason: "" }];
      })));
    })();
    return () => { dead = true; };
  }, [t.id]);
  if (!rows) return <p>Carregando…</p>;

  const set = (id, patch) => setRows((cur) => ({ ...cur, [id]: { ...cur[id], ...patch } }));
  const differs = (i) => Math.abs(rows[i.id].qty - i.qty) > 0.0001;
  const why = (i) => (rows[i.id].qty > i.qty ? "sobra" : rows[i.id].reason);
  const diffs = items.filter(differs);
  const left = items.filter((i) => !rows[i.id].ok).length;
  const noReason = diffs.some((i) => !why(i));
  const places = [...items.reduce((map, i) => map.set(rows[i.id].op, (map.get(rows[i.id].op) || 0) + 1), new Map())];
  const go = async () => {
    const { error } = await dbSupplyReceiveTransfer(t, {
      notes: note.trim(),
      items: items.map((i) => ({ itemId: i.id, direct: !!rows[i.id].op, operationId: rows[i.id].op, receivedQty: rows[i.id].qty, reason: differs(i) ? why(i) : null })),
    });
    if (pdFail(error, "O recebimento não foi confirmado")) return;
    pdToast(diffs.length ? "Recebido com diferença. A central já foi avisada e a conta usa o que chegou." : "Recebido. O estoque já foi atualizado.");
    await d.reload();
  };
  return (
    <div className="pd-cols" style={{ gridTemplateColumns: "minmax(0, 1fr) 336px" }}>
      <section>
        <div className="pd-row pd-wrap" style={{ marginBottom: 12 }}><div className="grow"><h2 className="t1">Entrega de {t.fromName}</h2><p>Saiu {dayText(isoDay(t.sentAt))} às {pdTime(t.sentAt)}</p></div>
          <PdBtn size="g" icon="Check" full={m} onClick={() => setRows(Object.fromEntries(items.map((i) => [i.id, { ...rows[i.id], ok: true, qty: i.qty, reason: "" }])))}>Chegou tudo certo</PdBtn></div>
        <div className="pd-box pd-div">
          <div className="pd-recv pd-hd pd-hide"><span /><span>Item</span><span className="r">Enviado</span><span style={{ textAlign: "center" }}>Chegou</span><span>Vai para</span></div>
          {items.map((i) => { const r = rows[i.id]; return (
            <div key={i.id}>
              <div className="pd-recv">
                <button type="button" className="pd-check" aria-pressed={r.ok} aria-label={`Conferi ${i.name}`} onClick={() => set(i.id, { ok: !r.ok })}><I.Check size={24} /></button>
                <div style={{ lineHeight: 1.3 }}><b className="b" style={{ fontSize: 16 }}>{i.name}</b>{m && <><br />Enviado {pdQty(i.qty, i.unit)}</>}</div>
                <b className="r b pd-hide" style={{ fontSize: 17 }}>{pdQty(i.qty, i.unit)}</b>
                <PdStepper value={r.qty} onChange={(v) => set(i.id, { qty: v, ok: true })} label={`Chegou de ${i.name}`} />
                <select className="pd-fld" value={r.op} onChange={(e) => set(i.id, { op: e.target.value })} aria-label={`Para onde vai ${i.name}`}><option value="">Estoque</option>{ops.map((o) => <option key={o.id} value={o.id}>Cozinha {o.name}</option>)}</select>
              </div>
              {differs(i) && <div className="pd-row pd-wrap" style={{ gap: 8, padding: "0 16px 12px" }}>
                <b className="b">{r.qty > i.qty ? `Vieram ${pdQty(r.qty - i.qty, i.unit)} a mais` : `Faltam ${pdQty(i.qty - r.qty, i.unit)}. O que houve?`}</b>
                {r.qty < i.qty && REASONS.map((x) => <PdBtn key={x.id} pressed={r.reason === x.id} variant={r.reason === x.id ? "primary" : undefined} onClick={() => set(i.id, { reason: x.id })}>{x.label}</PdBtn>)}
              </div>}
            </div>); })}
        </div>
      </section>
      <aside className="pd-box pd-side" style={{ padding: 20 }}>
        <h2 className="t1">{items.length - left} de {items.length} conferidos</h2>
        <div style={{ marginTop: 16 }}><PdFio step={4} /></div>
        {diffs.length > 0 && <><h3 className="t2" style={{ marginTop: 20 }}>Diferenças</h3><div className="pd-div">{diffs.map((i) => <div key={i.id} className="pd-kv"><span className="k">{i.name}</span><b className="b">{rows[i.id].qty > i.qty ? "+" : "−"}{pdQty(Math.abs(rows[i.id].qty - i.qty), i.unit)}</b></div>)}</div>
          <label className="pd-lab" style={{ marginTop: 6 }}>Recado sobre a diferença<input className="pd-fld" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opcional" /></label></>}
        <h3 className="t2" style={{ marginTop: 20 }}>Para onde vai</h3>
        <div className="pd-div">{places.map(([op, n]) => <div key={op} className="pd-kv"><span className="k">{op ? `Cozinha ${ops.find((o) => o.id === op)?.name}` : "Estoque"}</span><span>{pdItems(n)}</span></div>)}</div>
        <p className="sm" style={{ margin: "8px 0 16px" }}>O que vai direto para uma cozinha entra e já sai no nome da marca.</p>
        <PdBtn size="g" variant="primary" full disabled={left > 0 || noReason} onClick={go}>{left > 0 ? `Falta conferir ${pdItems(left)}` : noReason ? "Diga o motivo da falta" : diffs.length ? "Confirmar com diferença" : "Confirmar"}</PdBtn>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------
// Moldura
// ---------------------------------------------------------------------
export function DistView({ view, d, m, goTo }) {
  if (view === "contas" || view === "extrato") return <DistContas key={view} d={d} m={m} own={view === "extrato"} />;
  const Section = { entregas: DistEntregas, unidades: DistUnidades, pedir: DistPedir, receber: DistReceber }[view];
  return <><Invites d={d} />{Section ? <Section d={d} m={m} goTo={goTo} /> : (
    <PdEmpty title="Sua unidade ainda não recebe de uma central">
      Passe este código para a central incluir a sua unidade:<br /><b className="big" style={{ display: "inline-block", marginTop: 12, letterSpacing: "0.08em" }}>{fmtCode(d.code)}</b>
    </PdEmpty>)}</>;
}

function Distribuicao() {
  const d = useDistribuicao();
  const [pick, setPick] = useState(null);
  if (d.loading) return <PageLoading label="Carregando distribuição…" variant="table" />;
  if (d.offline || !d.tid) return <DistOffline />;
  const tabs = distTabs(d);
  const view = tabs.some((t) => t.id === pick) ? pick : tabs[0]?.id;
  return (
    <>
      <CkPageHead title="Distribuição" eyebrow={d.net && !d.isCentral ? `Central: ${d.net.centralName}` : undefined} />
      {tabs.length > 0 && <CkTabs tabs={tabs} value={view} onChange={setPick} />}
      <div className="pd"><div className="pd-body"><DistView view={view} d={d} goTo={setPick} /></div></div>
    </>
  );
}

window.Distribuicao = Distribuicao;

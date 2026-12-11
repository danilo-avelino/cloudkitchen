// Transformados · componentes embutidos no módulo Produção (page-production.jsx)
// Desde 2026-07-12 NÃO é mais módulo próprio: catálogo (stock_items com
// item_kind='transformed'), receitas de produção (templates de lote) e análises
// (custo da porção, aproveitamento %, desperdício) viraram abas da Produção.
// Spec: PRD-PRODUCAO-E-DISTRIBUICAO.md §5.

const _trFmtBRL = (v) =>
  "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const _trParseNum = (raw) => {
  if (raw == null) return 0;
  const s = String(raw).trim().replace(/\./g, "").replace(",", ".");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
};

// Rótulo da porção ("100 g", "1,2 kg")
function _trPortionLabel(item) {
  if (!item || item.portionQty == null) return "—";
  const q = Number(item.portionQty);
  const unit = item.portionUnit || "kg";
  return unit === "kg" && q < 1
    ? `${(q * 1000).toLocaleString("pt-BR")} g`
    : `${q.toLocaleString("pt-BR")} ${unit}`;
}

// ---------------------------------------------------------------------
// Modal de transformado (criar/editar) — cria stock_items item_kind='transformed'
// ---------------------------------------------------------------------
function TransformedItemModal({ tid, categories, initial, onClose, onSaved }) {
  const [name, setName] = useState(initial?.name || "");
  const [catId, setCatId] = useState(initial?.catId || "");
  // Porção exibida em g ou kg; persistida como portion_qty + portion_unit
  const initPortion = initial?.portionQty != null
    ? (initial.portionUnit === "g" ? initial.portionQty : initial.portionQty * 1000)
    : "";
  const [portionG, setPortionG] = useState(initPortion !== "" ? String(initPortion).replace(".", ",") : "");
  const [reorder, setReorder] = useState(initial?.reorder ? String(initial.reorder).replace(".", ",") : "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [saving, setSaving] = useState(false); // guard de duplo-clique

  const portionGN = _trParseNum(portionG);
  const canSave = name.trim().length > 0;

  const save = async () => {
    if (saving || !canSave) return;
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        unit: "un",                                   // transformado é estocado em porções
        itemKind: "transformed",
        portionQty: portionGN > 0 ? portionGN / 1000 : null,  // grava em kg
        portionUnit: portionGN > 0 ? "kg" : null,
        catId: catId || null,
        reorder: _trParseNum(reorder) || 0,
        notes: notes || null,
        composeCmv: true,
      };
      if (initial?.id) {
        const { error } = await dbUpdateStockItem(initial.id, payload);
        if (error) throw error;
        window.showToast?.("Transformado atualizado", { tone: "ok" });
      } else {
        const { data, error } = await dbInsertStockItem(tid, { ...payload, qty: 0, cost: 0 });
        if (error) throw error;
        window.showToast?.(`"${data?.name || name}" criado — produza pelo módulo Produção`, { tone: "ok" });
      }
      onSaved();
    } catch (e) {
      window.showToast?.(`Erro ao salvar: ${e.message || e}`, { tone: "crit", ttl: 6000 });
      setSaving(false);
    }
  };

  return (
    <Modal
      title={initial ? `Editar ${initial.name}` : "Novo transformado"}
      subtitle="O transformado entra no estoque em porções (un). O custo vem das ordens de produção."
      width={480}
      onClose={saving ? undefined : onClose}
      footer={(
        <>
          <button type="button" className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
          <button type="button" className="btn" data-variant="primary" data-size="sm" onClick={save} disabled={saving || !canSave}>
            {saving ? "Carregando…" : (initial ? "Salvar" : "Criar transformado")}
          </button>
        </>
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <FormRow label="Nome">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder='Ex.: "Calabresa porcionada 100g"' autoFocus />
        </FormRow>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <FormRow label="Peso da porção (g)" hint="Usado no aproveitamento % e no rateio de custo em ordens com várias saídas.">
            <input className="input" value={portionG} onChange={(e) => setPortionG(e.target.value)} placeholder="100" inputMode="decimal" />
          </FormRow>
          <FormRow label="Estoque mínimo (porções)">
            <input className="input" value={reorder} onChange={(e) => setReorder(e.target.value)} placeholder="0" inputMode="decimal" />
          </FormRow>
        </div>
        <FormRow label="Categoria">
          <select className="select" value={catId} onChange={(e) => setCatId(e.target.value)}>
            <option value="">Sem categoria</option>
            {(categories || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </FormRow>
        <FormRow label="Observações">
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opcional" />
        </FormRow>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// Modal de receita de produção (template de lote)
// ---------------------------------------------------------------------
function ProductionRecipeModal({ tid, stockItems, initial, onClose, onSaved }) {
  // Combobox com busca — mesmo componente do modal de Requisições. Lido do
  // window aqui dentro (lazy) porque page-requests.jsx carrega DEPOIS deste
  // arquivo: referência solta no topo do módulo daria ReferenceError.
  const StockItemPicker = window.StockItemPicker;
  const rawItems = (stockItems || []).filter((i) => i.itemKind !== "transformed");
  const transformedItems = (stockItems || []).filter((i) => i.itemKind === "transformed");
  const byId = {};
  (stockItems || []).forEach((i) => { byId[i.id] = i; });

  const [name, setName] = useState(initial?.name || "");
  const [inputs, setInputs] = useState(
    initial?.inputs?.length
      ? initial.inputs.map((l) => ({ itemId: l.itemId, qty: String(l.qty).replace(".", ",") }))
      : [{ itemId: "", qty: "" }]
  );
  const [outputs, setOutputs] = useState(
    initial?.outputs?.length
      ? initial.outputs.map((l) => ({ itemId: l.itemId, expectedQty: l.expectedQty != null ? String(l.expectedQty) : "" }))
      : [{ itemId: "", expectedQty: "" }]
  );
  const [notes, setNotes] = useState(initial?.notes || "");
  const [saving, setSaving] = useState(false);

  const validInputs = inputs
    .map((l) => ({ item: byId[l.itemId], qtyN: _trParseNum(l.qty) }))
    .filter((l) => l.item && l.qtyN > 0);
  const validOutputs = outputs
    .map((l) => ({ item: byId[l.itemId], expN: _trParseNum(l.expectedQty) }))
    .filter((l) => l.item);
  const canSave = name.trim().length > 0 && validInputs.length > 0 && validOutputs.length > 0;

  const save = async () => {
    if (saving || !canSave) return;
    setSaving(true);
    try {
      const { error } = await dbSaveProductionRecipe(tid, {
        id: initial?.id || null,
        name: name.trim(),
        notes: notes || null,
        inputs: validInputs.map((l) => ({ itemId: l.item.id, qty: l.qtyN, unit: l.item.unit })),
        outputs: validOutputs.map((l) => ({ itemId: l.item.id, expectedQty: l.expN > 0 ? l.expN : null })),
      });
      if (error) throw error;
      window.showToast?.(initial ? "Receita atualizada" : "Receita criada", { tone: "ok" });
      onSaved();
    } catch (e) {
      window.showToast?.(`Erro ao salvar: ${e.message || e}`, { tone: "crit", ttl: 6000 });
      setSaving(false);
    }
  };

  const lineStyle = { display: "grid", gridTemplateColumns: "1fr 120px 28px", gap: 8, alignItems: "center" };

  return (
    <Modal
      title={initial ? `Editar receita` : "Nova receita de produção"}
      subtitle="Template de lote — pré-preenche ordens de produção. Sem efeito no estoque."
      width={600}
      onClose={saving ? undefined : onClose}
      footer={(
        <>
          <button type="button" className="btn" data-size="sm" onClick={onClose} disabled={saving}>Cancelar</button>
          <button type="button" className="btn" data-variant="primary" data-size="sm" onClick={save} disabled={saving || !canSave}>
            {saving ? "Carregando…" : "Salvar receita"}
          </button>
        </>
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <FormRow label="Nome da receita">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder='Ex.: "Porcionamento de calabresa (lote 10kg)"' autoFocus />
        </FormRow>

        <div>
          <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 8 }}>Insumos do lote</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {inputs.map((l, i) => {
              const item = byId[l.itemId];
              return (
                <div key={i} style={lineStyle}>
                  <StockItemPicker
                    items={rawItems} value={l.itemId}
                    placeholder="Selecione um insumo…"
                    disabledIds={inputs.map((x) => x.itemId).filter(Boolean)}
                    onChange={(id) => setInputs((cur) => cur.map((x, k) => k === i ? { ...x, itemId: id } : x))} />
                  <input className="input" placeholder={`Qtd${item ? ` (${item.unit})` : ""}`} value={l.qty} inputMode="decimal"
                    onChange={(e) => setInputs((cur) => cur.map((x, k) => k === i ? { ...x, qty: e.target.value } : x))} />
                  <button type="button" className="btn" data-variant="ghost" data-size="sm" title="Remover"
                    onClick={() => setInputs((cur) => cur.length > 1 ? cur.filter((_, k) => k !== i) : cur)}>
                    <I.X size={11} />
                  </button>
                </div>
              );
            })}
          </div>
          <button type="button" className="btn" data-size="sm" style={{ marginTop: 8 }}
            onClick={() => setInputs((cur) => [...cur, { itemId: "", qty: "" }])}>
            <I.Plus size={12} /> Adicionar insumo
          </button>
        </div>

        <div>
          <div style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--fg-3)", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 8 }}>Saídas esperadas do lote</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {outputs.map((l, i) => (
              <div key={i} style={lineStyle}>
                <StockItemPicker
                  items={transformedItems} value={l.itemId}
                  placeholder="Selecione um transformado…"
                  emptyLabel="Nenhum transformado encontrado"
                  disabledIds={outputs.map((x) => x.itemId).filter(Boolean)}
                  onChange={(id) => setOutputs((cur) => cur.map((x, k) => k === i ? { ...x, itemId: id } : x))} />
                <input className="input" placeholder="Porções" value={l.expectedQty} inputMode="decimal"
                  onChange={(e) => setOutputs((cur) => cur.map((x, k) => k === i ? { ...x, expectedQty: e.target.value } : x))} />
                <button type="button" className="btn" data-variant="ghost" data-size="sm" title="Remover"
                  onClick={() => setOutputs((cur) => cur.length > 1 ? cur.filter((_, k) => k !== i) : cur)}>
                  <I.X size={11} />
                </button>
              </div>
            ))}
          </div>
          <button type="button" className="btn" data-size="sm" style={{ marginTop: 8 }}
            onClick={() => setOutputs((cur) => [...cur, { itemId: "", expectedQty: "" }])}>
            <I.Plus size={12} /> Adicionar saída
          </button>
        </div>

        <FormRow label="Observações">
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opcional" />
        </FormRow>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// Análises a partir das ordens concluídas
// ---------------------------------------------------------------------
// Balde das faltas de inventário na tabela de consumo — não é uma operação, mas
// ocupa a mesma coluna. Prefixado para nunca colidir com um uuid de operação.
const _TR_INVENTORY_KEY = "__inventory";

// Filtro de período compartilhado pelas abas Análises e Consumo.
const _TR_ANALYTICS_PERIODS = [
  { id: "7",      label: "7 dias" },
  { id: "30",     label: "30 dias" },
  { id: "90",     label: "90 dias" },
  { id: "all",    label: "Tudo" },
  { id: "custom", label: "Personalizado" },
];

// Janela em ms (null nas duas pontas = sem limite). No personalizado as datas
// são lidas no fuso local: 'de' abre às 00:00 e 'até' fecha às 23:59:59.999,
// senão o próprio dia escolhido em 'até' ficaria de fora.
function _trRange(period, from, to) {
  if (period === "custom") {
    return {
      from: from ? new Date(`${from}T00:00:00`).getTime() : null,
      to:   to   ? new Date(`${to}T23:59:59.999`).getTime() : null,
    };
  }
  if (period === "all") return { from: null, to: null };
  return { from: Date.now() - Number(period) * 86400000, to: null };
}

function _trPeriodLabel(period, from, to) {
  if (period !== "custom") {
    return (_TR_ANALYTICS_PERIODS.find((p) => p.id === period)?.label || "").toLowerCase();
  }
  const f = from ? new Date(`${from}T00:00:00`).toLocaleDateString("pt-BR") : null;
  const t = to   ? new Date(`${to}T00:00:00`).toLocaleDateString("pt-BR")   : null;
  if (f && t) return `${f} a ${t}`;
  if (f) return `desde ${f}`;
  if (t) return `até ${t}`;
  return "sem limite de data";
}

function _trAnalytics(orders, range, itemId = null) {
  const inRange = (iso) => {
    if (range.from == null && range.to == null) return true;
    if (!iso) return false;
    const t = new Date(iso).getTime();
    return (range.from == null || t >= range.from) && (range.to == null || t <= range.to);
  };
  const completedAll = (orders || []).filter((o) => o.status === "completed" && inRange(o.completedAt));
  // Filtro por transformado: considera só as ordens que devolveram o item escolhido.
  const completed = itemId
    ? completedAll.filter((o) => (o.outputs || []).some((out) => out.itemId === itemId && out.returnedQty > 0))
    : completedAll;

  const byItem = {};
  let totalCost = 0, totalWaste = 0, wasteCostEst = 0;
  const yields = [];
  for (const o of completed) {
    // Custo total: no modo "todos" é o custo de entrada da ordem; filtrado por um
    // transformado, vira o custo atribuído às porções dele (somado abaixo).
    if (!itemId) totalCost += o.totalInputCost || 0;
    if (o.yieldPct != null) yields.push(o.yieldPct);
    if (o.wasteQty != null) {
      totalWaste += o.wasteQty;
      // Custo do desperdício estimado pelo custo médio por kg de entrada da ordem
      if (o.inputWeight > 0) wasteCostEst += o.wasteQty * ((o.totalInputCost || 0) / o.inputWeight);
    }
    for (const out of o.outputs || []) {
      if (out.returnedQty == null || out.returnedQty <= 0) continue;
      if (itemId && out.itemId !== itemId) continue; // só o transformado selecionado
      const k = out.itemId;
      if (!byItem[k]) byItem[k] = { itemId: k, name: out.name, ordersCount: 0, portions: 0, cost: 0, lastUnitCost: null, lastAt: null };
      byItem[k].ordersCount += 1;
      byItem[k].portions += out.returnedQty;
      byItem[k].cost += out.costShare || 0;
      const at = o.completedAt ? new Date(o.completedAt).getTime() : 0;
      if (byItem[k].lastAt == null || at >= byItem[k].lastAt) {
        byItem[k].lastAt = at;
        byItem[k].lastUnitCost = out.unitCost;
      }
    }
  }
  if (itemId) totalCost = Object.values(byItem).reduce((s, r) => s + r.cost, 0);
  const items = Object.values(byItem).map((r) => ({
    ...r,
    avgUnitCost: r.portions > 0 ? r.cost / r.portions : null,
  })).sort((a, b) => b.cost - a.cost);
  const avgYield = yields.length ? yields.reduce((s, y) => s + y, 0) / yields.length : null;
  return { completedCount: completed.length, totalCost, totalWaste, wasteCostEst, avgYield, items };
}

// Insumos que travam o cálculo de peso: cadastrados em unidade não-mássica e sem
// peso por unidade. Uma linha assim zera aproveitamento e desperdício da ordem
// inteira — as duas telas (desktop e mobile) mostram a mesma lista de culpados.
function _trMissingWeightInputs(orders, stockItems) {
  const byId = new Map((stockItems || []).map((i) => [i.id, i]));
  const m = new Map();
  for (const o of orders || []) {
    if (o.status !== "completed" && o.status !== "issued") continue;
    for (const l of o.inputs || []) {
      const u = String(l.unit || "").toLowerCase();
      if (u === "kg" || u === "g") continue;          // já é peso
      const it = byId.get(l.itemId);
      if (it && it.portionQty > 0) continue;          // peso unitário cadastrado
      if (l.itemId) m.set(l.itemId, it?.name || l.name);
    }
  }
  return [...m.values()];
}

// Transformados que já tiveram produção concluída — alimenta o seletor das
// Análises. Independe do período, pra a lista não sumir ao trocar de janela.
function _trProducedItems(orders) {
  const m = new Map();
  for (const o of orders || []) {
    if (o.status !== "completed") continue;
    for (const out of o.outputs || []) {
      if (out.returnedQty > 0 && out.itemId && !m.has(out.itemId)) m.set(out.itemId, out.name);
    }
  }
  return [...m.entries()].map(([id, name]) => ({ itemId: id, name })).sort((x, y) => x.name.localeCompare(y.name));
}

// Última produção concluída por transformado (itemId → timestamp)
function _trLastProdByItem(orders) {
  const out = {};
  for (const o of orders || []) {
    if (o.status !== "completed" || !o.completedAt) continue;
    for (const l of o.outputs || []) {
      // Saída esperada que não voltou fica gravada com returned 0 — não é produção
      if (!(l.returnedQty > 0)) continue;
      const at = new Date(o.completedAt).getTime();
      if (!out[l.itemId] || at > out[l.itemId]) out[l.itemId] = at;
    }
  }
  return out;
}

function TransformedAnalytics({ orders, stockItems }) {
  const [period, setPeriod] = useState("30");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [itemId, setItemId] = useState(""); // "" = todos os transformados
  const allTransformados = useMemo(() => _trProducedItems(orders), [orders]);
  // Se o item selecionado sair da lista (troca de dados), volta pra "todos".
  const activeItemId = allTransformados.some((t) => t.itemId === itemId) ? itemId : "";
  const range = _trRange(period, customFrom, customTo);
  const periodLabel = _trPeriodLabel(period, customFrom, customTo);
  const a = _trAnalytics(orders, range, activeItemId || null);
  const selectedName = allTransformados.find((t) => t.itemId === activeItemId)?.name || null;

  // Insumo em unidade não-mássica e sem peso cadastrado não entra no peso do
  // lote — e uma única linha assim zera aproveitamento e desperdício da ordem
  // inteira. Aponta quais são, já que o KPI só mostra "—" e não explica.
  const missingWeight = useMemo(() => _trMissingWeightInputs(orders, stockItems), [orders, stockItems]);

  return (
    <div className="stagger" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Filtros de transformado e período — escopam KPIs e a tabela. */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Transformado</span>
        <select className="select" value={activeItemId} onChange={(e) => setItemId(e.target.value)}
          style={{ minWidth: 240, maxWidth: "100%" }}>
          <option value="">Todos os transformados</option>
          {allTransformados.map((t) => (
            <option key={t.itemId} value={t.itemId}>{t.name}</option>
          ))}
        </select>
        <span style={{ fontSize: 12.5, color: "var(--fg-3)", marginLeft: 6 }}>Período</span>
        <CkSeg value={period} onChange={setPeriod} options={_TR_ANALYTICS_PERIODS} />
        {period === "custom" && (
          <>
            <span style={{ fontSize: 12, color: "var(--fg-2)" }}>de</span>
            <input type="date" className="input" value={customFrom} max={customTo || undefined}
              onChange={(e) => setCustomFrom(e.target.value)} />
            <span style={{ fontSize: 12, color: "var(--fg-2)" }}>até</span>
            <input type="date" className="input" value={customTo} min={customFrom || undefined}
              onChange={(e) => setCustomTo(e.target.value)} />
            {!customFrom && !customTo && (
              <span style={{ fontSize: 11, color: "var(--fg-3)" }}>selecione as datas (vazio = sem limite)</span>
            )}
          </>
        )}
        {activeItemId && (
          <button className="btn" data-size="sm" onClick={() => setItemId("")}>Limpar filtro</button>
        )}
        {selectedName && (
          <span style={{ fontSize: 12, color: "var(--fg-2)" }}>
            análise apenas de <strong style={{ color: "var(--fg-0)" }}>{selectedName}</strong>
          </span>
        )}
      </div>

      {missingWeight.length > 0 && (
        <div style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 14px", borderRadius: 4,
                      background: "var(--warn-soft)", border: "1px solid var(--warn-line)" }}>
          <I.AlertTriangle size={14} style={{ color: "var(--warn)", flexShrink: 0, marginTop: 2 }} />
          <div style={{ fontSize: 12, color: "var(--fg-1)", lineHeight: 1.55 }}>
            <strong>Desperdício não pode ser calculado</strong> enquanto houver insumo sem peso.
            Estes estão cadastrados em unidade e não têm peso por unidade:{" "}
            <strong style={{ color: "var(--fg-0)" }}>{missingWeight.join(", ")}</strong>.
            <div style={{ marginTop: 4, color: "var(--fg-2)" }}>
              Preencha <strong>Peso por unidade</strong> no cadastro de cada um, em <strong>Estoque</strong>.
              O desperdício é peso enviado − peso devolvido, então uma linha sem peso zera a conta do lote inteiro.
            </div>
          </div>
        </div>
      )}

      <CkKpiRow style={{ padding: 0 }} items={[
        { label: "Produções concluídas", value: String(a.completedCount), sub: periodLabel },
        { label: "Custo produzido", value: _trFmtBRL(a.totalCost), sub: "convertido em porções" },
        { label: "Aproveitamento médio", value: a.avgYield != null ? `${a.avgYield.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "—", sub: "peso devolvido ÷ peso enviado", tone: a.avgYield != null && a.avgYield < 90 ? "warn" : undefined },
        { label: "Desperdício", value: a.totalWaste > 0 ? `${a.totalWaste.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg` : "—", sub: a.totalWaste > 0 ? `≈ ${_trFmtBRL(a.wasteCostEst)} absorvidos no custo` : "sem desperdício no período", tone: a.totalWaste > 0 ? "warn" : undefined },
      ]} />

      <CkTableCard style={{ padding: 0 }}
        title="Por transformado"
        sub={`Custo médio e último custo da porção · base: devoluções concluídas · ${periodLabel}`}
        cols="minmax(0,2fr) 100px 130px 130px 140px 140px"
        head={[{ label: "Transformado" }, { label: "Produções", align: "right" }, { label: "Porções devolvidas", align: "right" }, { label: "Custo total", align: "right" }, { label: "Custo médio/porção", align: "right" }, { label: "Último custo/porção", align: "right" }]}
        empty="Nenhuma produção concluída no período — as análises aparecem após a primeira devolução lançada."
        rows={a.items.map((r) => ({
          key: r.itemId,
          cells: [
            <span style={{ fontWeight: 600, color: "var(--fg-0)" }}>{r.name}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.ordersCount}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.portions.toLocaleString("pt-BR")}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right", fontWeight: 600 }}>{_trFmtBRL(r.cost)}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.avgUnitCost != null ? _trFmtBRL(r.avgUnitCost) : "—"}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.lastUnitCost != null ? _trFmtBRL(r.lastUnitCost) : "—"}</span>,
          ],
        }))}
      />
    </div>
  );
}

// ---------------------------------------------------------------------
// Consumo dos transformados: por operação (marca) e, na central, por unidade
// da rede.
//
// Por operação — saídas de estoque dos transformados dentro da própria unidade,
// com a mesma regra do CMV: uso compartilhado rateia pelos splits da requisição
// e, sem split, o movimento vai inteiro para a operação nele. Produção e
// transferência da rede ficam de fora: convertem valor, não são consumo (a rede
// tem a tabela própria abaixo).
//
// Por unidade da rede (só central) — transferências recebidas, agregadas por
// unidade × transformado. Fase D do PRD.
// ---------------------------------------------------------------------
// Consumo por operação a partir das saídas de estoque dos transformados.
// Regra idêntica à do CMV: split rateia, sem split o movimento vai inteiro para
// a operação nele. Pura de propósito — desktop e mobile leem daqui.
function _trConsumptionRows(movements, splits, operations, stockItems) {
  const isNonCmv = window.isNonCmvMovement;              // lazy · widgets.jsx
  if (!movements) return null;
  const transformedIds = new Set(
    (stockItems || []).filter((i) => i.itemKind === "transformed").map((i) => i.id));
  const opNameById = {};
  for (const o of operations || []) opNameById[o.id] = o.name;
  const rows = {};
  const add = (opId, opName, itemId, itemName, qty, value, isInventory = false) => {
    const k = `${opId || "none"}|${itemId || itemName}`;
    if (!rows[k]) {
      rows[k] = { op: opName || opNameById[opId] || "Sem operação", item: itemName, qty: 0, value: 0, isInventory };
    }
    rows[k].qty += qty;
    rows[k].value += value;
  };
  for (const mv of movements) {
    if (!transformedIds.has(mv.itemId)) continue;
    const delta = Number(mv.delta) || 0;
    const qty = Math.abs(delta);
    if (qty <= 0) continue;
    const value = qty * (Number(mv.unitCost) || 0);

    // Falta apurada no inventário: sumiu do estoque sem passar por marca
    // nenhuma. Entra como linha própria, senão o consumo do porcionado não
    // fecha e a diferença parece não ter saído. Sobra (delta > 0) não é
    // consumo e fica de fora.
    if (mv.kind === "adjust") {
      if (mv.referenceType !== "closing_count" || delta >= 0) continue;
      add(_TR_INVENTORY_KEY, "Saída por inventário", mv.itemId, mv.item, qty, value, true);
      continue;
    }

    if (mv.kind !== "out") continue;
    if (isNonCmv(mv)) continue;
    const sp = mv.referenceId ? splits[mv.referenceId] : null;
    if (sp && sp.length > 0) {
      const totalPct = sp.reduce((s, x) => s + (x.pct || 0), 0) || 1;
      for (const s of sp) {
        const frac = (s.pct || 0) / totalPct;
        if (frac > 0) add(s.op, null, mv.itemId, mv.item, qty * frac, value * frac);
      }
    } else {
      add(mv.operationId, mv.operationName, mv.itemId, mv.item, qty, value);
    }
  }
  return Object.values(rows).sort((a, b) => b.value - a.value);
}

// Transferências de transformados recebidas pelas unidades da rede (só central),
// agregadas por unidade × transformado dentro da janela.
function _trNetworkRows(transfers, tid, range) {
  const rows = {};
  for (const t of transfers || []) {
    if (t.fromTenantId !== tid || t.status !== "received") continue;
    const at = t.receivedAt ? new Date(t.receivedAt).getTime() : null;
    if (range.from != null && (at == null || at < range.from)) continue;
    if (range.to   != null && (at == null || at > range.to))   continue;
    for (const it of t.items || []) {
      if (it.itemKind !== "transformed") continue;
      const k = `${t.toTenantId}|${it.fromItemId || it.name}`;
      if (!rows[k]) rows[k] = { unidade: t.toName || "—", item: it.name, qty: 0, value: 0 };
      rows[k].qty += it.qty;
      rows[k].value += it.qty * it.unitCost;
    }
  }
  return Object.values(rows).sort((a, b) => b.value - a.value);
}

function TransformedConsumption({ tid, isCentral, transfers, stockItems }) {
  const [period, setPeriod] = useState("30");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [movements, setMovements] = useState(null);      // null = carregando
  const [splits, setSplits] = useState({});
  const [operations, setOperations] = useState([]);
  const [loadError, setLoadError] = useState(null);

  const range = _trRange(period, customFrom, customTo);
  const periodLabel = _trPeriodLabel(period, customFrom, customTo);

  // As saídas vêm do banco por janela. A dependência é o filtro (period + datas)
  // e nunca o range calculado: em período relativo ele muda a cada render e o
  // efeito entraria em laço.
  useEffect(() => {
    if (!tid) return;
    let cancelled = false;
    setMovements(null);
    setLoadError(null);
    (async () => {
      const r = _trRange(period, customFrom, customTo);
      const fromIso = r.from != null ? new Date(r.from).toISOString() : null;
      const toIso   = r.to   != null ? new Date(r.to).toISOString()   : null;
      const [movRes, opRes] = await Promise.all([
        dbListStockMovements(tid, fromIso, toIso, { limit: 10000 }),
        dbListOperations(tid),
      ]);
      if (cancelled) return;
      if (movRes?.error) { setLoadError(movRes.error.message || String(movRes.error)); setMovements([]); return; }
      const movs = movRes?.data || [];
      const reqIds = movs
        .filter((m) => m.referenceType === "kitchen_request" && m.referenceId)
        .map((m) => m.referenceId);
      const spRes = await dbListSharedSplits(tid, reqIds);
      if (cancelled) return;
      setOperations(opRes?.data || []);
      setSplits(spRes?.data || {});
      setMovements(movs);
    })();
    return () => { cancelled = true; };
  }, [tid, period, customFrom, customTo]);

  const byOp = useMemo(
    () => _trConsumptionRows(movements, splits, operations, stockItems),
    [movements, splits, operations, stockItems]);

  const opTotal = (byOp || []).reduce((s, r) => s + r.value, 0);

  // Rede: as transferências já vêm carregadas na página (só na central).
  const netList = useMemo(
    () => (isCentral ? _trNetworkRows(transfers, tid, range) : []),
    [isCentral, transfers, tid, range.from, range.to]);
  const netTotal = netList.reduce((s, r) => s + r.value, 0);

  return (
    <div className="stagger" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>Período</span>
        <CkSeg value={period} onChange={setPeriod} options={_TR_ANALYTICS_PERIODS} />
        {period === "custom" && (
          <>
            <span style={{ fontSize: 12, color: "var(--fg-2)" }}>de</span>
            <input type="date" className="input" value={customFrom} max={customTo || undefined}
              onChange={(e) => setCustomFrom(e.target.value)} />
            <span style={{ fontSize: 12, color: "var(--fg-2)" }}>até</span>
            <input type="date" className="input" value={customTo} min={customFrom || undefined}
              onChange={(e) => setCustomTo(e.target.value)} />
            {!customFrom && !customTo && (
              <span style={{ fontSize: 11, color: "var(--fg-3)" }}>selecione as datas (vazio = sem limite)</span>
            )}
          </>
        )}
      </div>

      <CkKpiRow style={{ padding: 0 }} items={[
        { label: "Consumo nas operações", value: byOp ? _trFmtBRL(opTotal) : "—", sub: periodLabel },
        { label: "Transformados com saída", value: byOp ? String(new Set(byOp.map((r) => r.item)).size) : "—", sub: "itens diferentes" },
        { label: "Faltas de inventário", value: byOp ? _trFmtBRL(byOp.filter((r) => r.isInventory).reduce((x, r) => x + r.value, 0)) : "—", sub: "saíram sem marca", tone: byOp && byOp.some((r) => r.isInventory) ? "warn" : undefined },
        ...(isCentral ? [{ label: "Enviado à rede", value: _trFmtBRL(netTotal), sub: "transferências recebidas" }] : []),
      ]} />

      <CkTableCard style={{ padding: 0 }}
        title="Por operação"
        sub={`Transformados baixados no consumo da própria unidade e faltas de inventário (a custo) · ${periodLabel}`}
        cols="minmax(0,1.2fr) minmax(0,1.6fr) 110px 130px minmax(0,1fr)"
        head={[{ label: "Operação" }, { label: "Transformado" }, { label: "Porções", align: "right" }, { label: "Valor (a custo)", align: "right" }, { label: "Parte do consumo", align: "right" }]}
        empty={loadError ? `Erro ao carregar as saídas: ${loadError}` : byOp == null ? "Carregando consumo…" : "Nenhum transformado consumido no período — as baixas por requisição e os ajustes de inventário alimentam esta tabela."}
        rows={loadError || !byOp ? [] : byOp.map((r, i) => ({
          key: i,
          cells: [
            r.isInventory
              ? <span title="Falta apurada na contagem física — saiu do estoque sem marca"><CkPill tone="warn">{r.op}</CkPill></span>
              : <span style={{ fontWeight: 600, color: "var(--fg-0)" }}>{r.op}</span>,
            <span style={{ color: "var(--fg-2)" }}>{r.item}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.qty.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right", fontWeight: 600 }}>{_trFmtBRL(r.value)}</span>,
            <CkShare pct={opTotal > 0 ? (r.value / opTotal) * 100 : 0} color={r.isInventory ? "var(--warn)" : undefined} />,
          ],
        }))}
      />

      {isCentral && (
        <CkTableCard style={{ padding: 0 }}
          title="Por unidade da rede"
          sub={`Transformados enviados e recebidos pelas unidades (a custo) · ${_trFmtBRL(netTotal)} · ${periodLabel}`}
          cols="minmax(0,1.2fr) minmax(0,1.6fr) 110px 130px"
          head={[{ label: "Unidade" }, { label: "Transformado" }, { label: "Porções", align: "right" }, { label: "Valor (a custo)", align: "right" }]}
          empty="Nenhum transformado transferido para a rede no período."
          rows={netList.map((r, i) => ({
            key: i,
            cells: [
              <span style={{ fontWeight: 600, color: "var(--fg-0)" }}>{r.unidade}</span>,
              <span style={{ color: "var(--fg-2)" }}>{r.item}</span>,
              <span className="tnum" style={{ display: "block", textAlign: "right" }}>{r.qty.toLocaleString("pt-BR")}</span>,
              <span className="tnum" style={{ display: "block", textAlign: "right", fontWeight: 600 }}>{_trFmtBRL(r.value)}</span>,
            ],
          }))}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
// Catálogo de transformados (embutido na aba "Transformados" do módulo
// Produção — fusão pedida pelo usuário em 2026-07-12)
// ---------------------------------------------------------------------
function TransformedCatalog({ tid, stockItems, categories, orders, onChanged }) {
  const [itemModal, setItemModal] = useState(null); // null | 'new' | item
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);

  const transformedItems = (stockItems || []).filter((i) => i.itemKind === "transformed");

  const lastProdByItem = _trLastProdByItem(orders);

  const doConfirm = async () => {
    if (busy || !confirm) return;
    setBusy(true);
    try {
      const { error } = await dbDeleteStockItem(confirm.id);
      if (error) throw error;
      window.showToast?.("Transformado desativado", { tone: "ok" });
      setConfirm(null);
      await onChanged();
    } catch (e) {
      window.showToast?.(`Erro: ${e.message || e}`, { tone: "crit", ttl: 6000 });
    }
    setBusy(false);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <CkTableCard style={{ padding: 0 }}
        title="Catálogo de transformados"
        sub={`${transformedItems.length} ${transformedItems.length === 1 ? "item ativo" : "itens ativos"} · o custo da porção vem da última devolução da produção`}
        right={<button className="btn" data-variant="primary" data-size="sm" onClick={() => setItemModal("new")}><I.Plus size={12} /> Novo transformado</button>}
        cols="minmax(0,2fr) 110px 120px 120px 130px 80px"
        head={[{ label: "Transformado" }, { label: "Porção", align: "right" }, { label: "Custo/porção", align: "right" }, { label: "Em estoque", align: "right" }, { label: "Última produção" }, { label: "" }]}
        empty={<>Nenhum transformado cadastrado.<br />Cadastre aqui o que a produção devolve porcionado (ex.: "Calabresa porcionada 100g") — as ordens de saída ficam na aba Ordens.</>}
        rows={transformedItems.map((it) => ({
          key: it.id,
          cells: [
            <CkCell2 main={it.name} sub={it.cat} strong />,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{it.portionQty != null ? _trPortionLabel(it) : "—"}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right" }}>{it.cost > 0 ? _trFmtBRL(it.cost) : "—"}</span>,
            <span className="tnum" style={{ display: "block", textAlign: "right", fontWeight: 600, color: it.status === "crit" ? "var(--crit)" : it.status === "warn" ? "var(--warn)" : "var(--fg-0)" }}>{it.qty.toLocaleString("pt-BR")} un</span>,
            <span className="tnum" style={{ color: "var(--fg-2)" }}>{lastProdByItem[it.id] ? new Date(lastProdByItem[it.id]).toLocaleDateString("pt-BR") : "—"}</span>,
            <span style={{ display: "flex", justifyContent: "flex-end", whiteSpace: "nowrap" }}>
              <button className="btn" data-variant="ghost" data-size="sm" title="Editar" onClick={() => setItemModal(it)}><I.Edit size={12} /></button>
              <button className="btn" data-variant="ghost" data-size="sm" title="Desativar" onClick={() => setConfirm(it)}><I.Trash size={12} /></button>
            </span>,
          ],
        }))}
      />

      {itemModal && (
        <TransformedItemModal
          tid={tid} categories={categories}
          initial={itemModal === "new" ? null : itemModal}
          onClose={() => setItemModal(null)}
          onSaved={async () => { setItemModal(null); await onChanged(); }}
        />
      )}

      <ConfirmDialog
        open={!!confirm}
        title="Desativar transformado"
        message={confirm ? `Desativar "${confirm.name}"? O item some das listas, mas o histórico de movimentações é preservado.` : ""}
        confirmLabel="Desativar"
        busy={busy}
        onConfirm={doConfirm}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------
// Receitas de produção (embutido na aba "Receitas" do módulo Produção)
// ---------------------------------------------------------------------
function ProductionRecipesPanel({ tid, stockItems, recipes, onChanged }) {
  const [recipeModal, setRecipeModal] = useState(null); // null | 'new' | recipe
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);

  const itemNameById = {};
  (stockItems || []).forEach((i) => { itemNameById[i.id] = i.name; });

  const doConfirm = async () => {
    if (busy || !confirm) return;
    setBusy(true);
    try {
      const { error } = await dbDeleteProductionRecipe(confirm.id);
      if (error) throw error;
      window.showToast?.("Receita excluída", { tone: "ok" });
      setConfirm(null);
      await onChanged();
    } catch (e) {
      window.showToast?.(`Erro: ${e.message || e}`, { tone: "crit", ttl: 6000 });
    }
    setBusy(false);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <CkTableCard style={{ padding: 0 }}
        title="Receitas de produção"
        sub="Templates de lote (insumos → porções esperadas) que pré-preenchem as ordens de saída"
        right={<button className="btn" data-variant="primary" data-size="sm" onClick={() => setRecipeModal("new")}><I.Plus size={12} /> Nova receita</button>}
        cols="minmax(0,1.3fr) minmax(0,2fr) minmax(0,1.5fr) 80px"
        head={[{ label: "Receita" }, { label: "Insumos" }, { label: "Saídas esperadas" }, { label: "" }]}
        empty={<>Nenhuma receita de produção.<br />Ex.: "Porcionamento de calabresa (lote 10 kg)" — ao criar a ordem de saída, escolha a receita e os insumos entram preenchidos.</>}
        rows={(recipes || []).map((r) => ({
          key: r.id,
          cells: [
            <CkCell2 main={r.name} sub={`${r.inputs.length} ${r.inputs.length === 1 ? "insumo" : "insumos"}`} strong />,
            <span style={{ color: "var(--fg-2)" }}>{r.inputs.map((l) => `${itemNameById[l.itemId] || "?"} (${l.qty.toLocaleString("pt-BR")} ${l.unit})`).join(", ")}</span>,
            <span style={{ color: "var(--fg-2)" }}>{r.outputs.map((l) => `${itemNameById[l.itemId] || "?"}${l.expectedQty ? ` · ${l.expectedQty.toLocaleString("pt-BR")} porções` : ""}`).join(", ")}</span>,
            <span style={{ display: "flex", justifyContent: "flex-end", whiteSpace: "nowrap" }}>
              <button className="btn" data-variant="ghost" data-size="sm" title="Editar" onClick={() => setRecipeModal(r)}><I.Edit size={12} /></button>
              <button className="btn" data-variant="ghost" data-size="sm" title="Excluir" onClick={() => setConfirm(r)}><I.Trash size={12} /></button>
            </span>,
          ],
        }))}
      />

      {recipeModal && (
        <ProductionRecipeModal
          tid={tid} stockItems={stockItems}
          initial={recipeModal === "new" ? null : recipeModal}
          onClose={() => setRecipeModal(null)}
          onSaved={async () => { setRecipeModal(null); await onChanged(); }}
        />
      )}

      <ConfirmDialog
        open={!!confirm}
        title="Excluir receita"
        message={confirm ? `Excluir a receita "${confirm.name}"?` : ""}
        confirmLabel="Excluir"
        busy={busy}
        onConfirm={doConfirm}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

// Componentes consumidos pelo módulo Produção (page-production.jsx) — o
// Transformados deixou de ser módulo próprio em 2026-07-12 e virou abas lá.
// As funções puras vão junto: page-mobile-production.jsx monta as mesmas abas
// no tablet e precisa das MESMAS regras (fork só de layout, nunca de lógica).
Object.assign(window, {
  TransformedCatalog, ProductionRecipesPanel, TransformedAnalytics, TransformedConsumption,
  TransformedItemModal, ProductionRecipeModal,
  trAnalytics: _trAnalytics, trRange: _trRange, trPeriodLabel: _trPeriodLabel,
  TR_ANALYTICS_PERIODS: _TR_ANALYTICS_PERIODS,
  trMissingWeightInputs: _trMissingWeightInputs, trLastProdByItem: _trLastProdByItem,
  trProducedItems: _trProducedItems,
  trConsumptionRows: _trConsumptionRows, trNetworkRows: _trNetworkRows,
});

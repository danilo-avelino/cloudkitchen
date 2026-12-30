// Componentes compartilhados (Modal + FormRow + Confirm) usados em várias páginas
function Modal({ title, subtitle, onClose, children, footer, width = 480, minHeight }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose && onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 200,
      background: "rgba(22,24,27,0.42)",
      display: "grid", placeItems: "center", padding: 20,
      animation: "fadeUp 160ms ease both",
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        width, maxWidth: "calc(100vw - 32px)", maxHeight: "92vh",
        minHeight: minHeight || undefined,
        background: "var(--bg-1)", border: "1px solid var(--line)",
        borderRadius: 16, display: "flex", flexDirection: "column",
        boxShadow: "0 24px 60px -16px rgba(22,24,27,0.35)",
      }}>
        <div style={{
          padding: "18px 22px", borderBottom: "1px solid var(--line)",
          display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12,
        }}>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.015em" }}>{title}</h2>
            {subtitle && <div style={{ fontSize: 13, color: "var(--fg-2)", marginTop: 4 }}>{subtitle}</div>}
          </div>
          <button type="button" className="btn" data-variant="ghost" data-size="sm" onClick={onClose} title="Fechar" aria-label="Fechar">
            <I.X size={15} />
          </button>
        </div>
        <div style={{ flex: 1, overflow: "auto", padding: "20px 22px" }}>{children}</div>
        {footer && (
          <div style={{
            padding: "14px 22px", borderTop: "1px solid var(--line)",
            display: "flex", justifyContent: "flex-end", gap: 8,
          }}>{footer}</div>
        )}
      </div>
    </div>
  );
}

// =====================================================================
// <ConfirmDialog> · substituto interno para window.confirm()
// =====================================================================
// Use no lugar de confirm() do navegador para ações destrutivas (excluir,
// resetar, etc.). Renderiza por cima de qualquer Modal aberto (z-index 250).
//
// Props:
//   open         · controla visibilidade
//   title        · cabeçalho curto (ex. "Excluir lançamento")
//   message      · descrição da ação — string ou nó React
//   confirmLabel · texto do botão primário (default "Confirmar")
//   cancelLabel  · texto do botão secundário (default "Cancelar")
//   tone         · "danger" (default) | "neutral"
//   busy         · desabilita os botões enquanto a ação roda
//   onConfirm / onCancel · handlers
function ConfirmDialog({
  open,
  title = "Confirmar ação",
  message,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  tone = "danger",
  busy = false,
  onConfirm,
  onCancel,
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (busy) return;
      if (e.key === "Escape") { e.preventDefault(); onCancel && onCancel(); }
      if (e.key === "Enter")  { e.preventDefault(); onConfirm && onConfirm(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onConfirm, onCancel]);

  if (!open) return null;

  const isDanger = tone === "danger";
  const accent = isDanger ? "var(--crit)" : "var(--accent-bright)";
  const accentSoft = isDanger ? "var(--crit-soft)" : "var(--accent-soft)";
  const accentLine = isDanger ? "var(--crit-line)" : "var(--accent-line)";

  return (
    <div
      style={{
        position: "fixed", inset: 0, zIndex: 250,
        background: "rgba(22,24,27,0.5)",
        display: "grid", placeItems: "center", padding: 20,
        animation: "fadeUp 140ms ease both",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        style={{
          width: 420, maxWidth: "calc(100vw - 32px)",
          background: "var(--bg-1)",
          border: "1px solid var(--line)",
          borderRadius: 16,
          boxShadow: "0 24px 60px -16px rgba(22,24,27,0.4)",
          display: "flex", flexDirection: "column",
        }}
      >
        <div style={{ padding: "20px 22px 16px", display: "flex", gap: 14, alignItems: "flex-start" }}>
          <div style={{
            flexShrink: 0,
            width: 38, height: 38, borderRadius: 10,
            background: accentSoft, border: "1px solid " + accentLine,
            display: "grid", placeItems: "center", color: accent,
          }}>
            <I.AlertTriangle size={18} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2
              id="confirm-dialog-title"
              style={{ margin: 0, fontSize: 16, fontWeight: 600, color: "var(--fg-0)", letterSpacing: "-0.015em" }}
            >
              {title}
            </h2>
            {message && (
              <div style={{ fontSize: 13, color: "var(--fg-2)", marginTop: 6, lineHeight: 1.5 }}>
                {message}
              </div>
            )}
          </div>
        </div>
        <div style={{
          padding: "12px 18px",
          borderTop: "1px solid var(--line)",
          display: "flex", justifyContent: "flex-end", gap: 8,
          background: "var(--bg-0)",
          borderBottomLeftRadius: 16, borderBottomRightRadius: 16,
        }}>
          <button
            type="button"
            className="btn"
            data-size="sm"
            onClick={onCancel}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className="btn"
            data-variant={isDanger ? "danger" : "primary"}
            data-size="sm"
            onClick={onConfirm}
            disabled={busy}
            autoFocus
          >
            {busy ? "Processando…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function FormRow({ label, hint, children }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--fg-2)" }}>{label}</span>
      {children}
      {hint && <span style={{ fontSize: 12, color: "var(--fg-3)" }}>{hint}</span>}
    </label>
  );
}

// Helper de feedback de "ainda em desenvolvimento" — usado por botões que exigem
// integração externa (Exportar, Importar iFood, Conectar, etc.) enquanto não temos backend.
function notImplemented(label, opts = {}) {
  if (typeof window.showToast === "function") {
    window.showToast(`${label} · em breve`, { tone: "warn", ...opts });
  }
}

// =====================================================================
// Helpers de movimentação de estoque (entrada/saída) — fallback MOCK
// =====================================================================
// Mutam MOCK.STOCK_ITEMS direto · usado só quando o DB está offline.
// Online, as movimentações vão via dbApplyStockMovement → INSERT em
// stock_movements; o trigger no Postgres recalcula qty/custo médio.

function _normalizeName(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .trim();
}

// Parse de "12 kg" / "20 und" / "0,5 kg" → { qty, unit }
function parseQtyText(raw) {
  const m = String(raw || "").match(/([\d,.]+)\s*(.*)/);
  if (!m) return { qty: 0, unit: "" };
  return {
    qty:  parseFloat(m[1].replace(",", ".")) || 0,
    unit: (m[2] || "").trim(),
  };
}

// Encontra um item em `pool` (lista) que casa com o nome dado · case + acento-insensitive.
// Tenta match exato primeiro, depois inclusão parcial (qualquer direção).
// Default pool é `MOCK.STOCK_ITEMS` pra retro-compat; chamadas modernas devem passar a lista.
function findStockItemByName(name, pool) {
  const list = pool || (window.MOCK && MOCK.STOCK_ITEMS) || [];
  const target = _normalizeName(name);
  if (!target) return null;
  let found = list.find((it) => _normalizeName(it.name) === target);
  if (found) return found;
  found = list.find((it) => {
    const ni = _normalizeName(it.name);
    return ni.includes(target) || target.includes(ni);
  });
  return found || null;
}

// Recalcula status (ok / warn / crit) com base em qty x reorder.
// Espelha a lógica em page-stock.jsx.
function computeStockStatus(it) {
  if (!it) return "ok";
  if (it.qty <= 0) return "crit";
  if (it.reorder > 0 && it.qty < it.reorder * 0.25) return "crit";
  if (it.qty < it.reorder) return "warn";
  return "ok";
}

// Movimentações que convertem/transferem valor sem consumo NÃO compõem CMV:
// produção/porcionamento ('production_order') e transferências da rede de
// suprimentos ('supply_transfer'). A exceção é a saída "direto na cozinha"
// ('supply_transfer_kitchen'), que é consumo real e conta normalmente.
// Espelha PRD-PRODUCAO-E-DISTRIBUICAO.md §3.2.
const NON_CMV_REFERENCE_TYPES = ["production_order", "supply_transfer"];
function isNonCmvMovement(mv) {
  return NON_CMV_REFERENCE_TYPES.includes(mv?.referenceType);
}

// Destino/origem de uma movimentação, para os históricos de estoque.
// Movimento de produção e de transferência da rede NÃO têm operation_id — a
// coluna "Operação" ficava "—" e o insumo parecia ter sumido sem destino.
// Isto complementa a operação, não substitui: quando os dois existem, a UI
// mostra os dois.
const MOVEMENT_ORIGIN_META = {
  production_order:        { label: "Produção",       tone: "info",    hint: "Insumo enviado para produção/porcionamento" },
  supply_transfer:         { label: "Rede",           tone: "info",    hint: "Transferência da rede de suprimentos" },
  supply_transfer_kitchen: { label: "Rede · cozinha", tone: "warn",    hint: "Recebido da rede direto na cozinha (consumo imediato)" },
  closing_count:           { label: "Inventário",     tone: "neutral", hint: "Ajuste de contagem física" },
  receipt_photo:           { label: "Nota por foto",  tone: "neutral", hint: "Entrada conferida pela foto da nota" },
  kitchen_request:         { label: "Requisição",     tone: "neutral", hint: "Baixa por requisição da cozinha" },
};
function movementOrigin(mv) {
  return MOVEMENT_ORIGIN_META[mv?.referenceType] || null;
}

// Pílula compacta do destino — usada ao lado do nome da operação nos históricos.
function MovementOriginBadge({ mv, style }) {
  const o = movementOrigin(mv);
  if (!o) return null;
  return (
    <span className="badge" data-tone={o.tone} data-flat title={o.hint}
          style={{ whiteSpace: "nowrap", ...style }}>
      {o.label}
    </span>
  );
}

// Aplica uma movimentação no item:
//   deltaQty > 0  → entrada (substitui o custo do insumo pelo da última compra)
//   deltaQty < 0  → saída
// Retorna { ok, oldQty, newQty } ou null se item inválido.
//
// IMPORTANTE (2026-05-26): trocamos custo médio ponderado por "custo da última
// compra" — o usuário quer que o estoque reflita o que pagou no último recebimento,
// sem cálculos extras. Espelha o trigger `app.tg_apply_stock_movement` no Postgres.
function applyStockMovement(stockItem, deltaQty, newUnitCost) {
  if (!stockItem) return null;
  const oldQty  = Number(stockItem.qty)  || 0;
  const delta   = Number(deltaQty)       || 0;
  const newQty  = oldQty + delta;

  // Entrada com custo informado → sobrescreve o custo do insumo.
  if (delta > 0 && Number(newUnitCost) > 0) {
    stockItem.cost = Number(Number(newUnitCost).toFixed(4));
  }
  stockItem.qty    = Math.max(0, Number(newQty.toFixed(3)));
  stockItem.status = computeStockStatus(stockItem);
  return { ok: true, oldQty, newQty: stockItem.qty };
}

// =====================================================================
// <PendingFeature> · marcador visual de funcionalidade pendente
// =====================================================================
// Use quando uma parte do produto depende de backend/infra que ainda não foi
// integrada. Deixa o gancho visível (badge inline ou bloco completo) pra
// rastreabilidade — o usuário lembra o que falta sem consultar notas externas.
//
// Variants:
//   "badge"  → pílula compacta inline (default)
//   "block"  → card explicativo com ícone + título + descrição (use em
//              seções inteiras que são placeholders)
//   "inline" → texto pequeno cinza (use em rótulos secundários)
function SummaryStat({ label, value, tone }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      <span style={{ fontSize: 12, fontWeight: 500, color: "var(--fg-3)" }}>{label}</span>
      <span className="mono" style={{
        fontSize: 16, fontWeight: 500,
        color: tone === "crit" ? "var(--crit)" : tone === "ok" ? "var(--ok)" : tone === "warn" ? "var(--warn)" : "var(--fg-0)",
      }}>{value}</span>
    </div>
  );
}

// ============= Pendências de lançamento (saldo negativo) =============
// "Pendência de lançamento" = insumo com saldo negativo no sistema: houve baixa
// (saída/requisição) sem a entrada correspondente. Quase sempre o produto entrou
// fisicamente no estoque sem a nota ser lançada. Itens em categoria com alertas
// desligados ("ignorar alertas") são omitidos — não geram ruído nesse alerta.
function pendingEntryItems(list) {
  return (list || [])
    .filter((i) => Number(i.qty) < 0 && i.catAlertsEnabled !== false)
    .sort((a, b) => Number(a.qty) - Number(b.qty)); // mais negativo primeiro
}

// Modal de alerta — abre ao entrar em Estoque/Requisições (desktop) quando há
// pendências. Lista os itens com saldo negativo p/ o operador lançar a entrada.
function PendingEntryModal({ items = [], onClose }) {
  return (
    <Modal
      title="Pendências de lançamento"
      subtitle="Insumos com saída registrada, mas sem a entrada correspondente"
      width={400}
      onClose={onClose}
      footer={<button className="btn" data-variant="primary" data-size="sm" onClick={onClose}>Entendi</button>}
    >
      <div style={{ fontSize: 12, color: "var(--fg-2)", lineHeight: 1.45, marginBottom: 12 }}>
        Provavelmente entraram no estoque físico sem a nota lançada. Lance a <strong style={{ color: "var(--fg-0)" }}>entrada</strong> destes itens no Estoque.
      </div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {items.map((it, i) => (
          <div key={it.id} style={{
            display: "flex", alignItems: "baseline", gap: 8,
            padding: "6px 0",
            borderTop: i === 0 ? "none" : "1px solid var(--line-soft)",
          }}>
            <span style={{ color: "var(--crit)", fontSize: 11, lineHeight: "16px" }}>•</span>
            <span style={{ fontSize: 12.5, color: "var(--fg-0)", flex: 1, minWidth: 0 }}>{it.name}</span>
            <span style={{ fontSize: 10.5, color: "var(--fg-3)", whiteSpace: "nowrap" }}>{it.cat || "Sem categoria"}</span>
          </div>
        ))}
      </div>
    </Modal>
  );
}

// Gate: monta junto da página, abre o modal UMA vez por entrada (remontagem)
// quando há pendências. `stockItems` vem da própria página (já carregado do DB).
function PendingEntryAlert({ stockItems = [] }) {
  const pend = useMemo(() => pendingEntryItems(stockItems), [stockItems]);
  const [open, setOpen] = useState(false);
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current || pend.length === 0) return; // só abre uma vez por montagem
    openedRef.current = true;
    setOpen(true);
  }, [pend.length]);
  if (!open || pend.length === 0) return null;
  return <PendingEntryModal items={pend} onClose={() => setOpen(false)} />;
}

function PendingFeature({ variant = "badge", label, hint, children, style: extra }) {
  if (variant === "block") {
    return (
      <div style={{
        padding: "16px 18px",
        background: "var(--bg-2)",
        border: "1px dashed var(--line-strong)",
        borderRadius: 6,
        display: "flex", alignItems: "flex-start", gap: 12,
        ...(extra || {}),
      }}>
        <div style={{
          flexShrink: 0, width: 32, height: 32, borderRadius: 6,
          background: "var(--warn-soft)", border: "1px solid var(--warn-line)",
          display: "grid", placeItems: "center", color: "var(--warn)",
        }}>
          <I.AlertTriangle size={15} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{
            display: "flex", alignItems: "baseline", gap: 8, marginBottom: 4,
          }}>
            <span style={{
              fontSize: 13, fontWeight: 500, color: "var(--fg-0)",
            }}>{label || "Em breve"}</span>
            <span style={{
              fontFamily: "var(--mono)", fontSize: 9, color: "var(--warn)",
              letterSpacing: "0.08em", textTransform: "uppercase",
              padding: "1px 6px", border: "1px solid var(--warn-line)",
              background: "var(--warn-soft)", borderRadius: 99,
            }}>pendente</span>
          </div>
          {hint && (
            <div style={{ fontSize: 11.5, color: "var(--fg-2)", lineHeight: 1.5 }}>{hint}</div>
          )}
          {children && <div style={{ marginTop: 8 }}>{children}</div>}
        </div>
      </div>
    );
  }
  if (variant === "inline") {
    return (
      <span title={hint} style={{
        fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--warn)",
        letterSpacing: "0.06em", textTransform: "uppercase",
        ...(extra || {}),
      }}>
        {label || "em breve"}
      </span>
    );
  }
  // badge default
  return (
    <span title={hint} style={{
      display: "inline-flex", alignItems: "center", gap: 4,
      fontFamily: "var(--mono)", fontSize: 9, fontWeight: 500,
      color: "var(--warn)",
      letterSpacing: "0.06em", textTransform: "uppercase",
      padding: "2px 7px",
      background: "var(--warn-soft)", border: "1px solid var(--warn-line)",
      borderRadius: 99, cursor: hint ? "help" : "default",
      ...(extra || {}),
    }}>
      <span style={{ width: 5, height: 5, borderRadius: 50, background: "var(--warn)" }} />
      {label || "em breve"}
    </span>
  );
}

// =====================================================================
// <PageLoading> · skeleton de carregamento para páginas inteiras
// =====================================================================
// Use no topo do return da página enquanto o fetch inicial não terminou:
//   if (loading) return <PageLoading label="Carregando faturamento…" variant="table" />;
//
// Variants:
//   "dashboard" · grid de KPIs + dois cards grandes (Dashboard, CMV)
//   "table"     · linha de filtros + tabela (Stock, Revenue, Recipes, etc.)
//   "cards"     · grid de cards (Requests, Purchases)
//   "form"      · coluna de campos (Settings)
//   "minimal"   · só spinner + label centralizado
function PageLoading({ label = "Carregando…", hint = "Buscando dados do servidor", variant = "table" }) {
  const skel = (w, h, extra) => (
    <div className="skel" style={{ width: w, height: h, ...(extra || {}) }} />
  );

  const block = (children) => (
    <div style={{
      position: "relative",
      flex: 1, minHeight: 0, height: "100%",
      padding: "20px 28px 32px",
      display: "flex", flexDirection: "column", gap: 18,
      animation: "fadeUp 200ms ease both",
    }}>
      {children}
    </div>
  );

  const headerRow = (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", marginBottom: 4 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {skel(80, 9)}
        {skel(220, 22)}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        {skel(96, 30, { borderRadius: 4 })}
        {skel(120, 30, { borderRadius: 4 })}
      </div>
    </div>
  );

  let body;
  if (variant === "dashboard") {
    body = (
      <>
        {headerRow}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} style={{
              padding: 14, background: "var(--bg-1)", border: "1px solid var(--line)",
              borderRadius: 6, display: "flex", flexDirection: "column", gap: 10,
            }}>
              {skel(60, 9)}
              {skel(120, 24)}
              {skel(80, 9)}
            </div>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1.6fr 1fr", gap: 12 }}>
          <div style={{ padding: 16, background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 6, display: "flex", flexDirection: "column", gap: 12 }}>
            {skel(140, 12)}
            {skel("100%", 180, { borderRadius: 4 })}
          </div>
          <div style={{ padding: 16, background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 6, display: "flex", flexDirection: "column", gap: 10 }}>
            {skel(140, 12)}
            {Array.from({ length: 4 }).map((_, i) => skel("100%", 28, { borderRadius: 4 }))}
          </div>
        </div>
      </>
    );
  } else if (variant === "cards") {
    body = (
      <>
        {headerRow}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 12 }}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} style={{
              padding: 14, background: "var(--bg-1)", border: "1px solid var(--line)",
              borderRadius: 6, display: "flex", flexDirection: "column", gap: 10,
            }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                {skel(80, 11)}
                {skel(50, 11)}
              </div>
              {skel("80%", 16)}
              {skel("100%", 10)}
              {skel("90%", 10)}
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                {skel(56, 22, { borderRadius: 99 })}
                {skel(56, 22, { borderRadius: 99 })}
              </div>
            </div>
          ))}
        </div>
      </>
    );
  } else if (variant === "form") {
    body = (
      <>
        {headerRow}
        <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 640 }}>
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {skel(100, 9)}
              {skel("100%", 32, { borderRadius: 4 })}
            </div>
          ))}
        </div>
      </>
    );
  } else if (variant === "minimal") {
    body = null;
  } else {
    // "table" default
    body = (
      <>
        {headerRow}
        <div style={{ display: "flex", gap: 8 }}>
          {skel(120, 28, { borderRadius: 99 })}
          {skel(96, 28, { borderRadius: 99 })}
          {skel(96, 28, { borderRadius: 99 })}
        </div>
        <div style={{
          background: "var(--bg-1)", border: "1px solid var(--line)",
          borderRadius: 6, padding: 14, display: "flex", flexDirection: "column", gap: 10,
        }}>
          <div style={{ display: "flex", gap: 10 }}>
            {skel(140, 11)}
            <div style={{ flex: 1 }} />
            {skel(80, 11)}
            {skel(80, 11)}
            {skel(80, 11)}
          </div>
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} style={{ display: "flex", gap: 10, alignItems: "center", padding: "6px 0", borderTop: i === 0 ? "1px solid var(--line)" : "1px solid var(--line-soft)" }}>
              {skel(180, 12)}
              <div style={{ flex: 1 }} />
              {skel(64, 11)}
              {skel(64, 11)}
              {skel(64, 11)}
            </div>
          ))}
        </div>
      </>
    );
  }

  return block(
    <>
      {body}
      <div style={{
        position: "absolute", bottom: 24, left: "50%", transform: "translateX(-50%)",
        display: "flex", alignItems: "center", gap: 10,
        padding: "8px 14px",
        background: "var(--bg-1)", border: "1px solid var(--line-strong)",
        borderRadius: 99,
        boxShadow: "0 8px 24px -6px rgba(0,0,0,0.4)",
        pointerEvents: "none",
      }}>
        <span
          aria-hidden="true"
          style={{
            width: 12, height: 12, borderRadius: "50%",
            border: "1.5px solid var(--line-strong)",
            borderTopColor: "var(--accent-bright)",
            animation: "pl-spin 0.9s linear infinite",
          }}
        />
        <span style={{ fontSize: 11.5, color: "var(--fg-1)", fontWeight: 500 }}>{label}</span>
        {hint && <span style={{ fontSize: 11, color: "var(--fg-3)" }}>· {hint}</span>}
      </div>
    </>
  );
}

// ============= Kit do redesign 2026-12 =============
// Peças repetidas em todas as telas redesenhadas (canvas "Cloud Kitchen · Novo Dashboard"):
// cabeçalho da página, abas sublinhadas, controle segmentado grafite, selo e cartão de seção.

// Cabeçalho: linha de contexto (eyebrow) + h1 grande; ações à direita.
function CkPageHead({ eyebrow, title, actions, style }) {
  return (
    <div style={{ padding: "28px 32px 0", ...style }}>
      <header style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          {eyebrow && <span className="tnum" style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{eyebrow}</span>}
          <h1 style={{ margin: 0, fontSize: 30, fontWeight: 600, letterSpacing: "-0.03em", lineHeight: 1.1, color: "var(--fg-0)" }}>{title}</h1>
        </div>
        {actions && <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>{actions}</div>}
      </header>
    </div>
  );
}

// Abas da página · sublinhado. tabs = [{ id, label, count?, tone? }]
function CkTabs({ tabs, value, onChange, style }) {
  return (
    <nav aria-label="Seções" style={{ display: "flex", flexWrap: "wrap", gap: 22, padding: "14px 32px 0", borderBottom: "1px solid var(--line)", ...style }}>
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <button key={t.id} type="button" aria-current={on ? "page" : undefined} onClick={() => onChange(t.id)} style={{
            display: "inline-flex", alignItems: "center", gap: 6,
            background: "transparent", border: "none", fontFamily: "inherit", cursor: "pointer",
            padding: "10px 0 12px", marginBottom: -1, fontSize: 13.5, letterSpacing: "-0.005em",
            fontWeight: on ? 600 : 500, color: on ? "var(--fg-0)" : "var(--fg-2)",
            borderBottom: `2px solid ${on ? (t.tone === "crit" ? "var(--crit)" : "var(--accent-bright)") : "transparent"}`,
          }}>
            {t.label}
            {t.count != null && <span className="tnum" style={{ fontSize: 12, fontWeight: 600, color: t.tone === "crit" ? "var(--crit)" : "var(--fg-3)" }}>{t.count}</span>}
          </button>
        );
      })}
    </nav>
  );
}

// Abas no celular · chips roláveis (ativo grafite).
function CkChips({ tabs, value, onChange, style }) {
  return (
    <div role="tablist" aria-label="Seções" style={{ display: "flex", gap: 6, padding: "10px 14px", overflowX: "auto", borderBottom: "1px solid var(--line)", flexShrink: 0, ...style }}>
      {tabs.map((t) => {
        const on = t.id === value;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => onChange(t.id)} style={{
            flex: "none", height: 36, padding: "0 14px", borderRadius: 999, fontSize: 14, fontWeight: 500, whiteSpace: "nowrap",
            fontFamily: "inherit", cursor: "pointer",
            border: `1px solid ${on ? "var(--fg-0)" : "var(--line)"}`,
            background: on ? "var(--fg-0)" : "var(--bg-1)", color: on ? "var(--bg-1)" : "var(--fg-2)",
          }}>
            {t.label}
            {t.count != null && <span className="tnum" style={{ marginLeft: 6, fontSize: 12.5, fontWeight: 600, opacity: 0.7 }}>{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// Controle segmentado · ativo grafite. options = [{ id, label, count? }]. full = ocupa a largura.
function CkSeg({ options, value, onChange, ariaLabel, full, style }) {
  return (
    <div role="tablist" aria-label={ariaLabel} style={{ display: full ? "flex" : "inline-flex", flexWrap: full ? "nowrap" : "wrap", gap: 2, padding: 3, background: "var(--bg-2)", border: "1px solid var(--line)", borderRadius: 11, ...style }}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button key={o.id} type="button" role="tab" aria-selected={on} onClick={() => onChange(o.id)}
            className={on ? undefined : "sk-dash-tab"}
            style={{
              flex: full ? 1 : undefined, display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6,
              height: full ? 36 : 30, padding: "0 12px", borderRadius: 8, border: 0, cursor: "pointer",
              fontSize: 13, fontWeight: 500, fontFamily: "inherit", whiteSpace: "nowrap",
              background: on ? "var(--fg-0)" : "transparent", color: on ? "var(--bg-1)" : "var(--fg-2)",
            }}>
            {o.color && <span style={{ width: 8, height: 8, borderRadius: "50%", background: o.color, flexShrink: 0 }} />}
            {o.label}
            {o.count != null && <span className="tnum" style={{ fontSize: 12, fontWeight: 600, opacity: 0.7 }}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// Selo · fundo suave + texto no tom (ok | warn | crit | info | accent | neutral).
function CkPill({ tone = "neutral", dot, children, style }) {
  const c = tone === "neutral" ? "var(--fg-2)" : tone === "accent" ? "var(--accent-bright)" : `var(--${tone})`;
  const b = tone === "neutral" ? "var(--bg-3)" : tone === "accent" ? "var(--accent-soft)" : `var(--${tone}-soft)`;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 22, padding: "0 9px", borderRadius: 999, fontSize: 12, fontWeight: 600, color: c, background: b, whiteSpace: "nowrap", flexShrink: 0, ...style }}>
      {dot && <span style={{ width: 6, height: 6, borderRadius: "50%", background: c }} />}
      {children}
    </span>
  );
}

// Cartão de seção · título 15px + subtítulo 12px. flush = sem padding no corpo (tabelas).
function CkCard({ title, sub, right, flush, children, style, bodyStyle }) {
  return (
    <section style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: "var(--r-card)", overflow: "hidden", display: "flex", flexDirection: "column", minWidth: 0, ...style }}>
      {(title || right) && (
        <div style={{ padding: flush ? "16px 20px 10px" : "18px 20px 0", display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
          <div style={{ minWidth: 0 }}>
            {title && <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>{title}</h2>}
            {sub && <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{sub}</span>}
          </div>
          {right}
        </div>
      )}
      <div style={{ padding: flush ? 0 : "12px 20px 18px", display: "flex", flexDirection: "column", flex: 1, minWidth: 0, ...bodyStyle }}>{children}</div>
    </section>
  );
}

// Variação percentual (+10,1% verde / −3,2% vermelho). invert = queda é boa (custos).
function ckDeltaText(pct) {
  if (pct == null || !Number.isFinite(pct)) return "—";
  const s = Math.abs(pct).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (pct > 0 ? "+" : pct < 0 ? "−" : "") + s + "%";
}
function ckDeltaTone(pct, invert) {
  if (pct == null || !Number.isFinite(pct) || pct === 0) return "neutral";
  return (pct > 0) !== !!invert ? "ok" : "crit";
}

// Faixa de KPIs em cards separados. items = [{ label, value, sub?, tone? }]
function CkKpiRow({ items, style }) {
  const toneColor = (t) => t === "crit" ? "var(--crit)" : t === "warn" ? "var(--warn)" : t === "ok" ? "var(--ok)" : t === "accent" ? "var(--accent-bright)" : "var(--fg-0)";
  return (
    <div style={{ padding: "20px 32px 0", display: "grid", gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))`, gap: 12, ...style }}>
      {items.map((k, i) => (
        <div key={i} style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 16, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 12.5, color: "var(--fg-3)" }}>{k.label}</span>
          <span className="tnum" style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", color: toneColor(k.tone), whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{k.value}</span>
          {k.sub != null && <span className="tnum" style={{ fontSize: 12, color: "var(--fg-3)" }}>{k.sub}</span>}
        </div>
      ))}
    </div>
  );
}

// Busca compacta para o cabeçalho de cards.
function CkSearch({ value, onChange, placeholder, width = 220 }) {
  return (
    <label style={{ position: "relative", width }}>
      <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>{placeholder}</span>
      <span style={{ position: "absolute", left: 10, top: 10, color: "var(--fg-3)", display: "flex" }}><I.Search size={14} /></span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        style={{ width: "100%", height: 34, padding: "0 10px 0 30px", borderRadius: 9, background: "var(--bg-1)", border: "1px solid var(--line)", fontSize: 12.5, color: "var(--fg-0)", fontFamily: "inherit" }} />
    </label>
  );
}

// Card com cabeçalho + tabela em grid.
// cols = grid-template-columns; head = [{ label, align? }];
// rows = [{ key, cells: [node], onClick?, bg? }] (a ordem das células segue head).
function CkTableCard({ title, sub, right, cols, head, rows, empty = "Nada encontrado.", footer, minWidth = 0, dense, style, children }) {
  const align = (i) => head[i]?.align || "left";
  return (
    <div style={{ padding: "16px 32px 0", ...style }}>
      <section style={{ background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 16, overflow: "hidden" }}>
        {(title || right) && (
          <div style={{ padding: "14px 16px 12px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 1, marginRight: "auto", minWidth: 0 }}>
              {title && <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg-0)" }}>{title}</h2>}
              {sub && <span style={{ fontSize: 12, color: "var(--fg-3)" }}>{sub}</span>}
            </div>
            {right}
          </div>
        )}
        {children}
        {head && (
          <div style={{ overflowX: "auto" }}>
            <div style={{ minWidth }}>
              <div style={{ display: "grid", gridTemplateColumns: cols, gap: dense ? 8 : 12, padding: dense ? "8px 12px" : "8px 16px", background: "var(--bg-2)", borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)", fontSize: 12, color: "var(--fg-3)" }}>
                {head.map((h, i) => <span key={i} style={{ textAlign: align(i) }}>{h.label}</span>)}
              </div>
              {rows.length === 0 && <div style={{ padding: "28px 16px", textAlign: "center", fontSize: 13, color: "var(--fg-3)" }}>{empty}</div>}
              {rows.map((r) => (
                <div key={r.key} className={r.onClick ? "sk-row-hover" : undefined} onClick={r.onClick}
                  style={{ display: "grid", gridTemplateColumns: cols, gap: dense ? 8 : 12, alignItems: "center", padding: dense ? "8px 12px" : "10px 16px", borderBottom: "1px solid var(--line-soft)", fontSize: dense ? 12.5 : 13, background: r.bg || "transparent", cursor: r.onClick ? "pointer" : undefined }}>
                  {r.cells.map((c, i) => <span key={i} style={{ minWidth: 0, textAlign: align(i) }}>{c}</span>)}
                </div>
              ))}
            </div>
          </div>
        )}
        {footer && <div className="tnum" style={{ padding: "12px 16px", fontSize: 12.5, color: "var(--fg-3)" }}>{footer}</div>}
      </section>
    </div>
  );
}

// Célula de duas linhas (principal + secundária).
function CkCell2({ main, sub, strong, tnum }) {
  return (
    <>
      <span className={tnum ? "tnum" : undefined} style={{ fontWeight: strong === false ? 400 : 500, color: "var(--fg-0)" }}>{main}</span>
      {sub != null && sub !== "" && <span style={{ display: "block", fontSize: 12, color: "var(--fg-3)" }}>{sub}</span>}
    </>
  );
}

// Bolinha + nome (operação, setor…).
function CkDotName({ color, name }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap", maxWidth: "100%" }}>
      <span style={{ flex: "none", width: 8, height: 8, borderRadius: "50%", background: color || "var(--fg-3)" }} />
      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{name}</span>
    </span>
  );
}

// Barra de participação + %.
function CkShare({ pct, color, label }) {
  const w = Math.max(0, Math.min(100, Number(pct) || 0));
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, width: "100%", justifyContent: "flex-end" }}>
      <span style={{ flex: 1, maxWidth: 120, height: 8, background: "var(--bg-3)", borderRadius: 4, overflow: "hidden" }}>
        <span style={{ display: "block", width: `${w}%`, height: "100%", background: color || "var(--accent-bright)", borderRadius: 4 }} />
      </span>
      <span className="tnum" style={{ width: 46, textAlign: "right", fontWeight: 600 }}>{label != null ? label : `${w.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`}</span>
    </span>
  );
}

// Exporta linhas em CSV (pt-BR: ; e BOM para o Excel).
function ckDownloadCsv(filename, header, rows) {
  const esc = (v) => { const s = v == null ? "" : String(v); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [header, ...rows].map((r) => r.map(esc).join(";")).join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

// Botão com trava de duplo clique e "Carregando…" (action pode ser async).
function CkBusyButton({ onClick, children, busyLabel = "Carregando…", variant, size, disabled, style, title }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false); // o estado só muda no próximo render: dois cliques no mesmo instante passariam
  const run = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await onClick?.(); } finally { lock.current = false; setBusy(false); }
  };
  return (
    <button className="btn" data-variant={variant} data-size={size} disabled={disabled || busy} aria-busy={busy} onClick={run} style={style} title={title}>
      {busy ? busyLabel : children}
    </button>
  );
}

// ---- Celular ----
function CkMKpis({ items, style }) {
  return <CkKpiRow items={items} style={{ padding: "12px 14px 0", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, ...style }} />;
}

function CkMSearch({ value, onChange, placeholder }) {
  return (
    <div style={{ padding: "12px 14px 0" }}>
      <input type="search" aria-label={placeholder} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        style={{ width: "100%", height: 44, padding: "0 12px", borderRadius: 10, background: "var(--bg-1)", border: "1px solid var(--line)", fontSize: 15, color: "var(--fg-0)", fontFamily: "inherit" }} />
    </div>
  );
}

function CkMTitle({ children, right }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "18px 16px 8px" }}>
      <h2 style={{ margin: 0, flex: 1, fontSize: 13, fontWeight: 600, color: "var(--fg-2)" }}>{children}</h2>
      {right}
    </div>
  );
}

// rows = [{ key, title, sub?, value?, valueSub?, bg?, onClick?, actions?: [{ label, onClick, busyLabel? }] }]
function CkMList({ rows, empty = "Nada encontrado.", style }) {
  return (
    <div style={{ margin: "0 14px", background: "var(--bg-1)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden", ...style }}>
      {rows.length === 0 && <div style={{ padding: "24px 16px", textAlign: "center", fontSize: 13.5, color: "var(--fg-3)" }}>{empty}</div>}
      {rows.map((r) => (
        <div key={r.key} onClick={r.onClick} style={{ padding: "12px 16px", borderBottom: "1px solid var(--line-soft)", background: r.bg || "transparent", cursor: r.onClick ? "pointer" : undefined }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 15, fontWeight: 500, color: "var(--fg-0)" }}>{r.title}</span>
              {r.sub != null && r.sub !== "" && <span className="tnum" style={{ display: "block", fontSize: 12.5, color: "var(--fg-3)" }}>{r.sub}</span>}
            </span>
            {(r.value != null || r.valueSub != null) && (
              <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flex: "none" }}>
                {r.value != null && <span className="tnum" style={{ fontSize: 15, fontWeight: 600, color: "var(--fg-0)" }}>{r.value}</span>}
                {r.valueSub}
              </span>
            )}
          </div>
          {r.actions?.length > 0 && (
            <span style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
              {r.actions.map((a, i) => (
                <CkBusyButton key={i} onClick={a.onClick} busyLabel={a.busyLabel} variant={a.primary ? "primary" : undefined}
                  style={{ flex: 1, height: 44, borderRadius: 10, fontSize: 14, fontWeight: 600, justifyContent: "center" }}>{a.label}</CkBusyButton>
              ))}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

Object.assign(window, {
  CkMKpis, CkMSearch, CkMTitle, CkMList,
  CkPageHead, CkTabs, CkChips, CkSeg, CkPill, CkCard, ckDeltaText, ckDeltaTone,
  CkKpiRow, CkSearch, CkTableCard, CkCell2, CkDotName, CkShare, ckDownloadCsv, CkBusyButton,
});

Object.assign(window, {
  Modal, ConfirmDialog, FormRow, SummaryStat, notImplemented, PendingFeature, PageLoading,
  parseQtyText, findStockItemByName, computeStockStatus, applyStockMovement,
  isNonCmvMovement, NON_CMV_REFERENCE_TYPES,
  movementOrigin, MOVEMENT_ORIGIN_META, MovementOriginBadge,
  pendingEntryItems, PendingEntryModal, PendingEntryAlert,
});

// Cupom da requisição em linhas, para o programa do Windows só desenhar. Mesmo conteúdo do PrintTicket de page-requests.jsx.
// Linha: { l: esquerda, r?: direita, c?: 1 centralizada } ou { hr: 1 tracejado | 2 cheio }.

const TZ = "America/Sao_Paulo";
const brl = (v) => "R$ " + (Number(v) || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Sem separador de milhar: "1.000 g" no papel passaria por 1 g.
const qty = (it) => `${Number(it.qty).toLocaleString("pt-BR", { useGrouping: false, maximumFractionDigits: 3 })} ${it.unit}`;
const dayOf = (d) => d.toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
function stamp(iso, now) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  return dayOf(d) === dayOf(now) ? time : `${dayOf(d)} ${time}`;
}
const bySort = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0);

function layout({ unit, subtitle, head, notes, items, total, foot = [] }) {
  return [
    { hr: 2 }, { l: (unit || "Cloud Kitchen").toUpperCase(), c: 1 }, { l: subtitle, c: 1 }, { hr: 2 },
    ...head,
    ...(notes ? [{ l: `Obs.: ${notes}` }] : []),
    { hr: 1 }, { l: `ITENS (${items.length})` }, { hr: 1 },
    ...items.map((it) => ({ l: it.display_name, r: `${qty(it)} - [\u00a0\u00a0\u00a0\u00a0]` })),
    { hr: 2 }, { l: "TOTAL ESTIMADO", r: brl(total) },
    ...foot,
    { hr: 2 },
  ];
}

export function requestTicket(row, { unit, ops = [], userName = null, now = new Date() }) {
  const items = [...row.items].sort(bySort);
  const total = items.reduce((s, it) => s + (Number(it.line_cost) || 0), 0);
  const splits = Array.isArray(row.splits) ? row.splits : [];
  const shared = !!row.is_shared || splits.length > 1;
  const op = (ref) => { const o = ops.find((x) => x.id === ref || x.slug === ref); return { name: o?.name || "—", short: o?.short_label || o?.name || "—" }; };
  const brand = op(row.operation_id), by = row.requested_by_name || "—";
  return {
    id: row.id,
    title: `${shared ? "Uso compartilhado" : brand.name} · ${by}`,
    lines: layout({
      unit, subtitle: "Requisição interna", notes: row.notes, items, total,
      head: [
        { l: stamp(row.requested_at, now) },
        { l: "Operação:", r: shared ? "COMPARTILHADO" : brand.short },
        { l: shared ? "Uso compartilhado · custo rateado" : brand.name },
        { l: `Solicitante: ${by}` },
        ...(userName && userName !== by ? [{ l: `Usuário: ${userName}` }] : []),
      ],
      foot: splits.length > 1 ? [
        { hr: 1 }, { l: `Rateado entre ${splits.length} ops:` },
        ...splits.map((s) => ({ l: `${op(s.op).short} (${Number(s.pct) || 0}%)`, r: brl(((Number(s.pct) || 0) / 100) * total) })),
      ] : [],
    }),
  };
}

// Pedido de uma unidade para a central. O nome é o do item na central, igual à tela de separar.
export function supplyTicket(row, { unit, now = new Date() }) {
  const items = [...row.items].sort(bySort).map((it) => ({ ...it, display_name: it.item?.name || it.display_name }));
  const changed = Date.parse(row.updated_at) - Date.parse(row.requested_at) > 60000; // corrigido depois de feito
  const day = row.delivery_date ? row.delivery_date.split("-").reverse().slice(0, 2).join("/") : "";
  return {
    id: row.id,
    title: `Distribuição · ${row.requester_name || "Unidade"}`,
    lines: layout({
      unit, subtitle: "Pedido de distribuição", notes: row.notes, items,
      total: items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.item?.unit_cost) || 0), 0),
      head: [
        { l: stamp(row.requested_at, now), r: row.code || "" },
        { l: `Para: ${row.requester_name || "Unidade"}` },
        ...(day ? [{ l: "Entrega:", r: day }] : []),
        ...(row.is_auto ? [{ l: "Pedido automático" }] : []),
        ...(changed ? [{ l: `ALTERADO ${stamp(row.updated_at, now)}. Se já saiu outro papel deste pedido, vale este.` }] : []),
      ],
    }),
  };
}

// Insumos que a Produção pediu ao estoque. O custo só é gravado na entrega: até lá, estima pelo custo atual.
export function productionTicket(row, { unit, now = new Date() }) {
  const items = [...row.inputs].sort(bySort), team = row.team?.name || "";
  return {
    id: row.id,
    title: `Produção ${team || row.code || ""}`.trim(),
    lines: layout({
      unit, subtitle: "Separação para produção", notes: row.notes, items,
      total: items.reduce((s, it) => s + (Number(it.qty) || 0) * (Number(it.item?.unit_cost) || 0), 0),
      head: [
        { l: stamp(row.created_at, now), r: row.code || "" },
        { l: "Destino:", r: `PRODUÇÃO${team ? ` ${team.toUpperCase()}` : ""}` },
      ],
    }),
  };
}

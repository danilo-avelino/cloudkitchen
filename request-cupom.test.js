// Testes do cupom da impressão automática. Rodar: `node --test request-cupom.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import { productionTicket, requestTicket, supplyTicket } from "./supabase/functions/request-printer/cupom.js";

const now = new Date("2026-12-31T15:00:00Z");
const ops = [{ id: "o1", slug: "nippon", name: "Nippon Sushi", short_label: "NIP" }, { id: "o2", slug: "aglio", name: "Aglio Nero", short_label: "AGL" }];
const base = { id: "r1", requested_by_name: "João", requested_at: "2026-12-31T13:05:00Z", notes: null, operation_id: "o1", is_shared: false, splits: null };
const items = [{ display_name: "Arroz", qty: 1000, unit: "g", line_cost: 12, sort_order: 1 }, { display_name: "Salmão", qty: "1.5", unit: "kg", line_cost: "88.5", sort_order: 0 }];
const text = (t) => t.lines.map((x) => (x.hr ? "-" : x.r != null ? `${x.l}|${x.r}` : x.l)).join("\n").replaceAll("\u00a0", " ");

test("requisição de uma marca", () => {
  const t = requestTicket({ ...base, items }, { unit: "MobyDick", ops, userName: "Conta do Bar", now });
  assert.equal(t.title, "Nippon Sushi · João");
  assert.equal(text(t), ["-", "MOBYDICK", "Requisição interna", "-", "10:05", "Operação:|NIP", "Nippon Sushi", "Solicitante: João", "Usuário: Conta do Bar",
    "-", "ITENS (2)", "-", "Salmão|1,5 kg - [    ]", "Arroz|1000 g - [    ]", "-", "TOTAL ESTIMADO|R$ 100,50", "-"].join("\n"));
});

test("compartilhada: rateio por id ou slug; de outro dia leva a data", () => {
  const t = requestTicket({ ...base, items, notes: "urgente", requested_at: "2026-12-31T01:04:00Z", is_shared: true, splits: [{ op: "o1", pct: 60 }, { op: "aglio", pct: 40 }] }, { unit: "MobyDick", ops, userName: "João", now });
  const s = text(t);
  assert.equal(t.title, "Uso compartilhado · João");
  assert.match(s, /^30\/12,? 22:04$/m);
  assert.match(s, /Operação:\|COMPARTILHADO/);
  assert.match(s, /Obs\.: urgente/);
  assert.match(s, /NIP \(60%\)\|R\$ 60,30\nAGL \(40%\)\|R\$ 40,20/);
  assert.doesNotMatch(s, /Usuário:/);
});

test("separação para a produção estima pelo custo atual", () => {
  const t = productionTicket({ id: "p1", code: "PRD-0007", created_at: "2026-12-31T13:05:00Z", notes: null, team: { name: "Molhos" }, inputs: [{ display_name: "Tomate", qty: 2, unit: "kg", sort_order: 0, item: { unit_cost: 6.5 } }] }, { unit: "MobyDick", now });
  assert.equal(t.title, "Produção Molhos");
  assert.match(text(t), /10:05\|PRD-0007\nDestino:\|PRODUÇÃO MOLHOS/);
  assert.match(text(t), /TOTAL ESTIMADO\|R\$ 13,00/);
});

test("pedido de distribuição: nome do item na central, entrega e aviso de alterado", () => {
  const row = { id: "s1", code: "SOL-508486", requester_name: "Terra Querida - Dom Severino", requested_at: "2026-12-31T13:05:00Z", updated_at: "2026-12-31T13:05:00Z", delivery_date: null, notes: null, is_auto: true,
    items: [{ display_name: "Lemon Fresh", qty: "2.0000", unit: "un", sort_order: 1, item: { name: "SPRITE FRESH LIMAO", unit_cost: 50 } }, { display_name: "Cajuína", qty: 3, unit: "un", sort_order: 0, item: null }] };
  const t = supplyTicket(row, { unit: "MobyDick", now });
  assert.equal(t.title, "Distribuição · Terra Querida - Dom Severino");
  assert.equal(text(t), ["-", "MOBYDICK", "Pedido de distribuição", "-", "10:05|SOL-508486", "Para: Terra Querida - Dom Severino", "Pedido automático",
    "-", "ITENS (2)", "-", "Cajuína|3 un - [    ]", "SPRITE FRESH LIMAO|2 un - [    ]", "-", "TOTAL ESTIMADO|R$ 100,00", "-"].join("\n"));
  const s = text(supplyTicket({ ...row, is_auto: false, delivery_date: "2027-01-05", updated_at: "2026-12-31T14:20:00Z" }, { unit: "MobyDick", now }));
  assert.match(s, /Entrega:\|05\/01\nALTERADO 11:20\./);
  assert.doesNotMatch(s, /automático/);
});

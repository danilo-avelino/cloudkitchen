# DEPLOY-PENDING — pendências de migration, deploy e commit

> Atualizado em **2026-08-30**. **Backend 100% aplicado**: nenhuma migration
> pendente e as 4 edge functions estão em produção. O que resta são os **smoke
> tests** (seção 3) e os **commits** do front (seção 4) — este último só com
> pedido explícito.

## ⏳ Publicado em 2026-12-31, falta teste com login — Pedidos da Distribuição dentro de Requisições

O pedido da unidade aparece no quadro de Requisições da central com o selo "Distribuição". É o mesmo registro da tela Distribuição, não uma cópia: a baixa acontece uma vez, na entrega, e fica fora do CMV.

- [x] Aplicada em 2026-12-31: `20261231173117_supply_requests_realtime.sql`, `supply_requests` e `supply_transfers` no Realtime.
- [x] Aplicada em 2026-12-31: `20261231173204_fix_supply_transfer_cascade_delete.sql`, apagar uma carga em rascunho com itens dava erro ("transferência não encontrada") e travava o "Desfazer separação" da Distribuição.
- [x] Ciclo separar, voltar e entregar no banco real com rollback; telas (computador e celular) com dados simulados; `npm test` e build.
- [x] Commit e publicação: `supply-board.jsx` (novo), `page-requests.jsx`, `page-mobile-requests-board.jsx`, `lib-supabase.jsx`, `lib-supply-load.js`, `lib-supply-load.test.js`, `shell.jsx` e as duas migrations.
- [ ] Teste com login real na MobyDick com o pedido `SOL-508486`.
- [ ] Liberar o módulo Distribuição para quem separa: sem ele, o login vê o card e não tem botões.

## ⏳ Impressão automática dos pedidos de distribuição

O `.exe` não muda: o cupom vem pronto da função. Aplicar nesta ordem (a função lê a coluna nova).

- [x] Aplicada em 2026-12-31 (gatilho testado com rollback): `20261231150000_supply_request_print.sql`, `supply_requests.printed_at` e gatilho que faz o pedido corrigido sair de novo.
- [x] Deploy de `request-printer` com `--no-verify-jwt` (2026-12-31).
- [ ] Imprimir o pedido `SOL-508486` na térmica da MobyDick.

## ⏳ Publicado em 2026-12-31, falta teste com login e na térmica — Impressão automática das requisições (programa do Windows)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261231033736_request_printer.sql` | ✅ aplicada. `printed_at` em `kitchen_requests` e `production_orders` (o "impresso" saiu do localStorage), tabela `request_printers` (um computador ativo por unidade, só service_role) e `production_orders` no Realtime. |
| 1 | `supabase/functions/request-printer/` | ✅ deployada (`verify_jwt = false`). `authorize` (JWT do navegador), `poll` (marca as impressas e devolve os cupons prontos), `disconnect`. Não mexe em status. |
| 2 | `windows/impressao-requisicoes/`, `public/impressao-requisicoes.exe` | Programa de bandeja. Como gerar o `.exe`: README da pasta. |
| 3 | `page-requests.jsx`, `page-mobile-requests-board.jsx`, `src/App.jsx`, `lib-supabase.jsx` | Botão "Baixar impressão automática", tela que conecta o programa (`?impressora=&desafio=&pc=`), ✅ lido do banco. |

**Verificações:**
- [x] Programa real contra servidor simulado (entrar, imprimir, marcar, queda, desconexão) e contra a função em produção numa unidade de teste (desfeito).
- [x] Instalar, abrir de novo e atualizar por cima; Microsoft Defender sem alerta.
- [x] Telas com dados simulados; `npm test` e build.
- [ ] Depois do push: baixar pelo botão, entrar com login real e imprimir uma requisição na térmica.

## ⏳ Aplicado e publicado em 2026-12-29, faltam testes com login — Agentes de IA: cada login conecta o próprio agente (Muse)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261229200000_agent_key_access_levels.sql` | `agent_api_keys.access jsonb` (`{ módulo: read / entries / write }`) para chaves avulsas. As existentes recebem `write` nos módulos delas (nada muda). |
| 1 | `supabase/migrations/20261229210000_agent_personal_keys.sql` | `tenant_members.agent_access` (`read` padrão / `write`): o que o agente pessoal pode fazer; recria `list_tenant_members` com a coluna no fim. Chave pessoal (`user_id`), uma ativa por login e unidade. Remover a pessoa da unidade ou excluir o login apaga a chave (cascata). |
| 2 | `supabase/functions/mcp/index.ts` | Chave pessoal roda como o próprio login: módulos e marcas relidos do banco a cada chamada, preso à unidade da chave. Instruções só dos módulos liberados. Consulta em transação `READ ONLY`. Ferramenta nova `registrar_entrada_estoque`. Deploy com **`verify_jwt = false`**. |
| 3 | `supabase/functions/agent-keys/index.ts` | `connect` / `disconnect` (qualquer membro, só para si); `create` com `access`; `revoke` de chave pessoal não remove a pessoa. Deploy com `verify_jwt = true`. |
| 4 | `supabase/functions/update-member/index.ts`, `supabase/functions/invite-member/index.ts` | Gravam `agent_access`. **Correção de segurança:** só owner/admin edita usuários (antes, gestor podia virar dono ou trocar a senha dele); só owner mexe em owner; senha de conta usada em outra unidade ou de superadmin não é trocada; convite não sobrescreve quem já é da unidade. Deploy com o mesmo `verify_jwt` que já têm. |
| 5 | `agent-connect.jsx` (novo), `src/legacy.js`, `shell.jsx`, `mobile-shell.jsx`, `lib-supabase.jsx`, `page-settings.jsx`, `page-mobile-settings.jsx` | "Meu agente de IA (Muse)" no menu do usuário, com a mensagem pronta já com a chave; lista em Configurações > Agentes. |
| 6 | `page-agents.jsx`, `page-mobile-agents.jsx` (novos; substituem `agent-connect.jsx` e as abas de Configurações) | Publicado em 2026-12-29. Módulo "Agentes de IA" (`#/agentes`) para todos os logins da unidade; a lista de chaves só aparece para owner/admin. Só front. |

**Ordem obrigatória:** as duas migrations → `mcp`, `agent-keys`, `update-member` e `invite-member` → front. A função `mcp` nova sem as colunas `access`, `user_id` e `agent_access` recusa todas as chaves.

**Verificações:**
- [x] Local: `mcp` real contra Postgres descartável de esquema reduzido (46/46); `agent-keys` real contra Supabase simulado (9/9); `npm test` 110/110; build; telas com dados simulados.
- [ ] Depois das migrations: `get_advisors`.
- [ ] Chave que já existia continua funcionando.
- [ ] Login de estoquista: gerar a mensagem, perguntar um saldo, tentar pedir faturamento (tem que negar).
- [ ] Usuário em "Só leitura" não consegue lançar; mudar para "Total" em Configurações > Usuários libera.
- [ ] Uma entrada pequena aparece no Histórico do estoque no nome da pessoa (corrigir depois com o inverso).
- [ ] Conectar no app Muse de verdade (não testado).

## ⏳ Aplicado em 2026-12-17, falta commit do front e tag assinada — Cartão Fidelidade (só Terra Querida)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261217120000_loyalty_module.sql` | ✅ aplicada. Tabelas `loyalty_*`, módulo `loyalty` nos presets, RPCs `loyalty_tap/join/card_by_device/lookup/redeem` (só service_role). Programa do Terra Querida: 10 visitas = 400 g, 1 ponto a cada 12 h, prêmio vale 60 dias. Regras testadas em transação com rollback. |
| 1 | `supabase/functions/loyalty/` | ✅ deployada (`verify_jwt = false`). Cliente prova presença pela plaquinha (`sun.ts` valida a NTAG 424 DNA, conferida com o vetor da NXP); caixa entra por JWT + RLS de `loyalty_programs`. |
| 2 | `public/fidelidade.html`, `20261218120000_loyalty_join_phone_first.sql` | ✅ no ar e aplicada (2026-12-18). Página do cliente: pede só o telefone; nome e aceite só para telefone novo. |
| 3 | `page-fidelidade.jsx`, `page-mobile-fidelidade.jsx`, shells, Configurações, `lib-supabase.jsx` | Aba Cartão Fidelidade. Testada com dados simulados; **falta testar o resgate com login real**. Liberada por `LOYALTY_TENANT_IDS` em `shell.jsx`. |

**Antes de abrir aos clientes:** gravar as tags NTAG 424 DNA (UID e contador em texto + CMAC, link `?t=<id>&u=&c=&m=`), inserir `loyalty_tags` com `mode = 'signed'`, `uid` e `sdm_key`, e desativar a plaquinha "Teste (link fixo)".

**Próximas etapas:** Apple Wallet e Google Wallet.

## ⏳ Aplicado em 2026-12-16, falta credencial da Stone — Boletos: agendar pagamento pela Stone

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261216120000_bills_stone_payments.sql` | ✅ aplicada. `bills.payment_status/payment_error/payment_synced_at/payment_attempts/payment_requested_by`; RPCs `bill_payment_access`, `bill_payment_begin` (INVOKER, Financeiro), `bill_payment_record` (só service_role: mapeia CREATED/…/FINISHED/REJECTED… para scheduled/paid/ready). `bill_set_status` e o trigger do Financeiro não desagendam à mão boleto com pagamento vivo na Stone. Testada em transação com rollback. |
| 1 | `supabase/functions/stone-payments/index.ts` | ✅ deployada (`verify_jwt = false`). Token JWT RS256 (PKCS#1 ou #8), consentimento + vínculo da conta (HMAC na sessão), `schedule` (calendário + dry-run + confere CNPJ do beneficiário em produção + `POST /api/v1/payments` com idempotência), `cancel`, `sync`, `sync_all`. Sem `STONE_CLIENT_ID` responde 501 `stone_not_configured`. |
| 2 | `supabase/functions/mcp/index.ts` | ✅ redeployada. Ferramentas `boleto_agendar_stone`, `boleto_cancelar_stone`, `boletos_sincronizar_stone`. |
| 3 | `page-boletos.jsx`, `page-mobile-boletos.jsx`, `lib-supabase.jsx` | Faixa Stone em "A pagar" (em breve / conectar / conta vinculada), "Agendar na Stone", "Cancelar na Stone", pill "Aprovar no app Stone". Build OK; **não testado visualmente** (precisa login). |

**Secrets:** `STONE_PRIVATE_KEY` (par gerado em `C:\Users\danil\stone-keys\`, a `.pub` vai para a Stone) e `STONE_ENV=sandbox` já setados. **Faltam** `STONE_CLIENT_ID` e `STONE_REDIRECT_URI` (URL do app, ex. `https://<site>/app/`, a mesma cadastrada na Stone).

**Depois da credencial:** conectar a conta em Boletos › A pagar → agendar 1 boleto no sandbox → conferir `CREATED` → aprovar/recusar no app → "Atualizar status". Opcional: cron (pg_net) chamando `stone-payments` `{action:"sync_all"}` com a service key. Produção: `STONE_ENV=production`.

## ✅ Aplicado e publicado em 2026-12-31 — Produção e Distribuição refeitas, com equipes (falta colocar em uso)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261231120000_production_distribution_rebuild.sql` | Lotes com validade (`stock_lots`, `stock_lot_moves`, baixa pelo que vence primeiro), receita com validade e lotes, agenda semanal (`production_schedules`), equipes (`production_teams`, `production_recipes.team_ids`, `production_orders.team_id`, já com as 5 equipes da MobyDick), dias de entrega e hora limite por unidade, separação item a item, `supply_set_delivery` e `supply_order_lines`. Substitui a `20261101120000_supply_load_days`, que nunca foi aplicada e foi apagada. |
| 1 | Front | `page-production.jsx`, `page-distribution.jsx`, versões de celular, `pd-kit.jsx`, `pd.css`, `lib-production.js`, `lib-supply-load.js`, `lib-supabase.jsx`, menu e Requisições. |

**Ordem:** migration antes do front. O front lê colunas novas, inclusive no quadro de Requisições.

**Verificações:**
- [x] Migration ensaiada em PGlite: aplica, repete sem erro e passa nos cenários (lotes, custo, envio, conferência, permissões, equipes).
- [x] `npm test` e build.
- [x] Telas conferidas com dados fictícios em computador, tablet e celular.
- [x] Aplicada em produção pelo CLI isolado; ciclo de produção testado com rollback; `get_advisors` só com os 2 avisos novos esperados de função DEFINER (`supply_set_delivery`, `supply_order_lines`).
- [x] MobyDick marcada como central de distribuição (2026-12-31).
- [x] Pedido automático da unidade: `20261231140000_supply_auto_requests.sql` aplicada (job `supply-auto-requests`, de hora em hora, a partir das 6h). Ligado na Terra Querida - Dom Severino, com 11 refrigerantes no catálogo; primeiro pedido criado em 2026-12-31.
- [x] Telas do pedido automático publicadas em 2026-12-31 (botão Ligado/Desligado em Distribuição › Unidades).
- [ ] Passar os itens que já são produzidos para Produção, um a um, com contagem.
- [ ] Testar com login: etiqueta e romaneio na impressora, e um pedido real entre central e unidade.

## 0-octies. ✅ Aplicado em 2026-12-01 (migration via Supabase CLI isolado; functions via CLI) — Agentes de IA (chave de API + servidor MCP)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261201120000_agent_api_keys.sql` | Tabelas `agent_api_keys` (hash SHA-256 da chave, usuário-bot, módulos, revogação) e `agent_audit_log`. RLS: leitura só owner/admin, escrita só via edge function (service_role). `list_tenant_members` passa a esconder os usuários-bot da aba Usuários. GRANTs §5.3. |
| 1 | `supabase/functions/agent-keys/index.ts` | Cria/revoga chave (owner/admin). Criar = usuário-bot `agent-<uuid>@agents.cloudkitchen.invalid` + `tenant_members` (role `manager`, modules escolhidos) + chave `ck_…` mostrada uma vez. Revogar = `revoked_at` + remove membership + ban. Deploy com `verify_jwt = true`. |
| 2 | `supabase/functions/mcp/index.ts` | Servidor MCP remoto (Streamable HTTP, stateless). Cada ferramenta roda em transação com `SET LOCAL ROLE authenticated` + `request.jwt.claims.sub = bot`, ou seja, sob a RLS do app. 16 ferramentas: contexto, Estoque (itens, movimentos), Faturamento (CRUD com breakdown), Financeiro (plano de contas + CRUD). Usa `SUPABASE_DB_URL`. Deploy com **`verify_jwt = false`** (a chave não é JWT). |

**Ordem:** migration → `agent-keys` → `mcp`.

**Verificações:**
- [x] `db push --dry-run` no workdir isolado listou só `20261201120000`; aplicada.
- [x] Tabelas com RLS ligada, 1 policy cada, sem SELECT para `anon`; `list_tenant_members` com filtro de bots.
- [x] `get_advisors` (security): nenhum lint novo (o de `list_tenant_members` DEFINER já existia).
- [x] `mcp` sem chave e com chave inválida → 401 (a consulta da chave no banco via `SUPABASE_DB_URL` funciona).
- [ ] Criar chave em Configurações > Agentes de IA → `claude mcp add --transport http cloud-kitchen <url>/functions/v1/mcp --header "Authorization: Bearer ck_…"` → `get_context`, `list_stock_items`, criar e excluir um lançamento financeiro de teste.
- [ ] Chave com só "Financeiro": `tools/list` não mostra ferramentas de estoque; escrita fora do módulo é negada pela RLS.
- [ ] Revogar → próxima chamada devolve 401.
- [ ] Bot não aparece em Usuários & permissões.
- [ ] Commit do front: `page-settings.jsx` (aba Agentes de IA), `page-mobile-settings.jsx` (aba Agentes), `lib-supabase.jsx` (`dbListAgentKeys`/`dbCreateAgentKey`/`dbRevokeAgentKey`).

## 0-septies. ✅ Aplicado em 2026-11-28 (via Supabase CLI) — Módulo Escala (MVP)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20261128120000_staff_schedule_module.sql` | Tabelas `staff_members` (cadastro + regra: 6x1/5x2/12x36, folga fixa, rodízio de domingos, turma, horário), `staff_schedule_days` (só **exceções** do dia; FK composta `(staff_id, tenant_id)`) e `staff_coverage_minimums`. RLS: leitura por `app.is_member`, escrita por `app.can_access_module(tenant,'staff')`. `app.role_default_modules` ganha `'staff'` em owner/admin/manager (corpo de prod conferido por probe antes — era idêntico à `20260712120000`). |

| 1 | `supabase/migrations/20261128140000_staff_sectors.sql` | Setores cadastráveis: `staff_sectors` (nome + `min_by_weekday[7]` DOM..SÁB). `staff_members.sector` (texto fixo) → `sector_id` com FK composta `ON DELETE SET NULL (sector_id)` (excluir setor deixa o colaborador "Sem setor"). Migra dados antigos e dropa `staff_coverage_minimums`. Aba "Cobertura mínima" virou "Setores". |

**Verificações (probe com `RAISE EXCEPTION`):**
- [x] `staff_sectors`: RLS ligada, 2 policies, INSERT p/ `authenticated`; `sector` antiga e `staff_coverage_minimums` removidas; FK criada.
- [x] 3 tabelas com RLS ligada, 2 policies cada, INSERT p/ `authenticated`, SELECT p/ `service_role`.
- [x] `'staff'` nos presets de owner e manager; fora de kitchen.
- [ ] `get_advisors` — **não rodado** (precisa do MCP). Sem view nem função DEFINER nova.
- [ ] Smoke test de UI: cadastrar colaborador → grade do mês → lançar falta → conferir no celular (#/escala).
- [ ] Commit do front: `lib-escala.js`, `lib-escala.test.js`, `page-escala.jsx`, `page-mobile-escala.jsx` + ligações em `src/App.jsx`, `src/main.jsx`, `shell.jsx`, `mobile-shell.jsx`, `page-settings.jsx`, `lib-supabase.jsx`, `package.json`.

## 0-quinquies. ✅ Aplicado em 2026-08-30 (via Supabase CLI) — Recalcular custos não chuta mais

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20260830120000_recipe_unit_cost_skip_unconvertible.sql` | **Bug:** "Recalcular custos" jogava 105 g de REQUEIJÃO para R$ 7.367,85. O insumo é `un` a R$ 70,17 **sem `portion_qty`**, então `app.stock_unit_cost_in('un'→'g')` caía no fallback "devolve o custo original" e o RPC gravava R$ 70,17 como **R$/g** (`line_cost` = 105 × 70,17). O fallback era inofensivo quando a cópia direta era o normal, mas um botão que reescreve todas as linhas transforma ele em sobrescrita do valor correto. Agora a função devolve **NULL** quando não sabe converter (igual a `stockItemCostIn()` no front) e os 4 chamadores pulam a linha (`IS NOT NULL` no WHERE) em vez de gravar chute. `recompute_all_costs` passa a devolver `unconvertible` e o front avisa no toast. De quebra, `und`/`unid`/`unidade` normalizam para `un`. |

**Verificações pós-migration (CLAUDE.md §5) — feitas** (workdir isolado + probe com
`RAISE EXCEPTION`, ver [[feedback_supabase_cli_isolated_push]]):
- [x] `migration list --linked`: `20260830120000` com local **e** remoto preenchidos; o probe não deixou linha.
- [x] Conversão em prod: `un→g` sem peso = **NULL** (era 70,17); `un→g` com peso 1,5 kg = **0,04678**;
      `kg→g` = 0,0135217; `kg→kg` intacto; `und→un` = 4,50 (alias preservado); `kg→un` sem peso = NULL;
      `kg→un` com 0,2 kg = 7,37958; `kg→L` = NULL.
- [x] `recompute_all_costs` (rodado dentro de transação abortada): `{"unconvertible":1,...}` e a linha do
      requeijão **não** foi reescrita.
- [x] `prosecdef`/`proconfig`: `recompute_all_costs` DEFINER, as outras 4 INVOKER, todas com
      `search_path=app, public, pg_temp`.
- [ ] `get_advisors` — **não rodado** (precisa do MCP). Só `CREATE OR REPLACE` de funções existentes + GRANTs já vigentes.

**Dado torto — 1 de 6 corrigido (decisão do usuário em 2026-08-30):**

| Tenant | Ficha | Linha | Insumo | Situação |
|---|---|---|---|---|
| mobydick | Pizza Frango P | REQUEIJÃO VIGOR 1,5KG · 105 g | REQUEIJÃO CATUPIRY (1,5KG / BISNAGA) · un · R$ 70,17 | ✅ **corrigido** por `20260830150000` — peso 1,5 kg → R$ 0,0468/g → **R$ 4,91** |
| terra-querida-dom-severino | Batata Gratinada | Queijo Mussalera [100g] · 2 un | Barra de Queijo Mussalera · kg · R$ 36,90 | ⏳ usuário resolve pela tela (com peso 0,1 kg vira R$ 7,38) |
| terra-querida-dom-severino | Lasanha de Frango (M) | Queijo Mussalera [100g] · 3 un | idem | ⏳ R$ 110,69 |
| terra-querida-dom-severino | Panqueca de Carne (15) | Queijo Mussalera [100g] · 1 un | idem | ⏳ R$ 36,90 |
| terra-querida-dom-severino | Teste | Presunto [200g] · 1 un | Barra de Presunto · kg · R$ 19,90 | ⏳ R$ 19,90 |
| terra-querida-dom-severino | Teste | Queijo Mussalera [100g] · 2 un | idem | ⏳ R$ 73,80 |

## 0-sexies. ✅ Aplicado em 2026-08-30 (via Supabase CLI) — Bloqueio de linha sem peso

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20260830140000_recipe_unit_weight_guard.sql` | Fecha a porta de entrada do bug acima. `app.recipe_unit_needs_weight()` + 2 travas BEFORE: (1) `tech_sheet_items`/`preparation_items` recusam INSERT e UPDATE **de `unit`/`stock_item_id`** quando o par é contável × massa (`un` ↔ `kg`/`g`) e o insumo não tem `portion_qty`; (2) `stock_items` recusa UPDATE de `unit`/`portion_qty`/`portion_unit` que **tire** a conversão de linhas que hoje estão certas. Escopo restrito ao par corrigível de propósito: as 35 linhas de preparo em `L` (vindas de insumo em kg/un) nunca converteram — não há densidade no modelo — e seguem permitidas como custo manual. `UPDATE OF unit, stock_item_id` (e não UPDATE inteiro) para não travar a propagação de custo, que só escreve `unit_cost`, nem a edição das linhas hoje tortas. |
| 1 | `supabase/migrations/20260830150000_mobydick_requeijao_portion_weight.sql` | Patch de dado one-off: `portion_qty = 1,5 kg` no REQUEIJÃO CATUPIRY do tenant `mobydick`. O trigger `trg_propagate_stock_item_cost` recalculou a linha sozinho. Idempotente (`portion_qty IS NULL` no WHERE) e no-op em qualquer outro ambiente. |

**Verificações pós-migration (CLAUDE.md §5) — feitas** (probes em transação abortada):
- [x] `migration list --linked`: `20260830140000` e `20260830150000` com local **e** remoto; nenhum probe registrado.
- [x] Linha do requeijão em prod: `qty=105 g · unit_cost=0,0468 · line_cost=4,9140`.
- [x] Trava 1 bloqueia linha em `un` de insumo em kg sem peso; **não** bloqueia linha em `g` do mesmo insumo (kg↔g não precisa de peso) nem linha de preparo em `L`.
- [x] Trava 2 bloqueia apagar o peso do requeijão e trocar a unidade sem peso; **não** bloqueia mudar só o preço de um insumo já torto (recebimento continua funcionando) nem cadastrar o peso (o conserto).
- [x] Assimetria conhecida e aceita: um insumo em `kg` sem peso pode virar `un` (as linhas em `un` passam a fechar), mas aí **não volta** para `kg` sem antes acertar as linhas — a mensagem de erro diz quais fichas travaram.
- [ ] `get_advisors` — **não rodado** (precisa do MCP). 3 funções novas em `app` (todas INVOKER, com `search_path` fixado) + 3 triggers.

## 0-quater. ✅ Aplicado em 2026-08-26 (via Supabase CLI) — Modo de preparo

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20260826120000_recipe_instructions.sql` | Coluna `instructions text` em `tech_sheets` e `preparations` — texto livre com o modo de preparo, exibido na ficha e na impressão A4. **Coluna nova de propósito**: em `tech_sheets` o campo `notes` está ocupado guardando a categoria no formato `cat:<uuid>` (ver `mapTechSheetFromDb`), então escrever texto livre ali apagaria a categoria da ficha. Sem GRANT novo: privilégio de tabela vale para colunas adicionadas depois e a RLS das duas tabelas é por linha, não por coluna. |

**Verificações pós-migration (CLAUDE.md §5) — feitas** (workdir isolado + probe com
`RAISE EXCEPTION`, ver [[feedback_supabase_cli_isolated_push]]):
- [x] `migration list --linked`: `20260826120000` com local e remoto preenchidos.
- [x] `information_schema.columns` em prod: `tech_sheets.instructions` e
      `preparations.instructions`, ambas `text` e nullable.
- [ ] `get_advisors` — **não rodado** (precisa do MCP). São duas colunas nullable
      em tabelas existentes, sem função, view ou policy nova.

## 0-ter. ✅ Aplicado em 2026-08-24 (via Supabase CLI) — Preparo → ficha respeita a unidade

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20260824180000_preparation_cost_unit_aware.sql` | **Mesma armadilha da seção 0, no caminho do preparo.** `propagate_preparation_cost()` e `propagate_preparation_yield_change()` gravavam `total ÷ yield_qty` (custo por unidade de **rendimento**) em toda `tech_sheet_items` com aquele `source_prep_id`, ignorando a `unit` da linha — uma linha em `g` de um preparo que rende em `kg` ficaria 1000× mais cara na primeira edição do preparo. As duas passam por `app.stock_unit_cost_in(custo, yield_unit, tsi.unit, NULL, NULL)` (peso NULL → só kg ↔ g converte, o resto cai no fallback = comportamento anterior). Bloco 3 do `recompute_all_costs` idem. De quebra: as duas funções ganharam o `SET search_path` que faltava (§5.1) e o trigger de rendimento passou a disparar também em `yield_unit`. |

**Verificações pós-migration (CLAUDE.md §5) — feitas** (mesmo método da 0-bis:
workdir isolado + probe com `RAISE EXCEPTION`, que não deixa linha no histórico):
- [x] `migration list --linked`: `20260824180000` com local **e** remoto preenchidos.
- [x] Conversão na função em prod: preparo a R$ 13,5217/kg → `kg→g` = **0,0135217**;
      `kg→kg` = 13,5217 (intacto); preparo que rende em `und`: `und→und` = 4,50 e
      `und→g` = 4,50 (**fallback preservado** — preparo em und não vira massa, e o
      front nem oferece a unidade).
- [x] `prosecdef` = false e `proconfig` = `search_path=app, public, pg_temp` nas duas
      funções de propagação e em `recompute_all_costs`.
- [x] Os 4 triggers seguem ligados: `trg_propagate_prep_cost_ins/_upd/_del` e
      `trg_propagate_prep_yield`.
- [ ] `get_advisors` — **não rodado** (precisa do MCP). Só `CREATE OR REPLACE` de
      funções existentes + GRANTs já vigentes; nenhum objeto novo. Ver a ressalva da
      seção 0-bis.

## 0-bis. ✅ Aplicado em 2026-08-24 (via Supabase CLI) — Gramas (g) na ficha técnica

| # | Arquivo | O que faz |
|---|---------|-----------|
| 0 | `supabase/migrations/20260824160000_recipe_unit_cost_grams.sql` | **`app.stock_unit_cost_in` passa a aceitar `g`.** `create or replace` da função criada na seção 0: em vez de tratar só o par kg × un, normaliza para **custo por kg** e converte a partir daí — `kg ↔ g` é fator 1000 e **não** precisa de `portion_qty`; só entrar ou sair de `un` precisa do peso. Mesmo contrato de fallback (sem conversão possível, devolve o custo original). Trigger e `recompute_all_costs` não mudam — já chamam a função. |

**Como foi aplicada:** o MCP do Supabase não estava disponível; usei o **CLI**
(`supabase db push --linked --workdir <tmp>`). O projeto está linkado
(`supabase/.temp/project-ref`), mas 15 migrations locais nunca foram registradas em
`supabase_migrations.schema_migrations` (foram aplicadas à mão pelo SQL Editor), e
um `db push` normal tentaria reaplicar todas. Solução: workdir temporário com **só
esta migration** + placeholders vazios para as versões que existem no remoto (a
checagem de histórico do CLI é por versão, e placeholder já registrado nunca
executa). `--dry-run` confirmou "Would push these migrations: 20260824160000" antes.
**Se for preciso repetir esse tipo de push, refazer o workdir isolado — nunca rodar
`db push` na raiz do projeto e nunca aceitar o `migration repair` que o CLI sugere.**

**Verificações pós-migration (CLAUDE.md §5) — feitas:**
- [x] `migration list --linked`: `20260824160000` com local **e** remoto preenchidos.
- [x] Conversão conferida direto na função em prod, com os números do Fermento 200 g
      (`un`, R$ 14,98, `portion_qty` = 0,2): `un→kg` = **74,90**, `un→g` = **0,0749**.
      Insumo em kg sem peso: `kg→g` = **0,0054** (não cai no fallback — kg ↔ g
      dispensa `portion_qty`); `kg→un` com peso 0,5 kg = **2,70**; `g→kg` = **5,40**.
      `un→g` **sem** peso devolve 14,98/1,20 (fallback intacto; o front bloqueia antes,
      pedindo o peso no modal).
- [x] `has_schema_privilege('authenticated','app','USAGE')` = true e EXECUTE em
      `app.stock_unit_cost_in` = true para `authenticated` e `anon` (o trigger **não**
      é DEFINER — sem isso todo UPDATE de insumo no Estoque falharia com
      "permission denied for schema app").
- [x] `prosecdef` = false e `proconfig` = `search_path=app, public, pg_temp` na função
      nova; `propagate_stock_item_cost` manteve o mesmo `search_path` e o trigger
      `trg_propagate_stock_item_cost` continua apontando para ela.
- [ ] `get_advisors` — **não rodado**: precisa do MCP/Management API, indisponível na
      sessão. A migration só fez `CREATE OR REPLACE` de uma função já existente (mesma
      assinatura, mesmo `search_path`, sem virar DEFINER) e repetiu GRANTs que já
      estavam de pé — nenhuma tabela, view ou RPC novo. A superfície de advisor é a
      mesma validada na seção 0. Rodar na próxima sessão com MCP por garantia.

As verificações acima foram feitas por um bloco `DO` que termina em
`RAISE EXCEPTION` de propósito: os valores voltam na mensagem de erro e a transação
aborta, então o probe **não** deixou linha no histórico de migrations.

## 0. ✅ Aplicado em 2026-08-24 (via MCP)

| # | Arquivo | O que faz |
|---|---------|-----------|
| 1 | `supabase/migrations/20260811160000_supply_receipt_divergence.sql` | **Divergência de recebimento.** Quem recebe confere item a item (`supply_transfer_items.received_qty` + `divergence_reason`) e o que diferir vira divergência. Regra: **entra o que chegou, cobra o que chegou** — `supply_transfers.received_value` (= Σ `received_qty × unit_cost`) alimenta `supply_ledger_entries` e o financeiro dos dois lados no lugar de `total_value` (que continua sendo o valor **enviado**, imutável); `divergence_value` = recebido − enviado (negativo = faltou). A perda por falta fica com quem enviou, cujo estoque já saiu no envio. Nova assinatura `supply_receive_transfer(uuid, jsonb, text)` (a de 2 args foi dropada) e view `supply_divergence_lines` (security_invoker) alimentando a aba Divergências. |
| 2 | `supabase/migrations/20260824120000_recipe_unit_conversion.sql` | **A ficha técnica pode medir em kg um insumo cadastrado em "un"** (e vice-versa). Nova `app.stock_unit_cost_in(custo, unidade_estoque, unidade_receita, portion_qty, portion_unit)` — espelho de `stockItemCostIn()` no front. `create or replace` de `public.propagate_stock_item_cost()` (converte em vez de copiar `unit_cost`, dispara também em `portion_qty`/`portion_unit` e ganha o `SET search_path` que faltava) e de `public.recompute_all_costs(uuid)` (blocos 1 e 2; bloco 3 intocado). |

**Verificações pós-migration (CLAUDE.md §5) — feitas:**
- [x] Antes de aplicar, o `prosrc` em produção das 3 funções recriadas foi
      comparado com a versão-base de cada migration: `app.tg_supply_transfer_transition`
      era byte-a-byte a de `20260811120000` (md5 `1853ddf8…`, 10.709 bytes),
      `propagate_stock_item_cost` a de `20260510032658` e `recompute_all_costs` a de
      `20260527122400`. Nenhum patch manual foi sobrescrito.
- [x] `get_advisors` sem regressão: fora da regra nova `0029`, seguem só os 2 WARNs
      conhecidos (`pg_net` no schema public — limitação da extensão — e leaked
      password protection). A `0029_authenticated_security_definer_function_executable`
      é uma regra **nova** do linter que sinaliza todo RPC `SECURITY DEFINER` chamável
      por `authenticated`; ela lista RPCs pré-existentes e é exatamente o padrão do
      §5.1 (validação de `tenant_members.role` no corpo, que o linter não lê).
      `recompute_all_costs` e `supply_receive_transfer` já eram DEFINER antes.
- [x] `supply_divergence_lines` com `security_invoker=true`, `SELECT` para
      `authenticated`/`service_role` e `anon` revogado.
- [x] `supply_receive_transfer` existe **só** na assinatura de 3 args; ACL =
      `postgres`/`service_role`/`authenticated`, sem `PUBLIC` nem `anon`.
- [x] `has_schema_privilege('authenticated','app','USAGE')` = true e EXECUTE em
      `app.stock_unit_cost_in` = true (o trigger **não** é DEFINER — sem isso todo
      UPDATE de insumo no Estoque falharia com "permission denied for schema app").
- [x] O trigger `trg_propagate_stock_item_cost` é `AFTER UPDATE` **sem lista de
      colunas**, então o novo ramo de `portion_qty`/`portion_unit` realmente dispara
      (se fosse `UPDATE OF unit_cost` a mudança 2 da migration seria código morto).
- [x] Conversão conferida direto na função, com os números do smoke test:
      `stock_unit_cost_in(45,'un','kg',3,'kg')` = 15 → 0,2 kg = **R$ 3,00**; com o
      custo em R$ 60 → **R$ 4,00** (não R$ 12,00). Peso em gramas (3000 g) dá o mesmo.
      Sem peso, peso 0 ou par não conversível devolve o custo original (fallback seguro).

## 1. ✅ Migrations anteriores — todas em produção

Reconciliado em 2026-08-24, arquivo local × estrutura no banco. Nada pendente.

| Quando | Como | Arquivos |
|--------|------|----------|
| 2026-07-11/15 | SQL Editor | `20260711120000_production_module`, `20260711130000_supply_network`, `20260711140000_supply_transfers`, `20260711150000_production_exit_order_flow`, `20260712120000_transformed_into_production`, `20260713120000_production_allow_negative_stock` |
| 2026-08-09 | SQL Editor | `20260706120000_foody_ingest`, `20260706121000_logistics_rpcs_unified`, `20260809120000_production_cost_allocation_ref_value` |
| 2026-08-10/11 | MCP | `20260810120000_production_order_separation`, `20260810160000_production_input_weight_from_unit`, `20260810180000_supply_assortment`, `20260810120000_fix_production_cascade_delete`, `20260811120000_supply_direct_kitchen_per_item`, `20260811140000_production_enable_ref_value_allocation` |

Conferido no banco: as 6 tabelas de produção, `stock_items.item_kind/portion_qty/portion_unit`,
`tenants.kind/supply_code`, as 7 tabelas de suprimentos, `v_supply_balances`, os 7 RPCs
de rede, as colunas `ref_value` e a ausência do guard "Saldo insuficiente" na produção.

**Rateio por `ref_value`: LIGADO.** Essa pendência (arrastada desde 2026-08-09) foi
fechada pela `20260811140000_production_enable_ref_value_allocation`, que **embutiu** a
cascata valor → peso → quantidade dentro de `app.tg_production_order_transition()` e
dropou a `app.tg_production_apply_complete_alloc()`. Por isso a função separada não
existe mais no banco — não é sinal de pendência.

## 2. ✅ Edge functions — deployadas em 2026-08-10

| Função | Versão em prod | Mudança |
|--------|----------------|---------|
| `foody-admin` | v1 | CRUD de contas Foody, mapeamento de pontos de coleta → operações, discover, sync manual. |
| `foody-ingest` | v1 (`verify_jwt: false`) | Ingest de pedidos da Foody (espelho da `agilizone-ingest`); chamada pelo cron `foody-poll-5min` via pg_net. |
| `agilizone-admin` | v4 | Trava de exclusividade: `list-accounts` retorna `otherActive`; conta nova nasce **pausada** se Foody ativa (`lockedPaused`); `toggle-account` retorna 409 se Foody ativa. |
| `invite-member` | v11 | **Fix de segurança**: nunca resetar senha de usuário já existente (e-mail é global — reset permitiria tomar conta de outro tenant); apenas vincula membership e retorna `linkedExisting`/`passwordApplied`. |

- [x] `x-ingest-secret`: `foody_poll` lê `vault.decrypted_secrets` na linha
      `foody_ingest_secret` e a `foody-ingest` valida contra **a mesma** linha do
      Vault — não têm como divergir. Secret existe desde 2026-07-07.
- [x] O aviso "não cadastrar conta Foody antes do deploy" **caiu**: a `foody-ingest`
      está no ar. Hoje há 0 contas Foody, então o cron `foody-poll-5min` segue
      no-op pelo guard de "nenhuma conta ativa".

## 3. ⏳ Smoke tests pendentes

**Categoria da ficha técnica (2 bugs corrigidos, sem migration):**
- [ ] Editar uma ficha trocando a **categoria** → salvar → recarregar: a nova
      categoria persiste (antes o `dbUpdateTechSheet` ignorava `cat` e `op`; o
      `dbUpdatePreparation` tinha a mesma lacuna).
- [ ] Conferir que trocar a categoria **não** apaga o modo de preparo — são colunas
      diferentes (`notes` guarda `cat:<uuid>`, `instructions` guarda o texto).
- [ ] Filtro de **Categoria** em Fichas e em Preparos devolve os itens certos;
      trocar de aba zera o filtro. Verificado em prod que as **23 fichas** têm
      `cat:` gravado e que **nenhuma** resolvia com a regex antiga (`\w` parava no
      primeiro hífen do UUID) contra **23/23** com a corrigida — sem backfill.

**Modo de preparo + impressão da ficha:**
- [ ] Escrever o modo de preparo numa ficha e num preparo → recarregar → texto
      persiste com as quebras de linha.
- [ ] Conferir que editar a ficha **não** perde a categoria (o `notes` com
      `cat:<uuid>` e o `instructions` são colunas separadas).
- [ ] **Imprimir ficha** → abre janela A4 com cabeçalho, 4 indicadores, tabela de
      composição com total, modo de preparo e espaço de anotações; o diálogo de
      impressão abre sozinho. Ficha longa deve ir para 2 páginas em vez de encolher
      demais (o auto-zoom tem piso de 0,7 e só age até 135% da altura útil).
- [ ] No **celular**, imprimir a partir do botão do rodapé do preparo: a tela não
      pode desmontar durante o `window.print()` (guard `beforeprint` do `useIsMobile`).

Precisam da UI e de tenants reais — não dá pra fechar por SQL.

**Ficha técnica em kg / g / un** (a matemática das três unidades já foi validada
direto na função — seções 0 e 0-bis; falta a UI):
- [ ] Insumo em "un" a R$ 45 com peso 3.000 g → na ficha escolher **kg** → 0,2 kg deve
      custar R$ 3,00. Mudar o custo para R$ 60 no Estoque → a linha vai para R$ 4,00.
      Rodar "Recalcular custos" em Fichas e conferir que não mexe.
- [ ] Insumo em "un" **sem** peso → escolher kg na ficha abre o modal com o SKU →
      informar 3000 g → conferir `stock_items.portion_qty` = 3 (grava em kg) e que a
      Produção passa a calcular aproveitamento desse insumo (mesmo campo).
- [ ] **Gramas:** mesma linha em `g` tem que dar o mesmo custo composto que em kg
      (200 g do Fermento a R$ 14,98/un com peso 200 g = R$ 14,98; 0,2 kg = idem).
      Insumo cadastrado em **kg** deve aceitar `g` **sem** pedir o peso da unidade
      (kg ↔ g não depende dele) — só `un` abre o modal.

**Divergência de recebimento:**
- [ ] Enviar 50 un a R$ 3,47 → no recebimento clicar **Relatar divergência**, informar
      46 un com motivo "Não veio" → confirmar. Conferir: movimento `in` de 46 (não 50);
      `received_value` = 159,62 e `divergence_value` = −13,88; `supply_ledger_entries`
      e as duas `finance_entries` (destinatário +159,62 / remetente −159,62) com o valor
      recebido; a linha na aba **Divergências** dos dois lados com o KPI de % batendo
      com |13,88| ÷ 173,50. Testar também um item com 0 recebido (não pode gerar
      movimento nem criar insumo novo no destino) e uma sobra.

**Cadeia de suprimentos / catálogo por unidade:**
- [ ] Cadastrar 1 item para uma unidade → nasce no estoque dela com saldo 0 e mín/máx
      travados no app da unidade; baixar o saldo abaixo do mínimo → aparece em
      Reposição com qtd = máx − atual.
- [ ] Guard: editar o mín pela unidade deve falhar com "mín/máx de X é gerido pela
      central"; movimentação de estoque (com auto ligado) segue recalculando normal.
- [ ] Direto na cozinha: receber transferência com 1 item marcado → 2 movimentos
      (`in` + `out` com `operation_id`) só naquele item, o outro só com `in`; o próximo
      recebimento do mesmo insumo vem pré-marcado com a mesma operação.

**Foody / Logística:**
- [ ] Configurações → Foody Delivery: cadastrar conta com token, mapear pontos,
      sincronizar; Logística carrega com dados unificados; trava de exclusividade nos
      dois sentidos; convite de e-mail já existente vincula sem trocar senha.
- [ ] Logística após a troca dos 5 RPCs para `delivery_orders_unified` (mesma
      assinatura, mas foi troca em produção).

**Produção — fluxo em 2 fases** (PRD §3.4 itens 1–2):
- [ ] Criar transformado "Calabresa porcionada 100g" (porção 100 g, mín/máx) → em
      Produzir hoje conferir a sugestão em lotes inteiros → **Solicitar insumos**
      (10 kg de calabresa) → a ordem aparece em Requisições como "🏭 Produção ·
      Pendente" → Separar → Confirmar entrega (só aqui o estoque baixa) → volta em
      Produção como "aguardando devolução" → devolução de 95 porções → conferir
      custo/porção (custo total ÷ 95), aproveitamento 95%, CMV do dia inalterado,
      transformado requisitável em Requisições e fora da lista de Compras.

**Rede** (PRD §3.4 itens 3–5, precisa de 3 tenants: central + A + B):
- [ ] Superadmin promove um tenant a "Central de distribuição"; central convida A e B
      pelo código; A e B aceitam no módulo Suprimentos.
- [ ] Central transfere 50 porções a A → A confirma → estoque de A +50 a R$3,00; gasto
      de A +R$150; finance: +150 "Compras · Rede de suprimentos" (A) e −150 "Repasses
      à rede (−)" (central); CMV dos dois inalterado.
- [ ] A envia 10 porções a B → B confirma → gastos A=120/B=30; soma = 150.
- [ ] B recebe transferência com "direto na cozinha" → CMV do dia de B sobe pelo valor;
      estoque de B não muda no líquido.
- [ ] Solicitação: A pede itens do catálogo da central → central aprova → "Atender"
      cria a transferência → recebida → solicitação vira "Atendida".
- [ ] DRE da central mostra o card "Repasses à rede no mês".

## 4. ⏳ Commits pendentes (git — só com pedido explícito)

O grosso do backlog já foi commitado (`36aeb5e`, `f068af2`, `dc2f344`). As edge
functions e todas as migrations até `20260811160000` **já estão versionadas**.

Falta commitar a árvore de trabalho atual:

- `supabase/migrations/20260824120000_recipe_unit_conversion.sql` (**novo, não rastreado**).
- `supabase/migrations/20260824160000_recipe_unit_cost_grams.sql` (**novo, não rastreado**) — `g` em `app.stock_unit_cost_in`.
- `lib-supabase.jsx` — `stockItemUnitWeightKg()` / `stockItemCostIn()` (expostos no
  window); `mapTechSheetFromDb` carrega `stockItemId` na linha (o modal de edição
  precisa dele quando a unidade da ficha difere da do estoque);
  `dbInsertTechSheetItem`/`dbInsertPreparationItem` aceitam `unitCost` explícito em vez
  de derivar de custo÷qtd (a conversão perderia casas decimais).
- `supabase/migrations/20260824180000_preparation_cost_unit_aware.sql` (**novo, não rastreado**) — propagação preparo → ficha por unidade.

Modo de preparo + impressão A4 (2026-08-26) — migration da seção 0-quater já aplicada:
- `supabase/migrations/20260826120000_recipe_instructions.sql` (**novo, não rastreado**).
- `lib-supabase.jsx` — `instructions` no select/insert/update e nos mappers de
  `tech_sheets` e `preparations`.
- `page-recipes.jsx` — campo **Modo de preparo** (textarea) no formulário, card no
  editor e `buildRecipePrintHtml()` + botão **Imprimir ficha** (janela A4 standalone,
  mesma técnica da DRE/CMV; exposto no window porque o mobile consome).
- `page-mobile-recipes.jsx` — espelho: campo no formulário, bloco no detalhe e
  botão de impressão no rodapé.

Categoria: 2 bugs + filtro (2026-08-26) — só front, sem migration:
- `lib-supabase.jsx` — regex da categoria da ficha passa de `\w+` para `[\w-]+` (o
  UUID vinha truncado no primeiro hífen); `dbUpdateTechSheet` passa a gravar `cat`
  (via `notes: cat:<uuid>`) e `op`, e `dbUpdatePreparation` grava `category_id` e
  `operation_id` — os dois ignoravam esses campos em silêncio; helper
  `_resolveOperationId()` compartilhado (aceita UUID ou slug legado).
- `page-recipes.jsx` — categorias carregadas na página (4º fetch paralelo) e
  **select de Categoria** na barra de filtros, listando só as que têm item no modo
  atual; trocar de aba zera o filtro.
- `page-mobile-recipes.jsx` — espelho em chips horizontais com contagem, no padrão
  do `MpChips` da Produção.
- `page-recipes.jsx` — campo **Unidade** do modal de insumo vira seletor: kg/g/un para
  insumo do estoque, kg/g para preparo que rende em kg (preparo em "und" segue campo
  travado, porque não há peso de uma "unidade" de preparo); `StockWeightModal` pede o
  peso por unidade (mostrando SKU, categoria, custo, saldo e fornecedor) quando ele
  ainda não existe e grava em `stock_items.portion_qty`. Correções de layout: modal de
  nova ficha 480→560 e modal de insumo 520→560, grids com `minmax(0,…)` (input de texto
  tem min-width intrínseco e vazava o card — era o toggle kg/und cortado) e custo
  unitário formatado com `_ucText` (vinha `13,521739130434783` cru do preparo).
- `page-mobile-recipes.jsx` — espelho: campo "Unidade na ficha" + `StockWeightSheet`.
- `page-stock.jsx` / `page-mobile-stock.jsx`, `page-production.jsx` /
  `page-mobile-production.jsx`, `page-supply.jsx` / `page-mobile-distribution.jsx`,
  `page-distribution.jsx`, `page-dre.jsx`, `page-settings.jsx`, `page-transformed.jsx`,
  `mobile-ui.jsx` — ajustes do mesmo lote.
- `DEPLOY-PENDING.md`, `PLANO-MOBILE.md`.

Mensagem sugerida: `Ficha técnica: insumo em "un" pode ser medido em kg (e vice-versa)`.

Não versionados — decidir antes do commit:
- `.claude/skills/` (skills oficiais Supabase instaladas em 2026-07-11) — pode commitar
  se quisermos compartilhar.
- `.claude/settings.local.json` — **não commitar** (config local); considerar adicionar
  ao `.gitignore`.

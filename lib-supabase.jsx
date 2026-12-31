// Cliente Supabase + helpers · POC de integração.
//
// Carrega lazy. Se config ou rede falhar, _state vira "offline" e o resto do
// app cai pro MOCK. Componentes que precisam do banco usam useDbStatus()
// pra reagir a mudanças (online/offline).
// =====================================================================

let _client = null;
let _state  = "checking"; // checking | online | tables_missing | error | offline
let _error  = null;
let _listeners = new Set();

function notifyState() {
  _listeners.forEach((fn) => { try { fn(_state); } catch {} });
}
function setState(s, err) {
  _state = s;
  _error = err || null;
  notifyState();
}

// Inicializa o cliente quando há config + biblioteca disponível
async function initSupabase() {
  const cfg = window.SK_CONFIG;
  if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey) {
    setState("offline", new Error("config.local.js não definiu SK_CONFIG"));
    return null;
  }
  if (!window.supabase?.createClient) {
    setState("error", new Error("@supabase/supabase-js não carregou (verifique CDN)"));
    return null;
  }
  try {
    _client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: {
        persistSession:  true,
        autoRefreshToken: true,
        storage: window.localStorage,
        storageKey: "sk.supabase.auth.v1",
      },
    });
    // Healthcheck · usa auth.getSession() (não bloqueado por RLS)
    // RLS em tenants retorna 401 pra anon; getSession() é sempre acessível
    try {
      await _client.auth.getSession();
      setState("online", null);
      // Limpa todos os arrays MOCK — páginas passam a exibir somente dados reais
      if (typeof window.clearMockData === "function") window.clearMockData();
    } catch (e) {
      setState("error", e);
    }
    return _client;
  } catch (e) {
    setState("error", e);
    return null;
  }
}

function getSupabaseClient()    { return _client; }
function getDbState()           { return _state; }
function getDbError()           { return _error; }
function isDbOnline()           { return _state === "online"; }

// Hook React que escuta mudanças de status
function useDbStatus() {
  const [state, setLocalState] = React.useState(_state);
  React.useEffect(() => {
    const fn = (s) => setLocalState(s);
    _listeners.add(fn);
    return () => { _listeners.delete(fn); };
  }, []);
  return { state, isOnline: state === "online", error: _error };
}

// Wrapper · executa callback no Supabase ou cai pro fallback se offline
async function dbOrMock(dbFn, mockResult) {
  if (!isDbOnline() || !_client) return { data: mockResult, source: "mock", error: null };
  try {
    const result = await dbFn(_client);
    if (result.error) return { data: mockResult, source: "mock", error: result.error };
    return { data: result.data, source: "db", error: null };
  } catch (e) {
    return { data: mockResult, source: "mock", error: e };
  }
}

// =====================================================================
// AUTH HELPERS · login, logout, sessão
// =====================================================================
async function dbSignIn(email, password) {
  if (!_client) throw new Error("Supabase não inicializado");
  _clearContext();
  const { data, error } = await _client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data;
}

async function dbSignOut() {
  if (!_client) return;
  await _client.auth.signOut();
}

// Dispara o email com link mágico de recuperação. O usuário cai em `redirectTo`
// já autenticado em modo "recovery" — daí basta chamar dbUpdatePassword.
async function dbResetPassword(email) {
  if (!_client) throw new Error("Supabase não inicializado");
  const redirectTo = window.location.origin + window.location.pathname + "?reset=1";
  const { error } = await _client.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw error;
}

// Atualiza a senha do usuário autenticado · usado após o usuário clicar
// no link de recuperação e a sessão temporária estar ativa.
async function dbUpdatePassword(newPassword) {
  if (!_client) throw new Error("Supabase não inicializado");
  const { error } = await _client.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

// Tema (claro/escuro) do usuário · fica no user_metadata do Auth, então vale em
// qualquer aparelho. O email evita ler/gravar na conta errada quando a sessão do
// app (ex.: login MOCK) não é a mesma do Supabase.
async function dbGetUserTheme(email) {
  const session = await dbGetSession();
  if (!session) return null;
  // Com o token explícito, a consulta não segura a trava do Auth (que faria todas as outras esperarem).
  const { data } = await _client.auth.getUser(session.access_token);
  if (data?.user?.email?.toLowerCase() !== email?.toLowerCase()) return null;
  return data.user.user_metadata?.theme || null;
}

async function dbSaveUserTheme(email, theme) {
  const session = await dbGetSession();
  if (!session || session.user?.email?.toLowerCase() !== email?.toLowerCase()) return;
  const { error } = await _client.auth.updateUser({ data: { theme } });
  if (error) throw error;
}

async function dbGetSession() {
  if (!_client) return null;
  const { data } = await _client.auth.getSession();
  return data?.session || null;
}

// Tenant ativo · quando um usuário pertence a vários tenants, este override
// (persistido em localStorage) decide qual `tenant_members` row vira o contexto.
// Sem override, cai no primeiro membership. Usado pelo seletor "Trocar conta".
let _activeTenantId = null;
try { _activeTenantId = localStorage.getItem("stockkitchen.activeTenant.v1") || null; } catch {}
function dbGetActiveTenant() { return _activeTenantId; }
function dbSetActiveTenant(id) {
  _activeTenantId = id || null;
  _clearContext();
  try {
    if (id) localStorage.setItem("stockkitchen.activeTenant.v1", id);
    else localStorage.removeItem("stockkitchen.activeTenant.v1");
  } catch {}
}

// Resolve o profile + tenant_member do usuário atual (após login).
// Retorna { profile, member, tenant, members, tenants } ou null se algo falhar.
// `member`/`tenant` refletem o tenant ATIVO (override ou primeiro); `tenants`
// lista todos os vínculos (id, name, role, modules, ops) p/ o seletor de conta.
// Guardado por 5 min: menu, sino e tela pedem o mesmo contexto a cada navegação.
// Só acelera a tela — quem libera dado é a RLS, consultada em toda leitura.
const CONTEXT_TTL = 5 * 60000;
let _ctx = null; // { key, at, promise }
function _clearContext() { _ctx = null; }

// Marcas liberadas para o usuário em Configurações > Usuários (tenant_members.ops).
// O campo já foi gravado como nome, slug, id, "todas" e até lista dentro de lista,
// então achata e compara com os três. matchMemberOps devolve [] quando não há restrição.
let _memberOps = null;
function matchMemberOps(raw) {
  const keys = [raw].flat(Infinity).filter(Boolean);
  return (window.MOCK?.OPERATIONS || []).filter((o) =>
    o.id !== "all" && (keys.includes(o.id) || keys.includes(o.slug) || keys.includes(o.name)));
}
function allowedOperations() {
  const allowed = matchMemberOps(_memberOps ?? getSession()?.ops);
  return allowed.length ? allowed : (window.MOCK?.OPERATIONS || []).filter((o) => o.id !== "all");
}

async function dbGetCurrentContext() {
  if (!_client) return null;
  try {
    const { data: { session } } = await _client.auth.getSession();
    const user = session?.user;
    if (!user) return null;
    const key = `${user.id}|${_activeTenantId || ""}`;
    if (_ctx?.key === key && Date.now() - _ctx.at < CONTEXT_TTL) return await _ctx.promise;
    const entry = { key, at: Date.now(), promise: _loadContext(user) };
    _ctx = entry;
    let ctx = null;
    try { ctx = await entry.promise; }
    finally { if (!ctx?.complete && _ctx === entry) _ctx = null; } // falha não fica guardada
    return ctx;
  } catch (e) {
    console.warn("dbGetCurrentContext falhou", e);
    return null;
  }
}

async function _loadContext(user) {
  const [profileRes, membersRes] = await Promise.all([
    _client.from("profiles").select("*").eq("id", user.id).maybeSingle(),
    _client.from("tenant_members").select("tenant_id, role, ops, modules").eq("user_id", user.id),
  ]);
  const profile = profileRes.data;
  const members = membersRes.data;
  // Membership ativo: respeita o override do seletor "Trocar conta" se ele
  // apontar pra um tenant que o usuário realmente é membro; senão, o primeiro.
  const member = members?.find((m) => m.tenant_id === _activeTenantId) || members?.[0] || null;
  if (member) _memberOps = member.ops || [];
  let tenants = [], tenant = null, complete = !profileRes.error && !membersRes.error;
  if (member) {
    const [tenantsRes, opsRes] = await Promise.all([
      _client.from("tenants").select("*").in("id", members.map((m) => m.tenant_id)),
      _client.from("operations")
        .select("id, slug, name, short_label, color, ifood_handle, cmv_goal_pct, sort_order")
        .eq("tenant_id", member.tenant_id)
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
    ]);
    complete = complete && !tenantsRes.error && !opsRes.error;
    const byId = Object.fromEntries((tenantsRes.data || []).map((t) => [t.id, t]));
    tenant = byId[member.tenant_id] || null;
    // Todos os tenants do usuário, p/ o seletor de conta na topbar.
    tenants = members.map((m) => ({
      id: m.tenant_id,
      name: byId[m.tenant_id]?.name || "Tenant",
      role: m.role,
      modules: Array.isArray(m.modules) ? m.modules : null,
      ops: m.ops || [],
    }));
    // Popula window.MOCK.OPERATIONS com dados reais do DB para que páginas
    // que ainda usam MOCK.OPERATIONS (modais, dropdowns) vejam as ops reais.
    if (opsRes.data && window.MOCK) {
      window.MOCK.OPERATIONS = opsRes.data.map((o) => ({
        id: o.id, slug: o.slug, name: o.name,
        short: o.short_label, color: o.color || "#8a9098",
        iFood: o.ifood_handle,
        cmvGoal: o.cmv_goal_pct != null ? Number(o.cmv_goal_pct) : null,
      }));
    }
  }
  return { user, profile, member, tenant, members, tenants, complete };
}

// PostgREST corta a resposta em 1000 linhas (max-rows) sem erro. `build(selectOpts)`
// monta a consulta com ordem estável (desempate por id). A 1ª página traz o total e as
// outras saem juntas, no máximo 6 por vez.
const FETCH_PAGE = 1000;
async function _fetchAllRows(build, limit = Infinity) {
  const page = (off, opts) => build(opts).range(off, Math.min(off + FETCH_PAGE, limit) - 1);
  const first = await page(0, { count: "exact" });
  if (first.error) return { data: null, error: first.error };
  const rows = first.data || [];
  const total = Math.min(first.count || 0, limit);
  const offsets = [];
  for (let off = FETCH_PAGE; off < total; off += FETCH_PAGE) offsets.push(off);
  for (let i = 0; i < offsets.length; i += 6) {
    const res = await Promise.all(offsets.slice(i, i + 6).map((off) => page(off)));
    for (const { data, error } of res) {
      if (error) return { data: null, error };
      rows.push(...(data || []));
    }
  }
  return { data: rows, error: null };
}

// =====================================================================
// OPERATIONS · CRUD (POC do POC)
// =====================================================================
async function dbListRecipeCategories(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("recipe_categories")
    .select("id, name, color, sort_order")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  return { data, source: "db", error: null };
}

async function dbInsertRecipeCategory(tenantId, { name, color }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("recipe_categories")
    .insert({ tenant_id: tenantId, name, color: color || "#8a9098", sort_order: 99 })
    .select().single();
  return { data, error };
}

async function dbListOperations(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("operations")
    .select("id, slug, name, short_label, color, ifood_handle, cmv_goal_pct, is_active, sort_order")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("sort_order", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  return { data, source: "db", error: null };
}

async function dbInsertOperation(tenantId, op) {
  if (!isDbOnline() || !_client) {
    return { data: null, error: new Error("DB offline · operação só salva localmente") };
  }
  const { data, error } = await _client.from("operations").insert({
    tenant_id:    tenantId,
    slug:         op.slug,
    name:         op.name,
    short_label:  op.short || op.short_label,
    color:        op.color,
    ifood_handle: op.iFood || op.ifood_handle,
    cmv_goal_pct: op.cmv_goal_pct ?? null,
    sort_order:   op.sort_order ?? 99,
  }).select().single();
  _clearContext();
  return { data, error };
}

async function dbUpdateOperation(id, patch) {
  if (!isDbOnline() || !_client) {
    return { data: null, error: new Error("DB offline · operação só salva localmente") };
  }
  const { data, error } = await _client.from("operations")
    .update({
      name:         patch.name,
      short_label:  patch.short || patch.short_label,
      color:        patch.color,
      ifood_handle: patch.iFood || patch.ifood_handle,
      cmv_goal_pct: patch.cmv_goal_pct,
    })
    .eq("id", id)
    .select()
    .single();
  _clearContext();
  return { data, error };
}

async function dbDeleteOperation(id) {
  if (!isDbOnline() || !_client) {
    return { error: new Error("DB offline · exclusão não persistida") };
  }
  // Soft delete · marca is_active = false (preserva histórico de FKs)
  const { error } = await _client.from("operations").update({ is_active: false }).eq("id", id);
  _clearContext();
  return { error };
}

// ---------- Turnos por operação ----------
async function dbListOperationShifts(tenantId, operationId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("operation_shifts")
    .select("id, operation_id, name, sort_order, is_active")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("sort_order", { ascending: true });
  if (operationId) q = q.eq("operation_id", operationId);
  const { data, error } = await q;
  if (error) return { data: null, source: "mock", error };
  return { data, source: "db", error: null };
}

async function dbInsertOperationShift(tenantId, { operationId, name, sortOrder }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("operation_shifts").insert({
    tenant_id:    tenantId,
    operation_id: operationId,
    name:         String(name || "").trim(),
    sort_order:   sortOrder ?? 0,
  }).select().single();
  return { data, error };
}

async function dbUpdateOperationShift(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.name !== undefined)       update.name = String(patch.name).trim();
  if (patch.sortOrder !== undefined)  update.sort_order = patch.sortOrder;
  if (patch.isActive !== undefined)   update.is_active = !!patch.isActive;
  const { data, error } = await _client.from("operation_shifts").update(update).eq("id", id).select().single();
  return { data, error };
}

async function dbDeleteOperationShift(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // Tenta delete hard; se houver revenue_entries linkados, cai pra soft delete.
  const hard = await _client.from("operation_shifts").delete().eq("id", id);
  if (hard.error && /foreign key|violates/i.test(hard.error.message || "")) {
    const soft = await _client.from("operation_shifts").update({ is_active: false }).eq("id", id);
    return { error: soft.error, softDeleted: !soft.error };
  }
  return { error: hard.error };
}

// =====================================================================
// STOCK CATEGORIES · CRUD
// =====================================================================
// Campos completos da categoria · inclui as flags de comportamento
const _STOCK_CATEGORY_FIELDS = "id, name, color, sort_order, alerts_enabled, auto_min_max_enabled, auto_shopping_enabled, inventory_enabled";

async function dbListStockCategories(tenantId) {
  return dbOrMock(
    (sb) => sb.from("stock_categories")
      .select(_STOCK_CATEGORY_FIELDS)
      .eq("tenant_id", tenantId)
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true }),
    null,
  );
}

async function dbInsertStockCategory(tenantId, name, color = "#8a9098") {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("stock_categories")
    .insert({ tenant_id: tenantId, name, color, sort_order: 99 })
    .select(_STOCK_CATEGORY_FIELDS).single();
  return { data, error };
}

async function dbRenameStockCategory(id, newName) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("stock_categories")
    .update({ name: newName }).eq("id", id).select(_STOCK_CATEGORY_FIELDS).single();
  return { data, error };
}

// Atualiza um conjunto de campos da categoria — usado pelo modal "Editar categoria".
// `patch` pode conter: name, color, alerts_enabled, auto_shopping_enabled.
// Para auto_min_max_enabled use `dbSetCategoryAutoMinMax` que cascateia nos itens.
async function dbUpdateStockCategory(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const allowed = ["name", "color", "alerts_enabled", "auto_shopping_enabled", "inventory_enabled", "sort_order"];
  const body = {};
  for (const k of allowed) if (patch[k] !== undefined) body[k] = patch[k];
  if (Object.keys(body).length === 0) return { data: null, error: new Error("nada a atualizar") };
  const { data, error } = await _client.from("stock_categories")
    .update(body).eq("id", id).select(_STOCK_CATEGORY_FIELDS).single();
  return { data, error };
}

// Liga/desliga auto min/max em todos os itens ativos da categoria via RPC.
// O RPC valida tenant_members.role (owner/admin/manager) e cascateia.
async function dbSetCategoryAutoMinMax(categoryId, enabled) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("set_category_auto_min_max", {
    p_category_id: categoryId,
    p_enabled: !!enabled,
  });
  return { error };
}

async function dbDeleteStockCategory(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("stock_categories").delete().eq("id", id);
  return { error };
}

// =====================================================================
// SUPPLIERS · CRUD
// =====================================================================
async function dbListSuppliers(tenantId) {
  return dbOrMock(
    (sb) => sb.from("suppliers")
      .select("id, name, legal_name, cnpj, contact_channel, contact_value, lead_time_hours, notes, is_active")
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .order("name", { ascending: true }),
    null,
  );
}

async function dbInsertSupplier(tenantId, supplier) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("suppliers").insert({
    tenant_id: tenantId,
    name: supplier.name,
    legal_name: supplier.legal_name || null,
    cnpj: supplier.cnpj || null,
    contact_channel: supplier.contact_channel || null,
    contact_value: supplier.contact_value || supplier.contact || null,
    lead_time_hours: supplier.lead_time_hours ?? supplier.leadHours ?? null,
    notes: supplier.notes || null,
  }).select().single();
  return { data, error };
}

async function dbUpdateSupplier(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("suppliers").update({
    name: patch.name,
    legal_name: patch.legal_name,
    cnpj: patch.cnpj,
    contact_channel: patch.contact_channel,
    contact_value: patch.contact_value,
    lead_time_hours: patch.lead_time_hours,
    notes: patch.notes,
  }).eq("id", id).select().single();
  return { data, error };
}

async function dbDeleteSupplier(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // Soft delete · preserva FKs históricas
  const { error } = await _client.from("suppliers").update({ is_active: false }).eq("id", id);
  return { error };
}

// =====================================================================
// STOCK ITEMS · CRUD com nested allocations
// =====================================================================
// Mapeia a row do banco pro shape esperado pelo frontend.
// Banco: { id, code, name, unit, unit_cost, current_qty, reorder_point,
//          max_qty, expiration_date, compose_cmv, category, allocations[] }
// Front: { id, name, cat, unit, cost, qty, reorder, max, exp, composeCmv,
//          alloc: { burguer: x, pizzaria: y, ... }, supplier: name }
function mapStockItemFromDb(row) {
  const alloc = {};
  (row.allocations || []).forEach((a) => {
    const slug = a.operation?.slug;
    if (slug) alloc[slug] = Number(a.qty) || 0;
  });
  return {
    id:        row.id,
    code:      row.code,
    name:      row.name,
    cat:       row.category?.name || "Sem categoria",
    catId:     row.category_id,
    // Flags da categoria — filtros de alerta/lista de compras leem daqui
    // sem precisar fazer JOIN no JS. Default true pra alerts/shopping
    // garante que itens sem categoria não somem do app por engano.
    catAlertsEnabled:       row.category?.alerts_enabled        !== false,
    catAutoShoppingEnabled: row.category?.auto_shopping_enabled !== false,
    catAutoMinMaxEnabled:   row.category?.auto_min_max_enabled  === true,
    catInventoryEnabled:    row.category?.inventory_enabled     !== false,
    unit:      row.unit,
    cost:      Number(row.unit_cost) || 0,
    qty:       Number(row.current_qty) || 0,
    reorder:   Number(row.reorder_point) || 0,
    max:       row.max_qty != null ? Number(row.max_qty) : null,
    exp:       row.expiration_date || "—",
    status:    row.status, // calculado no banco
    composeCmv: row.compose_cmv !== false,
    supplier:  row.supplier?.name || null,
    supplierId: row.supplier_id,
    autoMin:   row.auto_min_enabled === true,
    // Modo do auto min/max: 'off' | 'weekly' | 'monthly' | 'custom'. Fallback p/ rows antigas
    // que só têm o boolean: enabled vira 'weekly'.
    autoMinMode: row.auto_min_mode || (row.auto_min_enabled === true ? "weekly" : "off"),
    autoMinDays: row.auto_min_days ?? null, // dias de cobertura do modo 'custom'
    // Produção/porcionamento: 'raw' (insumo bruto) | 'transformed' (transformado).
    // portionQty/portionUnit = tamanho da porção (ex.: 0.1 kg = porção de 100g).
    itemKind:    row.item_kind || "raw",
    portionQty:  row.portion_qty != null ? Number(row.portion_qty) : null,
    portionUnit: row.portion_unit || null,
    // Item do catálogo de abastecimento de uma central: mín/máx/auto são geridos
    // por ela (o banco bloqueia a edição local — ver tg_stock_items_central_guard).
    managedByCentralId: row.managed_by_central_id || null,
    // Última escolha de "direto na cozinha" no recebimento da rede — pré-marca
    // os próximos recebimentos deste insumo.
    autoDirectKitchen: row.auto_direct_kitchen === true,
    directKitchenOperationId: row.direct_kitchen_operation_id || null,
    alloc,
    notes:     row.notes,
  };
}

// Peso de UMA unidade do insumo, em kg. null quando não foi cadastrado
// (Estoque › insumo › "Peso por unidade"). É o mesmo campo que a Produção usa.
function stockItemUnitWeightKg(item) {
  const pq = item && item.portionQty != null ? Number(item.portionQty) : null;
  if (!(pq > 0)) return null;
  return String(item.portionUnit || "kg").toLowerCase() === "g" ? pq / 1000 : pq;
}

// Custo do insumo na unidade escolhida na ficha técnica ('kg', 'g' ou 'un').
// Passa sempre pelo custo por kg: kg ↔ g é só fator 1000 e não depende do peso da
// unidade; só quem entra ou sai de "un" precisa dele.
// Devolve null quando a conversão depende do peso por unidade e ele não existe —
// o front usa esse null para pedir o peso antes de deixar trocar a unidade.
function stockItemCostIn(item, unit) {
  if (!item) return null;
  const from = String(item.unit || "").toLowerCase();
  const to   = String(unit || "").toLowerCase();
  const cost = Number(item.cost) || 0;
  if (from === to) return cost;
  const w = stockItemUnitWeightKg(item);  // peso de 1 unidade, em kg

  // Custo por kg do insumo. Unidade contável ("un" e afins) só resolve com o peso.
  let perKg = null;
  if (from === "kg")     perKg = cost;
  else if (from === "g") perKg = cost * 1000;
  else if (w > 0)        perKg = cost / w;
  if (perKg == null) return null;

  if (to === "kg") return perKg;
  if (to === "g")  return perKg / 1000;
  if (to === "un") return w > 0 ? perKg * w : null;
  return null;
}

// Define o modo de auto min/max do item ('off' | 'weekly' | 'monthly' | 'custom').
// 'custom' exige `days` (dias de cobertura, 1–365).
// Mantém auto_min_enabled em sync; o trigger no banco recalcula reorder/max.
// Retorna `data` = patch p/ mesclar no item da lista (modo + mín/máx recalculados).
async function dbSetStockItemAutoMinMode(itemId, mode, days) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const m = ["off", "weekly", "monthly", "custom"].includes(mode) ? mode : "off";
  const update = { auto_min_mode: m, auto_min_enabled: m !== "off" };
  if (m === "custom") update.auto_min_days = days;
  const { error } = await _client.from("stock_items")
    .update(update)
    .eq("id", itemId);
  if (error) return { data: null, error };
  return _dbReadStockItemMinMax(itemId);
}

// Relê mín/máx/modo depois de um UPDATE. Precisa ser leitura separada: o recálculo
// roda num trigger AFTER UPDATE, então o RETURNING do próprio update vem com os
// valores antigos.
async function _dbReadStockItemMinMax(itemId) {
  const { data, error } = await _client.from("stock_items")
    .select("reorder_point, max_qty, status, auto_min_enabled, auto_min_mode, auto_min_days")
    .eq("id", itemId)
    .single();
  if (error) return { data: null, error };
  return {
    data: {
      reorder:     Number(data.reorder_point) || 0,
      max:         data.max_qty != null ? Number(data.max_qty) : null,
      status:      data.status,
      autoMin:     data.auto_min_enabled === true,
      autoMinMode: data.auto_min_mode || "off",
      autoMinDays: data.auto_min_days ?? null,
    },
    error: null,
  };
}

// Compat: liga/desliga (true = weekly). Mantido p/ chamadas antigas (Assistente).
async function dbSetStockItemAutoMin(itemId, enabled) {
  return dbSetStockItemAutoMinMode(itemId, enabled ? "weekly" : "off");
}

async function dbListStockItems(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  try {
    const { data, error } = await _client.from("stock_items")
      .select(`
        id, code, name, unit, unit_cost, current_qty, reorder_point,
        max_qty, expiration_date, compose_cmv, notes, status, auto_min_enabled, auto_min_mode, auto_min_days,
        item_kind, portion_qty, portion_unit, managed_by_central_id,
        auto_direct_kitchen, direct_kitchen_operation_id,
    auto_direct_kitchen, direct_kitchen_operation_id,
        category_id, supplier_id,
        category:stock_categories(id, name, color, alerts_enabled, auto_min_max_enabled, auto_shopping_enabled, inventory_enabled),
        supplier:suppliers(id, name),
        allocations:stock_allocations(qty, operation:operations(id, slug))
      `)
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .order("name", { ascending: true });
    if (error) return { data: null, source: "mock", error };
    return { data: (data || []).map(mapStockItemFromDb), source: "db", error: null };
  } catch (e) {
    return { data: null, source: "mock", error: e };
  }
}

async function dbInsertStockItem(tenantId, item) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("stock_items").insert({
    tenant_id:       tenantId,
    code:            item.code || null,
    name:            item.name,
    unit:            item.unit,
    unit_cost:       Number(item.cost) || 0,
    current_qty:     Number(item.qty) || 0,
    reorder_point:   Number(item.reorder ?? item.min) || 0,
    max_qty:         item.max != null ? Number(item.max) : null,
    expiration_date: item.exp && item.exp !== "—" ? item.exp : null,
    compose_cmv:     item.composeCmv !== false,
    category_id:     item.catId || null,
    supplier_id:     item.supplierId || null,
    item_kind:       item.itemKind === "transformed" ? "transformed" : "raw",
    portion_qty:     item.portionQty != null && Number(item.portionQty) > 0 ? Number(item.portionQty) : null,
    portion_unit:    item.portionUnit || null,
    notes:           item.notes || null,
  }).select(`
    id, code, name, unit, unit_cost, current_qty, reorder_point,
    max_qty, expiration_date, compose_cmv, notes, status, auto_min_enabled, auto_min_mode, auto_min_days,
    item_kind, portion_qty, portion_unit,
    category_id, supplier_id,
    category:stock_categories(id, name, color, alerts_enabled, auto_min_max_enabled, auto_shopping_enabled, inventory_enabled),
    supplier:suppliers(id, name),
    allocations:stock_allocations(qty, operation:operations(id, slug))
  `).single();
  if (error) return { data: null, error };
  return { data: mapStockItemFromDb(data), error: null };
}

async function dbUpdateStockItem(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.name        !== undefined) update.name = patch.name;
  if (patch.unit        !== undefined) update.unit = patch.unit;
  if (patch.cost        !== undefined) update.unit_cost = Number(patch.cost) || 0;
  if (patch.qty         !== undefined) update.current_qty = Number(patch.qty) || 0;
  if (patch.reorder !== undefined || patch.min !== undefined)
    update.reorder_point = Number(patch.reorder ?? patch.min) || 0;
  if (patch.max         !== undefined) update.max_qty = patch.max != null ? Number(patch.max) : null;
  if (patch.exp         !== undefined) update.expiration_date = patch.exp && patch.exp !== "—" ? patch.exp : null;
  if (patch.composeCmv  !== undefined) update.compose_cmv = !!patch.composeCmv;
  if (patch.catId       !== undefined) update.category_id = patch.catId || null;
  if (patch.supplierId  !== undefined) update.supplier_id = patch.supplierId || null;
  if (patch.itemKind    !== undefined) update.item_kind = patch.itemKind === "transformed" ? "transformed" : "raw";
  if (patch.portionQty  !== undefined) update.portion_qty = patch.portionQty != null && Number(patch.portionQty) > 0 ? Number(patch.portionQty) : null;
  if (patch.portionUnit !== undefined) update.portion_unit = patch.portionUnit || null;
  if (patch.notes       !== undefined) update.notes = patch.notes;
  const { data, error } = await _client.from("stock_items").update(update).eq("id", id).select(`
    id, code, name, unit, unit_cost, current_qty, reorder_point,
    max_qty, expiration_date, compose_cmv, notes, status, auto_min_enabled, auto_min_mode, auto_min_days,
    item_kind, portion_qty, portion_unit, managed_by_central_id,
    auto_direct_kitchen, direct_kitchen_operation_id,
    category_id, supplier_id,
    category:stock_categories(id, name, color, alerts_enabled, auto_min_max_enabled, auto_shopping_enabled, inventory_enabled),
    supplier:suppliers(id, name),
    allocations:stock_allocations(qty, operation:operations(id, slug))
  `).single();
  if (error) return { data: null, error };
  // Trocar para categoria com auto mín/máx liga o modo e recalcula em trigger AFTER
  // (o RETURNING acima ainda traz o mín/máx antigo).
  if (patch.catId !== undefined) {
    const fresh = await _dbReadStockItemMinMax(id);
    if (fresh.data) return { data: { ...mapStockItemFromDb(data), ...fresh.data }, error: null };
  }
  return { data: mapStockItemFromDb(data), error: null };
}

async function dbDeleteStockItem(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("stock_items").update({ is_active: false }).eq("id", id);
  return { error };
}

// Aplica movimento de estoque (in/out/adjust/loss/expiration) · INSERT em stock_movements
// O trigger no banco atualiza current_qty automaticamente.
// `opts.operationId` e `opts.lossReason` são opcionais — usados pela aba Desperdícios.
async function dbApplyStockMovement(tenantId, itemId, deltaQty, kind = "out", reason, unitCost, opts = {}) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // Schema constraint: in ⇒ qty>0; out/loss/expiration ⇒ qty<0; adjust ⇒ qualquer.
  // Para adjust preservamos o sinal recebido (pode ser falta ou sobra do inventário).
  const rawQty = Number(deltaQty);
  const absQty = Math.abs(rawQty);
  const signedQty = (kind === "out" || kind === "loss" || kind === "expiration")
    ? -absQty
    : kind === "adjust"
      ? rawQty
      : absQty;
  if (signedQty === 0) return { error: null }; // nada a aplicar
  const payload = {
    tenant_id: tenantId,
    stock_item_id: itemId,
    kind, // 'in' | 'out' | 'adjust' | 'loss' | 'expiration'
    qty: signedQty,
    notes: reason || null,
  };
  if (unitCost != null && Number(unitCost) > 0) payload.unit_cost = Number(unitCost);
  if (opts.operationId) payload.operation_id = opts.operationId;
  if (opts.lossReason)  payload.loss_reason  = opts.lossReason;
  if (opts.referenceType) payload.reference_type = opts.referenceType;
  const { error } = await _client.from("stock_movements").insert(payload);
  return { error };
}

// Lista movimentações de estoque no período · usado no Histórico do estoque.
// `fromIso` / `toIso` são timestamps ISO; `toIso` opcional (sem limite superior).
async function dbListStockMovements(tenantId, fromIso, toIso, { limit = 500, stockItemId = null } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  // Em páginas (_fetchAllRows): com ordem DESC, o corte de 1000 linhas do PostgREST
  // descartava em silêncio os dias mais antigos (bug do CMV de qui 04/06 zerado).
  const { data: rows, error } = await _fetchAllRows((opts) => {
    let q = _client
      .from("stock_movements")
      .select(`
        id, kind, qty, unit_cost, notes, performed_at,
        reference_type, reference_id, loss_reason,
        stock_item:stock_items(id, name, unit, compose_cmv, category:stock_categories(id, name)),
        operation:operations(id, slug, name, short_label, color)
      `, opts)
      .eq("tenant_id", tenantId)
      .order("performed_at", { ascending: false })
      .order("id", { ascending: false });
    if (stockItemId) q = q.eq("stock_item_id", stockItemId);
    if (fromIso) q = q.gte("performed_at", fromIso);
    if (toIso)   q = q.lt("performed_at", toIso);
    return q;
  }, limit);
  if (error) return { data: null, source: "mock", error };
  const mapped = rows.map((m) => ({
    id:    m.id,
    at:    m.performed_at,
    kind:  m.kind,
    delta: Number(m.qty) || 0,
    unitCost: Number(m.unit_cost) || 0,
    itemId: m.stock_item?.id || null,
    item:  m.stock_item?.name || "—",
    unit:  m.stock_item?.unit || "",
    composeCmv: m.stock_item?.compose_cmv !== false,
    categoryId:   m.stock_item?.category?.id   || null,
    categoryName: m.stock_item?.category?.name || null,
    op:    m.operation?.slug || (m.kind === "in" ? "—" : "—"),
    operationId:   m.operation?.id    || null,
    operationName: m.operation?.name  || null,
    operationShort: m.operation?.short_label || null,
    operationColor: m.operation?.color || null,
    lossReason: m.loss_reason || null,
    referenceType: m.reference_type || null,
    referenceId: m.reference_id || null,
    notes: m.notes || null,
    ref:   m.notes || m.reference_type || "—",
  }));
  return { data: mapped, source: "db", error: null };
}

// Histórico de preço de compra de um insumo · toda entrada com custo informado,
// em ordem cronológica. Não filtra por reference_type: o recebimento grava a
// entrada pelo front sem ele (só notes "receipt:REC-####"). O unit_cost do
// movimento já está na unidade do estoque.
async function dbListStockItemPurchases(tenantId, stockItemId, fromIso) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client
    .from("stock_movements")
    .select("id, qty, unit_cost, performed_at, notes")
    .eq("tenant_id", tenantId)
    .eq("stock_item_id", stockItemId)
    .eq("kind", "in")
    .gt("unit_cost", 0)
    .gte("performed_at", fromIso)
    .order("performed_at", { ascending: true })
    .limit(1000);
  if (error) return { data: [], error };
  return {
    data: (data || []).map((m) => ({
      id: m.id,
      at: m.performed_at,
      qty: Number(m.qty) || 0,
      unitCost: Number(m.unit_cost) || 0,
      notes: m.notes || null,
    })),
    error: null,
  };
}

// =====================================================================
// PAYMENT METHODS
// =====================================================================
async function dbListPaymentMethods(tenantId) {
  return dbOrMock(
    (sb) => sb.from("payment_methods")
      .select("id, slug, label, short_label, color, is_active, sort_order")
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .order("sort_order", { ascending: true }),
    null,
  );
}

// =====================================================================
// REVENUE ENTRIES · faturamento por dia × operação × source
// =====================================================================
function mapRevenueFromDb(row) {
  // Campo `methods` (keyed por slug do método) — mesmo shape do MOCK e do que as
  // views de Faturamento consomem (e.methods[slug]). O join vem como payment_breakdown.
  const methods = {};
  (row.payment_breakdown || []).forEach((b) => {
    const slug = b.method?.slug;
    if (slug) methods[slug] = Number(b.amount) || 0;
  });
  const revenue = Object.values(methods).reduce((s, v) => s + v, 0);
  return {
    id:           row.id,
    op:           row.operation?.slug || row.operation_id,
    operationId:  row.operation_id,
    date:         row.business_date,
    source:       row.source,
    status:       row.status,
    ordersCount:  row.orders_count,
    orders:       row.orders_count,   // alias p/ as views (mesmo shape do MOCK)
    cogs:         Number(row.cogs) || 0,
    notes:        row.notes,
    shiftId:      row.shift_id || null,
    shiftName:    row.shift?.name || null,
    revenue,
    methods,
  };
}

async function dbListRevenueEntries(tenantId, fromDate, toDate) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  // Em páginas (_fetchAllRows): o corte de 1000 linhas do PostgREST sumia com os mais antigos.
  const { data: rows, error } = await _fetchAllRows((opts) => {
    let q = _client.from("revenue_entries")
      .select(`
        id, business_date, source, status, orders_count, cogs, notes, shift_id,
        operation_id, operation:operations(id, slug, name),
        shift:operation_shifts(id, name),
        payment_breakdown:revenue_payment_breakdown(amount, method:payment_methods(id, slug))
      `, opts)
      .eq("tenant_id", tenantId)
      .order("business_date", { ascending: false })
      .order("id", { ascending: false });
    if (fromDate) q = q.gte("business_date", fromDate);
    if (toDate)   q = q.lte("business_date", toDate);
    return q;
  });
  if (error) return { data: null, source: "mock", error };
  return { data: rows.map(mapRevenueFromDb), source: "db", error: null };
}

async function dbInsertRevenueEntry(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { breakdown = {}, ...entry } = draft;
  // Resolve operation_id pelo slug se necessário
  let operationId = entry.operationId;
  if (!operationId && entry.op) {
    const __isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry.op);
    if (__isUuid) {
      operationId = entry.op;
    } else {
      const { data: op } = await _client.from("operations")
        .select("id").eq("tenant_id", tenantId).eq("slug", entry.op).maybeSingle();
      operationId = op?.id;
    }
  }
  if (!operationId) return { data: null, error: new Error(`Operação "${entry.op}" não encontrada`) };
  // 1. Insert no revenue_entries
  const { data: row, error } = await _client.from("revenue_entries").insert({
    tenant_id:    tenantId,
    operation_id: operationId,
    business_date: entry.date,
    source:       entry.source || "balcao",
    orders_count: entry.ordersCount || 0,
    cogs:         entry.cogs || 0,
    status:       entry.status || "pending",
    notes:        entry.notes || null,
    shift_id:     entry.shiftId || null,
  }).select().single();
  if (error) return { data: null, error };

  // 2. Insert breakdown (precisa do payment_method_id)
  const { data: methods } = await _client.from("payment_methods")
    .select("id, slug").eq("tenant_id", tenantId);
  const slugMap = {};
  (methods || []).forEach((m) => { slugMap[m.slug] = m.id; });
  const breakdownRows = Object.entries(breakdown)
    .filter(([slug, amount]) => slugMap[slug] && amount > 0)
    .map(([slug, amount]) => ({
      revenue_entry_id:  row.id,
      payment_method_id: slugMap[slug],
      amount: Number(amount) || 0,
    }));
  if (breakdownRows.length > 0) {
    const { error: bErr } = await _client.from("revenue_payment_breakdown").insert(breakdownRows);
    if (bErr) return { data: row, error: bErr };
  }
  return { data: { ...mapRevenueFromDb(row), methods: breakdown }, error: null };
}

async function dbUpdateRevenueEntry(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.operationId !== undefined) update.operation_id = patch.operationId;
  if (patch.cogs !== undefined)        update.cogs = patch.cogs;
  if (patch.ordersCount !== undefined) update.orders_count = patch.ordersCount;
  if (patch.status !== undefined)      update.status = patch.status;
  if (patch.notes !== undefined)       update.notes = patch.notes;
  if (patch.date !== undefined)        update.business_date = patch.date;
  if (patch.source !== undefined)      update.source = patch.source;
  if (patch.shiftId !== undefined)     update.shift_id = patch.shiftId || null;
  const { data, error } = await _client.from("revenue_entries").update(update).eq("id", id).select().single();
  if (error) return { data, error };

  // Atualiza breakdown · delete + reinsert para refletir mudanças nos métodos
  if (patch.breakdown !== undefined) {
    const tenantId = data?.tenant_id;
    if (!tenantId) return { data, error: new Error("tenant_id ausente no update do faturamento") };
    const { error: dErr } = await _client.from("revenue_payment_breakdown")
      .delete().eq("revenue_entry_id", id);
    if (dErr) return { data, error: dErr };
    const { data: methods } = await _client.from("payment_methods")
      .select("id, slug").eq("tenant_id", tenantId);
    const slugMap = {};
    (methods || []).forEach((m) => { slugMap[m.slug] = m.id; });
    const rows = Object.entries(patch.breakdown || {})
      .filter(([slug, amount]) => slugMap[slug] && Number(amount) > 0)
      .map(([slug, amount]) => ({
        revenue_entry_id:  id,
        payment_method_id: slugMap[slug],
        amount:            Number(amount) || 0,
      }));
    if (rows.length > 0) {
      const { error: iErr } = await _client.from("revenue_payment_breakdown").insert(rows);
      if (iErr) return { data, error: iErr };
    }
  }
  return { data, error: null };
}

async function dbDeleteRevenueEntry(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("revenue_entries").delete().eq("id", id);
  return { error };
}

// =====================================================================
// KITCHEN REQUESTS · requisições de cozinha
// =====================================================================
function mapKitchenRequestFromDb(row) {
  // splits do DB vem como jsonb [{op, pct}]; calcula value (R$) a partir do total
  const totalNum = (row.items || []).reduce((s, it) => s + (Number(it.line_cost) || 0), 0);
  const splitsRaw = Array.isArray(row.splits) ? row.splits : null;
  const splits = splitsRaw ? splitsRaw.map((s) => ({
    op:    s.op,
    pct:   Number(s.pct) || 0,
    value: Number((((Number(s.pct) || 0) / 100) * totalNum).toFixed(2)),
  })) : null;
  return {
    id:        row.id,
    code:      row.code || row.id?.slice(0, 8),
    op:        row.operation?.slug || row.operation_id,
    operationId: row.operation_id,
    isShared:  !!row.is_shared,
    splits,
    status:    row.status,
    priority:  row.priority,
    by:        row.requested_by_name || "—",
    requestedBy: row.requested_by || null, // uuid do usuário logado que criou (auth.users)
    at:        row.requested_at ? new Date(row.requested_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "",
    requestedAt: row.requested_at,
    separatedAt: row.separated_at || null,
    deliveredAt: row.delivered_at || null,
    printedAt: row.printed_at || null,
    items:     (row.items || []).map((it) => [
      it.display_name,
      `${Number(it.qty)} ${it.unit}`,
      it.stock_item_id || null,
    ]),
    itemsCount: (row.items || []).length,
    totalNum,
    total: "R$ " + totalNum.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    notes: row.notes,
  };
}

async function dbListKitchenRequests(tenantId, options = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("kitchen_requests")
    .select(`
      id, code, status, priority, requested_by, requested_by_name, requested_at, separated_at, delivered_at, printed_at, notes,
      operation_id, is_shared, splits,
      operation:operations(id, slug, name, short_label),
      items:kitchen_request_items(id, display_name, qty, unit, unit_cost, line_cost, stock_item_id, sort_order)
    `)
    .eq("tenant_id", tenantId)
    .order("requested_at", { ascending: false });
  if (options.limit) q = q.limit(options.limit);
  const { data, error } = await q;
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapKitchenRequestFromDb), source: "db", error: null };
}

// Contador do menu: só o número, sem baixar as requisições.
async function dbCountKitchenRequestsPending(tenantId) {
  if (!isDbOnline() || !_client) return { count: 0, error: null };
  const { count, error } = await _client.from("kitchen_requests")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("status", "pending");
  return { count: count || 0, error };
}

async function dbInsertKitchenRequest(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { items = [], splits: draftSplits = null, ...header } = draft;
  const __isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  // Resolve operation_id (slug → uuid)
  let operationId = header.operationId;
  if (!operationId && header.op) {
    if (__isUuid(header.op)) {
      operationId = header.op;
    } else {
      const { data: op } = await _client.from("operations")
        .select("id").eq("tenant_id", tenantId).eq("slug", header.op).maybeSingle();
      operationId = op?.id;
    }
  }
  if (!operationId) return { data: null, error: new Error(`Operação "${header.op}" não encontrada`) };

  // Normaliza splits (slug → uuid) para persistir sempre com IDs canônicos
  let splitsToSave = null;
  if (Array.isArray(draftSplits) && draftSplits.length > 0) {
    splitsToSave = [];
    for (const s of draftSplits) {
      let sid = s.op;
      if (sid && !__isUuid(sid)) {
        const { data: op } = await _client.from("operations")
          .select("id").eq("tenant_id", tenantId).eq("slug", sid).maybeSingle();
        sid = op?.id || null;
      }
      if (sid) splitsToSave.push({ op: sid, pct: Number(s.pct) || 0 });
    }
    if (splitsToSave.length === 0) splitsToSave = null;
  }
  const isShared = !!(splitsToSave && splitsToSave.length > 1);

  // Quem está logado criando a requisição (sessão local, sem round-trip)
  const { data: { session } = {} } = await _client.auth.getSession();

  const { data: row, error } = await _client.from("kitchen_requests").insert({
    tenant_id:         tenantId,
    operation_id:      operationId,
    code:              header.code || null,
    status:            header.status || "pending",
    priority:          header.priority || "normal",
    requested_by:      session?.user?.id || null,
    requested_by_name: header.by || "Cozinha",
    notes:             header.notes || null,
    is_shared:         isShared,
    splits:            splitsToSave,
  }).select().single();
  if (error) return { data: null, error };

  // Insere items
  // IMPORTANTE: unit_cost é o custo UNITÁRIO do insumo. line_cost é coluna gerada
  // (qty * unit_cost) no schema, então passar o custo da linha aqui dobra o cálculo.
  const itemRows = items.map((it, i) => {
    // `it.qty` pode vir como "4 kg" (shape moderno do buildSubmitLine) ou "4 kg"
    // dentro de it[1] (legado). `Number("4 kg")` é NaN — use parseFloat pra extrair
    // o número líder, senão o `|| 1` mascara o erro e tudo salva como 1.
    const rawQty = String(it.qty ?? it[1] ?? "").trim();
    const qtyN = parseFloat(rawQty.replace(",", ".")) || 1;
    const unitCost = Number(it.unitCost) > 0
      ? Number(it.unitCost)
      : (qtyN > 0 ? (Number(it.estCost) || 0) / qtyN : 0);
    return {
      kitchen_request_id: row.id,
      stock_item_id:      it.stock_item_id || null,
      display_name:       it.name || it[0],
      qty:                qtyN,
      unit:               it.unit || (rawQty.match(/[a-zA-Z]+\s*$/)?.[0]?.trim() || "un"),
      unit_cost:          unitCost,
      sort_order:         i,
    };
  });
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("kitchen_request_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }
  return { data: row, error: null };
}

// Substitui TODOS os items de uma requisição (delete + insert).
// Usado pelo editor de requisição: ao salvar, o usuário pode ter alterado qty,
// removido linhas ou trocado insumos. Sem isso o save fica só no state local e
// o trigger de baixa (separated → estoque) usa os itens originais do banco.
// `items` segue o mesmo shape de dbInsertKitchenRequest.items.
async function dbReplaceKitchenRequestItems(requestId, items, header = {}) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // Atualiza o cabeçalho (notes etc.) — independente de a lista de itens mudar,
  // o usuário pode estar editando só a observação.
  if (header && Object.prototype.hasOwnProperty.call(header, "notes")) {
    const { error: hdrErr } = await _client.from("kitchen_requests")
      .update({ notes: header.notes ?? null }).eq("id", requestId);
    if (hdrErr) return { error: hdrErr };
  }
  const { error: delErr } = await _client.from("kitchen_request_items")
    .delete().eq("kitchen_request_id", requestId);
  if (delErr) return { error: delErr };
  if (!items || items.length === 0) return { error: null };
  // unit_cost é o custo UNITÁRIO. line_cost é coluna gerada (qty * unit_cost);
  // gravar o custo da linha aqui dobra o cálculo. Se vier só estCost, divide por qty.
  const itemRows = items.map((it, i) => {
    // `it.qty` chega como "4 kg" (buildSubmitLine) — `Number("4 kg")` é NaN e o
    // `|| 1` antigo mascarava o erro, salvando sempre 1. Ver [[feedback_brl_number_parse]].
    const rawQty = String(it.qty ?? it[1] ?? "").trim();
    const qtyN = parseFloat(rawQty.replace(",", ".")) || 1;
    const unitCost = Number(it.unitCost) > 0
      ? Number(it.unitCost)
      : (qtyN > 0 ? (Number(it.estCost) || 0) / qtyN : 0);
    return {
      kitchen_request_id: requestId,
      stock_item_id:      it.stock_item_id || null,
      display_name:       it.name || it[0],
      qty:                qtyN,
      unit:               it.unit || (rawQty.match(/[a-zA-Z]+\s*$/)?.[0]?.trim() || "un"),
      unit_cost:          unitCost,
      sort_order:         i,
    };
  });
  const { error: insErr } = await _client.from("kitchen_request_items").insert(itemRows);
  // Quem só edita as próprias requisições perde a edição quando o estoque separa.
  if (insErr?.code === "42501") return { error: new Error("esta requisição já foi separada e não pode mais ser editada") };
  return { error: insErr || null };
}

async function dbUpdateKitchenRequestStatus(id, status, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const update = { status };
  if (status === "separated") { update.separated_at = new Date().toISOString(); update.separated_by = userId; }
  if (status === "delivered") { update.delivered_at = new Date().toISOString(); update.delivered_by = userId; }
  // Voltar para pendente (separada → pendente): limpa o carimbo de separação.
  if (status === "pending") { update.separated_at = null; update.separated_by = null; }
  const { error } = await _client.from("kitchen_requests").update(update).eq("id", id);
  return { error };
}

// Marca como impressa (requisição, solicitação da Produção ou pedido da Distribuição). Não muda o status.
async function dbMarkRequestPrinted(id, { isProduction, isSupply } = {}) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  let q = _client.from(isSupply ? "supply_requests" : isProduction ? "production_orders" : "kitchen_requests")
    .update({ printed_at: new Date().toISOString() }).eq("id", id);
  // O banco recusa mexer no pedido da unidade depois que a separação começou.
  if (isSupply) q = q.eq("status", "pending");
  const { error } = await q;
  return { error };
}

// Autoriza o programa do Windows que imprime sozinho. Devolve { code }, que só serve ao computador que pediu.
async function dbAuthorizeRequestPrinter(tenantId, challenge, device) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("Sem conexão") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Entre de novo no sistema") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/request-printer", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify({ action: "authorize", tenantId, challenge, device }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: new Error(json?.error || `[${res.status}] ${res.statusText}`) };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

async function dbDeleteKitchenRequest(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // .select() devolve as linhas realmente apagadas · se a RLS filtrar a linha o
  // delete "passa" sem erro porém com 0 linhas, então tratamos isso como falha em
  // vez de remover da tela algo que continua no banco.
  const { data, error } = await _client.from("kitchen_requests").delete().eq("id", id).select("id");
  if (error) return { error };
  if (!data || data.length === 0) {
    return { error: new Error("Sem permissão para excluir esta requisição (ou ela já não existe)") };
  }
  return { error: null };
}

// =====================================================================
// FAVORITOS de insumos por usuário (página mobile de requisições)
// A RLS (user_favorite_items_own) já restringe ao usuário logado + tenant.
// Fail-soft: se o DB/tabela não estiver disponível, retorna { error } e a
// página esconde a seção de favoritos sem quebrar o lançamento.
// =====================================================================
async function dbListFavoriteItems(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: new Error("DB offline") };
  const { data, error } = await _client
    .from("user_favorite_items")
    .select("stock_item_id")
    .eq("tenant_id", tenantId);
  if (error) return { data: [], error };
  return { data: (data || []).map((r) => r.stock_item_id), error: null };
}

async function dbAddFavoriteItem(tenantId, stockItemId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data: userData } = await _client.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) return { error: new Error("Sessão inválida") };
  const { error } = await _client
    .from("user_favorite_items")
    .upsert(
      { user_id: userId, tenant_id: tenantId, stock_item_id: stockItemId },
      { onConflict: "user_id,tenant_id,stock_item_id", ignoreDuplicates: true },
    );
  return { error: error || null };
}

async function dbRemoveFavoriteItem(tenantId, stockItemId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client
    .from("user_favorite_items")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("stock_item_id", stockItemId);
  return { error: error || null };
}

// =====================================================================
// ALERTAS DO ESTOQUE · eventos (zerou / abaixo do mín / negativo)
// Gravados pelo gatilho tg_stock_movements_zalert (migration
// 20261206120000_stock_alert_events). Leitura é por usuário:
// stock_alert_user_state.read_until ("marcar todos") + stock_alert_reads.
// =====================================================================
async function _dbCurrentUserId() {
  return (await dbGetSession())?.user?.id || null;
}

async function dbListStockAlerts(tenantId, { days = 30 } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const PAGE = 1000;
  const rows = [];
  for (let offset = 0; offset < 10000; offset += PAGE) {
    const { data, error } = await _client
      .from("stock_alert_events")
      .select(`
        id, stock_item_id, kind, qty_before, qty_after, min_qty,
        movement_kind, reference_type, reference_id, notes, performed_by,
        occurred_at, resolved_at, resolved_qty, resolved_notes, created_at,
        item:stock_items(id, name, unit, is_active),
        operation:operations(id, name, short_label, color)
      `)
      .eq("tenant_id", tenantId)
      .gte("occurred_at", since)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + PAGE - 1);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  const userId = await _dbCurrentUserId();
  const [stateRes, readsRes] = await Promise.all([
    _client.from("stock_alert_user_state").select("read_until")
      .eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle(),
    _client.from("stock_alert_reads").select("event_id")
      .eq("tenant_id", tenantId).eq("user_id", userId).gte("read_at", since),
  ]);
  const events = rows
    .filter((r) => r.item && r.item.is_active !== false)
    .map((r) => ({
      id: r.id,
      itemId: r.stock_item_id,
      itemName: r.item?.name || "—",
      unit: r.item?.unit || "",
      kind: r.kind,
      qtyBefore: Number(r.qty_before) || 0,
      qtyAfter: Number(r.qty_after) || 0,
      minQty: r.min_qty != null ? Number(r.min_qty) : null,
      movementKind: r.movement_kind || null,
      referenceType: r.reference_type || null,
      referenceId: r.reference_id || null,
      notes: r.notes || null,
      performedBy: r.performed_by || null,
      operationName: r.operation?.name || null,
      operationColor: r.operation?.color || null,
      occurredAt: r.occurred_at,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at || null,
      resolvedQty: r.resolved_qty != null ? Number(r.resolved_qty) : null,
      resolvedNotes: r.resolved_notes || null,
    }));
  return {
    data: {
      events,
      readUntil: stateRes.data?.read_until || null,
      readIds: new Set((readsRes.data || []).map((r) => r.event_id)),
    },
    error: null,
  };
}

async function dbMarkStockAlertsRead(tenantId, eventIds) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const userId = await _dbCurrentUserId();
  if (!userId) return { error: new Error("Sessão inválida") };
  const ids = (eventIds || []).filter(Boolean);
  if (ids.length === 0) return { error: null };
  const { error } = await _client.from("stock_alert_reads").upsert(
    ids.map((id) => ({ event_id: id, user_id: userId, tenant_id: tenantId })),
    { onConflict: "event_id,user_id", ignoreDuplicates: true },
  );
  return { error: error || null };
}

// "Marcar todos como lidos": move o marco de leitura para agora.
async function dbMarkAllStockAlertsRead(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const userId = await _dbCurrentUserId();
  if (!userId) return { data: null, error: new Error("Sessão inválida") };
  const now = new Date().toISOString();
  const { error } = await _client.from("stock_alert_user_state").upsert(
    { tenant_id: tenantId, user_id: userId, read_until: now, updated_at: now },
    { onConflict: "tenant_id,user_id" },
  );
  return { data: error ? null : now, error: error || null };
}

const STOCK_ALERT_DEFAULTS = { notifyLow: true, notifyZero: true, notifyNeg: true, idleDays: 30 };

async function dbGetStockAlertSettings(tenantId) {
  if (!isDbOnline() || !_client) return { data: { ...STOCK_ALERT_DEFAULTS }, error: null };
  const { data, error } = await _client.from("stock_alert_settings")
    .select("notify_low, notify_zero, notify_neg, idle_days")
    .eq("tenant_id", tenantId).maybeSingle();
  if (error) return { data: { ...STOCK_ALERT_DEFAULTS }, error };
  if (!data) return { data: { ...STOCK_ALERT_DEFAULTS }, error: null };
  return {
    data: {
      notifyLow: data.notify_low !== false,
      notifyZero: data.notify_zero !== false,
      notifyNeg: data.notify_neg !== false,
      idleDays: Number(data.idle_days) || 30,
    },
    error: null,
  };
}

async function dbSaveStockAlertSettings(tenantId, settings) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const userId = await _dbCurrentUserId();
  const { error } = await _client.from("stock_alert_settings").upsert({
    tenant_id: tenantId,
    notify_low: settings.notifyLow !== false,
    notify_zero: settings.notifyZero !== false,
    notify_neg: settings.notifyNeg !== false,
    idle_days: Number(settings.idleDays) || 30,
    updated_at: new Date().toISOString(),
    updated_by: userId,
  }, { onConflict: "tenant_id" });
  return { error: error || null };
}

// =====================================================================
// PURCHASE ORDERS · pedidos / listas de compras
// =====================================================================
function mapPurchaseOrderFromDb(row) {
  const items = (row.items || []).map((it) => ({
    id:            it.id,
    stock_item_id: it.stock_item_id,
    name:          it.display_name,
    qty:           Number(it.qty) || 0,
    unit:          it.unit,
    est_unit_cost: Number(it.unit_cost) || 0,
    est_cost:      Number(it.line_cost) || 0,
    received_qty:  it.received_qty,
    supplier:      row.supplier?.name,
    category:      it.category || "—",
  }));
  return {
    id:         row.id,
    code:       row.code || row.id?.slice(0, 8),
    title:      row.notes || `Lista ${row.code || ""}`.trim(),
    created_at: row.created_at,
    created_by: row.ordered_by || "—",
    status:     row.status,
    notes:      row.notes,
    supplierId: row.supplier_id,
    supplier:   row.supplier?.name,
    invoice:    row.invoice_number,
    items,
  };
}

// `sinceIso`: só as listas criadas a partir daí (1ª pintura da tela de Compras).
async function dbListPurchaseOrders(tenantId, { sinceIso = null } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("purchase_orders")
    .select(`
      id, code, status, expected_delivery_date, ordered_at, received_at,
      invoice_number, total_override, notes, created_at,
      supplier_id, supplier:suppliers(id, name),
      items:purchase_order_items(id, display_name, qty, unit, unit_cost, line_cost, received_qty, stock_item_id, sort_order, reason)
    `)
    .eq("tenant_id", tenantId);
  if (sinceIso) q = q.gte("created_at", sinceIso);
  const { data, error } = await q.order("created_at", { ascending: false });
  if (error) return { data: null, source: "mock", error };

  // Agrupa POs por prefixo do code (LCO-XXXXXX-FORN → LCO-XXXXXX) para mostrar
  // como UMA lista de compras com múltiplos fornecedores. POs sem prefixo ficam isolados.
  const flat = (data || []).map(mapPurchaseOrderFromDb);
  const groups = {};
  for (const po of flat) {
    const m = String(po.code || "").match(/^(LCO-[A-Z0-9]+)/i);
    const groupKey = m ? m[1] : po.id;
    if (!groups[groupKey]) {
      groups[groupKey] = {
        id: po.id,                       // id do primeiro PO (representa a lista)
        code: groupKey,
        title: po.title?.replace(/ \(.*\)$/, "") || `Lista ${groupKey}`,
        created_at: po.created_at,
        created_by: po.created_by,
        status: po.status,
        notes: po.notes,
        items: [],
        _pos: [],                        // ids dos POs que compõem essa lista (uso interno)
      };
    }
    groups[groupKey].items.push(...po.items);
    groups[groupKey]._pos.push(po.id);
    // status agregado: se algum aberto, fica aberto
    if (po.status === "draft" || po.status === "open" || po.status === "ordered") {
      groups[groupKey].status = po.status;
    }
  }
  const merged = Object.values(groups).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  return { data: merged, source: "db", error: null };
}

async function dbInsertPurchaseOrder(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { items = [], supplierId, supplier, ...header } = draft;
  // Resolve supplier — se veio pelo nome, busca o id; se não existir, cria
  let supId = supplierId;
  if (!supId && supplier) {
    const { data: sup } = await _client.from("suppliers")
      .select("id").eq("tenant_id", tenantId).eq("name", supplier).maybeSingle();
    supId = sup?.id;
    if (!supId) {
      // Cria automaticamente — útil para "Sem fornecedor cadastrado" e fornecedores ad-hoc
      const { data: created, error: cErr } = await _client.from("suppliers")
        .insert({ tenant_id: tenantId, name: supplier, is_active: true })
        .select("id").single();
      if (cErr) return { data: null, error: new Error(`Erro ao criar fornecedor "${supplier}": ${cErr.message}`) };
      supId = created.id;
    }
  }
  if (!supId) return { data: null, error: new Error(`Fornecedor "${supplier}" não encontrado`) };

  const { data: row, error } = await _client.from("purchase_orders").insert({
    tenant_id:   tenantId,
    supplier_id: supId,
    code:        header.code || null,
    status:      header.status || "draft",
    notes:       header.title || header.notes || null,
  }).select().single();
  if (error) return { data: null, error };

  const itemRows = items.map((it, i) => ({
    purchase_order_id: row.id,
    stock_item_id:     it.stock_item_id || null,
    display_name:      it.name,
    qty:               Number(it.qty) || 1,
    unit:              it.unit || "un",
    unit_cost:         Number(it.est_unit_cost) || 0,
    sort_order:        i,
  }));
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("purchase_order_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }
  return { data: row, error: null };
}

async function dbDeletePurchaseOrder(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("purchase_orders").delete().eq("id", id);
  return { error };
}

async function dbUpdatePurchaseOrderItem(itemId, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.qty       !== undefined) update.qty = Number(patch.qty) || 0;
  if (patch.unit      !== undefined) update.unit = patch.unit;
  if (patch.unit_cost !== undefined) update.unit_cost = Number(patch.unit_cost) || 0;
  if (patch.name      !== undefined) update.display_name = patch.name;
  const { data, error } = await _client.from("purchase_order_items").update(update).eq("id", itemId).select().single();
  return { data, error };
}

async function dbDeletePurchaseOrderItem(itemId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("purchase_order_items").delete().eq("id", itemId);
  return { error };
}

// =====================================================================
// GOODS RECEIPTS · recebimentos
// =====================================================================
function mapGoodsReceiptFromDb(row) {
  return {
    id:          row.id,
    code:        row.code || row.id?.slice(0, 8),
    list_id:     row.purchase_order_id,
    supplier:    row.supplier?.name,
    supplierId:  row.supplier_id,
    received_at: row.received_at,
    received_by: row.received_by_name || "—",
    nf_number:   row.nf_number,
    notes:       row.notes,
    status:      row.status,
    items: (row.items || []).map((it) => ({
      id:                it.id,
      list_item_id:      it.purchase_order_item_id,
      stock_item_id:     it.stock_item_id,
      name:              it.display_name,
      qty_ordered:       Number(it.qty_ordered) || 0,
      qty_received:      Number(it.qty_received) || 0,
      unit:              it.unit,
      unit_cost:         Number(it.unit_cost) || 0,
      line_cost:         Number(it.line_cost) || 0,
      divergent:         it.divergent,
      divergence_reason: it.divergence_reason,
    })),
  };
}

async function dbListGoodsReceipts(tenantId, { sinceIso = null } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("goods_receipts")
    .select(`
      id, code, status, nf_number, notes, received_at,
      purchase_order_id, supplier_id, supplier:suppliers(id, name),
      items:goods_receipt_items(id, purchase_order_item_id, stock_item_id, display_name, qty_ordered, qty_received, unit, unit_cost, line_cost, divergent, divergence_reason)
    `)
    .eq("tenant_id", tenantId);
  if (sinceIso) q = q.gte("created_at", sinceIso);
  const { data, error } = await q.order("received_at", { ascending: false });
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapGoodsReceiptFromDb), source: "db", error: null };
}

async function dbInsertGoodsReceipt(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { items = [], ...header } = draft;
  // Resolve supplier_id pelo nome
  let supId = header.supplierId;
  if (!supId && header.supplier) {
    const { data: sup } = await _client.from("suppliers")
      .select("id").eq("tenant_id", tenantId).eq("name", header.supplier).maybeSingle();
    supId = sup?.id;
  }
  if (!supId) return { data: null, error: new Error(`Fornecedor "${header.supplier}" não encontrado`) };

  // Gera REC-XXXX a partir do max(code) por tenant — ignora código vindo do FE
  // (evita colisão quando o FE conta só o array local). Faz até 5 tentativas
  // em caso de race condition na unique constraint (tenant_id, code).
  // Filtra códigos no formato REC-NNNN (1-9 dígitos) — códigos legados/maiores
  // perdem precisão em parseInt e geram loop infinito de duplicate key.
  // O PostgREST corta a resposta em 1000 linhas: sem order+limit o SELECT
  // devolvia os 1000 recebimentos MAIS ANTIGOS e o max congelava, repetindo um
  // código já usado em toda tentativa. Como o código cresce junto do created_at,
  // a janela recente contém o maior.
  const maxReceiptSeq = async () => {
    const { data: rows } = await _client.from("goods_receipts")
      .select("code").eq("tenant_id", tenantId)
      .like("code", "REC-%")
      .order("created_at", { ascending: false }).limit(1000);
    let max = 0;
    for (const r of rows || []) {
      const m = /^REC-(\d{1,9})$/.exec(r.code || "");
      if (!m) continue;
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
    return max;
  };

  let row = null;
  let lastErr = null;
  const tried = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    // `+ attempt` desempata quando o max lido está velho (outra pessoa recebendo
    // ao mesmo tempo); sem isso a retry repetiria exatamente o mesmo código.
    const seq  = (await maxReceiptSeq()) + 1 + attempt;
    const code = `REC-${String(seq).padStart(4, "0")}`;
    tried.push(code);
    const { data, error } = await _client.from("goods_receipts").insert({
      tenant_id:         tenantId,
      purchase_order_id: header.list_id,
      supplier_id:       supId,
      code,
      status:            "confirmed",
      nf_number:         header.nf_number || null,
      notes:             header.notes || null,
    }).select().single();
    if (!error) { row = data; lastErr = null; break; }
    lastErr = error;
    // Retry apenas em colisão de unique key; outros erros propagam
    if (!/duplicate key|unique/i.test(error.message || "")) break;
  }
  if (!row) {
    // O toast corta a mensagem: sem isto não dá pra saber qual constraint estourou
    // nem com qual código. `details` do PostgREST traz a chave em conflito.
    console.error("[recebimento] falhou. códigos tentados:", tried, "| erro:", lastErr);
    return { data: null, error: lastErr || new Error("Falha ao gerar código do recebimento") };
  }

  const itemRows = items.map((it) => ({
    goods_receipt_id:       row.id,
    purchase_order_item_id: it.list_item_id || null,
    stock_item_id:          it.stock_item_id || null,
    display_name:           it.name,
    unit:                   it.unit || "un",
    qty_ordered:            Number(it.qty_ordered) || 0,
    qty_received:           Number(it.qty_received) || 0,
    unit_cost:              Number(it.unit_cost) || 0,
    divergent:              !!it.divergent,
    divergence_reason:      it.divergence_reason || null,
  }));
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("goods_receipt_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }
  return { data: row, error: null };
}

// =====================================================================
// TECH SHEETS · Fichas técnicas / Receitas
// =====================================================================

// Aceita UUID de operação direto (o que os chips do app mandam) ou slug legado.
// Devolve undefined quando não resolve, para o chamador simplesmente não tocar na
// coluna em vez de gravar null e desvincular a ficha da operação.
async function _resolveOperationId(tenantId, op) {
  const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  if (!op) return undefined;
  if (isUuid(op)) return op;
  if (!tenantId) return undefined;
  const { data } = await _client.from("operations")
    .select("id").eq("tenant_id", tenantId).eq("slug", op).maybeSingle();
  return data?.id || undefined;
}
function mapTechSheetFromDb(row) {
  // Mantém id em propriedade do array para que update/delete funcionem por posição
  const items = (row.items || [])
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((it) => {
      const arr = [it.display_name, `${Number(it.qty)} ${it.unit}`, Number(it.line_cost) || 0];
      arr.id = it.id;
      // Origem do insumo: o modal de edição precisa dela para reconhecer a linha
      // quando a unidade da ficha difere da unidade do estoque (kg × un).
      arr.stockItemId = it.stock_item_id || null;
      arr.unitCost = Number(it.unit_cost) || 0;
      arr.qty = Number(it.qty) || 0;
      arr.unit = it.unit;
      return arr;
    });
  const cost = items.reduce((s, it) => s + Number(it[2] || 0), 0);
  const cmv = row.sale_price > 0 ? (cost / Number(row.sale_price)) * 100 : 0;
  return {
    id:    row.id,
    code:  row.code,
    op:    row.operation?.slug || row.operation_id,
    operationId: row.operation_id,
    // [\w-] e não \w: category_id é UUID e \w para no primeiro hífen, devolvendo
    // só o primeiro bloco ("8f3a1b2c") — id que não casa com categoria nenhuma.
    // O valor gravado sempre foi completo, então corrigir a leitura já recupera
    // as fichas existentes, sem backfill.
    cat:   row.notes?.match(/^cat:([\w-]+)/)?.[1] || "outro",
    name:  row.name,
    price: Number(row.sale_price) || 0,
    theo:  cost,
    cmv:   Number(cmv.toFixed(1)),
    yieldQty:  Number(row.yield_qty) || 1,
    yieldUnit: row.yield_unit,
    notes: row.notes,
    // Modo de preparo. Coluna própria porque `notes` guarda a categoria (`cat:<uuid>`).
    instructions: row.instructions || "",
    items, // formato [[name, "X kg", cost], ...]
  };
}

async function dbListTechSheets(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("tech_sheets")
    .select(`
      id, code, name, sale_price, yield_qty, yield_unit, notes, instructions, is_active,
      operation_id, operation:operations(id, slug, name),
      items:tech_sheet_items(id, display_name, qty, unit, unit_cost, line_cost, stock_item_id, sort_order)
    `)
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("name", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapTechSheetFromDb), source: "db", error: null };
}

// Metadados de um insumo para o modal de detalhe (SKU, fornecedor, categoria).
async function dbGetInsumoMeta(itemId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("stock_items")
    .select("code, name, unit, category:stock_categories(name), supplier:suppliers(name)")
    .eq("id", itemId).maybeSingle();
  if (error) return { data: null, source: "mock", error };
  return {
    data: data ? {
      sku: data.code || null, name: data.name, unit: data.unit,
      category: data.category?.name || null, supplier: data.supplier?.name || null,
    } : null,
    source: "db", error: null,
  };
}

// Pratos (fichas técnicas) que consomem um insumo: porção (qty/rendimento) e peso do
// insumo no custo do prato. Opcionalmente filtrado por operação (slug). Ordenado por peso.
async function dbListInsumoUsage(tenantId, stockItemId, opSlug = "all") {
  if (!isDbOnline() || !_client) return { data: [], source: "mock", error: null };
  const { data, error } = await _client.from("tech_sheets")
    .select(`
      id, name, yield_qty, yield_unit, operation:operations(slug, name),
      items:tech_sheet_items(qty, unit, line_cost, stock_item_id)
    `)
    .eq("tenant_id", tenantId).eq("is_active", true);
  if (error) return { data: [], source: "mock", error };
  const out = [];
  for (const s of data || []) {
    if (opSlug !== "all" && s.operation?.slug !== opSlug) continue;
    const items = s.items || [];
    const mine = items.find((it) => it.stock_item_id === stockItemId);
    if (!mine) continue;
    const totalCost = items.reduce((acc, it) => acc + (Number(it.line_cost) || 0), 0);
    const yieldQty = Number(s.yield_qty) || 1;
    out.push({
      dish: s.name,
      opSlug: s.operation?.slug || null,
      opName: s.operation?.name || null,
      portionQty: (Number(mine.qty) || 0) / (yieldQty || 1),
      portionUnit: mine.unit || "",
      pctOfDishCost: totalCost > 0 ? ((Number(mine.line_cost) || 0) / totalCost) * 100 : 0,
    });
  }
  out.sort((a, b) => b.pctOfDishCost - a.pctOfDishCost);
  return { data: out, source: "db", error: null };
}

// =====================================================================
// PREPARATIONS · CRUD
// =====================================================================
async function dbListPreparations(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("preparations")
    .select(`
      id, code, name, operation_id, category_id, yield_qty, yield_unit, notes, instructions,
      operation:operations(slug),
      category:recipe_categories(name),
      items:preparation_items!preparation_id(id, name, qty, unit, unit_cost, total_cost, stock_item_id, source_prep_id, sort_order)
    `)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false });
  if (error) return { data: null, source: "mock", error };
  return {
    data: (data || []).map((r) => {
      const items = (r.items || [])
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((it) => {
          const arr = [it.name, `${Number(it.qty)} ${it.unit}`, Number(it.total_cost) || 0];
          arr.id = it.id;
          arr.stockItemId = it.stock_item_id;
          arr.unitCost = Number(it.unit_cost) || 0;
          arr.qty = Number(it.qty) || 0;
          arr.unit = it.unit;
          return arr;
        });
      const theo = items.reduce((s, it) => s + Number(it[2] || 0), 0);
      const yieldQty = Number(r.yield_qty) || 1;
      return {
        id: r.id, code: r.code, name: r.name,
        op: r.operation_id, opSlug: r.operation?.slug,
        cat: r.category_id, catName: r.category?.name,
        yieldQty, yieldUnit: r.yield_unit,
        notes: r.notes, instructions: r.instructions || "", items,
        theo,
        unitCost: yieldQty > 0 ? theo / yieldQty : 0,
      };
    }),
    source: "db", error: null,
  };
}

async function dbInsertPreparation(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  let operationId = draft.operationId || (isUuid(draft.op) ? draft.op : null);
  if (!operationId && draft.op) {
    const { data: op } = await _client.from("operations")
      .select("id").eq("tenant_id", tenantId).eq("slug", draft.op).maybeSingle();
    operationId = op?.id;
  }
  const { data, error } = await _client.from("preparations").insert({
    tenant_id:    tenantId,
    operation_id: operationId,
    code:         draft.code || null,
    name:         draft.name,
    category_id:  isUuid(draft.cat) ? draft.cat : null,
    yield_qty:    Number(draft.yieldQty) || 1,
    yield_unit:   draft.yieldUnit || "kg",
    notes:        draft.notes || null,
    instructions: draft.instructions || null,
  }).select().single();
  return { data, error };
}

async function dbUpdatePreparation(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const update = {};
  if (patch.name      !== undefined) update.name = patch.name;
  if (patch.yieldQty  !== undefined) update.yield_qty = Number(patch.yieldQty) || 1;
  if (patch.yieldUnit !== undefined) update.yield_unit = patch.yieldUnit;
  if (patch.notes     !== undefined) update.notes = patch.notes;
  if (patch.instructions !== undefined) update.instructions = patch.instructions || null;
  // Aqui categoria tem coluna própria. "" / "outro" (o id mock) viram null.
  if (patch.cat !== undefined) update.category_id = isUuid(patch.cat) ? patch.cat : null;
  if (patch.op !== undefined) {
    let tenantId = null;
    if (!isUuid(patch.op)) {
      const { data: row } = await _client.from("preparations").select("tenant_id").eq("id", id).maybeSingle();
      tenantId = row?.tenant_id || null;
    }
    const opId = await _resolveOperationId(tenantId, patch.op);
    if (opId) update.operation_id = opId;
  }
  const { data, error } = await _client.from("preparations").update(update).eq("id", id).select().single();
  return { data, error };
}

async function dbRecomputeAllCosts(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("recompute_all_costs", { p_tenant: tenantId });
  return { data, error };
}

async function dbDeletePreparation(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("preparations").delete().eq("id", id);
  return { error };
}

async function dbInsertPreparationItem(preparationId, ingredient, sortOrder = 0) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const [name, qtyText, lineCost] = Array.isArray(ingredient) ? ingredient : [ingredient.name, ingredient.qtyText, ingredient.cost];
  const m = String(qtyText || "").match(/([\d,.]+)\s*(.*)/);
  const qty = m ? parseFloat(m[1].replace(",", ".")) || 0 : 0;
  const unit = m ? (m[2] || "kg").trim() : "kg";
  const unitCost = ingredient.unitCost != null
    ? Number(ingredient.unitCost) || 0
    : (qty > 0 ? (Number(lineCost) || 0) / qty : 0);
  const totalCost = ingredient.unitCost != null ? qty * unitCost : (Number(lineCost) || 0);
  const { data, error } = await _client.from("preparation_items").insert({
    preparation_id: preparationId,
    stock_item_id:  ingredient.stockItemId || null,
    source_prep_id: ingredient.sourcePrepId || null,
    name, qty, unit, unit_cost: unitCost, total_cost: totalCost,
    sort_order: sortOrder,
  }).select().single();
  return { data, error };
}

async function dbUpdatePreparationItem(itemId, patch) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const updates = {};
  if (patch.name != null) updates.name = patch.name;
  if (patch.qty != null) updates.qty = Number(patch.qty);
  if (patch.unit != null) updates.unit = patch.unit;
  if (patch.unitCost != null) {
    updates.unit_cost = Number(patch.unitCost);
    if (patch.qty != null) updates.total_cost = Number(patch.qty) * Number(patch.unitCost);
  }
  const { error } = await _client.from("preparation_items").update(updates).eq("id", itemId);
  return { error };
}

async function dbDeletePreparationItem(itemId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("preparation_items").delete().eq("id", itemId);
  return { error };
}

async function dbInsertTechSheet(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { items = [], ...header } = draft;
  // Resolve operation_id: aceita id (uuid) direto ou slug
  let operationId = header.operationId;
  const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  if (!operationId && header.op) {
    if (isUuid(header.op)) {
      operationId = header.op;
    } else {
      const { data: op } = await _client.from("operations")
        .select("id").eq("tenant_id", tenantId).eq("slug", header.op).maybeSingle();
      operationId = op?.id;
    }
  }
  if (!operationId) return { data: null, error: new Error(`Operação "${header.op}" não encontrada`) };

  const { data: row, error } = await _client.from("tech_sheets").insert({
    tenant_id:    tenantId,
    operation_id: operationId,
    code:         header.code || null,
    name:         header.name,
    sale_price:   Number(header.price) || 0,
    yield_qty:    Number(header.yieldQty) || 1,
    yield_unit:   header.yieldUnit || "un",
    notes:        header.cat ? `cat:${header.cat}` : header.notes,
    instructions: header.instructions || null,
  }).select().single();
  if (error) return { data: null, error };

  const itemRows = items.map((it, i) => {
    // Mock format: [name, "X kg", cost]
    const [name, qtyText, lineCost] = Array.isArray(it) ? it : [it.name, it.qtyText, it.cost];
    const m = String(qtyText || "").match(/([\d,.]+)\s*(.*)/);
    const qty  = m ? parseFloat(m[1].replace(",", ".")) || 0 : 0;
    const unit = m ? (m[2] || "un").trim() : "un";
    const totalCost = Number(lineCost) || 0;
    const unitCost = qty > 0 ? totalCost / qty : 0;
    return {
      tech_sheet_id: row.id,
      stock_item_id: it.stock_item_id || null,
      display_name:  name,
      qty,
      unit,
      unit_cost:     unitCost,
      sort_order:    i,
    };
  });
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("tech_sheet_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }
  return { data: row, error: null };
}

async function dbUpdateTechSheet(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.name      !== undefined) update.name = patch.name;
  if (patch.price     !== undefined) update.sale_price = Number(patch.price) || 0;
  if (patch.yieldQty  !== undefined) update.yield_qty = Number(patch.yieldQty) || 1;
  if (patch.yieldUnit !== undefined) update.yield_unit = patch.yieldUnit;
  if (patch.notes     !== undefined) update.notes = patch.notes;
  if (patch.instructions !== undefined) update.instructions = patch.instructions || null;
  // Categoria mora em `notes` no formato `cat:<uuid>` (a tabela não tem coluna
  // própria) — mesma convenção do insert. Vem depois de `notes` de propósito:
  // quando os dois chegam juntos, a categoria manda, como no dbInsertTechSheet.
  if (patch.cat) update.notes = `cat:${patch.cat}`;
  if (patch.op !== undefined) {
    // Precisa do tenant para resolver slug; com UUID (caso normal) nem consulta.
    let tenantId = null;
    const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    if (!isUuid(patch.op)) {
      const { data: row } = await _client.from("tech_sheets").select("tenant_id").eq("id", id).maybeSingle();
      tenantId = row?.tenant_id || null;
    }
    const opId = await _resolveOperationId(tenantId, patch.op);
    if (opId) update.operation_id = opId;
  }
  const { data, error } = await _client.from("tech_sheets").update(update).eq("id", id).select().single();
  return { data, error };
}

async function dbDeleteTechSheet(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("tech_sheets").update({ is_active: false }).eq("id", id);
  return { error };
}

async function dbInsertTechSheetItem(techSheetId, item, sortOrder = 0) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const [name, qtyText, cost] = Array.isArray(item) ? item : [item.name, item.qtyText, item.cost];
  const m = String(qtyText || "").match(/([\d,.]+)\s*(.*)/);
  const qty = m ? parseFloat(m[1].replace(",", ".")) || 0 : 0;
  const unit = m ? (m[2] || "un").trim() : "un";
  // unitCost explícito vem do modal quando a ficha mede numa unidade diferente da
  // do estoque — derivar de custo/qtd perderia a conversão nas casas decimais.
  const unitCost = item.unitCost != null
    ? Number(item.unitCost) || 0
    : (qty > 0 ? (Number(cost) || 0) / qty : 0);
  const { data, error } = await _client.from("tech_sheet_items").insert({
    tech_sheet_id: techSheetId,
    stock_item_id: item.stock_item_id || item.stockItemId || null,
    source_prep_id: item.source_prep_id || item.sourcePrepId || null,
    display_name:  name,
    qty,
    unit,
    unit_cost:     unitCost,
    sort_order:    sortOrder,
  }).select().single();
  return { data, error };
}

async function dbUpdateTechSheetItem(itemId, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.name         !== undefined) update.display_name = patch.name;
  if (patch.qty          !== undefined) update.qty = Number(patch.qty) || 0;
  if (patch.unit         !== undefined) update.unit = patch.unit;
  if (patch.unitCost     !== undefined) update.unit_cost = Number(patch.unitCost) || 0;
  if (patch.stock_item_id !== undefined) update.stock_item_id = patch.stock_item_id;
  const { data, error } = await _client.from("tech_sheet_items").update(update).eq("id", itemId).select().single();
  return { data, error };
}

async function dbDeleteTechSheetItem(itemId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("tech_sheet_items").delete().eq("id", itemId);
  return { error };
}

// =====================================================================
// INVENTORIES · sessões de inventário físico (Fase 11 do schema)
// =====================================================================
function mapInventoryFromDb(row) {
  return {
    id:           row.id,
    name:         row.name || "",
    started_at:   row.started_at,
    finished_at:  row.finished_at,
    responsible:  row.responsible_name || "—",
    role:         row.responsible_role || null,
    status:       row.status,
    categories:   row.scope_categories || [],
    score:        Number(row.score) || 0,
    financialImpact: Number(row.financial_impact) || 0,
    items: (row.items || []).map((it) => ({
      stock_item_id: it.stock_item_id,
      name:          it.display_name,
      cat:           it.category_name,
      unit:          it.unit,
      expected:      Number(it.expected_qty) || 0,
      counted:       it.counted_qty != null ? Number(it.counted_qty) : null,
      cost:          Number(it.unit_cost) || 0,
    })),
  };
}

// `last`: só o último finalizado (card de precisão do Dashboard).
async function dbListInventories(tenantId, { last = false } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("inventory_sessions")
    .select(`
      id, name, started_at, finished_at, status, score, financial_impact,
      scope_categories, responsible_name, responsible_role,
      items:inventory_session_items(stock_item_id, display_name, category_name, unit, expected_qty, counted_qty, unit_cost)
    `)
    .eq("tenant_id", tenantId);
  if (last) q = q.eq("status", "finalized").order("finished_at", { ascending: false, nullsFirst: false }).limit(1);
  const { data, error } = await q.order("started_at", { ascending: false });
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapInventoryFromDb), source: "db", error: null };
}

// Só a data e a precisão do último inventário finalizado (card "Estoque hoje").
async function dbLastInventory(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: null };
  const { data, error } = await _client.from("inventory_sessions")
    .select("finished_at, score")
    .eq("tenant_id", tenantId)
    .not("finished_at", "is", null)
    .order("finished_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return { data: null, error: error || null };
  return { data: { at: data.finished_at, score: data.score != null ? Number(data.score) : null }, error: null };
}

async function dbInsertInventory(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { items = [], ...header } = draft;
  const { data: row, error } = await _client.from("inventory_sessions").insert({
    tenant_id:        tenantId,
    name:             header.name || null,
    started_at:       header.started_at || new Date().toISOString(),
    finished_at:      header.finished_at || null,
    status:           header.status || "in_progress",
    score:            header.score ?? null,
    financial_impact: header.financialImpact ?? null,
    scope_categories: header.categories || [],
    responsible_name: header.responsible || "—",
    responsible_role: header.role || null,
  }).select().single();
  if (error) return { data: null, error };

  const itemRows = items.map((it) => ({
    inventory_session_id: row.id,
    stock_item_id:        it.stock_item_id || null,
    display_name:         it.name,
    category_name:        it.cat || null,
    unit:                 it.unit,
    expected_qty:         Number(it.expected) || 0,
    counted_qty:          it.counted != null ? Number(it.counted) : null,
    unit_cost:            Number(it.cost) || 0,
  }));
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("inventory_session_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }

  // Quando o inventário é finalizado, gera movimentos `adjust` p/ cada item contado
  // cujo valor diverge do esperado. O trigger app.tg_apply_stock_movement atualiza
  // stock_items.current_qty automaticamente.
  if (header.status === "finalized") {
    const adjustments = items
      .filter((it) => it.stock_item_id && it.counted != null)
      .map((it) => ({
        stock_item_id: it.stock_item_id,
        delta: Number(it.counted) - Number(it.expected || 0),
        cost: Number(it.cost) || 0,
      }))
      .filter((a) => a.delta !== 0);

    for (const a of adjustments) {
      const payload = {
        tenant_id: tenantId,
        stock_item_id: a.stock_item_id,
        kind: "adjust",
        qty: a.delta, // sinal preservado (negativo = falta, positivo = sobra)
        notes: `inventory:${row.id}`,
        reference_type: "closing_count",
        reference_id: row.id,
      };
      if (a.cost > 0) payload.unit_cost = a.cost;
      const { error: mErr } = await _client.from("stock_movements").insert(payload);
      if (mErr) {
        return { data: row, error: new Error(`Movimento de ajuste falhou para item ${a.stock_item_id}: ${mErr.message}`) };
      }
    }
  }

  return { data: row, error: null };
}

// Atualiza uma sessão de inventário existente (usado pelo botão "Continuar").
// Substitui os items por completo (delete + insert) e, se status='finalized',
// gera os mesmos ajustes de estoque que o insert.
async function dbUpdateInventory(tenantId, sessionId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { items = [], ...header } = draft;

  const { data: row, error } = await _client.from("inventory_sessions").update({
    name:             header.name || null,
    finished_at:      header.finished_at || null,
    status:           header.status || "in_progress",
    score:            header.score ?? null,
    financial_impact: header.financialImpact ?? null,
    scope_categories: header.categories || [],
    responsible_name: header.responsible || "—",
    responsible_role: header.role || null,
  }).eq("id", sessionId).eq("tenant_id", tenantId).select().single();
  if (error) return { data: null, error };

  const { error: delErr } = await _client.from("inventory_session_items")
    .delete().eq("inventory_session_id", sessionId);
  if (delErr) return { data: row, error: delErr };

  const itemRows = items.map((it) => ({
    inventory_session_id: sessionId,
    stock_item_id:        it.stock_item_id || null,
    display_name:         it.name,
    category_name:        it.cat || null,
    unit:                 it.unit,
    expected_qty:         Number(it.expected) || 0,
    counted_qty:          it.counted != null ? Number(it.counted) : null,
    unit_cost:            Number(it.cost) || 0,
  }));
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("inventory_session_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }

  if (header.status === "finalized") {
    const adjustments = items
      .filter((it) => it.stock_item_id && it.counted != null)
      .map((it) => ({
        stock_item_id: it.stock_item_id,
        delta: Number(it.counted) - Number(it.expected || 0),
        cost: Number(it.cost) || 0,
      }))
      .filter((a) => a.delta !== 0);

    for (const a of adjustments) {
      const payload = {
        tenant_id: tenantId,
        stock_item_id: a.stock_item_id,
        kind: "adjust",
        qty: a.delta,
        notes: `inventory:${sessionId}`,
        reference_type: "closing_count",
        reference_id: sessionId,
      };
      if (a.cost > 0) payload.unit_cost = a.cost;
      const { error: mErr } = await _client.from("stock_movements").insert(payload);
      if (mErr) {
        return { data: row, error: new Error(`Movimento de ajuste falhou para item ${a.stock_item_id}: ${mErr.message}`) };
      }
    }
  }

  return { data: row, error: null };
}

// Remove uma sessão de inventário · os itens são apagados em cascata (FK ON DELETE
// CASCADE). Os stock_movements de ajuste (de inventários finalizados) NÃO são FK e
// permanecem como histórico — deletar o registro não reverte o estoque.
async function dbDeleteInventory(tenantId, sessionId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("inventory_sessions")
    .delete().eq("id", sessionId).eq("tenant_id", tenantId);
  return { error };
}

// =====================================================================
// MEMBERS · multi-user management (Fase 12)
// =====================================================================
function mapMemberFromDb(row) {
  const ROLE_LABELS = {
    owner: "Super Admin", manager: "Gestor de marca", kitchen: "Operador cozinha",
    stock: "Estoquista", accountant: "Contador", viewer: "Visualização"
  };
  return {
    userId: row.user_id, email: row.email, name: row.full_name || row.email,
    role: ROLE_LABELS[row.role] || row.role, dbRole: row.role,
    ops: row.ops || [],
    modules: Array.isArray(row.modules) ? row.modules : null,
    agentAccess: row.agent_access || "read",
    joinedAt: row.joined_at,
  };
}

async function dbListMembers(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  // Usa RPC SECURITY DEFINER em vez da view tenant_member_profiles — a view
  // (security_invoker=true após auditoria 2026-05-27) não consegue ler auth.users
  // com permissões de `authenticated`. A RPC valida membership internamente.
  const { data, error } = await _client.rpc("list_tenant_members", { p_tenant: tenantId });
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapMemberFromDb), source: "db", error: null };
}

async function dbInviteMember(tenantId, { email, password, role, ops, modules, name, agentAccess }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const url = window.SK_CONFIG?.supabaseUrl + "/functions/v1/invite-member";
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + session.access_token,
      },
      body: JSON.stringify({ tenantId, email, password, role, ops, modules, name, agentAccess }),
    });
    const rawBody = await res.text();
    let json = null;
    try { json = rawBody ? JSON.parse(rawBody) : null; } catch (_) { /* non-JSON */ }
    if (!res.ok) {
      const detail = json?.error || rawBody || res.statusText || "sem mensagem";
      return { data: null, error: new Error(`[${res.status}] ${detail}`) };
    }
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// =====================================================================
// Agentes de IA · chaves de API (edge function `agent-keys`; MCP em `mcp`)
// =====================================================================

// Níveis de acesso por módulo (validados em `agent-keys`, aplicados em `mcp`).
const AGENT_MODULES = [
  { id: "stock",   label: "Estoque",     levels: ["read", "entries", "write"] },
  { id: "revenue", label: "Faturamento", levels: ["read", "write"] },
  { id: "finance", label: "Financeiro",  levels: ["read", "write"] },
  { id: "boletos", label: "Boletos",     levels: ["read", "write"] },
];
const AGENT_LEVEL_LABELS = { read: "Só consulta", entries: "Consulta + entradas", write: "Acesso completo" };
const agentAccessLabel = (k) => k.user_id ? "Igual ao login" : (k.modules || []).map((id) =>
  `${AGENT_MODULES.find((m) => m.id === id)?.label || id} (${(AGENT_LEVEL_LABELS[k.access?.[id]] || AGENT_LEVEL_LABELS.read).toLowerCase()})`).join(", ");
const agentMcpUrl = () => `${window.SK_CONFIG?.supabaseUrl || ""}/functions/v1/mcp`;

async function dbListAgentKeys(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("agent_api_keys")
    .select("id, name, key_prefix, user_id, modules, access, created_at, last_used_at, revoked_at")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false });
  return { data: data || [], error };
}

// Nível do agente pessoal (tenant_members.agent_access), definido em Configurações > Usuários.
const AGENT_USER_LEVELS = [{ id: "read", label: "Só leitura" }, { id: "write", label: "Total" }];

// Chave pessoal ativa do login atual (data null = não conectado) e o nível liberado para ele.
async function dbGetMyAgentKey(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: null };
  const { data: { session } } = await _client.auth.getSession();
  if (!session) return { data: null, error: null };
  const [key, member] = await Promise.all([
    _client.from("agent_api_keys").select("id, name, key_prefix, created_at, last_used_at")
      .eq("tenant_id", tenantId).eq("user_id", session.user.id).is("revoked_at", null).maybeSingle(),
    _client.from("tenant_members").select("agent_access")
      .eq("tenant_id", tenantId).eq("user_id", session.user.id).maybeSingle(),
  ]);
  return { data: key.data, access: member.data?.agent_access || "read", error: key.error || member.error };
}
// Devolve { key, record }: a chave em texto só existe nesta resposta. A anterior é revogada.
const dbConnectMyAgent = (tenantId) => _callAgentKeys({ action: "connect", tenantId });
const dbDisconnectMyAgent = (tenantId) => _callAgentKeys({ action: "disconnect", tenantId });

async function _callAgentKeys(body) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/agent-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: new Error(json?.error || `[${res.status}] ${res.statusText}`) };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// Devolve { key, record } — a chave em texto só existe nesta resposta.
async function dbCreateAgentKey(tenantId, { name, access }) {
  return _callAgentKeys({ action: "create", tenantId, name, access });
}

async function dbRevokeAgentKey(tenantId, keyId) {
  return _callAgentKeys({ action: "revoke", tenantId, keyId });
}

// Update único de membro (role/ops/modules em tenant_members + full_name em profiles).
// Roteia pelo edge function `update-member` (service_role) — bypassa RLS de profiles
// e evita roundtrips separados que silenciavam por policy.
async function dbUpdateMember(tenantId, userId, patch) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { error: new Error("Não autenticado") };
    const url = window.SK_CONFIG?.supabaseUrl + "/functions/v1/update-member";
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + session.access_token,
      },
      body: JSON.stringify({ tenantId, userId, ...patch }),
    });
    const raw = await res.text();
    let json = null; try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* non-json */ }
    if (!res.ok) {
      const detail = json?.error || raw || res.statusText || "sem mensagem";
      return { error: new Error(`[${res.status}] ${detail}`) };
    }
    return { error: null, data: json };
  } catch (e) {
    return { error: e };
  }
}

// ---- Agilizone (integração) · edge function agilizone-admin ----
async function _agilizoneAdmin(payload) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const url = window.SK_CONFIG?.supabaseUrl + "/functions/v1/agilizone-admin";
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    let json = null; try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* non-json */ }
    if (!res.ok) return { data: null, error: new Error(`[${res.status}] ${json?.error || raw || res.statusText}`) };
    return { data: json, error: null };
  } catch (e) { return { data: null, error: e }; }
}
async function dbAgilizoneListAccounts(tenantId) { return _agilizoneAdmin({ tenantId, action: "list-accounts" }); }
async function dbAgilizoneSaveAccount(tenantId, acc) { return _agilizoneAdmin({ tenantId, action: "save-account", ...acc }); }
async function dbAgilizoneToggleAccount(tenantId, id, isActive) { return _agilizoneAdmin({ tenantId, action: "toggle-account", id, isActive }); }
async function dbAgilizoneListBrandMap(tenantId, accountId) { return _agilizoneAdmin({ tenantId, action: "list-brand-map", accountId }); }
async function dbAgilizoneDiscoverBrands(tenantId, accountId) { return _agilizoneAdmin({ tenantId, action: "discover-brands", accountId }); }
async function dbAgilizoneSaveBrandMap(tenantId, accountId, mappings) { return _agilizoneAdmin({ tenantId, action: "save-brand-map", accountId, mappings }); }
async function dbAgilizoneSync(tenantId, accountId, lookbackDays) { return _agilizoneAdmin({ tenantId, action: "sync", accountId, lookbackDays }); }

// Integração ativa? = tenant tem ao menos 1 marca atrelada. agilizone_brand_map é
// legível por membro via RLS (agilizone_accounts é service_role-only, não dá p/ ler
// no cliente). Em erro, assume ativa (não esconde o módulo por falha transitória).
async function dbAgilizoneIntegrationActive(tenantId) {
  if (!isDbOnline() || !_client) return { active: false, error: null };
  const { count, error } = await _client.from("agilizone_brand_map")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId);
  if (error) return { active: true, error };
  return { active: (count || 0) > 0, error: null };
}

// ---- Foody Delivery (integração) · edge function foody-admin ----
async function _foodyAdmin(payload) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const url = window.SK_CONFIG?.supabaseUrl + "/functions/v1/foody-admin";
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    let json = null; try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* non-json */ }
    if (!res.ok) return { data: null, error: new Error(`[${res.status}] ${json?.error || raw || res.statusText}`) };
    return { data: json, error: null };
  } catch (e) { return { data: null, error: e }; }
}
async function dbFoodyListAccounts(tenantId) { return _foodyAdmin({ tenantId, action: "list-accounts" }); }
async function dbFoodySaveAccount(tenantId, acc) { return _foodyAdmin({ tenantId, action: "save-account", ...acc }); }
async function dbFoodyToggleAccount(tenantId, id, isActive) { return _foodyAdmin({ tenantId, action: "toggle-account", id, isActive }); }
async function dbFoodyListPointMap(tenantId, accountId) { return _foodyAdmin({ tenantId, action: "list-point-map", accountId }); }
async function dbFoodyDiscoverPoints(tenantId, accountId) { return _foodyAdmin({ tenantId, action: "discover-points", accountId }); }
async function dbFoodySavePointMap(tenantId, accountId, mappings) { return _foodyAdmin({ tenantId, action: "save-point-map", accountId, mappings }); }
async function dbFoodySync(tenantId, accountId, lookbackDays) { return _foodyAdmin({ tenantId, action: "sync", accountId, lookbackDays }); }

// Logística ativa? = tenant tem marca (Agilizone) OU ponto de coleta (Foody)
// atrelado. Os dois maps são legíveis por membro via RLS. Em erro, assume
// ativa (não esconde o módulo por falha transitória).
async function dbLogisticsIntegrationActive(tenantId) {
  if (!isDbOnline() || !_client) return { active: false, error: null };
  const [agz, foody] = await Promise.all([
    _client.from("agilizone_brand_map").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId),
    _client.from("foody_point_map").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId),
  ]);
  if (agz.error && foody.error) return { active: true, error: agz.error };
  return { active: ((agz.count || 0) + (foody.count || 0)) > 0, error: null };
}

// Garante sessão válida antes de um RPC autenticado (renova token expirado).
// Sem isto, um token lapsado faz a chamada cair como `anon` → "permission denied".
async function _ensureSession() {
  if (!_client) return null;
  const { data: { session } } = await _client.auth.getSession();
  return session || null;
}

// Tempos de Delivery · métricas agregadas (RPC agilizone_delivery_metrics)
async function dbDeliveryMetrics(tenantId, from, to) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_delivery_metrics", { p_tenant: tenantId, p_from: from, p_to: to });
  if (error) return { data: null, error };
  return { data, error: null };
}

// Tempos de Delivery · arrecadação de taxas (RPC agilizone_delivery_fees)
async function dbDeliveryFees(tenantId, from, to) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_delivery_fees", { p_tenant: tenantId, p_from: from, p_to: to });
  if (error) return { data: null, error };
  return { data, error: null };
}

// Cardápio · vendas por item (RPC agilizone_menu_sales)
async function dbMenuSales(tenantId, from, to, operationId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_menu_sales",
    { p_tenant: tenantId, p_from: from, p_to: to, p_operation: operationId || null });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

// Cardápio · adicionais/complementos com attach rate (RPC agilizone_menu_addons)
async function dbMenuAddons(tenantId, from, to, operationId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_menu_addons",
    { p_tenant: tenantId, p_from: from, p_to: to, p_operation: operationId || null });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

// Cardápio · cesta / itens vendidos juntos (RPC agilizone_menu_baskets)
async function dbMenuBaskets(tenantId, from, to, operationId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_menu_baskets",
    { p_tenant: tenantId, p_from: from, p_to: to, p_operation: operationId || null });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

// Cardápio · insights por item (RPC agilizone_menu_item_insights)
async function dbMenuItemInsights(tenantId, from, to, operationId, names) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_menu_item_insights", {
    p_tenant: tenantId, p_from: from, p_to: to, p_operation: operationId || null, p_names: names,
  });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

// Bairros/Raios · estatísticas por bairro (RPC agilizone_neighborhood_stats)
async function dbNeighborhoodStats(tenantId, from, to, operationId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_neighborhood_stats",
    { p_tenant: tenantId, p_from: from, p_to: to, p_operation: operationId || null });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

// Bairros/Raios · estatísticas por raio de distância (RPC agilizone_radius_stats)
async function dbRadiusStats(tenantId, from, to, operationId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_radius_stats",
    { p_tenant: tenantId, p_from: from, p_to: to, p_operation: operationId || null });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

// Tempos de Delivery · série temporal + piores itens (RPC agilizone_delivery_timeseries)
async function dbDeliveryTimeseries(tenantId, from, to, operationId, shiftStart, shiftEnd) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!(await _ensureSession())) return { data: null, error: new Error("Sessão expirada — recarregue a página") };
  const { data, error } = await _client.rpc("agilizone_delivery_timeseries", {
    p_tenant: tenantId, p_from: from, p_to: to,
    p_operation: operationId || null,
    p_shift_start: shiftStart || null, p_shift_end: shiftEnd || null,
  });
  if (error) return { data: null, error };
  return { data, error: null };
}

// ---------- Turnos de delivery (faixas de horário, nível tenant) ----------
async function dbListDeliveryShifts(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: null };
  const { data, error } = await _client.from("delivery_shifts")
    .select("id, name, start_time, end_time, sort_order, is_active")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("sort_order", { ascending: true })
    .order("start_time", { ascending: true });
  if (error) return { data: null, error };
  return { data: data || [], error: null };
}

async function dbInsertDeliveryShift(tenantId, { name, startTime, endTime, sortOrder }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("delivery_shifts").insert({
    tenant_id:  tenantId,
    name:       String(name || "").trim(),
    start_time: startTime,
    end_time:   endTime,
    sort_order: sortOrder ?? 0,
  }).select().single();
  return { data, error };
}

async function dbUpdateDeliveryShift(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.name !== undefined)      update.name = String(patch.name).trim();
  if (patch.startTime !== undefined) update.start_time = patch.startTime;
  if (patch.endTime !== undefined)   update.end_time = patch.endTime;
  if (patch.sortOrder !== undefined) update.sort_order = patch.sortOrder;
  const { data, error } = await _client.from("delivery_shifts").update(update).eq("id", id).select().single();
  return { data, error };
}

async function dbDeleteDeliveryShift(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("delivery_shifts").delete().eq("id", id);
  return { error };
}

// Wrappers de compat — chamam dbUpdateMember por baixo
async function dbUpdateMemberProfile(userId, { name }, tenantId) {
  return dbUpdateMember(tenantId, userId, { name });
}
async function dbUpdateMemberRole(userId, tenantId, { role, ops, modules }) {
  return dbUpdateMember(tenantId, userId, { role, ops, modules });
}

// Só o dono, e nunca ele mesmo. Tira o acesso à unidade; login e histórico ficam.
async function dbRemoveMember(userId, tenantId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("member_remove", { p_tenant: tenantId, p_user: userId });
  return { error };
}

// =====================================================================
// FINANCE/DRE · categories, subcategories, entries, closing checklist (Fase 12)
// =====================================================================
function financePeriodRange(period) {
  const [y, m] = String(period || "").split("-").map((n) => parseInt(n, 10));
  if (!y || !m) return null;
  const mm = String(m).padStart(2, "0");
  const start = `${y}-${mm}-01`;
  const endDay = new Date(y, m, 0).getDate();
  const end = `${y}-${mm}-${String(endDay).padStart(2, "0")}`;
  return { start, end };
}

function mapFinanceEntryFromDb(row) {
  const comp = row.competence_date;
  const paid = row.payment_date ?? row.paid_date;
  return {
    id: row.code || row.id,
    cat: row.subcategory_id || row.category_id,
    desc: row.description,
    value: Number(row.value ?? row.amount) || 0,
    comp: comp ? String(comp).slice(0, 10) : null,
    paid: paid ? String(paid).slice(0, 10) : null,
    status: row.status,
    auto: row.auto_source || row.auto || undefined,
    checklistItemId: row.checklist_item_id || null,
    counterpartyId: row.counterparty_id || null,
  };
}

function mapClosingChecklistFromDb(row) {
  // Templates de checklist: o STATUS é derivado no cliente por competência,
  // não vindo da view (que conta todas as entries de qualquer mês).
  return {
    id:         row.id,
    // Front usa `cat` como id da SUBCATEGORIA DRE (cor/nome na linha).
    // Cai pro category_id se a subcategoria não estiver associada.
    cat:        row.subcategory_id || row.category_id || null,
    categoryId: row.category_id || null,
    label:      row.label,
    recurrence: row.recurrence || "monthly",
    due:        row.due_day ?? null,
    owner:      row.owner_role || "",
    status:     "pending",   // recomputado em Finance com base nos entries do período
    expected:   Number(row.expected_amount) || 0,
    actual:     null,         // idem
    entryIds:   [],           // idem
    required:   row.is_required ?? true,
    source:     row.source || "",
    formula:    row.formula || "",
    // Mês a partir do qual o item passa a aparecer no checklist (YYYY-MM).
    // Derivado de created_at — itens criados em maio não retroagem pra abril.
    startPeriod: row.created_at ? window.spMonth(row.created_at) : null,
  };
}

// Snapshots de valor de estoque (alimentado pelo cron diário)
async function dbGetStockValueSnapshots(tenantId, period) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("stock_value_snapshots")
    .select("period, kind, total_value, items_count, snapshot_at")
    .eq("tenant_id", tenantId)
    .eq("period", period);
  if (error) return { data: null, source: "mock", error };
  const result = { initial: 0, final: 0, initialAt: null, finalAt: null };
  (data || []).forEach((s) => {
    result[s.kind] = Number(s.total_value) || 0;
    result[`${s.kind}At`] = s.snapshot_at;
  });
  return { data: result, source: "db", error: null };
}

async function dbListDreCategories(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client
    .from("dre_categories")
    .select("*, group:dre_groups(slug, label, sign, is_subtotal)")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  // Mapeia "kind" a partir do slug do grupo para o front (que espera c.kind)
  // Front conhece: revenue, deduction, cogs, expense, financial
  const SLUG_TO_KIND = {
    revenue: "revenue",
    deductions: "deduction",
    cmv: "cogs",
    fixed_expenses: "expense",
    personnel: "expense",
    operational: "expense",
    logistics: "expense",
    financial: "financial",
    owner: "expense",
  };
  const mapped = (data || []).map((c) => ({
    ...c,
    kind: SLUG_TO_KIND[c.group?.slug] || "expense",
    groupSlug: c.group?.slug,
    sign: c.group?.sign,
    isSubtotal: c.group?.is_subtotal,
    order: c.sort_order ?? 99, // front usa c.order
  }));
  return { data: mapped, source: "db", error: null };
}

async function dbListDreSubcategories(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client
    .from("dre_subcategories")
    .select("*, category:dre_categories(id, name, color, group_id)")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  // Mapeia "category" para apontar para o id (front usa sub.category como id da categoria pai)
  const mapped = (data || []).map((s) => ({
    ...s,
    category: s.category_id,
    categoryName: s.category?.name,
    order: s.sort_order ?? 99,
    label: s.name,
  }));
  return { data: mapped, source: "db", error: null };
}

// Lançamentos com `column` (competence_date ou payment_date) entre `start` e `end`
// (YYYY-MM-DD, inclusivos). Em páginas: com a ordem DESC, o corte de 1000 linhas do
// PostgREST sumia com os lançamentos mais antigos da janela.
async function _listFinanceEntriesBetween(tenantId, start, end, column = "competence_date") {
  const { data: rows, error } = await _fetchAllRows((opts) => _client
    .from("finance_entries")
    .select("*, subcategory:dre_subcategories(id, name, category_id)", opts)
    .eq("tenant_id", tenantId)
    .gte(column, start)
    .lte(column, end)
    .order(column, { ascending: false })
    .order("id", { ascending: true }));
  if (error) return { data: null, source: "mock", error };
  return { data: rows.map(mapFinanceEntryFromDb), source: "db", error: null };
}

async function dbListFinanceEntries(tenantId, period) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const range = financePeriodRange(period);
  if (!range) return { data: [], source: "db", error: null };
  return _listFinanceEntriesBetween(tenantId, range.start, range.end);
}

// Lançamentos PAGOS no período (payment_date), de qualquer competência — visão de caixa
// da lista de Lançamentos (conferir extrato/fatura do mês). DRE e checklist seguem por
// competência; sem esta visão, o que foi pago em out. com competência set. "sumia" de out.
async function dbListFinanceEntriesByPayment(tenantId, period) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const range = financePeriodRange(period);
  if (!range) return { data: [], source: "db", error: null };
  return _listFinanceEntriesBetween(tenantId, range.start, range.end, "payment_date");
}

// Lançamentos numa faixa de competências [startPeriod .. endPeriod] (YYYY-MM).
// Usado pela conciliação p/ trazer candidatos de meses anteriores (boleto pago num
// mês com competência em mês anterior).
async function dbListFinanceEntriesRange(tenantId, startPeriod, endPeriod) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const startRange = financePeriodRange(startPeriod);
  const endRange = financePeriodRange(endPeriod);
  if (!startRange || !endRange) return { data: [], source: "db", error: null };
  return _listFinanceEntriesBetween(tenantId, startRange.start, endRange.end);
}

// Ids de lançamentos já vinculados (conciliação confirmada) — pra não oferecer
// como candidato algo que já foi conciliado em outro mês.
async function dbListReconciledEntryIds(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("reconciliation_links")
    .select("finance_entry_id").eq("tenant_id", tenantId).eq("state", "confirmed");
  if (error) return { data: [], error };
  return { data: (data || []).map((r) => r.finance_entry_id), error: null };
}

async function dbInsertFinanceEntry(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("finance_entries").insert({
    tenant_id:         tenantId,
    subcategory_id:    draft.cat,
    description:       draft.desc || "",
    value:             Number(draft.value) || 0,
    competence_date:   draft.comp,
    payment_date:      draft.paid || null,
    status:            draft.status || "pending",
    notes:             draft.notes || null,
    checklist_item_id: draft.checklistItemId || null,
    counterparty_id:   draft.counterpartyId || null,
  }).select().single();
  return { data, error };
}

async function dbUpdateFinanceEntry(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.desc !== undefined) update.description = patch.desc;
  if (patch.value !== undefined) update.value = Number(patch.value);
  if (patch.comp !== undefined) update.competence_date = patch.comp;
  // Data de pagamento apagada no form chega como "" — o banco recusa "" como date
  // (o insert já gravava null), e a edição falhava.
  if (patch.paid !== undefined) update.payment_date = patch.paid || null;
  if (patch.status !== undefined) update.status = patch.status;
  // `cat` no front é o subcategory_id — o update precisa mapeá-lo (o insert já fazia),
  // senão trocar a subcategoria não persiste.
  if (patch.cat !== undefined && patch.cat) update.subcategory_id = patch.cat;
  if (patch.counterpartyId !== undefined) update.counterparty_id = patch.counterpartyId || null;
  // Vincular um lançamento já existente a um item do checklist (preenche o item
  // sem criar outro lançamento — evita a despesa em dobro na DRE).
  if (patch.checklistItemId !== undefined) update.checklist_item_id = patch.checklistItemId || null;
  const { data, error } = await _client
    .from("finance_entries")
    .update(update)
    .eq("id", id)
    .select()
    .single();
  return { data, error };
}

async function dbDeleteFinanceEntry(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("finance_entries").delete().eq("id", id);
  return { error };
}

// =====================================================================
// CONCILIAÇÃO BANCÁRIA · contas, transações, vínculos, memória, aliases
// (camada sobre finance_entries; ver migration bank_reconciliation)
// =====================================================================
function mapBankTxFromDb(row) {
  return {
    id:           row.id,
    accountId:    row.account_id,
    externalId:   row.external_id,
    idemHash:     row.idempotency_hash,
    date:         row.transaction_date ? String(row.transaction_date).slice(0, 10) : null,
    settledDate:  row.settled_date ? String(row.settled_date).slice(0, 10) : null,
    amount:       Number(row.amount) || 0,
    direction:    row.direction,                 // 'debit' | 'credit'
    rawDesc:      row.raw_description || "",
    nameNorm:     row.counterparty_name_norm || null,
    document:     row.counterparty_document || null,
    identifiers:  row.identifiers || {},
    bankStatus:   row.bank_status,
    state:        row.state,                      // unidentified|suggested|reconciled|created|ignored
    links:        (row.reconciliation_links || []).map((l) => ({
      id: l.id, financeEntryId: l.finance_entry_id, state: l.state,
      score: l.score != null ? Number(l.score) : null, method: l.match_method,
      relationType: l.relation_type,
    })),
  };
}

async function dbListBankAccounts(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("bank_accounts")
    .select("id, provider, external_id, label, is_active, last_synced_at")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true });
  return { data, source: error ? "mock" : "db", error };
}

async function dbUpsertBankAccount(tenantId, acc) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("bank_accounts").upsert({
    tenant_id:   tenantId,
    provider:    acc.provider || "manual",
    external_id: acc.externalId || null,
    label:       acc.label,
    is_active:   acc.isActive ?? true,
  }, { onConflict: "tenant_id,provider,external_id" }).select().single();
  return { data, error };
}

// Bulk upsert idempotente por idempotency_hash (re-import nunca duplica).
async function dbUpsertBankTransactions(tenantId, accountId, txs) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  if (!txs?.length) return { data: [], error: null };
  const rows = txs.map((t) => ({
    tenant_id:              tenantId,
    account_id:             accountId,
    external_id:            t.externalId || null,
    idempotency_hash:       t.idemHash,
    transaction_date:       t.date,
    settled_date:           t.settledDate || null,
    amount:                 Number(t.amount) || 0,
    direction:              t.direction,
    raw_description:        t.rawDesc || "",
    counterparty_name_norm: t.nameNorm || null,
    counterparty_document:  t.document || null,
    identifiers:            t.identifiers || {},
    bank_status:            t.bankStatus || "settled",
    // Estado inicial: a página pode forçar (ex.: memória "ignorar"); senão, entradas
    // (créditos) nascem ignoradas (faturamento não vem por aqui) e saídas, pendentes.
    state:                  t.state || (t.direction === "credit" ? "ignored" : "unidentified"),
  }));
  // ignoreDuplicates: mantém o estado/conciliação de transações já existentes
  // (não reseta state em re-import); só insere as novas.
  const { data, error } = await _client.from("bank_transactions")
    .upsert(rows, { onConflict: "tenant_id,idempotency_hash", ignoreDuplicates: true })
    .select();
  return { data, error };
}

async function dbListBankTransactions(tenantId, { period, accountId } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("bank_transactions")
    .select("*, reconciliation_links(id, finance_entry_id, state, score, match_method, relation_type)")
    .eq("tenant_id", tenantId)
    .order("transaction_date", { ascending: false });
  if (accountId) q = q.eq("account_id", accountId);
  if (period) {
    const range = financePeriodRange(period);
    if (range) q = q.gte("transaction_date", range.start).lte("transaction_date", range.end);
  }
  const { data, error } = await q;
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapBankTxFromDb), source: "db", error: null };
}

async function dbUpdateBankTransactionState(id, state) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("bank_transactions").update({ state }).eq("id", id);
  return { error };
}

// Exclui transações por id (links conciliados caem por ON DELETE CASCADE).
// Usado pelo "Limpar conciliações pendentes" — a página passa só os ids pendentes.
async function dbDeleteBankTransactions(ids) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  if (!ids?.length) return { error: null };
  const { error } = await _client.from("bank_transactions").delete().in("id", ids);
  return { error };
}

async function dbInsertReconciliationLink(tenantId, link) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: { user } = {} } = await _client.auth.getUser();
  const { data, error } = await _client.from("reconciliation_links").insert({
    tenant_id:           tenantId,
    bank_transaction_id: link.bankTransactionId,
    finance_entry_id:    link.financeEntryId,
    relation_type:       link.relationType || "one_to_one",
    state:               link.state || "confirmed",
    score:               link.score ?? null,
    match_method:        link.method || "manual",
    author_id:           user?.id || null,
    confirmed_at:        (link.state || "confirmed") === "confirmed" ? new Date().toISOString() : null,
  }).select().single();
  return { data, error };
}

async function dbDeleteReconciliationLinksForTx(bankTransactionId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("reconciliation_links")
    .delete().eq("bank_transaction_id", bankTransactionId);
  return { error };
}

async function dbListReconciliationMemory(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("reconciliation_memory")
    .select("id, signature, action, subcategory_id, counterparty_id, document, name_norm, direction, sample_label, confidence, occurrences")
    .eq("tenant_id", tenantId);
  if (error) return { data: null, source: "mock", error };
  return {
    data: (data || []).map((m) => ({
      id: m.id, signature: m.signature, action: m.action,
      subcategoryId: m.subcategory_id, counterpartyId: m.counterparty_id,
      document: m.document, nameNorm: m.name_norm, direction: m.direction,
      sampleLabel: m.sample_label,
      confidence: Number(m.confidence) || 0.5, occurrences: m.occurrences || 1,
    })),
    source: "db", error: null,
  };
}

// Aprendizado: sobe occurrences/confidence se a assinatura já existe (UNIQUE tenant+signature).
// Guarda os sinais (documento, nome normalizado, direção) e um rótulo legível do gasto.
async function dbUpsertReconciliationMemory(tenantId, mem) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const signals = {
    action:          mem.action,
    subcategory_id:  mem.subcategoryId ?? null,
    counterparty_id: mem.counterpartyId ?? null,
    document:        mem.document ?? null,
    name_norm:       mem.nameNorm ?? null,
    direction:       mem.direction ?? null,
    sample_label:    mem.sampleLabel ?? null,
  };
  const { data: existing } = await _client.from("reconciliation_memory")
    .select("id, occurrences, confidence")
    .eq("tenant_id", tenantId).eq("signature", mem.signature).maybeSingle();
  if (existing) {
    const occurrences = (existing.occurrences || 1) + 1;
    const confidence = Math.min(0.99, (Number(existing.confidence) || 0.5) + 0.1);
    const { data, error } = await _client.from("reconciliation_memory").update({
      ...signals, confidence, occurrences,
      last_applied_at: new Date().toISOString().slice(0, 10),
    }).eq("id", existing.id).select().single();
    return { data, error };
  }
  const { data, error } = await _client.from("reconciliation_memory").insert({
    tenant_id: tenantId, signature: mem.signature, ...signals,
    confidence: mem.confidence ?? 0.7,
  }).select().single();
  return { data, error };
}

async function dbListCounterpartyAliases(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("counterparty_aliases")
    .select("id, counterparty_id, alias_text, document")
    .eq("tenant_id", tenantId);
  return { data, source: error ? "mock" : "db", error };
}

async function dbInsertCounterpartyAlias(tenantId, alias) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("counterparty_aliases").upsert({
    tenant_id:       tenantId,
    counterparty_id: alias.counterpartyId,
    alias_text:      alias.aliasText,
    document:        alias.document || null,
  }, { onConflict: "tenant_id,alias_text" }).select().single();
  return { data, error };
}

async function dbListClosingChecklist(tenantId, _period) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  // Lemos da view pra obter actual_amount + derived_status (filled/estimated/pending)
  // calculados a partir de finance_entries linkados via checklist_item_id.
  // `_period` mantido por compat com chamadores; checklist canonical é template
  // recorrente, não por competência.
  const { data, error } = await _client
    .from("v_closing_checklist")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapClosingChecklistFromDb), source: "db", error: null };
}

async function dbUpdateClosingChecklistItem(id, patch) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const update = {};
  if (patch.label !== undefined)      update.label = String(patch.label).trim();
  if (patch.recurrence !== undefined) update.recurrence = patch.recurrence;
  if (patch.due !== undefined)        update.due_day = patch.due == null ? null : Number(patch.due);
  if (patch.owner !== undefined)      update.owner_role = patch.owner || null;
  if (patch.expected !== undefined)   update.expected_amount = Number(patch.expected) || 0;
  if (patch.required !== undefined)   update.is_required = !!patch.required;
  if (patch.source !== undefined)     update.source = patch.source || null;
  if (patch.formula !== undefined)    update.formula = patch.formula || null;
  if (patch.cat !== undefined && patch.cat) {
    // `cat` no front é subcategory_id; armazenamos como subcategory_id e
    // resolvemos o category_id pai (NOT NULL).
    const { data: sub } = await _client.from("dre_subcategories")
      .select("category_id").eq("id", patch.cat).maybeSingle();
    if (!sub?.category_id) return { error: new Error("Subcategoria inválida") };
    update.category_id = sub.category_id;
    update.subcategory_id = patch.cat;
  }
  if (Object.keys(update).length === 0) return { error: null };
  const { error } = await _client.from("closing_checklist_items").update(update).eq("id", id);
  return { error };
}

async function dbInsertClosingChecklistItem(tenantId, draft /*, period */) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  // closing_checklist_items.category_id é NOT NULL (DRE category).
  // Front guarda subcategoria em draft.cat — armazenamos como subcategory_id
  // e resolvemos o category_id pai para satisfazer o NOT NULL.
  let categoryId = null;
  if (draft.cat) {
    const { data: sub } = await _client.from("dre_subcategories")
      .select("category_id").eq("id", draft.cat).maybeSingle();
    categoryId = sub?.category_id || null;
  }
  if (!categoryId) {
    return { data: null, error: new Error("Selecione uma subcategoria válida (categoria DRE não encontrada)") };
  }
  const { data, error } = await _client.from("closing_checklist_items").insert({
    tenant_id:       tenantId,
    category_id:     categoryId,
    subcategory_id:  draft.cat,
    label:           String(draft.label || "").trim(),
    recurrence:      draft.recurrence || "monthly",
    due_day:         draft.due == null ? null : Number(draft.due),
    owner_role:      draft.owner || null,
    expected_amount: Number(draft.expected) || 0,
    is_required:     draft.required ?? true,
    source:          draft.source || null,
    formula:         draft.formula || null,
    sort_order:      draft.sort_order ?? 99,
  }).select().single();
  return { data, error };
}

async function dbDeleteClosingChecklistItem(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("closing_checklist_items").delete().eq("id", id);
  return { error };
}

// =====================================================================
// CLOSING PERIODS · meses formalmente fechados
// =====================================================================

async function dbListClosedPeriods(tenantId, { fromPeriod, toPeriod } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  let q = _client.from("closing_periods")
    .select("id, period, closed_at, closed_by, notes")
    .eq("tenant_id", tenantId)
    .order("period", { ascending: false });
  if (fromPeriod) q = q.gte("period", fromPeriod);
  if (toPeriod)   q = q.lte("period", toPeriod);
  const { data, error } = await q;
  if (error) return { data: null, source: "mock", error };
  return { data: data || [], source: "db", error: null };
}

async function dbClosePeriod(tenantId, period, { notes } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: session } = await _client.auth.getUser();
  const userId = session?.user?.id || null;
  const { data, error } = await _client.from("closing_periods").insert({
    tenant_id: tenantId,
    period,
    closed_by: userId,
    notes: notes || null,
  }).select().single();
  return { data, error };
}

async function dbReopenPeriod(tenantId, period) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("closing_periods")
    .delete()
    .eq("tenant_id", tenantId)
    .eq("period", period);
  return { error };
}

// Mapeia `kind` do front (revenue/deduction/cogs/expense/financial) para o
// slug do dre_groups. `expense` é ambíguo (5 grupos do DRE são despesas) —
// default em "fixed_expenses" pra novas categorias criadas pelo usuário.
const DRE_KIND_TO_GROUP_SLUG = {
  revenue:   "revenue",
  deduction: "deductions",
  cogs:      "cmv",
  expense:   "fixed_expenses",
  financial: "financial",
};

async function dbInsertDreCategory(tenantId, { name, kind, color, sort_order }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const slug = DRE_KIND_TO_GROUP_SLUG[kind] || "fixed_expenses";
  const { data: group, error: gErr } = await _client.from("dre_groups")
    .select("id").eq("tenant_id", tenantId).eq("slug", slug).maybeSingle();
  if (gErr)    return { data: null, error: gErr };
  if (!group)  return { data: null, error: new Error(`Grupo DRE "${slug}" não encontrado pro tenant`) };
  const { data, error } = await _client
    .from("dre_categories")
    .insert({
      tenant_id:  tenantId,
      group_id:   group.id,
      name:       String(name || "").trim(),
      color:      color || null,
      sort_order: sort_order ?? 99,
    })
    .select()
    .single();
  return { data, error };
}

async function dbUpdateDreCategory(id, patch) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const update = {};
  if (patch.name       !== undefined) update.name       = String(patch.name).trim();
  if (patch.color      !== undefined) update.color      = patch.color;
  if (patch.sort_order !== undefined) update.sort_order = Number(patch.sort_order);
  if (Object.keys(update).length === 0) return { error: null };
  const { error } = await _client.from("dre_categories").update(update).eq("id", id);
  return { error };
}

async function dbInsertDreSubcategory(tenantId, { categoryId, name, color, autofeed, sort_order }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const insert = {
    tenant_id:   tenantId,
    category_id: categoryId,
    name:        String(name || "").trim(),
    color:       color || "#8a9098",
  };
  if (autofeed   != null) insert.autofeed   = autofeed;
  if (sort_order != null) insert.sort_order = Number(sort_order);
  const { data, error } = await _client
    .from("dre_subcategories")
    .insert(insert)
    .select()
    .single();
  return { data, error };
}

async function dbUpdateDreSubcategory(id, patch) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const update = {};
  if (patch.name       !== undefined) update.name       = String(patch.name).trim();
  if (patch.color      !== undefined) update.color      = patch.color;
  if (patch.sort_order !== undefined) update.sort_order = Number(patch.sort_order);
  if (Object.keys(update).length === 0) return { error: null };
  const { error } = await _client.from("dre_subcategories").update(update).eq("id", id);
  return { error };
}

async function dbDeleteDreCategory(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("dre_categories").delete().eq("id", id);
  return { error };
}

async function dbDeleteDreSubcategory(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("dre_subcategories").delete().eq("id", id);
  return { error };
}

// Faturamento já somado por dia × operação, no banco (RPC revenue_daily, sob a RLS):
// [{ date: "YYYY-MM-DD", op (slug), operationId, revenue, ordersCount }]. `toDate` opcional.
async function dbRevenueDaily(tenantId, fromDate, toDate = null) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.rpc("revenue_daily", { p_tenant: tenantId, p_from: fromDate, p_to: toDate });
  if (error) return { data: null, source: "mock", error };
  return {
    data: (data || []).map(([date, operationId, slug, revenue, orders]) => ({
      date, operationId, op: slug || operationId, revenue: Number(revenue) || 0, ordersCount: Number(orders) || 0,
    })),
    source: "db", error: null,
  };
}

// Movimentações já somadas no banco (RPC stock_summary, sob a RLS), numa ida só e sem o
// corte de 1000 linhas. `grain`: "day" | "week" | "month" | "all" (dia/semana/mês de SP).
// Cada linha tem o formato de dbListStockMovements e vale por um grupo: `delta` é a soma,
// `unitCost` o custo médio do grupo, `at` a 1ª movimentação. Entradas vêm uma a uma.
// Uso compartilhado: `referenceId` aponta para `splits` ({ [referenceId]: [{ op, pct }] }).
// Para a lista linha a linha (histórico), use dbListStockMovements.
async function dbStockSummary(tenantId, fromIso, toIso, grain = "day") {
  if (!isDbOnline() || !_client) return { data: null, splits: {}, source: "mock", error: null };
  const { data, error } = await _client.rpc("stock_summary", {
    p_tenant: tenantId, p_from: fromIso || null, p_to: toIso || null, p_grain: grain,
  });
  if (error) return { data: null, splits: {}, source: "mock", error };
  const splitKeys = data.splits.map((s) => `split:${JSON.stringify(s)}`);
  const splits = {};
  data.splits.forEach((s, i) => { splits[splitKeys[i]] = s.map((x) => ({ op: x.op, pct: Number(x.pct) || 0 })); });
  const rows = data.rows.map(([it, op, kind, referenceType, sp, at, qty, cost]) => {
    const [itemId, item, unit, composeCmv, categoryId, categoryName] = data.items[it] || [];
    const [operationId, slug, operationName, operationShort, operationColor] = data.ops[op] || [];
    return {
      at: new Date(at).toISOString(), kind, referenceType,
      referenceId: sp != null ? splitKeys[sp] : null,
      delta: qty,
      unitCost: qty ? cost / Math.abs(qty) : 0,
      itemId: itemId || null, item: item || "—", unit: unit || "", composeCmv: composeCmv !== false,
      categoryId: categoryId || null, categoryName: categoryName || null,
      op: slug || "—",
      operationId: operationId || null, operationName: operationName || null,
      operationShort: operationShort || null, operationColor: operationColor || null,
    };
  });
  return { data: rows, splits, source: "db", error: null };
}

// Faturamento diário p/ a projeção por dia da semana e comparativos do mês parcial.
async function dbRevenueMonthly(tenantId, fromDate, toDate) {
  const res = await dbRevenueDaily(tenantId, fromDate, toDate);
  if (!res.data) return res;
  return { ...res, data: res.data.map((r) => ({ date: r.date, month: r.date.slice(0, 7), operationId: r.operationId, revenue: r.revenue })) };
}

// Consumo de verdade: saída que não é produção/transferência da rede (conversão de valor).
const _isConsumption = (mv) => mv.kind === "out" && mv.referenceType !== "production_order" && mv.referenceType !== "supply_transfer";

// Insumos mais consumidos (R$), a partir das linhas de dbStockSummary ou dbListStockMovements.
function topConsumedItems(movements, limit = 10) {
  const agg = {};
  for (const mv of movements || []) {
    if (!_isConsumption(mv)) continue;
    const a = agg[mv.itemId] || (agg[mv.itemId] = { name: mv.item, unit: mv.unit, totalQty: 0, totalCost: 0 });
    const qty = Math.abs(mv.delta);
    a.totalQty += qty;
    a.totalCost += qty * mv.unitCost;
  }
  return Object.values(agg).sort((a, b) => b.totalCost - a.totalCost).slice(0, limit);
}

// Consumo somado por insumo × mês no intervalo · [{ itemId, name, unit, qty, cost, at }].
// `at` é a 1ª baixa do grupo no mês — o card "Consumo do mês" usa isso p/ contar os dias.
async function dbListConsumptionMovements(tenantId, fromDate, toDate) {
  const res = await dbStockSummary(tenantId, fromDate, toDate, "month");
  if (!res.data) return res;
  return {
    data: res.data.filter(_isConsumption).map((mv) => {
      const qty = Math.abs(mv.delta);
      return { itemId: mv.itemId, name: mv.item, unit: mv.unit, qty, cost: qty * mv.unitCost, at: mv.at };
    }),
    source: "db", error: null,
  };
}

// Splits de rateio das requisições "Uso compartilhado" para os referenceIds dados.
// Retorna { [requestId]: [{ op, pct }] } (op = uuid da operação). O CMV usa isso pra
// ratear o custo compartilhado entre operações no cliente (sem tocar no estoque).
async function dbListSharedSplits(tenantId, requestIds) {
  if (!isDbOnline() || !_client) return { data: {}, source: "mock", error: null };
  const ids = [...new Set((requestIds || []).filter(Boolean))];
  if (ids.length === 0) return { data: {}, source: "db", error: null };
  // Em lotes: centenas de UUIDs num único .in() estouram o tamanho da URL (400 Bad
  // Request) e os rateios sumiam em silêncio — o compartilhado ia 100% para a operação
  // primária nas janelas longas (aba Semanal do CMV, Bônus Nippon).
  const CHUNK = 150;
  const chunks = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  const rows = [];
  for (let i = 0; i < chunks.length; i += 6) {
    const res = await Promise.all(chunks.slice(i, i + 6).map((part) => _client
      .from("kitchen_requests")
      .select("id, splits")
      .eq("tenant_id", tenantId)
      .eq("is_shared", true)
      .in("id", part)));
    for (const { data, error } of res) {
      if (error) return { data: {}, source: "mock", error };
      rows.push(...(data || []));
    }
  }
  const map = {};
  for (const r of rows) {
    if (Array.isArray(r.splits) && r.splits.length > 0) {
      map[r.id] = r.splits.map((s) => ({ op: s.op, pct: Number(s.pct) || 0 }));
    }
  }
  return { data: map, source: "db", error: null };
}

// Linhas de SALMÃO requisitadas e entregues (kg + custo) num intervalo de delivered_at.
// Alimenta o preço médio do salmão do Bônus CMV · Nippon (preço = Σcusto ÷ Σkg).
async function dbListSalmonRequested(tenantId, fromIso, toIso) {
  if (!isDbOnline() || !_client) return { data: [], source: "mock", error: null };
  const { data, error } = await _client
    .from("kitchen_request_items")
    .select("qty, line_cost, stock_item:stock_items!inner(name), request:kitchen_requests!inner(tenant_id, status, delivered_at)")
    .eq("stock_item.name", "SALMÃO")
    .eq("request.tenant_id", tenantId)
    .eq("request.status", "delivered")
    .gte("request.delivered_at", fromIso)
    .lt("request.delivered_at", toIso)
    .limit(1000);
  if (error) return { data: [], source: "mock", error };
  return {
    data: (data || []).map((r) => ({ qty: Number(r.qty) || 0, cost: Number(r.line_cost) || 0, at: r.request?.delivered_at })),
    source: "db", error: null,
  };
}

// =====================================================================
// STORAGE · upload e URL de evidências (bucket: evidence-photos)
// Path convention: {tenantId}/{executionId}/{timestamp}_{filename}
// =====================================================================
async function dbUploadEvidence(tenantId, executionId, file) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const ext  = file.name?.split(".").pop() || "jpg";
  const path = `${tenantId}/${executionId || "misc"}/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
  const { data, error } = await _client.storage
    .from("evidence-photos")
    .upload(path, file, { contentType: file.type || "image/jpeg", upsert: false });
  if (error) return { data: null, error };
  return { data: { path: data.path }, error: null };
}

async function dbGetSignedUrl(path, expiresInSeconds = 3600) {
  if (!isDbOnline() || !_client) return null;
  const { data } = await _client.storage
    .from("evidence-photos")
    .createSignedUrl(path, expiresInSeconds);
  return data?.signedUrl || null;
}

// =====================================================================
// BOLETOS · contas a pagar (tabela bills + bucket privado `bills`)
// Path no bucket: {tenantId}/{userId}/{timestamp}_{rand}.{ext} — a policy do
// storage confere o tenant e o dono pelo caminho.
// Fluxo e regras no banco: bill_advance / bill_review / bill_set_status /
// supplier_approve_payment (migration 20261215130000_bills_module).
// =====================================================================
const _BILL_FIELDS = "*, supplier:suppliers(id, name, cnpj, payment_approved_at, default_subcategory_id), subcategory:dre_subcategories(id, name)";

async function dbBillsList(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: new Error("DB offline") };
  const { data, error } = await _client.from("bills").select(_BILL_FIELDS)
    .eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(1000);
  return { data: data || [], error };
}

// Roda a leitura (Haiku) + motor do fluxo. Devolve a linha atualizada.
// reread = ler o arquivo de novo (só Financeiro; sobrescreve os campos lidos).
async function dbBillExtract(billId, { reread = false } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/bill-extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify(reread ? { billId, reread: true } : { billId }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: new Error(json?.error || `[${res.status}] ${res.statusText}`) };
    return { data: json?.bill || null, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// Envia um boleto: arquivo (PDF/foto) e/ou linha digitável. Já dispara a leitura.
async function dbBillSubmit(tenantId, { file, digitableLine, description }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: { user } } = await _client.auth.getUser();
  if (!user) return { data: null, error: new Error("Não autenticado") };
  let filePath = null;
  if (file) {
    const ext = (file.name?.split(".").pop() || (file.type === "application/pdf" ? "pdf" : "jpg")).toLowerCase();
    filePath = `${tenantId}/${user.id}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error: upErr } = await _client.storage.from("bills")
      .upload(filePath, file, { contentType: file.type || "application/octet-stream", upsert: false });
    if (upErr) return { data: null, error: upErr };
  }
  const line = digitableLine ? String(digitableLine).replace(/\D/g, "") : null;
  const { data: row, error } = await _client.from("bills").insert({
    tenant_id: tenantId, uploaded_by: user.id, uploaded_via: "app",
    file_path: filePath, file_name: file?.name || null, mime_type: file?.type || null,
    digitable_line: line || null, description: description?.trim() || null,
  }).select("id").single();
  if (error) {
    if (filePath) await _client.storage.from("bills").remove([filePath]);
    return { data: null, error };
  }
  const ext = await dbBillExtract(row.id);
  // Leitura falhou na chamada: o boleto já está salvo e aparece como "lendo".
  return { data: ext.data || { id: row.id, status: "uploaded" }, error: null, extractError: ext.error };
}

// Guarda uma foto/PDF do lote no bucket privado. Devolve o caminho.
async function dbBillPhotoUpload(tenantId, blob, mime) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: { user } } = await _client.auth.getUser();
  if (!user) return { data: null, error: new Error("Não autenticado") };
  const path = `${tenantId}/${user.id}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${mime === "application/pdf" ? "pdf" : "jpg"}`;
  const { error } = await _client.storage.from("bills").upload(path, blob, { contentType: mime, upsert: false });
  return { data: error ? null : path, error };
}
async function dbBillPhotosRemove(paths) {
  if (!isDbOnline() || !_client || !paths.length) return;
  await _client.storage.from("bills").remove(paths);
}

// Comprovante de pagamento: guarda o arquivo e liga ao boleto (RLS: só Financeiro).
// Trocar apaga o anterior. Devolve o novo caminho.
async function dbBillReceiptAttach(bill, file) {
  const up = await dbBillPhotoUpload(bill.tenant_id, file, file.type);
  if (up.error) return up;
  const { data, error } = await _client.from("bills").update({ receipt_file_path: up.data }).eq("id", bill.id).select("id");
  if (error || !data.length) {
    await dbBillPhotosRemove([up.data]);
    return { data: null, error: error || new Error("Sem permissão para anexar neste boleto") };
  }
  if (bill.receipt_file_path) await dbBillPhotosRemove([bill.receipt_file_path]);
  return { data: up.data, error: null };
}
// Boleto que deu origem a uma despesa do Financeiro (null se ela não veio de boleto).
async function dbBillByFinanceEntry(entryId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("bills").select(_BILL_FIELDS).eq("finance_entry_id", entryId).limit(1);
  return { data: data?.[0] || null, error };
}

// Lote (edge fn bill-batch): read (IA lê uma foto) | classify (IA junta notas e boletos) | save.
// Recebimento por foto da nota (edge fn receipt-read + RPC stock_receipt_confirm).
async function dbReceiptRead(payload) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/receipt-read", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify(payload),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) return { data: null, error: Object.assign(new Error(json?.error || `[${res.status}] ${res.statusText}`), { status: res.status }) };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}
async function dbReceiptAliases(tenantId) {
  const todas = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await _client.from("stock_receipt_aliases").select("fornecedor, descricao, unidade, stock_item_id, fator")
      .eq("tenant_id", tenantId).order("updated_at", { ascending: false }).order("descricao").range(de, de + 999);
    if (error) return { data: null, error };
    todas.push(...data);
    if (data.length < 1000) return { data: todas, error: null };
  }
}
async function dbReceiptConfirm(tenantId, id, nota, itens) {
  return _client.rpc("stock_receipt_confirm", { p_tenant: tenantId, p_id: id, p_nota: nota, p_itens: itens });
}

async function dbBillBatch(action, payload) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/bill-batch", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify({ action, ...payload }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) return { data: null, error: new Error(json?.error || `[${res.status}] ${res.statusText}`) };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

async function dbBillReview(billId, fields) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("bill_review", { p_bill: billId, p_fields: fields });
  return { data, error };
}

// status: scheduled | paid | ready (desagendar) | rejected
async function dbBillSetStatus(billId, status, { date = null, reason = null } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("bill_set_status", { p_bill: billId, p_status: status, p_date: date, p_reason: reason });
  return { data, error };
}

// Aprovar exige a categoria da DRE: ela classifica sozinha os próximos boletos do fornecedor.
async function dbSupplierApprovePayment(supplierId, approve = true, subcategoryId = null) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supplier_approve_payment", { p_supplier: supplierId, p_approve: approve, p_subcategory: subcategoryId });
  return { data, error };
}

// Dono: qualquer boleto (a despesa criada por ele sai junto). Quem enviou: só antes do cadastro.
async function dbBillDelete(bill) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("bill_delete", { p_bill: bill.id });
  // A mesma foto (do boleto ou da nota) pode servir a várias parcelas: só apaga se nenhum outro boleto usa.
  for (const path of error ? [] : new Set([bill.file_path, bill.invoice_file_path].filter(Boolean))) {
    const { count, error: e2 } = await _client.from("bills").select("id", { count: "exact", head: true }).or(`file_path.eq."${path}",invoice_file_path.eq."${path}"`);
    if (!e2 && !count) await _client.storage.from("bills").remove([path]);
  }
  if (!error && bill.receipt_file_path) await _client.storage.from("bills").remove([bill.receipt_file_path]);
  return { error };
}

// Integração Stone (edge fn stone-payments): status, consent_link, link_account,
// unlink, schedule, cancel, sync. Sem credenciais da Stone a edge fn responde
// 501 com reason "stone_not_configured" (status devolve configured: false).
async function dbStonePayments(action, payload = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/stone-payments", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify({ action, ...payload }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: json, error: new Error(json?.error || `[${res.status}] ${res.statusText}`), reason: json?.reason || null };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

async function dbBillFileUrl(path, expiresInSeconds = 600) {
  if (!isDbOnline() || !_client || !path) return null;
  const { data } = await _client.storage.from("bills").createSignedUrl(path, expiresInSeconds);
  return data?.signedUrl || null;
}

// =====================================================================
// REALTIME · subscriptions por tabela + tenant
// Retorna função de cancelamento (call pra unsubscribe).
// =====================================================================
// Contador no nome do canal: duas assinaturas no mesmo milissegundo com nome igual
// recebem o mesmo canal, já assinado, e o .on() lança erro e derruba a tela.
let _rtSeq = 0;
function dbSubscribeTable(table, tenantId, callback, event = "*", column = "tenant_id") {
  if (!_client) return () => {};
  const channel = _client
    .channel(`rt-${table}-${tenantId}-${++_rtSeq}`)
    .on(
      "postgres_changes",
      { event, schema: "public", table, filter: `${column}=eq.${tenantId}` },
      (payload) => {
        try { callback(payload); } catch (e) { console.warn("[realtime]", e); }
      },
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") console.info(`[realtime] ${table} online`);
    });
  return () => { _client.removeChannel(channel); };
}

// =====================================================================
// SUPERADMIN · CRUD global de tenants (painel /admin)
// =====================================================================
// Depende das policies da migration phase_15_tenant_admin:
//   profiles.is_superadmin = true → SELECT/INSERT/UPDATE/DELETE em tenants
//
// Provisionamento completo (tenant + owner + seeds) continua via edge
// function `provision-tenant` que cria auth.users e popula payment_methods
// + stock_categories iniciais. Updates simples e exclusões usam DB direto.

async function dbListTenantsAdmin() {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client
    .from("tenants")
    .select("id, slug, name, legal_name, cnpj, plan, status, kind, trial_ends_at, created_at, updated_at")
    .order("created_at", { ascending: false });
  if (error) return { data: null, source: "mock", error };

  // Anota cada tenant com contagem de members + email/nome do owner.
  // Faz em um único select por relação pra evitar N+1.
  const ids = (data || []).map((t) => t.id);
  let membersByTenant = {};
  if (ids.length) {
    const { data: members } = await _client
      .from("tenant_members")
      .select("tenant_id, user_id, role")
      .in("tenant_id", ids);
    (members || []).forEach((m) => {
      if (!membersByTenant[m.tenant_id]) membersByTenant[m.tenant_id] = [];
      membersByTenant[m.tenant_id].push(m);
    });
  }
  // Resolve nomes/emails dos owners
  const ownerIds = Array.from(new Set(
    Object.values(membersByTenant).flat().filter((m) => m.role === "owner").map((m) => m.user_id),
  ));
  let profilesById = {};
  if (ownerIds.length) {
    const { data: profs } = await _client
      .from("profiles")
      .select("id, full_name")
      .in("id", ownerIds);
    (profs || []).forEach((p) => { profilesById[p.id] = p; });
  }
  const enriched = (data || []).map((t) => {
    const ms = membersByTenant[t.id] || [];
    const owner = ms.find((m) => m.role === "owner");
    return {
      ...t,
      usersCount: ms.length,
      ownerName: owner ? (profilesById[owner.user_id]?.full_name || null) : null,
      ownerUserId: owner?.user_id || null,
    };
  });
  return { data: enriched, source: "db", error: null };
}

// Cria tenant + owner via edge function provision-tenant (usa SERVICE_ROLE).
// Convida o owner por email e dispara seeds (payment_methods, stock_categories).
async function dbProvisionTenant({ name, slug, plan, ownerEmail, ownerName, ownerPassword }) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const url = window.SK_CONFIG?.supabaseUrl + "/functions/v1/provision-tenant";
    const payload = { name, slug, plan, ownerEmail, ownerName };
    if (ownerPassword) payload.ownerPassword = ownerPassword;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + session.access_token,
      },
      body: JSON.stringify(payload),
    });
    const raw = await res.text();
    let json = null; try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* non-json */ }
    if (!res.ok) {
      const detail = json?.error || raw || res.statusText || "sem mensagem";
      return { data: null, error: new Error(`[${res.status}] ${detail}`) };
    }
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// Painel de diagnóstico (Superadmin > Sistema). Chama a edge function
// `platform-diagnostics` com o token da sessão (a função valida is_superadmin).
//   action "status"     → { dbOverview, configured, advisors?, logs?, edgeFns? }
//   action "set-token"  → grava o PAT da Management API no Vault
async function dbPlatformDiagnostics(action = "status", payload = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const url = window.SK_CONFIG?.supabaseUrl + "/functions/v1/platform-diagnostics";
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + session.access_token,
      },
      body: JSON.stringify({ action, ...payload }),
    });
    const raw = await res.text();
    let json = null; try { json = raw ? JSON.parse(raw) : null; } catch (_) { /* non-json */ }
    if (!res.ok) {
      const detail = json?.error || raw || res.statusText || "sem mensagem";
      return { data: null, error: new Error(`[${res.status}] ${detail}`) };
    }
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// Atualiza campos editáveis de um tenant (RLS exige is_superadmin).
async function dbUpdateTenantAdmin(id, patch) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const update = {};
  if (patch.name       !== undefined) update.name = patch.name;
  if (patch.slug       !== undefined) update.slug = patch.slug;
  if (patch.legal_name !== undefined) update.legal_name = patch.legal_name;
  if (patch.cnpj       !== undefined) update.cnpj = patch.cnpj;
  if (patch.plan       !== undefined) update.plan = patch.plan;
  if (patch.status     !== undefined) update.status = patch.status;
  if (patch.kind       !== undefined) update.kind = patch.kind;
  if (patch.trial_ends_at !== undefined) update.trial_ends_at = patch.trial_ends_at;
  _clearContext();
  const { data, error } = await _client
    .from("tenants").update(update).eq("id", id)
    .select().single();
  return { data, error };
}

// Exclui o tenant. ON DELETE CASCADE remove members, operations, etc.
// Auth users do owner NÃO são removidos (continuam no auth.users).
async function dbDeleteTenantAdmin(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("tenants").delete().eq("id", id);
  return { error };
}

// =====================================================================
// SESSION · hook React + helpers de role
// =====================================================================
function getSession() {
  try { return JSON.parse(localStorage.getItem("stockkitchen.session.v1")); } catch { return null; }
}

function useSession() {
  const [sess, setSess] = React.useState(getSession);
  React.useEffect(() => {
    const onStorage = () => setSess(getSession());
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const role = sess?.role || "operator";
  return {
    ...sess,
    role,
    tenantId:   sess?.tenantId || null,
    tenantName: sess?.tenantName || null,
    isAdmin:    ["owner", "admin"].includes(role),
    isManager:  ["owner", "admin", "manager"].includes(role),
    canWrite:   ["owner", "admin", "manager"].includes(role),
    canDelete:  ["owner", "admin"].includes(role),
    isAuditor:  role === "auditor",
    isOperator: role === "operator",
  };
}

// =====================================================================
// Cartão Fidelidade (módulo 'loyalty'). Leitura pela RLS; pontos e resgate só
// pela edge fn `loyalty`. O código do prêmio não é legível por aqui.
// =====================================================================
async function dbLoyaltyLoad(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  // Pagina com .range() — PostgREST corta em 1000.
  const all = async (table, cols) => {
    const PAGE = 1000, out = [];
    for (let off = 0; ; off += PAGE) {
      const { data, error } = await _client.from(table).select(cols).eq("tenant_id", tenantId)
        .order("created_at", { ascending: false }).order("id", { ascending: true }).range(off, off + PAGE - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < PAGE) return out;
    }
  };
  try {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const [prog, customers, rewards, tags, visits, members] = await Promise.all([
      _client.from("loyalty_programs").select("id, name, active, visits_required, reward_label").eq("tenant_id", tenantId).maybeSingle(),
      all("loyalty_customers", "id, name, phone, points, last_point_at, created_at"),
      all("loyalty_rewards", "id, customer_id, label, status, usable_from, expires_at, redeemed_at, redeemed_by, created_at"),
      all("loyalty_tags", "id, label, mode, active, created_at"),
      _client.from("loyalty_visits").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).gte("created_at", since),
      _client.rpc("list_tenant_members", { p_tenant: tenantId }), // sem permissão → a baixa aparece sem o nome
    ]);
    if (prog.error) throw prog.error;
    if (visits.error) throw visits.error;
    const staff = Object.fromEntries((members.data || []).map((m) => [m.user_id, m.full_name || m.email]));
    return { data: { program: prog.data, customers, rewards, tags, visits30: visits.count || 0, staff }, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// lookup { programId, code | phone } · redeem { programId, rewardId }
async function dbLoyaltyCall(action, payload) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/loyalty", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify({ action, ...payload }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: new Error(json?.error || `[${res.status}] ${res.statusText}`) };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

async function dbLoyaltySetTagActive(id, active) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("loyalty_tags").update({ active }).eq("id", id);
  return { error };
}

async function dbLoyaltyDeleteCustomer(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("loyalty_customers").delete().eq("id", id);
  return { error };
}

// =====================================================================
// PDV de mesas (módulo 'pdv'). Leitura e cadastros pela RLS; caixa, comandas,
// pedidos, pagamentos e PIN de garçom só pela edge fn `pdv`.
// =====================================================================
// Cadastros: ajustes, cardápio, mesas, garçons e formas de pagamento.
async function dbPdvCatalog(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const q = (table, cols) => _client.from(table).select(cols).eq("tenant_id", tenantId);
  const [settings, items, tables, waiters, methods, ops] = await Promise.all([
    q("pdv_settings", "tenant_id, title, service_pct, qr_ordering, waiter_link, operation_id, button_color, logo_path, qr_dark, kds_slots, routes, printers, neemo_on, neemo_ok_at, neemo_error, online_ordering, online_link").maybeSingle(),
    q("pdv_items", "id, operation_id, category, name, description, price, sector, photo_path, sort_order, available, options, featured").is("archived_at", null).order("sort_order").order("name"),
    q("pdv_tables", "id, label, sort_order, token, call_at").eq("active", true).order("sort_order").order("label"),
    q("pdv_waiters", "id, name, active").order("name"),
    q("payment_methods", "id, slug, label").eq("is_active", true).order("sort_order"),
    q("operations", "id, name, color, slug").eq("is_active", true).order("sort_order"),
  ]);
  const error = [settings, items, tables, waiters, methods, ops].find((r) => r.error)?.error;
  if (error) return { data: null, error };
  return { data: { settings: settings.data, items: items.data, tables: tables.data, waiters: waiters.data, methods: methods.data, ops: ops.data }, error: null };
}

// Movimento do caixa aberto (chamado a cada poucos segundos) + chamados das mesas, em uma consulta só.
// stamp = carimbo da última resposta: se nada mudou, o banco devolve só { same: true }.
async function dbPdvLive(tenantId, stamp) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  return _client.rpc("pdv_live", { p_tenant: tenantId, p_stamp: stamp || null });
}

// Horários dos pedidos prontos dos outros caixas, últimos 30 dias (média geral de preparo e espera).
async function dbPdvPastTimes(tenantId, sessionId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const PAGE = 1000, out = [], since = new Date(Date.now() - 30 * 86400000).toISOString();
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await _client.from("pdv_orders").select("status, created_at, started_at, ready_at")
      .eq("tenant_id", tenantId).neq("session_id", sessionId).gte("created_at", since).not("ready_at", "is", null)
      .order("created_at").order("id").range(off, off + PAGE - 1);
    if (error) return { data: null, error };
    out.push(...data);
    if (data.length < PAGE) return { data: out, error: null };
  }
}

// Pedidos com itens desde uma data, mais o cardápio inteiro (com os itens excluídos): aba Vendas.
async function dbPdvSales(tenantId, since) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const all = async (build) => {
    const PAGE = 1000, out = [];
    for (let off = 0; ; off += PAGE) {
      const { data, error } = await build().range(off, off + PAGE - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < PAGE) return out;
    }
  };
  try {
    const [orders, catalog] = await Promise.all([
      all(() => _client.from("pdv_orders")
        .select("tab_id, number, sector, origin, by_name, created_at, started_at, ready_at, kds, tab:pdv_tabs(people), items:pdv_order_items(item_id, name, price, qty, line_total, options, cancelled_at, cancel_reason, moved_to)")
        .eq("tenant_id", tenantId).neq("origin", "neemo").gte("created_at", since).order("created_at").order("id")), // itens da Neemo vêm com preço 0: aqui só contam as vendas por item do cardápio
      all(() => _client.from("pdv_items").select("id, name, category, price, created_at, archived_at").eq("tenant_id", tenantId).order("id")),
    ]);
    return { data: { orders, catalog }, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

async function dbPdvClosedSessions(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  return _client.from("pdv_cash_sessions").select("id, business_date, opened_at, closed_at, expected_cash, counted_cash, summary")
    .eq("tenant_id", tenantId).not("closed_at", "is", null).order("opened_at", { ascending: false }).limit(60);
}

async function dbPdvCall(tenantId, action, payload) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  try {
    const { data: { session } } = await _client.auth.getSession();
    if (!session) return { data: null, error: new Error("Não autenticado") };
    // Roda ao lado do banco (Oregon): a função fala com ele várias vezes por ação, e do Brasil cada ida custa ~0,2 s.
    const res = await fetch(window.SK_CONFIG?.supabaseUrl + "/functions/v1/pdv?forceFunctionRegion=us-west-2", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + session.access_token },
      body: JSON.stringify({ ...payload, action: "staff." + action, tenant: tenantId }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) return { data: null, error: new Error(json?.error || `[${res.status}] ${res.statusText}`) };
    return { data: json, error: null };
  } catch (e) {
    return { data: null, error: e };
  }
}

// table = pdv_items | pdv_tables. rows com id → update (um); sem id → insert (um ou vários).
async function dbPdvSave(tenantId, table, rows) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  if (!Array.isArray(rows)) {
    const { id, ...patch } = rows;
    return _client.from(table).update(patch).eq("tenant_id", tenantId).eq("id", id);
  }
  return _client.from(table).insert(rows.map((r) => ({ ...r, tenant_id: tenantId })));
}

async function dbPdvSaveSettings(tenantId, patch) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  return _client.from("pdv_settings").update(patch).eq("tenant_id", tenantId);
}

async function dbPdvUploadPhoto(tenantId, blob) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const path = `${tenantId}/${crypto.randomUUID()}.jpg`;
  const { error } = await _client.storage.from("pdv-menu").upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
  return { data: error ? null : path, error };
}

// =====================================================================
// Escala · colaboradores, exceções do dia e cobertura mínima (módulo 'staff')
// A escala é derivada da regra no cliente (lib-escala.js); aqui só CRUD.
// =====================================================================
const _STAFF_FIELDS = "id, name, role_title, sector_id, phone, admission_date, dismissal_date, regime, fixed_day_off, second_day_off, sunday_off_every, sunday_off_anchor, shift_team, start_time, end_time, break_minutes, notes, active, created_at, updated_at";
const _STAFF_WRITABLE = ["name", "role_title", "sector_id", "phone", "admission_date", "dismissal_date", "regime", "fixed_day_off", "second_day_off", "sunday_off_every", "sunday_off_anchor", "shift_team", "start_time", "end_time", "break_minutes", "notes", "active"];
const _staffBody = (p) => {
  const body = {};
  for (const k of _STAFF_WRITABLE) if (p[k] !== undefined) body[k] = p[k] === "" ? null : p[k];
  return body;
};

async function dbStaffList(tenantId) {
  return dbOrMock(
    (sb) => sb.from("staff_members").select(_STAFF_FIELDS)
      .eq("tenant_id", tenantId).order("name", { ascending: true }),
    null,
  );
}

async function dbStaffInsert(tenantId, p) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("staff_members")
    .insert({ tenant_id: tenantId, ..._staffBody(p) })
    .select(_STAFF_FIELDS).single();
  return { data, error };
}

async function dbStaffUpdate(id, p) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const body = _staffBody(p);
  if (Object.keys(body).length === 0) return { data: null, error: new Error("nada a atualizar") };
  const { data, error } = await _client.from("staff_members")
    .update(body).eq("id", id).select(_STAFF_FIELDS).single();
  return { data, error };
}

async function dbStaffDelete(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("staff_members").delete().eq("id", id);
  return { error };
}

// Exceções do período [from, to]. Pagina com .range() — PostgREST corta em 1000.
async function dbStaffListDays(tenantId, from, to) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const PAGE = 1000;
  const out = [];
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await _client.from("staff_schedule_days")
      .select("id, staff_id, day, status, note, updated_at")
      .eq("tenant_id", tenantId).gte("day", from).lte("day", to)
      .order("day", { ascending: true }).order("id", { ascending: true })
      .range(off, off + PAGE - 1);
    if (error) return { data: null, error };
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return { data: out, error: null };
}

// Grava (ou remove, com status null) a exceção de um colaborador num dia.
async function dbStaffSetDay(tenantId, staffId, day, status, note) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  if (!status) {
    const { error } = await _client.from("staff_schedule_days").delete().eq("staff_id", staffId).eq("day", day);
    return { error };
  }
  const { error } = await _client.from("staff_schedule_days")
    .upsert({ tenant_id: tenantId, staff_id: staffId, day, status, note: note || null }, { onConflict: "staff_id,day" });
  return { error };
}

// Setores da unidade (staff_sectors). min_by_weekday[0..6] = DOM..SÁB.
const _STAFF_SECTOR_FIELDS = "id, name, position, min_by_weekday";

async function dbStaffListSectors(tenantId) {
  return dbOrMock(
    (sb) => sb.from("staff_sectors").select(_STAFF_SECTOR_FIELDS)
      .eq("tenant_id", tenantId).order("position", { ascending: true }).order("name", { ascending: true }),
    null,
  );
}

async function dbStaffInsertSector(tenantId, p) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("staff_sectors")
    .insert({ tenant_id: tenantId, name: p.name, position: p.position ?? 0, min_by_weekday: p.min_by_weekday })
    .select(_STAFF_SECTOR_FIELDS).single();
  return { data, error };
}

async function dbStaffUpdateSector(id, p) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const body = {};
  for (const k of ["name", "position", "min_by_weekday"]) if (p[k] !== undefined) body[k] = p[k];
  const { data, error } = await _client.from("staff_sectors")
    .update(body).eq("id", id).select(_STAFF_SECTOR_FIELDS).single();
  return { data, error };
}

// Excluir não apaga colaboradores: o FK zera sector_id (ficam em "Sem setor").
async function dbStaffDeleteSector(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("staff_sectors").delete().eq("id", id);
  return { error };
}

// =====================================================================
// PRODUÇÃO & PORCIONAMENTO (módulo 'production') + receitas de produção
// Fluxo: draft → issued (baixa insumos) → completed (entrada transformados).
// As transições disparam triggers no banco (tg_production_order_transition):
// o front só grava returned_qty e flipa o status.
// =====================================================================
const _PROD_ORDER_FIELDS = `
  id, code, status, total_input_cost, input_weight, output_weight, yield_pct, waste_qty,
  notes, created_by, printed_at, separated_at, separated_by, issued_at, issued_by, completed_at, completed_by, created_at,
  recipe_id, batches, planned_for, responsible_name, team_id, team:production_teams(name),
  inputs:production_order_inputs(id, stock_item_id, display_name, qty, unit, unit_cost, line_cost, returned_qty, sort_order),
  outputs:production_order_outputs(id, stock_item_id, display_name, expected_qty, returned_qty, weight_qty, cost_share, unit_cost, ref_value, expires_at, storage, sort_order)
`;

function mapProductionOrderFromDb(row) {
  const sortLines = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0);
  const inputs = (row.inputs || []).slice().sort(sortLines).map((it) => ({
    id: it.id, itemId: it.stock_item_id, name: it.display_name,
    qty: Number(it.qty) || 0, unit: it.unit,
    unitCost: Number(it.unit_cost) || 0, lineCost: Number(it.line_cost) || 0,
    returnedQty: Number(it.returned_qty) || 0,
  }));
  const outputs = (row.outputs || []).slice().sort(sortLines).map((it) => ({
    id: it.id, itemId: it.stock_item_id, name: it.display_name,
    expectedQty: it.expected_qty != null ? Number(it.expected_qty) : null,
    returnedQty: it.returned_qty != null ? Number(it.returned_qty) : null,
    weightQty:   it.weight_qty   != null ? Number(it.weight_qty)   : null,
    costShare:   it.cost_share   != null ? Number(it.cost_share)   : null,
    unitCost:    it.unit_cost    != null ? Number(it.unit_cost)    : null,
    refValue:    it.ref_value    != null ? Number(it.ref_value)    : null,
    expiresAt:   it.expires_at || null,
    storage:     it.storage || null,
  }));
  return {
    id:     row.id,
    code:   row.code || row.id?.slice(0, 8),
    status: row.status,
    recipeId:    row.recipe_id || null,
    batches:     row.batches != null ? Number(row.batches) : null,
    plannedFor:  row.planned_for || null,
    responsible: row.responsible_name || null,
    teamId:   row.team_id || null,
    teamName: row.team?.name || null,
    totalInputCost: row.total_input_cost != null ? Number(row.total_input_cost) : null,
    inputWeight:  row.input_weight  != null ? Number(row.input_weight)  : null,
    outputWeight: row.output_weight != null ? Number(row.output_weight) : null,
    yieldPct:     row.yield_pct     != null ? Number(row.yield_pct)     : null,
    wasteQty:     row.waste_qty     != null ? Number(row.waste_qty)     : null,
    notes:  row.notes,
    createdAt:   row.created_at,
    // 'draft' + separatedAt = separada (aguardando entrega no módulo Requisições)
    separatedAt: row.separated_at || null,
    printedAt:   row.printed_at || null,
    issuedAt:    row.issued_at,
    completedAt: row.completed_at,
    inputs, outputs,
    // Custo estimado enquanto draft (snapshot só existe após o issue)
    estCost: row.total_input_cost != null
      ? Number(row.total_input_cost)
      : inputs.reduce((s, it) => s + it.lineCost, 0),
  };
}

// Peso de uma linha em kg. Espelha app.production_weight_kg + o fallback do
// trigger: unidade não-mássica pega o peso de 1 unidade no cadastro do item
// (portionQty/portionUnit). Devolve null quando não dá para saber o peso.
function _prodLineWeightKg(qty, unit, item) {
  const q = Number(qty) || 0;
  const u = String(unit || "").toLowerCase();
  if (u === "kg") return q;
  if (u === "g")  return q / 1000;
  const pq = item && item.portionQty != null ? Number(item.portionQty) : null;
  if (!(pq > 0)) return null;
  return String(item.portionUnit || "kg").toLowerCase() === "g" ? (q * pq) / 1000 : q * pq;
}

// Peso/aproveitamento/desperdício recalculados com o peso ATUAL do estoque, em
// vez do snapshot que o trigger congelou no draft → issued.
//
// Custo continua congelado (é preço, muda com o tempo e tem que refletir o dia
// da produção), mas peso é atributo físico do item: cadastrar depois o peso de
// um insumo em "un" tem que iluminar as produções que já aconteceram, não só as
// próximas. Sem isso, ordem emitida antes do cadastro fica "—" para sempre.
//
// Quando o peso atual não resolve (item sem portionQty), cai no valor gravado —
// nunca fica pior do que o banco entregou.
function prodOrderWithLiveWeights(order, stockItems) {
  if (!order) return order;
  const byId = new Map((stockItems || []).map((i) => [i.id, i]));

  let inputWeight = 0;
  for (const l of order.inputs || []) {
    const w = _prodLineWeightKg(l.qty - (l.returnedQty || 0), l.unit, byId.get(l.itemId));
    if (w == null) { inputWeight = null; break; }
    inputWeight += w;
  }
  if (inputWeight == null || inputWeight <= 0) inputWeight = order.inputWeight;

  // Saída estocada em kg/g já é o próprio peso; em unidade, vale a porção atual.
  let outputWeight = 0;
  for (const l of order.outputs || []) {
    if (!(l.returnedQty > 0)) continue;
    const outItem = byId.get(l.itemId);
    const w = _prodLineWeightKg(l.returnedQty, outItem?.unit || "un", outItem);
    if (w == null) { outputWeight = null; break; }
    outputWeight += w;
  }
  if (outputWeight == null || outputWeight <= 0) outputWeight = order.outputWeight;

  // Rendimento só existe na ordem devolvida — antes disso não há o que comparar.
  const canYield = order.status === "completed" && inputWeight > 0 && outputWeight != null;
  return {
    ...order,
    inputWeight, outputWeight,
    yieldPct: canYield ? Math.round((outputWeight / inputWeight) * 10000) / 100 : null,
    wasteQty: canYield ? Math.max(inputWeight - outputWeight, 0) : null,
  };
}

async function dbListProductionOrders(tenantId, { limit = 200 } = {}) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("production_orders")
    .select(_PROD_ORDER_FIELDS)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapProductionOrderFromDb), source: "db", error: null };
}

// Maior sequencial PRD-#### já usado pelo tenant, direto do banco.
// A lista carregada na tela envelhece (outra aba, outro usuário, ou simplesmente
// mais de uma solicitação antes do reload), e o código calculado a partir dela
// colide com production_orders_tenant_id_code_key.
async function _maxProductionCodeSeq(tenantId) {
  const { data, error } = await _client.from("production_orders")
    .select("code").eq("tenant_id", tenantId).like("code", "PRD-%")
    .order("created_at", { ascending: false }).limit(1000);
  if (error) return 0;
  let max = 0;
  for (const r of data || []) {
    const m = /^PRD-(\d+)$/.exec(r.code || "");
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max;
}

// Cria ordem em rascunho. inputs: [{itemId, name, qty, unit}];
// outputs: [{itemId, name, expectedQty, refValue}]
async function dbInsertProductionOrder(tenantId, draft) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: { session } = {} } = await _client.auth.getSession();

  // Insere o cabeçalho tentando de novo quando o código já existe. Duas pessoas
  // solicitando ao mesmo tempo derivam o mesmo número — o unique é a fonte da
  // verdade, então a colisão é resolvida aqui em vez de estourar na tela.
  const insertHeader = async (code) => _client.from("production_orders").insert({
    tenant_id:  tenantId,
    code:       code || null,
    status:     "draft",
    recipe_id:  draft.recipeId || null,
    batches:    Number(draft.batches) > 0 ? Number(draft.batches) : null,
    planned_for: draft.plannedFor || null,
    responsible_name: draft.responsible || null,
    team_id:    draft.teamId || null,
    notes:      draft.notes || null,
    created_by: session?.user?.id || null,
  }).select("id, code").single();

  const isCodeClash = (e) => e?.code === "23505" && /tenant_id_code_key/.test(e?.message || "");
  const firstCode = draft.code || `PRD-${String((await _maxProductionCodeSeq(tenantId)) + 1).padStart(4, "0")}`;
  let { data: row, error } = await insertHeader(firstCode);
  for (let attempt = 0; isCodeClash(error) && attempt < 5; attempt++) {
    const next = (await _maxProductionCodeSeq(tenantId)) + 1 + attempt;
    ({ data: row, error } = await insertHeader(`PRD-${String(next).padStart(4, "0")}`));
  }
  if (error) return { data: null, error };

  const inputRows = (draft.inputs || []).map((it, i) => ({
    order_id:      row.id,
    stock_item_id: it.itemId,
    display_name:  it.name,
    qty:           Number(it.qty) || 0,
    unit:          it.unit || "un",
    sort_order:    i,
  }));
  if (inputRows.length > 0) {
    const { error: iErr } = await _client.from("production_order_inputs").insert(inputRows);
    if (iErr) return { data: row, error: iErr };
  }
  const outputRows = (draft.outputs || []).map((it, i) => ({
    order_id:      row.id,
    stock_item_id: it.itemId,
    display_name:  it.name,
    expected_qty:  it.expectedQty != null && Number(it.expectedQty) > 0 ? Number(it.expectedQty) : null,
    ref_value:     Number(it.refValue) > 0 ? Number(it.refValue) : null,
    sort_order:    i,
  }));
  if (outputRows.length > 0) {
    const { error: oErr } = await _client.from("production_order_outputs").insert(outputRows);
    if (oErr) return { data: row, error: oErr };
  }
  return { data: row, error: null };
}

// Reescreve os insumos de uma ordem em rascunho — é o que o separador faz quando
// o estoque não cobre o pedido. O trigger tg_check_production_input só aceita
// alteração com a ordem em 'draft', então a janela é exatamente até a entrega.
//
// O rendimento esperado acompanha: se saiu 2/3 do insumo, esperar 2/3 das
// porções. A razão usada é a do insumo MAIS LIMITANTE entre os que vieram da
// solicitação original — é ele que trava o lote na prática. Insumo adicionado na
// separação (substituição) não entra na conta: não há original com que comparar.
async function dbReplaceProductionOrderInputs(orderId, inputs) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };

  const { data: order, error: oErr } = await _client.from("production_orders")
    .select("id, status").eq("id", orderId).maybeSingle();
  if (oErr) return { error: oErr };
  if (!order) return { error: new Error("Ordem não encontrada (recarregue a página)") };
  if (order.status !== "draft") {
    return { error: new Error(`A ordem já está "${order.status}" — insumos só podem ser alterados antes da entrega`) };
  }

  const rows = (inputs || [])
    .filter((it) => it.itemId && Number(it.qty) > 0)
    .map((it, i) => ({
      order_id:      orderId,
      stock_item_id: it.itemId,
      display_name:  it.name,
      qty:           Number(it.qty),
      unit:          it.unit || "un",
      sort_order:    i,
    }));
  if (rows.length === 0) return { error: new Error("A ordem precisa de pelo menos um insumo") };

  // Razão do insumo mais limitante, medida contra as quantidades atuais.
  const { data: before, error: bErr } = await _client.from("production_order_inputs")
    .select("stock_item_id, qty").eq("order_id", orderId);
  if (bErr) return { error: bErr };
  let ratio = null;
  for (const prev of before || []) {
    const now = rows.find((r) => r.stock_item_id === prev.stock_item_id);
    const prevQty = Number(prev.qty) || 0;
    if (prevQty <= 0) continue;
    const r = (now ? now.qty : 0) / prevQty;
    ratio = ratio == null ? r : Math.min(ratio, r);
  }

  const del = await _client.from("production_order_inputs").delete().eq("order_id", orderId);
  if (del.error) return { error: del.error };
  const ins = await _client.from("production_order_inputs").insert(rows);
  if (ins.error) return { error: ins.error };

  // Reajusta o esperado só quando a razão mudou de verdade.
  if (ratio != null && ratio > 0 && Math.abs(ratio - 1) > 0.0001) {
    const { data: outs } = await _client.from("production_order_outputs")
      .select("id, expected_qty").eq("order_id", orderId);
    for (const o of outs || []) {
      if (o.expected_qty == null) continue;
      await _client.from("production_order_outputs")
        .update({ expected_qty: Number((Number(o.expected_qty) * ratio).toFixed(4)) })
        .eq("id", o.id);
    }
  }
  return { error: null, ratio };
}

// Um UPDATE que não casa nenhuma linha é ambíguo: pode ser corrida de status ou
// RLS barrando a escrita (quem só vê as próprias requisições não separa).
// Relê a ordem para dizer qual das duas foi.
async function _explainProductionNoop(orderId, expected) {
  const { data } = await _client.from("production_orders")
    .select("id, status, separated_at").eq("id", orderId).maybeSingle();
  if (!data) return new Error("Ordem não encontrada (recarregue a página)");
  if (data.status !== expected.status) {
    return new Error(`A ordem já está "${data.status}" — recarregue a página`);
  }
  if (expected.separated === true && !data.separated_at) {
    return new Error("A ordem não está separada (recarregue a página)");
  }
  if (expected.separated === false && data.separated_at) {
    return new Error("A ordem já foi separada (recarregue a página)");
  }
  // Estado bate com o esperado e mesmo assim nada mudou: falta permissão.
  return new Error("Sem permissão para alterar esta ordem: é preciso ter o módulo Produção, ou Requisições com Estoque");
}

// Marca/desmarca a ordem como separada. Não mexe em status nem em estoque — é
// só o carimbo intermediário da fila de Requisições (pendente → separada →
// entregue). A baixa continua acontecendo na entrega (draft → issued).
async function dbSeparateProductionOrder(orderId, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("production_orders")
    .update({ separated_at: new Date().toISOString(), separated_by: userId || null })
    .eq("id", orderId).eq("status", "draft").is("separated_at", null)
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: await _explainProductionNoop(orderId, { status: "draft", separated: false }) };
  return { error: null };
}

async function dbUnseparateProductionOrder(orderId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("production_orders")
    .update({ separated_at: null, separated_by: null })
    .eq("id", orderId).eq("status", "draft").not("separated_at", "is", null)
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: await _explainProductionNoop(orderId, { status: "draft", separated: true }) };
  return { error: null };
}

// draft → issued (trigger faz snapshot de custos + baixa dos insumos)
async function dbIssueProductionOrder(orderId, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("production_orders")
    .update({ status: "issued", issued_at: new Date().toISOString(), issued_by: userId || null })
    .eq("id", orderId).eq("status", "draft")
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: await _explainProductionNoop(orderId, { status: "draft" }) };
  return { error: null };
}

// issued → completed (devolução). As saídas são reescritas AQUI com as porções
// devolvidas, e o trigger calcula rateio por peso, movimentos de entrada e
// aproveitamento. O que a receita mandava produzir volta em expectedQty e é
// regravado — inclusive nas linhas que não voltaram (returned 0), senão a ordem
// concluída perderia o denominador da variância.
// outputs:   [{itemId, name, returnedQty, expectedQty?, refValue?, expiresAt?, storage?}]
// leftovers: [{id, qty}] — sobra de insumo que volta ao estoque
async function dbCompleteProductionOrder(orderId, { outputs, leftovers, responsible }, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // Grava também o zero: numa segunda tentativa a sobra anterior não pode ficar.
  for (const l of leftovers || []) {
    const { error: lErr } = await _client.from("production_order_inputs")
      .update({ returned_qty: Number(l.qty) || 0 }).eq("id", l.id).eq("order_id", orderId);
    if (lErr) return { error: lErr };
  }
  // Substitui as saídas (cobre re-tentativa e rascunhos antigos com saídas pré-definidas)
  const del = await _client.from("production_order_outputs").delete().eq("order_id", orderId);
  if (del.error) return { error: del.error };
  const rows = (outputs || [])
    .filter((o) => Number(o.returnedQty) > 0 || Number(o.expectedQty) > 0)
    .map((o, i) => ({
      order_id:      orderId,
      stock_item_id: o.itemId,
      display_name:  o.name,
      expected_qty:  Number(o.expectedQty) > 0 ? Number(o.expectedQty) : null,
      returned_qty:  Number(o.returnedQty) || 0,
      ref_value:     Number(o.refValue) > 0 ? Number(o.refValue) : null,
      expires_at:    o.expiresAt || null,
      storage:       o.storage || null,
      sort_order:    i,
    }));
  if (!rows.some((r) => r.returned_qty > 0)) {
    return { error: new Error("Informe as porções devolvidas de pelo menos um transformado") };
  }
  const ins = await _client.from("production_order_outputs").insert(rows);
  if (ins.error) return { error: ins.error };

  const { data, error } = await _client.from("production_orders")
    .update({ status: "completed", completed_at: new Date().toISOString(), completed_by: userId || null,
      ...(responsible ? { responsible_name: responsible } : {}) })
    .eq("id", orderId).eq("status", "issued")
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Ordem não está mais aguardando retorno (recarregue a página)") };
  return { error: null };
}

// Quantas solicitações da produção estão na fila de separação (draft ainda sem
// carimbo de separada). Alimenta o alerta de Requisições no menu junto com as
// requisições de cozinha pendentes. Só conta — não traz linha nenhuma.
async function dbCountProductionRequestsPending(tenantId) {
  if (!isDbOnline() || !_client) return { count: 0, error: null };
  const { count, error } = await _client.from("production_orders")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId).eq("status", "draft").is("separated_at", null);
  if (error) return { count: 0, error };
  return { count: count || 0, error: null };
}

// Ordens aguardando retorno da produção (etapa crítica de desvio) — alimenta
// o badge da sidebar e os alertas de tempo de espera na página.
async function dbListProductionPending(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("production_orders")
    .select("id, code, issued_at, total_input_cost")
    .eq("tenant_id", tenantId)
    .eq("status", "issued")
    .order("issued_at", { ascending: true });
  if (error) return { data: [], error };
  return {
    data: (data || []).map((r) => ({
      id: r.id, code: r.code, issuedAt: r.issued_at,
      totalInputCost: r.total_input_cost != null ? Number(r.total_input_cost) : null,
    })),
    error: null,
  };
}

// draft/issued → cancelled (de issued o trigger gera movimentos inversos)
async function dbCancelProductionOrder(orderId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("production_orders")
    .update({ status: "cancelled" })
    .eq("id", orderId).in("status", ["draft", "issued"])
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Ordem não pode mais ser cancelada (recarregue a página)") };
  return { error: null };
}

async function dbDeleteProductionOrder(orderId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  // Remove os filhos ANTES da ordem. Se deixássemos o ON DELETE CASCADE cuidar disso,
  // o trigger BEFORE DELETE de production_order_inputs/outputs buscaria a ordem-pai —
  // que nesse ponto do cascade já foi removida — e levantaria "ordem não encontrada".
  // Excluindo os filhos com a ordem (rascunho/cancelada) ainda presente, o trigger
  // encontra a ordem e permite; depois a ordem sai sem disparar cascade.
  const dIn = await _client.from("production_order_inputs").delete().eq("order_id", orderId);
  if (dIn.error) return { error: dIn.error };
  const dOut = await _client.from("production_order_outputs").delete().eq("order_id", orderId);
  if (dOut.error) return { error: dOut.error };
  const { data, error } = await _client.from("production_orders")
    .delete().eq("id", orderId).select("id");
  if (error) return { error };
  if (!data || data.length === 0) {
    return { error: new Error("Sem permissão para excluir esta ordem (ou ela já não existe)") };
  }
  return { error: null };
}

// ---------- Receitas de produção (templates de lote) ------------------
const _PROD_RECIPE_FIELDS = `
  id, name, notes, storage, shelf_life_days, shelf_life_frozen_days, team_ids, created_at,
  inputs:production_recipe_inputs(id, stock_item_id, qty, unit, sort_order),
  outputs:production_recipe_outputs(id, stock_item_id, expected_qty, ref_value, sort_order)
`;

function mapProductionRecipeFromDb(row) {
  const sortLines = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0);
  return {
    id:    row.id,
    name:  row.name,
    notes: row.notes,
    storage: row.storage || "refrigerado",
    shelfDays: row.shelf_life_days != null ? Number(row.shelf_life_days) : null,
    teamIds: row.team_ids || [],
    shelfFrozenDays: row.shelf_life_frozen_days != null ? Number(row.shelf_life_frozen_days) : null,
    inputs: (row.inputs || []).slice().sort(sortLines).map((it) => ({
      itemId: it.stock_item_id, qty: Number(it.qty) || 0, unit: it.unit,
    })),
    outputs: (row.outputs || []).slice().sort(sortLines).map((it) => ({
      itemId: it.stock_item_id,
      expectedQty: it.expected_qty != null ? Number(it.expected_qty) : null,
      refValue: it.ref_value != null ? Number(it.ref_value) : null,
    })),
  };
}

async function dbListProductionRecipes(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, source: "mock", error: null };
  const { data, error } = await _client.from("production_recipes")
    .select(_PROD_RECIPE_FIELDS)
    .eq("tenant_id", tenantId)
    .order("name", { ascending: true });
  if (error) return { data: null, source: "mock", error };
  return { data: (data || []).map(mapProductionRecipeFromDb), source: "db", error: null };
}

// Cria/atualiza receita (id nulo = criar). Substitui todas as linhas.
async function dbSaveProductionRecipe(tenantId, recipe) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  let recipeId = recipe.id || null;
  const head = {
    name: recipe.name, notes: recipe.notes || null,
    storage: recipe.storage || "refrigerado",
    team_ids: recipe.teamIds || [],
    shelf_life_days: Number(recipe.shelfDays) > 0 ? Math.round(Number(recipe.shelfDays)) : null,
    shelf_life_frozen_days: Number(recipe.shelfFrozenDays) > 0 ? Math.round(Number(recipe.shelfFrozenDays)) : null,
  };
  if (recipeId) {
    const { error } = await _client.from("production_recipes").update(head).eq("id", recipeId);
    if (error) return { data: null, error };
    const d1 = await _client.from("production_recipe_inputs").delete().eq("recipe_id", recipeId);
    if (d1.error) return { data: null, error: d1.error };
    const d2 = await _client.from("production_recipe_outputs").delete().eq("recipe_id", recipeId);
    if (d2.error) return { data: null, error: d2.error };
  } else {
    const { data, error } = await _client.from("production_recipes")
      .insert({ tenant_id: tenantId, ...head })
      .select("id").single();
    if (error) return { data: null, error };
    recipeId = data.id;
  }
  const inputRows = (recipe.inputs || []).map((it, i) => ({
    recipe_id: recipeId, stock_item_id: it.itemId,
    qty: Number(it.qty) || 0, unit: it.unit || "un", sort_order: i,
  }));
  if (inputRows.length > 0) {
    const { error } = await _client.from("production_recipe_inputs").insert(inputRows);
    if (error) return { data: { id: recipeId }, error };
  }
  const outputRows = (recipe.outputs || []).map((it, i) => ({
    recipe_id: recipeId, stock_item_id: it.itemId,
    expected_qty: it.expectedQty != null && Number(it.expectedQty) > 0 ? Number(it.expectedQty) : null,
    ref_value: Number(it.refValue) > 0 ? Number(it.refValue) : null,
    sort_order: i,
  }));
  if (outputRows.length > 0) {
    const { error } = await _client.from("production_recipe_outputs").insert(outputRows);
    if (error) return { data: { id: recipeId }, error };
  }
  return { data: { id: recipeId }, error: null };
}

async function dbDeleteProductionRecipe(recipeId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("production_recipes")
    .delete().eq("id", recipeId).select("id");
  if (error) return { error };
  if (!data || data.length === 0) {
    return { error: new Error("Sem permissão para excluir esta receita (ou ela já não existe)") };
  }
  return { error: null };
}

// ---------- Equipes da cozinha -----------------------------------------
async function dbListProductionTeams(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("production_teams")
    .select("id, name, sort_order").eq("tenant_id", tenantId).eq("is_active", true)
    .order("sort_order").order("created_at");
  return { data: (data || []).map((r) => ({ id: r.id, name: r.name, sort: r.sort_order })), error: error || null };
}

// id nulo = criar. active false tira de uso sem apagar o histórico.
async function dbSaveProductionTeam(tenantId, { id, name, sort, active }) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const patch = {};
  if (name !== undefined) patch.name = name.trim();
  if (sort !== undefined) patch.sort_order = sort;
  if (active !== undefined) patch.is_active = active;
  const q = id
    ? _client.from("production_teams").update(patch).eq("id", id).eq("tenant_id", tenantId)
    : _client.from("production_teams").insert({ tenant_id: tenantId, ...patch });
  const { data, error } = await q.select("id").maybeSingle();
  if (error?.code === "23505") return { error: new Error("já existe uma equipe com esse nome") };
  if (error) return { error };
  return { data, error: data ? null : new Error("sem permissão para mudar equipes") };
}

// ---------- Agenda, lotes e demanda ------------------------------------
async function dbListProductionSchedules(tenantId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("production_schedules")
    .select("id, recipe_id, weekday, batches").eq("tenant_id", tenantId);
  if (error) return { data: [], error };
  return { data: (data || []).map((r) => ({ id: r.id, recipeId: r.recipe_id, weekday: r.weekday, batches: Number(r.batches) || 0 })), error: null };
}

// batches 0 (ou vazio) tira a receita daquele dia.
async function dbSetProductionSchedule(tenantId, recipeId, weekday, batches) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  if (!(Number(batches) > 0)) {
    const { error } = await _client.from("production_schedules").delete()
      .eq("tenant_id", tenantId).eq("recipe_id", recipeId).eq("weekday", weekday);
    return { error };
  }
  const { error } = await _client.from("production_schedules").upsert(
    { tenant_id: tenantId, recipe_id: recipeId, weekday, batches: Number(batches) },
    { onConflict: "recipe_id,weekday" });
  return { error };
}

const _LOT_FIELDS = "id, stock_item_id, code, source, production_order_id, transfer_id, origin_name, qty_initial, qty_left, made_at, expires_at, storage, responsible_name";
function mapStockLotFromDb(r) {
  return {
    id: r.id, itemId: r.stock_item_id, code: r.code, source: r.source,
    orderId: r.production_order_id, transferId: r.transfer_id, originName: r.origin_name,
    qtyInitial: Number(r.qty_initial) || 0, qtyLeft: Number(r.qty_left) || 0,
    madeAt: r.made_at, expiresAt: r.expires_at, storage: r.storage, responsible: r.responsible_name,
  };
}

// open = só o que ainda tem saldo. A lista completa pagina (PostgREST corta em 1000).
async function dbListStockLots(tenantId, { open = true, limit = 1000 } = {}) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const rows = [];
  for (let from = 0; from < limit; from += 1000) {
    let q = _client.from("stock_lots").select(_LOT_FIELDS).eq("tenant_id", tenantId);
    if (open) q = q.gt("qty_left", 0);
    const { data, error } = await q.order("made_at", { ascending: false }).order("id")
      .range(from, Math.min(from + 1000, limit) - 1);
    if (error) return { data: [], error };
    rows.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return { data: rows.map(mapStockLotFromDb), error: null };
}

async function dbListLotsByOrder(orderId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("stock_lots").select(_LOT_FIELDS)
    .eq("production_order_id", orderId).order("code");
  return { data: (data || []).map(mapStockLotFromDb), error: error || null };
}

// Rastro do lote: para onde foi cada porção. Resolve requisição → marca e
// transferência → unidade, que é o que se precisa saber num recolhimento.
async function dbTraceStockLot(lotId) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const { data, error } = await _client.from("stock_lot_moves")
    .select("qty, created_at, movement:stock_movements(kind, reference_type, reference_id, operation_id, notes, performed_at, loss_reason)")
    .eq("lot_id", lotId).order("created_at", { ascending: true });
  if (error) return { data: [], error };
  const moves = (data || []).map((r) => ({
    qty: Number(r.qty) || 0, at: r.movement?.performed_at || r.created_at, kind: r.movement?.kind,
    refType: r.movement?.reference_type || null, refId: r.movement?.reference_id || null,
    operationId: r.movement?.operation_id || null, notes: r.movement?.notes || "",
    lossReason: r.movement?.loss_reason || null, toName: null, refCode: null,
  }));
  const ids = (t) => [...new Set(moves.filter((m) => m.refType === t).map((m) => m.refId))];
  const [tr, kr] = await Promise.all([
    ids("supply_transfer").length ? _client.from("supply_transfers").select("id, code, to_name").in("id", ids("supply_transfer")) : { data: [] },
    ids("kitchen_request").length ? _client.from("kitchen_requests").select("id, code").in("id", ids("kitchen_request")) : { data: [] },
  ]);
  const t = new Map((tr.data || []).map((r) => [r.id, r]));
  const k = new Map((kr.data || []).map((r) => [r.id, r]));
  for (const m of moves) {
    if (t.has(m.refId)) { m.toName = t.get(m.refId).to_name; m.refCode = t.get(m.refId).code; }
    if (k.has(m.refId)) m.refCode = k.get(m.refId).code;
  }
  return { data: moves, error: null };
}

// Descarte de um lote. Vira perda no Estoque, com motivo: aparece em Desperdícios.
async function dbDiscardStockLot(tenantId, lot, { qty, reason, unitCost, notes }, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("stock_movements").insert({
    tenant_id: tenantId, stock_item_id: lot.itemId, lot_id: lot.id,
    kind: reason === "vencido" ? "expiration" : "loss", loss_reason: reason,
    qty: -Math.abs(Number(qty) || 0), unit_cost: Number(unitCost) || null,
    notes: `Lote ${lot.code}${notes ? ` · ${notes}` : ""}`, performed_by: userId || null,
  });
  return { error };
}

// Quem está esperando produto: requisições da cozinha ainda não entregues e
// pedidos de unidades ainda não despachados. itemIds limita aos produzidos.
async function dbProductionDemand(tenantId, itemIds) {
  if (!isDbOnline() || !_client) return { data: [], error: null };
  const wanted = new Set(itemIds || []);
  const [kr, sr, sent] = await Promise.all([
    _client.from("kitchen_requests")
      .select("id, code, requested_at, operation:operations(name), items:kitchen_request_items(stock_item_id, qty, separated_qty)")
      .eq("tenant_id", tenantId).in("status", ["pending", "approved", "separated"]).limit(500),
    _client.from("supply_requests")
      .select("id, code, requester_name, delivery_date, items:supply_request_items(supplier_item_id, qty)")
      .eq("supplier_tenant_id", tenantId).in("status", ["pending", "approved"]).limit(500),
    _client.from("supply_transfers").select("request_id")
      .eq("from_tenant_id", tenantId).eq("status", "sent").not("request_id", "is", null).limit(500),
  ]);
  const error = kr.error || sr.error || sent.error;
  if (error) return { data: [], error };
  const gone = new Set((sent.data || []).map((r) => r.request_id));
  const out = [];
  for (const r of kr.data || []) for (const it of r.items || []) {
    if (wanted.has(it.stock_item_id)) out.push({ itemId: it.stock_item_id, qty: Number(it.separated_qty ?? it.qty) || 0, kind: "kitchen", who: r.operation?.name || "Cozinha", code: r.code, due: null });
  }
  for (const r of sr.data || []) {
    if (gone.has(r.id)) continue;
    for (const it of r.items || []) {
      if (wanted.has(it.supplier_item_id)) out.push({ itemId: it.supplier_item_id, qty: Number(it.qty) || 0, kind: "unit", who: r.requester_name || "Unidade", code: r.code, due: r.delivery_date });
    }
  }
  return { data: out, error: null };
}

// Passa um item que já existe para "produzido aqui": grava o peso da porção,
// mínimo e máximo, e acerta o saldo com a contagem (ajuste de inventário).
async function dbAdoptProducedItem(tenantId, item, { counted, portionQty, reorder, max }, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const patch = { item_kind: "transformed" };
  if (portionQty != null) { patch.portion_qty = portionQty > 0 ? portionQty : null; patch.portion_unit = "kg"; }
  if (reorder != null) patch.reorder_point = Number(reorder) || 0;
  if (max != null) patch.max_qty = Number(max) > 0 ? Number(max) : null;
  const { data, error } = await _client.from("stock_items").update(patch)
    .eq("id", item.id).select("id, current_qty").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Sem permissão para alterar itens do Estoque") };
  if (counted == null) return { error: null };
  const delta = Number(counted) - Number(data.current_qty);
  if (Math.abs(delta) < 0.0001) return { error: null };
  const { error: mErr } = await _client.from("stock_movements").insert({
    tenant_id: tenantId, stock_item_id: item.id, kind: "adjust", qty: delta,
    notes: "Contagem ao passar o item para Produção", performed_by: userId || null,
  });
  return { error: mErr };
}

// =====================================================================
// REDE DE SUPRIMENTOS (módulo 'distribution')
// Rede = central de distribuição + tenants membros. Transferências mudam de
// status por UPDATE simples — triggers SECURITY DEFINER no banco fazem os
// efeitos (baixa/entrada, ledger de gastos, lançamentos financeiros).
// =====================================================================

// Checagem leve pro Sidebar: o tenant participa (ou foi convidado) de alguma
// rede como membro? Evita chamar a RPC pesada só pra decidir visibilidade.
async function dbSupplyMembershipStatus(tenantId) {
  if (!isDbOnline() || !_client) return { data: { member: false }, error: null };
  const { data, error } = await _client.from("supply_members")
    .select("status")
    .eq("member_tenant_id", tenantId)
    .in("status", ["invited", "active"])
    .limit(1);
  if (error) return { data: { member: false }, error };
  return { data: { member: (data || []).length > 0 }, error: null };
}

// Visão geral da rede do tenant (como central e/ou membro) via RPC.
async function dbSupplyOverview(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_network_overview", { p_tenant: tenantId });
  if (error) return { data: null, error };
  return { data, error: null };
}

async function dbSupplyLookupByCode(centralId, code) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_lookup_tenant_by_code", { p_central: centralId, p_code: code });
  if (error) return { data: null, error };
  return { data: (Array.isArray(data) && data[0]) || null, error: null };
}

async function dbSupplyInvite(centralId, code) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_invite_tenant", { p_central: centralId, p_code: code });
  return { error };
}

async function dbSupplyRespondInvite(centralId, memberId, accept) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_respond_invite", { p_central: centralId, p_member: memberId, p_accept: !!accept });
  return { error };
}

async function dbSupplyRemoveMember(centralId, memberId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_remove_member", { p_central: centralId, p_member: memberId });
  return { error };
}

// Catálogo do fornecedor (id/nome/unidade — sem custo nem saldo).
async function dbSupplyCatalog(viewerId, supplierId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_list_catalog", { p_viewer: viewerId, p_supplier: supplierId });
  if (error) return { data: null, error };
  return {
    data: (data || []).map((r) => ({
      id: r.item_id, name: r.name, unit: r.unit, itemKind: r.item_kind,
      category: r.category_name, portionQty: r.portion_qty != null ? Number(r.portion_qty) : null,
      portionUnit: r.portion_unit,
    })),
    error: null,
  };
}

const _SUPPLY_TRANSFER_FIELDS = `
  id, central_tenant_id, from_tenant_id, to_tenant_id, from_name, to_name, code, status,
  request_id, direct_to_kitchen, receive_operation_id, total_value, notes, delivery_date,
  received_value, divergence_value, divergence_notes,
  created_at, sent_at, received_at,
  items:supply_transfer_items(id, from_item_id, to_item_id, display_name, item_kind, category_name,
    qty, unit, unit_cost, portion_qty, portion_unit, sort_order,
    direct_to_kitchen, receive_operation_id, received_qty, divergence_reason,
    ordered_qty, lot_id, picked_at)
`;

function mapSupplyTransferFromDb(row) {
  const items = (row.items || []).slice()
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((it) => ({
      id: it.id, fromItemId: it.from_item_id, toItemId: it.to_item_id,
      name: it.display_name, itemKind: it.item_kind, category: it.category_name,
      qty: Number(it.qty) || 0, unit: it.unit, unitCost: Number(it.unit_cost) || 0,
      portionQty: it.portion_qty != null ? Number(it.portion_qty) : null,
      portionUnit: it.portion_unit,
      directToKitchen: it.direct_to_kitchen === true,
      receiveOperationId: it.receive_operation_id || null,
      // null = não conferido no recebimento (assume o enviado)
      receivedQty: it.received_qty != null ? Number(it.received_qty) : null,
      divergenceReason: it.divergence_reason || null,
      orderedQty: it.ordered_qty != null ? Number(it.ordered_qty) : null,
      lotId: it.lot_id || null,
      pickedAt: it.picked_at || null,
    }));
  return {
    id: row.id,
    centralId: row.central_tenant_id,
    fromTenantId: row.from_tenant_id,
    toTenantId: row.to_tenant_id,
    fromName: row.from_name,
    toName: row.to_name,
    code: row.code || row.id?.slice(0, 8),
    status: row.status,
    requestId: row.request_id,
    deliveryDate: row.delivery_date || null,
    // Flag da transferência (linhas antigas) OU qualquer item marcado — usado só
    // pra exibição; o efeito no recebimento é decidido item a item.
    directToKitchen: !!row.direct_to_kitchen || items.some((it) => it.directToKitchen),
    receiveOperationId: row.receive_operation_id,
    totalValue: row.total_value != null ? Number(row.total_value) : null,
    // Valor conferido no recebimento — é o que foi cobrado (ledger/financeiro).
    receivedValue: row.received_value != null ? Number(row.received_value) : null,
    divergenceValue: Number(row.divergence_value) || 0,
    divergenceNotes: row.divergence_notes || null,
    notes: row.notes,
    createdAt: row.created_at, sentAt: row.sent_at, receivedAt: row.received_at,
    items,
    estValue: row.total_value != null
      ? Number(row.total_value)
      : items.reduce((s, it) => s + it.qty * it.unitCost, 0),
  };
}

async function dbSupplyListTransfers(tenantId, { limit = 300 } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_transfers")
    .select(_SUPPLY_TRANSFER_FIELDS)
    .or(`from_tenant_id.eq.${tenantId},to_tenant_id.eq.${tenantId},central_tenant_id.eq.${tenantId}`)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return { data: null, error };
  return { data: (data || []).map(mapSupplyTransferFromDb), error: null };
}

// Unidade de destino de cada transferência: { [transferId]: { name, tenantId } }.
// Usado pelo painel do insumo para quebrar o consumo da rede por unidade em vez
// de somar tudo numa linha só. A RLS de supply_transfers já libera o remetente.
async function dbSupplyTransferDestinations(ids) {
  const uniq = Array.from(new Set((ids || []).filter(Boolean)));
  if (!isDbOnline() || !_client || uniq.length === 0) return { data: {}, error: null };
  const { data, error } = await _client.from("supply_transfers")
    .select("id, to_name, to_tenant_id")
    .in("id", uniq);
  if (error) return { data: {}, error };
  const map = {};
  for (const r of data || []) map[r.id] = { name: r.to_name || "—", tenantId: r.to_tenant_id || null };
  return { data: map, error: null };
}

// Cria transferência em rascunho. items: [{fromItemId, name, qty, unit, orderedQty, pickedAt}]
async function dbSupplyCreateTransfer(t) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: { session } = {} } = await _client.auth.getSession();
  const { data: row, error } = await _client.from("supply_transfers").insert({
    central_tenant_id: t.centralId,
    from_tenant_id:    t.fromTenantId,
    to_tenant_id:      t.toTenantId,
    request_id:        t.requestId || null,
    delivery_date:     t.deliveryDate || null,
    notes:             t.notes || null,
    created_by:        session?.user?.id || null,
  }).select("id, code").single();
  if (error) return { data: null, error };
  const itemRows = (t.items || []).map((it, i) => ({
    transfer_id:  row.id,
    from_item_id: it.fromItemId,
    display_name: it.name,
    qty:          Number(it.qty) || 0,
    ordered_qty:  it.orderedQty != null ? Number(it.orderedQty) : null,
    picked_at:    it.pickedAt || null,
    unit:         it.unit || "un",
    sort_order:   i,
  }));
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("supply_transfer_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }
  return { data: row, error: null };
}

// Grava uma linha da separação (quantidade, lote escolhido, conferida ou não).
async function dbSupplyPickItem(itemId, { qty, lotId, picked }) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_transfer_items")
    .update({ qty: Number(qty) || 0, lot_id: lotId || null, picked_at: picked ? new Date().toISOString() : null })
    .eq("id", itemId).select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Item não encontrado nesta carga (recarregue)") };
  return { error: null };
}

async function dbSupplyAddTransferItems(transferId, items, fromOrder = 0) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.from("supply_transfer_items").insert((items || []).map((it, i) => ({
    transfer_id: transferId, from_item_id: it.fromItemId, display_name: it.name,
    qty: Number(it.qty) || 0, unit: it.unit || "un", sort_order: fromOrder + i,
  })));
  return { error };
}

// draft → sent (trigger: guard de saldo + baixa no remetente + total)
async function dbSupplySendTransfer(id, userId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_transfers")
    .update({ status: "sent", sent_at: new Date().toISOString(), sent_by: userId || null })
    .eq("id", id).eq("status", "draft")
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Transferência não está mais em rascunho (recarregue)") };
  return { error: null };
}

// sent → received. O destino de cada item é resolvido pelo trigger do banco
// (vínculo memorizado → equivalente por nome+unidade → cria o item); o
// destinatário não escolhe. items: [{ itemId, direct, operationId, receivedQty, reason }].
// O "direto na cozinha" é linha a linha e fica memorizado no item do estoque;
// `receivedQty` é a conferência (null = recebeu o que foi enviado) e o que
// diferir vira divergência — a entrada no estoque e a cobrança seguem o que chegou.
async function dbSupplyReceiveTransfer(transfer, { items, notes } = {}) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const payload = (items || []).map((it) => ({
    itemId: it.itemId,
    direct: !!it.direct,
    operationId: it.operationId || null,
    receivedQty: it.receivedQty != null ? String(it.receivedQty) : null,
    reason: it.reason || null,
  }));
  const { error } = await _client.rpc("supply_receive_transfer", {
    p_transfer: transfer.id, p_items: payload, p_notes: notes || null,
  });
  return { error };
}

// Divergências de recebimento da rede: linhas conferidas com diferença +
// os recebimentos do período (denominador do % de divergência). Alimenta a
// conta de cada unidade (Distribuição) e o Resultado da Produção.
async function dbSupplyDivergences(tenantId, { limit = 3000 } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const scope = `from_tenant_id.eq.${tenantId},to_tenant_id.eq.${tenantId},central_tenant_id.eq.${tenantId}`;
  // PostgREST corta em 1000 linhas mesmo com .limit() maior — pagina via .range().
  const page = async (table, select, only) => {
    const PAGE = 1000;
    const rows = [];
    for (let offset = 0; offset < limit; offset += PAGE) {
      let q = _client.from(table).select(select).or(scope);
      if (only) q = q.eq(only[0], only[1]);
      const { data, error } = await q
        .order("received_at", { ascending: false })
        .range(offset, Math.min(offset + PAGE, limit) - 1);
      if (error) return { rows: null, error };
      rows.push(...(data || []));
      if (!data || data.length < Math.min(PAGE, limit - offset)) break;
    }
    return { rows, error: null };
  };

  const [lineRes, recRes] = await Promise.all([
    page("supply_divergence_lines", "*"),
    page("supply_transfers",
      "id, code, central_tenant_id, from_tenant_id, to_tenant_id, from_name, to_name, received_at, total_value, received_value, divergence_value",
      ["status", "received"]),
  ]);
  if (lineRes.error) return { data: null, error: lineRes.error };
  if (recRes.error)  return { data: null, error: recRes.error };

  return {
    data: {
      lines: (lineRes.rows || []).map((r) => ({
        id: r.item_id, transferId: r.transfer_id, code: r.code,
        centralId: r.central_tenant_id, fromTenantId: r.from_tenant_id, toTenantId: r.to_tenant_id,
        fromName: r.from_name, toName: r.to_name, receivedAt: r.received_at,
        name: r.display_name, unit: r.unit,
        sentQty: Number(r.sent_qty) || 0, receivedQty: Number(r.received_qty) || 0,
        deltaQty: Number(r.delta_qty) || 0, unitCost: Number(r.unit_cost) || 0,
        deltaValue: Number(r.delta_value) || 0,
        reason: r.divergence_reason || null, notes: r.divergence_notes || null,
      })),
      receipts: (recRes.rows || []).map((r) => ({
        id: r.id, code: r.code,
        centralId: r.central_tenant_id, fromTenantId: r.from_tenant_id, toTenantId: r.to_tenant_id,
        fromName: r.from_name, toName: r.to_name, receivedAt: r.received_at,
        sentValue: Number(r.total_value) || 0,
        receivedValue: r.received_value != null ? Number(r.received_value) : Number(r.total_value) || 0,
        divergenceValue: Number(r.divergence_value) || 0,
      })),
    },
    error: null,
  };
}

// Vínculos "item da central → item daqui" desta rede. Usado no recebimento p/
// mostrar o destino real (o catálogo da central pode apontar p/ outro insumo).
async function dbSupplyItemLinks(centralId, toTenantId) {
  if (!isDbOnline() || !_client) return { data: {}, error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_item_links")
    .select("from_item_id, to_item_id")
    .eq("central_tenant_id", centralId)
    .eq("to_tenant_id", toTenantId);
  if (error) return { data: {}, error };
  const map = {};
  (data || []).forEach((r) => { map[r.from_item_id] = r.to_item_id; });
  return { data: map, error: null };
}

async function dbSupplyCancelTransfer(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_transfers")
    .update({ status: "cancelled" })
    .eq("id", id).in("status", ["draft", "sent"])
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Transferência não pode mais ser cancelada (recarregue)") };
  return { error: null };
}

async function dbSupplyDeleteTransfer(id) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_transfers")
    .delete().eq("id", id).select("id");
  if (error) return { error };
  if (!data || data.length === 0) return { error: new Error("Sem permissão para excluir (ou já não existe)") };
  return { error: null };
}

const _SUPPLY_REQUEST_FIELDS = `
  id, central_tenant_id, requester_tenant_id, supplier_tenant_id, requester_name, supplier_name,
  code, status, notes, rejection_reason, requested_at, responded_at, created_at, delivery_date, is_auto, printed_at,
  items:supply_request_items(id, supplier_item_id, display_name, qty, unit, sort_order)
`;

function mapSupplyRequestFromDb(row) {
  return {
    id: row.id,
    centralId: row.central_tenant_id,
    requesterTenantId: row.requester_tenant_id,
    supplierTenantId: row.supplier_tenant_id,
    requesterName: row.requester_name,
    supplierName: row.supplier_name,
    code: row.code || row.id?.slice(0, 8),
    status: row.status,
    notes: row.notes,
    rejectionReason: row.rejection_reason,
    deliveryDate: row.delivery_date || null,
    requestedAt: row.requested_at,
    respondedAt: row.responded_at,
    isAuto: !!row.is_auto,
    printedAt: row.printed_at || null,
    items: (row.items || []).slice()
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      .map((it) => ({
        id: it.id, supplierItemId: it.supplier_item_id, name: it.display_name,
        qty: Number(it.qty) || 0, unit: it.unit,
      })),
  };
}

async function dbSupplyListRequests(tenantId, { limit = 300 } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_requests")
    .select(_SUPPLY_REQUEST_FIELDS)
    .or(`requester_tenant_id.eq.${tenantId},supplier_tenant_id.eq.${tenantId},central_tenant_id.eq.${tenantId}`)
    .order("requested_at", { ascending: false })
    .limit(limit);
  if (error) return { data: null, error };
  return { data: (data || []).map(mapSupplyRequestFromDb), error: null };
}

// Pedidos que esta central tem para atender, com as cargas de cada um: os abertos e os
// concluídos hoje. Alimenta o quadro de Requisições (supplyCards em lib-supply-load.js).
async function dbSupplyListIncoming(tenantId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("Sem conexão") };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const { data, error } = await _client.from("supply_requests")
    .select(`${_SUPPLY_REQUEST_FIELDS}, transfers:supply_transfers(${_SUPPLY_TRANSFER_FIELDS})`)
    .eq("supplier_tenant_id", tenantId)
    .or(`status.in.(pending,approved),and(status.eq.fulfilled,updated_at.gte."${today.toISOString()}")`)
    .order("requested_at", { ascending: true })
    .limit(200);
  if (error) return { data: null, error };
  return { data: (data || []).map((r) => ({ ...mapSupplyRequestFromDb(r), transfers: (r.transfers || []).map(mapSupplyTransferFromDb) })), error: null };
}

// Cria solicitação. items: [{supplierItemId, name, qty, unit}]
async function dbSupplyCreateRequest(r) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data: row, error } = await _client.from("supply_requests").insert({
    central_tenant_id:   r.centralId,
    requester_tenant_id: r.requesterId,
    supplier_tenant_id:  r.supplierId,
    delivery_date:       r.deliveryDate || null,
    notes:               r.notes || null,
  }).select("id, code").single();
  if (error) return { data: null, error };
  const itemRows = (r.items || []).map((it, i) => ({
    request_id:       row.id,
    supplier_item_id: it.supplierItemId,
    display_name:     it.name,
    qty:              Number(it.qty) || 0,
    unit:             it.unit || "un",
    sort_order:       i,
  }));
  if (itemRows.length > 0) {
    const { error: iErr } = await _client.from("supply_request_items").insert(itemRows);
    if (iErr) return { data: row, error: iErr };
  }
  return { data: row, error: null };
}

// Pedido ainda não separado pode ser corrigido: troca itens, entrega e recado.
async function dbSupplyUpdateRequest(id, r) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { data, error } = await _client.from("supply_requests")
    .update({ delivery_date: r.deliveryDate || null, notes: r.notes || null })
    .eq("id", id).eq("status", "pending").select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("A central já começou a separar este pedido") };
  const del = await _client.from("supply_request_items").delete().eq("request_id", id);
  if (del.error) return { error: del.error };
  const { error: iErr } = await _client.from("supply_request_items").insert((r.items || []).map((it, i) => ({
    request_id: id, supplier_item_id: it.supplierItemId, display_name: it.name,
    qty: Number(it.qty) || 0, unit: it.unit || "un", sort_order: i,
  })));
  return { error: iErr };
}

// approve/reject (fornecedor) · cancel (solicitante). Trigger valida os lados.
async function dbSupplyUpdateRequestStatus(id, status, { reason, userId } = {}) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const update = { status };
  if (status === "rejected") update.rejection_reason = reason || null;
  if (status === "approved" || status === "rejected") {
    update.responded_at = new Date().toISOString();
    update.responded_by = userId || null;
  }
  const { data, error } = await _client.from("supply_requests")
    .update(update).eq("id", id)
    .select("id").maybeSingle();
  if (error) return { error };
  if (!data) return { error: new Error("Solicitação não encontrada (ou sem permissão)") };
  return { error: null };
}

// Extrato de gastos. Como membro: só os próprios; como central: rede toda.
async function dbSupplyListLedger(tenantId, { centralId = null, limit = 500 } = {}) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  let q = _client.from("supply_ledger_entries")
    .select("id, central_tenant_id, tenant_id, delta, kind, transfer_id, notes, created_at")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (centralId) q = q.eq("central_tenant_id", centralId);
  q = q.or(`tenant_id.eq.${tenantId},central_tenant_id.eq.${tenantId}`);
  const { data, error } = await q;
  if (error) return { data: null, error };
  return {
    data: (data || []).map((r) => ({
      id: r.id, centralId: r.central_tenant_id, tenantId: r.tenant_id,
      delta: Number(r.delta) || 0, kind: r.kind, transferId: r.transfer_id,
      notes: r.notes, createdAt: r.created_at,
    })),
    error: null,
  };
}

async function dbSupplyLedgerAdjust(centralId, tenantId, delta, notes) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_ledger_adjust", {
    p_central: centralId, p_tenant: tenantId, p_delta: delta, p_notes: notes || null,
  });
  return { error };
}

// ---------------------------------------------------------------------
// Catálogo de abastecimento (cadeia de suprimentos)
// A central define quais itens cada unidade recebe; o item nasce no estoque
// da unidade e passa a ser gerido pela central (mín/máx/auto). Tudo cruza
// tenants — por isso só RPC SECURITY DEFINER, nunca query direta.
// ---------------------------------------------------------------------
const _supNum = (v) => (v == null ? null : Number(v));

// Painel de unidades: saúde do estoque, cobertura, gasto e pendências.
async function dbSupplyUnitsSummary(centralId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_units_summary", { p_central: centralId });
  if (error) return { data: null, error };
  return {
    data: (data || []).map((r) => ({
      tenantId: r.unit_tenant_id,
      name: r.name,
      items: r.items_count || 0,
      out: r.out_count || 0,
      below: r.below_count || 0,
      ok: r.ok_count || 0,
      stockValue: Number(r.stock_value) || 0,
      coverageDays: _supNum(r.coverage_days),
      soonestDays: _supNum(r.soonest_days),
      inTransit: r.in_transit || 0,
      pendingRequests: r.pending_requests || 0,
      lastTransferAt: r.last_transfer_at,
      spend30d: Number(r.spend30d) || 0,
      balance: Number(r.balance) || 0,
    })),
    error: null,
  };
}

// Catálogo + estoque de uma unidade (visão da central).
async function dbSupplyUnitAssortment(centralId, unitId) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_unit_assortment", { p_central: centralId, p_unit: unitId });
  if (error) return { data: null, error };
  return {
    data: (data || []).map((r) => ({
      unitItemId: r.unit_item_id,
      centralItemId: r.central_item_id,
      name: r.name,
      unit: r.unit,
      itemKind: r.item_kind,
      category: r.category_name,
      isActive: r.is_active !== false,
      qty: Number(r.current_qty) || 0,
      reorder: Number(r.reorder_point) || 0,
      max: _supNum(r.max_qty),
      autoMinMode: r.auto_min_mode || "off",
      cost: Number(r.unit_cost) || 0,
      usage30d: Number(r.usage30d) || 0,
      inTransit: Number(r.in_transit_qty) || 0,
      centralQty: Number(r.central_qty) || 0,
      centralCost: Number(r.central_cost) || 0,
      lastReceivedAt: r.last_received_at,
    })),
    error: null,
  };
}

// items: [{ centralItemId, min, max, autoMode }]
async function dbSupplyAssortmentAdd(centralId, unitId, items) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const payload = (items || []).map((it) => ({
    centralItemId: it.centralItemId,
    min: Number(it.min) || 0,
    max: it.max != null && it.max !== "" ? Number(it.max) : null,
    autoMode: it.autoMode || "off",
  }));
  const { data, error } = await _client.rpc("supply_assortment_add", {
    p_central: centralId, p_unit: unitId, p_items: payload,
  });
  if (error) return { data: null, error };
  return { data: Number(data) || 0, error: null };
}

async function dbSupplyAssortmentSet(centralId, unitId, unitItemId, { min, max, autoMode }) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_assortment_set", {
    p_central: centralId, p_unit: unitId, p_unit_item: unitItemId,
    p_min: Number(min) || 0,
    p_max: max != null && max !== "" ? Number(max) : null,
    p_auto_mode: autoMode || "off",
  });
  return { error };
}

async function dbSupplyAssortmentRemove(centralId, unitId, unitItemId) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_assortment_remove", {
    p_central: centralId, p_unit: unitId, p_unit_item: unitItemId,
  });
  return { error };
}

// Combinado de entrega de cada unidade: dias (0=dom … 6=sáb) e até quando pedir.
// { [unitTenantId]: { loadDays, cutoffDays, cutoffTime } }
async function dbSupplyDelivery(centralId, unitId = null) {
  if (!isDbOnline() || !_client) return { data: {}, error: new Error("DB offline") };
  let q = _client.from("supply_members")
    .select("member_tenant_id, load_days, order_cutoff_days, order_cutoff_time, auto_request")
    .eq("central_tenant_id", centralId);
  if (unitId) q = q.eq("member_tenant_id", unitId);
  const { data, error } = await q;
  if (error) return { data: {}, error };
  const map = {};
  for (const r of data || []) map[r.member_tenant_id] = {
    loadDays: (r.load_days || []).map(Number),
    cutoffDays: Number(r.order_cutoff_days) || 0,
    cutoffTime: r.order_cutoff_time ? String(r.order_cutoff_time).slice(0, 5) : null,
    auto: !!r.auto_request,
  };
  return { data: map, error: null };
}

async function dbSupplySetDelivery(centralId, unitId, { loadDays, cutoffDays, cutoffTime, auto }) {
  if (!isDbOnline() || !_client) return { error: new Error("DB offline") };
  const { error } = await _client.rpc("supply_set_delivery", {
    p_central: centralId, p_unit: unitId, p_days: loadDays || [],
    p_cutoff_days: Number(cutoffDays) || 0, p_cutoff_time: cutoffTime || "", p_auto: !!auto,
  });
  return { error };
}

// Itens que a unidade recebe da central, com saldo, consumo, a caminho e já pedido.
async function dbSupplyOrderLines(centralId, unitId) {
  if (!isDbOnline() || !_client) return { data: [], error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_order_lines", { p_central: centralId, p_unit: unitId });
  if (error) return { data: [], error };
  return {
    data: (data || []).map((r) => ({
      unitItemId: r.unit_item_id, centralItemId: r.central_item_id, name: r.name, unit: r.unit,
      itemKind: r.item_kind, category: r.category_name,
      qty: Number(r.current_qty) || 0, reorder: Number(r.reorder_point) || 0, max: _supNum(r.max_qty),
      usage30d: Number(r.usage30d) || 0, inTransit: Number(r.in_transit_qty) || 0,
      ordered: Number(r.ordered_qty) || 0, cost: Number(r.unit_cost) || 0,
    })),
    error: null,
  };
}

// Reposição sugerida (abaixo do mínimo → completa até o máximo, descontando
// o que já está em trânsito). unitId opcional filtra uma unidade.
async function dbSupplyReplenishment(centralId, unitId = null) {
  if (!isDbOnline() || !_client) return { data: null, error: new Error("DB offline") };
  const { data, error } = await _client.rpc("supply_replenishment", { p_central: centralId, p_unit: unitId });
  if (error) return { data: null, error };
  return {
    data: (data || []).map((r) => ({
      tenantId: r.unit_tenant_id,
      tenantName: r.unit_name,
      unitItemId: r.unit_item_id,
      centralItemId: r.central_item_id,
      name: r.name,
      unit: r.unit,
      qty: Number(r.current_qty) || 0,
      reorder: Number(r.reorder_point) || 0,
      max: _supNum(r.max_qty),
      inTransit: Number(r.in_transit_qty) || 0,
      suggested: Number(r.suggested_qty) || 0,
      centralQty: Number(r.central_qty) || 0,
      centralCost: Number(r.central_cost) || 0,
      usage30d: Number(r.usage30d) || 0,
      coverageDays: _supNum(r.coverage_days),
    })),
    error: null,
  };
}

// =====================================================================
// Exposição global
// =====================================================================
Object.assign(window, {
  initSupabase, getSupabaseClient, getDbState, getDbError, isDbOnline, useDbStatus,
  dbOrMock, dbSignIn, dbSignOut, dbGetSession, dbGetCurrentContext, dbResetPassword, dbUpdatePassword,
  dbGetUserTheme, dbSaveUserTheme,
  dbGetActiveTenant, dbSetActiveTenant,
  dbListOperations, dbInsertOperation, dbUpdateOperation, dbDeleteOperation,
  dbListOperationShifts, dbInsertOperationShift, dbUpdateOperationShift, dbDeleteOperationShift,
  dbListRecipeCategories, dbInsertRecipeCategory,
  dbListStockCategories, dbInsertStockCategory, dbRenameStockCategory, dbDeleteStockCategory,
  dbUpdateStockCategory, dbSetCategoryAutoMinMax,
  dbListSuppliers, dbInsertSupplier, dbUpdateSupplier, dbDeleteSupplier,
  dbListStockItems, dbInsertStockItem, dbUpdateStockItem, dbDeleteStockItem, dbApplyStockMovement, dbListStockMovements,
  dbListStockItemPurchases,
  dbSetStockItemAutoMin, dbSetStockItemAutoMinMode,
  stockItemUnitWeightKg, stockItemCostIn,
  dbListPaymentMethods,
  dbListRevenueEntries, dbInsertRevenueEntry, dbUpdateRevenueEntry, dbDeleteRevenueEntry,
  dbListKitchenRequests, dbCountKitchenRequestsPending, dbInsertKitchenRequest, dbUpdateKitchenRequestStatus, dbDeleteKitchenRequest,
  dbMarkRequestPrinted, dbAuthorizeRequestPrinter,
  dbReplaceKitchenRequestItems,
  dbListFavoriteItems, dbAddFavoriteItem, dbRemoveFavoriteItem,
  dbListStockAlerts, dbMarkStockAlertsRead, dbMarkAllStockAlertsRead,
  dbGetStockAlertSettings, dbSaveStockAlertSettings,
  dbListPurchaseOrders, dbInsertPurchaseOrder, dbDeletePurchaseOrder,
  dbUpdatePurchaseOrderItem, dbDeletePurchaseOrderItem,
  dbListGoodsReceipts, dbInsertGoodsReceipt,
  dbListTechSheets, dbInsertTechSheet, dbUpdateTechSheet, dbDeleteTechSheet,
  dbGetInsumoMeta, dbListInsumoUsage,
  dbListPreparations, dbInsertPreparation, dbUpdatePreparation, dbDeletePreparation, dbRecomputeAllCosts,
  dbInsertPreparationItem, dbUpdatePreparationItem, dbDeletePreparationItem,
  dbInsertTechSheetItem, dbUpdateTechSheetItem, dbDeleteTechSheetItem,
  dbListInventories, dbLastInventory, dbInsertInventory, dbUpdateInventory, dbDeleteInventory,
  dbListMembers, dbInviteMember, dbUpdateMember, dbUpdateMemberRole, dbUpdateMemberProfile, dbRemoveMember,
  dbListAgentKeys, dbCreateAgentKey, dbRevokeAgentKey, dbGetMyAgentKey, dbConnectMyAgent, dbDisconnectMyAgent,
  AGENT_MODULES, AGENT_LEVEL_LABELS, AGENT_USER_LEVELS, agentAccessLabel, agentMcpUrl,
  dbAgilizoneListAccounts, dbAgilizoneSaveAccount, dbAgilizoneToggleAccount, dbAgilizoneDiscoverBrands, dbAgilizoneSaveBrandMap,
  dbAgilizoneListBrandMap, dbAgilizoneSync, dbAgilizoneIntegrationActive,
  dbFoodyListAccounts, dbFoodySaveAccount, dbFoodyToggleAccount, dbFoodyListPointMap, dbFoodyDiscoverPoints,
  dbFoodySavePointMap, dbFoodySync, dbLogisticsIntegrationActive,
  dbDeliveryMetrics, dbDeliveryFees, dbMenuSales, dbMenuAddons, dbMenuBaskets, dbMenuItemInsights,
  dbNeighborhoodStats, dbRadiusStats,
  dbDeliveryTimeseries, dbListDeliveryShifts, dbInsertDeliveryShift, dbUpdateDeliveryShift, dbDeleteDeliveryShift,
  dbListTenantsAdmin, dbProvisionTenant, dbUpdateTenantAdmin, dbDeleteTenantAdmin, dbPlatformDiagnostics,
  dbListDreCategories, dbListDreSubcategories, dbListFinanceEntries, dbListFinanceEntriesRange, dbListFinanceEntriesByPayment, dbListReconciledEntryIds, dbInsertFinanceEntry, dbUpdateFinanceEntry, dbDeleteFinanceEntry,
  dbListBankAccounts, dbUpsertBankAccount, dbUpsertBankTransactions, dbListBankTransactions, dbUpdateBankTransactionState,
  dbInsertReconciliationLink, dbDeleteReconciliationLinksForTx, dbDeleteBankTransactions,
  dbListReconciliationMemory, dbUpsertReconciliationMemory,
  dbListCounterpartyAliases, dbInsertCounterpartyAlias,
  dbGetStockValueSnapshots,
  dbListClosingChecklist, dbUpdateClosingChecklistItem, dbInsertClosingChecklistItem, dbDeleteClosingChecklistItem,
  dbListClosedPeriods, dbClosePeriod, dbReopenPeriod,
  dbInsertDreCategory, dbUpdateDreCategory, dbDeleteDreCategory,
  dbInsertDreSubcategory, dbUpdateDreSubcategory, dbDeleteDreSubcategory,
  dbRevenueDaily, dbRevenueMonthly, dbStockSummary, topConsumedItems, dbListConsumptionMovements, dbListSharedSplits, dbListSalmonRequested,
  dbUploadEvidence, dbGetSignedUrl,
  dbBillsList, dbBillExtract, dbBillSubmit, dbReceiptRead, dbReceiptAliases, dbReceiptConfirm, dbBillBatch, dbBillPhotoUpload, dbBillPhotosRemove, dbBillReceiptAttach, dbBillByFinanceEntry, dbBillReview, dbBillSetStatus, dbSupplierApprovePayment, dbBillDelete, dbBillFileUrl, dbStonePayments,
  dbLoyaltyLoad, dbLoyaltyCall, dbLoyaltySetTagActive, dbLoyaltyDeleteCustomer,
  dbPdvCatalog, dbPdvLive, dbPdvPastTimes, dbPdvSales, dbPdvClosedSessions, dbPdvCall, dbPdvSave, dbPdvSaveSettings, dbPdvUploadPhoto,
  dbStaffList, dbStaffInsert, dbStaffUpdate, dbStaffDelete,
  dbStaffListDays, dbStaffSetDay,
  dbStaffListSectors, dbStaffInsertSector, dbStaffUpdateSector, dbStaffDeleteSector,
  dbListProductionOrders, dbInsertProductionOrder,
  dbIssueProductionOrder, dbCompleteProductionOrder, dbCancelProductionOrder, dbDeleteProductionOrder,
  dbSeparateProductionOrder, dbUnseparateProductionOrder, dbReplaceProductionOrderInputs,
  dbListProductionPending, dbCountProductionRequestsPending,
  dbListProductionRecipes, dbSaveProductionRecipe, dbDeleteProductionRecipe,
  dbListProductionTeams, dbSaveProductionTeam, dbListProductionSchedules, dbSetProductionSchedule, dbProductionDemand, dbAdoptProducedItem,
  dbListStockLots, dbListLotsByOrder, dbTraceStockLot, dbDiscardStockLot,
  mapProductionOrderFromDb, mapProductionRecipeFromDb, prodOrderWithLiveWeights,
  dbSupplyMembershipStatus,
  dbSupplyOverview, dbSupplyLookupByCode, dbSupplyInvite, dbSupplyRespondInvite, dbSupplyRemoveMember,
  dbSupplyCatalog, dbSupplyListTransfers, dbSupplyTransferDestinations, dbSupplyCreateTransfer, dbSupplySendTransfer,
  dbSupplyReceiveTransfer, dbSupplyCancelTransfer, dbSupplyDeleteTransfer, dbSupplyItemLinks,
  dbSupplyDivergences,
  dbSupplyListRequests, dbSupplyListIncoming, dbSupplyCreateRequest, dbSupplyUpdateRequestStatus,
  dbSupplyListLedger, dbSupplyLedgerAdjust,
  dbSupplyUnitsSummary, dbSupplyUnitAssortment, dbSupplyAssortmentAdd,
  dbSupplyAssortmentSet, dbSupplyAssortmentRemove, dbSupplyReplenishment,
  dbSupplyDelivery, dbSupplySetDelivery, dbSupplyOrderLines, dbSupplyUpdateRequest,
  dbSupplyPickItem, dbSupplyAddTransferItems,
  mapSupplyTransferFromDb, mapSupplyRequestFromDb,
  dbSubscribeTable,
  getSession, useSession, matchMemberOps, allowedOperations,
  mapStockItemFromDb, mapRevenueFromDb, mapKitchenRequestFromDb, mapPurchaseOrderFromDb, mapGoodsReceiptFromDb,
  mapTechSheetFromDb, mapInventoryFromDb,
});

// Auto-init na carga
initSupabase().then(() => {
  console.info("[supabase] estado inicial:", _state, _error?.message || "");
});

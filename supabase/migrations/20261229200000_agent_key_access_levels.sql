-- Agentes de IA · nível de acesso por módulo em cada chave (ex.: estoquista só dá entrada, comprador só consulta).
-- access: { "<módulo>": "read" | "entries" | "write" }. "entries" (consulta + entradas) só existe no Estoque.
-- Quem aplica é a edge function `mcp`; módulo sem nível vale "read".
alter table public.agent_api_keys
  add column if not exists access jsonb not null default '{}'::jsonb;

-- Chaves que já existem continuam com acesso completo aos módulos delas.
update public.agent_api_keys
   set access = (select jsonb_object_agg(m, 'write') from unnest(modules) m)
 where access = '{}'::jsonb and cardinality(modules) > 0;

-- Fecha escalonamento de privilégio: profiles_self_update deixa o usuário
-- alterar a própria linha, e o GRANT de tabela incluía is_superadmin.
-- Usuário logado passa a alterar só os campos pessoais. Promover superadmin
-- só via postgres/service_role.
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (full_name, avatar_url, phone) ON public.profiles TO authenticated;

-- Edge functions (CLAUDE.md 5.3)
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON public.profiles TO service_role;

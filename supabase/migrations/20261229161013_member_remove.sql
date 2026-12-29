-- Excluir usuário da unidade (Configurações > Usuários). Só o dono, e nunca ele mesmo:
-- assim a unidade sempre fica com pelo menos um dono. Apaga só o vínculo com a unidade;
-- a conta de login (pode estar em outra unidade) e o histórico ficam.
-- SECURITY INVOKER: a RLS também vale.
CREATE OR REPLACE FUNCTION public.member_remove(p_tenant uuid, p_user uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = 'app', 'public', 'pg_temp'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Não autenticado'; END IF;
  IF NOT app.has_tenant_role(p_tenant, ARRAY['owner']::app.member_role[]) THEN
    RAISE EXCEPTION 'Só o dono da unidade pode excluir usuários' USING ERRCODE = '42501';
  END IF;
  IF p_user = auth.uid() THEN RAISE EXCEPTION 'Você não pode excluir o próprio acesso'; END IF;
  DELETE FROM public.tenant_members WHERE tenant_id = p_tenant AND user_id = p_user;
  IF NOT FOUND THEN RAISE EXCEPTION 'Usuário não encontrado nesta unidade'; END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.member_remove(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.member_remove(uuid, uuid) TO authenticated;

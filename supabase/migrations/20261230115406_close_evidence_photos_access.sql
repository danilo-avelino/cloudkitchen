-- Bucket evidence-photos: sobra do módulo Checklists (removido), sem arquivos.
-- As policies liberavam leitura e envio a qualquer usuário logado, de qualquer
-- unidade. Sem policy, só service_role acessa.
drop policy if exists evidence_download on storage.objects;
drop policy if exists evidence_upload on storage.objects;
drop policy if exists evidence_delete on storage.objects;

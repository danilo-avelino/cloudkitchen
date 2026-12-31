-- Remove o módulo CRM (nunca teve dados de uso, só funis padrão criados automaticamente).
do $$
begin
  if exists (select 1 from public.crm_contacts)
     or exists (select 1 from public.crm_deals)
     or exists (select 1 from public.crm_whatsapp_config) then
    raise exception 'CRM tem dados cadastrados; remoção abortada';
  end if;
end $$;

drop function if exists public.crm_whatsapp_status(uuid);

drop table if exists
  public.crm_broadcast_recipients,
  public.crm_broadcasts,
  public.crm_templates,
  public.crm_messages,
  public.crm_conversations,
  public.crm_deals,
  public.crm_stages,
  public.crm_pipelines,
  public.crm_contact_tags,
  public.crm_tags,
  public.crm_contacts,
  public.crm_whatsapp_config;

update public.tenant_members set modules = array_remove(modules, 'crm') where 'crm' = any(modules);

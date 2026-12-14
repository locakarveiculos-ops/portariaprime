-- Autoatendimento do morador no canal oficial (Meta): número comercial -> condomínio.
-- Só existe para canal ativado; sem linha em app.meta_package_channels o bot não responde por este número.
create function public.meta_channel_tenant(p_phone_id text) returns uuid
language sql stable security definer set search_path = '' as $$
  select c.tenant_id from app.meta_package_channels c join public.tenants t on t.id = c.tenant_id
   where c.phone_id = p_phone_id and t.status = 'active'
$$;
revoke all on function public.meta_channel_tenant(text) from public, anon, authenticated;
grant execute on function public.meta_channel_tenant(text) to service_role;

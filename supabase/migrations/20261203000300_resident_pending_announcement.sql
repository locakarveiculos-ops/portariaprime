-- Consulta independente das 20 notificações mais recentes: encomendas não escondem comunicados antigos.
create function public.resident_pending_announcement(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', n.id, 'title', n.title, 'body', n.body, 'image_path', a.image_path, 'created_at', n.created_at)
    from public.notifications n
    join public.announcements a on a.id = n.announcement_id and a.tenant_id = n.tenant_id
   where n.tenant_id = p_tenant and n.user_id = auth.uid() and n.kind = 'announcement' and n.read_at is null
     and app.has_role(p_tenant, array['morador'])
   order by n.created_at, n.id limit 1
$$;
revoke all on function public.resident_pending_announcement(uuid) from public, anon;
grant execute on function public.resident_pending_announcement(uuid) to authenticated;
create index notifications_pending_announcement_idx on public.notifications(tenant_id, user_id, created_at, id)
  where kind = 'announcement' and read_at is null;

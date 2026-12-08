-- Mudança somente para novos comunicados; não reenfileira mensagens antigas.
create or replace function public.announcement_send(p_tenant uuid, p_title text, p_body text, p_scope text, p_blocks text[], p_units uuid[], p_image_path text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.announcements; v_n int; v_blocks text[];
begin
  perform app.require(app.can_announce(p_tenant), 'Somente o síndico ou quem gerencia o condomínio envia comunicados.');
  if length(btrim(coalesce(p_title, ''))) not between 2 and 120 then raise exception 'Informe um título (2 a 120 caracteres).' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_body, ''))) not between 2 and 2000 then raise exception 'Escreva a mensagem (2 a 2000 caracteres).' using errcode = '22023'; end if;
  if coalesce(p_scope, '') not in ('all', 'blocks', 'units') then raise exception 'Escolha para quem enviar.' using errcode = '22023'; end if;
  if p_scope = 'blocks' then
    v_blocks := array(select distinct app.norm_block(b) from unnest(coalesce(p_blocks, '{}')) b where app.norm_block(b) is not null);
    if cardinality(v_blocks) = 0 then raise exception 'Escolha pelo menos um bloco.' using errcode = '22023'; end if;
  end if;
  if p_scope = 'units' then
    if cardinality(coalesce(p_units, '{}')) = 0 then raise exception 'Escolha pelo menos uma unidade.' using errcode = '22023'; end if;
    if exists (select 1 from unnest(p_units) x where not exists (select 1 from public.units u where u.tenant_id = p_tenant and u.id = x and u.active)) then
      raise exception 'Unidade inválida para este condomínio.' using errcode = '22023';
    end if;
  end if;
  if p_image_path is not null then
    if p_image_path !~ ('^' || p_tenant::text || '/announcements/[0-9a-f]{32}\.jpg$')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'tenant-private' and o.name = p_image_path) then
      raise exception 'Imagem inválida. Envie a foto de novo.' using errcode = '22023';
    end if;
  end if;

  insert into public.announcements (tenant_id, created_by, title, body, scope, blocks, unit_ids, image_path)
  values (p_tenant, auth.uid(), btrim(p_title), btrim(p_body), p_scope, v_blocks, case when p_scope = 'units' then p_units end, p_image_path)
  returning * into a;

  -- Geral: todas as pessoas ativas, inclusive equipe e moradores sem unidade vinculada.
  -- Direcionado: somente moradores com unidade ativa que corresponda ao destino.
  insert into public.announcement_recipients (announcement_id, tenant_id, user_id)
  select distinct a.id, p_tenant, m.user_id from public.tenant_memberships m
  where m.tenant_id = p_tenant and m.status = 'active'
    and (p_scope = 'all' or (m.role = 'morador' and exists (
      select 1 from public.unit_memberships um join public.units u on u.id = um.unit_id and u.tenant_id = um.tenant_id
      where um.user_id = m.user_id and um.tenant_id = p_tenant and um.status = 'active' and u.active
        and ((p_scope = 'blocks' and app.norm_block(u.block) = any(v_blocks)) or (p_scope = 'units' and u.id = any(p_units))))));
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Nenhum morador ativo nesse destino.' using errcode = 'P0001'; end if;
  update public.announcements set recipients = v_n where id = a.id;

  insert into public.notifications (tenant_id, user_id, kind, title, body, announcement_id)
  select p_tenant, r.user_id, 'announcement', a.title, a.body, a.id from public.announcement_recipients r where r.announcement_id = a.id;
  -- Push pela fila (respeita a configuração do condomínio); o texto completo fica no app.
  insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload)
  select p_tenant, 'announcement', 'push', r.user_id::text, a.id::text, jsonb_build_object('announcement_id', a.id)
    from public.announcement_recipients r
   where r.announcement_id = a.id and coalesce((select s.notify_push from public.tenant_settings s where s.tenant_id = p_tenant), true)
  on conflict do nothing;
  perform app.audit(p_tenant, 'announcement.sent', 'announcement', a.id::text, jsonb_build_object('scope', p_scope, 'recipients', v_n));
  return jsonb_build_object('id', a.id, 'recipients', v_n);
end $$;

create or replace function app.announcement_allowed(j public.notification_jobs) returns boolean
language sql stable security definer set search_path = '' as $$
  select j.channel = 'push' and exists (
    select 1 from public.announcement_recipients r
    join public.announcements a on a.id = r.announcement_id and a.tenant_id = r.tenant_id
    join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = r.user_id and m.status = 'active'
    join public.tenants t on t.id = r.tenant_id and t.status = 'active'
    where a.id::text = j.ref_id and r.tenant_id = j.tenant_id and r.user_id::text = j.recipient
      and coalesce((select s.notify_push from public.tenant_settings s where s.tenant_id = r.tenant_id), true)
      and (a.scope = 'all' or (m.role = 'morador' and exists (
        select 1 from public.unit_memberships um join public.units u on u.id=um.unit_id and u.tenant_id=um.tenant_id
        where um.user_id=r.user_id and um.tenant_id=r.tenant_id and um.status='active' and u.active
          and ((a.scope='blocks' and app.norm_block(u.block)=any(a.blocks)) or (a.scope='units' and u.id=any(a.unit_ids)))))))
$$;

-- =============================================================================
-- Evolution API (Código + QR Code) + Chatbot completo do morador no WhatsApp:
--  1. Guarda o telefone da instância Evolution no config da integração, sem perder nas checagens de status.
--  2. Validação tripla obrigatória no chatbot: NÚMERO do WhatsApp + E-MAIL + TOKEN de 6 dígitos enviado ao e-mail.
--     Outro número nunca acessa a conta do morador, mesmo conhecendo o e-mail ou código. Sessão expira em 2 h ou ao sair.
--  3. Paridade total com o aplicativo do morador (rodando sempre COMO auth.uid() via app.bot_as + RLS):
--     encomendas aguardando, QR de uso único, fotos da etiqueta, histórico/busca, comprovante PDF, recusa,
--     palavras-chave, comunicados/notificações, convites de visitantes e preferências/contatos da conta.
-- =============================================================================

-- Preserva chaves extras (ex.: phone) quando o worker ou o status atualizam apenas instance/enabled.
create or replace function public.set_whatsapp_instance(p_tenant uuid, p_instance text, p_enabled boolean) returns void
language sql security definer set search_path = '' as $$
  insert into public.tenant_integrations (tenant_id, provider, enabled, config)
  values (p_tenant, 'whatsapp_evolution', p_enabled, jsonb_build_object('instance', p_instance))
  on conflict (tenant_id, provider) do update
    set enabled = excluded.enabled,
        config = coalesce(public.tenant_integrations.config, '{}'::jsonb) || excluded.config,
        updated_at = now()
$$;

create or replace function public.set_whatsapp_instance_phone(p_tenant uuid, p_instance text, p_enabled boolean, p_phone text default null) returns void
language sql security definer set search_path = '' as $$
  insert into public.tenant_integrations (tenant_id, provider, enabled, config)
  values (p_tenant, 'whatsapp_evolution', p_enabled,
    jsonb_strip_nulls(jsonb_build_object('instance', p_instance, 'phone', app.bot_phone(p_phone))))
  on conflict (tenant_id, provider) do update
    set enabled = excluded.enabled,
        config = coalesce(public.tenant_integrations.config, '{}'::jsonb)
          || jsonb_strip_nulls(jsonb_build_object('instance', p_instance, 'phone', app.bot_phone(p_phone))),
        updated_at = now()
$$;

create or replace function public.get_whatsapp_integration(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  return coalesce((
    select jsonb_build_object('enabled', i.enabled, 'instance', i.config->>'instance', 'phone', i.config->>'phone')
      from public.tenant_integrations i
     where i.tenant_id = p_tenant and i.provider = 'whatsapp_evolution'),
    jsonb_build_object('enabled', false, 'instance', null, 'phone', null));
end $$;

revoke all on function public.set_whatsapp_instance(uuid, text, boolean),
  public.set_whatsapp_instance_phone(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.set_whatsapp_instance(uuid, text, boolean),
  public.set_whatsapp_instance_phone(uuid, text, boolean, text) to service_role;
revoke all on function public.get_whatsapp_integration(uuid) from public, anon;
grant execute on function public.get_whatsapp_integration(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Validação tripla: Número cadastrado + E-mail da conta + Token enviado ao e-mail
-- -----------------------------------------------------------------------------
alter table public.resident_bot_sessions add column if not exists verified_phone text;
alter table public.resident_bot_codes add column if not exists claimed_phone text;

/** Confere se p_phone pertence ao próprio morador p_user neste condomínio (contato ativo dele ou pedido aprovado dele). */
create or replace function app.bot_user_has_phone(p_tenant uuid, p_user uuid, p_phone text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_phone text := app.bot_phone(p_phone); v_email text;
begin
  if p_user is null or v_phone is null then return false; end if;
  select lower(u.email) into v_email from auth.users u where u.id = p_user;
  if v_email is null then return false; end if;
  return exists (
    select 1 from public.resident_contacts c
      join public.unit_memberships um on um.tenant_id = c.tenant_id and um.unit_id = c.unit_id
     where c.tenant_id = p_tenant and c.active and um.user_id = p_user and um.status = 'active'
       and (c.user_id = p_user or (c.user_id is null and lower(coalesce(c.email, '')) = v_email))
       and app.bot_phone(c.phone) = v_phone
  ) or exists (
    select 1 from public.access_requests ar
     where ar.tenant_id = p_tenant and ar.user_id = p_user and ar.status = 'approved'
       and app.bot_phone(ar.phone) = v_phone
  );
end $$;
revoke all on function app.bot_user_has_phone(uuid, uuid, text) from public, anon, authenticated;

/** Sessão válida exige: token confirmado há até 2 h + e-mail da conta + vínculo ativo + número do próprio morador. */
create or replace function app.bot_users(p_tenant uuid, p_who text) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.user_id from public.resident_bot_sessions s
    join auth.users u on u.id = s.user_id and lower(u.email) = s.email and u.email_confirmed_at is not null
   where s.tenant_id = p_tenant and s.who = app.bot_who(p_who)
     and s.verified_at > now() - interval '2 hours'
     and app.bot_resident_ok(p_tenant, s.user_id)
     and app.bot_user_has_phone(p_tenant, s.user_id, case when s.who ~ '^55\d{10,11}$' then s.who else s.verified_phone end)
$$;
revoke all on function app.bot_users(uuid, text) from public, anon, authenticated;

/** Quem está falando + passo salvo + módulos e avisos não lidos do próprio morador autenticado. */
create or replace function public.resident_bot_resolve(p_tenant uuid, p_who text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with vr as (select u from app.bot_users(p_tenant, p_who) u limit 1)
  select jsonb_build_object(
    'status', case when exists (select 1 from vr) then 'linked' else 'unknown' end,
    'verified_user_id', (select u from vr),
    'slug', t.slug, 'portal', '/c/' || t.slug, 'tenant_name', coalesce(b.display_name, t.name), 'active', t.status = 'active',
    'visitors_enabled', app.module_enabled(t.id, 'visitors'),
    'unread_notifications', coalesce((
      select count(*)::int from public.notifications n, vr
       where n.tenant_id = p_tenant and n.user_id = vr.u and n.read_at is null
         and (n.visible_after is null or n.visible_after <= app.now())), 0),
    'state', coalesce((select s.state from public.resident_bot_sessions s where s.tenant_id = p_tenant and s.who = app.bot_who(p_who)), '{}'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('user_id', u,
        'name', (select split_part(btrim(coalesce(p.full_name, '')), ' ', 1) from public.profiles p where p.id = u),
        'units', (select coalesce(jsonb_agg(jsonb_build_object('id', un.id, 'label', app.unit_display(p_tenant, un.block, un.label))
                    order by un.block nulls first, un.label), '[]'::jsonb)
                    from public.unit_memberships um join public.units un on un.id = um.unit_id
                   where um.tenant_id = p_tenant and um.user_id = u and um.status = 'active')))
      from app.bot_users(p_tenant, p_who) u), '[]'::jsonb))
  from public.tenants t left join public.tenant_branding b on b.tenant_id = t.id
  where t.id = p_tenant
$$;

/**
 * Envia o token de 6 dígitos ao e-mail somente quando número e e-mail conferem.
 * Se o WhatsApp já traz o número (55...), usa-o obrigatoriamente; se vier como LID, exige p_phone informado pelo morador.
 */
create or replace function public.resident_bot_email_start(p_tenant uuid, p_who text, p_email text, p_phone text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_who text := app.bot_who(p_who);
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_phone text;
  v_user uuid;
  v_code text;
  c public.resident_bot_codes;
begin
  if v_who is null then raise exception 'Identidade inválida.' using errcode = '22023'; end if;
  v_phone := case when v_who ~ '^55\d{10,11}$' then v_who else app.bot_phone(p_phone) end;
  if v_phone is null then return jsonb_build_object('sent', false, 'reason', 'phone_required'); end if;
  if v_email !~ '^[a-z0-9._%+''-]+@[a-z0-9.-]+\.[a-z]{2,}$' or length(v_email) > 254 then
    return jsonb_build_object('sent', false, 'reason', 'email');
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant and status = 'active') then
    return jsonb_build_object('sent', false, 'reason', 'tenant');
  end if;
  perform pg_advisory_xact_lock(hashtext('bot_otp_who:' || p_tenant::text || ':' || v_who));
  perform pg_advisory_xact_lock(hashtext('bot_otp_email:' || v_email));
  perform pg_advisory_xact_lock(hashtext('bot_otp_tenant:' || p_tenant::text));
  if (select count(*) from public.resident_bot_codes where tenant_id = p_tenant and who = v_who and created_at > now() - interval '1 hour') >= 3
     or (select count(*) from public.resident_bot_codes where email = v_email and created_at > now() - interval '1 day') >= 5
     or (select count(*) from public.resident_bot_codes where tenant_id = p_tenant and created_at > now() - interval '1 day') >= 200 then
    return jsonb_build_object('sent', false, 'reason', 'limit');
  end if;
  -- Se o e-mail já é de um morador ativo deste condomínio, o número do WhatsApp TEM de ser o cadastrado dele.
  select u.id into v_user from auth.users u where lower(u.email) = v_email and u.email_confirmed_at is not null limit 1;
  if v_user is not null and app.bot_resident_ok(p_tenant, v_user) and not app.bot_user_has_phone(p_tenant, v_user, v_phone) then
    return jsonb_build_object('sent', false, 'reason', 'phone_mismatch');
  end if;
  update public.resident_bot_codes set used_at = now(), code = '000000'
   where tenant_id = p_tenant and who = v_who and used_at is null;
  v_code := lpad(((('x' || left(app.random_token(), 8))::bit(32)::bigint) % 1000000)::text, 6, '0');
  insert into public.resident_bot_codes (tenant_id, who, email, claimed_phone, code_hash, code, expires_at)
  values (p_tenant, v_who, v_email, v_phone, app.sha256_hex(p_tenant::text || ':' || v_who || ':' || v_code), v_code, now() + interval '10 minutes')
  returning * into c;
  insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload)
  values (p_tenant, 'resident_bot_code', 'email', v_email, c.id::text, '{}'::jsonb)
  on conflict do nothing;
  return jsonb_build_object('sent', true);
end $$;

-- Mantém assinatura original (3 args) e seu OID intactos para compatibilidade sem janela de quebra.
create or replace function public.resident_bot_email_start(p_tenant uuid, p_who text, p_email text) returns jsonb
language sql security definer set search_path = '' as $$
  select public.resident_bot_email_start(p_tenant, p_who, p_email, null)
$$;

create or replace function public.resident_bot_email_verify(p_tenant uuid, p_who text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_who text := app.bot_who(p_who); c public.resident_bot_codes; v_user uuid; v_status text; v_phone text;
begin
  if v_who is null or coalesce(p_code, '') !~ '^\d{6}$' then return jsonb_build_object('ok', false); end if;
  select * into c from public.resident_bot_codes
   where tenant_id = p_tenant and who = v_who and used_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found or c.attempts >= 5 then return jsonb_build_object('ok', false); end if;
  if c.code_hash <> app.sha256_hex(p_tenant::text || ':' || v_who || ':' || p_code) then
    update public.resident_bot_codes set attempts = attempts + 1 where id = c.id;
    return jsonb_build_object('ok', false);
  end if;
  update public.resident_bot_codes set used_at = now(), code = '000000' where id = c.id;
  v_phone := case when v_who ~ '^55\d{10,11}$' then v_who else c.claimed_phone end;
  select u.id into v_user from auth.users u where lower(u.email) = c.email and u.email_confirmed_at is not null limit 1;
  if v_user is not null and app.bot_resident_ok(p_tenant, v_user) then
    if not app.bot_user_has_phone(p_tenant, v_user, v_phone) then
      return jsonb_build_object('ok', false, 'reason', 'phone_mismatch');
    end if;
    v_status := 'linked';
  elsif v_user is not null and exists (select 1 from public.access_requests r where r.tenant_id = p_tenant and r.user_id = v_user and r.status = 'pending') then
    v_status := 'pending';
  else
    v_status := 'new';
  end if;
  insert into public.resident_bot_sessions (tenant_id, who, user_id, email, verified_phone, verified_at, updated_at)
  values (p_tenant, v_who, v_user, c.email, v_phone, now(), now())
  on conflict (tenant_id, who) do update
    set user_id = excluded.user_id, email = excluded.email, verified_phone = excluded.verified_phone, verified_at = now(), updated_at = now();
  perform app.audit(p_tenant, 'resident_bot.verified', 'user', coalesce(v_user::text, ''), jsonb_build_object('status', v_status));
  return jsonb_build_object('ok', true, 'status', v_status);
end $$;

create or replace function public.resident_bot_logout(p_tenant uuid, p_who text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_who text := app.bot_who(p_who);
begin
  if v_who is null then return; end if;
  update public.resident_bot_sessions set verified_at = null, verified_phone = null, state = '{}'::jsonb, updated_at = now()
   where tenant_id = p_tenant and who = v_who;
end $$;

-- -----------------------------------------------------------------------------
-- Todas as funcionalidades do aplicativo do morador (sempre como auth.uid() = p_user)
-- -----------------------------------------------------------------------------
create or replace function public.resident_bot_call(p_tenant uuid, p_who text, p_user uuid, p_action text, p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jsonb := coalesce(p_args, '{}'::jsonb);
  r jsonb;
  v_code text;
  v_name text;
  v_field text;
  v_unit uuid;
  v_phone text;
  v_email text;
  v_count int;
begin
  perform app.bot_as(p_tenant, p_who, p_user);
  if p_action = 'home' then
    return public.resident_home(p_tenant, nullif(a->>'unit', '')::uuid);
  elsif p_action = 'package' then
    return public.resident_package(p_tenant, (a->>'id')::uuid);
  elsif p_action = 'history' then
    return public.resident_history(p_tenant, nullif(a->>'unit', '')::uuid, nullif(a->>'search', ''), nullif(a->>'status', ''),
      null, null, null, null, least(greatest(coalesce((a->>'limit')::int, 20), 1), 50));
  elsif p_action = 'photos' then
    -- Revalida o acesso do morador à encomenda (mesma regra de liberação e vínculo de unidade do app).
    perform public.resident_package(p_tenant, (a->>'id')::uuid);
    return coalesce((
      select jsonb_agg(pa.object_path order by pa.position nulls last, pa.created_at)
        from (select object_path, position, created_at from public.package_attachments
               where tenant_id = p_tenant and package_id = (a->>'id')::uuid and kind = 'label_photo'
               order by position nulls last, created_at limit 4) pa), '[]'::jsonb);
  elsif p_action = 'receipt_pdf' then
    return public.receipt_pdf_access(p_tenant, (a->>'id')::uuid);
  elsif p_action = 'keywords' then
    return public.list_delivery_keywords(p_tenant, null);
  elsif p_action = 'keyword_save' then
    return public.delivery_keyword_save_v2(p_tenant, null, (a->>'unit')::uuid, a->>'keyword', nullif(a->>'carrier', ''), null,
      'Cadastrada pelo WhatsApp.', null);
  elsif p_action = 'keyword_cancel' then
    return public.delivery_keyword_cancel(p_tenant, (a->>'id')::uuid);
  elsif p_action = 'reject' then
    return public.resident_reject_package(p_tenant, (a->>'id')::uuid, a->>'reason', nullif(a->>'note', ''));
  elsif p_action = 'qr' then
    r := public.issue_pickup_token(p_tenant, (a->>'id')::uuid);
    v_code := left(app.random_token(), 40);
    insert into public.resident_bot_qr_links (code, tenant_id, package_id, token, expires_at)
    values (v_code, p_tenant, (a->>'id')::uuid, r->>'token', least((r->>'expires_at')::timestamptz, now() + interval '24 hours'));
    return jsonb_build_object('link', v_code, 'expires_at', least((r->>'expires_at')::timestamptz, now() + interval '24 hours'));
  elsif p_action = 'notifications' then
    return public.my_notifications(p_tenant, coalesce((a->>'unread')::boolean, false), null, 20);
  elsif p_action = 'notifications_read' then
    update public.notifications set read_at = now()
     where tenant_id = p_tenant and user_id = auth.uid() and read_at is null
       and (visible_after is null or visible_after <= app.now())
       and (nullif(a->>'id', '') is null or id = (a->>'id')::uuid);
    get diagnostics v_count = row_count;
    return jsonb_build_object('marked', v_count);
  elsif p_action = 'profile' then
    return public.resident_profile(p_tenant) || jsonb_build_object('visitors_enabled', app.module_enabled(p_tenant, 'visitors'));
  elsif p_action = 'profile_name' then
    v_name := btrim(coalesce(a->>'name', ''));
    if length(v_name) < 2 or length(v_name) > 120 then
      raise exception 'Informe seu nome (2 a 120 caracteres).' using errcode = '22023';
    end if;
    update public.profiles set full_name = v_name where id = auth.uid();
    update public.resident_contacts set name = v_name where tenant_id = p_tenant and user_id = auth.uid() and active;
    return jsonb_build_object('full_name', v_name);
  elsif p_action = 'profile_notify' then
    v_field := coalesce(a->>'channel', '');
    if v_field = 'whatsapp' then
      update public.resident_contacts set notify_whatsapp = not coalesce(notify_whatsapp, false)
       where tenant_id = p_tenant and user_id = auth.uid() and active;
    elsif v_field = 'email' then
      update public.resident_contacts set notify_email = not coalesce(notify_email, false)
       where tenant_id = p_tenant and user_id = auth.uid() and active;
    else
      raise exception 'Canal inválido.' using errcode = '22023';
    end if;
    return public.resident_profile(p_tenant);
  elsif p_action = 'contact_add' then
    v_unit := nullif(a->>'unit', '')::uuid;
    perform app.require(v_unit is not null and app.is_unit_member(p_tenant, v_unit), 'Unidade não autorizada.');
    v_name := btrim(coalesce(a->>'name', ''));
    if length(v_name) < 2 or length(v_name) > 120 then raise exception 'Informe o nome do contato.' using errcode = '22023'; end if;
    v_phone := app.bot_phone(nullif(btrim(coalesce(a->>'phone', '')), ''));
    v_email := nullif(lower(btrim(coalesce(a->>'email', ''))), '');
    if v_phone is null and v_email is null then raise exception 'Informe um celular ou e-mail válido.' using errcode = '22023'; end if;
    insert into public.resident_contacts (tenant_id, unit_id, name, phone, email, notify_whatsapp, notify_email, active)
    values (p_tenant, v_unit, v_name, case when v_phone is not null then '+' || v_phone end, v_email, v_phone is not null, v_email is not null, true);
    return public.resident_profile(p_tenant);
  elsif p_action = 'contact_remove' then
    update public.resident_contacts c set active = false
     where c.tenant_id = p_tenant and c.id = (a->>'id')::uuid and c.user_id is null
       and app.is_unit_member(p_tenant, c.unit_id);
    get diagnostics v_count = row_count;
    if v_count = 0 then raise exception 'Contato não encontrado ou não pode ser removido.' using errcode = 'P0001'; end if;
    return public.resident_profile(p_tenant);
  elsif p_action = 'visitors' then
    return public.visitor_list(p_tenant, nullif(a->>'unit', '')::uuid);
  elsif p_action = 'visitor_create' then
    return public.visitor_pass_create(p_tenant, (a->>'unit')::uuid, a->>'name', coalesce(nullif(a->>'kind', ''), 'visita'),
      null, null, 1, nullif(a->>'doc', ''), 'Convite criado pelo WhatsApp.');
  elsif p_action = 'visitor_revoke' then
    perform public.visitor_pass_revoke(p_tenant, (a->>'id')::uuid);
    return jsonb_build_object('revoked', true);
  end if;
  raise exception 'Ação desconhecida.' using errcode = '22023';
end $$;

revoke all on function public.resident_bot_resolve(uuid, text),
  public.resident_bot_email_start(uuid, text, text),
  public.resident_bot_email_start(uuid, text, text, text),
  public.resident_bot_email_verify(uuid, text, text),
  public.resident_bot_logout(uuid, text),
  public.resident_bot_call(uuid, text, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.resident_bot_resolve(uuid, text),
  public.resident_bot_email_start(uuid, text, text),
  public.resident_bot_email_start(uuid, text, text, text),
  public.resident_bot_email_verify(uuid, text, text),
  public.resident_bot_logout(uuid, text),
  public.resident_bot_call(uuid, text, uuid, text, jsonb) to service_role;

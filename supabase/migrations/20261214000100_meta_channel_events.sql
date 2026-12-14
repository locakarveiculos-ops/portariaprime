-- Canal oficial (Meta) por condomínio: além de chegada e lembrete, cobre retirada e cadastro;
-- SAIR normalizado; aceite registrado pelo próprio morador; gestão pela plataforma com auditoria.
-- Sem linha em app.meta_package_channels o condomínio continua na Evolution, como antes.

alter table app.meta_package_channels
  add column waba_id text check (waba_id is null or waba_id ~ '^[0-9]{5,32}$'),
  add column display_phone text check (display_phone is null or length(display_phone) <= 32),
  add column picked_up_template text check (picked_up_template is null or picked_up_template ~ '^[a-z0-9_]{1,128}$'),
  add column access_received_template text check (access_received_template is null or access_received_template ~ '^[a-z0-9_]{1,128}$'),
  add column access_approved_template text check (access_approved_template is null or access_approved_template ~ '^[a-z0-9_]{1,128}$'),
  add column access_rejected_template text check (access_rejected_template is null or access_rejected_template ~ '^[a-z0-9_]{1,128}$'),
  add column consent_mode text not null default 'explicit' check (consent_mode = 'explicit');
create unique index meta_tenant_account_unique on app.meta_package_channels(waba_id) where waba_id is not null;

create or replace function public.meta_package_route(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare j public.notification_jobs; c app.meta_package_channels; v_tpl text; v_phone text; v_ok boolean; v_approved boolean;
begin
  select * into j from public.notification_jobs where id = p_job;
  if not found or j.channel <> 'whatsapp' or exists (select 1 from app.meta_package_dispatch where job_id = p_job) then
    return '{"provider":"disabled"}';
  end if;
  select * into c from app.meta_package_channels where tenant_id = j.tenant_id;
  if not found then return '{"provider":"evolution"}'; end if;
  v_approved := j.payload -> 'approved' = 'true'::jsonb;
  v_tpl := case j.event
    when 'package_received' then c.arrival_template
    when 'package_reminder' then c.reminder_template
    when 'package_picked_up' then c.picked_up_template
    when 'access_received' then c.access_received_template
    when 'access_decision' then case when v_approved then c.access_approved_template else c.access_rejected_template end
  end;
  v_phone := app.bot_phone(j.recipient);
  -- Evento sem modelo aprovado, aviso anterior à ativação, sem autorização vigente ou número que pediu SAIR: não sai.
  if v_tpl is null or v_phone is null or j.status <> 'sending' or j.locked_until is null or j.locked_until <= now()
     or j.created_at < c.activated_at or not public.notification_is_authorized(j.id)
     or not exists (select 1 from public.tenant_settings where tenant_id = j.tenant_id and notify_whatsapp)
     or not exists (select 1 from app.meta_package_consents where tenant_id = j.tenant_id and phone = v_phone
                    and revoked_at is null and granted_at <= j.created_at) then
    return '{"provider":"disabled"}';
  end if;
  if j.event in ('package_received', 'package_reminder', 'package_picked_up') then
    v_ok := exists (select 1 from public.packages p
            where p.id::text = j.payload ->> 'package_id' and p.tenant_id = j.tenant_id
              and case when j.event = 'package_picked_up' then p.status = 'RETIRADA'
                       else p.received_at <= now() - interval '1 hour' and app.occupies_space(p.status) and p.rejected_at is null end);
  elsif j.event = 'access_received' then
    -- Resposta ao pedido que a própria pessoa enviou com o seu número; só enquanto aguarda análise.
    v_ok := exists (select 1 from public.access_requests r
              where r.id::text = j.ref_id and r.tenant_id = j.tenant_id and r.status = 'pending');
  else
    -- Conta criada pelo atendimento sem senha recebe o link pessoal por e-mail; o modelo fixo não serve para ela.
    v_ok := exists (select 1 from public.access_requests r
              where r.id::text = j.ref_id and r.tenant_id = j.tenant_id
                and r.status = case when v_approved then 'approved' else 'rejected' end
                and not (v_approved and app.bot_password_eligible(r.user_id)));
  end if;
  if not coalesce(v_ok, false) then return '{"provider":"disabled"}'; end if;
  return jsonb_build_object('provider', 'meta', 'phone_id', c.phone_id, 'template_name', v_tpl);
end $$;

-- SAIR vale para o número em qualquer formato (com ou sem o nono dígito) e desliga a preferência do contato.
create or replace function public.meta_package_opt_out(p_phone_id text, p_recipient text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid; v_phone text := app.bot_phone(p_recipient);
begin
  select tenant_id into v_tenant from app.meta_package_channels where phone_id = p_phone_id;
  if v_tenant is null or v_phone is null then return; end if;
  insert into app.meta_package_consents as s (tenant_id, phone, granted_at, source, revoked_at)
  values (v_tenant, v_phone, now(), 'whatsapp:sair', now())
  on conflict (tenant_id, phone) do update set revoked_at = now() where s.revoked_at is null;
  update public.resident_contacts set notify_whatsapp = false
   where tenant_id = v_tenant and notify_whatsapp and app.bot_phone(phone) = v_phone;
end $$;

-- Consentimento somente pelo remetente de uma mensagem assinada pela Meta. Não presumir consentimento pelo cadastro.
create function public.meta_notice_opt_in(p_phone_id text,p_recipient text,p_at timestamptz) returns void
language plpgsql security definer set search_path='' as $$
declare t uuid; n text:=app.bot_phone(p_recipient);
begin
  select tenant_id into t from app.meta_package_channels where phone_id=p_phone_id and activated_at<=p_at;
  if t is null or n is null or p_at>clock_timestamp()+interval '1 minute' or p_at<now()-interval '15 minutes' then return;end if;
  if not (exists(select 1 from public.resident_contacts where tenant_id=t and active and app.bot_phone(phone)=n)
    or exists(select 1 from public.access_requests where tenant_id=t and status='pending' and app.bot_phone(phone)=n)) then return; end if;
  insert into app.meta_package_consents as s(tenant_id,phone,granted_at,source)
    values(t,n,now(),'whatsapp:autorizar_v1') on conflict(tenant_id,phone) do update
    set granted_at=now(),source=excluded.source,revoked_at=null where s.revoked_at is not null and s.revoked_at<p_at;
end $$;
create function public.meta_notice_number(p_slug text) returns text language sql stable security definer set search_path='' as $$
 select regexp_replace(c.display_phone,'[^0-9]','','g') from app.meta_package_channels c join public.tenants t on t.id=c.tenant_id
 where t.slug=p_slug and t.status='active' and (exists(select 1 from public.access_requests where user_id=auth.uid() and tenant_id=t.id and status='pending')
 or exists(select 1 from public.tenant_memberships where user_id=auth.uid() and tenant_id=t.id and role='morador' and status='active'))
$$;
revoke all on function public.meta_notice_opt_in(text,text,timestamptz),public.meta_notice_number(text) from public,anon,authenticated;
grant execute on function public.meta_notice_opt_in(text,text,timestamptz) to service_role;
grant execute on function public.meta_notice_number(text) to authenticated;

-- Plataforma: consulta, ativação/atualização e desligamento do canal oficial de um condomínio.
create function public.platform_meta_channel(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('tenants');
  return coalesce((select jsonb_build_object('active', true, 'phone_id', c.phone_id, 'waba_id', c.waba_id,
      'display_phone', c.display_phone, 'activated_at', c.activated_at, 'consent_mode', c.consent_mode,
      'templates', jsonb_build_object('package_received', c.arrival_template, 'package_reminder', c.reminder_template,
        'package_picked_up', c.picked_up_template, 'access_received', c.access_received_template,
        'access_approved', c.access_approved_template, 'access_rejected', c.access_rejected_template))
    from app.meta_package_channels c where c.tenant_id = p_tenant), jsonb_build_object('active', false));
end $$;

create function public.platform_meta_channel_set(p_tenant uuid, p_phone_id text, p_waba_id text, p_display_phone text,
  p_templates jsonb, p_consent_mode text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare old app.meta_package_channels; v app.meta_package_channels; t jsonb := coalesce(p_templates, '{}'::jsonb);
begin
  perform app.platform_require('modules_manage');
  if not exists (select 1 from public.tenants where id = p_tenant) then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe a justificativa (mín. 5 caracteres).' using errcode = '22023'; end if;
  if coalesce(p_phone_id, '') !~ '^[0-9]{5,32}$' or coalesce(p_waba_id, '') !~ '^[0-9]{5,32}$' then
    raise exception 'Identificadores da Meta inválidos.' using errcode = '22023';
  end if;
  if p_consent_mode is distinct from 'explicit' then raise exception 'Exigido aceite explícito.' using errcode = '22023'; end if;
  if exists(select 1 from app.meta_package_channels where tenant_id=p_tenant and (phone_id<>p_phone_id or waba_id is distinct from p_waba_id)) then raise exception 'Mudança de conta requer novo processo de ativação.';end if;
  if coalesce(t ->> 'package_received', '') = '' or coalesce(t ->> 'package_reminder', '') = '' then
    raise exception 'Os modelos de chegada e de lembrete precisam estar aprovados pela Meta.' using errcode = 'P0001';
  end if;
  if exists (select 1 from app.meta_package_channels where phone_id = p_phone_id and tenant_id <> p_tenant) then
    raise exception 'Este número já está ligado a outro condomínio.' using errcode = 'P0001';
  end if;
  select * into old from app.meta_package_channels where tenant_id = p_tenant for update;
  -- activated_at só nasce na primeira ativação: é o corte que impede o envio de avisos antigos.
  insert into app.meta_package_channels as c (tenant_id, phone_id, arrival_template, reminder_template, waba_id, display_phone,
    picked_up_template, access_received_template, access_approved_template, access_rejected_template, consent_mode)
  values (p_tenant, p_phone_id, t ->> 'package_received', t ->> 'package_reminder', p_waba_id, nullif(btrim(coalesce(p_display_phone, '')), ''),
    nullif(t ->> 'package_picked_up', ''), nullif(t ->> 'access_received', ''), nullif(t ->> 'access_approved', ''),
    nullif(t ->> 'access_rejected', ''), p_consent_mode)
  on conflict (tenant_id) do update set phone_id = excluded.phone_id, arrival_template = excluded.arrival_template,
    reminder_template = excluded.reminder_template, waba_id = excluded.waba_id, display_phone = excluded.display_phone,
    picked_up_template = excluded.picked_up_template, access_received_template = excluded.access_received_template,
    access_approved_template = excluded.access_approved_template, access_rejected_template = excluded.access_rejected_template,
    consent_mode = excluded.consent_mode
  returning * into v;
  perform app.audit(p_tenant, 'platform.meta_channel', 'tenant', p_tenant::text, jsonb_build_object(
    'before', case when old.tenant_id is null then null else to_jsonb(old) end, 'after', to_jsonb(v), 'reason', btrim(p_reason)));
  return public.platform_meta_channel(p_tenant);
end $$;

-- Desligar devolve o condomínio à Evolution; recibos de envios já feitos continuam sendo conciliados.
create function public.platform_meta_channel_remove(p_tenant uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare old app.meta_package_channels;
begin
  perform app.platform_require('modules_manage');
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe a justificativa (mín. 5 caracteres).' using errcode = '22023'; end if;
  delete from app.meta_package_channels where tenant_id = p_tenant returning * into old;
  if old.tenant_id is not null then
    perform app.audit(p_tenant, 'platform.meta_channel_removed', 'tenant', p_tenant::text,
      jsonb_build_object('before', to_jsonb(old), 'reason', btrim(p_reason)));
  end if;
  return jsonb_build_object('active', false);
end $$;

-- Síndico: situação do canal oficial e resultado dos últimos 7 dias (sem telefones).
create function public.meta_channel_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  return coalesce((select jsonb_build_object('active', true, 'display_phone', c.display_phone, 'activated_at', c.activated_at,
      'events', to_jsonb(array_remove(array[
        case when c.arrival_template is not null then 'package_received' end,
        case when c.reminder_template is not null then 'package_reminder' end,
        case when c.picked_up_template is not null then 'package_picked_up' end,
        case when c.access_received_template is not null then 'access_received' end,
        case when c.access_approved_template is not null then 'access_approved' end,
        case when c.access_rejected_template is not null then 'access_rejected' end], null)),
      'last7', (select jsonb_build_object('reserved', count(*), 'accepted', count(*) filter (where d.wamid is not null),
          'delivered', count(*) filter (where d.receipt in ('delivered', 'read')), 'read', count(*) filter (where d.receipt = 'read'),
          'failed', count(*) filter (where d.receipt = 'failed'))
        from app.meta_package_dispatch d where d.tenant_id = p_tenant and d.created_at > now() - interval '7 days'))
    from app.meta_package_channels c where c.tenant_id = p_tenant), jsonb_build_object('active', false));
end $$;

-- A trava operacional do Village só deve ceder para novos avisos de um canal oficial ativado.
-- Não modificar o comportamento de outras instâncias ou liberar pendências anteriores.
do $$begin
  if to_regprocedure('app.p0_azaleia_wait_whatsapp()') is not null then
    execute $fn$create or replace function app.p0_azaleia_wait_whatsapp() returns trigger language plpgsql security definer set search_path='' as $body$
    begin
      if (tg_op='UPDATE' and old.next_attempt_at='infinity'::timestamptz) or
        (new.event not in ('package_received','package_reminder') and not exists(select 1 from app.meta_package_channels where tenant_id=new.tenant_id and activated_at<=new.created_at)) then
        new.next_attempt_at:='infinity'::timestamptz;
      end if;
      return new;
    end $body$ $fn$;
    revoke all on function app.p0_azaleia_wait_whatsapp() from public,anon,authenticated;
  end if;
end$$;
revoke all on function public.platform_meta_channel(uuid), public.platform_meta_channel_set(uuid, text, text, text, jsonb, text, text),
  public.platform_meta_channel_remove(uuid, text), public.meta_channel_status(uuid) from public, anon;
grant execute on function public.platform_meta_channel(uuid), public.platform_meta_channel_set(uuid, text, text, text, jsonb, text, text),
  public.platform_meta_channel_remove(uuid, text), public.meta_channel_status(uuid) to authenticated, service_role;
revoke all on function public.meta_package_route(uuid), public.meta_package_opt_out(text, text) from public, anon, authenticated;
grant execute on function public.meta_package_route(uuid), public.meta_package_opt_out(text, text) to service_role;

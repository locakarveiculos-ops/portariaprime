-- Correção de encomendas pelo síndico designado (aditiva e idempotente).
-- * Mandato explícito por condomínio, com vigência e revogação, concedido pelo responsável da plataforma
--   (owner + autenticação recente) somente a um administrador ativo. Sem atribuição automática.
-- * Encomenda em aberto: unidade ativa, destinatário, rastreio e transportadora. Na troca de unidade o QR e os
--   links de retirada anteriores deixam de valer, a unidade anterior perde o acesso, avisos internos indevidos
--   somem e envios pendentes da unidade anterior são cancelados; aviso novo só com confirmação (p_notify),
--   com chave própria por correção (inclusive na volta à unidade anterior).
-- * Encomenda finalizada: apenas retificação no histórico privado. Não reabre, não reenvia e não toca
--   baixa, assinatura, fotos, PDF ou receipts.
-- * Recusadas continuam em package_redirect_rejected; o rastreio legado não altera finalizadas.
-- Conserva a assinatura e os grants existentes. Falha se a função de origem tiver divergido.
do $migration$
declare src text; needle text := 'if previous_code is distinct from p_expected then';
begin
  src := pg_get_functiondef('public.package_edit_tracking(uuid,uuid,text,text)'::regprocedure);
  if position('Use a retificação' in src)=0 then
    if (length(src)-length(replace(src,needle,'')))<>length(needle) then raise exception 'Versão de rastreio inesperada'; end if;
    execute replace(src,needle,$guard$if exists (select 1 from public.packages p where p.id=p_package and p.tenant_id=p_tenant and not app.is_pending(p.status)) then
      raise exception 'Use a retificação para encomendas finalizadas.' using errcode='P0001'; end if;
    $guard$ || needle);
  end if;
end $migration$;
-- * Estado, guarda, estoque, franquia e horários nunca mudam por uma correção.

-- ---------------------------------------------------------------------------------------------------------
-- Tabelas privadas (schema app, sem grants): mandatos e histórico antes/depois.
create table if not exists app.package_correction_mandates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  granted_by uuid references auth.users(id) on delete set null,
  grant_reason text not null check (length(grant_reason) between 10 and 300),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  revoke_reason text check (revoke_reason is null or length(revoke_reason) between 10 and 300),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (revoked_at is null or revoke_reason is not null)
);
create index if not exists package_correction_mandates_lookup_idx
  on app.package_correction_mandates (tenant_id, user_id, ends_at) where revoked_at is null;

create table if not exists app.package_corrections (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  tenant_id uuid not null,
  package_id uuid not null,
  request_id uuid not null,
  request_hash text not null,
  kind text not null check (kind in ('corrected', 'rectified')),
  actor_id uuid,
  reason text not null check (length(reason) between 10 and 300),
  before jsonb not null,
  after jsonb not null,
  fields text[] not null check (cardinality(fields) > 0),
  notified boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, package_id) references public.packages (tenant_id, id),
  unique (tenant_id, request_id),
  check (kind = 'corrected' or not notified)
);
create index if not exists package_corrections_pkg_idx on app.package_corrections (tenant_id, package_id, seq);
drop trigger if exists package_corrections_append_only on app.package_corrections;
create trigger package_corrections_append_only before update or delete on app.package_corrections
  for each row execute function app.block_mutation();

alter table app.package_correction_mandates enable row level security;
alter table app.package_corrections enable row level security;
revoke all on app.package_correction_mandates, app.package_corrections from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Autorização: administrador ativo (sessão atual) com mandato vigente e não revogado.
create or replace function app.package_correction_allowed(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and app.is_admin(p_tenant) and exists (
    select 1 from app.package_correction_mandates d
     where d.tenant_id = p_tenant and d.user_id = auth.uid() and d.revoked_at is null
       and d.starts_at <= app.now() and d.ends_at > app.now())
$$;

-- Versão do que a correção confere: campos editáveis, estado, recusa e número de correções.
create or replace function app.package_correction_version(p public.packages) returns text
language sql stable security definer set search_path = '' as $$
  select md5(jsonb_build_object('u', p.unit_id, 'r', p.recipient_name, 't', p.tracking_code, 'c', p.carrier,
    's', p.status, 'x', p.rejected_at,
    'n', (select count(*) from app.package_corrections c where c.tenant_id = p.tenant_id and c.package_id = p.id))::text)
$$;

create or replace function app.package_correction_snapshot(p_tenant uuid, p_unit uuid, p_recipient text, p_tracking text, p_carrier text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('unit_id', p_unit,
    'unit', (select app.unit_display(p_tenant, u.block, u.label) from public.units u where u.tenant_id = p_tenant and u.id = p_unit),
    'recipient_name', p_recipient, 'tracking_code', p_tracking, 'carrier', p_carrier)
$$;
revoke all on function app.package_correction_allowed(uuid), app.package_correction_version(public.packages),
  app.package_correction_snapshot(uuid, uuid, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Gestão pelo responsável da plataforma.
create or replace function public.platform_package_mandates(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.is_platform_admin(), 'Somente o responsável da plataforma pode gerir esta designação.');
  if p_tenant is null or not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'Condomínio não encontrado.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'timezone', (select timezone from public.tenants where id=p_tenant),
    'tomorrow', (select (app.now() at time zone timezone)::date + 1 from public.tenants where id=p_tenant),
    'admins', coalesce((select jsonb_agg(jsonb_build_object('user_id', m.user_id,
        'name', coalesce(nullif(btrim(pr.full_name), ''), app.platform_mask(u.email::text))) order by pr.full_name nulls last, m.created_at)
      from public.tenant_memberships m join auth.users u on u.id = m.user_id left join public.profiles pr on pr.id = m.user_id
      where m.tenant_id = p_tenant and m.role = 'admin' and m.status = 'active'), '[]'::jsonb),
    'mandates', coalesce((select jsonb_agg(jsonb_build_object('user_id', d.user_id,
        'name', coalesce(nullif(btrim(pr.full_name), ''), app.platform_mask(u.email::text)),
        'starts_at', d.starts_at, 'ends_at', d.ends_at, 'revoked_at', d.revoked_at) order by d.created_at desc, d.id)
      from app.package_correction_mandates d left join auth.users u on u.id = d.user_id left join public.profiles pr on pr.id = d.user_id
      where d.tenant_id = p_tenant), '[]'::jsonb));
end $$;

-- p_until nulo revoga o mandato vigente da pessoa; caso contrário designa a partir de agora até p_until
-- (uma nova designação da mesma pessoa substitui a anterior, que fica registrada como revogada).
create or replace function public.platform_package_mandate_set(p_tenant uuid, p_user uuid, p_until date, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_reason text := btrim(coalesce(p_reason, '')); v_now timestamptz; v_end timestamptz; n int := 0;
begin
  perform app.require(app.is_platform_admin(), 'Somente o responsável da plataforma pode gerir esta designação.');
  perform app.mdm_require_recent_auth();
  if length(v_reason) < 10 or length(v_reason) > 300 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'Descreva o motivo (10 a 300 caracteres).' using errcode = '22023';
  end if;
  if p_tenant is null or not exists (select 1 from public.tenants where id = p_tenant) then
    raise exception 'Condomínio não encontrado.' using errcode = 'P0002';
  end if;
  if p_user is null then raise exception 'Escolha o administrador.' using errcode = '22023'; end if;
  -- Serializa com outras designações e com correções em andamento neste condomínio.
  perform pg_advisory_xact_lock(hashtext('package_mandate:' || p_tenant::text));
  v_now := app.now();
  if p_until is null then
    update app.package_correction_mandates set revoked_at = v_now, revoked_by = auth.uid(), revoke_reason = v_reason
     where tenant_id = p_tenant and user_id = p_user and revoked_at is null and ends_at > v_now;
    get diagnostics n = row_count;
    if n > 0 then
      perform app.audit(p_tenant, 'package_mandate.revoked', 'user', p_user::text, jsonb_build_object('reason', v_reason));
    end if;
  else
    select (p_until+1)::timestamp at time zone timezone into v_end from public.tenants where id=p_tenant;
    if v_end is null or v_end <= v_now + interval '1 hour' or v_end > v_now + interval '2 years' then
      raise exception 'A vigência deve terminar entre 1 hora e 2 anos a partir de agora.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id
                    where m.tenant_id = p_tenant and m.user_id = p_user and m.role = 'admin' and m.status = 'active' and t.status = 'active') then
      raise exception 'Escolha um administrador ativo deste condomínio.' using errcode = '22023';
    end if;
    update app.package_correction_mandates set revoked_at = v_now, revoked_by = auth.uid(), revoke_reason = 'Substituído por nova designação.'
     where tenant_id = p_tenant and user_id = p_user and revoked_at is null and ends_at > v_now;
    get diagnostics n = row_count;
    insert into app.package_correction_mandates (tenant_id, user_id, starts_at, ends_at, granted_by, grant_reason)
    values (p_tenant, p_user, v_now, v_end, auth.uid(), v_reason);
    perform app.audit(p_tenant, 'package_mandate.granted', 'user', p_user::text,
      jsonb_build_object('ends_at', v_end, 'reason', v_reason, 'replaced', n));
  end if;
  return public.platform_package_mandates(p_tenant);
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Leitura para o síndico designado.
create or replace function public.package_correction_context(p_tenant uuid, p_package uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.packages;
begin
  perform app.require(app.package_correction_allowed(p_tenant), 'Somente o síndico designado pode corrigir encomendas.');
  select * into v from public.packages where tenant_id = p_tenant and id = p_package;
  if not found then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;
  if v.status = 'PRE_REGISTRADA' then
    raise exception 'Confirme o recebimento na portaria antes de corrigir.' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'version', app.package_correction_version(v),
    'finalized', not app.occupies_space(v.status),
    'status', v.status,
    'rejected', v.rejected_at is not null,
    'unit_id', v.unit_id, 'recipient_name', v.recipient_name, 'tracking_code', v.tracking_code, 'carrier', v.carrier,
    'units', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'block', u.block, 'label', u.label, 'active', u.active)
        order by upper(coalesce(u.block, '')), upper(u.label))
      from public.units u where u.tenant_id = p_tenant and (u.active or u.id = v.unit_id)), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('at', c.created_at, 'kind', c.kind, 'reason', c.reason,
        'before', c.before, 'after', c.after) order by c.seq)
      from app.package_corrections c where c.tenant_id = p_tenant and c.package_id = v.id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Correção (aberta) ou retificação (finalizada). Parâmetros completos = estado desejado.
create or replace function public.package_correct(p_tenant uuid, p_package uuid, p_version text, p_request uuid, p_reason text,
  p_unit uuid, p_recipient text, p_tracking text, p_carrier text, p_notify boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v public.packages; c app.package_corrections; v_id uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_recipient text := nullif(btrim(coalesce(p_recipient, '')), '');
  v_tracking text := nullif(btrim(coalesce(p_tracking, '')), '');
  v_carrier text := btrim(coalesce(p_carrier, ''));
  v_notify boolean := coalesce(p_notify, false);
  v_hash text; v_before jsonb; v_after jsonb; v_fields text[] := '{}'; v_kind text; v_unit_changed boolean;
  v_tokens int := 0; v_links int := 0; v_inbox int := 0; v_jobs int := 0; v_sent int := 0;
begin
  -- Mesma trava (compartilhada) da gestão de mandatos: revogação concorrente espera ou é vista.
  perform pg_advisory_xact_lock_shared(hashtext('package_mandate:' || coalesce(p_tenant::text, '')));
  perform app.require(app.package_correction_allowed(p_tenant), 'Somente o síndico designado pode corrigir encomendas.');
  perform app.mdm_require_recent_auth();
  if p_request is null then raise exception 'Solicitação sem identificador.' using errcode = '22023'; end if;
  if length(v_reason) < 10 or length(v_reason) > 300 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'Descreva o motivo (10 a 300 caracteres).' using errcode = '22023';
  end if;
  if p_unit is null then raise exception 'Escolha a unidade.' using errcode = '22023'; end if;
  if length(v_recipient) > 120 or v_recipient ~ '[[:cntrl:]]' then
    raise exception 'Informe um destinatário de até 120 caracteres, sem quebras de linha.' using errcode = '22023';
  end if;
  if length(v_tracking) > 80 or v_tracking ~ '[[:cntrl:]]' then
    raise exception 'Informe um rastreio de até 80 caracteres, sem quebras de linha.' using errcode = '22023';
  end if;
  if length(v_carrier) < 1 or length(v_carrier) > 40 or v_carrier ~ '[[:cntrl:]]' then
    raise exception 'Informe a transportadora (até 40 caracteres).' using errcode = '22023';
  end if;

  select * into v from public.packages where tenant_id = p_tenant and id = p_package for update;
  if not found then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;

  -- Idempotência: a mesma solicitação devolve o resultado já gravado, sem efeitos novos.
  v_hash := md5(jsonb_build_object('p', p_package, 'v', p_version, 'm', v_reason, 'u', p_unit, 'r', v_recipient,
    't', v_tracking, 'c', v_carrier, 'n', v_notify)::text);
  select * into c from app.package_corrections where tenant_id = p_tenant and request_id = p_request;
  if found then
    if c.package_id <> p_package or c.actor_id is distinct from auth.uid() or c.request_hash <> v_hash then
      raise exception 'Esta solicitação já foi usada em outra correção. Abra a encomenda novamente.' using errcode = '22023';
    end if;
    return jsonb_build_object('kind', c.kind, 'replayed', true, 'version', app.package_correction_version(v));
  end if;

  if v.status = 'PRE_REGISTRADA' then
    raise exception 'Confirme o recebimento na portaria antes de corrigir.' using errcode = 'P0001';
  end if;
  if p_version is null or p_version <> app.package_correction_version(v) then
    raise exception 'A encomenda mudou desde que foi aberta. Feche e abra novamente antes de corrigir.' using errcode = 'P0001';
  end if;

  v_unit_changed := p_unit is distinct from v.unit_id;
  if v_unit_changed and not exists (select 1 from public.units where tenant_id = p_tenant and id = p_unit and active) then
    raise exception 'Escolha uma unidade ativa deste condomínio.' using errcode = '22023';
  end if;
  if v_unit_changed then v_fields := v_fields || 'unit_id'::text; end if;
  if v_recipient is distinct from v.recipient_name then v_fields := v_fields || 'recipient_name'::text; end if;
  if v_tracking is distinct from v.tracking_code then v_fields := v_fields || 'tracking_code'::text; end if;
  if v_carrier is distinct from v.carrier then v_fields := v_fields || 'carrier'::text; end if;
  if cardinality(v_fields) = 0 then raise exception 'Nenhuma alteração para salvar.' using errcode = '22023'; end if;

  v_kind := case when app.occupies_space(v.status) then 'corrected' else 'rectified' end;
  if v_notify and (v_kind <> 'corrected' or not v_unit_changed) then
    raise exception 'O aviso só pode ser enviado na troca de unidade de uma encomenda em aberto.' using errcode = '22023';
  end if;
  if v_kind = 'corrected' and v_unit_changed and v.rejected_at is not null then
    raise exception 'Encomenda recusada pelo morador: use a troca de unidade da recusa.' using errcode = 'P0001';
  end if;

  if v_kind = 'corrected' and v_unit_changed then
    if not v_notify then raise exception 'Confirme a troca de unidade e o envio do aviso.' using errcode='22023'; end if;
    if exists(select 1 from public.packages p where p.tenant_id=p_tenant and p.unit_id=p_unit and p.id<>v.id
        and app.occupies_space(p.status) and (p.label_sha256=v.label_sha256 or
          nullif(regexp_replace(upper(p.tracking_code),'[^A-Z0-9]','','g'),'')=regexp_replace(upper(v_tracking),'[^A-Z0-9]','','g'))) then
      raise exception 'Já existe um volume aberto com esta etiqueta ou rastreio na unidade de destino.' using errcode='23505'; end if;
    -- Serializa com o claim do outbox. Não trocar o destino de uma mensagem já em trânsito.
    perform 1 from public.notification_jobs j where j.tenant_id=p_tenant and j.payload->>'package_id'=v.id::text
      and j.event in ('package_received','package_reminder') and j.status in ('queued','hold','failed','sending') order by j.id for update;
    if exists(select 1 from public.notification_jobs j where j.tenant_id=p_tenant and j.payload->>'package_id'=v.id::text
      and j.event in ('package_received','package_reminder') and j.status='sending') then
      raise exception 'Há um envio em andamento. Aguarde a conclusão e tente novamente.' using errcode='P0001'; end if;
  end if;
  v_before := app.package_correction_snapshot(p_tenant, v.unit_id, v.recipient_name, v.tracking_code, v.carrier);
  v_after := app.package_correction_snapshot(p_tenant, p_unit, v_recipient, v_tracking, v_carrier);

  if v_kind = 'corrected' then
    begin
      update public.packages set unit_id = p_unit, recipient_name = v_recipient, tracking_code = v_tracking, carrier = v_carrier,
        unidentified_reason = case when v_unit_changed then null else unidentified_reason end, updated_at = now()
       where tenant_id = p_tenant and id = v.id returning * into v;
    exception when unique_violation then
      raise exception 'Outra encomenda em aberto já usa esse rastreio.' using errcode = '23505';
    end;
  end if;

  begin
    insert into app.package_corrections (tenant_id, package_id, request_id, request_hash, kind, actor_id, reason, before, after, fields, notified)
    values (p_tenant, v.id, p_request, v_hash, v_kind, auth.uid(), v_reason, v_before, v_after, v_fields, v_notify and v_unit_changed)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'Esta solicitação já foi usada em outra correção. Abra a encomenda novamente.' using errcode = '22023';
  end;

  if v_kind = 'corrected' and v_unit_changed then
    -- O relatório usa a unidade do item; manter a leitura original intacta para conferência.
    update public.package_batch_items set unit_id=p_unit, updated_at=now()
      where tenant_id=p_tenant and package_id=v.id and status='done';
    -- QR e links de retirada anteriores nunca voltam a valer.
    update public.pickup_tokens set revoked_at = now()
     where tenant_id = p_tenant and package_id = v.id and consumed_at is null and revoked_at is null;
    get diagnostics v_tokens = row_count;
    update public.resident_bot_qr_links set token = '', expires_at = least(expires_at, now())
     where tenant_id = p_tenant and package_id = v.id and opened_at is null and (token <> '' or expires_at > now());
    get diagnostics v_links = row_count;
    -- Avisos internos de chegada/lembrete de quem não é morador ativo da unidade nova.
    delete from public.notifications n
     where n.tenant_id = p_tenant and n.package_id = v.id and n.kind in ('package_received', 'package_reminder')
       and not exists (select 1 from public.unit_memberships um join public.tenant_memberships m
             on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
           where um.tenant_id = p_tenant and um.unit_id = p_unit and um.user_id = n.user_id and um.status = 'active');
    get diagnostics v_inbox = row_count;
    -- Envios ainda pendentes que deixaram de ser autorizados (destino anterior). Já entregues não são recolhíveis.
    update public.notification_jobs j set status = 'disabled', locked_until = null, updated_at = now(),
        last_error = 'Encomenda corrigida para outra unidade.'
     where j.tenant_id = p_tenant and j.payload->>'package_id' = v.id::text
       and j.event in ('package_received', 'package_reminder') and j.status in ('queued', 'hold', 'failed')
       and not app.notification_allowed(j);
    get diagnostics v_jobs = row_count;
    if v_notify then
      v_sent := app.enqueue_package_notifications_ref(v, 'package_received', v.id::text || ':c:' || v_id::text);
    end if;
  end if;

  -- Evento visível a quem já vê a encomenda: só marca a correção, sem valores (antes/depois ficam no histórico privado).
  insert into public.package_events (tenant_id, package_id, type, actor_id, data)
  values (p_tenant, v.id, v_kind, auth.uid(), jsonb_build_object('correction_id', v_id, 'fields', to_jsonb(v_fields),
    'notified', v_notify and v_unit_changed));
  perform app.audit(p_tenant, 'package.' || v_kind, 'package', v.id::text, jsonb_build_object(
    'correction_id', v_id, 'fields', to_jsonb(v_fields),
    'notified', v_sent, 'revoked_qr', v_tokens, 'revoked_links', v_links, 'removed_inbox', v_inbox, 'cancelled_jobs', v_jobs));

  return jsonb_build_object('kind', v_kind, 'replayed', false, 'version', app.package_correction_version(v));
end $$;

revoke all on function public.platform_package_mandates(uuid), public.platform_package_mandate_set(uuid, uuid, date, text),
  public.package_correction_context(uuid, uuid),
  public.package_correct(uuid, uuid, text, uuid, text, uuid, text, text, text, boolean) from public, anon;
grant execute on function public.platform_package_mandates(uuid), public.platform_package_mandate_set(uuid, uuid, date, text),
  public.package_correction_context(uuid, uuid),
  public.package_correct(uuid, uuid, text, uuid, text, uuid, text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- Outbox: aviso de chegada de uma correção usa a chave '<pacote>:c:<correção>'. A regra vigente continua
-- igual (cópia em _before_corrections, mesmo OID do original preservado) e só a chave nova é decidida aqui.
create or replace function app.package_correction_notice_allowed(j public.notification_jobs) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_pkg uuid; v_corr uuid; c app.package_corrections; v_unit uuid;
begin
  if j.ref_id !~ '^[0-9a-f-]{36}:c:[0-9a-f-]{36}$' then return false; end if;
  v_pkg := split_part(j.ref_id, ':', 1)::uuid; v_corr := split_part(j.ref_id, ':', 3)::uuid;
  if (j.payload->>'package_id') is distinct from v_pkg::text then return false; end if;
  if not exists (select 1 from public.tenants where id = j.tenant_id and status = 'active') then return false; end if;
  select * into c from app.package_corrections where id = v_corr and tenant_id = j.tenant_id and package_id = v_pkg
     and kind = 'corrected' and notified;
  if not found then return false; end if;
  v_unit := (c.after->>'unit_id')::uuid;
  -- A encomenda tem de estar AGORA na unidade desta correção, e ela tem de ser a última troca de unidade.
  if not exists (select 1 from public.packages p where p.tenant_id = j.tenant_id and p.id = v_pkg and p.unit_id = v_unit) then return false; end if;
  if exists (select 1 from app.package_corrections c2 where c2.tenant_id = c.tenant_id and c2.package_id = c.package_id
              and c2.seq > c.seq and 'unit_id' = any (c2.fields)) then return false; end if;
  if exists (select 1 from public.package_events e where e.tenant_id = c.tenant_id and e.package_id = c.package_id
              and e.type in ('redirected', 'destinated') and e.created_at > c.created_at) then return false; end if;
  if j.channel = 'push' then
    return exists (select 1 from public.unit_memberships um join public.tenant_memberships m
      on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
      where um.tenant_id = j.tenant_id and um.unit_id = v_unit and um.user_id::text = j.recipient and um.status = 'active');
  end if;
  return exists (select 1 from public.resident_contacts rc where rc.tenant_id = j.tenant_id and rc.unit_id = v_unit and rc.active
    and ((j.channel = 'email' and rc.notify_email and rc.email = j.recipient)
      or (j.channel = 'whatsapp' and rc.notify_whatsapp and rc.phone = j.recipient))
    and (rc.user_id is null or exists (select 1 from public.unit_memberships um join public.tenant_memberships m
      on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
      where um.tenant_id = rc.tenant_id and um.unit_id = rc.unit_id and um.user_id = rc.user_id and um.status = 'active')));
end $$;
revoke all on function app.package_correction_notice_allowed(public.notification_jobs) from public, anon, authenticated;

do $$ declare src text; begin
  if to_regprocedure('app.notification_allowed_before_corrections(public.notification_jobs)') is null then
    src := pg_get_functiondef('app.notification_allowed(public.notification_jobs)'::regprocedure);
    if position('package_correction_notice_allowed' in src) > 0 then
      raise exception 'notification_allowed já despacha correções sem a cópia anterior';
    end if;
    src := regexp_replace(src, 'FUNCTION app\.notification_allowed\(', 'FUNCTION app.notification_allowed_before_corrections(');
    if position('notification_allowed_before_corrections' in src) = 0 then raise exception 'não foi possível copiar notification_allowed'; end if;
    execute src;
  end if;
end $$;
revoke all on function app.notification_allowed_before_corrections(public.notification_jobs) from public, anon, authenticated;

create or replace function app.notification_allowed(j public.notification_jobs) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if j.event = 'package_received' and j.ref_id ~ '^[0-9a-f-]{36}:c:[0-9a-f-]{36}$' then
    return app.package_correction_notice_allowed(j);
  end if;
  return app.notification_allowed_before_corrections(j);
end $$;

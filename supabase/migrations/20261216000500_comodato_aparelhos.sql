-- Aparelhos em comodato (contrato v1.2, Cláusula 7ª-A): cadastro por condomínio no Admin Master, histórico de
-- movimentação, fotos em storage privado, Termo de Recebimento e Comodato (PDF + Autentique) e preenchimento do
-- Anexo I do contrato. Escrita só pela plataforma (capacidade comodato_manage); o síndico lê o aparelho do próprio
-- condomínio. Migration aditiva.

-- 1. Capacidades -------------------------------------------------------------------------------------------
do $$
declare f regprocedure := 'public.platform_context()'::regprocedure; n text; r text; d text;
begin
  for n, r in select * from (values
    ('''devices'',''devices_release'',''billing_providers_manage'']', '''devices'',''devices_release'',''billing_providers_manage'',''comodato'',''comodato_manage'']'),
    ('''support'',''support_manage'',''quotes'',''devices'']', '''support'',''support_manage'',''quotes'',''devices'',''comodato'']'),
    ('''legal'',''organizations'',''billing_providers_manage'']', '''legal'',''organizations'',''billing_providers_manage'',''comodato'',''comodato_manage'']'),
    ('''quotes'',''costs'',''legal'',''support'',''organizations'',''devices'']', '''quotes'',''costs'',''legal'',''support'',''organizations'',''devices'',''comodato'']')
  ) x(n, r) loop
    d := pg_get_functiondef(f);
    if position(r in d) > 0 then continue; end if;
    if (length(d) - length(replace(d, n, ''))) / length(n) <> 1 then raise exception 'platform_context: trecho não encontrado: %', n; end if;
    execute replace(d, n, r);
  end loop;
end $$;

-- 2. Tabelas -----------------------------------------------------------------------------------------------
create table if not exists public.comodato_devices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  brand text not null check (length(btrim(brand)) between 1 and 60),
  model text not null check (length(btrim(model)) between 1 and 80),
  imei1 text check (imei1 is null or imei1 ~ '^[0-9]{15}$'),
  imei2 text check (imei2 is null or imei2 ~ '^[0-9]{15}$'),
  serial_number text check (serial_number is null or length(serial_number) between 3 and 60),
  accessories text[] not null default '{}' check (cardinality(accessories) <= 15),
  market_value_cents int check (market_value_cents is null or market_value_cents between 1 and 10000000),
  condition text check (condition is null or length(condition) <= 500),
  status text not null default 'aguardando_envio' check (status in ('aguardando_envio', 'entregue_ativo', 'em_manutencao', 'devolvido', 'sinistrado_avariado', 'retido_em_cobranca')),
  shipped_at timestamptz, delivered_at timestamptz, returned_at timestamptz,
  delivery_photos text[] not null default '{}' check (cardinality(delivery_photos) <= 10),
  return_photos text[] not null default '{}' check (cardinality(return_photos) <= 10),
  notes text check (notes is null or length(notes) <= 2000),
  term_autentique_document_id text unique,
  term_status text not null default 'nao_gerado' check (term_status in ('nao_gerado', 'aguardando_assinaturas', 'assinado', 'recusado', 'falha_envio')),
  term_contractor_signer_id text, term_owner_signer_id text, term_contractor_url text, term_owner_url text,
  term_signer_email text, term_sent_at timestamptz, term_signed_at timestamptz, term_signed_pdf_path text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint comodato_devices_id_ck check (imei1 is not null or serial_number is not null or status = 'aguardando_envio')
);
create index if not exists comodato_devices_tenant_idx on public.comodato_devices (tenant_id, created_at desc);
create unique index if not exists comodato_devices_imei1_uq on public.comodato_devices (imei1) where imei1 is not null and status not in ('devolvido');

create table if not exists public.comodato_device_events (
  id bigint generated always as identity primary key,
  device_id uuid not null references public.comodato_devices(id) on delete restrict,
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  action text not null check (action ~ '^[a-z_]{3,40}$'),
  before jsonb, after jsonb,
  reason text check (reason is null or length(reason) <= 1000),
  actor uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists comodato_device_events_device_idx on public.comodato_device_events (device_id, created_at desc);

alter table public.comodato_devices enable row level security;
alter table public.comodato_device_events enable row level security;
drop policy if exists comodato_devices_select on public.comodato_devices;
create policy comodato_devices_select on public.comodato_devices for select
  using ((public.platform_context() -> 'capabilities') ? 'comodato');
drop policy if exists comodato_device_events_select on public.comodato_device_events;
create policy comodato_device_events_select on public.comodato_device_events for select
  using ((public.platform_context() -> 'capabilities') ? 'comodato');
revoke all on public.comodato_devices, public.comodato_device_events from public, anon, authenticated;
grant select on public.comodato_devices, public.comodato_device_events to authenticated;
grant select, insert, update on public.comodato_devices, public.comodato_device_events to service_role;

-- Fotos do estado do aparelho (entrega/devolução): bucket privado, caminho <tenant>/<aparelho>/<entrega|devolucao>/<arquivo>.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('comodato-devices', 'comodato-devices', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;
drop policy if exists comodato_photos_platform_read on storage.objects;
create policy comodato_photos_platform_read on storage.objects for select to authenticated
  using (bucket_id = 'comodato-devices' and (public.platform_context() -> 'capabilities') ? 'comodato');
drop policy if exists comodato_photos_platform_write on storage.objects;
create policy comodato_photos_platform_write on storage.objects for insert to authenticated
  with check (bucket_id = 'comodato-devices' and (public.platform_context() -> 'capabilities') ? 'comodato_manage'
    and split_part(name, '/', 3) in ('entrega', 'devolucao')
    and exists (select 1 from public.comodato_devices d where d.tenant_id::text = split_part(name, '/', 1) and d.id::text = split_part(name, '/', 2)));

-- 3. RPCs da plataforma ---------------------------------------------------------------------------------------
create or replace function app.comodato_json(d public.comodato_devices) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(d) - 'term_owner_url' - 'term_contractor_signer_id' - 'term_owner_signer_id'
$$;

-- Cria (p_device nulo) ou edita um aparelho. Campos ausentes em p_data não mudam. Toda mudança gera evento.
create or replace function public.platform_comodato_save(p_device uuid, p_tenant uuid, p_data jsonb, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.comodato_devices; before jsonb; v jsonb := coalesce(p_data, '{}'::jsonb); acc text[];
  digits text := '^[0-9]{15}$';
begin
  perform app.platform_require('comodato_manage');
  if p_reason is null or length(btrim(p_reason)) not between 5 and 1000 then
    raise exception 'Informe o motivo (5 a 1000 caracteres).' using errcode = '22023';
  end if;
  if (v ? 'imei1' and coalesce(v ->> 'imei1', '') <> '' and regexp_replace(v ->> 'imei1', '\D', '', 'g') !~ digits)
     or (v ? 'imei2' and coalesce(v ->> 'imei2', '') <> '' and regexp_replace(v ->> 'imei2', '\D', '', 'g') !~ digits) then
    raise exception 'IMEI deve ter 15 dígitos.' using errcode = '22023';
  end if;
  if v ? 'status' and v ->> 'status' not in ('aguardando_envio', 'entregue_ativo', 'em_manutencao', 'devolvido', 'sinistrado_avariado', 'retido_em_cobranca') then
    raise exception 'Situação inválida.' using errcode = '22023';
  end if;
  if v ? 'accessories' then
    select coalesce(array_agg(left(btrim(x), 40)) filter (where btrim(x) <> ''), '{}') into acc from jsonb_array_elements_text(v -> 'accessories') x;
  end if;
  if p_device is null then
    perform 1 from public.tenants where id = p_tenant;
    if not found then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
    insert into public.comodato_devices (tenant_id, brand, model, created_by)
    values (p_tenant, btrim(coalesce(v ->> 'brand', '')), btrim(coalesce(v ->> 'model', '')), auth.uid()) returning * into d;
    before := null;
  else
    select * into d from public.comodato_devices where id = p_device for update;
    if not found then raise exception 'Aparelho não encontrado.' using errcode = 'P0002'; end if;
    before := app.comodato_json(d);
  end if;
  update public.comodato_devices set
    brand = case when v ? 'brand' then btrim(v ->> 'brand') else brand end,
    model = case when v ? 'model' then btrim(v ->> 'model') else model end,
    imei1 = case when v ? 'imei1' then nullif(regexp_replace(coalesce(v ->> 'imei1', ''), '\D', '', 'g'), '') else imei1 end,
    imei2 = case when v ? 'imei2' then nullif(regexp_replace(coalesce(v ->> 'imei2', ''), '\D', '', 'g'), '') else imei2 end,
    serial_number = case when v ? 'serial_number' then nullif(btrim(v ->> 'serial_number'), '') else serial_number end,
    accessories = case when v ? 'accessories' then acc else accessories end,
    market_value_cents = case when v ? 'market_value_cents' then nullif(v ->> 'market_value_cents', '')::int else market_value_cents end,
    condition = case when v ? 'condition' then nullif(btrim(v ->> 'condition'), '') else condition end,
    status = coalesce(nullif(v ->> 'status', ''), status),
    shipped_at = case when v ? 'shipped_at' then nullif(v ->> 'shipped_at', '')::timestamptz else shipped_at end,
    delivered_at = case when v ? 'delivered_at' then nullif(v ->> 'delivered_at', '')::timestamptz else delivered_at end,
    returned_at = case when v ? 'returned_at' then nullif(v ->> 'returned_at', '')::timestamptz else returned_at end,
    notes = case when v ? 'notes' then nullif(btrim(v ->> 'notes'), '') else notes end,
    updated_at = now()
  where id = d.id returning * into d;
  insert into public.comodato_device_events (device_id, tenant_id, action, before, after, reason, actor)
  values (d.id, d.tenant_id, case when before is null then 'created' when before ->> 'status' is distinct from d.status then 'status_' || d.status else 'updated' end,
    before, app.comodato_json(d), btrim(p_reason), auth.uid());
  perform app.audit(d.tenant_id, 'platform.comodato_saved', 'comodato_device', d.id::text, jsonb_build_object('status', d.status, 'reason', btrim(p_reason)));
  return app.comodato_json(d);
end $$;

-- Registra foto já enviada ao bucket (o caminho é conferido: mesmo condomínio, mesmo aparelho).
create or replace function public.platform_comodato_photo_add(p_device uuid, p_kind text, p_path text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.comodato_devices;
begin
  perform app.platform_require('comodato_manage');
  select * into d from public.comodato_devices where id = p_device for update;
  if not found then raise exception 'Aparelho não encontrado.' using errcode = 'P0002'; end if;
  if p_kind not in ('entrega', 'devolucao') or p_path !~ ('^' || d.tenant_id || '/' || d.id || '/' || p_kind || '/[A-Za-z0-9._-]{1,80}$')
     or not exists (select 1 from storage.objects o where o.bucket_id = 'comodato-devices' and o.name = p_path) then
    raise exception 'Foto inválida.' using errcode = '22023';
  end if;
  update public.comodato_devices set
    delivery_photos = case when p_kind = 'entrega' and not p_path = any (delivery_photos) then delivery_photos || p_path else delivery_photos end,
    return_photos = case when p_kind = 'devolucao' and not p_path = any (return_photos) then return_photos || p_path else return_photos end,
    updated_at = now() where id = d.id returning * into d;
  insert into public.comodato_device_events (device_id, tenant_id, action, after, actor) values (d.id, d.tenant_id, 'photo_' || p_kind, jsonb_build_object('path', p_path), auth.uid());
  return app.comodato_json(d);
end $$;

-- Visão geral (Admin Master) com filtro opcional por situação.
create or replace function public.platform_comodato_list(p_status text default null, p_tenant uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('comodato');
  return coalesce((select jsonb_agg((to_jsonb(d) - 'term_contractor_signer_id' - 'term_owner_signer_id') || jsonb_build_object('tenant_name', t.name, 'tenant_slug', t.slug) order by d.created_at desc)
    from public.comodato_devices d join public.tenants t on t.id = d.tenant_id
    where (p_status is null or d.status = p_status) and (p_tenant is null or d.tenant_id = p_tenant)), '[]'::jsonb);
end $$;

create or replace function public.platform_comodato_events(p_device uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('comodato');
  return coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'reason', e.reason, 'created_at', e.created_at, 'after', e.after) order by e.created_at desc)
    from public.comodato_device_events e where e.device_id = p_device), '[]'::jsonb);
end $$;

-- Aparelho vigente do condomínio (mais recente não devolvido): usado no contrato e no card do síndico.
create or replace function app.comodato_current(p_tenant uuid) returns public.comodato_devices
language sql stable security definer set search_path = '' as $$
  select * from public.comodato_devices where tenant_id = p_tenant and status <> 'devolvido' order by created_at desc limit 1
$$;

-- Aparelho vigente para o síndico (somente leitura; sem o link de assinatura da Contratada).
create or replace function public.comodato_my_device(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d public.comodato_devices;
begin
  perform app.require(app.is_admin(p_tenant));
  d := app.comodato_current(p_tenant);
  return case when d.id is null then null else app.comodato_json(d) end;
end $$;

-- Dados do Termo (servidor): aparelho, condomínio, síndico e contrato vigente. Acesso: plataforma ou admin do condomínio.
create or replace function public.comodato_term_data(p_device uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d public.comodato_devices; t public.tenants; a public.contract_acceptances; s public.contract_signatures;
begin
  select * into d from public.comodato_devices where id = p_device;
  if not found then raise exception 'Aparelho não encontrado.' using errcode = 'P0002'; end if;
  perform app.require(auth.uid() is null or (public.platform_context() -> 'capabilities') ? 'comodato' or app.is_admin(d.tenant_id));
  select * into t from public.tenants where id = d.tenant_id;
  select * into a from public.contract_acceptances where tenant_id = d.tenant_id and status in ('active', 'pending_verification') order by accepted_at desc limit 1;
  select * into s from public.contract_signatures where acceptance_id = a.id;
  return jsonb_build_object('device', app.comodato_json(d), 'tenant', jsonb_build_object('id', t.id, 'name', t.name, 'document', t.document, 'slug', t.slug, 'timezone', t.timezone),
    'contract', case when a.id is null then null else jsonb_build_object('acceptance_id', a.id, 'document_version', a.document_version, 'accepted_at', a.accepted_at,
      'representative_name', a.representative_name, 'representative_cpf', a.representative_cpf, 'representative_email', a.representative_email,
      'contractor_address', s.contractor_address) end,
    'billing_email', (select e from app.billing_admin_emails(d.tenant_id) e limit 1));
end $$;

-- Estado do Termo na Autentique (o servidor grava só o que a API confirmou).
create or replace function public.comodato_term_sent(p_device uuid, p_document_id text, p_contractor_id text, p_contractor_url text,
  p_owner_id text, p_owner_url text, p_signer_email text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.comodato_devices set term_autentique_document_id = p_document_id, term_contractor_signer_id = p_contractor_id, term_contractor_url = p_contractor_url,
    term_owner_signer_id = p_owner_id, term_owner_url = p_owner_url, term_signer_email = p_signer_email, term_status = 'aguardando_assinaturas',
    term_sent_at = now(), term_signed_at = null, updated_at = now() where id = p_device;
  if not found then raise exception 'Aparelho não encontrado.' using errcode = 'P0002'; end if;
  insert into public.comodato_device_events (device_id, tenant_id, action, after)
  select id, tenant_id, 'term_sent', jsonb_build_object('document_id', p_document_id) from public.comodato_devices where id = p_device;
end $$;

create or replace function public.comodato_term_state(p_device uuid, p_status text, p_signed_at timestamptz default null, p_pdf_path text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('aguardando_assinaturas', 'assinado', 'recusado', 'falha_envio') then raise exception 'Estado inválido.' using errcode = '22023'; end if;
  update public.comodato_devices set term_status = p_status, term_signed_at = coalesce(p_signed_at, term_signed_at),
    term_signed_pdf_path = coalesce(p_pdf_path, term_signed_pdf_path), updated_at = now()
  where id = p_device and (term_status is distinct from p_status or p_pdf_path is not null);
  if found then
    insert into public.comodato_device_events (device_id, tenant_id, action, after)
    select id, tenant_id, 'term_' || p_status, jsonb_build_object('signed_pdf', p_pdf_path is not null) from public.comodato_devices where id = p_device;
  end if;
end $$;

create or replace function public.comodato_term_by_document(p_document_id text) returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.comodato_devices where term_autentique_document_id = p_document_id
$$;

revoke all on function app.comodato_json(public.comodato_devices), app.comodato_current(uuid) from public, anon, authenticated;
revoke all on function public.platform_comodato_save(uuid, uuid, jsonb, text), public.platform_comodato_photo_add(uuid, text, text),
  public.platform_comodato_list(text, uuid), public.platform_comodato_events(uuid), public.comodato_term_data(uuid), public.comodato_my_device(uuid),
  public.comodato_term_sent(uuid, text, text, text, text, text, text), public.comodato_term_state(uuid, text, timestamptz, text),
  public.comodato_term_by_document(text) from public, anon, authenticated;
grant execute on function public.platform_comodato_save(uuid, uuid, jsonb, text), public.platform_comodato_photo_add(uuid, text, text),
  public.platform_comodato_list(text, uuid), public.platform_comodato_events(uuid), public.comodato_term_data(uuid), public.comodato_my_device(uuid) to authenticated, service_role;
grant execute on function public.comodato_term_sent(uuid, text, text, text, text, text, text), public.comodato_term_state(uuid, text, timestamptz, text),
  public.comodato_term_by_document(text) to service_role;

-- 4. Contrato: Anexo I recebe o aparelho vigente (marca/modelo, IMEI, acessórios) quando cadastrado ---------------
do $$
declare f regprocedure := 'public.contract_fill_data(uuid)'::regprocedure; d text;
  n text := '''subscription_status'', sub.status)';
  r text := '''subscription_status'', sub.status, ''comodato_device'', (select jsonb_build_object(''brand'', c.brand, ''model'', c.model, ''imei1'', c.imei1, ''imei2'', c.imei2, ''serial_number'', c.serial_number, ''accessories'', c.accessories) from app.comodato_current(a.tenant_id) c where c.id is not null))';
begin
  d := pg_get_functiondef(f);
  if position('comodato_device' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, n, ''))) / length(n) <> 1 then raise exception 'contract_fill_data: trecho não encontrado'; end if;
  execute replace(d, n, r);
end $$;

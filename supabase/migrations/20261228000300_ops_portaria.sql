-- =============================================================================
-- Entrega 51 · portaria: ficha de visita com aprovação (PP-12), prestador recorrente (PP-13), arquivos privados e tarefas.
-- =============================================================================

-- Arquivos privados das áreas novas (nunca URL pública; leitura conferida por referência).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('ops-files', 'ops-files', false, 20971520,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'video/mp4', 'text/plain', 'text/csv']) on conflict (id) do nothing;
create table public.ops_files (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
  path text not null unique check (path ~ '^[0-9a-f-]{36}/[a-z_]{3,30}/[0-9a-f]{32}\.(jpg|jpeg|png|webp|pdf|mp4|txt|csv)$'),
  name text not null check (length(name) between 1 and 120), ref_type text not null, ref_id uuid not null, internal boolean not null default false,
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), revoked_at timestamptz,
  check (split_part(path, '/', 1) = tenant_id::text)
);
create index ops_files_ref_idx on public.ops_files (tenant_id, ref_type, ref_id);
create table app.ops_file_rules (ref_type text primary key, fn text not null);     -- função app.<fn>(tenant, ref, internal) -> boolean
revoke all on app.ops_file_rules from public, anon, authenticated;
create function app.can_ops_read(p_name text) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare f public.ops_files; r text; ok boolean := false;
begin
  select * into f from public.ops_files where path = p_name;
  if not found then return exists (select 1 from storage.objects o where o.bucket_id = 'ops-files' and o.name = p_name and o.owner = auth.uid() and app.is_member(app.path_tenant(p_name))); end if;
  if f.revoked_at is not null then return false; end if;
  select fn into r from app.ops_file_rules where ref_type = f.ref_type;
  if r is null then return false; end if;
  execute format('select app.%I($1, $2, $3)', r) into ok using f.tenant_id, f.ref_id, f.internal;
  return coalesce(ok, false);
end $$;
create function app.can_ops_upload(p_name text) returns boolean language sql stable security definer set search_path = '' as $$
  select p_name ~ '^[0-9a-f-]{36}/[a-z_]{3,30}/[0-9a-f]{32}\.(jpg|jpeg|png|webp|pdf|mp4|txt|csv)$' and app.is_member(app.path_tenant(p_name)) and app.can_operate(app.path_tenant(p_name))
    and exists (select 1 from app.ops_areas a where app.module_enabled(app.path_tenant(p_name), a.module_key) and a.area = split_part(p_name, '/', 2))
$$;
create policy pp_ops_files_select on storage.objects for select to authenticated using (bucket_id = 'ops-files' and app.can_ops_read(name));
create policy pp_ops_files_insert on storage.objects for insert to authenticated with check (bucket_id = 'ops-files' and app.can_ops_upload(name));
-- Anexa arquivos já enviados pelo próprio usuário (d.files = [{path,name}]) a um registro.
create function app.ops_attach(p_tenant uuid, d jsonb, p_type text, p_ref uuid, p_internal boolean default false) returns int language plpgsql security definer set search_path = '' as $$
declare f jsonb; n int := 0;
begin
  if coalesce(jsonb_typeof(d->'files'), 'null') <> 'array' then return 0; end if;
  if jsonb_array_length(d->'files') > 5 then raise exception 'Anexe no máximo 5 arquivos.' using errcode = '22023'; end if;
  for f in select * from jsonb_array_elements(d->'files') loop
    if split_part(coalesce(f->>'path', ''), '/', 1) <> p_tenant::text or not exists (select 1 from storage.objects o where o.bucket_id = 'ops-files' and o.name = f->>'path' and o.owner = auth.uid()) then
      raise exception 'Anexo não encontrado. Envie de novo.' using errcode = '22023'; end if;
    insert into public.ops_files (tenant_id, path, name, ref_type, ref_id, internal, created_by) values (p_tenant, f->>'path', left(coalesce(nullif(btrim(f->>'name'), ''), 'arquivo'), 120), p_type, p_ref, p_internal, auth.uid());
    n := n + 1;
  end loop;
  return n;
end $$;
create function app.ops_file_list(p_tenant uuid, p_type text, p_ref uuid, p_internal boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('path', path, 'name', name, 'internal', internal) order by created_at), '[]'::jsonb) from public.ops_files
   where tenant_id = p_tenant and ref_type = p_type and ref_id = p_ref and revoked_at is null and (p_internal or not internal)
$$;

-- Tarefas internas com responsável e prazo (contagens divergentes, conferências, pendências do plantão).
create table public.ops_tasks (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
  title text not null check (length(btrim(title)) between 3 and 160), detail text check (length(detail) <= 1000),
  ref_type text, ref_id uuid, dedupe text, priority text not null default 'normal' check (priority in ('normal', 'urgente')),
  assignee uuid references auth.users(id) on delete set null, due_at timestamptz,
  state text not null default 'aberta' check (state in ('aberta', 'concluida', 'cancelada')), result text check (length(result) <= 500),
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), closed_at timestamptz, closed_by uuid references auth.users(id) on delete set null
);
create unique index ops_tasks_dedupe_uq on public.ops_tasks (tenant_id, dedupe) where state = 'aberta' and dedupe is not null;
create index ops_tasks_open_idx on public.ops_tasks (tenant_id, due_at) where state = 'aberta';
create function app.ops_task(p_tenant uuid, p_title text, p_detail text, p_type text, p_ref uuid, p_dedupe text, p_priority text default 'normal', p_due interval default interval '1 day') returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  insert into public.ops_tasks (tenant_id, title, detail, ref_type, ref_id, dedupe, priority, assignee, due_at, created_by, created_at)
  values (p_tenant, left(p_title, 160), left(p_detail, 1000), p_type, p_ref, p_dedupe, p_priority, (app.on_duty(p_tenant))[1], app.now() + p_due, auth.uid(), app.now())
  on conflict (tenant_id, dedupe) where state = 'aberta' and dedupe is not null do nothing returning id into v;
  return v;
end $$;

-- -----------------------------------------------------------------------------
-- PP-12: pedido de visita com aprovação ou recusa explícita, prazo e alternativa assistida
-- -----------------------------------------------------------------------------
create table public.visit_requests (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null,
  visitor_name text not null check (length(btrim(visitor_name)) between 2 and 120), kind text not null check (kind in ('visita', 'prestador', 'entrega', 'outro')),
  company text check (length(company) <= 80), document_last4 text check (document_last4 is null or document_last4 ~ '^[0-9A-Za-z]{4}$'), plate text check (app.valid_plate(plate)), post_id uuid,
  state text not null default 'pendente' check (state in ('pendente', 'aprovada', 'recusada', 'usada', 'cancelada')),
  expires_at timestamptz not null, requested_by uuid references auth.users(id) on delete set null, requested_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null, decided_by_name text check (length(decided_by_name) <= 120), decided_at timestamptz,
  channel text check (channel in ('app', 'interfone', 'telefone', 'presencial')), verification text check (length(verification) <= 200), deny_reason text check (length(deny_reason) <= 200),
  visit_id uuid, unique (tenant_id, id),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade,
  foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete set null (post_id),
  foreign key (tenant_id, visit_id) references public.visitor_visits (tenant_id, id) on delete set null (visit_id)
);
create index visit_requests_open_idx on public.visit_requests (tenant_id, requested_at desc);
create function app.visit_request_json(r public.visit_requests) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'unit_id', r.unit_id, 'unit', app.unit_name(r.tenant_id, r.unit_id), 'visitor_name', r.visitor_name, 'kind', r.kind, 'company', r.company, 'requested_at', r.requested_at, 'expires_at', r.expires_at,
    'state', case when r.state in ('pendente', 'aprovada') and r.expires_at <= app.now() then 'vencida' else r.state end, 'decided_by', coalesce(r.decided_by_name, app.who(r.decided_by)), 'channel', r.channel, 'deny_reason', r.deny_reason,
    'post', (select name from public.guard_posts where id = r.post_id), 'visit_id', r.visit_id)
$$;
-- Entrada registrada no motor já existente (visitor_entry): sem segundo cadastro, com guarita e origem.
create function app.ops_entry(p_tenant uuid, p_key text, p_post uuid, p_qr text, p_unit uuid, p_name text, p_kind text, p_by text, p_profile uuid, p_doc text, p_company text, p_plate text, p_channel text, p_gtype text, p_gid uuid, p_distinct boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  perform set_config('app.ops_post', coalesce(p_post::text, ''), true);
  r := public.visitor_entry(p_tenant, p_key, p_qr, p_unit, p_name, p_kind, p_by, null, p_profile, p_doc, p_company, null, null, p_distinct, p_plate, p_channel);
  perform set_config('app.ops_post', '', true);
  if p_gtype is not null then update public.visitor_visits set grant_type = p_gtype, grant_id = p_gid where tenant_id = p_tenant and id = (r->>'id')::uuid; end if;
  return r;
end $$;

-- PP-13: autorização recorrente (até 1 ano), com exceções de calendário e virada do dia
create table public.service_grants (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null, profile_id uuid not null,
  company text check (length(company) <= 80), weekdays smallint[] not null check (cardinality(weekdays) between 1 and 7), time_from time not null, time_until time not null check (time_until <> time_from),
  valid_from date not null, valid_until date not null, block_holidays boolean not null default true, exceptions date[] not null default '{}' check (cardinality(exceptions) <= 60),
  state text not null default 'ativa' check (state in ('ativa', 'revogada')), created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), revoked_at timestamptz,
  origin_type text, origin_id uuid,
  check (valid_until >= valid_from and valid_until <= valid_from + 366),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade, foreign key (tenant_id, profile_id) references public.visitor_profiles (tenant_id, id) on delete cascade, unique (tenant_id, id)
);
create index service_grants_idx on public.service_grants (tenant_id, state, valid_until);
create table public.tenant_holidays (tenant_id uuid not null references public.tenants(id) on delete cascade, day date not null, name text not null check (length(name) between 2 and 60), primary key (tenant_id, day));
create function app.grant_check(g public.service_grants) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare l timestamp := app.tenant_local(g.tenant_id); dia date := l::date;
begin
  if g.time_from > g.time_until and l::time < g.time_until then dia := dia - 1; end if;     -- madrugada pertence ao dia em que a janela começou
  return case when g.state <> 'ativa' then '{"ok":false,"reason":"Autorização revogada."}'::jsonb
    when dia < g.valid_from then jsonb_build_object('ok', false, 'reason', 'Autorização futura: começa em ' || to_char(g.valid_from, 'DD/MM/YYYY') || '.')
    when dia > g.valid_until then '{"ok":false,"reason":"Autorização vencida."}'::jsonb
    when dia = any (g.exceptions) then '{"ok":false,"reason":"Data excluída no calendário desta autorização."}'::jsonb
    when g.block_holidays and exists (select 1 from public.tenant_holidays h where h.tenant_id = g.tenant_id and h.day = dia) then '{"ok":false,"reason":"Feriado no calendário do condomínio."}'::jsonb
    when not app.ops_window_ok(g.weekdays, g.time_from, g.time_until, l) then jsonb_build_object('ok', false, 'reason', 'Fora do dia ou horário: ' || app.ops_window_text(g.weekdays, g.time_from, g.time_until) || '.')
    else '{"ok":true}'::jsonb end;
end $$;
-- Encerrar a origem também encerra autorizações recorrentes criadas por ela.
create or replace function app.end_origin(p_tenant uuid, p_type text, p_origin uuid) returns int language plpgsql security definer set search_path = '' as $$
declare n int; m int;
begin
  update public.pass_origins set ended_at = app.now() where tenant_id = p_tenant and origin_type = p_type and origin_id = p_origin and ended_at is null;
  update public.visitor_passes p set status = 'revoked', revoked_at = now() where p.tenant_id = p_tenant and p.status = 'active'
     and exists (select 1 from public.pass_origins o where o.pass_id = p.id and o.origin_type = p_type and o.origin_id = p_origin)
     and not exists (select 1 from public.pass_origins o where o.pass_id = p.id and o.ended_at is null);
  get diagnostics n = row_count;
  update public.service_grants set state = 'revogada', revoked_at = app.now() where tenant_id = p_tenant and origin_type = p_type and origin_id = p_origin and state = 'ativa';
  get diagnostics m = row_count;
  return n + m;
end $$;

insert into app.ops_areas values ('visit_desk', 'portaria_plus', 'staff', array['exit', 'provider_revoke', 'cancel']), ('visit_approval', 'portaria_plus', 'member', array['deny', 'provider_revoke']);
create function app.providers_json(p_tenant uuid, p_units uuid[]) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', p.full_name, 'company', case when p_units is null then coalesce(g.company, p.company) else g.company end, 'unit_id', g.unit_id, 'unit', app.unit_name(p_tenant, g.unit_id), 'window', app.ops_window_text(g.weekdays, g.time_from, g.time_until),
      'valid_from', g.valid_from, 'valid_until', g.valid_until, 'state', g.state, 'now', app.grant_check(g), 'blocked', case when p_units is null then p.blocked end, 'inside', exists (select 1 from public.visitor_visits v where v.tenant_id = p_tenant and v.profile_id = p.id and v.checked_out_at is null and not v.denied and (p_units is null or v.unit_id = g.unit_id))) order by p.full_name), '[]'::jsonb)
    from public.service_grants g join public.visitor_profiles p on p.id = g.profile_id
   where g.tenant_id = p_tenant and (p_units is null or g.unit_id = any (p_units)) and (g.state = 'ativa' or g.revoked_at > app.now() - interval '30 days')
$$;
create function app.posts_json(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.guard_posts where tenant_id = p_tenant and active and app.module_enabled(p_tenant, 'sites')
$$;
create function app.visit_desk_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('units', app.ops_units(p_tenant, false), 'posts', app.posts_json(p_tenant), 'my_post', app.ops_current_post(p_tenant),
    'requests', (select coalesce(jsonb_agg(app.visit_request_json(r) order by r.requested_at desc), '[]'::jsonb) from public.visit_requests r where r.tenant_id = p_tenant and r.requested_at > app.now() - interval '24 hours'),
    'providers', app.providers_json(p_tenant, null),
    'inside', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.visitor_name, 'unit', app.unit_name(p_tenant, v.unit_id), 'kind', v.kind, 'since', v.checked_in_at, 'post_in', (select name from public.guard_posts where id = v.post_in), 'plate', v.vehicle_plate,
        'overstay', v.checked_in_at < app.now() - make_interval(hours => (app.concierge_cfg(p_tenant)).max_stay_hours)) order by v.checked_in_at), '[]'::jsonb) from public.visitor_visits v where v.tenant_id = p_tenant and v.checked_out_at is null and not v.denied),
    'holidays', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'name', name) order by day), '[]'::jsonb) from public.tenant_holidays where tenant_id = p_tenant and day >= app.now()::date - 1),
    'can_approve', app.has_perm(p_tenant, 'approve'))
$$;
create function app.provider_save(p_tenant uuid, d jsonb, p_id uuid, p_unit uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare pr public.visitor_profiles; ex date[];
begin
  pr := app.visitor_profile_upsert(p_tenant, app.ops_s(d, 'name', 2, 120, 'Nome'), 'prestador', upper(nullif(btrim(coalesce(d->>'document_last4', '')), '')), app.ops_s(d, 'company', 0, 80, 'Empresa'), null);
  if pr.blocked then perform app.ops_fail(case when app.is_staff(p_tenant) then 'Cadastro com entrada bloqueada. Fale com a administração.' else 'Não foi possível autorizar por aqui. Fale com a administração.' end); end if;
  select coalesce(array_agg(x::date), '{}') into ex from jsonb_array_elements_text(case when jsonb_typeof(d->'exceptions') = 'array' then d->'exceptions' else '[]'::jsonb end) x;
  insert into public.service_grants (id, tenant_id, unit_id, profile_id, company, weekdays, time_from, time_until, valid_from, valid_until, block_holidays, exceptions, created_by)
  values (p_id, p_tenant, p_unit, pr.id, app.ops_s(d, 'company', 0, 80, 'Empresa'), app.ops_days(d, 'weekdays'), app.ops_hour(d, 'time_from'), app.ops_hour(d, 'time_until'), app.ops_day(d, 'valid_from'), app.ops_day(d, 'valid_until'), coalesce(d->>'block_holidays', 'true') <> 'false', ex, auth.uid());
  return jsonb_build_object('id', p_id, 'state', 'ativa');
exception when not_null_violation then raise exception 'Informe dias, horário e vigência.' using errcode = '22023';
end $$;
create function app.visit_desk_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.visit_requests; g public.service_grants; c jsonb; u uuid; m record; post uuid := app.ops_id(d, 'post_id'); v public.visitor_visits; n int := 0;
begin
  if post is not null and not exists (select 1 from public.guard_posts where tenant_id = p_tenant and id = post and active) then perform app.ops_fail('Posto não encontrado.'); end if;
  post := coalesce(post, app.ops_current_post(p_tenant));
  if p_action = 'request' then
    u := app.ops_unit(p_tenant, d, 'unit_id'); c := app.route_check(p_tenant, post, (select sector_id from public.unit_sites where unit_id = u));
    if not (c->>'ok')::boolean then perform app.ops_fail(c->>'reason'); end if;
    insert into public.visit_requests (id, tenant_id, unit_id, visitor_name, kind, company, document_last4, plate, post_id, expires_at, requested_by, requested_at)
    values (p_id, p_tenant, u, app.ops_s(d, 'visitor_name', 2, 120, 'Nome'), app.ops_in(d, 'kind', array['visita','prestador','entrega','outro'], 'visita'), app.ops_s(d, 'company', 0, 80, 'Empresa'), upper(nullif(btrim(coalesce(d->>'document_last4', '')), '')),
      app.norm_plate(d->>'plate'), post, app.now() + make_interval(mins => app.ops_n(d, 'minutes', 1, 30, 5)::int), auth.uid(), app.now());
    for m in select user_id from public.unit_memberships where tenant_id = p_tenant and unit_id = u and status = 'active' union
      select to_user from public.unit_delegations where tenant_id = p_tenant and unit_id = u and 'visitas' = any (scopes) and revoked_at is null and starts_at <= app.now() and ends_at > app.now() loop
      perform app.ops_notify(p_tenant, m.user_id, 'Visita aguardando sua resposta', 'A portaria aguarda sua autorização. Abra Visitas para aprovar ou recusar.'); n := n + 1;
    end loop;
    return jsonb_build_object('id', p_id, 'state', 'pendente', 'notified', n, 'assisted_only', n = 0);
  elsif p_action in ('assist', 'cancel', 'enter') then
    select * into r from public.visit_requests where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found then perform app.ops_fail('Pedido não encontrado.'); end if;
    if p_action = 'cancel' then
      if r.state not in ('pendente', 'aprovada') then perform app.ops_fail('Pedido já encerrado.'); end if;
      update public.visit_requests set state = 'cancelada' where id = r.id; return jsonb_build_object('id', r.id, 'state', 'cancelada');
    end if;
    if r.state = 'usada' then perform app.ops_fail('Esta autorização já foi usada.'); end if;
    if r.expires_at <= app.now() then perform app.ops_fail('Prazo do pedido vencido. Faça um novo pedido.'); end if;
    if p_action = 'assist' then       -- morador sem app: decisão por outro canal, com conferência registrada
      if r.state <> 'pendente' then perform app.ops_fail('Pedido já respondido.'); end if;
      update public.visit_requests set state = case when app.ops_yes(d, 'approve') then 'aprovada' else 'recusada' end, decided_by = auth.uid(), decided_by_name = app.ops_s(d, 'person', 2, 120, 'Quem respondeu'), decided_at = app.now(),
        channel = app.ops_in(d, 'channel', array['interfone','telefone','presencial']), verification = app.ops_s(d, 'verification', 4, 200, 'Como conferiu a identidade'), deny_reason = case when not app.ops_yes(d, 'approve') then app.ops_s(d, 'reason', 3, 200, 'Motivo') end,
        expires_at = greatest(expires_at, app.now() + interval '10 minutes') where id = r.id returning * into r;
      return jsonb_build_object('id', r.id, 'state', r.state);
    end if;
    if r.state <> 'aprovada' then perform app.ops_fail('A entrada depende de aprovação.'); end if;
    c := app.ops_entry(p_tenant, 'vr-' || r.id, coalesce(post, r.post_id), null, r.unit_id, r.visitor_name, r.kind, coalesce(r.decided_by_name, app.who(r.decided_by), 'Morador'), null, r.document_last4, r.company, r.plate, r.channel, 'visit_request', r.id, app.ops_yes(d, 'confirm_distinct'));
    update public.visit_requests set state = 'usada', visit_id = (c->>'id')::uuid where id = r.id;
    return c || jsonb_build_object('id', r.id, 'visit_id', c->>'id', 'state', case when (c->>'denied')::boolean then 'negada' else 'usada' end);
  elsif p_action = 'qr' then
    c := app.ops_entry(p_tenant, 'qr-' || p_id, post, app.ops_s(d, 'qr', 10, 120, 'QR'), null, null, null, null, null, upper(nullif(btrim(coalesce(d->>'document_last4', '')), '')), null, app.norm_plate(d->>'plate'), null, null, null, app.ops_yes(d, 'confirm_distinct'));
    return c || jsonb_build_object('state', case when (c->>'denied')::boolean then 'negada' else 'dentro' end);
  elsif p_action = 'exit' then        -- qualquer guarita encerra; repetir devolve o mesmo resultado
    select * into v from public.visitor_visits where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found then perform app.ops_fail('Visita não encontrada.'); end if;
    if v.checked_out_at is null then update public.visitor_visits set post_out = post where id = v.id; end if;
    return public.visitor_check_out(p_tenant, v.id) || jsonb_build_object('state', 'saiu');
  elsif p_action = 'provider_save' then return app.provider_save(p_tenant, d, p_id, app.ops_unit(p_tenant, d, 'unit_id'));
  elsif p_action in ('provider_enter', 'provider_revoke') then
    select * into g from public.service_grants where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found then perform app.ops_fail('Autorização não encontrada.'); end if;
    if p_action = 'provider_revoke' then update public.service_grants set state = 'revogada', revoked_at = app.now() where id = g.id; return jsonb_build_object('id', g.id, 'state', 'revogada'); end if;
    c := app.grant_check(g); if not (c->>'ok')::boolean then perform app.ops_fail(c->>'reason'); end if;
    c := app.ops_entry(p_tenant, 'sg-' || p_id, post, null, g.unit_id, null, 'prestador', 'Autorização recorrente', g.profile_id, null, g.company, app.norm_plate(d->>'plate'), 'lista', 'service_grant', g.id);
    return c || jsonb_build_object('state', case when (c->>'denied')::boolean then 'negada' else 'dentro' end);
  elsif p_action = 'holiday' then
    perform app.require(app.has_perm(p_tenant, 'settings') or app.has_perm(p_tenant, 'approve'));
    if app.ops_yes(d, 'remove') then delete from public.tenant_holidays where tenant_id = p_tenant and day = app.ops_day(d, 'day');
    else insert into public.tenant_holidays values (p_tenant, app.ops_day(d, 'day'), app.ops_s(d, 'name', 2, 60, 'Nome')) on conflict (tenant_id, day) do update set name = excluded.name; end if;
    return jsonb_build_object('id', p_id);
  end if;
  return null;
end $$;
create function app.visit_approval_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare mine uuid[];
begin
  select coalesce(array_agg(u), '{}') into mine from (select unnest(app.resident_units(p_tenant)) u union
    select unit_id from public.unit_delegations where tenant_id = p_tenant and to_user = auth.uid() and app.delegated(p_tenant, unit_id, 'visitas')) x;
  return jsonb_build_object('units', app.ops_units(p_tenant, true), 'providers', app.providers_json(p_tenant, mine),
    'requests', (select coalesce(jsonb_agg(app.visit_request_json(r) order by r.requested_at desc), '[]'::jsonb) from public.visit_requests r where r.tenant_id = p_tenant and r.unit_id = any (mine)
      and r.requested_at > app.now() - interval '7 days' and app.resident_sees(p_tenant, r.unit_id, r.requested_at)));
end $$;
create function app.visit_approval_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.visit_requests; u uuid; v uuid;
begin
  if p_action in ('approve', 'deny') then
    select * into r from public.visit_requests where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found or not app.acts_for(p_tenant, r.unit_id, 'visitas') then raise exception 'Pedido não encontrado.' using errcode = 'P0002'; end if;
    if r.state <> 'pendente' or r.expires_at <= app.now() then perform app.ops_fail('Este pedido já foi respondido ou venceu.'); end if;
    update public.visit_requests set state = case p_action when 'approve' then 'aprovada' else 'recusada' end, decided_by = auth.uid(), decided_at = app.now(), channel = 'app', deny_reason = case when p_action = 'deny' then coalesce(app.ops_s(d, 'reason', 0, 200, 'Motivo'), 'Recusada pelo morador') end,
      expires_at = greatest(expires_at, app.now() + interval '10 minutes') where id = r.id returning * into r;
    perform app.ops_notify(p_tenant, r.requested_by, 'Resposta de visita', case p_action when 'approve' then 'Uma visita foi aprovada pela unidade.' else 'Uma visita foi recusada pela unidade.' end);
    return jsonb_build_object('id', r.id, 'state', r.state);
  elsif p_action = 'provider_save' then
    u := app.ops_unit(p_tenant, d, 'unit_id'); perform app.require(app.acts_for(p_tenant, u, 'visitas'));
    return app.provider_save(p_tenant, d, p_id, u);
  elsif p_action = 'provider_revoke' then
    update public.service_grants set state = 'revogada', revoked_at = app.now() where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state = 'ativa' and app.acts_for(p_tenant, unit_id, 'visitas') returning id into v;
    if v is null then perform app.ops_fail('Autorização não encontrada.'); end if;
    return jsonb_build_object('id', v, 'state', 'revogada');
  end if;
  return null;
end $$;

select app.ops_seal('ops_files', 'ops_tasks', 'visit_requests', 'service_grants', 'tenant_holidays');
revoke all on function app.can_ops_read(text), app.can_ops_upload(text), app.visit_request_json(public.visit_requests), app.grant_check(public.service_grants), app.providers_json(uuid, uuid[]), app.posts_json(uuid), app.provider_save(uuid, jsonb, uuid, uuid) from public, anon, authenticated;
grant execute on function app.can_ops_read(text), app.can_ops_upload(text) to authenticated;

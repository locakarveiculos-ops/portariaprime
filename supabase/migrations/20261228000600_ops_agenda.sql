-- =============================================================================
-- Entrega 51 · agenda única: espaços e convidados (PP-37), obras, mudanças e elevador (PP-30), docas e cargas (PP-35).
-- A disputa pelo mesmo horário é decidida no banco: o recurso é travado antes de conferir conflito.
-- =============================================================================
create table public.booking_resources (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, kind text not null check (kind in ('espaco', 'elevador', 'mudanca', 'obra', 'vaga_carga', 'doca')), name text not null check (length(btrim(name)) between 2 and 80),
  capacity int check (capacity between 1 and 5000), weekdays smallint[], open_from time, open_until time, min_minutes int not null default 30 check (min_minutes between 5 and 1440), max_minutes int not null default 720 check (max_minutes between 5 and 43200),
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 720), advance_days int not null default 90 check (advance_days between 0 and 366), needs_approval boolean not null default false, needs_inspection boolean not null default false, documents text check (length(documents) <= 500), rules text check (length(rules) <= 2000),
  fee_cents int check (fee_cents between 1 and 100000000), sector_id uuid, active boolean not null default true, created_at timestamptz not null default now(), unique (tenant_id, id),
  check ((open_from is null) = (open_until is null) and (open_from is null or open_from < open_until) and max_minutes >= min_minutes), foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete set null (sector_id)
);
create unique index booking_resources_name_uq on public.booking_resources (tenant_id, app.norm_text(name)) where active;
create table public.booking_blocks (id uuid primary key default gen_random_uuid(), tenant_id uuid not null, resource_id uuid not null, starts_at timestamptz not null, ends_at timestamptz not null check (ends_at > starts_at), reason text not null check (length(btrim(reason)) between 3 and 200), active boolean not null default true,
  foreign key (tenant_id, resource_id) references public.booking_resources (tenant_id, id) on delete cascade);
create index booking_blocks_idx on public.booking_blocks (resource_id, starts_at) where active;
create table public.bookings (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, resource_id uuid not null, parent_id uuid references public.bookings(id) on delete cascade, unit_id uuid, company_id uuid, title text not null check (length(btrim(title)) between 2 and 120), people int check (people between 1 and 5000),
  starts_at timestamptz not null, ends_at timestamptz not null check (ends_at > starts_at), state text not null check (state in ('pendente', 'confirmada', 'fila', 'recusada', 'cancelada', 'concluida')), requested_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
  exception_reason text check (length(exception_reason) <= 300), close_reason text check (length(close_reason) <= 300), closed_at timestamptz, fee_cents int, fee_state text check (fee_state in ('a_solicitar', 'solicitada', 'dispensada')),
  carrier text check (length(carrier) <= 100), driver text check (length(driver) <= 120), driver_doc4 text check (driver_doc4 ~ '^[0-9A-Z]{4}$'), plate text check (app.valid_plate(plate)), receiver text check (length(receiver) <= 120), cargo text check (cargo in ('agendada', 'sem_documento', 'chegou', 'na_doca', 'concluida', 'atrasada')), arrived_at timestamptz, late_notified boolean not null default false, docs_state text check (docs_state in ('pendente', 'entregue', 'conferida')),
  unique (tenant_id, id), foreign key (tenant_id, resource_id) references public.booking_resources (tenant_id, id) on delete cascade, foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade, foreign key (tenant_id, company_id) references public.companies (tenant_id, id) on delete cascade
);
create index bookings_busy_idx on public.bookings (resource_id, starts_at, ends_at) where state in ('pendente', 'confirmada');
create index bookings_queue_idx on public.bookings (resource_id, created_at) where state = 'fila';
create index bookings_tenant_idx on public.bookings (tenant_id, starts_at desc);
create table public.booking_guests (id uuid primary key default gen_random_uuid(), booking_id uuid not null references public.bookings(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 120), kind text not null default 'visita' check (kind in ('visita', 'prestador')), pass_id uuid, created_at timestamptz not null default now());
create index booking_guests_idx on public.booking_guests (booking_id);
create table public.booking_events (id bigint generated always as identity primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, booking_id uuid not null references public.bookings(id) on delete cascade, kind text not null check (length(kind) <= 40), note text check (length(note) <= 500), ok boolean, by_user uuid, at timestamptz not null default now());
create index booking_events_idx on public.booking_events (booking_id, id);

create function app.booking_conflict(p_resource uuid, p_from timestamptz, p_until timestamptz, p_buffer int, p_except uuid default null) returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select 'Bloqueado: ' || b.reason from public.booking_blocks b where b.resource_id = p_resource and b.active and b.starts_at < p_until and b.ends_at > p_from limit 1),
    (select 'Horário já reservado.' from public.bookings x where x.resource_id = p_resource and x.state in ('pendente', 'confirmada') and x.id is distinct from p_except and x.starts_at < p_until + make_interval(mins => p_buffer) and x.ends_at + make_interval(mins => p_buffer) > p_from limit 1))
$$;
create function app.booking_window(r public.booking_resources, p_from timestamptz, p_until timestamptz) returns text language plpgsql stable security definer set search_path = '' as $$
declare z text := (select timezone from public.tenants where id = r.tenant_id); a timestamp := p_from at time zone z; b timestamp := p_until at time zone z; m numeric := extract(epoch from p_until - p_from) / 60;
begin
  if p_from < app.now() - interval '5 minutes' then return 'Escolha um horário futuro.'; end if;
  if p_from > app.now() + make_interval(days => r.advance_days) then return format('Reserve com até %s dias de antecedência.', r.advance_days); end if;
  if m < r.min_minutes or m > r.max_minutes then return format('Duração de %s a %s minutos.', r.min_minutes, r.max_minutes); end if;
  if r.weekdays is not null and not (extract(dow from a)::smallint = any (r.weekdays)) then return 'Dia não permitido para este recurso.'; end if;
  if r.open_from is not null and (a::date <> b::date or a::time < r.open_from or b::time > r.open_until) then return format('Funciona das %s às %s.', to_char(r.open_from, 'HH24:MI'), to_char(r.open_until, 'HH24:MI')); end if;
  return null;
end $$;
create function app.booking_log(b public.bookings, p_kind text, p_note text default null, p_ok boolean default null) returns void language sql security definer set search_path = '' as $$
  insert into public.booking_events (tenant_id, booking_id, kind, note, ok, by_user, at) values (b.tenant_id, b.id, p_kind, left(p_note, 500), p_ok, auth.uid(), clock_timestamp())
$$;
-- Cancelou ou mudou de horário: a fila anda, sempre em ordem de chegada e só se couber.
create function app.booking_promote(p_tenant uuid, p_resource uuid) returns int language plpgsql security definer set search_path = '' as $$
declare r public.booking_resources; b public.bookings; n int := 0;
begin
  select * into r from public.booking_resources where id = p_resource for update;
  for b in select * from public.bookings where resource_id = p_resource and state = 'fila' and starts_at > app.now() order by created_at, id for update loop
    if app.booking_conflict(p_resource, b.starts_at, b.ends_at, r.buffer_minutes, b.id) is null then
      update public.bookings set state = case when r.needs_approval then 'pendente' else 'confirmada' end where id = b.id; perform app.booking_log(b, 'saiu_da_fila'); perform app.ops_notify(p_tenant, b.requested_by, 'Reserva liberada', 'Um horário da fila de espera ficou disponível para você.'); n := n + 1;
    end if;
  end loop;
  return n;
end $$;
create function app.booking_close(b public.bookings, p_state text, p_reason text) returns int language plpgsql security definer set search_path = '' as $$
declare k public.bookings; n int := 0;
begin
  for k in update public.bookings set state = p_state, close_reason = left(p_reason, 300), closed_at = app.now() where (id = b.id or parent_id = b.id) and state in ('pendente', 'confirmada', 'fila') returning * loop
    n := n + app.end_origin(k.tenant_id, 'booking', k.id); perform app.booking_log(k, p_state, p_reason); perform app.booking_promote(k.tenant_id, k.resource_id);
  end loop;
  return n;
end $$;
create function app.booking_json(b public.bookings, p_full boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', b.id, 'resource_id', b.resource_id, 'resource', r.name, 'kind', r.kind, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'state', b.state) || case when p_full then jsonb_build_object('title', b.title, 'unit', app.unit_name(b.tenant_id, b.unit_id), 'company', (select name from public.companies where id = b.company_id), 'people', b.people,
      'documents', r.documents, 'docs_state', b.docs_state, 'files', app.ops_file_list(b.tenant_id, 'booking', b.id, true), 'needs_inspection', r.needs_inspection, 'fee_cents', b.fee_cents, 'fee_state', b.fee_state, 'exception', b.exception_reason, 'close_reason', b.close_reason, 'cargo', b.cargo, 'carrier', b.carrier, 'driver', b.driver, 'plate', b.plate, 'receiver', b.receiver, 'arrived_at', b.arrived_at, 'mine', b.requested_by = auth.uid(),
      'linked', (select coalesce(jsonb_agg(q.name), '[]'::jsonb) from public.bookings k join public.booking_resources q on q.id = k.resource_id where k.parent_id = b.id), 'guests', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind) order by g.name), '[]'::jsonb) from public.booking_guests g where g.booking_id = b.id),
      'log', (select coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'note', e.note, 'ok', e.ok, 'at', e.at) order by e.id), '[]'::jsonb) from public.booking_events e where e.booking_id = b.id)) else '{}'::jsonb end
  from public.booking_resources r where r.id = b.resource_id
$$;
insert into app.ops_areas values ('booking', 'booking', 'member', array['cancel', 'inspect', 'cargo', 'finish', 'docs']);
create function app.booking_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); f timestamptz := coalesce(app.ops_t(p_args, 'from'), app.now() - interval '1 day'); t timestamptz := coalesce(app.ops_t(p_args, 'until'), app.now() + interval '45 days'); mine uuid[] := app.resident_units(p_tenant); comps uuid[];
begin
  select coalesce(array_agg(c.id), '{}') into comps from public.companies c where c.tenant_id = p_tenant and app.company_role(p_tenant, c.id) in ('responsavel', 'recepcao');
  return jsonb_build_object('staff', st, 'can_manage', app.has_perm(p_tenant, 'settings'), 'sectors', case when st then (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.sectors where tenant_id = p_tenant and active) end, 'can_approve', app.has_perm(p_tenant, 'approve'), 'units', app.ops_units(p_tenant, not st), 'companies', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.companies where tenant_id = p_tenant and state = 'ativa' and (st or id = any (comps))),
    'resources', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'name', r.name, 'capacity', r.capacity, 'window', app.ops_window_text(r.weekdays, r.open_from, r.open_until), 'weekdays', to_jsonb(r.weekdays), 'open_from', to_char(r.open_from, 'HH24:MI'), 'open_until', to_char(r.open_until, 'HH24:MI'), 'sector_id', r.sector_id, 'min_minutes', r.min_minutes, 'max_minutes', r.max_minutes, 'buffer_minutes', r.buffer_minutes, 'needs_approval', r.needs_approval, 'needs_inspection', r.needs_inspection, 'documents', r.documents, 'rules', r.rules, 'fee_cents', r.fee_cents) order by r.kind, r.name), '[]'::jsonb) from public.booking_resources r where r.tenant_id = p_tenant and r.active),
    'items', (select coalesce(jsonb_agg(app.booking_json(b, true) order by b.starts_at), '[]'::jsonb) from public.bookings b where b.tenant_id = p_tenant and b.parent_id is null and b.ends_at > f and b.starts_at < t and (st or (b.unit_id = any (mine) and app.resident_sees(p_tenant, b.unit_id, b.created_at)) or b.company_id = any (comps) or b.requested_by = auth.uid())),
    -- Ocupação alheia aparece sem nome nem unidade.
    'busy', (select coalesce(jsonb_agg(x order by x->>'starts_at'), '[]'::jsonb) from (select jsonb_build_object('resource_id', b.resource_id, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'kind', 'reserva') x from public.bookings b where b.tenant_id = p_tenant and b.state in ('pendente', 'confirmada') and b.ends_at > app.now() and b.starts_at < t
      union all select jsonb_build_object('id', case when st then k.id end, 'resource_id', k.resource_id, 'starts_at', k.starts_at, 'ends_at', k.ends_at, 'kind', 'bloqueio', 'reason', k.reason) from public.booking_blocks k where k.tenant_id = p_tenant and k.active and k.ends_at > app.now()) q));
end $$;
create function app.booking_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare mgr boolean := app.has_perm(p_tenant, 'approve'); st boolean := app.is_staff(p_tenant); r public.booking_resources; b public.bookings; u uuid; co uuid; ids uuid[]; i uuid; f timestamptz := app.ops_t(d, 'starts_at'); t timestamptz := app.ops_t(d, 'ends_at'); why text; ex text; s text; g jsonb; n int; first uuid;
begin
  if p_action = 'resource_save' then
    perform app.require(app.has_perm(p_tenant, 'settings')); i := coalesce(app.ops_id(d, 'id'), p_id);
    insert into public.booking_resources as x (id, tenant_id, kind, name, capacity, weekdays, open_from, open_until, min_minutes, max_minutes, buffer_minutes, advance_days, needs_approval, needs_inspection, documents, rules, fee_cents, sector_id)
    values (i, p_tenant, app.ops_in(d, 'kind', array['espaco', 'elevador', 'mudanca', 'obra', 'vaga_carga', 'doca']), app.ops_s(d, 'name', 2, 80, 'Nome'), nullif(app.ops_n(d, 'capacity', 0, 5000, 0), 0)::int, app.ops_days(d, 'weekdays'), app.ops_hour(d, 'open_from'), app.ops_hour(d, 'open_until'), app.ops_n(d, 'min_minutes', 5, 1440, 30)::int, app.ops_n(d, 'max_minutes', 5, 43200, 720)::int, app.ops_n(d, 'buffer_minutes', 0, 720, 0)::int, app.ops_n(d, 'advance_days', 0, 366, 90)::int,
      app.ops_yes(d, 'needs_approval'), app.ops_yes(d, 'needs_inspection'), app.ops_s(d, 'documents', 0, 500, 'Documentos'), app.ops_s(d, 'rules', 0, 2000, 'Regras'), nullif(app.ops_n(d, 'fee_cents', 0, 100000000, 0), 0)::int, app.ops_id(d, 'sector_id'))
    on conflict (id) do update set name = excluded.name, capacity = excluded.capacity, weekdays = excluded.weekdays, open_from = excluded.open_from, open_until = excluded.open_until, min_minutes = excluded.min_minutes, max_minutes = excluded.max_minutes, buffer_minutes = excluded.buffer_minutes, advance_days = case when d ? 'advance_days' then excluded.advance_days else x.advance_days end, needs_approval = excluded.needs_approval, needs_inspection = excluded.needs_inspection, documents = excluded.documents, rules = excluded.rules, fee_cents = excluded.fee_cents, sector_id = excluded.sector_id where x.tenant_id = p_tenant returning id into i;
    if i is null then perform app.ops_fail('Recurso não encontrado.'); end if; return jsonb_build_object('id', i);
  elsif p_action = 'block' then
    perform app.require(app.has_perm(p_tenant, 'settings')); select * into r from public.booking_resources where tenant_id = p_tenant and id = app.ops_id(d, 'resource_id') for update; if not found then perform app.ops_fail('Recurso não encontrado.'); end if;
    insert into public.booking_blocks (id, tenant_id, resource_id, starts_at, ends_at, reason) values (p_id, p_tenant, r.id, f, t, app.ops_s(d, 'reason', 3, 200, 'Motivo')); select count(*) into n from public.bookings x where x.resource_id = r.id and x.state in ('pendente', 'confirmada') and x.starts_at < t and x.ends_at > f;
    return jsonb_build_object('id', p_id, 'state', 'bloqueado', 'conflicts', n);
  elsif p_action = 'unblock' then update public.booking_blocks set active = false where tenant_id = p_tenant and id = app.ops_id(d, 'id') and app.has_perm(p_tenant, 'settings') returning resource_id into i; if i is null then perform app.ops_fail('Bloqueio não encontrado.'); end if; perform app.booking_promote(p_tenant, i); return jsonb_build_object('id', app.ops_id(d, 'id'), 'state', 'liberado');
  elsif p_action = 'book' then
    u := app.ops_unit(p_tenant, d, 'unit_id', false); co := app.ops_id(d, 'company_id'); if co is not null and not (st or app.company_role(p_tenant, co) in ('responsavel', 'recepcao')) then co := null; end if;
    perform app.require(st or (u is not null and app.acts_for(p_tenant, u, 'reservas')) or co is not null, 'Reserve pela sua unidade ou empresa.'); if f is null or t is null or t <= f then raise exception 'Informe início e fim.' using errcode = '22023'; end if;
    ids := array[app.ops_id(d, 'resource_id')] || array_remove(app.ops_ids(d, 'also', 5), app.ops_id(d, 'resource_id')); ex := app.ops_s(d, 'exception', 0, 300, 'Justificativa da exceção'); if ex is not null and not mgr then perform app.ops_fail('Exceção depende da administração.'); end if;
    for r in select * from public.booking_resources where tenant_id = p_tenant and id = any (ids) and active order by id for update loop      -- ordem fixa evita impasse entre pedidos simultâneos
      n := coalesce(n, 0) + 1; why := app.booking_window(r, f, t); if why is not null and ex is null then perform app.ops_fail(r.name || ': ' || why); end if;
      if r.capacity is not null and coalesce(app.ops_n(d, 'people', 0, 5000, 0), 0) > r.capacity then perform app.ops_fail(format('%s comporta até %s pessoas.', r.name, r.capacity)); end if;
      why := app.booking_conflict(r.id, f, t, r.buffer_minutes); if why is not null then if app.ops_yes(d, 'waitlist') and why not like 'Bloqueado%' and cardinality(ids) = 1 then s := 'fila'; else perform app.ops_fail(r.name || ': ' || why); end if; end if;
      if r.needs_approval and not mgr then s := coalesce(s, 'pendente'); end if;
    end loop;
    if n is distinct from cardinality(ids) then perform app.ops_fail('Recurso não encontrado ou inativo.'); end if;
    select * into r from public.booking_resources where id = ids[1]; if length(btrim(coalesce(r.rules, ''))) > 0 and not app.ops_yes(d, 'accept_rules') then perform app.ops_fail('Leia e aceite as regras de uso.'); end if;
    first := p_id;
    foreach i in array ids loop
      insert into public.bookings (id, tenant_id, resource_id, parent_id, unit_id, company_id, title, people, starts_at, ends_at, state, requested_by, created_at, exception_reason, fee_cents, fee_state, carrier, driver, driver_doc4, plate, receiver, cargo, docs_state)
      select case when i = ids[1] then p_id else gen_random_uuid() end, p_tenant, i, case when i <> ids[1] then first end, u, co, app.ops_s(d, 'title', 2, 120, 'Título'), nullif(app.ops_n(d, 'people', 0, 5000, 0), 0)::int, f, t, coalesce(s, 'confirmada'), auth.uid(), clock_timestamp(), ex, x.fee_cents, case when x.fee_cents is not null then 'a_solicitar' end,
        app.ops_s(d, 'carrier', 0, 100, 'Transportadora'), app.ops_s(d, 'driver', 0, 120, 'Motorista'), upper(nullif(btrim(coalesce(d->>'driver_doc4', '')), '')), app.norm_plate(d->>'plate'), app.ops_s(d, 'receiver', 0, 120, 'Recebedor'), case when x.kind = 'doca' then 'agendada' end, case when length(btrim(coalesce(x.documents, ''))) > 0 then 'pendente' end from public.booking_resources x where x.id = i returning * into b;
      if i = ids[1] and app.ops_attach(p_tenant, d, 'booking', b.id) > 0 and b.docs_state is not null then update public.bookings set docs_state = 'entregue' where id = b.id returning * into b; end if;
      perform app.booking_log(b, 'criada', ex);
      if b.fee_cents is not null and s is distinct from 'fila' then perform app.ops_task(p_tenant, 'Solicitar taxa à administradora', 'Reserva com taxa de uso. Envie a solicitação à administradora; nada é cobrado pelo Portaria Prime.', 'booking_fee', b.id, 'fee:' || b.id, 'normal', interval '3 days'); end if;
    end loop;
    return jsonb_build_object('id', p_id, 'state', coalesce(s, 'confirmada'));
  end if;
  select * into b from public.bookings where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
  if not found or not (st or (b.unit_id is not null and app.acts_for(p_tenant, b.unit_id, 'reservas')) or b.requested_by = auth.uid() or (b.company_id is not null and app.company_role(p_tenant, b.company_id) in ('responsavel', 'recepcao'))) then raise exception 'Reserva não encontrada.' using errcode = 'P0002'; end if;
  if p_action in ('approve', 'refuse') then
    perform app.require(mgr); if b.state <> 'pendente' then perform app.ops_fail('Reserva já respondida.'); end if; if p_action = 'approve' and b.docs_state = 'pendente' and app.ops_s(d, 'exception', 0, 300, 'Justificativa') is null then perform app.ops_fail('Falta a documentação exigida. Peça o envio ou justifique a exceção.'); end if;
    if p_action = 'refuse' then perform app.booking_close(b, 'recusada', app.ops_s(d, 'reason', 4, 300, 'Motivo')); else update public.bookings set state = 'confirmada', exception_reason = coalesce(app.ops_s(d, 'exception', 0, 300, 'Justificativa'), exception_reason) where id = b.id or (parent_id = b.id and state = 'pendente'); perform app.booking_log(b, 'aprovada', app.ops_s(d, 'exception', 0, 300, 'Justificativa')); end if;
    perform app.ops_notify(p_tenant, b.requested_by, 'Reserva respondida', 'A administração respondeu seu pedido de reserva.'); return jsonb_build_object('id', b.id, 'state', case p_action when 'approve' then 'confirmada' else 'recusada' end);
  elsif p_action = 'cancel' then
    if b.state not in ('pendente', 'confirmada', 'fila') then perform app.ops_fail('Reserva já encerrada.'); end if; n := app.booking_close(b, 'cancelada', app.ops_s(d, 'reason', case when b.requested_by = auth.uid() then 0 else 4 end, 300, 'Motivo')); if b.requested_by <> auth.uid() then perform app.ops_notify(p_tenant, b.requested_by, 'Reserva cancelada', 'Uma reserva sua foi cancelada. Confira o motivo.'); end if;
    return jsonb_build_object('id', b.id, 'state', 'cancelada', 'passes_revoked', n);
  elsif p_action = 'docs' then       -- quem reservou envia; a equipe confere
    if b.docs_state is null or b.state not in ('pendente', 'confirmada', 'fila') then perform app.ops_fail('Esta reserva não pede documentos.'); end if; n := app.ops_attach(p_tenant, d, 'booking', b.id);
    if st and app.ops_yes(d, 'ok') then s := 'conferida'; elsif n > 0 then s := 'entregue'; else perform app.ops_fail('Anexe o documento ou registre a conferência.'); end if; update public.bookings set docs_state = s where id = b.id; perform app.booking_log(b, 'documentos_' || s, app.ops_s(d, 'note', 0, 300, 'Nota')); return jsonb_build_object('id', b.id, 'state', b.state, 'docs', s);
  elsif p_action = 'guest_add' then
    if b.state <> 'confirmada' or b.ends_at <= app.now() then perform app.ops_fail('Convidados só em reserva confirmada.'); end if; select capacity into n from public.booking_resources where id = b.resource_id;
    if n is not null and (select count(*) from public.booking_guests where booking_id = b.id) >= n then perform app.ops_fail(format('Lotação de %s convidados atingida.', n)); end if; if b.unit_id is null then perform app.ops_fail('Informe a unidade da reserva para gerar convites.'); end if;
    s := app.ops_in(d, 'kind', array['visita', 'prestador'], 'visita'); if s = 'prestador' and b.docs_state = 'pendente' then perform app.ops_fail('Envie os documentos exigidos antes de liberar prestadores.'); end if; g := app.grant_pass(p_tenant, b.unit_id, app.ops_s(d, 'name', 2, 120, 'Nome'), s, greatest(app.now(), b.starts_at - interval '1 hour'), b.ends_at, 1, 'booking', b.id);
    insert into public.booking_guests (id, booking_id, name, kind, pass_id) values (p_id, b.id, g->>'name', s, (g->>'pass_id')::uuid); return g || jsonb_build_object('id', p_id, 'state', 'convidado');
  elsif p_action = 'fee' then perform app.require(mgr); update public.bookings set fee_state = app.ops_in(d, 'fee_state', array['solicitada', 'dispensada']) where id = b.id and fee_state = 'a_solicitar' returning * into b; if b.id is null then perform app.ops_fail('Taxa já tratada.'); end if; update public.ops_tasks set state = 'concluida', closed_at = app.now(), closed_by = auth.uid(), result = b.fee_state where dedupe = 'fee:' || b.id and tenant_id = p_tenant and state = 'aberta'; return jsonb_build_object('id', b.id, 'state', b.fee_state);
  end if;
  perform app.require(st); if b.state <> 'confirmada' then perform app.ops_fail('A reserva não está confirmada.'); end if;
  if p_action = 'inspect' then
    s := app.ops_in(d, 'phase', array['entrada', 'saida']); perform app.booking_log(b, 'vistoria_' || s, app.ops_s(d, 'note', case when app.ops_yes(d, 'ok') then 0 else 4 end, 500, 'O que foi encontrado'), app.ops_yes(d, 'ok')); perform app.ops_attach(p_tenant, d, 'booking', b.id);
    if not app.ops_yes(d, 'ok') then perform app.ops_task(p_tenant, 'Vistoria com pendência', 'Há avaria ou pendência registrada em uma reserva.', 'booking', b.id, 'inspect:' || b.id || ':' || s, 'urgente'); end if; return jsonb_build_object('id', b.id, 'state', b.state);
  elsif p_action = 'finish' then
    if (select needs_inspection from public.booking_resources where id = b.resource_id) and not exists (select 1 from public.booking_events where booking_id = b.id and kind = 'vistoria_saida') then perform app.ops_fail('Registre a vistoria de saída antes de encerrar.'); end if; perform app.booking_close(b, 'concluida', app.ops_s(d, 'reason', 0, 300, 'Nota')); return jsonb_build_object('id', b.id, 'state', 'concluida');
  elsif p_action = 'cargo' then
    if b.cargo is null then perform app.ops_fail('Esta reserva não é de doca.'); end if; s := app.ops_in(d, 'cargo', array['chegou', 'sem_documento', 'na_doca', 'concluida']);
    if s in ('chegou', 'na_doca') and (coalesce(d->>'driver', b.driver) is null or coalesce(nullif(d->>'driver_doc4', ''), b.driver_doc4) is null) then perform app.ops_fail('Falta identificação do motorista. Registre "sem documento" para a recepção decidir.'); end if;
    if s = 'na_doca' and b.cargo not in ('chegou', 'atrasada', 'sem_documento') then perform app.ops_fail('Registre a chegada antes.'); end if; if s = 'concluida' and (b.cargo <> 'na_doca' or app.ops_s(d, 'receiver', 0, 120, 'Recebedor') is null) then perform app.ops_fail('Informe quem recebeu a carga já posicionada na doca.'); end if;
    update public.bookings set cargo = s, arrived_at = coalesce(arrived_at, case when s in ('chegou', 'sem_documento') then app.now() end), driver = coalesce(app.ops_s(d, 'driver', 0, 120, 'Motorista'), driver), driver_doc4 = coalesce(upper(nullif(d->>'driver_doc4', '')), driver_doc4), plate = coalesce(app.norm_plate(d->>'plate'), plate), receiver = coalesce(app.ops_s(d, 'receiver', 0, 120, 'Recebedor'), receiver) where id = b.id returning * into b;
    perform app.booking_log(b, 'carga_' || s, app.ops_s(d, 'note', 0, 500, 'Nota')); perform app.ops_notify(p_tenant, x.user_id, 'Carga atualizada', 'Uma carga da sua empresa mudou de situação.') from public.company_people x where x.company_id = b.company_id and x.active and x.role in ('responsavel', 'recepcao') and x.user_id is not null; if s = 'concluida' then perform app.booking_close(b, 'concluida', 'Carga recebida'); end if;
    return jsonb_build_object('id', b.id, 'state', s);
  elsif p_action = 'move' then      -- troca de doca ou horário: mesma conferência de conflito, convites antigos caem
    i := coalesce(app.ops_id(d, 'resource_id'), b.resource_id); f := coalesce(f, b.starts_at); t := coalesce(t, b.ends_at); for r in select * from public.booking_resources where tenant_id = p_tenant and id in (i, b.resource_id) order by id for update loop null; end loop; select * into r from public.booking_resources where tenant_id = p_tenant and id = i and active; if not found then perform app.ops_fail('Recurso não encontrado.'); end if;
    why := app.booking_conflict(r.id, f, t, r.buffer_minutes, b.id); if why is not null then perform app.ops_fail(r.name || ': ' || why); end if; ids := array[b.resource_id]; if f <> b.starts_at or t <> b.ends_at then perform app.end_origin(p_tenant, 'booking', b.id); end if;
    update public.bookings set resource_id = r.id, starts_at = f, ends_at = t, late_notified = false where id = b.id returning * into b; perform app.booking_log(b, 'alterada', app.ops_s(d, 'reason', 4, 300, 'Motivo')); perform app.booking_promote(p_tenant, ids[1]); perform app.ops_notify(p_tenant, b.requested_by, 'Reserva alterada', 'Uma reserva sua mudou de local ou horário.'); return jsonb_build_object('id', b.id, 'state', b.state);
  end if;
  return null;
end $$;
create function app.file_booking(p_tenant uuid, p_ref uuid, p_internal boolean) returns boolean language sql stable security definer set search_path = '' as $$ select app.module_enabled(p_tenant, 'booking') and (app.is_staff(p_tenant) or exists (select 1 from public.bookings b where b.id = p_ref and b.tenant_id = p_tenant and b.requested_by = auth.uid() and app.is_member(p_tenant))) $$;
insert into app.ops_file_rules values ('booking', 'file_booking');
create function app.tick_booking() returns int language plpgsql security definer set search_path = '' as $$
declare b public.bookings; n int := 0;
begin
  for b in update public.bookings set cargo = 'atrasada', late_notified = true where state = 'confirmada' and cargo = 'agendada' and starts_at < app.now() - interval '15 minutes' and not late_notified and app.module_enabled(tenant_id, 'booking') returning * loop
    perform app.booking_log(b, 'carga_atrasada'); perform app.ops_notify(b.tenant_id, b.requested_by, 'Carga atrasada', 'Uma carga agendada não chegou no horário.'); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_booking', 60);
-- Encerrar a empresa também cancela as reservas futuras dela.
create function app.company_ended() returns trigger language plpgsql security definer set search_path = '' as $$
declare b public.bookings;
begin for b in select * from public.bookings where company_id = new.id and parent_id is null and state in ('pendente', 'confirmada', 'fila') loop perform app.booking_close(b, 'cancelada', 'Empresa encerrada'); end loop; return new; end $$;
create trigger companies_ended after update of state on public.companies for each row when (new.state = 'encerrada' and old.state = 'ativa') execute function app.company_ended();

select app.ops_seal('booking_resources', 'booking_blocks', 'bookings', 'booking_guests', 'booking_events');
revoke all on function app.booking_conflict(uuid, timestamptz, timestamptz, int, uuid), app.booking_window(public.booking_resources, timestamptz, timestamptz), app.booking_log(public.bookings, text, text, boolean), app.booking_promote(uuid, uuid), app.booking_close(public.bookings, text, text), app.booking_json(public.bookings, boolean), app.file_booking(uuid, uuid, boolean), app.company_ended() from public, anon, authenticated;

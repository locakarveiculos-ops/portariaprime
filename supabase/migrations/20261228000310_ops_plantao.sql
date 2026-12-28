-- =============================================================================
-- Entrega 51 · plantão: pendências com responsável (PP-14), ocorrências e pedidos do morador (PP-15), avisos (PP-10),
-- contestação e saldo de encomendas (PP-08), atendimento assistido no balcão (PP-07). Encomendas seguem nas RPCs atuais.
-- =============================================================================

-- PP-15: responsável, substituto, prazo, notas internas x resposta pública, reabertura e histórico
create table public.incident_cases (
  incident_id uuid primary key references public.incidents(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade,
  requester uuid references auth.users(id) on delete set null, assignee uuid references auth.users(id) on delete set null, substitute uuid references auth.users(id) on delete set null,
  due_at timestamptz, accepted_at timestamptz, escalated_at timestamptz, reopened int not null default 0
);
create index incident_cases_requester_idx on public.incident_cases (tenant_id, requester);
create table public.incident_notes (
  id uuid primary key default gen_random_uuid(), incident_id uuid not null references public.incidents(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade,
  internal boolean not null, kind text not null check (kind in ('nota', 'resposta', 'mudanca')), body text not null check (length(btrim(body)) between 2 and 2000),
  author uuid references auth.users(id) on delete set null, created_at timestamptz not null default now()
);
create index incident_notes_idx on public.incident_notes (incident_id, created_at);
create trigger incident_notes_append_only before update on public.incident_notes for each row execute function app.block_mutation();
create function app.case_log(p_tenant uuid, p_incident uuid, p_text text) returns void language sql security definer set search_path = '' as $$
  insert into public.incident_notes (incident_id, tenant_id, internal, kind, body, author, created_at) values (p_incident, p_tenant, true, 'mudanca', left(p_text, 2000), auth.uid(), clock_timestamp())
$$;
create function app.case_json(i public.incidents, p_staff boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'title', i.title, 'description', i.description, 'category', i.category, 'severity', i.severity, 'status', i.status, 'created_at', i.created_at, 'closed_at', i.closed_at,
    'unit', app.unit_name(i.tenant_id, i.unit_id), 'resolution', case when p_staff or c.requester = auth.uid() then i.resolution end, 'due_at', c.due_at, 'reopened', c.reopened,
    'state', case when i.status = 'encerrada' then 'encerrada' when c.accepted_at is not null then 'em_atendimento' when c.escalated_at is not null then 'escalonada' else 'aberta' end,
    'assignee', case when p_staff then app.who(c.assignee) end, 'assignee_id', case when p_staff then c.assignee end, 'substitute', case when p_staff then app.who(c.substitute) end, 'mine', c.requester = auth.uid(),
    'files', app.ops_file_list(i.tenant_id, 'incident', i.id, p_staff),
    'notes', (select coalesce(jsonb_agg(jsonb_build_object('at', n.created_at, 'kind', n.kind, 'internal', n.internal, 'body', n.body, 'by', case when p_staff then app.who(n.author) when n.author = auth.uid() then 'Você' else 'Portaria' end) order by n.created_at), '[]'::jsonb)
      from public.incident_notes n where n.incident_id = i.id and (p_staff or not n.internal)))
  from (select 1) z left join public.incident_cases c on c.incident_id = i.id
$$;
insert into app.ops_areas values ('cases', 'portaria_plus', 'staff', array['close']), ('requests', 'portaria_plus', 'member', '{}');
create function app.cases_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_module(p_tenant, 'incident');
  return jsonb_build_object('team', app.ops_team(p_tenant), 'units', app.ops_units(p_tenant, false),
    'items', (select coalesce(jsonb_agg(app.case_json(i, true) order by (i.status = 'aberta') desc, array_position(array['alta', 'media', 'baixa'], i.severity), i.created_at desc), '[]'::jsonb)
      from (select * from public.incidents where tenant_id = p_tenant and (app.ops_id(p_args, 'id') is null or id = app.ops_id(p_args, 'id')) order by (status = 'aberta') desc, created_at desc limit 80) i));
end $$;
create function app.case_due(p_sev text) returns interval language sql immutable set search_path = '' as $$ select case p_sev when 'alta' then interval '10 minutes' when 'media' then interval '4 hours' else interval '2 days' end $$;
create function app.case_open(p_tenant uuid, d jsonb, p_id uuid, p_unit uuid, p_requester uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare duty uuid[] := app.on_duty(p_tenant); s text := app.ops_in(d, 'severity', array['baixa','media','alta'], 'baixa');
begin
  insert into public.incidents (id, tenant_id, unit_id, category, severity, title, description, created_by, idempotency_key, created_at)
  values (p_id, p_tenant, p_unit, app.ops_in(d, 'category', array['seguranca','manutencao','convivencia','acesso','encomenda','recado','outro'], 'outro'), s, app.ops_s(d, 'title', 3, 120, 'Título'), app.ops_s(d, 'description', 0, 2000, 'Descrição'), auth.uid(), 'case-' || p_id, app.now());
  insert into public.incident_cases (incident_id, tenant_id, requester, assignee, substitute, due_at) values (p_id, p_tenant, p_requester, coalesce(app.ops_staff_user(p_tenant, d, 'assignee', false), duty[1]), coalesce(app.ops_staff_user(p_tenant, d, 'substitute', false), duty[2]), app.now() + app.case_due(s));
  perform app.ops_attach(p_tenant, d, 'incident', p_id);
  perform app.ops_notify(p_tenant, (select assignee from public.incident_cases where incident_id = p_id), case s when 'alta' then 'Ocorrência urgente' else 'Nova ocorrência' end, 'Há uma ocorrência aguardando seu aceite.');
  return jsonb_build_object('id', p_id, 'state', 'aberta');
end $$;
create function app.cases_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.incidents; c public.incident_cases; duty uuid[] := app.on_duty(p_tenant);
begin
  perform app.require_module(p_tenant, 'incident');
  if p_action = 'open' then return app.case_open(p_tenant, d, p_id, app.ops_unit(p_tenant, d, 'unit_id', false), null); end if;
  select * into i from public.incidents where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
  if not found then perform app.ops_fail('Ocorrência não encontrada.'); end if;
  insert into public.incident_cases (incident_id, tenant_id, assignee, substitute, due_at) values (i.id, p_tenant, duty[1], duty[2], app.now() + app.case_due(i.severity)) on conflict do nothing;
  select * into c from public.incident_cases where incident_id = i.id for update;
  if p_action = 'reopen' then
    if i.status <> 'encerrada' then perform app.ops_fail('A ocorrência já está aberta.'); end if;
    perform app.case_log(p_tenant, i.id, 'Reaberta: ' || app.ops_s(d, 'reason', 4, 300, 'Motivo') || '. Solução anterior: ' || i.resolution);
    update public.incidents set status = 'aberta', resolution = null, closed_at = null, closed_by = null where id = i.id;
    update public.incident_cases set reopened = reopened + 1, accepted_at = null, escalated_at = null, due_at = app.now() + app.case_due(i.severity) where incident_id = i.id;
    return jsonb_build_object('id', i.id, 'state', 'aberta');
  end if;
  if i.status = 'encerrada' then perform app.ops_fail('Ocorrência encerrada. Reabra para continuar.'); end if;
  if p_action = 'accept' then
    if c.accepted_at is not null then perform app.ops_fail('Já assumida por ' || coalesce(app.who(c.assignee), 'outra pessoa') || '.'); end if;
    update public.incident_cases set accepted_at = app.now(), assignee = auth.uid() where incident_id = i.id; perform app.case_log(p_tenant, i.id, 'Assumida.');
    return jsonb_build_object('id', i.id, 'state', 'em_atendimento');
  elsif p_action = 'transfer' then
    update public.incident_cases set assignee = app.ops_staff_user(p_tenant, d, 'user_id'), accepted_at = null, escalated_at = null, due_at = app.now() + app.case_due(i.severity) where incident_id = i.id returning * into c;
    perform app.case_log(p_tenant, i.id, 'Transferida para ' || coalesce(app.who(c.assignee), 'equipe') || ': ' || app.ops_s(d, 'reason', 4, 300, 'Motivo')); perform app.ops_notify(p_tenant, c.assignee, 'Ocorrência transferida', 'Uma ocorrência foi transferida para você.');
    return jsonb_build_object('id', i.id, 'state', 'aberta');
  elsif p_action in ('note', 'reply') then
    insert into public.incident_notes (incident_id, tenant_id, internal, kind, body, author, created_at) values (i.id, p_tenant, p_action = 'note', case p_action when 'note' then 'nota' else 'resposta' end, app.ops_s(d, 'body', 2, 2000, 'Texto'), auth.uid(), clock_timestamp());
    perform app.ops_attach(p_tenant, d, 'incident', i.id, p_action = 'note');
    if p_action = 'reply' then perform app.ops_notify(p_tenant, c.requester, 'Resposta da portaria', 'Seu pedido recebeu uma resposta.'); end if;
    return jsonb_build_object('id', i.id);
  elsif p_action = 'close' then
    update public.incidents set status = 'encerrada', resolution = app.ops_s(d, 'resolution', 3, 1000, 'Solução'), closed_by = auth.uid(), closed_at = app.now() where id = i.id;
    perform app.case_log(p_tenant, i.id, 'Encerrada.'); perform app.ops_notify(p_tenant, c.requester, 'Pedido encerrado', 'Seu pedido foi encerrado. Confira a solução.');
    return jsonb_build_object('id', i.id, 'state', 'encerrada');
  end if;
  return null;
end $$;
create function app.requests_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_module(p_tenant, 'incident');
  return jsonb_build_object('units', app.ops_units(p_tenant, true), 'items', (select coalesce(jsonb_agg(app.case_json(i, false) order by i.created_at desc), '[]'::jsonb)
    from public.incidents i join public.incident_cases c on c.incident_id = i.id where i.tenant_id = p_tenant and c.requester = auth.uid()));
end $$;
create function app.requests_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid; v uuid;
begin
  perform app.require_module(p_tenant, 'incident');
  if p_action = 'open' then
    u := app.ops_unit(p_tenant, d, 'unit_id'); perform app.require(app.acts_for(p_tenant, u, 'chamados'), 'Abra pedidos para a sua unidade.');
    if (select count(*) from public.incident_cases c join public.incidents i on i.id = c.incident_id where c.tenant_id = p_tenant and c.requester = auth.uid() and i.status = 'aberta') >= 10 then perform app.ops_fail('Você já tem 10 pedidos abertos.'); end if;
    return app.case_open(p_tenant, d || '{"assignee":null,"substitute":null}'::jsonb, p_id, u, auth.uid());
  elsif p_action = 'comment' then
    select c.incident_id into v from public.incident_cases c join public.incidents i on i.id = c.incident_id where c.tenant_id = p_tenant and c.requester = auth.uid() and c.incident_id = app.ops_id(d, 'id') and i.status = 'aberta';
    if v is null then perform app.ops_fail('Pedido não encontrado ou encerrado.'); end if;
    insert into public.incident_notes (incident_id, tenant_id, internal, kind, body, author, created_at) values (v, p_tenant, false, 'resposta', app.ops_s(d, 'body', 2, 2000, 'Texto'), auth.uid(), clock_timestamp());
    perform app.ops_attach(p_tenant, d, 'incident', v); return jsonb_build_object('id', v);
  end if;
  return null;
end $$;
create function app.file_incident(p_tenant uuid, p_ref uuid, p_internal boolean) returns boolean language sql stable security definer set search_path = '' as $$
  select app.module_enabled(p_tenant, 'portaria_plus') and (app.is_staff(p_tenant) or (not p_internal and app.is_member(p_tenant) and exists (select 1 from public.incident_cases where incident_id = p_ref and tenant_id = p_tenant and requester = auth.uid())))
$$;
insert into app.ops_file_rules values ('incident', 'file_incident');
create function app.tick_cases() returns int language plpgsql security definer set search_path = '' as $$
declare c record; n int := 0; s uuid;
begin
  for c in select x.*, i.severity, i.title from public.incident_cases x join public.incidents i on i.id = x.incident_id where i.status = 'aberta' and x.accepted_at is null and x.escalated_at is null and x.due_at <= app.now() and app.module_enabled(x.tenant_id, 'portaria_plus') limit 200 for update of x loop
    s := coalesce(c.substitute, (select u from unnest(app.on_duty(c.tenant_id)) u where u is distinct from c.assignee limit 1), c.assignee);
    update public.incident_cases set escalated_at = app.now(), assignee = s, substitute = c.assignee where incident_id = c.incident_id;
    perform app.case_log(c.tenant_id, c.incident_id, 'Sem aceite no prazo: encaminhada a ' || coalesce(app.who(s), 'administração') || '.'); perform app.ops_notify(c.tenant_id, s, 'Ocorrência sem aceite', 'Uma ocorrência passou do prazo e foi encaminhada a você.'); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_cases', 20);

-- PP-08: contestação do morador e saldo por unidade
create table public.parcel_disputes (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, package_id uuid not null, reason text not null check (reason in ('nao_recebi', 'nao_e_minha', 'avariada', 'faltando_volume', 'outro')),
  detail text check (length(detail) <= 500), opened_by uuid references auth.users(id) on delete set null, opened_at timestamptz not null default now(),
  state text not null default 'aberta' check (state in ('aberta', 'procedente', 'improcedente')), answer text check (length(answer) <= 500), closed_by uuid references auth.users(id) on delete set null, closed_at timestamptz,
  foreign key (tenant_id, package_id) references public.packages (tenant_id, id) on delete cascade
);
create unique index parcel_disputes_open_uq on public.parcel_disputes (package_id) where state = 'aberta';
insert into app.ops_areas values ('parcels', 'portaria_plus', 'member', array['answer']);
create function app.parcels_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mine uuid[] := app.resident_units(p_tenant);
begin
  return jsonb_build_object('staff', st,
    'disputes', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'package_id', p.id, 'ref', app.package_ref(p.id), 'unit', app.unit_name(p_tenant, p.unit_id), 'carrier', p.carrier, 'package_status', p.status, 'reason', x.reason, 'detail', x.detail, 'state', x.state, 'answer', x.answer, 'opened_at', x.opened_at) order by (x.state = 'aberta') desc, x.opened_at desc), '[]'::jsonb)
      from public.parcel_disputes x join public.packages p on p.id = x.package_id where x.tenant_id = p_tenant and (st or (p.unit_id = any (mine) and app.resident_sees(p_tenant, p.unit_id, p.received_at))) and x.opened_at > app.now() - interval '180 days'),
    'contestable', case when not st then (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', app.package_ref(p.id) || ' · ' || p.carrier || ' · ' || lower(p.status)) order by p.received_at desc), '[]'::jsonb) from public.packages p
      where p.tenant_id = p_tenant and p.unit_id = any (mine) and p.status <> 'PRE_REGISTRADA' and (p.resident_release_at is null or p.resident_release_at <= app.now()) and app.resident_sees(p_tenant, p.unit_id, p.received_at) and p.received_at > app.now() - interval '90 days') end,
    'unlocated', case when st then (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'ref', app.package_ref(p.id), 'unit', app.unit_name(p_tenant, p.unit_id), 'carrier', p.carrier, 'received_at', p.received_at) order by p.received_at), '[]'::jsonb) from public.packages p where p.tenant_id = p_tenant and app.occupies_space(p.status) and p.storage_location_id is null) end,
    'balance', case when st then (select jsonb_build_object('received', count(*) filter (where status <> 'PRE_REGISTRADA'), 'waiting', count(*) filter (where app.occupies_space(status)), 'picked', count(*) filter (where status = 'RETIRADA'),
        'returned', count(*) filter (where status = 'DEVOLVIDA'), 'lost', count(*) filter (where status = 'EXTRAVIADA'), 'cancelled', count(*) filter (where status = 'CANCELADA')) from public.packages where tenant_id = p_tenant) end);
end $$;
create function app.parcels_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare p public.packages; x public.parcel_disputes; who uuid;
begin
  if p_action = 'dispute' then
    select * into p from public.packages where tenant_id = p_tenant and id = app.ops_id(d, 'package_id');
    if not found or p.status = 'PRE_REGISTRADA' or not app.acts_for(p_tenant, p.unit_id, 'encomendas') or not app.resident_sees(p_tenant, p.unit_id, p.received_at) or p.resident_release_at > app.now() then raise exception 'Encomenda não encontrada ou sem acesso.' using errcode = 'P0002'; end if;
    insert into public.parcel_disputes (id, tenant_id, package_id, reason, detail, opened_by, opened_at) values (p_id, p_tenant, p.id, app.ops_in(d, 'reason', array['nao_recebi','nao_e_minha','avariada','faltando_volume','outro']), app.ops_s(d, 'detail', 0, 500, 'Detalhe'), auth.uid(), app.now());
    perform app.ops_task(p_tenant, 'Encomenda contestada ' || app.package_ref(p.id), 'Confira guarda, comprovante e destino antes de responder.', 'dispute', p_id, 'dispute:' || p_id, 'urgente');
    return jsonb_build_object('id', p_id, 'state', 'aberta');
  elsif p_action = 'answer' then
    perform app.require(app.is_staff(p_tenant));
    update public.parcel_disputes set state = app.ops_in(d, 'result', array['procedente','improcedente']), answer = app.ops_s(d, 'answer', 4, 500, 'Resposta'), closed_by = auth.uid(), closed_at = app.now() where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state = 'aberta' returning * into x;
    if x.id is null then perform app.ops_fail('Contestação não encontrada ou já respondida.'); end if;
    update public.ops_tasks set state = 'concluida', closed_at = app.now(), closed_by = auth.uid(), result = x.answer where tenant_id = p_tenant and dedupe = 'dispute:' || x.id and state = 'aberta';
    perform app.ops_notify(p_tenant, x.opened_by, 'Contestação respondida', 'A portaria respondeu sua contestação de encomenda.');
    return jsonb_build_object('id', x.id, 'state', x.state);
  end if;
  return null;
end $$;

-- PP-14: pendências do plantão com responsável e prazo; leitura confirmada no turno já existente (concierge_shift_ack)
create table public.shift_owners (tenant_id uuid not null references public.tenants(id) on delete cascade, ref text not null check (length(ref) <= 80), user_id uuid references auth.users(id) on delete set null, due_at timestamptz, updated_at timestamptz not null default now(), primary key (tenant_id, ref));
create table app.handover_sources (fn text primary key, sort int not null default 100);     -- cada área contribui com suas pendências
revoke all on app.handover_sources from public, anon, authenticated;
create function app.pend_base(p_tenant uuid) returns table (ref text, kind text, title text, since timestamptz, urgent boolean, owner uuid, due timestamptz) language sql stable security definer set search_path = '' as $$
  select 'visit:' || v.id, 'visita', v.visitor_name || ' sem saída · ' || app.unit_name(p_tenant, v.unit_id), v.checked_in_at, v.checked_in_at < app.now() - make_interval(hours => (app.concierge_cfg(p_tenant)).max_stay_hours), null::uuid, v.checked_in_at + make_interval(hours => (app.concierge_cfg(p_tenant)).max_stay_hours)
    from public.visitor_visits v where v.tenant_id = p_tenant and v.checked_out_at is null and not v.denied and app.module_enabled(p_tenant, 'visitors')
  union all select 'case:' || i.id, 'ocorrencia', i.title, i.created_at, i.severity = 'alta', c.assignee, c.due_at from public.incidents i left join public.incident_cases c on c.incident_id = i.id where i.tenant_id = p_tenant and i.status = 'aberta' and app.module_enabled(p_tenant, 'incident')
  union all select 'task:' || t.id, case t.ref_type when 'dispute' then 'encomenda' else 'tarefa' end, t.title, t.created_at, t.priority = 'urgente', t.assignee, t.due_at from public.ops_tasks t where t.tenant_id = p_tenant and t.state = 'aberta'
  union all select 'alert:' || a.id, 'alerta', a.title, a.created_at, a.severity = 'urgente', a.assignee, a.due_at from public.ops_alerts a where a.tenant_id = p_tenant and a.resolved_at is null
$$;
insert into app.handover_sources values ('pend_base', 1);
create function app.pendings(p_tenant uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s record; r jsonb; out jsonb := '[]'::jsonb;
begin
  for s in select fn from app.handover_sources order by sort, fn loop
    execute format('select coalesce(jsonb_agg(jsonb_build_object(''ref'', x.ref, ''kind'', x.kind, ''title'', x.title, ''since'', x.since, ''urgent'', x.urgent, ''owner_id'', coalesce(o.user_id, x.owner), ''owner'', app.who(coalesce(o.user_id, x.owner)), ''due_at'', coalesce(o.due_at, x.due),
      ''late'', coalesce(o.due_at, x.due) < app.now())), ''[]''::jsonb) from app.%I($1) x left join public.shift_owners o on o.tenant_id = $1 and o.ref = x.ref', s.fn) into r using p_tenant;
    out := out || r;
  end loop;
  return (select coalesce(jsonb_agg(e order by (e->>'urgent')::boolean desc, e->>'since'), '[]'::jsonb) from jsonb_array_elements(out) e);
end $$;
insert into app.ops_areas values ('handover', 'portaria_plus', 'staff', array['ack', 'finish']);
create function app.handover_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.concierge_shifts; h public.concierge_shifts;
begin
  select * into s from public.concierge_shifts where tenant_id = p_tenant and closed_at is null;
  select * into h from public.concierge_shifts where tenant_id = p_tenant and closed_at is not null order by closed_at desc limit 1;
  return jsonb_build_object('as_of', app.now(), 'items', app.pendings(p_tenant), 'team', app.ops_team(p_tenant), 'me', auth.uid(),
    'shift', case when s.id is not null then jsonb_build_object('id', s.id, 'by', app.who(s.opened_by), 'mine', s.opened_by = auth.uid(), 'opened_at', s.opened_at) end,
    'last', case when h.id is not null then jsonb_build_object('id', h.id, 'by', app.who(h.closed_by), 'closed_at', h.closed_at, 'note', h.handover_note, 'received_at', h.received_at, 'received_by', app.who(h.received_by), 'formal', coalesce(h.handover_note, '') <> '' and h.handover_note not like 'Turno encerrado automaticamente%') end);
end $$;
create function app.handover_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid; k text := app.ops_s(d, 'ref', 0, 80, 'Pendência');
begin
  if p_action = 'assign' then
    if not exists (select 1 from jsonb_array_elements(app.pendings(p_tenant)) e where e->>'ref' = k) then perform app.ops_fail('Pendência não encontrada.'); end if;
    insert into public.shift_owners values (p_tenant, k, app.ops_staff_user(p_tenant, d, 'user_id'), app.ops_t(d, 'due_at'), app.now()) on conflict (tenant_id, ref) do update set user_id = excluded.user_id, due_at = excluded.due_at, updated_at = excluded.updated_at;
    perform app.ops_notify(p_tenant, app.ops_id(d, 'user_id'), 'Pendência atribuída', 'Uma pendência do plantão ficou sob sua responsabilidade.');
    return jsonb_build_object('id', p_id, 'state', 'atribuida');
  elsif p_action = 'ack' then return public.concierge_shift_ack(p_tenant, app.ops_id(d, 'id')) || '{"state":"lida"}'::jsonb;
  elsif p_action = 'task' then return jsonb_build_object('id', app.ops_task(p_tenant, app.ops_s(d, 'title', 3, 160, 'Título'), app.ops_s(d, 'detail', 0, 1000, 'Detalhe'), 'manual', p_id, 'manual:' || p_id, app.ops_in(d, 'priority', array['normal','urgente'], 'normal')), 'state', 'aberta');
  elsif p_action = 'finish' then
    update public.ops_tasks set state = 'concluida', result = app.ops_s(d, 'result', 3, 500, 'Resultado'), closed_at = app.now(), closed_by = auth.uid() where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state = 'aberta' and ref_type is distinct from 'dispute' returning id into v;
    if v is null then perform app.ops_fail('Tarefa não encontrada (contestação é respondida em Encomendas).'); end if;
    return jsonb_build_object('id', v, 'state', 'concluida');
  end if;
  return null;
end $$;

-- PP-07: conferência assistida registrada (morador sem celular, balcão ou interfone). Retirada e comprovante seguem nas RPCs atuais.
create table public.assisted_checks (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null, person_name text not null check (length(btrim(person_name)) between 2 and 120),
  method text not null check (method in ('documento_com_foto', 'morador_conhecido', 'interfone_da_unidade', 'telefone_cadastrado')), purpose text not null check (purpose in ('retirada', 'visita', 'informacao', 'outro')),
  package_ids uuid[] not null default '{}', reason text not null check (length(btrim(reason)) between 10 and 300), staff uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create index assisted_checks_idx on public.assisted_checks (tenant_id, created_at desc);
insert into app.ops_areas values ('assist', 'portaria_plus', 'staff', array['check']);
create function app.assist_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare u uuid := app.ops_id(p_args, 'unit_id');
begin
  return jsonb_build_object('units', app.ops_units(p_tenant, false),
    'unit', case when u is not null then jsonb_build_object('id', u, 'name', app.unit_name(p_tenant, u), 'people', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(app.unit_people(p_tenant, u, false)) x where x->>'status' = 'active'),
      'waiting', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'ref', app.package_ref(p.id), 'carrier', p.carrier, 'received_at', p.received_at, 'where', (select coalesce(sl.rack || ' › ' || sl.shelf, sl.code) from public.storage_locations sl where sl.id = p.storage_location_id)) order by p.received_at), '[]'::jsonb) from public.packages p where p.tenant_id = p_tenant and p.unit_id = u and app.occupies_space(p.status))) end,
    'recent', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'unit', app.unit_name(p_tenant, a.unit_id), 'person', a.person_name, 'method', a.method, 'purpose', a.purpose, 'at', a.created_at, 'staff', app.who(a.staff)) order by a.created_at desc), '[]'::jsonb) from (select * from public.assisted_checks where tenant_id = p_tenant order by created_at desc limit 20) a));
end $$;
create function app.assist_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := app.ops_unit(p_tenant, d, 'unit_id'); ids uuid[] := app.ops_ids(d, 'packages', 50);
begin
  if p_action <> 'check' then return null; end if;
  if exists (select 1 from unnest(ids) i where not exists (select 1 from public.packages p where p.tenant_id = p_tenant and p.id = i and p.unit_id = u)) then perform app.ops_fail('Há encomenda de outra unidade na seleção.'); end if;
  insert into public.assisted_checks (id, tenant_id, unit_id, person_name, method, purpose, package_ids, reason, staff, created_at)
  values (p_id, p_tenant, u, app.ops_s(d, 'person', 2, 120, 'Nome'), app.ops_in(d, 'method', array['documento_com_foto','morador_conhecido','interfone_da_unidade','telefone_cadastrado']), app.ops_in(d, 'purpose', array['retirada','visita','informacao','outro']), ids, app.ops_s(d, 'reason', 10, 300, 'Justificativa'), auth.uid(), app.now());
  return jsonb_build_object('id', p_id, 'state', 'conferida');
end $$;

-- PP-10: situação comprovada do aviso, canal alternativo permitido e responsável. Nunca afirma entrega sem recibo.
create table public.notice_owners (job_id uuid primary key references public.notification_jobs(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, user_id uuid references auth.users(id) on delete set null, note text check (length(note) <= 300), done_at timestamptz, updated_at timestamptz not null default now());
create function app.notice_stage(j public.notification_jobs) returns text language sql stable security definer set search_path = '' as $$
  select case when j.status = 'delivered' or r.receipt in ('delivered', 'read') then case when r.receipt = 'read' then 'lido' else 'entregue' end
    when j.status = 'failed' and j.attempts >= 5 then case when j.last_error ~* '^ambiguous' then 'sem_confirmacao' else 'falha_final' end when j.status = 'failed' then 'tentando_de_novo' when r.receipt = 'failed' then 'falha_final'
    when j.status = 'accepted' then 'enviado' when j.status = 'disabled' then 'nao_enviado' else 'criado' end
  from (select 1) z left join app.meta_package_dispatch r on r.job_id = j.id
$$;
insert into app.ops_areas values ('notices', 'notice_recovery', 'staff', '{}');
create function app.notices_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  with j as (select n.*, app.notice_stage(n) stage from public.notification_jobs n where n.tenant_id = p_tenant and n.event <> 'resident_invite' and n.created_at > app.now() - interval '7 days')
  select jsonb_build_object('as_of', app.now(), 'team', app.ops_team(p_tenant), 'counts', (select coalesce(jsonb_object_agg(stage, n), '{}'::jsonb) from (select stage, count(*) n from j group by 1) x),
    'queue', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'event', j.event, 'channel', j.channel, 'to', app.mask_recipient(j.channel, j.recipient), 'stage', j.stage, 'attempts', j.attempts, 'error', j.last_error, 'at', j.updated_at, 'owner', app.who(o.user_id), 'done', o.done_at is not null,
        'unit', (select app.unit_name(p_tenant, p.unit_id) from public.packages p where p.tenant_id = p_tenant and p.id::text = j.payload->>'package_id'), 'can_fallback', j.event in ('package_received', 'package_reminder') and j.stage in ('falha_final', 'nao_enviado')) order by j.updated_at desc), '[]'::jsonb)
      from j left join public.notice_owners o on o.job_id = j.id where j.stage in ('falha_final', 'nao_enviado', 'sem_confirmacao', 'tentando_de_novo')))
$$;
create function app.notices_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare j public.notification_jobs; p public.packages; st text; c record; n int := 0; ch text;
begin
  select * into j from public.notification_jobs where tenant_id = p_tenant and id = app.ops_id(d, 'id') and event <> 'resident_invite' for update;
  if not found then perform app.ops_fail('Aviso não encontrado.'); end if;
  st := app.notice_stage(j);
  if p_action = 'assign' then
    insert into public.notice_owners (job_id, tenant_id, user_id, note) values (j.id, p_tenant, app.ops_staff_user(p_tenant, d, 'user_id'), app.ops_s(d, 'note', 0, 300, 'Nota')) on conflict (job_id) do update set user_id = excluded.user_id, note = excluded.note, updated_at = now();
    return jsonb_build_object('id', j.id, 'state', 'atribuido');
  elsif p_action = 'resolve' then          -- contato feito por pessoa: fica registrado sem mudar a situação técnica do envio
    insert into public.notice_owners (job_id, tenant_id, user_id, note, done_at) values (j.id, p_tenant, auth.uid(), app.ops_s(d, 'note', 4, 300, 'Como foi avisado'), app.now()) on conflict (job_id) do update set user_id = excluded.user_id, note = excluded.note, done_at = excluded.done_at, updated_at = now();
    return jsonb_build_object('id', j.id, 'state', 'resolvido');
  elsif p_action = 'fallback' then
    if j.event not in ('package_received', 'package_reminder') or st not in ('falha_final', 'nao_enviado') then perform app.ops_fail('Este aviso não aceita canal alternativo.'); end if;
    select * into p from public.packages where tenant_id = p_tenant and id = (j.payload->>'package_id')::uuid;
    if p.id is null or not app.occupies_space(p.status) then perform app.ops_fail('A encomenda não aguarda mais retirada.'); end if;
    -- Só contatos do MESMO destinatário, no canal que ele deixou ligado; a chave única da fila impede aviso repetido.
    for c in select r.* from public.resident_contacts r where r.tenant_id = p_tenant and r.unit_id = p.unit_id and r.active and (r.phone = j.recipient or r.email = j.recipient or r.user_id::text = j.recipient) loop
      if j.channel <> 'email' and c.email is not null and c.notify_email and coalesce((select notify_email from public.tenant_settings where tenant_id = p_tenant), true) then
        insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload) values (p_tenant, j.event, 'email', c.email, j.ref_id, j.payload) on conflict do nothing; if found then n := n + 1; ch := 'email'; end if;
      end if;
      if c.user_id is not null and j.channel <> 'push' and exists (select 1 from public.push_subscriptions s where s.tenant_id = p_tenant and s.user_id = c.user_id) then
        insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload) values (p_tenant, j.event, 'push', c.user_id::text, j.ref_id, j.payload) on conflict do nothing; if found then n := n + 1; ch := coalesce(ch, 'push'); end if;
      end if;
    end loop;
    if n = 0 then
      perform app.ops_task(p_tenant, 'Avisar unidade por outro meio', 'Sem canal alternativo disponível ou aviso já enviado por outro canal. Contate pelo interfone.', 'notice', j.id, 'notice:' || j.id, 'normal', interval '4 hours');
      return jsonb_build_object('id', j.id, 'state', 'sem_canal');
    end if;
    return jsonb_build_object('id', j.id, 'state', 'redirecionado', 'channel', ch, 'jobs', n);
  end if;
  return null;
end $$;

select app.ops_seal('incident_cases', 'incident_notes', 'parcel_disputes', 'shift_owners', 'assisted_checks', 'notice_owners');
revoke all on function app.case_log(uuid, uuid, text), app.case_json(public.incidents, boolean), app.case_due(text), app.case_open(uuid, jsonb, uuid, uuid, uuid), app.file_incident(uuid, uuid, boolean), app.pend_base(uuid), app.pendings(uuid), app.notice_stage(public.notification_jobs) from public, anon, authenticated;

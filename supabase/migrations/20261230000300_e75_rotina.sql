-- =============================================================================
-- Entrega 75 · rotina: resumo do turno (A5), meu dia (A6), previsão de lotação (S1) e ajuda com retorno humano (S7).
-- Aditiva. O aceite do plantão, o plantão, a escala e os alertas continuam os da entrega 51: nada é duplicado aqui.
-- Nenhuma ação deste arquivo aprova visita, move encomenda, libera ou abre passagem.
-- =============================================================================
insert into app.ops_areas values ('shift_digest', 'shift_digest', 'staff', '{ack}'), ('my_day', 'my_day', 'member', '{dismiss}'), ('capacity_forecast', 'capacity_forecast', 'admin', '{}'), ('assisted_help', 'assisted_help', 'member', '{take,contact,requeue,finish,cancel}');

-- -----------------------------------------------------------------------------
-- S7 primeiro (as pendências do plantão e o resumo leem estas tabelas)
-- -----------------------------------------------------------------------------
create table public.e75_help_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade, place text check (length(place) <= 200), print_note text check (length(print_note) <= 400),
  phone_checked text check (phone_checked ~ '^\+?\d{8,15}$'), phone_checked_at timestamptz, phone_checked_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now()
);
create table public.e75_help_requests (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, code text not null check (code ~ '^AJ[0-9]{5}$'),
  channel text not null check (channel in ('app', 'balcao', 'telefone', 'interfone', 'totem')), need text not null check (need in ('retirada', 'visita', 'acesso', 'informacao', 'outro')), detail text check (length(detail) <= 300),
  voice text not null default 'sem_voz' check (voice in ('sem_voz', 'permitida', 'recusada', 'indisponivel')), unit_id uuid, person text check (length(person) <= 120), contact text check (contact ~ '^\+?\d{8,15}$'),
  requester uuid references auth.users(id) on delete set null, device_id uuid references public.device_enrollments(id) on delete set null, post_id uuid,
  state text not null default 'na_fila' check (state in ('na_fila', 'assumido', 'em_contato', 'contingencia', 'concluido', 'cancelado')),
  target uuid references auth.users(id) on delete set null, tried uuid[] not null default '{}', off_duty boolean not null default false, due_at timestamptz,
  owner uuid references auth.users(id) on delete set null, first_owned_at timestamptz, alive_at timestamptz, requeued int not null default 0, rounds int not null default 0, dropped boolean not null default false,
  outcome text check (length(outcome) <= 300), created_at timestamptz not null default now(), closed_at timestamptz,
  unique (tenant_id, id), unique (tenant_id, code), check ((state in ('concluido', 'cancelado')) = (closed_at is not null)), check (owner is null or state in ('assumido', 'em_contato')),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete set null (unit_id), foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete set null (post_id)
);
create index e75_help_requests_open_idx on public.e75_help_requests (due_at) where closed_at is null;
create index e75_help_requests_tenant_idx on public.e75_help_requests (tenant_id, created_at desc);
create index e75_help_requests_requester_idx on public.e75_help_requests (tenant_id, requester, created_at desc);
create table public.e75_help_log (id bigint generated always as identity primary key, tenant_id uuid not null, request_id uuid not null, kind text not null check (length(kind) <= 40), note text check (length(note) <= 300), by_user uuid, at timestamptz not null,
  foreign key (tenant_id, request_id) references public.e75_help_requests (tenant_id, id) on delete cascade);
create index e75_help_log_idx on public.e75_help_log (request_id, id);

create function app.help_log(r public.e75_help_requests, p_kind text, p_note text default null) returns void language sql security definer set search_path = '' as $$
  insert into public.e75_help_log (tenant_id, request_id, kind, note, by_user, at) values (r.tenant_id, r.id, p_kind, left(p_note, 300), auth.uid(), app.now())
$$;
-- Alguém escalado agora de verdade? app.on_duty devolve a administração quando não há escala; aqui a diferença importa para quem espera.
create function app.help_scheduled(p_tenant uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.duty_roster r join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = r.user_id and m.status = 'active' and m.role in ('admin', 'porteiro')
    where r.tenant_id = p_tenant and r.active and app.ops_window_ok(r.weekdays, r.time_from, r.time_until, app.tenant_local(p_tenant)))
$$;
-- Próxima pessoa da escala ainda não chamada. Sem ninguém: contingência humana local, com alerta único. Nunca encerra sozinho, nunca libera.
create function app.help_next(p_id uuid, p_kind text, p_note text default null) returns public.e75_help_requests language plpgsql security definer set search_path = '' as $$
declare r public.e75_help_requests; nxt uuid; was text; on_ boolean;
begin
  select * into r from public.e75_help_requests where id = p_id for update; was := r.state; on_ := app.module_enabled(r.tenant_id, 'assisted_help');
  if on_ then select u into nxt from unnest(app.on_duty(r.tenant_id)) with ordinality x(u, o) where u <> all (r.tried) order by o limit 1; end if;
  if nxt is not null then
    update public.e75_help_requests set state = 'na_fila', owner = null, alive_at = null, target = nxt, tried = tried || nxt, due_at = app.now() + make_interval(secs => coalesce((select step_seconds from public.unattended_plans where tenant_id = r.tenant_id), 60)) where id = r.id returning * into r;
    perform app.help_log(r, p_kind, p_note); perform app.ops_notify(r.tenant_id, nxt, 'Pedido de ajuda', 'Alguém aguarda atendimento. Abra Ajuda com retorno.');
  else
    update public.e75_help_requests set state = 'contingencia', owner = null, alive_at = null, target = null, due_at = case when on_ then app.now() + interval '5 minutes' end where id = r.id returning * into r;
    if was <> 'contingencia' then
      perform app.help_log(r, 'contingencia', p_note); perform app.ops_raise(r.tenant_id, 'help.unanswered', 'urgente', 'Pedido de ajuda sem atendimento', 'help', r.id, 'help:' || r.id, interval '5 minutes');
      perform app.ops_notify(r.tenant_id, r.requester, 'Ajuda: procure uma pessoa', 'Ninguém assumiu no prazo. Abra o pedido para ver com quem falar. Ele continua aberto.');
    end if;
  end if;
  return r;
end $$;
-- Prazo vencido ou atendente sem conexão. Em contingência a escala é chamada de novo, em rodadas, sem criar outro pedido nem outro alerta.
create function app.help_step(p_id uuid) returns void language plpgsql security definer set search_path = '' as $$
declare r public.e75_help_requests; u uuid; back boolean;
begin
  select * into r from public.e75_help_requests where id = p_id and closed_at is null for update skip locked; if not found then return; end if;
  if r.state in ('assumido', 'em_contato') and (r.due_at <= app.now() or (r.state = 'assumido' and r.alive_at < app.now() - interval '3 minutes')) then
    back := r.state = 'assumido' and r.alive_at < app.now() - interval '3 minutes';
    update public.e75_help_requests set tried = array_remove(array[r.owner], null), requeued = requeued + 1, dropped = true where id = r.id; perform app.help_next(r.id, 'voltou_a_fila', case when back then 'Atendente sem conexão' else 'Prazo de retorno vencido' end);
  elsif r.state = 'na_fila' and r.due_at <= app.now() then perform app.help_next(r.id, 'escalado', 'Sem resposta no prazo');
  elsif r.state = 'contingencia' and r.due_at <= app.now() then
    if not app.module_enabled(r.tenant_id, 'assisted_help') then update public.e75_help_requests set due_at = null where id = r.id; return; end if;
    update public.e75_help_requests set rounds = rounds + 1, due_at = app.now() + interval '5 minutes' where id = r.id;
    if r.rounds < 12 or r.rounds % 12 = 0 then foreach u in array app.on_duty(r.tenant_id) loop perform app.ops_notify(r.tenant_id, u, 'Pedido de ajuda aberto', 'Um pedido segue sem atendimento. Abra Ajuda com retorno.'); end loop; end if;
  end if;
end $$;
create function app.help_due(p_tenant uuid, p_limit int) returns int language plpgsql security definer set search_path = '' as $$
declare i uuid; n int := 0;
begin
  for i in select id from public.e75_help_requests where closed_at is null and (p_tenant is null or tenant_id = p_tenant) and (due_at <= app.now() or (state = 'assumido' and alive_at < app.now() - interval '3 minutes')) order by due_at limit p_limit loop perform app.help_step(i); n := n + 1; end loop;
  return n;
end $$;
create function app.tick_help() returns int language plpgsql security definer set search_path = '' as $$
begin
  -- Nome e telefone de quem pediu saem 30 dias depois do encerramento; protocolo, prazos e resultado ficam.
  update public.e75_help_requests set person = null, contact = null, detail = null where id in (select id from public.e75_help_requests where closed_at < app.now() - interval '30 days' and coalesce(person, contact, detail) is not null limit 200);
  return app.help_due(null, 200);
end $$;
insert into app.ops_ticks values ('tick_help', 16);

create function app.help_gaps(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by o), '[]'::jsonb) from (
    select 1 o, 'Defina o telefone de contingência em Entrada sem porteiro.' x where not exists (select 1 from public.unattended_plans where tenant_id = p_tenant and fallback_phone is not null)
    union all select 2, 'Ligue para o telefone de contingência e confirme que alguém atende.' from public.unattended_plans f left join public.e75_help_settings s on s.tenant_id = f.tenant_id where f.tenant_id = p_tenant and f.fallback_phone is not null and (s.phone_checked is distinct from f.fallback_phone or s.phone_checked_at < app.now() - interval '90 days')
    union all select 3, 'Escreva onde encontrar uma pessoa quando ninguém atender.' where not exists (select 1 from public.e75_help_settings where tenant_id = p_tenant and length(coalesce(place, '')) >= 5)
    union all select 4, 'Cadastre a escala de plantão.' where not exists (select 1 from public.duty_roster where tenant_id = p_tenant and active)
    union all select 5, 'Há plantonista sem telefone na escala.' where exists (select 1 from public.duty_roster where tenant_id = p_tenant and active and phone is null)
    union all select 6, 'Há plantonista na escala sem vínculo ativo.' where exists (select 1 from public.duty_roster d where d.tenant_id = p_tenant and d.active and not exists (select 1 from public.tenant_memberships m where m.tenant_id = p_tenant and m.user_id = d.user_id and m.status = 'active' and m.role in ('admin', 'porteiro')))) q
$$;
-- O que qualquer pessoa pode ver: sem nome da equipe, sem instrução interna do acesso.
create function app.help_public(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('phone', f.fallback_phone, 'human_hours', f.human_hours, 'accessible', f.accessible_instructions, 'place', s.place, 'print_note', s.print_note)
    from (select 1) z left join public.unattended_plans f on f.tenant_id = p_tenant left join public.e75_help_settings s on s.tenant_id = p_tenant
$$;
create function app.help_json(r public.e75_help_requests, p_staff boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'code', r.code, 'need', r.need, 'channel', r.channel, 'voice', r.voice, 'state', r.state, 'due_at', case when r.closed_at is null and r.state <> 'contingencia' then r.due_at end, 'at', r.created_at, 'closed_at', r.closed_at, 'off_duty', r.off_duty, 'back', r.dropped and r.state in ('na_fila', 'contingencia'), 'outcome', r.outcome, 'released', false,
    'unit', app.unit_name(r.tenant_id, r.unit_id), 'can_again', r.state = 'concluido' and r.closed_at > app.now() - interval '24 hours',
    'message', case when r.dropped and r.state in ('na_fila', 'contingencia') then 'Quem atendia ficou sem conexão ou passou do prazo. Seu pedido voltou para a fila. ' else '' end || case r.state
      when 'na_fila' then case when r.off_duty then 'Fora do horário da escala: a administração foi chamada. ' else '' end || 'Alguém deve assumir até ' || h.t || '.'
      when 'assumido' then 'Uma pessoa assumiu. Retorno até ' || h.t || '.' when 'em_contato' then 'Uma pessoa já está atendendo você.'
      when 'contingencia' then 'Ninguém assumiu no prazo. ' || coalesce('Procure: ' || nullif(btrim(p.x->>'place'), '') || '. ', 'Procure a administração. ') || coalesce('Telefone: ' || (p.x->>'phone') || '. ', '') || 'A entrada continua fechada. O pedido segue aberto.'
      when 'concluido' then 'Atendimento encerrado.' else 'Pedido cancelado.' end)
    || case when p_staff then jsonb_build_object('person', r.person, 'contact', r.contact, 'detail', r.detail, 'target', app.who(r.target), 'owner', app.who(r.owner), 'mine', coalesce(r.owner = auth.uid(), false), 'called', coalesce(r.target = auth.uid(), false), 'requeued', r.requeued, 'post', (select name from public.guard_posts g where g.id = r.post_id),
      'log', (select coalesce(jsonb_agg(jsonb_build_object('kind', l.kind, 'note', l.note, 'by', app.who(l.by_user), 'at', l.at) order by l.id), '[]'::jsonb) from public.e75_help_log l where l.request_id = r.id)) else '{}'::jsonb end
  from (select to_char(r.due_at at time zone coalesce((select timezone from public.tenants where id = r.tenant_id), 'America/Sao_Paulo'), 'HH24:MI') t) h, (select app.help_public(r.tenant_id) x) p
$$;
create function app.help_open(p_tenant uuid, d jsonb, p_id uuid, p_channel text, p_requester uuid, p_device uuid, p_post uuid) returns public.e75_help_requests language plpgsql security definer set search_path = '' as $$
declare r public.e75_help_requests; u uuid := app.ops_unit(p_tenant, d, 'unit_id', false); k text; off boolean := not app.help_scheduled(p_tenant); i int := 0;
begin
  perform app.require_module(p_tenant, 'unattended');
  loop
    i := i + 1; k := 'AJ' || lpad((('x' || left(app.sha256_hex(app.random_token()), 8))::bit(32)::bigint % 100000)::text, 5, '0');
    insert into public.e75_help_requests (id, tenant_id, code, channel, need, detail, voice, unit_id, person, contact, requester, device_id, post_id, off_duty, created_at)
    values (p_id, p_tenant, k, p_channel, app.ops_in(d, 'need', array['retirada', 'visita', 'acesso', 'informacao', 'outro'], 'outro'), app.ops_s(d, 'detail', 0, 300, 'Detalhe'), app.ops_in(d, 'voice', array['sem_voz', 'permitida', 'recusada', 'indisponivel'], 'sem_voz'), u,
      coalesce(app.ops_s(d, 'person', case when p_requester is null then 2 else 0 end, 120, 'Nome'), app.who(p_requester)), app.digits(d->>'contact'), p_requester, p_device, p_post, off, app.now()) on conflict (tenant_id, code) do nothing returning * into r;
    exit when r.id is not null; if i >= 20 then perform app.ops_fail('Não foi possível gerar o protocolo. Tente de novo.'); end if;
  end loop;
  r := app.help_next(r.id, 'aberto');
  -- Fora da escala a administração já entra com alerta, sem esperar o prazo correr.
  if off and r.state = 'na_fila' then perform app.ops_raise(p_tenant, 'help.off_duty', 'atencao', 'Pedido de ajuda fora do horário da escala', 'help', r.id, 'help:' || r.id, interval '10 minutes'); end if;
  return r;
end $$;
create function app.help_metrics(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('channel', channel, 'period', period, 'total', n, 'assumed', a, 'abandoned', b, 'abandon_pct', round(100.0 * b / n), 'median_minutes', m) order by channel, period), '[]'::jsonb) from (
    select r.channel, case when extract(hour from r.created_at at time zone t.timezone) < 6 then 'madrugada' when extract(hour from r.created_at at time zone t.timezone) < 12 then 'manha' when extract(hour from r.created_at at time zone t.timezone) < 18 then 'tarde' else 'noite' end period, count(*) n, count(r.first_owned_at) a,
      count(*) filter (where r.first_owned_at is null and r.state = 'cancelado') b, round((percentile_cont(0.5) within group (order by extract(epoch from r.first_owned_at - r.created_at) / 60))::numeric, 1) m
    from public.e75_help_requests r join public.tenants t on t.id = r.tenant_id where r.tenant_id = p_tenant and r.created_at > app.now() - interval '30 days' group by 1, 2) q
$$;
-- A consulta do atendente é o sinal de vida dele; a de qualquer pessoa também faz o prazo vencido andar, sem depender só da rotina.
create function app.assisted_help_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant);
begin
  if st then update public.e75_help_requests set alive_at = app.now() where tenant_id = p_tenant and owner = auth.uid() and state = 'assumido' and alive_at >= app.now() - interval '3 minutes'; end if;
  perform app.help_due(p_tenant, 20);
  return jsonb_build_object('staff', st, 'as_of', app.now(), 'public', app.help_public(p_tenant), 'units', app.ops_units(p_tenant, not st), 'scheduled', app.help_scheduled(p_tenant),
    'items', (select coalesce(jsonb_agg(app.help_json(r, st) order by (r.closed_at is null) desc, (r.state = 'contingencia') desc, case when r.closed_at is null then r.created_at end, r.created_at desc), '[]'::jsonb)
      from (select * from public.e75_help_requests x where x.tenant_id = p_tenant and (st or x.requester = auth.uid()) and (x.closed_at is null or x.closed_at > app.now() - interval '7 days') order by (x.closed_at is null) desc, x.created_at desc limit 60) r))
    || case when st then jsonb_build_object('gaps', app.help_gaps(p_tenant), 'on_duty', (select coalesce(jsonb_agg(app.who(u)), '[]'::jsonb) from unnest(app.on_duty(p_tenant)) u), 'can_manage', app.has_perm(p_tenant, 'settings')) else '{}'::jsonb end
    || case when app.has_perm(p_tenant, 'settings') then jsonb_build_object('metrics', app.help_metrics(p_tenant)) else '{}'::jsonb end;
end $$;
create function app.assisted_help_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.e75_help_requests; st boolean := app.is_staff(p_tenant); u uuid; f text;
begin
  if p_action = 'ask' then
    if st then return app.help_json(app.help_open(p_tenant, d, p_id, app.ops_in(d, 'channel', array['balcao', 'telefone', 'interfone'], 'balcao'), null, null, app.ops_current_post(p_tenant)), true); end if;
    perform pg_advisory_xact_lock(hashtextextended('help:' || p_tenant || ':' || auth.uid(), 0));      -- dois aparelhos da mesma pessoa: um pedido
    u := app.ops_unit(p_tenant, d, 'unit_id', false); perform app.require(u is null or u = any (app.resident_units(p_tenant)), 'Escolha a sua unidade.');
    select * into r from public.e75_help_requests where tenant_id = p_tenant and requester = auth.uid() and closed_at is null and need = app.ops_in(d, 'need', array['retirada', 'visita', 'acesso', 'informacao', 'outro'], 'outro') and created_at > app.now() - interval '2 minutes' limit 1;
    if r.id is not null then return app.help_json(r, false) || '{"repeated":true}'::jsonb; end if;
    if (select count(*) from public.e75_help_requests where tenant_id = p_tenant and requester = auth.uid() and closed_at is null) >= 3 then perform app.ops_fail('Você já tem 3 pedidos abertos. Acompanhe por eles.'); end if;
    if (select count(*) from public.e75_help_requests where tenant_id = p_tenant and requester = auth.uid() and created_at > app.now() - interval '1 hour') >= 10 then perform app.ops_fail('Muitos pedidos na última hora. Se for urgente, ligue para a portaria.'); end if;
    return app.help_json(app.help_open(p_tenant, d, p_id, 'app', auth.uid(), null, null), false);
  elsif p_action = 'settings_save' then
    perform app.require(app.has_perm(p_tenant, 'settings'));
    insert into public.e75_help_settings (tenant_id, place, print_note, updated_by, updated_at) values (p_tenant, app.ops_s(d, 'place', 0, 200, 'Onde encontrar uma pessoa'), app.ops_s(d, 'print_note', 0, 400, 'Texto do cartaz'), auth.uid(), app.now())
    on conflict (tenant_id) do update set place = excluded.place, print_note = excluded.print_note, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    return jsonb_build_object('id', p_tenant, 'state', 'salvo', 'gaps', app.help_gaps(p_tenant));
  elsif p_action = 'phone_check' then
    perform app.require(app.has_perm(p_tenant, 'settings')); select fallback_phone into f from public.unattended_plans where tenant_id = p_tenant; if f is null then perform app.ops_fail('Defina o telefone de contingência em Entrada sem porteiro.'); end if;
    if not app.ops_yes(d, 'answered') then perform app.ops_fail('Confirme só depois que uma pessoa atender a ligação.'); end if;
    insert into public.e75_help_settings (tenant_id, phone_checked, phone_checked_at, phone_checked_by) values (p_tenant, f, app.now(), auth.uid()) on conflict (tenant_id) do update set phone_checked = excluded.phone_checked, phone_checked_at = excluded.phone_checked_at, phone_checked_by = excluded.phone_checked_by;
    return jsonb_build_object('id', p_tenant, 'state', 'conferido', 'gaps', app.help_gaps(p_tenant));
  end if;
  select * into r from public.e75_help_requests where tenant_id = p_tenant and id = app.ops_id(d, 'id') and (st or requester = auth.uid()) for update;
  if not found then raise exception 'Pedido não encontrado.' using errcode = 'P0002'; end if;
  if p_action = 'again' then
    perform app.require(r.requester = auth.uid() or st); if r.state <> 'concluido' or r.closed_at <= app.now() - interval '24 hours' then perform app.ops_fail('Este pedido não pode ser reaberto. Faça um novo.'); end if;
    update public.e75_help_requests set state = 'na_fila', closed_at = null, outcome = null, owner = null, tried = '{}', requeued = requeued + 1, dropped = false, off_duty = not app.help_scheduled(p_tenant) where id = r.id; return app.help_json(app.help_next(r.id, 'reaberto', 'Ainda precisa de ajuda'), st);
  end if;
  if r.closed_at is not null then perform app.ops_fail('Pedido já encerrado.'); end if;
  if p_action = 'cancel' then
    update public.e75_help_requests set state = 'cancelado', owner = null, closed_at = app.now(), outcome = app.ops_s(d, 'reason', case when st and r.requester is distinct from auth.uid() then 4 else 0 end, 300, 'Motivo') where id = r.id returning * into r;
    perform app.help_log(r, 'cancelado', r.outcome); perform app.ops_clear(p_tenant, 'help:' || r.id, 'Cancelado por quem pediu'); if r.requester is distinct from auth.uid() then perform app.ops_notify(p_tenant, r.requester, 'Pedido de ajuda encerrado', 'A portaria encerrou seu pedido. Abra para ver o motivo.'); end if;
    return app.help_json(r, st);
  end if;
  perform app.require(st, 'Somente a equipe atende pedidos.');
  if p_action = 'take' then
    if r.state in ('assumido', 'em_contato') then perform app.ops_fail('Já assumido por ' || coalesce(app.who(r.owner), 'outra pessoa') || '.'); end if;
    update public.e75_help_requests set state = 'assumido', owner = auth.uid(), target = null, alive_at = app.now(), first_owned_at = coalesce(first_owned_at, app.now()), dropped = false, due_at = app.now() + make_interval(mins => app.ops_n(d, 'minutes', 2, 60, 10)::int) where id = r.id returning * into r;
    perform app.help_log(r, 'assumido'); perform app.ops_clear(p_tenant, 'help:' || r.id, 'Assumido por uma pessoa'); perform app.ops_notify(p_tenant, r.requester, 'Ajuda a caminho', 'Uma pessoa assumiu seu pedido de ajuda.');
    return app.help_json(r, true);
  end if;
  if r.owner is null then perform app.ops_fail('O pedido voltou para a fila. Assuma de novo antes de continuar.'); end if;
  perform app.require(r.owner = auth.uid() or app.is_admin(p_tenant), 'Este pedido está com ' || coalesce(app.who(r.owner), 'outra pessoa') || '.');
  if p_action = 'contact' then
    update public.e75_help_requests set state = 'em_contato', alive_at = app.now(), due_at = app.now() + interval '30 minutes' where id = r.id returning * into r; perform app.help_log(r, 'em_contato'); return app.help_json(r, true);
  elsif p_action = 'requeue' then
    f := app.ops_s(d, 'reason', 4, 300, 'Motivo'); update public.e75_help_requests set tried = array[r.owner], requeued = requeued + 1 where id = r.id; return app.help_json(app.help_next(r.id, 'devolvido', f), true);
  elsif p_action = 'finish' then
    update public.e75_help_requests set state = 'concluido', owner = null, closed_at = app.now(), outcome = app.ops_s(d, 'outcome', 4, 300, 'O que foi feito') where id = r.id returning * into r;
    perform app.help_log(r, 'concluido', r.outcome); perform app.ops_clear(p_tenant, 'help:' || r.id, 'Atendido por pessoa'); perform app.ops_notify(p_tenant, r.requester, 'Atendimento encerrado', 'Seu pedido de ajuda foi encerrado. Se ainda precisar, reabra.'); return app.help_json(r, true);
  end if;
  return null;
end $$;
-- Totem pareado: mesma credencial do dispositivo, só o servidor chama. Vê apenas os pedidos feitos nele.
create function public.help_device(p_secret_hash text, p_action text, p_data jsonb default '{}'::jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.device_enrollments; r public.e75_help_requests; d jsonb := coalesce(p_data, '{}'::jsonb); i uuid;
begin
  select * into v from public.device_enrollments where secret_hash = p_secret_hash and status = 'active'; if not found then raise exception 'Totem não pareado ou revogado.' using errcode = '42501'; end if;
  if not app.module_enabled(v.tenant_id, 'assisted_help') or not app.module_enabled(v.tenant_id, 'unattended') or not app.has_feature(v.tenant_id, 'totem') then return '{"enabled":false}'; end if;
  if p_action = 'plan' then return jsonb_build_object('enabled', true, 'public', app.help_public(v.tenant_id)); end if;
  if p_action = 'ask' then
    perform pg_advisory_xact_lock(hashtextextended('help:' || v.id, 0)); i := app.ops_id(d, 'request'); if i is null then raise exception 'Requisição inválida.' using errcode = '22023'; end if;
    select * into r from public.e75_help_requests where tenant_id = v.tenant_id and device_id = v.id and id = i;
    if r.id is null then
      perform app.require(app.can_operate(v.tenant_id), 'Atendimento pelo totem indisponível. Use o telefone.');
      if (select count(*) from public.e75_help_requests where device_id = v.id and closed_at is null) >= 5 then perform app.ops_fail('Já há pedidos em andamento neste totem. Aguarde ou use o telefone.'); end if;
      r := app.help_open(v.tenant_id, d, i, 'totem', null, v.id, (select g.id from public.guard_posts g where g.tenant_id = v.tenant_id and g.active and g.concierge_location_id = v.concierge_location_id order by g.name limit 1));
      perform app.audit(v.tenant_id, 'ops.assisted_help.device', 'assisted_help', r.id::text, jsonb_build_object('device', v.id));
    end if;
  elsif p_action in ('status', 'cancel') then
    select * into r from public.e75_help_requests where tenant_id = v.tenant_id and device_id = v.id and id = app.ops_id(d, 'id') for update; if not found then perform app.ops_fail('Pedido não encontrado.'); end if;
    if p_action = 'cancel' and r.closed_at is null then update public.e75_help_requests set state = 'cancelado', owner = null, closed_at = app.now() where id = r.id returning * into r; perform app.help_log(r, 'cancelado'); perform app.ops_clear(v.tenant_id, 'help:' || r.id, 'Cancelado no totem');
    elsif r.closed_at is null then perform app.help_step(r.id); select * into r from public.e75_help_requests where id = r.id; end if;
  else raise exception 'Ação inválida.' using errcode = '22023'; end if;
  return (app.help_json(r, false) - 'outcome' - 'can_again') || jsonb_build_object('enabled', true, 'public', app.help_public(v.tenant_id));
end $$;
-- O totem descobre se a ajuda com protocolo está ligada na mesma consulta que já fazia: nenhuma chamada a mais no caminho comum.
do $$ declare src text := pg_get_functiondef('public.unattended_device(text,text,jsonb)'::regprocedure); needle text := '''parcels'', f.parcel_instructions); end if;';
begin
  if (length(src) - length(replace(src, needle, ''))) / length(needle) <> 1 then raise exception 'unattended_device mudou: confira antes de seguir'; end if;
  execute replace(src, needle, '''parcels'', f.parcel_instructions) || case when app.module_enabled(d.tenant_id, ''assisted_help'') then ''{"assist":true}''::jsonb else ''{}''::jsonb end; end if;');
end $$;
create function app.pend_help(p_tenant uuid) returns table (ref text, kind text, title text, since timestamptz, urgent boolean, owner uuid, due timestamptz) language sql stable security definer set search_path = '' as $$
  select 'help:' || r.id, 'ajuda', 'Pedido de ajuda ' || r.code || coalesce(' · ' || app.unit_name(p_tenant, r.unit_id), ''), r.created_at, r.state = 'contingencia', coalesce(r.owner, r.target), r.due_at from public.e75_help_requests r where r.tenant_id = p_tenant and r.closed_at is null and app.module_enabled(p_tenant, 'assisted_help')
$$;
insert into app.handover_sources values ('pend_help', 30);

-- -----------------------------------------------------------------------------
-- A5: o que foi visto em cada aceite. O aceite é o de sempre (concierge_shift_ack); aqui fica só a fotografia das referências, sem título nem nome.
-- -----------------------------------------------------------------------------
create table public.e75_shift_reads (
  shift_id uuid primary key, tenant_id uuid not null, seen jsonb, via text not null check (via in ('resumo', 'passagem')), post_id uuid, by_user uuid references auth.users(id) on delete set null, at timestamptz not null,
  items int not null default 0, unowned int not null default 0, carried int not null default 0, arrived int not null default 0,
  foreign key (tenant_id, shift_id) references public.concierge_shifts (tenant_id, id) on delete cascade, foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete set null (post_id)
);
create index e75_shift_reads_idx on public.e75_shift_reads (tenant_id, at desc);
-- Situação atual no registro de origem, sempre lida de novo. twin = mesma ocorrência já representada por outra linha.
create function app.digest_origin(p_tenant uuid, p_ref text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k text := split_part(p_ref, ':', 1); i uuid; r jsonb;
begin
  if p_ref !~ '^[a-z_]+:[0-9a-f-]{36}$' then return null; end if; i := split_part(p_ref, ':', 2)::uuid;
  if k = 'visit' then select jsonb_build_object('area', 'entradas', 'modules', '["portaria_plus","visitors"]'::jsonb, 'open', v.checked_out_at is null, 'state', case when v.checked_out_at is null then 'dentro' else 'saiu' end, 'at', coalesce(v.checked_out_at, v.checked_in_at), 'title', v.visitor_name || ' · ' || coalesce(app.unit_name(p_tenant, v.unit_id), ''), 'post_id', v.post_in) into r from public.visitor_visits v where v.tenant_id = p_tenant and v.id = i;
  elsif k = 'case' then select jsonb_build_object('area', 'ocorrencias', 'modules', '["portaria_plus","incident"]'::jsonb, 'open', c.status = 'aberta', 'state', case when c.status = 'encerrada' then 'encerrada' when x.accepted_at is not null then 'em_atendimento' when x.escalated_at is not null then 'escalonada' else 'aberta' end, 'at', coalesce(c.closed_at, x.accepted_at, x.escalated_at, c.created_at), 'title', c.title, 'by', app.who(c.closed_by), 'text', coalesce(c.resolution, c.description), 'unit', app.unit_name(p_tenant, c.unit_id)) into r from public.incidents c left join public.incident_cases x on x.incident_id = c.id where c.tenant_id = p_tenant and c.id = i;
  elsif k = 'task' then select jsonb_build_object('area', case t.ref_type when 'dispute' then 'contestacoes' else 'plantao' end, 'modules', '["portaria_plus"]'::jsonb, 'open', t.state = 'aberta', 'state', t.state, 'at', coalesce(t.closed_at, t.created_at), 'title', t.title, 'by', app.who(t.closed_by), 'text', coalesce(t.result, t.detail)) into r from public.ops_tasks t where t.tenant_id = p_tenant and t.id = i;
  elsif k = 'alert' then select jsonb_build_object('area', 'alertas', 'modules', '["continuity"]'::jsonb, 'open', a.resolved_at is null, 'state', case when a.resolved_at is not null then 'resolvido' when a.acked_at is not null then 'em_atendimento' when a.escalated_at is not null then 'escalonado' else 'aberto' end, 'at', coalesce(a.resolved_at, a.acked_at, a.escalated_at, a.created_at), 'title', a.title, 'by', app.who(a.resolved_by), 'text', a.resolution, 'twin', case when a.data ? 'incident_id' then 'case:' || (a.data->>'incident_id') when a.ref_id is not null then a.ref_type || ':' || a.ref_id end) into r from public.ops_alerts a where a.tenant_id = p_tenant and a.id = i;
  elsif k = 'custody' then select jsonb_build_object('area', 'chaves', 'modules', '["custody"]'::jsonb, 'open', l.back_at is null, 'state', case when l.back_at is null then 'emprestado' when l.lost then 'perdido' else 'devolvido' end, 'at', coalesce(l.back_at, l.out_at), 'title', c.code || ' com ' || l.person, 'by', app.who(l.back_by), 'text', coalesce(l.condition_in, l.condition_out)) into r from public.custody_loans l join public.custody_items c on c.id = l.item_id where l.tenant_id = p_tenant and l.id = i;
  elsif k = 'help' then select jsonb_build_object('area', 'ajuda-humana', 'modules', '["assisted_help"]'::jsonb, 'open', h.closed_at is null, 'state', h.state, 'at', coalesce(h.closed_at, h.created_at), 'title', 'Pedido de ajuda ' || h.code, 'text', h.outcome, 'post_id', h.post_id, 'unit', app.unit_name(p_tenant, h.unit_id)) into r from public.e75_help_requests h where h.tenant_id = p_tenant and h.id = i;
  end if;
  return r;
end $$;
-- Resumo por regra: tudo o que está aberto (novo ou antigo) e o que foi encerrado desde o último aceite. p_seen = o que o último aceite mostrou.
create function app.digest_facts(p_tenant uuid, p_seen jsonb, p_since timestamptz) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pend jsonb := app.pendings(p_tenant); refs text[]; e jsonb; o jsonb; k text; prev text; st text; ch text; own text; out jsonb := '[]'::jsonb; n int := 0; here uuid := app.ops_current_post(p_tenant); lim timestamptz := coalesce(p_since, app.now() - interval '24 hours') - interval '10 minutes';
begin
  select coalesce(array_agg(x->>'ref'), '{}') into refs from jsonb_array_elements(pend) x;
  for e in select x from jsonb_array_elements(pend) x loop
    k := e->>'ref'; o := coalesce(app.digest_origin(p_tenant, k), '{}'::jsonb); if (o->>'twin') = any (refs) then continue; end if;
    st := coalesce(o->>'state', 'aberta'); own := coalesce(e->>'owner_id', ''); prev := p_seen->>k;
    ch := case when p_seen is null then case when p_since is not null and (e->>'since')::timestamptz >= lim then 'novo' else 'segue' end when prev is null then 'novo' when split_part(prev, '|', 1) <> st then 'mudou' when split_part(prev, '|', 2) <> own then 'responsavel' else 'segue' end;
    out := out || jsonb_build_object('ref', k, 'kind', e->>'kind', 'title', e->>'title', 'since', e->>'since', 'at', coalesce(o->>'at', e->>'since'), 'open', true, 'state', st, 'from', case ch when 'mudou' then split_part(prev, '|', 1) end, 'change', ch, 'urgent', coalesce((e->>'urgent')::boolean, false), 'late', coalesce((e->>'late')::boolean, false), 'due_at', e->>'due_at',
      'owner_id', e->>'owner_id', 'owner', case when own <> '' then coalesce(e->>'owner', 'Equipe') end, 'unowned', own = '', 'before', case when ch = 'responsavel' and split_part(prev, '|', 2) <> '' then app.who(split_part(prev, '|', 2)::uuid) end, 'area', coalesce(o->>'area', 'plantao'),
      'post', (select name from public.guard_posts g where g.id = (o->>'post_id')::uuid), 'here', case when here is not null and o->>'post_id' is not null then (o->>'post_id')::uuid = here end, 'stamp', st || '|' || own || '|' || case when coalesce((e->>'urgent')::boolean, false) then '1' else '0' end);
  end loop;
  for k in select key from jsonb_each_text(coalesce(p_seen, '{}'::jsonb)) where key <> all (refs)
      union select 'case:' || id from public.incidents where tenant_id = p_tenant and status = 'encerrada' and closed_at > lim and app.module_enabled(p_tenant, 'incident')
      union select 'task:' || id from public.ops_tasks where tenant_id = p_tenant and state <> 'aberta' and closed_at > lim
      union select 'alert:' || id from public.ops_alerts where tenant_id = p_tenant and resolved_at > lim
      union select 'custody:' || id from public.custody_loans where tenant_id = p_tenant and back_at > lim and app.module_enabled(p_tenant, 'custody')
      union select 'help:' || id from public.e75_help_requests where tenant_id = p_tenant and closed_at > lim and app.module_enabled(p_tenant, 'assisted_help') loop
    o := app.digest_origin(p_tenant, k); prev := p_seen->>k; st := coalesce(o->>'state', 'encerrada');
    if split_part(coalesce(prev, ''), '|', 1) = st or coalesce((o->>'open')::boolean, false) then continue; end if;      -- já mostrado, ou aberto em módulo desligado
    if k like 'visit:%' and split_part(coalesce(prev, ''), '|', 3) <> '1' then continue; end if;                          -- saída comum de visita não é fato do turno
    if o->>'twin' is not null and app.digest_origin(p_tenant, o->>'twin') is not null then continue; end if;
    n := n + 1; exit when n > 1000;
    out := out || jsonb_build_object('ref', k, 'kind', case split_part(k, ':', 1) when 'case' then 'ocorrencia' when 'task' then 'tarefa' when 'alert' then 'alerta' when 'custody' then 'chave' when 'visit' then 'visita' when 'help' then 'ajuda' else split_part(k, ':', 1) end, 'title', coalesce(o->>'title', 'Pendência encerrada na origem'), 'at', o->>'at', 'open', false, 'state', st, 'from', nullif(nullif(split_part(coalesce(prev, ''), '|', 1), ''), 'nao_lido'), 'change', 'encerrado', 'urgent', false, 'late', false, 'unowned', false, 'owner', o->>'by', 'area', coalesce(o->>'area', 'plantao'), 'stamp', st || '||0');
  end loop;
  return (select coalesce(jsonb_agg(x order by (x->>'open')::boolean desc, ((x->>'urgent')::boolean or (x->>'late')::boolean) desc, (x->>'unowned')::boolean desc, (x->>'change') = 'segue', (x->>'here')::boolean desc nulls last, x->>'at'), '[]'::jsonb) from jsonb_array_elements(out) x);
end $$;
-- Encerramentos já vistos no aceite anterior continuam vistos, mesmo com dois aceites seguidos.
create function app.digest_carry(p_tenant uuid, p_seen jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(q.key, q.value), '{}'::jsonb) from (select e.key, e.value, app.digest_origin(p_tenant, e.key) o from jsonb_each_text(coalesce(p_seen, '{}'::jsonb)) e) q
   where not (q.o->>'open')::boolean and q.o->>'state' = split_part(q.value, '|', 1) and (q.o->>'at')::timestamptz > app.now() - interval '1 day'
$$;
create function app.shift_last_ack(p_tenant uuid, p_except uuid default null) returns public.concierge_shifts language sql stable security definer set search_path = '' as $$
  select s from public.concierge_shifts s where s.tenant_id = p_tenant and s.received_at is not null and s.id is distinct from p_except order by s.received_at desc limit 1
$$;
-- Fotografa o que existia no instante do aceite, venha ele do resumo ou da tela de passagem. Fato gravado por outra conexão ainda não confirmada
-- não está na fotografia e por isso aparece como novo. Falha aqui nunca impede o aceite.
create function app.shift_read_snapshot() returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.concierge_shifts; q public.e75_shift_reads; f jsonb;
begin
  if not app.module_enabled(new.tenant_id, 'shift_digest') then return null; end if;
  begin
    p := app.shift_last_ack(new.tenant_id, new.id); select * into q from public.e75_shift_reads where shift_id = p.id; f := app.digest_facts(new.tenant_id, q.seen, p.received_at);
    insert into public.e75_shift_reads (shift_id, tenant_id, seen, via, post_id, by_user, at, items, unowned, carried)
    select new.id, new.tenant_id, app.digest_carry(new.tenant_id, q.seen) || (select coalesce(jsonb_object_agg(x->>'ref', x->>'stamp'), '{}'::jsonb) from jsonb_array_elements(f) x where (x->>'at')::timestamptz <= new.received_at - interval '1 minute'), 'passagem', app.ops_current_post(new.tenant_id), new.received_by, new.received_at,
      count(*) filter (where (x->>'open')::boolean), count(*) filter (where (x->>'unowned')::boolean), count(*) filter (where (x->>'open')::boolean and x->>'change' = 'segue') from jsonb_array_elements(f) x on conflict (shift_id) do nothing;
    update public.e75_shift_reads set seen = null where tenant_id = new.tenant_id and shift_id <> new.id and seen is not null;
  exception when others then raise warning 'resumo do turno sem fotografia: %', sqlerrm; end;
  return null;
end $$;
create trigger concierge_shifts_read_snapshot after update of received_at on public.concierge_shifts for each row when (old.received_at is null and new.received_at is not null) execute function app.shift_read_snapshot();

create function app.shift_digest_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s public.concierge_shifts; h public.concierge_shifts; p public.concierge_shifts; q public.e75_shift_reads; f jsonb; o jsonb; m text; here uuid; cut timestamptz; n int;
begin
  perform app.require_module(p_tenant, 'portaria_plus'); perform app.require_module(p_tenant, 'concierge');
  if p_args ? 'ref' then            -- abrir o registro: módulo, papel e condomínio conferidos agora, não quando o resumo foi montado
    o := app.digest_origin(p_tenant, p_args->>'ref'); if o is null then raise exception 'Registro não encontrado neste condomínio.' using errcode = 'P0002'; end if;
    for m in select jsonb_array_elements_text(o->'modules') loop perform app.require_module(p_tenant, m); end loop;
    return jsonb_build_object('record', (o - 'modules' - 'twin' - 'post_id') || jsonb_build_object('ref', p_args->>'ref', 'post', (select name from public.guard_posts g where g.id = (o->>'post_id')::uuid)));
  end if;
  select * into s from public.concierge_shifts where tenant_id = p_tenant and closed_at is null; select * into h from public.concierge_shifts where tenant_id = p_tenant and closed_at is not null order by closed_at desc limit 1;
  p := app.shift_last_ack(p_tenant); select * into q from public.e75_shift_reads where shift_id = p.id; f := app.digest_facts(p_tenant, q.seen, p.received_at); here := app.ops_current_post(p_tenant); cut := coalesce(p.received_at, app.now() - interval '24 hours');
  n := (select count(*) from jsonb_array_elements(f) x where not (x->>'open')::boolean) - 40;      -- na tela, os 40 encerramentos mais recentes; o resto volta no próximo resumo
  if n > 0 then f := (select jsonb_agg(keep.fact order by keep.pos) from (select z.fact, z.pos, row_number() over (partition by (z.fact->>'open')::boolean order by z.fact->>'at' desc nulls last) num from jsonb_array_elements(f) with ordinality z(fact, pos)) keep where (keep.fact->>'open')::boolean or keep.num <= 40); end if;
  return jsonb_build_object('more', greatest(n, 0), 'as_of', app.now(), 'since', p.received_at, 'since_by', app.who(p.received_by), 'items', f, 'team', app.ops_team(p_tenant), 'post', (select name from public.guard_posts where id = here),
    'counts', (select jsonb_build_object('open', count(*) filter (where (x->>'open')::boolean), 'unowned', count(*) filter (where (x->>'unowned')::boolean), 'news', count(*) filter (where x->>'change' in ('novo', 'mudou', 'responsavel')), 'closed', count(*) filter (where not (x->>'open')::boolean)) from jsonb_array_elements(f) x),
    'parcels', jsonb_build_object('received', (select count(*) from public.packages k where k.tenant_id = p_tenant and k.received_at > cut and k.status <> 'PRE_REGISTRADA'), 'picked', (select count(*) from public.packages k where k.tenant_id = p_tenant and k.status = 'RETIRADA' and k.picked_up_at > cut and k.received_at > cut - interval '180 days')),
    'shift', case when s.id is not null then jsonb_build_object('id', s.id, 'by', app.who(s.opened_by), 'mine', s.opened_by = auth.uid(), 'opened_at', s.opened_at) end,
    'last', case when h.id is not null then jsonb_build_object('id', h.id, 'by', app.who(h.closed_by), 'closed_at', h.closed_at, 'note', h.handover_note, 'received_at', h.received_at, 'received_by', app.who(h.received_by)) end)
    || case when app.has_perm(p_tenant, 'settings') then jsonb_build_object('metrics', (select jsonb_build_object('reads', count(*), 'median_minutes', round((percentile_cont(0.5) within group (order by extract(epoch from r.at - c.closed_at) / 60))::numeric, 1), 'unowned', sum(r.unowned), 'carried', sum(r.carried), 'arrived', sum(r.arrived)) from public.e75_shift_reads r join public.concierge_shifts c on c.id = r.shift_id where r.tenant_id = p_tenant and r.at > app.now() - interval '30 days')) else '{}'::jsonb end;
end $$;
create function app.shift_digest_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a jsonb; old_ jsonb; late jsonb; since timestamptz; shown jsonb := d->'seen'; n int; keep jsonb; i uuid := app.ops_id(d, 'id');
begin
  perform app.require_module(p_tenant, 'portaria_plus'); perform app.require_module(p_tenant, 'concierge');
  if p_action = 'assign' then return app.handover_do(p_tenant, 'assign', d, p_id);          -- mesma pendência, mesmo registro: só muda o responsável
  elsif p_action = 'ack' then
    if jsonb_typeof(shown) is distinct from 'object' then raise exception 'Abra o resumo antes de confirmar o aceite.' using errcode = '22023'; end if;
    if exists (select 1 from jsonb_each_text(shown) where key !~ '^[a-z_]+:[0-9a-f-]{36}$' or value !~ '^[a-z_]+\|([0-9a-f-]{36})?\|[01]$') then raise exception 'Resumo inválido. Atualize a tela.' using errcode = '22023'; end if;
    since := (app.shift_last_ack(p_tenant)).received_at;
    select app.digest_carry(p_tenant, seen), (select jsonb_object_agg(key, value) from jsonb_each_text(coalesce(seen, '{}'::jsonb)) where value like 'nao_lido|%') into old_, late from public.e75_shift_reads where shift_id = (app.shift_last_ack(p_tenant)).id;
    a := public.concierge_shift_ack(p_tenant, i);
    if (a->>'replayed')::boolean then return jsonb_build_object('id', i, 'state', 'lida', 'repeated', true, 'by', (select app.who(received_by) from public.concierge_shifts where id = i), 'arrived', 0); end if;
    -- Vale como visto só o que estava na tela, no estado em que estava. O resto volta no próximo resumo.
    select jsonb_object_agg(key, value) into keep from jsonb_each_text(shown) where app.digest_origin(p_tenant, key) is not null or key in (select x->>'ref' from jsonb_array_elements(app.pendings(p_tenant)) x);
    keep := coalesce(old_, '{}'::jsonb) || coalesce(keep, '{}'::jsonb);
    -- Encerramento que não coube na tela fica marcado como não lido: sem isso, o aceite seguinte começaria depois dele e ninguém o veria.
    select count(*), jsonb_object_agg(x->>'ref', 'nao_lido||' || (x->>'ref' like 'visit:%')::int) filter (where not (x->>'open')::boolean) into n, late from jsonb_array_elements(app.digest_facts(p_tenant, coalesce(late, '{}'::jsonb) || keep, since)) x where x->>'change' <> 'segue' and not (shown ? (x->>'ref') and shown->>(x->>'ref') = x->>'stamp');
    keep := keep || coalesce(late, '{}'::jsonb);
    update public.e75_shift_reads set seen = keep, via = 'resumo', arrived = n where shift_id = i;
    return jsonb_build_object('id', i, 'state', 'lida', 'arrived', n, 'note', case when n = 0 then 'Aceite registrado.' when n = 1 then 'Aceite registrado. 1 fato não estava nesta tela e fica no próximo resumo.' else 'Aceite registrado. ' || n || ' fatos não estavam nesta tela e ficam no próximo resumo.' end);
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- A6: meu dia. Uma consulta, só fontes de módulos ligados, só unidade com vínculo vigente. Aqui nada se aprova: cada linha leva à tela de origem.
-- -----------------------------------------------------------------------------
create table public.e75_day_seen (tenant_id uuid not null references public.tenants(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, ref text not null check (length(ref) <= 80), at timestamptz not null default now(), primary key (tenant_id, user_id, ref));
create function app.day_items(p_tenant uuid, p_unit uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare mine uuid[] := app.resident_units(p_tenant); vis uuid[]; uid uuid := auth.uid(); t timestamptz := app.now(); z text := (select timezone from public.tenants where id = p_tenant); d0 timestamptz; d1 timestamptz; plus boolean := app.module_enabled(p_tenant, 'portaria_plus'); r jsonb := '[]'::jsonb;
begin
  if not app.has_role(p_tenant, array['morador']) then return r; end if;
  if p_unit is not null then perform app.require(p_unit = any (mine), 'Esta unidade não está mais no seu cadastro.'); mine := array[p_unit]; end if;
  d0 := date_trunc('day', t at time zone z) at time zone z; d1 := (date_trunc('day', t at time zone z) + interval '1 day') at time zone z;
  if plus and app.module_enabled(p_tenant, 'visitors') then
    select coalesce(array_agg(u), '{}') into vis from (select unnest(mine) u union select g.unit_id from public.unit_delegations g where p_unit is null and g.tenant_id = p_tenant and g.to_user = uid and app.delegated(p_tenant, g.unit_id, 'visitas')) x;
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'visit:' || v.id, 'source', 'visita', 'title', 'Autorizar ' || v.visitor_name || '?', 'unit', app.unit_name(p_tenant, v.unit_id), 'due_at', v.expires_at, 'go', 'areas?a=autorizar-visitas') || case when v.expires_at > t then '{"state":"decidir"}'::jsonb else '{"state":"vencido","detail":"O prazo acabou sem resposta. A visita não foi autorizada."}'::jsonb end), '[]'::jsonb)
      from public.visit_requests v where v.tenant_id = p_tenant and v.unit_id = any (vis) and v.state = 'pendente' and v.expires_at > t - interval '24 hours' and app.resident_sees(p_tenant, v.unit_id, v.requested_at));
  end if;
  r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'parcel:' || q.unit_id, 'source', 'encomenda', 'state', 'liberado', 'title', case when q.n = 1 then '1 volume para retirar' else q.n || ' volumes para retirar' end, 'unit', app.unit_name(p_tenant, q.unit_id), 'at', q.at, 'n', q.n, 'go', case when q.n = 1 then 'encomenda?p=' || q.one else 'inicio' end)), '[]'::jsonb)
    from (select p.unit_id, count(*) n, min(p.received_at) at, min(p.id::text) one from public.packages p where p.tenant_id = p_tenant and p.unit_id = any (mine) and app.occupies_space(p.status) and p.rejected_at is null and (p.resident_release_at is null or p.resident_release_at <= t) and app.resident_sees(p_tenant, p.unit_id, p.received_at) group by 1) q);
  if app.module_enabled(p_tenant, 'booking') then
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'booking:' || b.id, 'source', 'reserva', 'state', case b.state when 'pendente' then 'aguardando' else 'hoje' end, 'title', q.name || ': ' || b.title, 'detail', case b.state when 'pendente' then 'Ainda sem resposta da administração. Não está confirmada.' end, 'unit', app.unit_name(p_tenant, b.unit_id), 'at', b.starts_at, 'until', b.ends_at, 'go', 'areas?a=agenda')), '[]'::jsonb)
      from public.bookings b join public.booking_resources q on q.id = b.resource_id where b.tenant_id = p_tenant and b.parent_id is null and b.state in ('pendente', 'confirmada') and b.starts_at < d1 and b.ends_at > t and ((b.unit_id = any (mine) and app.resident_sees(p_tenant, b.unit_id, b.created_at)) or (b.unit_id is null and p_unit is null and b.requested_by = uid)));
  end if;
  if app.module_enabled(p_tenant, 'lodging') then
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'stay:' || s.id, 'source', 'temporada', 'state', case s.state when 'pendente' then 'aguardando' else 'hoje' end, 'title', case when s.starts_at >= d0 then 'Entrada de hóspedes hoje' else 'Saída de hóspedes hoje' end, 'detail', case s.state when 'pendente' then 'Ainda sem resposta da administração.' end, 'unit', app.unit_name(p_tenant, s.unit_id), 'at', case when s.starts_at >= d0 then s.starts_at else s.ends_at end, 'go', 'areas?a=temporada')), '[]'::jsonb)
      from public.stays s where s.tenant_id = p_tenant and s.unit_id = any (mine) and s.state in ('pendente', 'aprovada') and ((s.starts_at >= d0 and s.starts_at < d1) or (s.ends_at > t and s.ends_at < d1)) and app.resident_sees(p_tenant, s.unit_id, s.created_at));
  end if;
  if app.module_enabled(p_tenant, 'documents') then
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'doc:' || v.id, 'source', 'documento', 'title', 'Aceite: ' || x.title, 'due_at', x.valid_until, 'go', 'areas?a=documentos') || case when x.valid_until <= t then '{"state":"vencido","detail":"O prazo acabou sem o seu aceite. Nada foi aceito por você."}'::jsonb else '{"state":"decidir"}'::jsonb end), '[]'::jsonb)
      from public.docs x join lateral (select y.id from public.doc_versions y where y.doc_id = x.id order by y.number desc limit 1) v on true left join public.doc_receipts k on k.version_id = v.id and k.user_id = uid
      where x.tenant_id = p_tenant and x.state = 'publicado' and x.needs_ack and k.accepted_at is null and k.refused_at is null and (x.valid_until is null or x.valid_until > t - interval '3 days') and app.doc_audience(x, uid));
  end if;
  if app.module_enabled(p_tenant, 'assembly') then
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'assembly:' || a.id || ':' || u.id, 'source', 'assembleia', 'title', case a.kind when 'formal' then 'Votar: ' else 'Responder: ' end || a.title, 'unit', app.unit_name(p_tenant, u.id), 'due_at', a.closes_at, 'at', a.opens_at, 'go', 'areas?a=assembleias') || case when a.closes_at <= t then '{"state":"vencido","detail":"A votação encerrou sem o voto desta unidade."}'::jsonb when a.opens_at > t then '{"state":"hoje"}'::jsonb else '{"state":"decidir"}'::jsonb end), '[]'::jsonb)
      from public.assemblies a cross join unnest(mine) u(id) where a.tenant_id = p_tenant and a.state in ('convocada', 'apurada') and a.opens_at < d1 and a.closes_at > t - interval '3 days' and (a.state = 'convocada' or a.closes_at <= t) and app.ballot_right(a, u.id) is not null
        and exists (select 1 from public.assembly_items i where i.assembly_id = a.id and not exists (select 1 from public.assembly_turnout w where w.item_id = i.id and w.unit_id = u.id)));
  end if;
  if plus then
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'dispute:' || x.id, 'source', 'contestacao', 'state', 'respondido', 'title', 'Contestação respondida: #' || app.package_ref(p.id), 'detail', x.answer, 'unit', app.unit_name(p_tenant, p.unit_id), 'at', x.closed_at, 'go', 'areas?a=contestacoes')), '[]'::jsonb)
      from public.parcel_disputes x join public.packages p on p.id = x.package_id where x.tenant_id = p_tenant and x.state <> 'aberta' and x.closed_at > t - interval '3 days' and p.unit_id = any (mine) and app.resident_sees(p_tenant, p.unit_id, p.received_at));
    if app.module_enabled(p_tenant, 'incident') then
      r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'request:' || i.id, 'source', 'pedido', 'state', 'respondido', 'title', 'Pedido encerrado: ' || i.title, 'detail', i.resolution, 'unit', app.unit_name(p_tenant, i.unit_id), 'at', i.closed_at, 'go', 'areas?a=meus-pedidos')), '[]'::jsonb)
        from public.incident_cases c join public.incidents i on i.id = c.incident_id where c.tenant_id = p_tenant and c.requester = uid and i.status = 'encerrada' and i.closed_at > t - interval '3 days' and (i.unit_id is null and p_unit is null or i.unit_id = any (mine)));
    end if;
  end if;
  if app.module_enabled(p_tenant, 'assisted_help') then
    r := r || (select coalesce(jsonb_agg(jsonb_build_object('ref', 'help:' || h.id, 'source', 'ajuda', 'state', 'aguardando', 'title', 'Ajuda ' || h.code, 'detail', case h.state when 'contingencia' then app.help_json(h, false)->>'message' when 'na_fila' then 'Na fila. Abra para ver o prazo.' else 'Uma pessoa assumiu. Abra para ver o prazo.' end, 'unit', app.unit_name(p_tenant, h.unit_id), 'at', h.created_at, 'go', 'areas?a=ajuda-humana')), '[]'::jsonb)
      from public.e75_help_requests h where h.tenant_id = p_tenant and h.requester = uid and h.closed_at is null and (p_unit is null or h.unit_id is null or h.unit_id = p_unit));
  end if;
  return (select coalesce(jsonb_agg(x || jsonb_build_object('can_dismiss', x->>'state' in ('vencido', 'respondido')) order by array_position(array['decidir', 'liberado', 'aguardando', 'hoje', 'respondido', 'vencido'], x->>'state'), coalesce(x->>'due_at', x->>'at') nulls last, x->>'ref'), '[]'::jsonb)
    from jsonb_array_elements(r) x where not (x->>'state' in ('vencido', 'respondido') and exists (select 1 from public.e75_day_seen k where k.tenant_id = p_tenant and k.user_id = uid and k.ref = x->>'ref')));
end $$;
create function app.my_day_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  return jsonb_build_object('as_of', app.now(), 'items', app.day_items(p_tenant, app.ops_id(p_args, 'unit_id')))
    || case when app.has_perm(p_tenant, 'settings') then jsonb_build_object('metrics', (select jsonb_build_object('answered', count(*), 'self', count(*) filter (where v.channel = 'app'), 'self_pct', round(100.0 * count(*) filter (where v.channel = 'app') / nullif(count(*), 0)), 'median_minutes', round((percentile_cont(0.5) within group (order by extract(epoch from v.decided_at - v.requested_at) / 60))::numeric, 1), 'source', 'Pedidos de visita respondidos nos últimos 30 dias')
      from public.visit_requests v where v.tenant_id = p_tenant and v.decided_at > app.now() - interval '30 days')) else '{}'::jsonb end;
end $$;
create function app.my_day_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare k text := app.ops_s(d, 'ref', 3, 80, 'Tarefa'); x jsonb;
begin
  if p_action <> 'dismiss' then return null; end if;
  select e into x from jsonb_array_elements(app.day_items(p_tenant, null)) e where e->>'ref' = k;
  if x is null then return jsonb_build_object('id', p_id, 'state', 'fora_da_lista', 'note', 'Esta tarefa já saiu da lista.'); end if;
  if not (x->>'can_dismiss')::boolean then perform app.ops_fail('Esta tarefa depende da sua resposta na tela de origem.'); end if;
  delete from public.e75_day_seen where tenant_id = p_tenant and user_id = auth.uid() and at < app.now() - interval '30 days';
  insert into public.e75_day_seen values (p_tenant, auth.uid(), k, app.now()) on conflict do nothing;
  return jsonb_build_object('id', p_id, 'state', 'visto');
end $$;

-- -----------------------------------------------------------------------------
-- S1: lotação por guarita. Tudo é calculado dos horários de chegada e saída que já existem; nada é gravado, nada é movido, ninguém é comparado.
-- -----------------------------------------------------------------------------
-- A regra de ocupação e o relógio valem para a consulta inteira: lidos uma vez, não a cada volume.
create function app.cap_keeping() returns text[] language sql immutable set search_path = '' as $$
  select array_agg(x) from unnest(array['PRE_REGISTRADA', 'RECEBIDA', 'ARMAZENADA', 'RETIRADA', 'CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA']) x where app.occupies_space(x)
$$;
-- Volumes guardados em cada hora, reconstituídos só com o que era conhecido até p_until.
create function app.cap_series(p_tenant uuid, p_loc uuid, p_from timestamptz, p_until timestamptz) returns table (h timestamptz, occ int, ins int, outs int) language sql stable security definer set search_path = '' as $$
  with q as materialized (select r, l from (select k.received_at r, case when k.status <> all ((select app.cap_keeping())::text[]) then coalesce(k.picked_up_at, k.resolved_at, k.updated_at) end l from public.packages k
      where k.tenant_id = p_tenant and k.concierge_location_id = p_loc and k.status <> 'PRE_REGISTRADA' and k.received_at <= least(p_until, (select app.now()))) p where l is null or l > p_from),
    e as (select ceil(extract(epoch from r - p_from) / 3600)::int b, 1 i, 0 o from q where r > p_from union all select ceil(extract(epoch from l - p_from) / 3600)::int, 0, 1 from q where l > p_from and l <= least(p_until, (select app.now()))),
    g as (select b, sum(i)::int i, sum(o)::int o from e group by 1), base as (select count(*)::int n from q where r <= p_from)
  select p_from + make_interval(hours => s.b), (base.n + sum(coalesce(g.i, 0) - coalesce(g.o, 0)) over (order by s.b))::int, coalesce(g.i, 0), coalesce(g.o, 0)
    from generate_series(0, floor(extract(epoch from p_until - p_from) / 3600)::int) s(b) cross join base left join g on g.b = s.b
$$;
-- Previsão a partir de p_origin: o que cada semana anterior teve no mesmo dia e horário, corrigido pela diferença entre a ocupação de agora e a daquela
-- semana. A diferença perde peso conforme os volumes saem (permanência média medida até p_origin) e as semanas recentes pesam mais.
-- mín. e máx. são os extremos das semanas comparadas; hist é a média histórica simples do mesmo horário, usada só como comparação.
create function app.cap_predict(p_tenant uuid, p_loc uuid, p_origin timestamptz, p_hours int, p_weeks int default 8) returns table (at timestamptz, likely numeric, low int, high int, hist numeric, weeks int) language sql stable security definer set search_path = '' as $$
  with z as (select timezone tz from public.tenants where id = p_tenant),
    f as (select min(received_at) x from public.packages where tenant_id = p_tenant and concierge_location_id = p_loc and status <> 'PRE_REGISTRADA' and received_at <= least(p_origin, (select app.now()))),
    w as (select y.w, y.o from z, f, lateral (select g.w, ((p_origin at time zone z.tz) - make_interval(days => 7 * g.w)) at time zone z.tz o from generate_series(1, p_weeks) g(w)) y where y.o >= f.x),
    s as materialized (select h, occ from app.cap_series(p_tenant, p_loc, p_origin - make_interval(hours => (7 * p_weeks + 1) * 24), p_origin)), cur as (select occ from s where h = p_origin),
    y as (select greatest(6, coalesce(avg(extract(epoch from q.l - q.r) / 3600), 24))::float8 stay from (select received_at r, coalesce(picked_up_at, resolved_at, updated_at) l from public.packages where tenant_id = p_tenant and concierge_location_id = p_loc and status <> 'PRE_REGISTRADA' and status <> all ((select app.cap_keeping())::text[]) and received_at > p_origin - interval '63 days' and received_at <= p_origin) q where q.l <= p_origin),
    d as (select k.k, a.occ a, greatest(0, a.occ + (cur.occ - b.occ) * exp(-k.k / y.stay))::numeric e, (p_weeks + 1 - w.w)::numeric g from z cross join cur cross join y cross join generate_series(1, p_hours) k(k) cross join w join s b on b.h = w.o join s a on a.h = (((p_origin + make_interval(hours => k.k)) at time zone z.tz) - make_interval(days => 7 * w.w)) at time zone z.tz)
  select p_origin + make_interval(hours => d.k), round(sum(d.e * d.g) / sum(d.g), 1), floor(min(d.e))::int, ceil(max(d.e))::int, round(avg(d.a), 1), count(*)::int from d group by d.k order by 1
$$;
-- Conferência: os últimos 7 dias completos ficam fora do treino. Cada dia parte da ocupação da meia-noite e usa só semanas anteriores ao período.
create function app.cap_check(p_tenant uuid, p_loc uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  with z as (select timezone tz, date_trunc('day', app.now() at time zone timezone) d from public.tenants where id = p_tenant),
    p as (select x.* from z cross join generate_series(0, 6) g(i) cross join lateral app.cap_predict(p_tenant, p_loc, (z.d - make_interval(days => 7 - g.i)) at time zone z.tz, 24) x),
    a as (select s.h, s.occ from z cross join lateral app.cap_series(p_tenant, p_loc, (z.d - interval '7 days') at time zone z.tz, z.d at time zone z.tz) s),
    m as (select count(*) n, min(p.weeks) weeks, round(avg(abs(p.likely - a.occ)), 1) model, round(avg(abs(p.hist - a.occ)), 1) mean, round(100.0 * count(*) filter (where a.occ between p.low and p.high) / nullif(count(*), 0)) inside from p join a on a.h = p.at)
  select case when m.n >= 24 and m.weeks >= 4 then jsonb_build_object('train_until', (z.d - interval '7 days') at time zone z.tz, 'test_from', (z.d - interval '7 days') at time zone z.tz, 'test_until', z.d at time zone z.tz, 'hours', m.n, 'weeks', m.weeks, 'error', m.model, 'mean_error', m.mean, 'inside_pct', m.inside, 'result', case when m.model < m.mean then 'melhor' when m.model > m.mean then 'pior' else 'igual' end) end from m, z
$$;
create function app.cap_location(p_tenant uuid, c public.concierge_locations) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare z text := (select timezone from public.tenants where id = p_tenant); nw timestamptz := app.now(); keep text[] := app.cap_keeping(); o timestamptz := date_trunc('hour', nw) + interval '1 hour'; cap int; now_ int; shelves jsonb; n int; ein int; eout int; first_ timestamptz; frm timestamptz := nw - interval '56 days'; why text; days jsonb := '[]'::jsonb; flow jsonb; over_ int; s jsonb; pk jsonb; dt date; r record;
begin
  select coalesce(sum(l.capacity) filter (where not l.is_contingency), 0)::int, coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', coalesce(nullif(concat_ws(' › ', l.rack, l.shelf), ''), l.code), 'capacity', l.capacity, 'used', l.used, 'free', greatest(0, l.capacity - l.used), 'full', l.used >= l.capacity, 'contingency', l.is_contingency) order by l.is_contingency, l.sort_order, l.code), '[]'::jsonb) into cap, shelves
    from (select x.*, (select count(*)::int from public.packages p where p.tenant_id = p_tenant and p.storage_location_id = x.id and p.status = any (keep)) used from public.storage_locations x where x.tenant_id = p_tenant and x.concierge_location_id = c.id and x.active) l;
  select count(*) filter (where status = any (keep))::int, count(*) filter (where received_at > frm)::int, count(*) filter (where status <> all (keep) and coalesce(picked_up_at, resolved_at, updated_at) > frm)::int, min(received_at) into now_, ein, eout, first_ from public.packages where tenant_id = p_tenant and concierge_location_id = c.id and status <> 'PRE_REGISTRADA' and received_at <= nw;
  n := case when first_ is null then 0 else least(8, floor(extract(epoch from nw - first_) / 604800))::int end;
  why := case when cap = 0 then 'sem_capacidade' when coalesce(n, 0) < 4 or ein < 20 then 'historico_curto' end;
  select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'hour', hr, 'in', i, 'out', x) order by dow, hr), '[]'::jsonb) into flow from (select extract(dow from a at time zone z)::int dow, extract(hour from a at time zone z)::int hr, round(sum(k)::numeric / greatest(coalesce(n, 1), 1), 1) i, round(sum(1 - k)::numeric / greatest(coalesce(n, 1), 1), 1) x
    from (select received_at a, 1 k from public.packages where tenant_id = p_tenant and concierge_location_id = c.id and status <> 'PRE_REGISTRADA' and received_at > frm and received_at <= nw
      union all select coalesce(picked_up_at, resolved_at, updated_at), 0 from public.packages where tenant_id = p_tenant and concierge_location_id = c.id and status <> 'PRE_REGISTRADA' and status <> all (keep) and coalesce(picked_up_at, resolved_at, updated_at) > frm) q group by 1, 2) y;
  if why is null then
    for r in select distinct on ((p.at at time zone z)::date) (p.at at time zone z)::date dia, p.* from app.cap_predict(p_tenant, c.id, o, 168) p order by 1, p.likely desc, p.high desc, p.at loop
      days := days || jsonb_build_object('day', r.dia, 'peak_at', r.at, 'low', r.low, 'likely', round(r.likely), 'high', r.high, 'mean', round(r.hist), 'weeks', r.weeks, 'level', case when round(r.likely) > cap then 'acima' when r.high > cap or r.likely >= cap * 0.85 then 'risco' else 'folga' end);
    end loop;
    select count(*)::int into over_ from app.cap_series(p_tenant, c.id, o - interval '672 hours', o - interval '1 hour') where occ > cap;
    select d into pk from jsonb_array_elements(days) d where d->>'level' <> 'folga' order by d->>'day' limit 1;
    if pk is not null then
      dt := (pk->>'day')::date;
      -- Reforço: hora de maior movimento daquele dia antes do pico; sem movimento registrado, as duas horas anteriores.
      select jsonb_build_object('day', dt, 'peak_at', pk->>'peak_at', 'level', pk->>'level', 'missing', greatest(0, (pk->>'high')::int - cap), 'help_from', coalesce((select (dt + make_interval(hours => (f->>'hour')::int)) at time zone z from jsonb_array_elements(flow) f where (f->>'dow')::int = extract(dow from dt) and (f->>'hour')::int < extract(hour from (pk->>'peak_at')::timestamptz at time zone z) and (dt + make_interval(hours => (f->>'hour')::int)) at time zone z > nw order by (f->>'in')::numeric + (f->>'out')::numeric desc, (f->>'hour')::int limit 1), greatest(nw, (pk->>'peak_at')::timestamptz - interval '2 hours')),
        'areas', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'free', q.free, 'contingency', q.k) order by q.k desc, q.free desc), '[]'::jsonb) from (select v.name, v.free, v.k from (select x->>'name' name, (x->>'free')::int free, (x->>'contingency')::boolean k from jsonb_array_elements(shelves) x where (x->>'contingency')::boolean
          union all select g.name || ' · ' || coalesce(nullif(concat_ws(' › ', l.rack, l.shelf), ''), l.code), l.capacity - (select count(*)::int from public.packages p where p.tenant_id = p_tenant and p.storage_location_id = l.id and p.status = any (keep)), l.is_contingency from public.storage_locations l join public.concierge_locations g on g.id = l.concierge_location_id and g.active where l.tenant_id = p_tenant and l.active and l.concierge_location_id <> c.id) v where v.free > 0 order by v.k desc, v.free desc limit 5) q)) into s;
    end if;
  end if;
  return jsonb_build_object('id', c.id, 'name', c.name, 'capacity', nullif(cap, 0), 'now', now_, 'shelves', shelves, 'full', (select count(*) from jsonb_array_elements(shelves) x where (x->>'full')::boolean), 'reason', why, 'days', days, 'flow', flow, 'hours_over', over_, 'suggestion', s, 'check', case when why is null then app.cap_check(p_tenant, c.id) end,
    'sample', jsonb_build_object('weeks', coalesce(n, 0), 'min_weeks', 4, 'min_entries', 20, 'in', ein, 'out', eout, 'from', case when first_ is not null then greatest(first_, frm) end, 'until', nw));
end $$;
create function app.capacity_forecast_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('as_of', app.now(), 'timezone', (select timezone from public.tenants where id = p_tenant), 'can_plan', app.module_enabled(p_tenant, 'portaria_plus'), 'plans', (select coalesce(jsonb_agg(t.dedupe), '[]'::jsonb) from public.ops_tasks t where t.tenant_id = p_tenant and t.state = 'aberta' and t.ref_type = 'capacity'),
    'locations', (select coalesce(jsonb_agg(app.cap_location(p_tenant, c) order by c.created_at, c.name), '[]'::jsonb) from public.concierge_locations c where c.tenant_id = p_tenant and c.active))
$$;
-- A única ação é uma pessoa transformar a sugestão em tarefa do plantão. Nenhum volume muda de lugar.
create function app.capacity_forecast_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.concierge_locations; s jsonb; v uuid; k text; z text := (select timezone from public.tenants where id = p_tenant);
begin
  if p_action <> 'plan' then return null; end if;
  perform app.require_module(p_tenant, 'portaria_plus'); select * into c from public.concierge_locations where tenant_id = p_tenant and id = app.ops_id(d, 'location_id') and active; if not found then perform app.ops_fail('Guarita não encontrada.'); end if;
  s := app.cap_location(p_tenant, c)->'suggestion'; if s is null or jsonb_typeof(s) = 'null' then perform app.ops_fail('A previsão atual não indica pico. Atualize a tela.'); end if; k := 'capacity:' || c.id || ':' || (s->>'day');
  v := app.ops_task(p_tenant, 'Preparar a guarda: ' || c.name || ', ' || to_char((s->>'day')::date, 'DD/MM'), 'Pico previsto às ' || to_char((s->>'peak_at')::timestamptz at time zone z, 'HH24:MI') || '. Reforço a partir das ' || to_char((s->>'help_from')::timestamptz at time zone z, 'HH24:MI') || '. Volumes acima da capacidade no pior caso: ' || (s->>'missing') || '. É uma previsão: confira a estante antes de decidir.', 'capacity', c.id, k, 'normal', greatest(interval '30 minutes', (s->>'help_from')::timestamptz - app.now()));
  if v is null then select id into v from public.ops_tasks where tenant_id = p_tenant and dedupe = k and state = 'aberta'; return jsonb_build_object('id', v, 'state', 'aberta', 'repeated', true, 'note', 'Esta tarefa já está no plantão.'); end if;
  return jsonb_build_object('id', v, 'state', 'aberta', 'note', 'Tarefa criada no plantão.');
end $$;

select app.ops_seal('e75_help_settings', 'e75_help_requests', 'e75_help_log', 'e75_shift_reads', 'e75_day_seen');
revoke all on function app.help_log(public.e75_help_requests, text, text), app.help_scheduled(uuid), app.help_next(uuid, text, text), app.help_step(uuid), app.help_due(uuid, int), app.help_gaps(uuid), app.help_public(uuid), app.help_json(public.e75_help_requests, boolean), app.help_open(uuid, jsonb, uuid, text, uuid, uuid, uuid), app.help_metrics(uuid), app.pend_help(uuid),
  app.digest_origin(uuid, text), app.digest_facts(uuid, jsonb, timestamptz), app.digest_carry(uuid, jsonb), app.shift_last_ack(uuid, uuid), app.shift_read_snapshot(), app.day_items(uuid, uuid), app.cap_keeping(), app.cap_series(uuid, uuid, timestamptz, timestamptz), app.cap_predict(uuid, uuid, timestamptz, int, int), app.cap_check(uuid, uuid), app.cap_location(uuid, public.concierge_locations) from public, anon, authenticated;
revoke all on function public.help_device(text, text, jsonb) from public, anon, authenticated; grant execute on function public.help_device(text, text, jsonb) to service_role;

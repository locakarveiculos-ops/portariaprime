-- =============================================================================
-- Entrega 75 · decisão: evento com vagas e mudança (S4), fila de docas (S6), simulador de regras (X1),
-- consulta ao regimento com fonte (X2) e manutenção por desvio de consumo (X5). Aditiva e desligada por padrão.
-- * S4 não cria agenda: o evento é uma anotação sobre a reserva principal; elevador, carga e vagas são reservas filhas.
-- * S6 não admite entrada: o link só grava previsão de chegada. A situação da carga continua na agenda, com a portaria.
-- * X1 é leitura: a simulação é função STABLE, que o PostgreSQL impede de gravar.
-- * X2 não guarda trecho nem índice: a busca lê o documento vigente na hora, com a permissão de agora.
-- * X5 não comanda equipamento: abre um chamado de inspeção.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- S4: vaga de visitante como recurso da agenda; travas em ordem fixa também no cancelamento
-- -----------------------------------------------------------------------------
do $migration$
declare def text; src text; needle text; n int;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint where conrelid = 'public.booking_resources'::regclass and conname = 'booking_resources_kind_check';
  if def is null then raise exception 'CHECK de tipo de recurso não encontrado'; end if;
  if position('''vaga''' in def) = 0 then
    alter table public.booking_resources drop constraint booking_resources_kind_check;
    alter table public.booking_resources add constraint booking_resources_kind_check check (kind in ('espaco', 'elevador', 'mudanca', 'obra', 'vaga_carga', 'doca', 'vaga'));
  end if;
  src := replace(pg_get_functiondef('app.booking_do(uuid,text,jsonb,uuid)'::regprocedure), E'\r\n', E'\n');
  needle := 'array[''espaco'', ''elevador'', ''mudanca'', ''obra'', ''vaga_carga'', ''doca'']'; n := (length(src) - length(replace(src, needle, ''))) / length(needle);
  if n <> 1 then raise exception 'Definição inesperada em booking_do: %', n; end if;
  execute replace(src, needle, 'array[''espaco'', ''elevador'', ''mudanca'', ''obra'', ''vaga_carga'', ''doca'', ''vaga'']');
  -- Encerrar uma reserva com várias dependências trava os recursos na mesma ordem de quem reserva (id crescente).
  src := replace(pg_get_functiondef('app.booking_close(public.bookings,text,text)'::regprocedure), E'\r\n', E'\n');
  needle := E'begin\n  for k in update public.bookings set state = p_state'; n := (length(src) - length(replace(src, needle, ''))) / length(needle);
  if n <> 1 then raise exception 'Definição inesperada em booking_close: %', n; end if;
  execute replace(src, needle, E'begin\n  perform 1 from public.booking_resources r where r.id in (select x.resource_id from public.bookings x where x.id = b.id or x.parent_id = b.id) order by r.id for update;\n  for k in update public.bookings set state = p_state');
end $migration$;

create table public.e75_events (         -- mesmo id da reserva principal: título, unidade, horário e situação são os dela
  id uuid primary key, tenant_id uuid not null, kind text not null check (kind in ('evento', 'mudanca')), exception_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
  foreign key (tenant_id, id) references public.bookings (tenant_id, id) on delete cascade
);
create index e75_events_tenant_idx on public.e75_events (tenant_id, created_at desc);
create table public.e75_event_spots (    -- vaga da agenda que corresponde a uma vaga cadastrada na garagem
  resource_id uuid primary key, tenant_id uuid not null, spot_id uuid not null unique,
  foreign key (tenant_id, resource_id) references public.booking_resources (tenant_id, id) on delete cascade, foreign key (tenant_id, spot_id) references public.parking_spots (tenant_id, id) on delete cascade
);
create index e75_event_spots_tenant_idx on public.e75_event_spots (tenant_id);
create table public.e75_sector_limits (
  sector_id uuid primary key, tenant_id uuid not null, max_events int not null check (max_events between 1 and 50), max_people int check (max_people between 1 and 20000),
  foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete cascade
);
create index e75_sector_limits_tenant_idx on public.e75_sector_limits (tenant_id);
create table public.e75_event_tries (id bigint generated always as identity primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, at timestamptz not null, ok boolean not null, causes text[] not null default '{}');
create index e75_event_tries_idx on public.e75_event_tries (tenant_id, at desc);

-- Tudo o que o evento precisa, conferido sobre a agenda existente. Nunca diz de quem é o conflito nem o motivo de um bloqueio.
create function app.event_checks(p_tenant uuid, p_main uuid, p_extras uuid[], p_people int, p_cars int, f timestamptz, t timestamptz) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r public.booking_resources; w text; c text; out jsonb := '[]'::jsonb; ids uuid[] := array_remove(array[p_main] || coalesce(p_extras, '{}'), null); spots uuid[]; total int; l record; n int; m bigint; hard boolean := false; soft boolean := false; appr boolean := false; found_n int := 0;
begin
  for r in select * from public.booking_resources x where x.tenant_id = p_tenant and x.id = any (ids) and x.active and x.kind not in ('doca', 'vaga') order by (x.id = p_main) desc, x.kind, x.id loop
    found_n := found_n + 1; appr := appr or r.needs_approval; w := app.booking_window(r, f, t); c := app.booking_conflict(r.id, f, t, r.buffer_minutes);
    out := out || jsonb_build_object('key', r.kind, 'resource_id', r.id, 'label', r.name, 'ok', w is null and c is null, 'reason', case when c like 'Bloqueado%' then 'Bloqueado pela administração neste período.' when c is not null then 'Já reservado neste período.' else w end, 'exception', c is null);
    hard := hard or c is not null; soft := soft or (c is null and w is not null);
    if r.id = p_main and r.capacity is not null and p_people > 0 then
      out := out || jsonb_build_object('key', 'convidados', 'label', 'Convidados', 'ok', p_people <= r.capacity, 'need', p_people, 'have', r.capacity, 'reason', case when p_people > r.capacity then format('%s comporta até %s pessoas.', r.name, r.capacity) end, 'exception', false); hard := hard or p_people > r.capacity;
    end if;
  end loop;
  if found_n <> cardinality(ids) or found_n = 0 then raise exception 'Recurso não encontrado ou inativo.' using errcode = 'P0002'; end if;
  if coalesce(p_cars, 0) > 0 then
    -- Vaga conta como livre se a agenda permite e se, na garagem, ela existe e não está com permanência aberta que alcance o evento.
    select count(*), coalesce(array_agg(x.id order by x.id) filter (where x.free), '{}') into total, spots from (select q.id, app.booking_window(q, f, t) is null and app.booking_conflict(q.id, f, t, q.buffer_minutes) is null
        and not exists (select 1 from public.parking_stays y where y.spot_id = s.spot_id and y.out_at is null and coalesce(y.due_at, y.in_at + interval '12 hours') > f and f < app.now() + interval '24 hours') free
      from public.booking_resources q left join public.e75_event_spots s on s.resource_id = q.id where q.tenant_id = p_tenant and q.kind = 'vaga' and q.active and (s.spot_id is null or exists (select 1 from public.parking_spots g where g.id = s.spot_id and g.active))) x;
    out := out || jsonb_build_object('key', 'vagas', 'label', 'Vagas de visitante', 'ok', cardinality(spots) >= p_cars, 'need', p_cars, 'have', cardinality(spots), 'total', total, 'reason', case when cardinality(spots) < p_cars then format('%s de %s vagas livres neste período.', cardinality(spots), total) end, 'exception', false);
    hard := hard or cardinality(spots) < p_cars; spots := spots[1:p_cars];
  end if;
  for l in select k.*, z.name from public.e75_sector_limits k join public.sectors z on z.id = k.sector_id where k.tenant_id = p_tenant and k.sector_id in (select x.sector_id from public.booking_resources x where x.id = any (ids)) order by k.sector_id loop
    select count(*), coalesce(sum(b.people), 0) into n, m from public.bookings b where b.id in (select coalesce(y.parent_id, y.id) from public.bookings y join public.booking_resources x on x.id = y.resource_id and x.sector_id = l.sector_id where y.tenant_id = p_tenant and y.state in ('pendente', 'confirmada') and y.starts_at < t and y.ends_at > f);
    w := case when n + 1 > l.max_events then 'Limite de atividades do setor atingido neste período.' when l.max_people is not null and m + coalesce(p_people, 0) > l.max_people then 'Limite de pessoas do setor atingido neste período.' end;
    out := out || jsonb_build_object('key', 'setor', 'label', 'Setor ' || l.name, 'ok', w is null, 'reason', w, 'exception', true); soft := soft or w is not null;
  end loop;
  return jsonb_build_object('ok', not hard and not soft, 'only_exception', soft and not hard, 'needs_approval', appr, 'checks', out, 'spots', to_jsonb(coalesce(spots, '{}')));
end $$;
-- Horários próximos em que tudo cabe: mesma tarde, depois outros dias. Só os horários, sem dizer o que ocupa os demais.
create function app.event_slots(p_tenant uuid, p_main uuid, p_extras uuid[], p_people int, p_cars int, f timestamptz, t timestamptz, p_max int default 3) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c record; out jsonb := '[]'::jsonb;
begin
  for c in select x.m from (select s * 30 m from generate_series(-12, 24) s where s <> 0 union select s * 1440 from generate_series(1, 14) s) x order by abs(x.m), x.m desc loop
    continue when f + make_interval(mins => c.m) < app.now();
    if (app.event_checks(p_tenant, p_main, p_extras, p_people, p_cars, f + make_interval(mins => c.m), t + make_interval(mins => c.m))->>'ok')::boolean then
      out := out || jsonb_build_object('starts_at', f + make_interval(mins => c.m), 'ends_at', t + make_interval(mins => c.m)); exit when jsonb_array_length(out) >= p_max;
    end if;
  end loop;
  return out;
end $$;
create function app.event_can(b public.bookings) returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_staff(b.tenant_id) or (b.unit_id is not null and app.acts_for(b.tenant_id, b.unit_id, 'reservas')) or b.requested_by = auth.uid() or (b.company_id is not null and app.company_role(b.tenant_id, b.company_id) in ('responsavel', 'recepcao'))
$$;
-- p_near: procurar horários próximos custa várias conferências; dentro das travas da confirmação isso não é feito.
create function app.event_plan(p_tenant uuid, d jsonb, p_near boolean default true) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare f timestamptz := app.ops_t(d, 'starts_at'); t timestamptz := app.ops_t(d, 'ends_at'); main uuid := app.ops_id(d, 'resource_id'); ex uuid[] := array_remove(app.ops_ids(d, 'extras', 6), app.ops_id(d, 'resource_id')); pp int := app.ops_n(d, 'people', 0, 5000, 0)::int; cars int := app.ops_n(d, 'vehicles', 0, 200, 0)::int; r jsonb;
begin
  if main is null then raise exception 'Escolha o local principal.' using errcode = '22023'; end if;
  if f is null or t is null or t <= f then raise exception 'Informe início e fim.' using errcode = '22023'; end if;
  r := app.event_checks(p_tenant, main, ex, pp, cars, f, t);
  return r || jsonb_build_object('starts_at', f, 'ends_at', t, 'people', pp, 'vehicles', cars, 'rules', (select rules from public.booking_resources where id = main), 'at', app.now(),
    'alternatives', case when (r->>'ok')::boolean or not p_near then '[]'::jsonb else app.event_slots(p_tenant, main, ex, pp, cars, f, t) end);
end $$;

-- Quem reserva pela empresa só cita unidade em que a empresa tem sala, ou em que a própria pessoa responde.
create function app.book_unit_ok(p_tenant uuid, p_unit uuid, p_company uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select p_unit is null or app.is_staff(p_tenant) or app.acts_for(p_tenant, p_unit, 'reservas') or exists (select 1 from public.company_rooms r join public.companies c on c.id = r.company_id and c.state = 'ativa' where r.tenant_id = p_tenant and r.unit_id = p_unit and r.company_id = p_company and r.active)
$$;
revoke all on function app.book_unit_ok(uuid, uuid, uuid) from public, anon, authenticated;

insert into app.ops_areas values ('event_planner', 'event_planner', 'member', array['cancel', 'release']);
create function app.event_planner_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mgr boolean := app.has_perm(p_tenant, 'settings'); mine uuid[] := app.resident_units(p_tenant); comps uuid[]; on_ boolean := app.module_enabled(p_tenant, 'booking');
begin
  select coalesce(array_agg(c.id), '{}') into comps from public.companies c where c.tenant_id = p_tenant and app.company_role(p_tenant, c.id) in ('responsavel', 'recepcao');
  return jsonb_build_object('staff', st, 'can_manage', mgr, 'can_approve', app.has_perm(p_tenant, 'approve'), 'agenda', on_,
    'plan', case when on_ and jsonb_typeof(p_args->'preview') = 'object' then app.event_plan(p_tenant, p_args->'preview') end,
    'units', app.ops_units(p_tenant, not st), 'companies', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.companies where tenant_id = p_tenant and state = 'ativa' and (st or id = any (comps))),
    'resources', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'name', r.name, 'capacity', r.capacity, 'window', app.ops_window_text(r.weekdays, r.open_from, r.open_until), 'rules', r.rules, 'needs_approval', r.needs_approval) order by r.kind, r.name), '[]'::jsonb) from public.booking_resources r where r.tenant_id = p_tenant and r.active and r.kind not in ('doca', 'vaga')),
    'spots', (select count(*) from public.booking_resources r where r.tenant_id = p_tenant and r.active and r.kind = 'vaga'),
    'garage_spots', case when mgr then (select count(*) from public.parking_spots s where s.tenant_id = p_tenant and s.active and s.kind = 'visitante' and not exists (select 1 from public.e75_event_spots x where x.spot_id = s.id)) end,
    'sectors', case when mgr then (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'max_events', l.max_events, 'max_people', l.max_people) order by s.name), '[]'::jsonb) from public.sectors s left join public.e75_sector_limits l on l.sector_id = s.id where s.tenant_id = p_tenant and s.active) end,
    'metrics', case when mgr then (select jsonb_build_object('tries', count(*), 'conflicts', count(*) filter (where not ok), 'per_100', round(100.0 * count(*) filter (where not ok) / nullif(count(*), 0), 1), 'since', app.now() - interval '90 days') from public.e75_event_tries where tenant_id = p_tenant and at > app.now() - interval '90 days') end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'kind', e.kind, 'title', b.title, 'unit', app.unit_name(p_tenant, b.unit_id), 'company', (select name from public.companies where id = b.company_id), 'people', b.people, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'state', b.state,
          'exception', b.exception_reason, 'exception_by', case when st then app.who(e.exception_by) end, 'close_reason', b.close_reason, 'docs_state', b.docs_state, 'resource', q.name, 'partial', b.state in ('pendente', 'confirmada') and exists (select 1 from public.bookings k where k.parent_id = b.id and k.state = 'cancelada'),
          'parts', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'name', y.name, 'kind', y.kind, 'state', k.state, 'main', k.id = b.id) order by k.id <> b.id, y.kind, y.name), '[]'::jsonb) from public.bookings k join public.booking_resources y on y.id = k.resource_id where k.id = b.id or k.parent_id = b.id)) order by b.state not in ('pendente', 'confirmada'), b.starts_at), '[]'::jsonb)
      from public.e75_events e join public.bookings b on b.id = e.id join public.booking_resources q on q.id = b.resource_id where e.tenant_id = p_tenant and b.ends_at > app.now() - interval '30 days'
        and (st or (b.unit_id = any (mine) and app.resident_sees(p_tenant, b.unit_id, b.created_at)) or b.company_id = any (comps) or b.requested_by = auth.uid())));
end $$;
create function app.event_planner_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mgr boolean := app.has_perm(p_tenant, 'approve'); u uuid; co uuid; main uuid; ids uuid[]; r jsonb; ex text; s text; b public.bookings; k public.bookings; i uuid; x public.booking_resources; n int := 0; g record; sid uuid;
begin
  perform app.require_module(p_tenant, 'booking');
  if p_action = 'confirm' then
    u := app.ops_unit(p_tenant, d, 'unit_id', false); co := app.ops_id(d, 'company_id'); if co is not null and not (st or app.company_role(p_tenant, co) in ('responsavel', 'recepcao')) then co := null; end if;
    perform app.require(st or (u is not null and app.acts_for(p_tenant, u, 'reservas')) or co is not null, 'Reserve pela sua unidade ou empresa.'); perform app.require(app.book_unit_ok(p_tenant, u, co), 'Esta unidade não é sua nem da empresa.');
    if co is not null and not exists (select 1 from public.companies where tenant_id = p_tenant and id = co and state = 'ativa') then perform app.ops_fail('Empresa não encontrada.'); end if;
    ex := app.ops_s(d, 'exception', 0, 300, 'Motivo da exceção'); if ex is not null then perform app.require(mgr, 'Exceção depende da administração.'); if length(ex) < 5 then perform app.ops_fail('Explique o motivo da exceção.'); end if; end if;
    main := app.ops_id(d, 'resource_id'); ids := array_remove(app.ops_ids(d, 'extras', 6) || main, null);
    -- Ordem fixa das travas: limites de setor por id, depois recursos por id. A conferência vem depois, sobre o estado já travado.
    perform 1 from public.e75_sector_limits l where l.tenant_id = p_tenant and l.sector_id in (select q.sector_id from public.booking_resources q where q.id = any (ids)) order by l.sector_id for update;
    perform 1 from public.booking_resources q where q.tenant_id = p_tenant and q.active and (q.id = any (ids) or (q.kind = 'vaga' and app.ops_n(d, 'vehicles', 0, 200, 0) > 0)) order by q.id for update;
    r := app.event_plan(p_tenant, d, false);
    if not (r->>'ok')::boolean and not (ex is not null and (r->>'only_exception')::boolean) then
      insert into public.e75_event_tries (tenant_id, at, ok, causes) values (p_tenant, app.now(), false, (select coalesce(array_agg(distinct c->>'key'), '{}') from jsonb_array_elements(r->'checks') c where not (c->>'ok')::boolean));
      return jsonb_build_object('id', null, 'state', 'conflito', 'checks', r->'checks', 'alternatives', r->'alternatives', 'only_exception', r->'only_exception');      -- nada foi reservado
    end if;
    if length(btrim(coalesce(r->>'rules', ''))) > 0 and not app.ops_yes(d, 'accept_rules') then perform app.ops_fail('Leia e aceite as regras de uso.'); end if;
    s := case when (r->>'needs_approval')::boolean and not mgr then 'pendente' else 'confirmada' end;
    for x in select q.* from public.booking_resources q where q.tenant_id = p_tenant and (q.id = any (ids) or q.id in (select v::uuid from jsonb_array_elements_text(r->'spots') v)) order by (q.id = main) desc, q.id loop
      insert into public.bookings (id, tenant_id, resource_id, parent_id, unit_id, company_id, title, people, starts_at, ends_at, state, requested_by, created_at, exception_reason, fee_cents, fee_state, docs_state)
      values (case when x.id = main then p_id else gen_random_uuid() end, p_tenant, x.id, case when x.id <> main then p_id end, u, co, app.ops_s(d, 'title', 2, 120, 'Título'), case when x.id = main then nullif((r->>'people')::int, 0) end, (r->>'starts_at')::timestamptz, (r->>'ends_at')::timestamptz, s, auth.uid(), clock_timestamp(), case when x.id = main then ex end,
        x.fee_cents, case when x.fee_cents is not null then 'a_solicitar' end, case when length(btrim(coalesce(x.documents, ''))) > 0 then 'pendente' end) returning * into b;
      perform app.booking_log(b, 'criada', ex);
      if b.fee_cents is not null then perform app.ops_task(p_tenant, 'Solicitar taxa à administradora', 'Reserva com taxa de uso. Envie a solicitação à administradora; nada é cobrado pelo Portaria Prime.', 'booking_fee', b.id, 'fee:' || b.id, 'normal', interval '3 days'); end if;
      n := n + 1;
    end loop;
    insert into public.e75_events (id, tenant_id, kind, exception_by, created_at) values (p_id, p_tenant, app.ops_in(d, 'kind', array['evento', 'mudanca'], 'evento'), case when ex is not null then auth.uid() end, app.now());
    insert into public.e75_event_tries (tenant_id, at, ok) values (p_tenant, app.now(), true);
    return jsonb_build_object('id', p_id, 'state', s, 'reserved', n);
  elsif p_action = 'spots_save' then
    perform app.require(app.has_perm(p_tenant, 'settings')); n := 0;
    if app.ops_in(d, 'source', array['garagem', 'novas'], 'garagem') = 'garagem' then
      for g in select s1.id, s1.code from public.parking_spots s1 where s1.tenant_id = p_tenant and s1.active and s1.kind = 'visitante' and not exists (select 1 from public.e75_event_spots y where y.spot_id = s1.id) order by s1.code limit 200 loop
        insert into public.booking_resources (tenant_id, kind, name, min_minutes, max_minutes, advance_days) values (p_tenant, 'vaga', 'Vaga ' || g.code, 5, 43200, 366) on conflict do nothing returning id into sid;
        if sid is not null then insert into public.e75_event_spots values (sid, p_tenant, g.id); n := n + 1; end if; sid := null;
      end loop;
      if n = 0 then perform app.ops_fail('Nenhuma vaga de visitante nova na garagem. Cadastre em Vagas e veículos ou informe a quantidade.'); end if;
    else
      select coalesce(max(substring(name from '^Vaga de evento (\d{1,4})$')::int), 0) into n from public.booking_resources where tenant_id = p_tenant and kind = 'vaga';
      insert into public.booking_resources (tenant_id, kind, name, min_minutes, max_minutes, advance_days) select p_tenant, 'vaga', 'Vaga de evento ' || lpad((n + q)::text, greatest(2, length((n + q)::text)), '0'), 5, 43200, 366 from generate_series(1, app.ops_n(d, 'count', 1, 50)::int) q; n := app.ops_n(d, 'count', 1, 50)::int;
    end if;
    return jsonb_build_object('id', p_id, 'state', 'ok', 'count', n);
  elsif p_action = 'limit_save' then
    perform app.require(app.has_perm(p_tenant, 'settings')); i := app.ops_id(d, 'sector_id'); if not exists (select 1 from public.sectors where tenant_id = p_tenant and id = i and active) then perform app.ops_fail('Setor não encontrado.'); end if;
    if app.ops_yes(d, 'remove') then delete from public.e75_sector_limits where tenant_id = p_tenant and sector_id = i;
    else insert into public.e75_sector_limits values (i, p_tenant, app.ops_n(d, 'max_events', 1, 50)::int, nullif(app.ops_n(d, 'max_people', 0, 20000, 0), 0)::int) on conflict (sector_id) do update set max_events = excluded.max_events, max_people = excluded.max_people; end if;
    return jsonb_build_object('id', i, 'state', 'ok');
  elsif p_action in ('cancel', 'release') then
    select q.* into b from public.bookings q join public.e75_events e on e.id = q.id where q.tenant_id = p_tenant and q.id = app.ops_id(d, 'id') for update of q;
    if not found or not app.event_can(b) then raise exception 'Evento não encontrado.' using errcode = 'P0002'; end if;
    if p_action = 'cancel' then return app.booking_do(p_tenant, 'cancel', jsonb_build_object('id', b.id, 'reason', d->>'reason'), p_id); end if;      -- mesma regra da agenda: convites caem e a fila anda
    if b.state not in ('pendente', 'confirmada') then perform app.ops_fail('Evento já encerrado.'); end if;
    ids := app.ops_ids(d, 'parts', 200); if b.id = any (ids) then perform app.ops_fail('Para liberar o local principal, cancele o evento inteiro.'); end if;
    select count(*) into n from public.bookings q where q.id = any (ids) and q.parent_id = b.id and q.state in ('pendente', 'confirmada'); if n = 0 or n <> cardinality(ids) then perform app.ops_fail('Escolha itens ativos deste evento.'); end if;
    s := app.ops_s(d, 'reason', case when b.requested_by = auth.uid() then 0 else 4 end, 300, 'Motivo');
    perform 1 from public.booking_resources q where q.id in (select y.resource_id from public.bookings y where y.id = any (ids)) order by q.id for update;
    for k in select * from public.bookings q where q.id = any (ids) and q.parent_id = b.id order by q.resource_id loop perform app.booking_close(k, 'cancelada', coalesce(s, 'Item liberado')); end loop;
    perform app.booking_log(b, 'itens_liberados', s); if b.requested_by <> auth.uid() then perform app.ops_notify(p_tenant, b.requested_by, 'Reserva alterada', 'Parte de uma reserva sua foi liberada. Confira o motivo.'); end if;
    return jsonb_build_object('id', b.id, 'state', b.state, 'released', n);
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- S6: fila de docas. Ordem e estimativa determinísticas; o link de uma carga só informa previsão.
-- -----------------------------------------------------------------------------
create table public.e75_dock_links (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, booking_id uuid not null, token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'), expires_at timestamptz not null, revoked_at timestamptz, created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), last_used_at timestamptz,
  foreign key (tenant_id, booking_id) references public.bookings (tenant_id, id) on delete cascade
);
create unique index e75_dock_links_open_uq on public.e75_dock_links (booking_id) where revoked_at is null;
create index e75_dock_links_tenant_idx on public.e75_dock_links (tenant_id);
create table public.e75_dock_etas (
  id bigint generated always as identity primary key, tenant_id uuid not null, booking_id uuid not null, eta_at timestamptz not null, source text not null check (source in ('link', 'portaria')), request text not null check (length(request) between 8 and 80), note text check (length(note) <= 200), by_user uuid references auth.users(id) on delete set null, at timestamptz not null,
  unique (booking_id, request), foreign key (tenant_id, booking_id) references public.bookings (tenant_id, id) on delete cascade
);
create index e75_dock_etas_idx on public.e75_dock_etas (booking_id, id desc);
create index e75_dock_etas_tenant_idx on public.e75_dock_etas (tenant_id);
create table public.e75_dock_marks (      -- início e fim do atendimento, para medir espera e duração
  booking_id uuid primary key, tenant_id uuid not null, resource_id uuid not null, docked_at timestamptz, done_at timestamptz, foreign key (tenant_id, booking_id) references public.bookings (tenant_id, id) on delete cascade
);
create index e75_dock_marks_idx on public.e75_dock_marks (tenant_id, resource_id, done_at desc);
create function app.dock_mark() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if app.module_enabled(new.tenant_id, 'dock_queue') then
    insert into public.e75_dock_marks as m (booking_id, tenant_id, resource_id, docked_at) values (new.id, new.tenant_id, new.resource_id, case when new.cargo = 'na_doca' then app.now() end)
    on conflict (booking_id) do update set resource_id = excluded.resource_id, docked_at = coalesce(m.docked_at, excluded.docked_at), done_at = case when new.cargo = 'concluida' then app.now() end;
  end if;
  return new;
end $$;
create trigger e75_dock_mark after update of cargo on public.bookings for each row when (new.cargo is distinct from old.cargo and new.cargo in ('na_doca', 'concluida')) execute function app.dock_mark();

-- Duração prevista: mediana dos últimos 20 atendimentos da doca (mínimo de 5). Sem base: o tempo reservado.
create function app.dock_minutes(p_resource uuid, p_from timestamptz, p_until timestamptz) returns jsonb language sql stable security definer set search_path = '' as $$
  select case when count(*) >= 5 then jsonb_build_object('minutes', greatest(5, round(percentile_cont(0.5) within group (order by x.m))::int), 'basis', 'historico') else jsonb_build_object('minutes', greatest(5, (extract(epoch from p_until - p_from) / 60)::int), 'basis', 'reservado') end
    from (select extract(epoch from m.done_at - m.docked_at) / 60 m from public.e75_dock_marks m where m.resource_id = p_resource and m.done_at > m.docked_at + interval '2 minutes' and m.done_at > app.now() - interval '90 days' order by m.done_at desc limit 20) x
$$;
-- Primeiro horário livre em alguma doca, conferido na agenda: a mesma doca primeiro, depois as demais por nome.
create function app.dock_slot(b public.bookings, p_from timestamptz) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s timestamptz := to_timestamp(ceil(extract(epoch from p_from) / 900) * 900); r public.booking_resources; i int; len interval := b.ends_at - b.starts_at;
begin
  for i in 0..32 loop
    for r in select * from public.booking_resources x where x.tenant_id = b.tenant_id and x.kind = 'doca' and x.active order by (x.id = b.resource_id) desc, x.name, x.id limit 8 loop
      if app.booking_window(r, s, s + len) is null and app.booking_conflict(r.id, s, s + len, r.buffer_minutes, b.id) is null then return jsonb_build_object('resource_id', r.id, 'dock', r.name, 'starts_at', s, 'ends_at', s + len); end if;
    end loop;
    s := s + interval '15 minutes';
  end loop;
  return null;
end $$;
-- Ordem: quem está na doca; depois a hora em que pode ser atendido (o maior entre chegada ou previsão e o horário reservado).
-- Empate: horário reservado, depois ordem de criação. Chegar antes do horário não passa ninguém para trás.
create function app.dock_board(p_tenant uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare n timestamptz := app.now(); r record; bk public.bookings; free jsonb := '{}'::jsonb; out jsonb := '[]'::jsonb; dm jsonb; s timestamptz; e timestamptz; z timestamptz; pos int := 0; late int; sug jsonb; tries int := 0;
begin
  for r in select b.id, b.resource_id, b.title, b.carrier, b.driver, b.plate, b.cargo, b.starts_at, b.ends_at, b.arrived_at, b.created_at, q.name dock, q.buffer_minutes buf, m.docked_at, t.eta_at, t.source, t.note, t.at eta_set,
        greatest(b.created_at, t.at, (select max(v.at) from public.booking_events v where v.booking_id = b.id)) updated, l.expires_at link_until, l.last_used_at link_used
      from public.bookings b join public.booking_resources q on q.id = b.resource_id and q.kind = 'doca' left join public.e75_dock_marks m on m.booking_id = b.id
      left join lateral (select x.* from public.e75_dock_etas x where x.booking_id = b.id order by x.id desc limit 1) t on true left join public.e75_dock_links l on l.booking_id = b.id and l.revoked_at is null and l.expires_at > n
     where b.tenant_id = p_tenant and b.state = 'confirmada' and b.cargo is not null and b.cargo <> 'concluida' and b.starts_at < n + interval '24 hours' and b.ends_at > n - interval '24 hours'
     order by (b.cargo = 'na_doca') desc, greatest(coalesce(b.arrived_at, t.eta_at, b.starts_at), b.starts_at, case when b.arrived_at is null then n end), b.starts_at, b.created_at, b.id limit 200 loop
    pos := pos + 1; dm := app.dock_minutes(r.resource_id, r.starts_at, r.ends_at); s := null; e := null; sug := null;
    if r.cargo = 'na_doca' then s := coalesce(r.docked_at, n); e := greatest(s + make_interval(mins => (dm->>'minutes')::int), n + interval '5 minutes');
    elsif r.cargo <> 'sem_documento' then      -- sem documento espera a decisão da portaria e não segura a doca
      s := greatest(n, (free->>(r.resource_id::text))::timestamptz, case when r.arrived_at is null then coalesce(r.eta_at, r.starts_at) end);
      for tries in 1..10 loop
        select max(k.ends_at) into z from public.booking_blocks k where k.resource_id = r.resource_id and k.active and k.starts_at < s + make_interval(mins => (dm->>'minutes')::int) and k.ends_at > s; exit when z is null; s := z;
      end loop;
      e := s + make_interval(mins => (dm->>'minutes')::int);
    end if;
    if e is not null then free := free || jsonb_build_object(r.resource_id::text, e + make_interval(mins => r.buf)); end if;
    late := greatest(0, round(extract(epoch from coalesce(r.arrived_at, r.eta_at, greatest(n, r.starts_at)) - r.starts_at) / 60))::int;
    if pos <= 40 and r.cargo in ('agendada', 'atrasada', 'chegou') and (late > 15 or s > r.starts_at + interval '15 minutes') then
      select * into bk from public.bookings where id = r.id; sug := app.dock_slot(bk, greatest(n, case when r.arrived_at is null then coalesce(r.eta_at, n) end));
      if sug is not null and ((sug->>'resource_id')::uuid = r.resource_id and (sug->>'starts_at')::timestamptz = r.starts_at or (r.arrived_at is not null and (sug->>'starts_at')::timestamptz > s - interval '10 minutes')) then sug := null; end if;
    end if;
    out := out || jsonb_build_object('id', r.id, 'pos', pos, 'dock_id', r.resource_id, 'dock', r.dock, 'title', r.title, 'carrier', r.carrier, 'driver', r.driver, 'plate', r.plate, 'cargo', r.cargo, 'starts_at', r.starts_at, 'ends_at', r.ends_at, 'arrived_at', r.arrived_at, 'eta_at', r.eta_at, 'eta_source', r.source, 'eta_note', r.note, 'late', late > 15, 'late_minutes', late,
      'est_start', s, 'est_end', e, 'minutes', dm->'minutes', 'basis', dm->'basis', 'updated_at', r.updated, 'stale', r.arrived_at is null and r.starts_at < n + interval '2 hours' and coalesce(r.eta_set, r.created_at) < n - interval '3 hours', 'link_until', r.link_until, 'link_used', r.link_used, 'suggestion', sug);
  end loop;
  return out;
end $$;

insert into app.ops_areas values ('dock_queue', 'dock_queue', 'staff', array['revoke', 'eta', 'cargo']);
create function app.dock_queue_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.module_enabled(p_tenant, 'booking') then return jsonb_build_object('agenda', false, 'items', '[]'::jsonb, 'docks', '[]'::jsonb, 'metrics', '[]'::jsonb, 'as_of', app.now()); end if;
  return jsonb_build_object('agenda', true, 'as_of', app.now(), 'items', app.dock_board(p_tenant), 'can_manage', app.has_perm(p_tenant, 'settings'),
    'docks', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'busy', exists (select 1 from public.bookings b where b.resource_id = r.id and b.state = 'confirmada' and b.cargo = 'na_doca'), 'blocked', exists (select 1 from public.booking_blocks k where k.resource_id = r.id and k.active and k.starts_at <= app.now() and k.ends_at > app.now())) order by r.name), '[]'::jsonb) from public.booking_resources r where r.tenant_id = p_tenant and r.kind = 'doca' and r.active),
    'metrics', (select coalesce(jsonb_agg(jsonb_build_object('dock', q.name, 'served', q.n, 'wait_minutes', q.w, 'service_minutes', q.s, 'moved', q.mv) order by q.name), '[]'::jsonb) from (select r.name, count(m.booking_id) filter (where m.done_at is not null) n, round(percentile_cont(0.5) within group (order by extract(epoch from m.docked_at - b.arrived_at) / 60)::numeric) w, round(percentile_cont(0.5) within group (order by extract(epoch from m.done_at - m.docked_at) / 60)::numeric) s,
        (select count(*) from public.booking_events v join public.bookings y on y.id = v.booking_id where y.resource_id = r.id and v.kind = 'alterada' and v.at > app.now() - interval '30 days') mv
      from public.booking_resources r left join public.e75_dock_marks m on m.resource_id = r.id and m.docked_at > app.now() - interval '30 days' left join public.bookings b on b.id = m.booking_id where r.tenant_id = p_tenant and r.kind = 'doca' and r.active group by r.id, r.name) q));
end $$;
create function app.dock_eta(b public.bookings, p_eta timestamptz, p_source text, p_request text, p_note text, p_by uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_eta is null then raise exception 'Informe a hora prevista de chegada.' using errcode = '22023'; end if;
  if b.state <> 'confirmada' or b.cargo not in ('agendada', 'atrasada') then perform app.ops_fail('A chegada desta carga já foi registrada ou o agendamento foi encerrado. Fale com a portaria.'); end if;
  if p_eta < app.now() - interval '10 minutes' or p_eta > least(app.now() + interval '7 days', b.starts_at + interval '24 hours') then perform app.ops_fail('Informe um horário entre agora e 24 horas depois do agendado.'); end if;
  insert into public.e75_dock_etas (tenant_id, booking_id, eta_at, source, request, note, by_user, at) values (b.tenant_id, b.id, p_eta, p_source, p_request, p_note, p_by, app.now());
end $$;
create function app.dock_queue_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings; tok text; v timestamptz; r jsonb;
begin
  perform app.require_module(p_tenant, 'booking');
  if p_action = 'cargo' then return app.booking_do(p_tenant, 'cargo', d, p_id); end if;      -- situação da carga: a regra continua a da agenda
  select * into b from public.bookings where tenant_id = p_tenant and id = app.ops_id(d, 'id') and cargo is not null for update; if not found then raise exception 'Carga não encontrada.' using errcode = 'P0002'; end if;
  if p_action = 'link' then
    if b.state <> 'confirmada' or b.cargo not in ('agendada', 'atrasada') then perform app.ops_fail('O link serve só para carga confirmada que ainda não chegou.'); end if;
    tok := app.random_token(); v := least(app.now() + interval '7 days', b.ends_at + interval '12 hours'); if v <= app.now() then perform app.ops_fail('Este agendamento já passou. Escolha um novo horário antes.'); end if;
    update public.e75_dock_links set revoked_at = app.now() where booking_id = b.id and revoked_at is null;      -- um link ativo por carga
    insert into public.e75_dock_links (id, tenant_id, booking_id, token_hash, expires_at, created_by, created_at) values (p_id, p_tenant, b.id, app.sha256_hex(tok), v, auth.uid(), app.now());
    return jsonb_build_object('id', b.id, 'state', 'ativo', 'expires_at', v, 'secret', tok);
  elsif p_action = 'revoke' then
    update public.e75_dock_links set revoked_at = app.now() where booking_id = b.id and revoked_at is null; if not found then perform app.ops_fail('Não há link ativo para esta carga.'); end if; return jsonb_build_object('id', b.id, 'state', 'revogado');
  elsif p_action = 'eta' then        -- informada por telefone ou na guarita
    perform app.dock_eta(b, app.ops_t(d, 'eta_at'), 'portaria', p_id::text, app.ops_s(d, 'note', 0, 200, 'Quem informou'), auth.uid()); return jsonb_build_object('id', b.id, 'state', 'prevista');
  elsif p_action = 'reschedule' then      -- mesma conferência de conflito da agenda
    v := app.ops_t(d, 'starts_at'); if v is null then raise exception 'Informe o novo horário.' using errcode = '22023'; end if; if b.cargo = 'na_doca' then perform app.ops_fail('A carga já está na doca.'); end if;
    r := app.booking_do(p_tenant, 'move', jsonb_build_object('id', b.id, 'resource_id', coalesce(d->>'resource_id', b.resource_id::text), 'starts_at', v, 'ends_at', v + (b.ends_at - b.starts_at), 'reason', app.ops_s(d, 'reason', 4, 300, 'Motivo')), p_id);
    update public.bookings set cargo = 'agendada' where id = b.id and cargo = 'atrasada'; return jsonb_build_object('id', b.id, 'state', 'reagendada');
  end if;
  return null;
end $$;
-- Capacidade pública de UMA carga, chamada só pelo servidor com o hash da ficha. Não admite entrada, não muda a situação e não mostra a fila.
create function public.dock_link(p_hash text, p_action text, p_data jsonb default '{}'::jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.e75_dock_links; b public.bookings; x jsonb; rq text := p_data->>'request'; rep boolean := false; why text;
begin
  if coalesce(p_hash, '') !~ '^[0-9a-f]{64}$' or p_action not in ('peek', 'eta') then return '{"invalid":true}'; end if;
  select * into l from public.e75_dock_links where token_hash = p_hash for update; if not found then return '{"invalid":true}'; end if;
  select * into b from public.bookings where id = l.booking_id;
  if l.revoked_at is not null or not app.module_enabled(l.tenant_id, 'dock_queue') or not app.module_enabled(l.tenant_id, 'booking') then return '{"revoked":true}'; end if;
  if l.expires_at <= app.now() then return '{"expired":true}'; end if;
  if b.state <> 'confirmada' then return '{"closed":true}'; end if;
  if p_action = 'eta' then
    if coalesce(rq, '') !~ '^[A-Za-z0-9-]{8,80}$' then raise exception 'Requisição inválida.' using errcode = '22023'; end if;
    if exists (select 1 from public.e75_dock_etas where booking_id = b.id and request = 'l:' || rq) then rep := true;
    else
      if not app.can_operate(l.tenant_id) then perform app.ops_fail('Atualização indisponível. Fale com a portaria.'); end if;
      if (select count(*) from public.e75_dock_etas where booking_id = b.id and source = 'link') >= 40 then perform app.ops_fail('Limite de atualizações deste link. Fale com a portaria.'); end if;
      perform app.dock_eta(b, app.ops_t(p_data, 'eta_at'), 'link', 'l:' || rq, null, null);
    end if;
    update public.e75_dock_links set last_used_at = app.now() where id = l.id;
  end if;
  select e into x from jsonb_array_elements(app.dock_board(l.tenant_id)) e where e->>'id' = b.id::text;
  return jsonb_build_object('ok', true, 'replayed', rep, 'place', (select name from public.tenants where id = l.tenant_id), 'timezone', (select timezone from public.tenants where id = l.tenant_id), 'dock', (select name from public.booking_resources where id = b.resource_id), 'cargo', b.cargo, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'expires_at', l.expires_at,
    'eta_at', (select t.eta_at from public.e75_dock_etas t where t.booking_id = b.id order by t.id desc limit 1), 'est_start', x->'est_start', 'updated_at', coalesce(x->'updated_at', to_jsonb(b.created_at)), 'as_of', app.now(), 'can_update', b.cargo in ('agendada', 'atrasada'));
end $$;

-- -----------------------------------------------------------------------------
-- X1: simulador de regras. Sete dias, mesmo relógio, duas políticas. Todas as funções são STABLE: gravar é erro do banco.
-- -----------------------------------------------------------------------------
create table public.e75_sim_reviews (      -- conferência da amostra pelo gestor; não altera regra nenhuma
  id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, rule text not null check (rule in ('reminder', 'stay', 'alert')), current_policy jsonb not null, proposed jsonb not null, summary jsonb not null,
  verdict text not null check (verdict in ('coerente', 'rever')), note text check (length(note) <= 300), by_user uuid references auth.users(id) on delete set null, at timestamptz not null
);
create index e75_sim_reviews_idx on public.e75_sim_reviews (tenant_id, at desc);
create function app.sim_policy(p_tenant uuid, p_rule text) returns jsonb language sql stable security definer set search_path = '' as $$
  select case p_rule when 'reminder' then (select jsonb_build_object('on', s.reminder_enabled, 'after', s.reminder_after_hours, 'interval', s.reminder_interval_hours, 'max', s.reminder_max, 'start', s.reminder_start_hour, 'end', s.reminder_end_hour) from public.tenant_settings s where s.tenant_id = p_tenant)
    when 'stay' then jsonb_build_object('hours', (app.concierge_cfg(p_tenant)).max_stay_hours) when 'alert' then jsonb_build_object('minutes', null) end
$$;
-- Mesma regra do agendador (enqueue_package_reminders): espera inicial, intervalo, máximo e janela local, enquanto o volume aguarda.
create function app.sim_rounds(p jsonb, p_received timestamptz, p_release timestamptz, p_gone timestamptz, p_until timestamptz, p_tz text) returns timestamptz[] language plpgsql stable set search_path = '' as $$
declare t timestamptz := greatest(p_received + make_interval(hours => (p->>'after')::int), p_release); l timestamp; res timestamptz[] := '{}';
begin
  if not (p->>'on')::boolean then return res; end if;
  while cardinality(res) < (p->>'max')::int loop
    l := t at time zone p_tz;
    if extract(hour from l) < (p->>'start')::int then t := (l::date + make_interval(hours => (p->>'start')::int)) at time zone p_tz;
    elsif extract(hour from l) >= (p->>'end')::int then t := (l::date + 1 + make_interval(hours => (p->>'start')::int)) at time zone p_tz; end if;
    exit when t > p_until or t >= p_gone; res := res || t; t := t + make_interval(hours => (p->>'interval')::int);
  end loop;
  return res;
end $$;
-- Eventos minimizados: referência curta e irreversível e instantes. Sem nome, unidade, telefone ou texto.
create function app.sim_events(p_tenant uuid, p_rule text, p_source text, f timestamptz, t timestamptz, p_max int default 500) returns table (ref text, a timestamptz, b timestamptz, c timestamptz) language plpgsql stable security definer set search_path = '' as $$
begin
  if p_source = 'ficticia' then
    if p_rule = 'reminder' then return query select 'F-' || lpad(i::text, 3, '0'), x.r, x.r + interval '1 hour', case when i % 7 <> 0 then x.r + make_interval(hours => 3 + (i * i * 37) % 160) end from generate_series(1, 60) i, lateral (select date_trunc('hour', f) + make_interval(mins => (i * 7919) % 8640) r) x;
    elsif p_rule = 'stay' then return query select 'F-' || lpad(i::text, 3, '0'), x.r, null::timestamptz, case when i % 9 <> 0 then x.r + make_interval(mins => 30 + (i * i * 53) % 1500) end from generate_series(1, 40) i, lateral (select date_trunc('hour', f) + make_interval(mins => (i * 6131) % 8640) r) x;
    else return query select 'F-' || lpad(i::text, 3, '0'), x.r, x.r + interval '10 minutes', case when i % 8 <> 0 then x.r + make_interval(mins => 1 + (i * i * 13) % 45) end from generate_series(1, 30) i, lateral (select date_trunc('hour', f) + make_interval(mins => (i * 4409) % 9360) r) x; end if;
  elsif p_rule = 'reminder' then
    return query select 'E-' || upper(left(app.sha256_hex(p.id::text), 6)), p.received_at, p.resident_release_at, coalesce(p.picked_up_at, p.resolved_at) from public.packages p
      where p.tenant_id = p_tenant and p.status <> 'PRE_REGISTRADA' and p.rejected_at is null and p.received_at <= t and p.received_at > f - interval '30 days' and coalesce(p.picked_up_at, p.resolved_at, t) > f and app.package_reminder_has_target(p.tenant_id, p.unit_id) order by p.received_at desc limit p_max;
  elsif p_rule = 'stay' then
    return query select 'V-' || upper(left(app.sha256_hex(v.id::text), 6)), v.checked_in_at, null::timestamptz, v.checked_out_at from public.visitor_visits v where v.tenant_id = p_tenant and not v.denied and v.checked_in_at between f and t order by v.checked_in_at desc limit p_max;
  else
    return query select 'A-' || upper(left(app.sha256_hex(z.id::text), 6)), z.created_at, z.due_at, coalesce(z.acked_at, z.resolved_at) from public.ops_alerts z where z.tenant_id = p_tenant and z.created_at between f and t order by z.created_at desc limit p_max;
  end if;
end $$;
-- Um evento sob uma política: quantos avisos gera e se é falso bloqueio.
--   reminder: esperou 72 h ou mais e ficou sem nenhum aviso · stay: marcada como excedida, mas saiu até 2 h depois · alert: escalado e assumido em até 10 min.
create function app.sim_one(p_rule text, p jsonb, a timestamptz, b timestamptz, c timestamptz, f timestamptz, t timestamptz, p_tz text, out n int, out bad boolean, out days date[]) language plpgsql stable set search_path = '' as $$
declare r timestamptz[]; lim timestamptz;
begin
  if p_rule = 'reminder' then
    r := app.sim_rounds(p, a, b, c, t, p_tz); bad := cardinality(r) = 0 and coalesce(c, t) >= a + interval '72 hours';
    select coalesce(array_agg((x at time zone p_tz)::date), '{}') into days from unnest(r) x where x >= f; n := cardinality(days); return;
  end if;
  lim := case when p_rule = 'stay' then a + make_interval(hours => (p->>'hours')::int) when p->>'minutes' is null then b else a + make_interval(mins => (p->>'minutes')::int) end;
  n := (coalesce(c, t) > lim)::int; bad := n = 1 and c is not null and c <= lim + case p_rule when 'stay' then interval '2 hours' else interval '10 minutes' end;
  days := case when n = 1 then array[(lim at time zone p_tz)::date] else '{}' end;
end $$;
create function app.sim_proposed(p_tenant uuid, p_rule text, d jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := app.sim_policy(p_tenant, p_rule); r jsonb;
begin
  if p_rule = 'reminder' then
    r := jsonb_build_object('on', case when d ? 'on' then app.ops_yes(d, 'on') else (c->>'on')::boolean end, 'after', app.ops_n(d, 'after', 1, 720, (c->>'after')::int)::int, 'interval', app.ops_n(d, 'interval', 1, 168, (c->>'interval')::int)::int,
      'max', app.ops_n(d, 'max', 1, 10, (c->>'max')::int)::int, 'start', app.ops_n(d, 'start', 0, 23, (c->>'start')::int)::int, 'end', app.ops_n(d, 'end', 1, 24, (c->>'end')::int)::int);
    if (r->>'start')::int >= (r->>'end')::int then perform app.ops_fail('O horário inicial precisa ser antes do final.'); end if; return r;
  elsif p_rule = 'stay' then return jsonb_build_object('hours', app.ops_n(d, 'hours', 1, 72, (c->>'hours')::int)::int); end if;
  return jsonb_build_object('minutes', app.ops_n(d, 'minutes', 1, 240, 10)::int);
end $$;
create function app.sim_run(p_tenant uuid, d jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare rl text := app.ops_in(d, 'rule', array['reminder', 'stay', 'alert']); src text := app.ops_in(d, 'source', array['auto', 'ficticia', 'condominio'], 'auto'); t timestamptz := app.now(); f timestamptz := app.now() - interval '7 days';
  z text := (select timezone from public.tenants where id = p_tenant); cur jsonb := app.sim_policy(p_tenant, rl); pro jsonb := app.sim_proposed(p_tenant, rl, d); base int; r jsonb;
begin
  select count(*) into base from app.sim_events(p_tenant, rl, 'condominio', f, t, 100000); if src = 'auto' then src := case when base >= 10 then 'condominio' else 'ficticia' end; end if;
  with e as materialized (select x.*, k.n cn, k.bad cb, k.days cd, q.n pn, q.bad pb, q.days pd from app.sim_events(p_tenant, rl, src, f, t) x, lateral app.sim_one(rl, cur, x.a, x.b, x.c, f, t, z) k, lateral app.sim_one(rl, pro, x.a, x.b, x.c, f, t, z) q),
    -- Causa: o parâmetro que, trocado sozinho, já muda o resultado do item. Nenhum sozinho: combinação.
    g as materialized (select e.*, coalesce((select array_agg(y.key order by y.key) from jsonb_each(pro) y, lateral app.sim_one(rl, cur || jsonb_build_object(y.key, y.value), e.a, e.b, e.c, f, t, z) w where y.value is distinct from cur->y.key and (w.n <> e.cn or w.days is distinct from e.cd)), array['combinacao']) why
      from e where e.cn <> e.pn or e.cd is distinct from e.pd)
  select jsonb_build_object('rule', rl, 'source', src, 'base', base, 'from', f, 'until', t, 'items', (select count(*) from e), 'cut', src = 'condominio' and base > (select count(*) from e),
    'current', jsonb_build_object('policy', cur, 'volume', (select coalesce(sum(cn), 0) from e), 'affected', (select count(*) from e where cn > 0), 'false_blocks', (select count(*) from e where cb)),
    'proposed', jsonb_build_object('policy', pro, 'volume', (select coalesce(sum(pn), 0) from e), 'affected', (select count(*) from e where pn > 0), 'false_blocks', (select count(*) from e where pb)),
    'changed', (select count(*) from g), 'fewer', (select count(*) from g where pn < cn), 'more', (select count(*) from g where pn > cn), 'new_false', (select count(*) from e where pb and not cb),
    'causes', (select coalesce(jsonb_agg(jsonb_build_object('cause', q.w, 'items', q.m) order by q.m desc, q.w), '[]'::jsonb) from (select w, count(*) m from g, unnest(g.why) w group by 1) q),
    'days', (select jsonb_agg(jsonb_build_object('day', dd::date, 'current', (select count(*) from e, unnest(e.cd) u where u = dd::date), 'proposed', (select count(*) from e, unnest(e.pd) u where u = dd::date)) order by dd) from generate_series((f at time zone z)::date, (t at time zone z)::date, interval '1 day') dd),
    'sample', (select coalesce(jsonb_agg(jsonb_build_object('ref', h.ref, 'at', h.a, 'ended_at', h.c, 'current', h.cn, 'proposed', h.pn, 'why', to_jsonb(h.why), 'false_block', h.pb) order by h.pb desc, abs(h.cn - h.pn) desc, h.a, h.ref), '[]'::jsonb) from (select * from g order by g.pb desc, abs(g.cn - g.pn) desc, g.a, g.ref limit 12) h)) into r;
  return r;
end $$;
insert into app.ops_areas values ('rule_simulator', 'rule_simulator', 'admin', '{}');
create function app.rule_simulator_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  return jsonb_build_object('read_only', true, 'policies', jsonb_build_object('reminder', app.sim_policy(p_tenant, 'reminder'), 'stay', app.sim_policy(p_tenant, 'stay'), 'alert', app.sim_policy(p_tenant, 'alert')),
    'result', case when jsonb_typeof(p_args->'preview') = 'object' then app.sim_run(p_tenant, p_args->'preview') end,
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'rule', x.rule, 'proposed', x.proposed, 'summary', x.summary, 'verdict', x.verdict, 'note', x.note, 'by', app.who(x.by_user), 'at', x.at) order by x.at desc), '[]'::jsonb) from (select * from public.e75_sim_reviews where tenant_id = p_tenant order by at desc limit 20) x));
end $$;
create function app.rule_simulator_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if p_action = 'review' then      -- guarda só a conferência, recalculada aqui; a regra ativa não muda
    r := app.sim_run(p_tenant, d);
    insert into public.e75_sim_reviews values (p_id, p_tenant, r->>'rule', r->'current'->'policy', r->'proposed'->'policy', jsonb_build_object('source', r->'source', 'items', r->'items', 'changed', r->'changed', 'current', r->'current'->'volume', 'proposed', r->'proposed'->'volume', 'new_false', r->'new_false'),
      app.ops_in(d, 'verdict', array['coerente', 'rever']), app.ops_s(d, 'note', case d->>'verdict' when 'rever' then 4 else 0 end, 300, 'Observação'), auth.uid(), app.now());
    return jsonb_build_object('id', p_id, 'state', 'conferida');
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- X2: consulta ao regimento. Sem índice guardado: documento vigente, versão atual e permissão são lidos em cada pergunta.
-- -----------------------------------------------------------------------------
create table public.e75_rule_texts (       -- texto de um arquivo, informado e conferido pela administração
  version_id uuid primary key references public.doc_versions(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, body text not null check (length(body) between 20 and 150000), origin text not null check (origin in ('digitado', 'ocr')),
  confidence int not null check (confidence between 0 and 100), by_user uuid references auth.users(id) on delete set null, at timestamptz not null
);
create index e75_rule_texts_tenant_idx on public.e75_rule_texts (tenant_id);
create table public.e75_rule_asks (        -- só o resultado, sem o texto da pergunta
  id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, user_id uuid references auth.users(id) on delete set null, outcome text not null check (outcome in ('respondida', 'sem_fonte', 'sem_texto', 'conflito')), version_id uuid, useful boolean, at timestamptz not null
);
create index e75_rule_asks_idx on public.e75_rule_asks (tenant_id, at desc);
create table public.e75_rule_doubts (
  id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, question text not null check (length(question) between 5 and 300), cause text not null check (cause in ('sem_fonte', 'sem_texto', 'conflito')), version_ids uuid[] not null default '{}',
  state text not null default 'aberta' check (state in ('aberta', 'respondida', 'retirada')), answer text check (length(answer) <= 1000), doc_id uuid, answered_by uuid references auth.users(id) on delete set null, answered_at timestamptz, created_at timestamptz not null
);
create unique index e75_rule_doubts_open_uq on public.e75_rule_doubts (tenant_id, user_id, md5(app.norm_text(question))) where state = 'aberta';
create index e75_rule_doubts_idx on public.e75_rule_doubts (tenant_id, created_at desc);

-- Radicais do dicionário português do PostgreSQL, sem palavras de ligação, com poucos sinônimos do dia a dia.
create function app.rules_words(p text) returns text[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(distinct case when x.w in ('ruid', 'som', 'silenci', 'music') then 'barulh' when x.w in ('cachorr', 'cao', 'cae', 'gat', 'pet', 'anim') then 'animal' when x.w = 'reform' then 'obra' when x.w in ('garag', 'estacion') then 'vag' when x.w in ('sala', 'event') then 'fest' when x.w in ('residu', 'descart', 'colet') then 'lix' when x.w = 'visitant' then 'visit' when x.w = 'aluguel' then 'alug' when x.w = 'comport' then 'cab' else x.w end), '{}')
    from (select regexp_replace(lexeme, '(.{2,})s$', '\1') w from unnest(to_tsvector('pg_catalog.portuguese', lower(coalesce(app.norm_text(p), ''))))) x
   where length(x.w) > 1 and x.w !~ '^[0-9]' and x.w not in ('pos', 'poss', 'pod', 'faz', 'qua', 'onde', 'ter', 'ha', 'nao', 'ate', 'condomini', 'morador', 'regr', 'regiment', 'regul', 'dev', 'precis', 'quer', 'sab', 'usar', 'uso', 'exist', 'predi', 'diz', 'sobr', 'art', 'artig', 'permit', 'proib', 'hor', 'horari', 'dia', 'quant', 'ser', 'so', 'apart', 'ca', 'unidad', 'numer', 'funcion', 'abre', 'abr', 'abert', 'fech', 'comec', 'termin', 'deix', 'coloc', 'jog', 'noit', 'manh', 'tard')
$$;
-- Divide o texto em artigos, cláusulas ou itens numerados (ou parágrafos, quando não há numeração). "Página N" em linha própria marca a página.
create function app.rules_sections(p text) returns table (ord int, label text, chapter text, page int, body text) language plpgsql immutable set search_path = '' as $$
declare l text; m text; o int := 0; cur text; lb text; ch text; pg int; ps int; brk boolean; cap text;
begin
  foreach l in array string_to_array(replace(p, E'\r', '') || E'\n\n', E'\n') || array['fim'] loop
    m := substring(l from '^\s*[\[=-]*\s*[Pp][áa]gina\s+(\d{1,4})\s*[\]=-]*\s*$'); if m is not null then pg := m::int; continue; end if;
    cap := (regexp_match(l, '^\s*((?:cap[íi]tulo|se[çc][ãa]o|t[íi]tulo)\s+\S+.*)$', 'i'))[1];
    m := (regexp_match(l, '^\s*(art(?:igo)?\.?\s*\d{1,4}\s*[º°o]?(?=[\s.,:–-]|$)|cl[áa]usula\s+\S+|\d{1,3}(?:\.\d{1,3})*\s*[.)](?=\s))', 'i'))[1];
    brk := cap is not null or m is not null or l = 'fim' or (btrim(l) = '' and lb is null);
    if brk then
      if btrim(coalesce(cur, ''), E' \n') <> '' then o := o + 1; ord := o; label := lb; chapter := ch; page := ps; body := btrim(cur, E' \n'); return next; end if;
      cur := null; lb := null; if cap is not null then ch := left(btrim(cap), 120); elsif m is not null then cur := l; lb := btrim(m); ps := pg; end if;
    else if cur is null then ps := pg; end if; cur := concat_ws(E'\n', cur, l); end if;
  end loop;
end $$;
-- Frases do trecho que tratam do assunto; nelas, horários, quantidades e proibição ou permissão.
create function app.rules_focus(p text, w text[]) returns text language sql stable set search_path = '' as $$ select coalesce(string_agg(s, ' '), '') from regexp_split_to_table(p, '(?<=[.;!?])\s+|\n') s where app.rules_words(s) && w $$;
create function app.rules_facts(p text) returns text[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(distinct f), '{}') from (select lpad(m[1], 2, '0') || ':' || coalesce(m[2], '00') f from regexp_matches(p, '\m(\d{1,2})\s*(?:h|:)\s*(\d{2})?(?!\d)', 'gi') m
    union all select m[1] || ' ' || left(lower(app.norm_text(m[2])), 4) from regexp_matches(p, '\m(\d{1,4})\s*(dias?|horas?|pessoas?|convidados?|animais|vagas?|minutos?|quilos?|reais)\M', 'gi') m) x
$$;
-- Só se compara o que é da mesma espécie: horário com horário, pessoas com pessoas. Um conjunto contido no outro não é conflito.
create function app.rules_clash(a text[], b text[]) returns boolean language sql immutable set search_path = '' as $$
  with x as (select v, case when v ~ ':' then 'h' else split_part(v, ' ', 2) end u from unnest(a) v), y as (select v, case when v ~ ':' then 'h' else split_part(v, ' ', 2) end u from unnest(b) v)
  select exists (select 1 from (select u, array_agg(v) s from x group by u) i join (select u, array_agg(v) s from y group by u) j using (u) where not (i.s <@ j.s or j.s <@ i.s))
$$;
create function app.rules_stance(p text) returns text language sql immutable set search_path = '' as $$ select case when app.norm_text(p) ~ '(PROIBID|VEDAD|NAO E PERMITID|NAO SAO PERMITID|NAO PODE)' then 'nao' when app.norm_text(p) ~ '(PERMITID|AUTORIZAD|LIBERAD|PODE)' then 'sim' end $$;
-- Pedaço literal do documento, a partir da frase que mais trata do assunto.
create function app.rules_excerpt(p text, w text[]) returns jsonb language plpgsql stable set search_path = '' as $$
declare s text; i int := 1; x text;
begin
  if length(p) <= 700 then return jsonb_build_object('text', p, 'cut', false); end if;
  select q into s from regexp_split_to_table(p, '(?<=[.;!?])\s+|\n') with ordinality z(q, o) where app.rules_words(q) && w order by (select count(*) from unnest(app.rules_words(q)) k where k = any (w)) desc, o limit 1;
  if s is not null then i := greatest(1, strpos(p, s)); end if; x := substr(p, i, 700); if length(p) >= i + 700 then x := regexp_replace(x, '\s+\S*$', ''); end if;
  return jsonb_build_object('text', x, 'cut', true);
end $$;
create function app.rules_docs(p_tenant uuid) returns table (doc_id uuid, title text, kind text, version_id uuid, number int, published_at timestamptz, body text, extra text, confidence int, files boolean) language sql stable security definer set search_path = '' as $$
  select d.id, d.title, d.kind, v.id, v.number, v.published_at, v.body, x.body, x.confidence, exists (select 1 from public.ops_files f where f.tenant_id = p_tenant and f.ref_type = 'document' and f.ref_id = v.id and f.revoked_at is null)
    from public.docs d join lateral (select * from public.doc_versions y where y.doc_id = d.id order by y.number desc limit 1) v on true left join public.e75_rule_texts x on x.version_id = v.id
   where d.tenant_id = p_tenant and d.state = 'publicado' and (d.valid_until is null or d.valid_until > app.now()) and app.doc_visible(d) and app.module_enabled(p_tenant, 'documents') order by v.published_at desc limit 200
$$;
-- Peso de cada palavra pela raridade nos documentos da pessoa. Abaixo de metade do assunto coberto, não há resposta.
create function app.rules_search(p_tenant uuid, p_q text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare q text[] := app.rules_words(p_q); hits jsonb; b jsonb; o jsonb; src jsonb := '[]'::jsonb; other jsonb; nt jsonb; fa text[]; fb text[]; pick jsonb;
begin
  if cardinality(q) = 0 then return jsonb_build_object('state', 'sem_fonte', 'sources', '[]'::jsonb); end if;
  with docs as materialized (select * from app.rules_docs(p_tenant)),
    secs as materialized (select d.doc_id, d.title, d.kind, d.version_id, d.number, d.published_at, s.ord, s.label, s.chapter, s.page, s.body, x.ok, app.rules_words(s.body) w, app.rules_words(concat_ws(' ', d.title, s.chapter)) tw
      from docs d, lateral (select d.body t, true ok where d.body is not null union all select d.extra, d.confidence >= 85 where d.extra is not null) x, lateral app.rules_sections(x.t) s),
    idf as materialized (select k, ln(1 + (select count(*) from secs)::numeric / greatest(count(s.ord), 1)) v from unnest(q) k left join secs s on k = any (s.w) or k = any (s.tw) group by k),
    -- A palavra que mais distingue a pergunta precisa estar no trecho: cobrir só o assunto geral ("salão", "piscina") não responde preço, aluguel ou wifi.
    ranked as (select s.*, not exists (select 1 from idf i where not (i.k = any (s.w) or i.k = any (s.tw)) and i.v >= (select max(j.v) from idf j where j.k = any (s.w) or j.k = any (s.tw))) core, (select sum(case when i.k = any (s.w) then i.v when i.k = any (s.tw) then 0.6 * i.v else 0 end) / nullif(sum(i.v), 0) from idf i) score, array(select k from unnest(q) k where k = any (s.w) order by k) hit from secs s)
  select coalesce(jsonb_agg((to_jsonb(r) - 'w' - 'tw' - 'core') order by r.score desc, r.ok desc, r.published_at desc, r.ord), '[]'::jsonb) into hits from (select * from ranked where score >= 0.5 and core and cardinality(hit) > 0 order by score desc, ok desc, published_at desc, ord limit 8) r;
  select coalesce(jsonb_agg(jsonb_build_object('doc_id', x.doc_id, 'title', x.title)), '[]'::jsonb) into nt from (select * from app.rules_docs(p_tenant) y where y.body is null and (y.extra is null or y.confidence < 85) and y.files limit 5) x;
  b := hits->0;
  if b is null then return jsonb_build_object('state', case when jsonb_array_length(nt) > 0 then 'sem_texto' else 'sem_fonte' end, 'open', nt, 'sources', src); end if;
  if not (b->>'ok')::boolean then return jsonb_build_object('state', 'sem_texto', 'open', jsonb_build_array(jsonb_build_object('doc_id', b->'doc_id', 'title', b->'title')), 'sources', src); end if;
  fa := app.rules_facts(app.rules_focus(b->>'body', q));
  for o in select e from jsonb_array_elements(hits) with ordinality z(e, i) where i > 1 and (e->>'ok')::boolean and (e->>'score')::numeric >= 0.85 * (b->>'score')::numeric and e->'hit' @> (b->'hit') order by i loop
    fb := app.rules_facts(app.rules_focus(o->>'body', q));
    if app.rules_clash(fa, fb) or app.rules_stance(app.rules_focus(b->>'body', q)) <> app.rules_stance(app.rules_focus(o->>'body', q)) then other := o; exit; end if;
  end loop;
  if other is not null then pick := jsonb_build_array(b, other); else select jsonb_agg(e order by i) into pick from jsonb_array_elements(hits) with ordinality z(e, i) where (e->>'ok')::boolean and i <= 3; end if;
  for o in select e from jsonb_array_elements(pick) e loop
    src := src || jsonb_build_object('doc_id', o->'doc_id', 'title', o->'title', 'kind', o->'kind', 'version', o->'number', 'version_id', o->'version_id', 'published_at', o->'published_at', 'section', concat_ws(' · ', o->>'chapter', coalesce(o->>'label', 'Trecho ' || (o->>'ord'))), 'page', o->'page',
      'excerpt', app.rules_excerpt(o->>'body', q)->'text', 'cut', app.rules_excerpt(o->>'body', q)->'cut', 'files', app.ops_file_list(p_tenant, 'document', (o->>'version_id')::uuid, false));
  end loop;
  return jsonb_build_object('state', case when other is not null then 'conflito' else 'respondida' end, 'sources', src);
end $$;
insert into app.ops_areas values ('rules_assistant', 'rules_assistant', 'member', array['withdraw']);
create function app.rules_assistant_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare mgr boolean := app.has_perm(p_tenant, 'settings');
begin
  return jsonb_build_object('can_manage', mgr, 'documents', app.module_enabled(p_tenant, 'documents'), 'ai', jsonb_build_object('enabled', false),
    'docs', (select coalesce(jsonb_agg(jsonb_build_object('id', x.doc_id, 'title', x.title, 'kind', x.kind, 'version', x.number, 'published_at', x.published_at, 'state', case when x.body is not null or x.confidence >= 85 then 'pesquisavel' when x.extra is not null then 'texto_incerto' else 'sem_texto' end, 'confidence', case when mgr then x.confidence end)), '[]'::jsonb) from app.rules_docs(p_tenant) x),
    'doubts', (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'question', y.question, 'cause', y.cause, 'state', y.state, 'answer', y.answer, 'at', y.created_at, 'answered_at', y.answered_at, 'by', case when mgr then app.who(y.user_id) end, 'answered_by', app.who(y.answered_by), 'mine', y.user_id = auth.uid(), 'doc', (select z.title from app.rules_docs(p_tenant) z where z.doc_id = y.doc_id)) order by y.state <> 'aberta', y.created_at desc), '[]'::jsonb)
      from (select * from public.e75_rule_doubts where tenant_id = p_tenant and (mgr or user_id = auth.uid()) order by created_at desc limit 60) y),
    'metrics', case when mgr then (select jsonb_build_object('asks', count(*), 'answered', count(*) filter (where outcome = 'respondida'), 'abstained', count(*) filter (where outcome <> 'respondida'), 'right', count(*) filter (where useful), 'wrong', count(*) filter (where not useful)) from public.e75_rule_asks where tenant_id = p_tenant and at > app.now() - interval '90 days') end);
end $$;
create function app.rules_assistant_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare mgr boolean := app.has_perm(p_tenant, 'settings'); q text; r jsonb; x public.e75_rule_doubts; v uuid; u record;
begin
  if p_action = 'ask' then
    if not app.module_enabled(p_tenant, 'documents') then perform app.ops_fail('A consulta usa os documentos publicados, e o módulo Documentos está desligado.'); end if;
    if (select count(*) from public.e75_rule_asks where tenant_id = p_tenant and user_id = auth.uid() and at > app.now() - interval '1 minute') >= 10 then perform app.ops_fail('Muitas perguntas seguidas. Aguarde um minuto.'); end if;
    q := app.ops_s(d, 'question', 5, 300, 'Pergunta'); r := app.rules_search(p_tenant, q);
    insert into public.e75_rule_asks (id, tenant_id, user_id, outcome, version_id, at) values (p_id, p_tenant, auth.uid(), r->>'state', (r->'sources'->0->>'version_id')::uuid, app.now());
    if r->>'state' <> 'respondida' and not mgr then
      if (select count(*) from public.e75_rule_doubts where tenant_id = p_tenant and user_id = auth.uid() and state = 'aberta' and md5(app.norm_text(question)) <> md5(app.norm_text(q))) >= 5
        or (select count(*) from public.e75_rule_doubts where tenant_id = p_tenant and user_id = auth.uid() and created_at > app.now() - interval '1 hour') >= 8 then r := r || '{"doubt":"limite"}'::jsonb;
      else
        insert into public.e75_rule_doubts (id, tenant_id, user_id, question, cause, version_ids, created_at) values (p_id, p_tenant, auth.uid(), q, r->>'state', (select coalesce(array_agg((s->>'version_id')::uuid), '{}') from jsonb_array_elements(r->'sources') s), app.now())
          on conflict (tenant_id, user_id, md5(app.norm_text(question))) where state = 'aberta' do nothing returning * into x;
        r := r || jsonb_build_object('doubt', case when x.id is null then 'ja_aberta' else 'aberta' end);
        if x.id is not null then for u in select user_id from public.tenant_memberships where tenant_id = p_tenant and role = 'admin' and status = 'active' loop perform app.ops_notify(p_tenant, u.user_id, 'Dúvida para responder', 'Uma pergunta sobre os documentos do condomínio ficou sem fonte e aguarda sua resposta.'); end loop; end if;
      end if;
    end if;
    -- O trecho vai só em "secret": o despachante não o guarda para repetição, e quem perdeu o acesso não o recebe de volta.
    return jsonb_build_object('id', p_id, 'state', r->>'state', 'doubt', r->>'doubt', 'secret', r);
  elsif p_action = 'rate' then
    update public.e75_rule_asks set useful = app.ops_yes(d, 'ok') where tenant_id = p_tenant and id = app.ops_id(d, 'id') and user_id = auth.uid() returning id into v; if v is null then perform app.ops_fail('Consulta não encontrada.'); end if; return jsonb_build_object('id', v, 'state', 'avaliada');
  elsif p_action = 'text_save' then
    perform app.require(mgr, 'Ação da administração.'); select z.version_id into v from app.rules_docs(p_tenant) z where z.doc_id = app.ops_id(d, 'id'); if v is null then raise exception 'Documento não encontrado.' using errcode = 'P0002'; end if;
    insert into public.e75_rule_texts values (v, p_tenant, app.ops_s(d, 'body', 20, 150000, 'Texto'), app.ops_in(d, 'origin', array['digitado', 'ocr'], 'digitado'), case when d->>'origin' = 'ocr' then app.ops_n(d, 'confidence', 0, 100)::int else 100 end, auth.uid(), app.now())
      on conflict (version_id) do update set body = excluded.body, origin = excluded.origin, confidence = excluded.confidence, by_user = excluded.by_user, at = excluded.at; return jsonb_build_object('id', app.ops_id(d, 'id'), 'state', 'salvo');
  end if;
  select * into x from public.e75_rule_doubts where tenant_id = p_tenant and id = app.ops_id(d, 'id') and (mgr or user_id = auth.uid()) for update; if not found then raise exception 'Dúvida não encontrada.' using errcode = 'P0002'; end if; if x.state <> 'aberta' then perform app.ops_fail('Dúvida já encerrada.'); end if;
  if p_action = 'answer' then
    perform app.require(mgr, 'Somente a administração responde.'); v := app.ops_id(d, 'doc_id'); if v is not null and not exists (select 1 from app.rules_docs(p_tenant) z where z.doc_id = v) then perform app.ops_fail('Documento não encontrado.'); end if;
    update public.e75_rule_doubts set state = 'respondida', answer = app.ops_s(d, 'answer', 4, 1000, 'Resposta'), doc_id = v, answered_by = auth.uid(), answered_at = app.now() where id = x.id; perform app.ops_notify(p_tenant, x.user_id, 'Dúvida respondida', 'A administração respondeu sua pergunta sobre os documentos.'); return jsonb_build_object('id', x.id, 'state', 'respondida');
  elsif p_action = 'withdraw' then update public.e75_rule_doubts set state = 'retirada' where id = x.id; return jsonb_build_object('id', x.id, 'state', 'retirada'); end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- X5: medidores técnicos (bomba, prumada, área comum). Separados do consumo por unidade do financeiro. Só leitura e chamado.
-- -----------------------------------------------------------------------------
create table public.e75_meters (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 80), kind text not null check (kind in ('agua', 'gas', 'energia')), measure text not null check (measure in ('m3', 'L', 'kWh')), mode text not null check (mode in ('acumulado', 'periodo')),
  asset_id uuid, interval_minutes int not null default 60 check (interval_minutes between 5 and 1440), silent_minutes int not null default 1440 check (silent_minutes between 15 and 44640), max_per_hour numeric check (max_per_hour > 0), min_delta numeric not null default 0.1 check (min_delta >= 0), persist int not null default 3 check (persist between 2 and 24),
  calibrated_until date, active boolean not null default true, created_at timestamptz not null default now(), unique (tenant_id, id), foreign key (tenant_id, asset_id) references public.assets (tenant_id, id) on delete set null (asset_id)
);
create unique index e75_meters_name_uq on public.e75_meters (tenant_id, app.norm_text(name)) where active;
create table public.e75_meter_reads (
  meter_id uuid not null, at timestamptz not null, tenant_id uuid not null, value numeric(16,3) not null check (value >= 0), seq bigint, rate numeric, quality text not null default 'ok' check (quality in ('ok', 'inicio', 'reinicio', 'lacuna', 'fora_da_faixa', 'sem_calibracao')), slot smallint,
  base_n int, base_med numeric, base_band numeric, dev smallint check (dev in (-1, 0, 1)), import_id uuid not null, primary key (meter_id, at), foreign key (tenant_id, meter_id) references public.e75_meters (tenant_id, id) on delete cascade
);
create index e75_meter_reads_slot_idx on public.e75_meter_reads (meter_id, slot, at);
create index e75_meter_reads_tenant_idx on public.e75_meter_reads (tenant_id);
create table public.e75_meter_imports (id uuid primary key, tenant_id uuid not null, meter_id uuid not null, counts jsonb not null, by_user uuid references auth.users(id) on delete set null, at timestamptz not null, foreign key (tenant_id, meter_id) references public.e75_meters (tenant_id, id) on delete cascade);
create index e75_meter_imports_idx on public.e75_meter_imports (tenant_id, at desc);
create table public.e75_meter_cases (      -- um desvio por medidor até alguém inspecionar; o chamado é o da Manutenção
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, meter_id uuid not null, order_id uuid, direction smallint not null check (direction in (-1, 1)), first_at timestamptz not null, last_at timestamptz not null, episodes int not null default 1, evidence jsonb not null, state text not null default 'aberto' check (state in ('aberto', 'normalizado', 'encerrado')),
  opened_at timestamptz not null, normalized_at timestamptz, result text check (result in ('perda_confirmada', 'alarme_falso', 'sem_causa')), note text check (length(note) <= 500), inspected_by uuid references auth.users(id) on delete set null, inspected_at timestamptz,
  foreign key (tenant_id, meter_id) references public.e75_meters (tenant_id, id) on delete cascade, foreign key (tenant_id, order_id) references public.work_orders (tenant_id, id) on delete set null (order_id)
);
create unique index e75_meter_cases_open_uq on public.e75_meter_cases (meter_id) where state <> 'encerrado';
create index e75_meter_cases_idx on public.e75_meter_cases (tenant_id, opened_at desc);

-- Consumo por hora a partir de cada leitura. Contador que recomeça, lacuna e valor impossível ficam sem consumo: nunca viram zero.
create function app.meter_recalc(p_meter uuid, p_from timestamptz) returns void language plpgsql security definer set search_path = '' as $$
declare m public.e75_meters; z text; r record; md numeric; ma numeric; n int; bd numeric;
begin
  select * into m from public.e75_meters where id = p_meter; select timezone into z from public.tenants where id = m.tenant_id;
  update public.e75_meter_reads x set slot = c.sl, quality = c.q, rate = case when c.q in ('ok', 'sem_calibracao') then c.rt end, dev = null, base_n = null, base_med = null, base_band = null
    from (select y.at, (extract(dow from y.at at time zone z) * 24 + extract(hour from y.at at time zone z))::smallint sl, y.rt, case when y.pa is null and m.mode = 'acumulado' then 'inicio' when m.mode = 'acumulado' and y.value < y.pv then 'reinicio' when m.mode = 'acumulado' and (y.gap > m.interval_minutes * 1.5 or y.seq > y.ps + 1) then 'lacuna'
          when y.rt > m.max_per_hour then 'fora_da_faixa' when m.calibrated_until is null or m.calibrated_until < (y.at at time zone z)::date then 'sem_calibracao' else 'ok' end q
        from (select w.*, extract(epoch from w.at - w.pa) / 60 gap, case m.mode when 'periodo' then w.value * 60 / m.interval_minutes else (w.value - w.pv) * 3600 / nullif(extract(epoch from w.at - w.pa), 0) end rt
          from (select v.at, v.value, v.seq, lag(v.value) over o pv, lag(v.at) over o pa, lag(v.seq) over o ps from public.e75_meter_reads v where v.meter_id = p_meter and v.at >= coalesce((select max(k.at) from public.e75_meter_reads k where k.meter_id = p_meter and k.at < p_from), p_from) window o as (order by v.at)) w) y) c
   where x.meter_id = p_meter and x.at = c.at and x.at >= p_from;
  -- Comparação com o mesmo dia da semana e hora nas seis semanas anteriores, por mediana e desvio absoluto. Desvio já marcado não vira referência.
  for r in select x.at, x.slot, x.rate from public.e75_meter_reads x where x.meter_id = p_meter and x.at >= p_from and x.rate is not null and x.quality = 'ok' order by x.at loop
    select count(*), percentile_cont(0.5) within group (order by p.rate) into n, md from public.e75_meter_reads p where p.meter_id = p_meter and p.slot = r.slot and p.at < r.at - interval '20 hours' and p.at >= r.at - interval '43 days' and p.quality = 'ok' and p.rate is not null and coalesce(p.dev, 0) = 0;
    if n >= 3 then
      select percentile_cont(0.5) within group (order by abs(p.rate - md)) into ma from public.e75_meter_reads p where p.meter_id = p_meter and p.slot = r.slot and p.at < r.at - interval '20 hours' and p.at >= r.at - interval '43 days' and p.quality = 'ok' and p.rate is not null and coalesce(p.dev, 0) = 0;
      bd := greatest(4 * 1.4826 * ma, 0.25 * md, m.min_delta); update public.e75_meter_reads x set base_n = n, base_med = round(md, 3), base_band = round(bd, 3), dev = case when r.rate > md + bd then 1 when r.rate < md - bd then -1 else 0 end where x.meter_id = p_meter and x.at = r.at;
    else update public.e75_meter_reads x set base_n = n where x.meter_id = p_meter and x.at = r.at; end if;
  end loop;
end $$;
create function app.meter_points(p_meter uuid, p_from timestamptz, p_until timestamptz, p_max int) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', x.at, 'v', x.value, 'r', round(x.rate, 3), 'm', x.base_med, 'b', x.base_band, 'd', x.dev, 'q', x.quality) order by x.at), '[]'::jsonb) from (select * from public.e75_meter_reads where meter_id = p_meter and at > p_from and at <= p_until order by at desc limit p_max) x
$$;
-- Só um desvio que persiste nas últimas leituras comparáveis abre chamado. Pico isolado não abre; normalização não fecha o chamado, quem fecha é uma pessoa.
create function app.meter_evaluate(p_meter uuid) returns text language plpgsql security definer set search_path = '' as $$
declare m public.e75_meters; c public.e75_meter_cases; k record; w public.work_orders; o uuid; txt text; u text;
begin
  select * into m from public.e75_meters where id = p_meter for update; u := case m.measure when 'm3' then 'm³' else m.measure end;
  select count(*) n, min(q.at) a, max(q.at) b, min(q.dev) lo, max(q.dev) hi, (percentile_cont(0.5) within group (order by q.rate))::numeric rt, (percentile_cont(0.5) within group (order by q.base_med))::numeric md into k
    from (select * from public.e75_meter_reads r where r.meter_id = m.id and r.dev is not null order by r.at desc limit m.persist) q where q.at > (select max(at) from public.e75_meter_reads where meter_id = m.id) - make_interval(mins => m.interval_minutes * m.persist * 3);
  select * into c from public.e75_meter_cases where meter_id = m.id and state <> 'encerrado' for update; if c.order_id is not null then select * into w from public.work_orders where id = c.order_id; end if;
  if k.n < m.persist then return 'sem_base'; end if;
  if k.lo = 0 and k.hi = 0 then
    if c.state = 'aberto' then update public.e75_meter_cases set state = 'normalizado', normalized_at = app.now(), last_at = k.b where id = c.id; perform app.ops_notify(m.tenant_id, (app.on_duty(m.tenant_id))[1], 'Consumo normalizado', 'Um medidor voltou ao padrão. Confira o chamado antes de encerrar.'); return 'normalizado'; end if;
    return 'normal';
  end if;
  if k.lo <> k.hi then return 'isolado'; end if;
  txt := format('%s leituras seguidas %s do padrão em %s. Mediana de %s %s por hora, contra %s no mesmo dia da semana e hora. Sugestão: inspecionar o local e o medidor. Nenhum equipamento foi desligado. O gráfico está em Desvio de consumo.', m.persist, case k.hi when 1 then 'acima' else 'abaixo' end, m.name, replace(round(k.rt, 2)::text, '.', ','), u, replace(round(k.md, 2)::text, '.', ','));
  if c.id is not null and c.state = 'aberto' and (w.id is null or w.state not in ('concluida', 'cancelada') or k.a <= w.closed_at) then update public.e75_meter_cases set last_at = k.b, evidence = app.meter_points(m.id, k.b - interval '14 days', k.b, 72) where id = c.id; return 'desvio'; end if;
  o := app.work_failure(m.tenant_id, 'meter:' || m.id, 'Consumo fora do padrão: ' || m.name, m.asset_id);      -- mesma chave: com chamado aberto, só soma a ocorrência
  if o is not null then update public.work_orders set detail = txt where id = o and origin = 'falha'; else perform app.ops_raise(m.tenant_id, 'meter.deviation', 'atencao', 'Consumo fora do padrão: ' || m.name, 'meter', m.id, 'meter-dev:' || m.id, interval '4 hours'); end if;
  if c.id is null then insert into public.e75_meter_cases (tenant_id, meter_id, order_id, direction, first_at, last_at, evidence, opened_at) values (m.tenant_id, m.id, o, k.hi, k.a, k.b, app.meter_points(m.id, k.b - interval '14 days', k.b, 72), app.now());
  else update public.e75_meter_cases set state = 'aberto', episodes = episodes + 1, order_id = o, direction = k.hi, last_at = k.b, normalized_at = null, evidence = app.meter_points(m.id, k.b - interval '14 days', k.b, 72) where id = c.id; end if;
  return 'desvio';
end $$;
create function app.meter_case_json(c public.e75_meter_cases) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'meter_id', c.meter_id, 'meter', m.name, 'measure', m.measure, 'direction', c.direction, 'first_at', c.first_at, 'last_at', c.last_at, 'opened_at', c.opened_at, 'normalized_at', c.normalized_at, 'episodes', c.episodes, 'state', c.state, 'result', c.result, 'note', c.note, 'inspected_at', c.inspected_at, 'inspected_by', app.who(c.inspected_by),
    'order_id', c.order_id, 'order_state', (select w.state from public.work_orders w where w.id = c.order_id), 'detail', (select w.detail from public.work_orders w where w.id = c.order_id), 'evidence', c.evidence) from public.e75_meters m where m.id = c.meter_id
$$;
insert into app.ops_areas values ('consumption_watch', 'consumption_watch', 'staff', array['inspect', 'meter_stop']);
create function app.consumption_watch_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare n timestamptz := app.now(); o uuid := app.ops_id(p_args, 'ref'); dd int := app.ops_n(p_args, 'days', 1, 21, 4)::int;
begin
  if o is not null then return jsonb_build_object('case', (select app.meter_case_json(c) from public.e75_meter_cases c where c.tenant_id = p_tenant and c.order_id = o order by c.opened_at desc limit 1)); end if;
  return jsonb_build_object('can_manage', app.has_perm(p_tenant, 'settings'), 'maintenance', app.module_enabled(p_tenant, 'maintenance'), 'telemetry', 'nao_configurada',
    'assets', case when app.module_enabled(p_tenant, 'maintenance') then (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.assets where tenant_id = p_tenant and active) else '[]'::jsonb end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'kind', m.kind, 'measure', m.measure, 'mode', m.mode, 'asset_id', m.asset_id, 'asset', (select name from public.assets where id = m.asset_id), 'interval_minutes', m.interval_minutes, 'silent_minutes', m.silent_minutes, 'max_per_hour', m.max_per_hour, 'min_delta', m.min_delta, 'persist', m.persist, 'calibrated_until', m.calibrated_until,
          'last_at', l.at, 'last_value', l.value, 'last_quality', l.quality, 'base_n', l.base_n, 'case_state', c.state,
          'state', case when l.at is null then 'sem_leitura' when l.at < n - make_interval(mins => m.silent_minutes) then 'mudo' when c.state = 'aberto' then 'desvio' when m.calibrated_until is null or m.calibrated_until < (n at time zone 'UTC')::date then 'sem_calibracao' when l.dev <> 0 then 'pico' when not exists (select 1 from public.e75_meter_reads b where b.meter_id = m.id and b.dev is not null and b.at > l.at - interval '7 days') then 'sem_base' else 'normal' end,
          'points', app.meter_points(m.id, coalesce(l.at, n) - make_interval(days => dd), coalesce(l.at, n), 500)) order by m.name), '[]'::jsonb)
      from (select * from public.e75_meters where tenant_id = p_tenant and active order by name limit 40) m left join lateral (select * from public.e75_meter_reads r where r.meter_id = m.id order by r.at desc limit 1) l on true left join public.e75_meter_cases c on c.meter_id = m.id and c.state <> 'encerrado'),
    'cases', (select coalesce(jsonb_agg(app.meter_case_json(c) order by c.state = 'encerrado', c.opened_at desc), '[]'::jsonb) from (select * from public.e75_meter_cases where tenant_id = p_tenant order by opened_at desc limit 30) c),
    'imports', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'meter', (select name from public.e75_meters where id = i.meter_id), 'counts', i.counts, 'by', app.who(i.by_user), 'at', i.at) order by i.at desc), '[]'::jsonb) from (select * from public.e75_meter_imports where tenant_id = p_tenant order by at desc limit 20) i),
    'metrics', (select jsonb_build_object('cases', count(*), 'false_alarms', count(*) filter (where result = 'alarme_falso'), 'losses', count(*) filter (where result = 'perda_confirmada'), 'hours_to_inspect', round((percentile_cont(0.5) within group (order by extract(epoch from inspected_at - opened_at) / 3600))::numeric, 1)) from public.e75_meter_cases where tenant_id = p_tenant and opened_at > n - interval '180 days'));
end $$;
create function app.consumption_watch_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare m public.e75_meters; c public.e75_meter_cases; i uuid; r record; k text; out_ jsonb := '[]'::jsonb; n int := 0; a timestamptz; v numeric; sq bigint; pv record; nx record; lo timestamptz; cn jsonb; s text; a_id uuid;
begin
  if p_action = 'meter_save' then
    perform app.require(app.has_perm(p_tenant, 'settings'), 'Ação da administração.'); i := coalesce(app.ops_id(d, 'id'), p_id); a_id := app.ops_id(d, 'asset_id'); if a_id is not null and not exists (select 1 from public.assets where tenant_id = p_tenant and id = a_id) then perform app.ops_fail('Equipamento não encontrado.'); end if;
    k := app.ops_in(d, 'measure', array['m3', 'L', 'kWh']); s := app.ops_in(d, 'kind', array['agua', 'gas', 'energia']); if (s = 'energia') <> (k = 'kWh') then perform app.ops_fail('A unidade não combina com o tipo do medidor.'); end if;
    select * into m from public.e75_meters where tenant_id = p_tenant and id = i for update; if m.id is not null and (m.measure <> k or m.mode <> app.ops_in(d, 'mode', array['acumulado', 'periodo'], 'acumulado')) and exists (select 1 from public.e75_meter_reads where meter_id = m.id) then perform app.ops_fail('Com leituras guardadas, a unidade e o tipo de contagem não mudam. Cadastre outro medidor.'); end if;
    insert into public.e75_meters as x (id, tenant_id, name, kind, measure, mode, asset_id, interval_minutes, silent_minutes, max_per_hour, min_delta, persist, calibrated_until, created_at)
    values (i, p_tenant, app.ops_s(d, 'name', 2, 80, 'Nome'), s, k, app.ops_in(d, 'mode', array['acumulado', 'periodo'], 'acumulado'), a_id, app.ops_n(d, 'interval_minutes', 5, 1440, 60)::int, app.ops_n(d, 'silent_minutes', 15, 44640, 1440)::int, nullif(app.ops_n(d, 'max_per_hour', 0, 1e9, 0), 0), app.ops_n(d, 'min_delta', 0, 1e6, 0.1), app.ops_n(d, 'persist', 2, 24, 3)::int, app.ops_day(d, 'calibrated_until'), app.now())
    on conflict (id) do update set name = excluded.name, kind = excluded.kind, measure = excluded.measure, mode = excluded.mode, asset_id = excluded.asset_id, interval_minutes = excluded.interval_minutes, silent_minutes = excluded.silent_minutes, max_per_hour = excluded.max_per_hour, min_delta = excluded.min_delta, persist = excluded.persist, calibrated_until = excluded.calibrated_until where x.tenant_id = p_tenant returning id into i;
    if i is null then perform app.ops_fail('Medidor não encontrado.'); end if; if m.id is not null then select min(at) into lo from public.e75_meter_reads where meter_id = i and at > app.now() - interval '60 days'; if lo is not null then perform app.meter_recalc(i, lo); perform app.meter_evaluate(i); end if; end if;
    return jsonb_build_object('id', i, 'state', 'ativo');
  elsif p_action = 'meter_stop' then
    perform app.require(app.has_perm(p_tenant, 'settings'), 'Ação da administração.'); update public.e75_meters set active = false where tenant_id = p_tenant and id = app.ops_id(d, 'id') and active returning id into i; if i is null then perform app.ops_fail('Medidor não encontrado.'); end if; perform app.ops_clear(p_tenant, 'meter:' || i, 'Medidor retirado'); return jsonb_build_object('id', i, 'state', 'parado');
  elsif p_action = 'import' then
    select * into m from public.e75_meters where tenant_id = p_tenant and id = app.ops_id(d, 'meter_id') and active for update; if not found then perform app.ops_fail('Escolha o medidor.'); end if;
    if jsonb_typeof(d->'rows') is distinct from 'array' or jsonb_array_length(d->'rows') not between 1 and 1500 then raise exception 'Envie de 1 a 1.500 linhas por vez.' using errcode = '22023'; end if;
    for r in select e, o, case when e->>'at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$' then e->>'at' end ts from jsonb_array_elements(d->'rows') with ordinality z(e, o) order by 3 nulls last, 2 loop
      n := n + 1; k := null; a := null; v := null; sq := null;
      begin a := r.ts::timestamptz; exception when others then a := null; end;
      if a is null then k := 'horario_invalido'; elsif a > app.now() + interval '5 minutes' then k := 'horario_futuro';
      elsif nullif(btrim(coalesce(r.e->>'value', '')), '') is null then k := 'sem_sinal';      -- campo vazio é falha de comunicação, nunca zero
      elsif r.e->>'value' !~ '^\d{1,12}([.]\d{1,6})?$' then k := 'valor_invalido'; elsif coalesce(r.e->>'unit', '') <> m.measure then k := 'unidade_incorreta'; elsif r.e->>'seq' is not null and r.e->>'seq' !~ '^\d{1,15}$' then k := 'sequencia_invalida'; end if;
      if k is null then
        v := (r.e->>'value')::numeric; sq := (r.e->>'seq')::bigint;
        select x.value, x.seq into pv from public.e75_meter_reads x where x.meter_id = m.id and x.at = a;
        if found then k := case when pv.value = round(v, 3) then 'duplicada' else 'divergente' end;
        else
          select x.value, x.seq into pv from public.e75_meter_reads x where x.meter_id = m.id and x.at < a order by x.at desc limit 1; select x.value, x.seq into nx from public.e75_meter_reads x where x.meter_id = m.id and x.at > a order by x.at limit 1;
          if sq is not null and sq = pv.seq then k := 'sequencia_repetida'; elsif sq is not null and ((sq < pv.seq and not (m.mode = 'acumulado' and v < pv.value)) or (sq >= nx.seq and not (m.mode = 'acumulado' and nx.value < v))) then k := 'sequencia_invertida';
          else insert into public.e75_meter_reads (meter_id, at, tenant_id, value, seq, import_id) values (m.id, a, p_tenant, v, sq, p_id); k := 'nova'; lo := least(lo, a); end if;
        end if;
      end if;
      if k <> 'nova' then out_ := out_ || jsonb_build_object('line', r.o, 'result', k); end if; cn := jsonb_set(coalesce(cn, '{}'::jsonb), array[k], to_jsonb(coalesce((cn->>k)::int, 0) + 1));
    end loop;
    insert into public.e75_meter_imports values (p_id, p_tenant, m.id, cn, auth.uid(), app.now());
    if lo is not null then perform app.meter_recalc(m.id, lo); s := app.meter_evaluate(m.id); if exists (select 1 from public.e75_meter_reads where meter_id = m.id and at > app.now() - make_interval(mins => m.silent_minutes)) then perform app.ops_clear(p_tenant, 'meter:' || m.id, 'Leituras voltaram'); end if; end if;
    return jsonb_build_object('id', p_id, 'state', coalesce(s, 'sem_novidade'), 'open', exists (select 1 from public.e75_meter_cases where meter_id = m.id and state = 'aberto'), 'counts', cn, 'lines', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(out_) with ordinality z(e, o) order by o limit 100) q),
      'flags', (select coalesce(jsonb_object_agg(q.quality, q.c), '{}'::jsonb) from (select quality, count(*) c from public.e75_meter_reads where meter_id = m.id and import_id = p_id and quality <> 'ok' group by 1) q));
  elsif p_action = 'inspect' then
    select * into c from public.e75_meter_cases where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state <> 'encerrado' for update; if not found then perform app.ops_fail('Desvio não encontrado ou já encerrado.'); end if;
    k := app.ops_in(d, 'result', array['perda_confirmada', 'alarme_falso', 'sem_causa']); update public.e75_meter_cases set state = 'encerrado', result = k, note = app.ops_s(d, 'note', 4, 500, 'O que foi visto'), inspected_by = auth.uid(), inspected_at = app.now() where id = c.id; perform app.ops_clear(p_tenant, 'meter-dev:' || c.meter_id, 'Inspecionado');
    if k = 'alarme_falso' then update public.e75_meter_reads set dev = 0 where meter_id = c.meter_id and at >= c.first_at and dev is not null; end if;      -- consumo legítimo passa a valer como referência
    return jsonb_build_object('id', c.id, 'state', 'encerrado');
  end if;
  return null;
end $$;
create function app.tick_meters() returns int language plpgsql security definer set search_path = '' as $$
declare m record; n int := 0;
begin
  for m in select x.id, x.tenant_id, x.name from public.e75_meters x where x.active and (select max(r.at) from public.e75_meter_reads r where r.meter_id = x.id) < app.now() - make_interval(mins => x.silent_minutes) and not exists (select 1 from public.ops_alerts z where z.tenant_id = x.tenant_id and z.dedupe = 'meter:' || x.id and z.resolved_at is null) and app.module_enabled(x.tenant_id, 'consumption_watch') limit 100 loop
    perform app.ops_raise(m.tenant_id, 'meter.silent', 'atencao', 'Medidor sem comunicação: ' || m.name, 'meter', m.id, 'meter:' || m.id, interval '4 hours'); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_meters', 75);

select app.ops_seal('e75_events', 'e75_event_spots', 'e75_sector_limits', 'e75_event_tries', 'e75_dock_links', 'e75_dock_etas', 'e75_dock_marks', 'e75_sim_reviews', 'e75_rule_texts', 'e75_rule_asks', 'e75_rule_doubts', 'e75_meters', 'e75_meter_reads', 'e75_meter_imports', 'e75_meter_cases');
revoke all on function app.event_checks(uuid, uuid, uuid[], int, int, timestamptz, timestamptz), app.event_slots(uuid, uuid, uuid[], int, int, timestamptz, timestamptz, int), app.event_can(public.bookings), app.event_plan(uuid, jsonb, boolean),
  app.dock_mark(), app.dock_minutes(uuid, timestamptz, timestamptz), app.dock_slot(public.bookings, timestamptz), app.dock_board(uuid), app.dock_eta(public.bookings, timestamptz, text, text, text, uuid),
  app.sim_policy(uuid, text), app.sim_rounds(jsonb, timestamptz, timestamptz, timestamptz, timestamptz, text), app.sim_events(uuid, text, text, timestamptz, timestamptz, int), app.sim_one(text, jsonb, timestamptz, timestamptz, timestamptz, timestamptz, timestamptz, text), app.sim_proposed(uuid, text, jsonb), app.sim_run(uuid, jsonb),
  app.rules_words(text), app.rules_sections(text), app.rules_focus(text, text[]), app.rules_facts(text), app.rules_clash(text[], text[]), app.rules_stance(text), app.rules_excerpt(text, text[]), app.rules_docs(uuid), app.rules_search(uuid, text),
  app.meter_recalc(uuid, timestamptz), app.meter_points(uuid, timestamptz, timestamptz, int), app.meter_evaluate(uuid), app.meter_case_json(public.e75_meter_cases) from public, anon, authenticated;
revoke all on function public.dock_link(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.dock_link(text, text, jsonb) to service_role;

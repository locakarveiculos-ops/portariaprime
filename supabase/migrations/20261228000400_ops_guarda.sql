-- =============================================================================
-- Entrega 51 · guarda física e plantão sem porteiro: inventário, etiquetas e armários (PP-11), chaves e achados (PP-16),
-- rondas e procedimentos (PP-17), contingência de entrada (PP-27). Nada aqui abre porta, porta de armário real ou portão.
-- =============================================================================

create function app.ops_code(p_prefix text) returns text language sql volatile set search_path = '' as $$ select p_prefix || upper(left(app.sha256_hex(app.random_token()), 10)) $$;

-- -----------------------------------------------------------------------------
-- PP-11: etiqueta com identificador opaco, contagem cega e conciliação
-- -----------------------------------------------------------------------------
create table public.parcel_labels (
  package_id uuid primary key, tenant_id uuid not null, code text not null unique check (code ~ '^V[0-9A-F]{10}$'), prints int not null default 1, last_reason text check (length(last_reason) <= 200),
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), printed_at timestamptz not null default now(),
  foreign key (tenant_id, package_id) references public.packages (tenant_id, id) on delete cascade
);
create table public.parcel_counts (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, storage_location_id uuid not null references public.storage_locations(id) on delete cascade,
  state text not null default 'contando' check (state in ('contando', 'conferida', 'divergente', 'cancelada')), started_by uuid references auth.users(id) on delete set null, started_at timestamptz not null default now(),
  closed_at timestamptz, closed_by uuid references auth.users(id) on delete set null, report jsonb
);
create unique index parcel_counts_open_uq on public.parcel_counts (storage_location_id) where state = 'contando';
create table public.parcel_count_items (count_id uuid not null references public.parcel_counts(id) on delete cascade, code text not null check (length(code) between 4 and 60), package_id uuid, at timestamptz not null default now(), by_user uuid, primary key (count_id, code));

-- Armário: compartimento, sensor e trava são estados separados. Sem confirmação, a guarda continua pendente.
create table public.lockers (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 60),
  driver text not null default 'simulator' check (driver in ('simulator', 'external')), device_id uuid, active boolean not null default true, created_at timestamptz not null default now(), unique (tenant_id, id)
);
create table public.locker_doors (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, locker_id uuid not null, code text not null check (length(code) between 1 and 12), size text not null default 'M' check (size in ('P', 'M', 'G')),
  state text not null default 'livre' check (state in ('livre', 'reservado', 'ocupado', 'conferir', 'manutencao')), sensor text not null default 'sem_sinal' check (sensor in ('aberta', 'fechada', 'sem_sinal')), sensor_at timestamptz, lock text not null default 'sem_sinal' check (lock in ('travada', 'destravada', 'sem_sinal')), lock_at timestamptz, package_id uuid,
  unique (locker_id, code), unique (tenant_id, id), foreign key (tenant_id, locker_id) references public.lockers (tenant_id, id) on delete cascade,
  foreign key (tenant_id, package_id) references public.packages (tenant_id, id) on delete set null (package_id)
);
create unique index locker_doors_package_uq on public.locker_doors (package_id) where package_id is not null;
create table public.locker_ops (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, door_id uuid not null, package_id uuid not null, kind text not null check (kind in ('guardar', 'retirar')),
  state text not null default 'pendente' check (state in ('pendente', 'confirmada', 'sem_confirmacao', 'assistida')), opened_at timestamptz, closed_at timestamptz, expires_at timestamptz not null, by_user uuid, created_at timestamptz not null default now(), note text check (length(note) <= 300),
  foreign key (tenant_id, door_id) references public.locker_doors (tenant_id, id) on delete cascade, foreign key (tenant_id, package_id) references public.packages (tenant_id, id) on delete cascade
);
create unique index locker_ops_open_uq on public.locker_ops (door_id) where state = 'pendente';
create index locker_ops_due_idx on public.locker_ops (expires_at) where state = 'pendente';

-- Retorno do adaptador: só confirma com a sequência abriu -> fechou, uma única vez, dentro do prazo. Sinal atrasado não muda nada.
create function app.locker_signal(p_tenant uuid, p_op uuid, p_signal text) returns text language plpgsql security definer set search_path = '' as $$
declare o public.locker_ops;
begin
  select * into o from public.locker_ops where tenant_id = p_tenant and id = p_op for update;
  if not found then return 'desconhecido'; end if;
  if o.state <> 'pendente' or o.expires_at <= app.now() then return 'descartado'; end if;
  if p_signal in ('travada', 'destravada') then update public.locker_doors set lock = p_signal, lock_at = app.now() where id = o.door_id; return p_signal; end if;       -- a trava é informada à parte: porta fechada não quer dizer travada
  if p_signal = 'aberta' then
    update public.locker_ops set opened_at = coalesce(opened_at, app.now()) where id = o.id; update public.locker_doors set sensor = 'aberta', sensor_at = app.now() where id = o.door_id; return 'aberta';
  elsif p_signal = 'fechada' then
    update public.locker_doors set sensor = 'fechada', sensor_at = app.now() where id = o.door_id;
    if o.opened_at is null then return 'fora_de_ordem'; end if;
    update public.locker_ops set state = 'confirmada', closed_at = app.now() where id = o.id;
    update public.locker_doors set state = case o.kind when 'guardar' then 'ocupado' else 'livre' end, package_id = case o.kind when 'guardar' then o.package_id end where id = o.door_id;
    return 'confirmada';
  end if;
  return 'invalido';
end $$;

insert into app.ops_areas values ('inventory', 'parcel_inventory', 'staff', array['locker_assist', 'locker_release', 'count_close']);
create function app.inventory_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'shelves', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', coalesce(s.rack || ' › ' || s.shelf, s.code), 'registered', case when c.id is null then (select count(*) from public.packages p where p.tenant_id = p_tenant and p.storage_location_id = s.id and app.occupies_space(p.status)) end,
        'counting', c.id, 'last', (select jsonb_build_object('state', k.state, 'at', k.closed_at) from public.parcel_counts k where k.storage_location_id = s.id and k.closed_at is not null order by k.closed_at desc limit 1)) order by s.sort_order, s.code), '[]'::jsonb)
      from public.storage_locations s left join public.parcel_counts c on c.storage_location_id = s.id and c.state = 'contando' where s.tenant_id = p_tenant and s.active),
    -- Contagem cega: em andamento mostra só o que a pessoa leu, nunca o esperado.
    'counts', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'shelf', coalesce(s.rack || ' › ' || s.shelf, s.code), 'state', c.state, 'by', app.who(c.started_by), 'at', c.started_at, 'read', (select count(*) from public.parcel_count_items i where i.count_id = c.id), 'report', c.report) order by c.started_at desc), '[]'::jsonb)
      from (select * from public.parcel_counts where tenant_id = p_tenant order by started_at desc limit 20) c join public.storage_locations s on s.id = c.storage_location_id),
    'parcels', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', app.package_ref(p.id) || ' · ' || p.carrier, 'unit', app.unit_name(p_tenant, p.unit_id), 'shelf', (select coalesce(s.rack || ' › ' || s.shelf, s.code) from public.storage_locations s where s.id = p.storage_location_id), 'label', l.code, 'prints', l.prints, 'door', d.code) order by p.received_at desc), '[]'::jsonb)
      from (select * from public.packages where tenant_id = p_tenant and app.occupies_space(status) order by received_at desc limit 200) p left join public.parcel_labels l on l.package_id = p.id left join public.locker_doors d on d.package_id = p.id),
    'lockers', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'driver', k.driver, 'doors', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'size', d.size, 'state', d.state, 'sensor', d.sensor, 'sensor_at', d.sensor_at, 'lock', d.lock, 'parcel', app.package_ref(d.package_id), 'stuck', d.state = 'ocupado' and not exists (select 1 from public.packages p where p.id = d.package_id and app.occupies_space(p.status))) order by d.code), '[]'::jsonb) from public.locker_doors d where d.locker_id = k.id))), '[]'::jsonb) from public.lockers k where k.tenant_id = p_tenant and k.active),
    'ops', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'door', d.code, 'parcel', app.package_ref(o.package_id), 'package_id', o.package_id, 'kind', o.kind, 'state', case when o.state = 'pendente' and o.expires_at <= app.now() then 'sem_confirmacao' else o.state end, 'simulated', k.driver = 'simulator', 'at', o.created_at, 'expires_at', o.expires_at) order by o.created_at desc), '[]'::jsonb)
      from (select * from public.locker_ops where tenant_id = p_tenant order by created_at desc limit 30) o join public.locker_doors d on d.id = o.door_id join public.lockers k on k.id = d.locker_id),
    'can_manage', app.has_perm(p_tenant, 'settings'))
$$;
create function app.inventory_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare p public.packages; l public.parcel_labels; c public.parcel_counts; o public.locker_ops; dr public.locker_doors; r jsonb; v uuid; k text; n int; ref text;
begin
  if p_action in ('label', 'locker_store', 'locker_open') then
    select * into p from public.packages where tenant_id = p_tenant and id = app.ops_id(d, 'package_id') for update;
    if not found or not app.occupies_space(p.status) then perform app.ops_fail('A encomenda não está na portaria.'); end if;
  end if;
  if p_action = 'label' then
    select * into l from public.parcel_labels where package_id = p.id for update;
    if found then
      update public.parcel_labels set prints = prints + 1, printed_at = app.now(), last_reason = app.ops_s(d, 'reason', 4, 200, 'Motivo da reimpressão') where package_id = p.id returning * into l;
    else insert into public.parcel_labels (package_id, tenant_id, code, created_by) values (p.id, p_tenant, app.ops_code('V'), auth.uid()) returning * into l; end if;
    return jsonb_build_object('id', p.id, 'code', l.code, 'prints', l.prints, 'shelf', (select coalesce(s.rack || ' › ' || s.shelf, s.code) from public.storage_locations s where s.id = p.storage_location_id), 'state', case when l.prints = 1 then 'impressa' else 'reimpressa' end);
  elsif p_action = 'count_start' then
    if not exists (select 1 from public.storage_locations where tenant_id = p_tenant and id = app.ops_id(d, 'shelf_id') and active) then perform app.ops_fail('Local de guarda não encontrado.'); end if;
    insert into public.parcel_counts (id, tenant_id, storage_location_id, started_by, started_at) values (p_id, p_tenant, app.ops_id(d, 'shelf_id'), auth.uid(), app.now());
    return jsonb_build_object('id', p_id, 'state', 'contando');
  elsif p_action in ('count_read', 'count_close', 'count_cancel') then
    select * into c from public.parcel_counts where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state = 'contando' for update;
    if not found then perform app.ops_fail('Contagem não encontrada ou já encerrada.'); end if;
    if p_action = 'count_read' then
      k := upper(regexp_replace(app.ops_s(d, 'code', 4, 60, 'Código'), '\s', '', 'g'));
      select package_id into v from public.parcel_labels where tenant_id = p_tenant and code = k;
      if v is null then select id into v from public.packages where tenant_id = p_tenant and (app.package_ref(id) = k or upper(tracking_code) = k) and app.occupies_space(status) order by received_at desc limit 1; end if;
      insert into public.parcel_count_items values (c.id, k, v, app.now(), auth.uid()) on conflict do nothing; get diagnostics n = row_count;
      return jsonb_build_object('id', c.id, 'state', 'contando', 'read', (select count(*) from public.parcel_count_items where count_id = c.id), 'repeated', n = 0);
    elsif p_action = 'count_cancel' then update public.parcel_counts set state = 'cancelada', closed_at = app.now(), closed_by = auth.uid() where id = c.id; return jsonb_build_object('id', c.id, 'state', 'cancelada'); end if;
    with e as (select id from public.packages where tenant_id = p_tenant and storage_location_id = c.storage_location_id and app.occupies_space(status)), f as (select code, package_id from public.parcel_count_items where count_id = c.id)
    select jsonb_build_object('expected', (select count(*) from e), 'found', (select count(distinct coalesce(package_id::text, code)) from f),
      'missing', (select coalesce(jsonb_agg(app.package_ref(e.id)), '[]'::jsonb) from e where not exists (select 1 from f where f.package_id = e.id)),
      'elsewhere', (select coalesce(jsonb_agg(distinct app.package_ref(f.package_id)), '[]'::jsonb) from f where f.package_id is not null and not exists (select 1 from e where e.id = f.package_id)),
      'unknown', (select coalesce(jsonb_agg(f.code), '[]'::jsonb) from f where f.package_id is null)) into r;
    k := case when r->'missing' = '[]' and r->'elsewhere' = '[]' and r->'unknown' = '[]' then 'conferida' else 'divergente' end;
    update public.parcel_counts set state = k, report = r, closed_at = app.now(), closed_by = auth.uid() where id = c.id;
    if k = 'divergente' then perform app.ops_task(p_tenant, 'Contagem divergente na guarda', format('Faltando: %s. Em outro lugar: %s. Sem registro: %s.', jsonb_array_length(r->'missing'), jsonb_array_length(r->'elsewhere'), jsonb_array_length(r->'unknown')), 'count', c.id, 'count:' || c.storage_location_id, 'urgente'); end if;
    return r || jsonb_build_object('id', c.id, 'state', k);
  elsif p_action = 'locker_save' then
    perform app.require(app.has_perm(p_tenant, 'settings')); n := app.ops_n(d, 'doors', 1, 60, 6)::int;
    k := app.ops_in(d, 'driver', array['simulator', 'external'], 'simulator'); if k = 'external' and not exists (select 1 from public.integrations where tenant_id = p_tenant and kind = 'armario' and active) then perform app.ops_fail('Crie antes a integração do tipo Armários: é por ela que o equipamento responde.'); end if;
    insert into public.lockers (id, tenant_id, name, driver) values (p_id, p_tenant, app.ops_s(d, 'name', 2, 60, 'Nome'), k);
    insert into public.locker_doors (tenant_id, locker_id, code) select p_tenant, p_id, lpad(g::text, 2, '0') from generate_series(1, n) g;
    return jsonb_build_object('id', p_id, 'state', case k when 'external' then 'externo' else 'simulado' end);
  elsif p_action in ('locker_store', 'locker_open') then
    if p_action = 'locker_store' then
      if exists (select 1 from public.locker_doors where package_id = p.id) then perform app.ops_fail('Esta encomenda já está em um compartimento.'); end if;
      select * into dr from public.locker_doors where tenant_id = p_tenant and id = app.ops_id(d, 'door_id') for update;
      if not found or dr.state <> 'livre' then perform app.ops_fail('Compartimento indisponível.'); end if;
      update public.locker_doors set state = 'reservado' where id = dr.id;
    else
      select * into dr from public.locker_doors where tenant_id = p_tenant and package_id = p.id for update;
      if not found or dr.state <> 'ocupado' then perform app.ops_fail('Compartimento em conferência: use a retirada assistida.'); end if;
    end if;
    insert into public.locker_ops (id, tenant_id, door_id, package_id, kind, expires_at, by_user, created_at) values (p_id, p_tenant, dr.id, p.id, case p_action when 'locker_store' then 'guardar' else 'retirar' end, app.now() + interval '2 minutes', auth.uid(), app.now());
    if (select driver from public.lockers where id = dr.locker_id) = 'external' then perform app.emit_event(p_tenant, 'locker.requested.v1', 'locker', p_id, jsonb_build_object('operation_id', p_id, 'door', dr.code, 'kind', case p_action when 'locker_store' then 'guardar' else 'retirar' end), 'locker.requested.v1:' || p_id); end if;     -- pedido ao adaptador; expira em 2 minutos e nunca é repetido
    return jsonb_build_object('id', p_id, 'state', 'pendente', 'door', dr.code, 'note', 'Aguardando o armário confirmar abertura e fechamento.');
  elsif p_action = 'locker_simulate' then      -- só o simulador aceita retorno digitado; equipamento real responde pelo gateway autenticado
    select x.id into v from public.locker_ops x join public.locker_doors y on y.id = x.door_id join public.lockers z on z.id = y.locker_id where x.tenant_id = p_tenant and x.id = app.ops_id(d, 'id') and z.driver = 'simulator';
    if v is null then perform app.ops_fail('Retorno manual disponível apenas no armário simulado.'); end if;
    return jsonb_build_object('id', v, 'state', app.locker_signal(p_tenant, v, app.ops_in(d, 'signal', array['aberta', 'fechada', 'travada', 'destravada'])));
  elsif p_action = 'locker_release' then       -- a encomenda já saiu e o compartimento ficou marcado: uma pessoa confere e libera
    select * into dr from public.locker_doors where tenant_id = p_tenant and id = app.ops_id(d, 'door_id') for update; if not found or dr.state <> 'ocupado' or exists (select 1 from public.packages q where q.id = dr.package_id and app.occupies_space(q.status)) then perform app.ops_fail('Este compartimento não precisa de conferência.'); end if;
    perform app.ops_s(d, 'note', 4, 300, 'O que foi conferido'); update public.locker_doors set state = 'livre', package_id = null where id = dr.id; return jsonb_build_object('id', dr.id, 'state', 'livre');
  elsif p_action = 'locker_assist' then        -- sem confirmação: pessoa confere o compartimento e registra
    select * into o from public.locker_ops where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found or o.state in ('confirmada', 'assistida') then perform app.ops_fail('Operação não aguarda atendimento assistido.'); end if;
    ref := app.ops_in(d, 'found', array['dentro', 'fora']);
    update public.locker_ops set state = 'assistida', closed_at = app.now(), note = app.ops_s(d, 'note', 4, 300, 'O que foi conferido') where id = o.id;
    update public.locker_doors set state = case ref when 'dentro' then 'ocupado' else 'livre' end, package_id = case ref when 'dentro' then o.package_id end where id = o.door_id;
    update public.ops_tasks set state = 'concluida', closed_at = app.now(), closed_by = auth.uid(), result = 'Conferência assistida' where tenant_id = p_tenant and dedupe = 'locker:' || o.id and state = 'aberta';
    return jsonb_build_object('id', o.id, 'state', 'assistida');
  end if;
  return null;
end $$;
create function app.tick_lockers() returns int language plpgsql security definer set search_path = '' as $$
declare o record; n int := 0;
begin
  for o in update public.locker_ops set state = 'sem_confirmacao' where state = 'pendente' and expires_at <= app.now() returning * loop
    update public.locker_doors set state = 'conferir', sensor = 'sem_sinal', package_id = coalesce(package_id, o.package_id) where id = o.door_id;
    perform app.ops_task(o.tenant_id, 'Armário sem confirmação', 'O compartimento não confirmou o fechamento. Confira no local e siga com a retirada assistida.', 'locker', o.id, 'locker:' || o.id, 'urgente', interval '1 hour'); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_lockers', 30);

-- -----------------------------------------------------------------------------
-- PP-16: chaves, controles, ferramentas e achados
-- -----------------------------------------------------------------------------
create table public.custody_items (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, kind text not null check (kind in ('chave', 'controle', 'ferramenta', 'achado')),
  code text not null check (length(btrim(code)) between 1 and 30), name text not null check (length(btrim(name)) between 2 and 80), unit_id uuid, place text check (length(place) <= 80), found_at timestamptz,
  state text not null default 'disponivel' check (state in ('disponivel', 'emprestado', 'perdido', 'entregue', 'baixado')), created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), unique (tenant_id, id),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete set null (unit_id)
);
create unique index custody_items_code_uq on public.custody_items (tenant_id, upper(btrim(code))) where state not in ('entregue', 'baixado');
create table public.custody_loans (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, item_id uuid not null, person text not null check (length(btrim(person)) between 2 and 120), contact text check (length(contact) <= 60), purpose text check (length(purpose) <= 200),
  condition_out text not null check (length(condition_out) <= 200), receipt text not null unique, out_by uuid references auth.users(id) on delete set null, out_at timestamptz not null default now(), due_at timestamptz not null,
  back_at timestamptz, back_by uuid references auth.users(id) on delete set null, condition_in text check (length(condition_in) <= 200), lost boolean not null default false,
  check (due_at > out_at), foreign key (tenant_id, item_id) references public.custody_items (tenant_id, id) on delete cascade
);
create unique index custody_loans_open_uq on public.custody_loans (item_id) where back_at is null;
create index custody_loans_due_idx on public.custody_loans (due_at) where back_at is null;
insert into app.ops_areas values ('custody', 'custody', 'staff', array['give_back', 'lost']);
create function app.custody_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('units', app.ops_units(p_tenant, false),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'code', i.code, 'name', i.name, 'unit', app.unit_name(p_tenant, i.unit_id), 'place', i.place, 'state', i.state, 'found_at', i.found_at,
        'loan', case when l.id is not null then jsonb_build_object('id', l.id, 'person', l.person, 'contact', l.contact, 'by', app.who(l.out_by), 'out_at', l.out_at, 'due_at', l.due_at, 'late', l.due_at < app.now(), 'receipt', l.receipt) end) order by (l.due_at < app.now()) desc nulls last, i.kind, i.code), '[]'::jsonb)
      from public.custody_items i left join public.custody_loans l on l.item_id = i.id and l.back_at is null where i.tenant_id = p_tenant and i.state not in ('baixado')),
    'history', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'item', i.code || ' · ' || i.name, 'person', l.person, 'out_at', l.out_at, 'back_at', l.back_at, 'condition_out', l.condition_out, 'condition_in', l.condition_in, 'lost', l.lost, 'receipt', l.receipt) order by l.out_at desc), '[]'::jsonb)
      from (select * from public.custody_loans where tenant_id = p_tenant order by out_at desc limit 60) l join public.custody_items i on i.id = l.item_id))
$$;
create function app.custody_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.custody_items; l public.custody_loans; k text;
begin
  if p_action = 'item_save' then
    k := app.ops_in(d, 'kind', array['chave', 'controle', 'ferramenta', 'achado']);
    insert into public.custody_items (id, tenant_id, kind, code, name, unit_id, place, found_at, created_by) values (p_id, p_tenant, k, coalesce(app.ops_s(d, 'code', 0, 30, 'Código'), app.ops_code('A')), app.ops_s(d, 'name', 2, 80, 'Nome'), app.ops_unit(p_tenant, d, 'unit_id', false), app.ops_s(d, 'place', 0, 80, 'Local'), case when k = 'achado' then app.now() end, auth.uid());
    return jsonb_build_object('id', p_id, 'state', 'disponivel');
  end if;
  select * into i from public.custody_items where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
  if not found then perform app.ops_fail('Item não encontrado.'); end if;
  if p_action = 'lend' then
    if i.kind = 'achado' then perform app.ops_fail('Achados são entregues ao dono, não emprestados.'); end if;
    if i.state <> 'disponivel' then perform app.ops_fail('Item indisponível: já está com outra pessoa ou foi baixado.'); end if;
    insert into public.custody_loans (id, tenant_id, item_id, person, contact, purpose, condition_out, receipt, out_by, out_at, due_at)
    values (p_id, p_tenant, i.id, app.ops_s(d, 'person', 2, 120, 'Quem recebeu'), app.ops_s(d, 'contact', 0, 60, 'Contato'), app.ops_s(d, 'purpose', 0, 200, 'Finalidade'), app.ops_s(d, 'condition', 2, 200, 'Condição na entrega'), app.ops_code('C'), auth.uid(), app.now(), app.ops_t(d, 'due_at')) returning * into l;
    update public.custody_items set state = 'emprestado' where id = i.id;
    return jsonb_build_object('id', l.id, 'state', 'emprestado', 'receipt', l.receipt);
  elsif p_action in ('give_back', 'lost') then
    select * into l from public.custody_loans where item_id = i.id and back_at is null for update;
    if not found then perform app.ops_fail('Este item não está emprestado.'); end if;
    update public.custody_loans set back_at = app.now(), back_by = auth.uid(), lost = p_action = 'lost', condition_in = app.ops_s(d, 'condition', 2, 200, case p_action when 'lost' then 'O que aconteceu' else 'Condição na devolução' end) where id = l.id;
    update public.custody_items set state = case p_action when 'lost' then 'perdido' else 'disponivel' end where id = i.id;
    perform app.ops_clear(p_tenant, 'custody:' || l.id, case p_action when 'lost' then 'Registrado como perdido' else 'Devolvido' end);
    return jsonb_build_object('id', l.id, 'state', case p_action when 'lost' then 'perdido' else 'disponivel' end, 'receipt', l.receipt);
  elsif p_action = 'claim' then        -- achado: entrega ao dono com conferência
    if i.kind <> 'achado' or i.state <> 'disponivel' then perform app.ops_fail('Achado indisponível.'); end if;
    insert into public.custody_loans (id, tenant_id, item_id, person, purpose, condition_out, receipt, out_by, out_at, due_at, back_at, back_by) values (p_id, p_tenant, i.id, app.ops_s(d, 'person', 2, 120, 'Quem recebeu'), app.ops_s(d, 'proof', 4, 200, 'Como comprovou'), 'Entregue ao dono', app.ops_code('C'), auth.uid(), app.now(), app.now() + interval '1 minute', app.now(), auth.uid()) returning * into l;
    update public.custody_items set state = 'entregue' where id = i.id; return jsonb_build_object('id', l.id, 'state', 'entregue', 'receipt', l.receipt);
  elsif p_action = 'retire' then
    if i.state = 'emprestado' then perform app.ops_fail('Registre a devolução ou a perda antes.'); end if;
    perform app.ops_s(d, 'reason', 4, 200, 'Motivo'); update public.custody_items set state = 'baixado' where id = i.id; return jsonb_build_object('id', i.id, 'state', 'baixado');
  end if;
  return null;
end $$;
-- O aviso cita só o código do item: a unidade ligada à chave nunca aparece fora da ficha.
create function app.tick_custody() returns int language plpgsql security definer set search_path = '' as $$
declare l record; n int := 0;
begin
  for l in select x.id, x.tenant_id, i.code, i.kind from public.custody_loans x join public.custody_items i on i.id = x.item_id where x.back_at is null and x.due_at <= app.now() and app.module_enabled(x.tenant_id, 'custody')
      and not exists (select 1 from public.ops_alerts a where a.tenant_id = x.tenant_id and a.dedupe = 'custody:' || x.id) limit 200 loop
    perform app.ops_raise(l.tenant_id, 'custody.late', 'atencao', 'Devolução atrasada: ' || l.kind || ' ' || l.code, 'custody', l.id, 'custody:' || l.id, interval '2 hours'); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_custody', 40);
create function app.pend_custody(p_tenant uuid) returns table (ref text, kind text, title text, since timestamptz, urgent boolean, owner uuid, due timestamptz) language sql stable security definer set search_path = '' as $$
  select 'custody:' || l.id, 'chave', i.code || ' com ' || l.person, l.out_at, l.due_at < app.now(), l.out_by, l.due_at from public.custody_loans l join public.custody_items i on i.id = l.item_id where l.tenant_id = p_tenant and l.back_at is null and app.module_enabled(p_tenant, 'custody')
$$;
insert into app.handover_sources values ('pend_custody', 20);

-- -----------------------------------------------------------------------------
-- PP-17: rondas, procedimentos locais e contatos (ficam no aparelho e no papel; não dependem da nuvem)
-- -----------------------------------------------------------------------------
create table public.patrol_routes (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null check (length(btrim(name)) between 3 and 80), weekdays smallint[], time_from time not null, time_until time not null check (time_until <> time_from),
  tolerance_minutes int not null default 15 check (tolerance_minutes between 5 and 240), supervisor uuid references auth.users(id) on delete set null, active boolean not null default true, created_at timestamptz not null default now(), unique (tenant_id, id)
);
create table public.patrol_points (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, route_id uuid not null, position int not null check (position between 1 and 99), name text not null check (length(btrim(name)) between 2 and 80), instruction text check (length(instruction) <= 300), token_hash text not null unique, active boolean not null default true,
  foreign key (tenant_id, route_id) references public.patrol_routes (tenant_id, id) on delete cascade
);
create table public.patrol_rounds (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, route_id uuid not null, day date not null, state text not null default 'em_andamento' check (state in ('atrasada', 'em_andamento', 'concluida', 'incompleta')),
  started_by uuid references auth.users(id) on delete set null, started_at timestamptz, finished_at timestamptz, note text check (length(note) <= 500), unique (route_id, day), unique (tenant_id, id),
  foreign key (tenant_id, route_id) references public.patrol_routes (tenant_id, id) on delete cascade
);
create table public.patrol_checks (round_id uuid not null references public.patrol_rounds(id) on delete cascade, point_id uuid not null references public.patrol_points(id) on delete cascade, method text not null check (method in ('qr', 'manual')), ok boolean not null, note text check (length(note) <= 300), by_user uuid, at timestamptz not null default now(), primary key (round_id, point_id));
create table public.local_procedures (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, kind text not null check (kind in ('emergencia', 'incendio', 'elevador', 'queda_energia', 'queda_internet', 'seguranca', 'outro')), title text not null check (length(btrim(title)) between 3 and 100),
  steps text not null check (length(btrim(steps)) between 10 and 4000), contacts jsonb not null default '[]'::jsonb check (jsonb_typeof(contacts) = 'array' and length(contacts::text) <= 3000), version int not null default 1, responsible text check (length(responsible) <= 120), active boolean not null default true, updated_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now(), unique (tenant_id, id)
);
create function app.procedures_json(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'title', title, 'steps', steps, 'contacts', contacts, 'version', version, 'responsible', responsible, 'updated_at', updated_at) order by kind, title), '[]'::jsonb) from public.local_procedures where tenant_id = p_tenant and active
$$;
create function app.patrol_day(r public.patrol_routes) returns date language sql stable security definer set search_path = '' as $$
  select case when r.time_from > r.time_until and app.tenant_local(r.tenant_id)::time < r.time_until then app.tenant_local(r.tenant_id)::date - 1 else app.tenant_local(r.tenant_id)::date end
$$;
insert into app.ops_areas values ('patrol', 'patrol', 'staff', array['check', 'finish', 'alarm']);
create function app.patrol_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('team', app.ops_team(p_tenant), 'can_manage', app.has_perm(p_tenant, 'settings'), 'procedures', app.procedures_json(p_tenant), 'as_of', app.now(),
    'routes', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'window', app.ops_window_text(r.weekdays, r.time_from, r.time_until), 'tolerance', r.tolerance_minutes, 'supervisor', app.who(r.supervisor), 'due_now', app.ops_window_ok(r.weekdays, r.time_from, r.time_until, app.tenant_local(p_tenant)),
        'round', (select jsonb_build_object('id', x.id, 'state', x.state) from public.patrol_rounds x where x.route_id = r.id and x.day = app.patrol_day(r)),
        'points', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'position', q.position, 'instruction', q.instruction) order by q.position), '[]'::jsonb) from public.patrol_points q where q.route_id = r.id and q.active)) order by r.name), '[]'::jsonb) from public.patrol_routes r where r.tenant_id = p_tenant and r.active),
    'rounds', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'route_id', x.route_id, 'route', r.name, 'day', x.day, 'state', x.state, 'by', app.who(x.started_by), 'started_at', x.started_at, 'finished_at', x.finished_at, 'note', x.note,
        'checks', (select coalesce(jsonb_agg(jsonb_build_object('point_id', c.point_id, 'method', c.method, 'ok', c.ok, 'note', c.note, 'at', c.at) order by c.at), '[]'::jsonb) from public.patrol_checks c where c.round_id = x.id)) order by x.day desc, r.name), '[]'::jsonb)
      from (select * from public.patrol_rounds where tenant_id = p_tenant order by day desc limit 40) x join public.patrol_routes r on r.id = x.route_id))
$$;
create function app.patrol_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.patrol_routes; x public.patrol_rounds; q public.patrol_points; v uuid; tok text; arr jsonb := '[]'::jsonb; e jsonb; n int := 0; ok boolean;
begin
  if p_action in ('route_save', 'route_archive', 'procedure_save', 'procedure_archive') then perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente quem altera configurações define rotas e procedimentos.'); end if;
  if p_action = 'route_save' then
    if jsonb_typeof(d->'points') is distinct from 'array' or jsonb_array_length(d->'points') not between 1 and 60 then raise exception 'Informe de 1 a 60 pontos.' using errcode = '22023'; end if;
    insert into public.patrol_routes (id, tenant_id, name, weekdays, time_from, time_until, tolerance_minutes, supervisor) values (p_id, p_tenant, app.ops_s(d, 'name', 3, 80, 'Nome'), app.ops_days(d, 'weekdays'), app.ops_hour(d, 'time_from'), app.ops_hour(d, 'time_until'), app.ops_n(d, 'tolerance', 5, 240, 15)::int, app.ops_staff_user(p_tenant, d, 'supervisor', false));
    for e in select * from jsonb_array_elements(d->'points') loop
      n := n + 1; tok := app.random_token();
      insert into public.patrol_points (tenant_id, route_id, position, name, instruction, token_hash) values (p_tenant, p_id, n, app.ops_s(e, 'name', 2, 80, 'Ponto'), app.ops_s(e, 'instruction', 0, 300, 'Instrução'), app.sha256_hex(tok));
      arr := arr || jsonb_build_object('name', e->>'name', 'qr', 'RP1.' || tok);
    end loop;
    return jsonb_build_object('id', p_id, 'state', 'ativa', 'secret', arr);      -- QR dos pontos: mostrado uma vez para impressão
  elsif p_action = 'route_archive' then
    update public.patrol_routes set active = false where tenant_id = p_tenant and id = app.ops_id(d, 'id') returning id into v; if v is null then perform app.ops_fail('Rota não encontrada.'); end if;
    return jsonb_build_object('id', v, 'state', 'arquivada');
  elsif p_action = 'procedure_save' then
    v := coalesce(app.ops_id(d, 'id'), p_id);
    insert into public.local_procedures as l (id, tenant_id, kind, title, steps, contacts, responsible, updated_by) values (v, p_tenant, app.ops_in(d, 'kind', array['emergencia', 'incendio', 'elevador', 'queda_energia', 'queda_internet', 'seguranca', 'outro']), app.ops_s(d, 'title', 3, 100, 'Título'), app.ops_s(d, 'steps', 10, 4000, 'Passos'), case when jsonb_typeof(d->'contacts') = 'array' then d->'contacts' else '[]'::jsonb end, app.ops_s(d, 'responsible', 0, 120, 'Responsável'), auth.uid())
    on conflict (id) do update set kind = excluded.kind, title = excluded.title, steps = excluded.steps, contacts = excluded.contacts, responsible = excluded.responsible, version = l.version + 1, updated_by = excluded.updated_by, updated_at = now() where l.tenant_id = p_tenant returning id into v;
    if v is null then perform app.ops_fail('Procedimento não encontrado.'); end if; return jsonb_build_object('id', v, 'state', 'publicado');
  elsif p_action = 'procedure_archive' then update public.local_procedures set active = false where tenant_id = p_tenant and id = app.ops_id(d, 'id'); return jsonb_build_object('id', app.ops_id(d, 'id'), 'state', 'arquivado');
  elsif p_action = 'start' then
    select * into r from public.patrol_routes where tenant_id = p_tenant and id = app.ops_id(d, 'id') and active for update; if not found then perform app.ops_fail('Rota não encontrada.'); end if;
    insert into public.patrol_rounds as y (id, tenant_id, route_id, day, state, started_by, started_at) values (p_id, p_tenant, r.id, app.patrol_day(r), 'em_andamento', auth.uid(), app.now())
    on conflict (route_id, day) do update set state = 'em_andamento', started_by = excluded.started_by, started_at = excluded.started_at where y.state = 'atrasada' returning * into x;
    if x.id is null then perform app.ops_fail('A ronda de hoje já foi iniciada ou concluída.'); end if;
    perform app.ops_clear(p_tenant, 'patrol:' || r.id || ':' || x.day, 'Ronda iniciada com atraso'); return jsonb_build_object('id', x.id, 'state', 'em_andamento');
  elsif p_action in ('check', 'finish') then
    select * into x from public.patrol_rounds where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state = 'em_andamento' for update; if not found then perform app.ops_fail('Ronda não está em andamento.'); end if;
    if p_action = 'check' then
      tok := nullif(btrim(coalesce(d->>'qr', '')), ''); ok := coalesce(d->>'ok', 'true') <> 'false';
      if tok is not null then select * into q from public.patrol_points where route_id = x.route_id and active and token_hash = app.sha256_hex(regexp_replace(tok, '^RP1\.', '')); if not found then perform app.ops_fail('Este QR não pertence a esta ronda.'); end if;
      else select * into q from public.patrol_points where route_id = x.route_id and active and id = app.ops_id(d, 'point_id'); if not found then perform app.ops_fail('Ponto não encontrado.'); end if; perform app.ops_s(d, 'note', 4, 300, 'Verificação manual: descreva o que conferiu'); end if;
      insert into public.patrol_checks values (x.id, q.id, case when tok is null then 'manual' else 'qr' end, ok, app.ops_s(d, 'note', case when ok then 0 else 4 end, 300, 'O que encontrou'), auth.uid(), app.now());
      if not ok then perform app.ops_raise(p_tenant, 'patrol.finding', 'atencao', 'Ronda encontrou problema: ' || q.name, 'patrol', x.id, 'finding:' || x.id || ':' || q.id); end if;
      return jsonb_build_object('id', x.id, 'state', 'em_andamento', 'point', q.name);
    end if;
    select count(*) into n from public.patrol_points y where y.route_id = x.route_id and y.active and not exists (select 1 from public.patrol_checks c where c.round_id = x.id and c.point_id = y.id);
    update public.patrol_rounds set state = case when n = 0 then 'concluida' else 'incompleta' end, finished_at = app.now(), note = app.ops_s(d, 'note', case when n = 0 then 0 else 4 end, 500, 'Motivo dos pontos não verificados') where id = x.id;
    return jsonb_build_object('id', x.id, 'state', case when n = 0 then 'concluida' else 'incompleta' end, 'missing', n);
  elsif p_action = 'alarm' then         -- chama a equipe; não liga para serviço externo
    v := app.ops_raise(p_tenant, 'emergency', 'urgente', 'Emergência: ' || app.ops_s(d, 'what', 3, 100, 'O que está acontecendo'), 'emergency', p_id, 'emergency:' || p_id, interval '2 minutes');
    return jsonb_build_object('id', v, 'state', 'acionado', 'external', false, 'note', 'Equipe avisada. Serviços públicos de emergência devem ser chamados por telefone.');
  end if;
  return null;
end $$;
create function app.tick_patrol() returns int language plpgsql security definer set search_path = '' as $$
declare r public.patrol_routes; l timestamp; di date; ini timestamp; n int := 0; v uuid;
begin
  for r in select * from public.patrol_routes p where p.active and app.module_enabled(p.tenant_id, 'patrol') loop
    l := app.tenant_local(r.tenant_id); di := app.patrol_day(r); ini := di + r.time_from;
    if app.ops_window_ok(r.weekdays, r.time_from, r.time_until, l) and l >= ini + make_interval(mins => r.tolerance_minutes) and not exists (select 1 from public.patrol_rounds x where x.route_id = r.id and x.day = di) then
      insert into public.patrol_rounds (tenant_id, route_id, day, state) values (r.tenant_id, r.id, di, 'atrasada') on conflict do nothing returning id into v;
      if v is not null then perform app.ops_raise(r.tenant_id, 'patrol.late', 'urgente', 'Ronda atrasada: ' || r.name, 'patrol', v, 'patrol:' || r.id || ':' || di, interval '10 minutes', '{}'::jsonb, coalesce(r.supervisor, (app.on_duty(r.tenant_id))[1])); n := n + 1; end if;
    end if;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_patrol', 50);

-- -----------------------------------------------------------------------------
-- PP-27: entrada sem porteiro. Sequência de tentativas até uma pessoa; nenhuma etapa libera por falha.
-- -----------------------------------------------------------------------------
create table public.unattended_plans (
  tenant_id uuid primary key references public.tenants(id) on delete cascade, fallback_phone text check (fallback_phone ~ '^\+?\d{8,15}$'), local_instructions text check (length(local_instructions) <= 1500), parcel_instructions text check (length(parcel_instructions) <= 1000),
  accessible_instructions text check (length(accessible_instructions) <= 1000), step_seconds int not null default 60 check (step_seconds between 20 and 600), human_hours text check (length(human_hours) <= 200), updated_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now()
);
create table public.unattended_calls (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid, visitor text not null check (length(btrim(visitor)) between 2 and 120), situation text not null check (situation in ('sem_resposta', 'sem_internet', 'sem_celular', 'equipamento', 'entrega', 'outro')),
  step int not null default 1, steps jsonb not null, state text not null default 'chamando' check (state in ('chamando', 'atendido', 'sem_atendimento', 'encerrado')), next_at timestamptz, answered_by text check (length(answered_by) <= 120), outcome text check (length(outcome) <= 300),
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), closed_at timestamptz, foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete set null (unit_id)
);
create index unattended_calls_open_idx on public.unattended_calls (next_at) where state = 'chamando';
create index unattended_calls_tenant_idx on public.unattended_calls (tenant_id, created_at desc);
create function app.unattended_gaps(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select 'Defina o telefone de contingência.' x where not exists (select 1 from public.unattended_plans where tenant_id = p_tenant and fallback_phone is not null)
    union all select 'Escreva as instruções do acesso local.' where not exists (select 1 from public.unattended_plans where tenant_id = p_tenant and length(coalesce(local_instructions, '')) >= 10)
    union all select 'Defina a retirada segura de encomendas.' where not exists (select 1 from public.unattended_plans where tenant_id = p_tenant and length(coalesce(parcel_instructions, '')) >= 10)
    union all select 'Cadastre a escala de plantão.' where not exists (select 1 from public.duty_roster where tenant_id = p_tenant and active)
    union all select 'Informe quando há atendimento humano.' where not exists (select 1 from public.unattended_plans where tenant_id = p_tenant and human_hours is not null)) q
$$;
-- Etapas sempre terminam em alternativa humana escrita; "released" é sempre falso.
create function app.unattended_steps(p_tenant uuid, p_unit uuid, p_situation text) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(s order by o), '[]'::jsonb) from (
    select 1 o, jsonb_build_object('kind', 'morador', 'text', 'Chamar a unidade pelo aplicativo ou interfone') s where p_unit is not null and p_situation not in ('sem_internet', 'equipamento')
    union all select 1 + n::int, jsonb_build_object('kind', 'plantao', 'user_id', u, 'text', 'Chamar o plantão: ' || coalesce(app.who(u), 'equipe')) from unnest(app.on_duty(p_tenant)) with ordinality x(u, n) where n <= 3 and p_situation <> 'sem_internet'
    union all select 10, jsonb_build_object('kind', 'telefone', 'phone', f.fallback_phone, 'text', 'Ligar para o telefone de contingência') from public.unattended_plans f where f.tenant_id = p_tenant and f.fallback_phone is not null
    union all select 11, jsonb_build_object('kind', 'local', 'text', coalesce((select local_instructions from public.unattended_plans where tenant_id = p_tenant), 'Procure a administração do condomínio. O acesso continua fechado.'))) q
$$;
create function app.unattended_json(c public.unattended_calls) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'unit', app.unit_name(c.tenant_id, c.unit_id), 'visitor', c.visitor, 'situation', c.situation, 'step', c.step, 'total', jsonb_array_length(c.steps), 'current', case when c.state = 'chamando' then (c.steps->(c.step - 1)) - 'user_id' end, 'state', c.state,
    'answered_by', c.answered_by, 'outcome', c.outcome, 'released', false, 'at', c.created_at)
$$;
insert into app.ops_areas values ('unattended', 'unattended', 'staff', array['answer', 'advance']);
create function app.unattended_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('units', app.ops_units(p_tenant, false), 'plan', (select to_jsonb(f) - 'tenant_id' - 'updated_by' from public.unattended_plans f where f.tenant_id = p_tenant), 'gaps', app.unattended_gaps(p_tenant), 'ready', app.unattended_gaps(p_tenant) = '[]'::jsonb,
    'can_manage', app.has_perm(p_tenant, 'settings'), 'calls', (select coalesce(jsonb_agg(app.unattended_json(c) order by c.created_at desc), '[]'::jsonb) from (select * from public.unattended_calls where tenant_id = p_tenant order by created_at desc limit 40) c))
$$;
create function app.unattended_next(c public.unattended_calls, p_note text) returns public.unattended_calls language plpgsql security definer set search_path = '' as $$
declare r public.unattended_calls; s jsonb;
begin
  if c.step >= jsonb_array_length(c.steps) then
    update public.unattended_calls set state = 'sem_atendimento', next_at = null, outcome = left(p_note, 300) where id = c.id returning * into r;
    perform app.ops_raise(c.tenant_id, 'unattended.unanswered', 'urgente', 'Visitante sem atendimento na entrada', 'unattended', c.id, 'unattended:' || c.id, interval '5 minutes');
  else
    update public.unattended_calls set step = step + 1, next_at = app.now() + make_interval(secs => coalesce((select step_seconds from public.unattended_plans where tenant_id = c.tenant_id), 60)) where id = c.id returning * into r;
    s := r.steps->(r.step - 1); if s->>'kind' = 'plantao' then perform app.ops_notify(r.tenant_id, (s->>'user_id')::uuid, 'Chamado na entrada', 'Alguém aguarda atendimento na entrada do condomínio.'); end if;
  end if;
  return r;
end $$;
create function app.unattended_start(p_tenant uuid, d jsonb, p_id uuid) returns public.unattended_calls language plpgsql security definer set search_path = '' as $$
declare c public.unattended_calls; u uuid := app.ops_unit(p_tenant, d, 'unit_id', false); s jsonb;
begin
  s := app.unattended_steps(p_tenant, u, app.ops_in(d, 'situation', array['sem_resposta', 'sem_internet', 'sem_celular', 'equipamento', 'entrega', 'outro'], 'sem_resposta'));
  insert into public.unattended_calls (id, tenant_id, unit_id, visitor, situation, steps, next_at, created_by, created_at) values (p_id, p_tenant, u, app.ops_s(d, 'visitor', 2, 120, 'Nome'), coalesce(nullif(d->>'situation', ''), 'sem_resposta'), s, app.now() + make_interval(secs => coalesce((select step_seconds from public.unattended_plans where tenant_id = p_tenant), 60)), auth.uid(), app.now()) returning * into c;
  if s->0->>'kind' = 'morador' then perform app.ops_notify_unit(p_tenant, u, 'Chamado da entrada', 'Alguém aguarda sua resposta na entrada. Abra o aplicativo.'); elsif s->0->>'kind' = 'plantao' then perform app.ops_notify(p_tenant, (s->0->>'user_id')::uuid, 'Chamado na entrada', 'Alguém aguarda atendimento na entrada do condomínio.'); end if;
  return c;
end $$;
-- Totem pareado (mesma credencial do dispositivo). Só o servidor chama. Resposta sem nome de equipe, morador ou acesso local.
create function public.unattended_device(p_secret_hash text, p_action text, p_data jsonb default '{}'::jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.device_enrollments; c public.unattended_calls; f public.unattended_plans; k text; d2 jsonb := coalesce(p_data, '{}'::jsonb);
begin
  select * into d from public.device_enrollments where secret_hash = p_secret_hash and status = 'active'; if not found then raise exception 'Totem não pareado ou revogado.' using errcode = '42501'; end if;
  if not app.module_enabled(d.tenant_id, 'unattended') or not app.has_feature(d.tenant_id, 'totem') then return '{"enabled":false}'; end if; select * into f from public.unattended_plans where tenant_id = d.tenant_id;
  if p_action = 'plan' then return jsonb_build_object('enabled', true, 'phone', f.fallback_phone, 'human_hours', f.human_hours, 'accessible', f.accessible_instructions, 'parcels', f.parcel_instructions); end if;
  if p_action = 'start' then
    if (select count(*) from public.unattended_calls where tenant_id = d.tenant_id and created_by is null and state = 'chamando') >= 3 then perform app.ops_fail('Já há chamados em andamento. Aguarde ou use o telefone.'); end if;
    c := app.unattended_start(d.tenant_id, jsonb_build_object('visitor', d2->>'visitor', 'unit_id', d2->>'unit_id', 'situation', d2->>'situation'), gen_random_uuid()); perform app.audit(d.tenant_id, 'ops.unattended.device', 'unattended', c.id::text, jsonb_build_object('device', d.id));
  elsif p_action = 'status' then select * into c from public.unattended_calls where tenant_id = d.tenant_id and id = app.ops_id(d2, 'id') and created_by is null; if not found then perform app.ops_fail('Chamado não encontrado.'); end if;
  else raise exception 'Ação inválida.' using errcode = '22023'; end if;
  k := c.steps->(c.step - 1)->>'kind';
  return jsonb_build_object('enabled', true, 'id', c.id, 'state', c.state, 'released', false, 'phone', f.fallback_phone, 'message', case c.state when 'atendido' then 'Uma pessoa atendeu. Aguarde a orientação.' when 'chamando' then case k when 'morador' then 'Chamando a unidade.' when 'plantao' then 'Chamando a equipe de plantão.' else 'Ligue para o telefone de contingência.' end else 'Ninguém respondeu. Ligue para o telefone de contingência. A entrada continua fechada.' end);
end $$;
revoke all on function public.unattended_device(text, text, jsonb) from public, anon, authenticated; grant execute on function public.unattended_device(text, text, jsonb) to service_role;
create function app.unattended_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.unattended_calls;
begin
  if p_action = 'plan_save' then
    perform app.require(app.has_perm(p_tenant, 'settings'));
    insert into public.unattended_plans values (p_tenant, app.digits(d->>'fallback_phone'), app.ops_s(d, 'local_instructions', 0, 1500, 'Acesso local'), app.ops_s(d, 'parcel_instructions', 0, 1000, 'Encomendas'), app.ops_s(d, 'accessible_instructions', 0, 1000, 'Instruções acessíveis'), app.ops_n(d, 'step_seconds', 20, 600, 60)::int, app.ops_s(d, 'human_hours', 0, 200, 'Atendimento humano'), auth.uid(), app.now())
    on conflict (tenant_id) do update set fallback_phone = excluded.fallback_phone, local_instructions = excluded.local_instructions, parcel_instructions = excluded.parcel_instructions, accessible_instructions = excluded.accessible_instructions, step_seconds = excluded.step_seconds, human_hours = excluded.human_hours, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    return jsonb_build_object('id', p_tenant, 'state', case when app.unattended_gaps(p_tenant) = '[]'::jsonb then 'pronto' else 'incompleto' end, 'gaps', app.unattended_gaps(p_tenant));
  elsif p_action = 'start' then
    return app.unattended_json(app.unattended_start(p_tenant, d, p_id));
  end if;
  select * into c from public.unattended_calls where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; if not found then perform app.ops_fail('Chamado não encontrado.'); end if;
  if p_action = 'advance' then if c.state <> 'chamando' then perform app.ops_fail('Chamado já encerrado.'); end if; return app.unattended_json(app.unattended_next(c, 'Nenhuma etapa respondeu.'));
  elsif p_action = 'answer' then
    if c.state in ('atendido', 'encerrado') then perform app.ops_fail('Chamado já atendido por ' || coalesce(c.answered_by, 'outra pessoa') || '.'); end if;
    update public.unattended_calls set state = 'atendido', next_at = null, closed_at = app.now(), answered_by = coalesce(app.ops_s(d, 'person', 0, 120, 'Quem atendeu'), app.who(auth.uid())), outcome = app.ops_s(d, 'outcome', 4, 300, 'O que foi feito') where id = c.id returning * into c;
    perform app.ops_clear(p_tenant, 'unattended:' || c.id, 'Atendido por pessoa'); return app.unattended_json(c);
  end if;
  return null;
end $$;
create function app.tick_unattended() returns int language plpgsql security definer set search_path = '' as $$
declare c public.unattended_calls; n int := 0;
begin for c in select * from public.unattended_calls where state = 'chamando' and next_at <= app.now() for update skip locked limit 200 loop perform app.unattended_next(c, 'Nenhuma etapa respondeu.'); n := n + 1; end loop; return n; end $$;
insert into app.ops_ticks values ('tick_unattended', 15);

select app.ops_seal('parcel_labels', 'parcel_counts', 'parcel_count_items', 'lockers', 'locker_doors', 'locker_ops', 'custody_items', 'custody_loans', 'patrol_routes', 'patrol_points', 'patrol_rounds', 'patrol_checks', 'local_procedures', 'unattended_plans', 'unattended_calls');
revoke all on function app.locker_signal(uuid, uuid, text), app.pend_custody(uuid), app.procedures_json(uuid), app.patrol_day(public.patrol_routes), app.unattended_gaps(uuid), app.unattended_steps(uuid, uuid, text), app.unattended_json(public.unattended_calls), app.unattended_next(public.unattended_calls, text), app.unattended_start(uuid, jsonb, uuid) from public, anon, authenticated;

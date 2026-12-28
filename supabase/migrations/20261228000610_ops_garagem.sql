-- =============================================================================
-- Entrega 51 · vagas, titularidade, rodízio e credenciais veiculares (PP-28) e leitura de placas com revisão (PP-29).
-- Placa ou TAG lida nunca abre passagem: a leitura só sugere. Ocupação informada e observada por sensor são campos distintos.
-- =============================================================================
create table public.parking_spots (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, code text not null check (length(btrim(code)) between 1 and 20), area text check (length(area) <= 60), kind text not null check (kind in ('fixa', 'rotativa', 'visitante', 'acessivel', 'moto', 'carga')),
  sensor_device_id uuid, sensor_state text check (sensor_state in ('livre', 'ocupada')), sensor_at timestamptz, active boolean not null default true, unique (tenant_id, id)
);
create unique index parking_spots_sensor_uq on public.parking_spots (sensor_device_id) where active and sensor_device_id is not null;
create unique index parking_spots_code_uq on public.parking_spots (tenant_id, upper(btrim(code))) where active;
create table public.parking_rights (          -- quem pode usar a vaga e quando (titular, cessão autorizada, rodízio)
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, spot_id uuid not null, unit_id uuid not null, kind text not null check (kind in ('titular', 'cessao', 'rodizio')), starts_at timestamptz not null, ends_at timestamptz, weekdays smallint[],
  granted_by uuid references auth.users(id) on delete set null, ended_at timestamptz, created_at timestamptz not null default now(), check (ends_at is null or ends_at > starts_at), check (kind = 'titular' or ends_at is not null),
  foreign key (tenant_id, spot_id) references public.parking_spots (tenant_id, id) on delete cascade, foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create index parking_rights_idx on public.parking_rights (spot_id, starts_at) where ended_at is null;
create table public.parking_stays (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, spot_id uuid not null, plate text check (app.valid_plate(plate)), unit_id uuid, in_at timestamptz not null default now(), in_by uuid, post_in uuid, due_at timestamptz, out_at timestamptz, out_by uuid, post_out uuid,
  foreign key (tenant_id, spot_id) references public.parking_spots (tenant_id, id) on delete cascade
);
create unique index parking_stays_open_uq on public.parking_stays (spot_id) where out_at is null;
create unique index parking_stays_plate_uq on public.parking_stays (tenant_id, plate) where out_at is null and plate is not null;
create table public.access_credentials (      -- TAG, cartão ou controle; o conteúdo é guardado só como hash
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, kind text not null check (kind in ('tag', 'cartao', 'controle', 'qr')), label text not null check (length(btrim(label)) between 2 and 60), code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  unit_id uuid, vehicle_id uuid references public.vehicles(id) on delete set null, valid_until timestamptz, state text not null default 'ativa' check (state in ('ativa', 'extraviada', 'revogada')), state_reason text check (length(state_reason) <= 200), version bigint not null default 1, created_at timestamptz not null default now(), changed_at timestamptz not null default now(),
  unique (tenant_id, id), foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create unique index access_credentials_code_uq on public.access_credentials (tenant_id, code_hash);
create table public.plate_reads (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, source text not null check (source in ('manual', 'simulador', 'gateway')), read_plate text not null check (read_plate ~ '^[A-Z0-9?]{3,8}$'), confidence numeric not null check (confidence between 0 and 1), condition text check (condition in ('dia', 'noite', 'chuva', 'suja', 'moto', 'parcial')),
  suggestion text not null check (suggestion in ('cadastrada', 'visita', 'desconhecida', 'incerta', 'divergente')), vehicle_id uuid, credential_id uuid, detail text check (length(detail) <= 200), reviewed text check (reviewed in ('confirmada', 'corrigida', 'ilegivel')), true_plate text check (app.valid_plate(true_plate)), reviewed_by uuid, reviewed_at timestamptz, created_at timestamptz not null default now()
);
create index plate_reads_idx on public.plate_reads (tenant_id, created_at desc);

create function app.spot_right_ok(p_spot uuid, p_unit uuid, p_at timestamptz, p_local timestamp) returns boolean language sql stable security definer set search_path = '' as $$
  with r as (select * from public.parking_rights x where x.spot_id = p_spot and x.ended_at is null and x.starts_at <= p_at and (x.ends_at is null or x.ends_at > p_at) and (x.weekdays is null or extract(dow from p_local)::smallint = any (x.weekdays)))
  select case when exists (select 1 from r where kind = 'cessao') then exists (select 1 from r where kind = 'cessao' and unit_id = p_unit) when exists (select 1 from r) then exists (select 1 from r where unit_id = p_unit) else not exists (select 1 from public.parking_spots s where s.id = p_spot and s.kind = 'fixa') end
$$;
create function app.credential_check(p_tenant uuid, p_code text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c public.access_credentials;
begin
  select * into c from public.access_credentials where tenant_id = p_tenant and code_hash = app.sha256_hex(p_code); if not found then return '{"ok":false,"reason":"Credencial desconhecida."}'; end if;
  if c.state <> 'ativa' then return jsonb_build_object('ok', false, 'id', c.id, 'reason', case c.state when 'extraviada' then 'Credencial extraviada.' else 'Credencial revogada.' end); end if;
  if c.valid_until <= app.now() then return jsonb_build_object('ok', false, 'id', c.id, 'reason', 'Credencial vencida.'); end if; return jsonb_build_object('ok', true, 'id', c.id, 'vehicle_id', c.vehicle_id, 'unit_id', c.unit_id);
end $$;
create function app.plate_suggest(p_tenant uuid, p_plate text, p_conf numeric, p_credential text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v public.vehicles; c jsonb; vis text;
begin
  select * into v from public.vehicles where tenant_id = p_tenant and plate = p_plate and active; if p_credential is not null then c := app.credential_check(p_tenant, p_credential); end if;
  if p_conf < 0.85 or not app.valid_plate(p_plate) then return jsonb_build_object('suggestion', 'incerta', 'vehicle_id', null, 'credential_id', c->>'id', 'detail', 'Leitura incerta: confira a placa no veículo.'); end if;
  if c is not null and (not (c->>'ok')::boolean or (c->>'vehicle_id') is distinct from v.id::text) then return jsonb_build_object('suggestion', 'divergente', 'vehicle_id', v.id, 'credential_id', c->>'id', 'detail', coalesce(c->>'reason', 'Placa e credencial são de veículos diferentes.')); end if;
  if v.id is not null then return jsonb_build_object('suggestion', 'cadastrada', 'vehicle_id', v.id, 'credential_id', c->>'id', 'detail', 'Veículo cadastrado. A entrada ainda depende de autorização.'); end if;
  select p.visitor_name into vis from public.visitor_passes p where p.tenant_id = p_tenant and p.vehicle_plate = p_plate and p.status = 'active' and p.valid_from <= app.now() and p.valid_until > app.now() limit 1;
  return jsonb_build_object('suggestion', case when vis is not null then 'visita' else 'desconhecida' end, 'vehicle_id', null, 'credential_id', null, 'detail', case when vis is not null then 'Há convite vigente com esta placa. Confira a pessoa.' else 'Sem cadastro nem convite.' end);
end $$;

insert into app.ops_areas values ('parking', 'garage', 'member', array['leave', 'credential_state', 'right_end']);
create function app.parking_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mine uuid[] := app.resident_units(p_tenant);
begin
  return jsonb_build_object('staff', st, 'can_manage', app.has_perm(p_tenant, 'settings'), 'sensors', case when st then (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.gateway_devices where tenant_id = p_tenant and device_type = 'sensor') end, 'units', app.ops_units(p_tenant, false), 'my_units', app.ops_units(p_tenant, true), 'posts', case when st then app.posts_json(p_tenant) else '[]'::jsonb end,
    'spots', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code, 'area', s.area, 'kind', s.kind, 'reported', case when p.id is null then 'livre' else 'ocupada' end, 'sensor', s.sensor_state, 'sensor_at', s.sensor_at, 'mismatch', s.sensor_state is not null and (s.sensor_state = 'ocupada') <> (p.id is not null),
        'stay', case when st and p.id is not null then jsonb_build_object('id', p.id, 'plate', p.plate, 'unit', app.unit_name(p_tenant, p.unit_id), 'in_at', p.in_at, 'late', p.due_at < app.now()) end,
        'rights', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'unit', app.unit_name(p_tenant, r.unit_id), 'ends_at', r.ends_at, 'days', app.ops_window_text(r.weekdays, null, null)) order by r.kind), '[]'::jsonb) from public.parking_rights r where r.spot_id = s.id and r.ended_at is null and (r.ends_at is null or r.ends_at > app.now()) and (st or r.unit_id = any (mine)))) order by s.area nulls first, length(s.code), s.code), '[]'::jsonb)
      from public.parking_spots s left join public.parking_stays p on p.spot_id = s.id and p.out_at is null where s.tenant_id = p_tenant and s.active and (st or s.kind = 'visitante' or exists (select 1 from public.parking_rights r where r.spot_id = s.id and r.ended_at is null and r.unit_id = any (mine)))),
    'credentials', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'label', c.label, 'unit', app.unit_name(p_tenant, c.unit_id), 'plate', v.plate, 'valid_until', c.valid_until, 'state', case when c.state = 'ativa' and c.valid_until <= app.now() then 'vencida' else c.state end, 'reason', c.state_reason) order by c.state, c.label), '[]'::jsonb) from public.access_credentials c left join public.vehicles v on v.id = c.vehicle_id where c.tenant_id = p_tenant and (st or c.unit_id = any (mine))),
    'reads', case when st then (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'plate', x.read_plate, 'confidence', x.confidence, 'condition', x.condition, 'suggestion', x.suggestion, 'detail', x.detail, 'reviewed', x.reviewed, 'true_plate', x.true_plate, 'source', x.source, 'at', x.created_at) order by x.created_at desc), '[]'::jsonb) from (select * from public.plate_reads where tenant_id = p_tenant order by created_at desc limit 40) x) end,
    -- Falso positivo: sugeriu cadastrada/visita e a placa real era outra. Falso negativo: a real tinha cadastro e a leitura não encontrou.
    'accuracy', case when st then (select coalesce(jsonb_agg(to_jsonb(q) order by q.condition), '[]'::jsonb) from (select coalesce(x.condition, 'sem condição') condition, count(*) reviewed, count(*) filter (where x.reviewed = 'confirmada') correct, count(*) filter (where x.suggestion in ('cadastrada', 'visita') and x.reviewed <> 'confirmada') false_positive,
        count(*) filter (where x.suggestion not in ('cadastrada', 'visita') and exists (select 1 from public.vehicles v where v.tenant_id = p_tenant and v.active and v.plate = coalesce(x.true_plate, x.read_plate))) false_negative from public.plate_reads x where x.tenant_id = p_tenant and x.reviewed is not null group by 1) q) end);
end $$;
create function app.parking_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mgr boolean := app.has_perm(p_tenant, 'settings'); s public.parking_spots; r public.parking_rights; p public.parking_stays; c public.access_credentials; x jsonb; u uuid; pl text; k text; f timestamptz; t timestamptz; days smallint[]; v uuid;
begin
  if p_action in ('spot_save', 'right_add', 'enter') then
    if p_action = 'spot_save' then perform app.require(mgr); v := app.ops_id(d, 'sensor_device_id'); if v is not null and not exists (select 1 from public.gateway_devices where tenant_id = p_tenant and id = v and device_type = 'sensor') then perform app.ops_fail('Sensor não encontrado.'); end if; insert into public.parking_spots (id, tenant_id, sensor_device_id, code, area, kind) values (p_id, p_tenant, v, upper(app.ops_s(d, 'code', 1, 20, 'Vaga')), app.ops_s(d, 'area', 0, 60, 'Área'), app.ops_in(d, 'kind', array['fixa', 'rotativa', 'visitante', 'acessivel', 'moto', 'carga'])); return jsonb_build_object('id', p_id); end if;
    select * into s from public.parking_spots where tenant_id = p_tenant and id = app.ops_id(d, 'spot_id') and active for update; if not found then perform app.ops_fail('Vaga não encontrada.'); end if;
  end if;
  if p_action = 'right_add' then
    u := app.ops_unit(p_tenant, d, 'unit_id'); k := app.ops_in(d, 'kind', array['titular', 'cessao', 'rodizio']); f := coalesce(app.ops_t(d, 'starts_at'), app.now()); t := app.ops_t(d, 'ends_at'); days := app.ops_days(d, 'weekdays');
    if k = 'cessao' then
      select * into r from public.parking_rights y where y.spot_id = s.id and y.kind in ('titular', 'rodizio') and y.ended_at is null and (y.ends_at is null or y.ends_at > app.now()) and app.is_unit_member(p_tenant, y.unit_id) order by (y.weekdays is null) desc, y.ends_at desc nulls first limit 1; perform app.require(mgr or r.id is not null, 'Somente o titular ou a administração cede a vaga.');
      if t is null then perform app.ops_fail('A cessão precisa de data final.'); end if;
      -- Ninguém cede mais do que tem: mesmo prazo e mesmos dias do próprio direito.
      if not mgr then f := greatest(f, r.starts_at); if t > coalesce(r.ends_at, 'infinity') then perform app.ops_fail('A cessão não pode passar do fim do seu direito à vaga.'); end if; if r.weekdays is not null then days := coalesce(days, r.weekdays); if not (days <@ r.weekdays) then perform app.ops_fail('Você só pode ceder os dias que são seus.'); end if; end if; end if; if exists (select 1 from public.parking_stays y where y.spot_id = s.id and y.out_at is null and y.unit_id is distinct from u) and f <= app.now() then perform app.ops_fail('Vaga ocupada: aguarde a saída antes de ceder.'); end if;
    else perform app.require(mgr, 'Somente a administração define titularidade e rodízio.'); end if;
    if exists (select 1 from public.parking_rights y where y.spot_id = s.id and y.ended_at is null and (y.kind = k or (k <> 'cessao' and y.kind <> 'cessao')) and (y.weekdays is null or days is null or y.weekdays && days) and y.starts_at < coalesce(t, 'infinity') and coalesce(y.ends_at, 'infinity') > f) then perform app.ops_fail('A vaga já está atribuída neste período.'); end if;
    insert into public.parking_rights (id, tenant_id, spot_id, unit_id, kind, starts_at, ends_at, weekdays, granted_by) values (p_id, p_tenant, s.id, u, k, f, t, days, auth.uid()); return jsonb_build_object('id', p_id, 'state', k);
  elsif p_action = 'right_end' then
    select * into r from public.parking_rights where tenant_id = p_tenant and id = app.ops_id(d, 'id') and ended_at is null for update; if not found or not (mgr or (r.kind = 'cessao' and r.granted_by = auth.uid())) then perform app.ops_fail('Atribuição não encontrada.'); end if;
    update public.parking_rights set ended_at = app.now() where id = r.id; return jsonb_build_object('id', r.id, 'state', 'encerrada');
  elsif p_action = 'enter' then
    perform app.require(st); u := app.ops_unit(p_tenant, d, 'unit_id', false); pl := app.norm_plate(d->>'plate'); if pl is not null and not app.valid_plate(pl) then perform app.ops_fail('Placa inválida.'); end if;
    if exists (select 1 from public.parking_stays where spot_id = s.id and out_at is null) then perform app.ops_fail('Vaga já ocupada.'); end if; if pl is not null and exists (select 1 from public.parking_stays where tenant_id = p_tenant and plate = pl and out_at is null) then perform app.ops_fail('Este veículo já consta em outra vaga. Registre a saída antes.'); end if;
    if not app.spot_right_ok(s.id, u, app.now(), app.tenant_local(p_tenant)) then perform app.ops_fail('Esta unidade não tem direito à vaga agora.'); end if;
    -- Acessível e moto são regras de uso: sem direito cadastrado, a equipe confere e registra.
    if s.kind in ('acessivel', 'moto') and not exists (select 1 from public.parking_rights y where y.spot_id = s.id and y.unit_id = u and y.ended_at is null and (y.ends_at is null or y.ends_at > app.now())) and not app.ops_yes(d, 'checked') then perform app.ops_fail(case s.kind when 'moto' then 'Vaga só para moto: confira o veículo.' else 'Vaga acessível: confira a credencial do veículo.' end); end if;
    insert into public.parking_stays (id, tenant_id, spot_id, plate, unit_id, in_at, in_by, post_in, due_at) values (p_id, p_tenant, s.id, pl, u, app.now(), auth.uid(), app.ops_id(d, 'post_id'), case when s.kind in ('visitante', 'carga', 'rotativa') then app.now() + make_interval(hours => app.ops_n(d, 'hours', 1, 168, 12)::int) end); return jsonb_build_object('id', p_id, 'state', 'ocupada');
  elsif p_action = 'leave' then        -- vale de qualquer posto; repetir não gera segunda saída
    perform app.require(st); select * into p from public.parking_stays where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; if not found then perform app.ops_fail('Permanência não encontrada.'); end if; if p.out_at is not null then return jsonb_build_object('id', p.id, 'state', 'livre', 'repeated', true); end if;
    update public.parking_stays set out_at = app.now(), out_by = auth.uid(), post_out = app.ops_id(d, 'post_id') where id = p.id; return jsonb_build_object('id', p.id, 'state', 'livre');
  elsif p_action = 'credential_add' then
    perform app.require(mgr); k := app.ops_s(d, 'code', 4, 80, 'Código da credencial'); u := app.ops_unit(p_tenant, d, 'unit_id', false); v := app.ops_id(d, 'vehicle_id'); if v is not null and not exists (select 1 from public.vehicles where tenant_id = p_tenant and id = v and active) then perform app.ops_fail('Veículo não encontrado.'); end if;
    insert into public.access_credentials (id, tenant_id, kind, label, code_hash, unit_id, vehicle_id, valid_until) values (p_id, p_tenant, app.ops_in(d, 'kind', array['tag', 'cartao', 'controle', 'qr'], 'tag'), app.ops_s(d, 'label', 2, 60, 'Identificação'), app.sha256_hex(k), u, v, app.ops_t(d, 'valid_until')); return jsonb_build_object('id', p_id, 'state', 'ativa');
  elsif p_action = 'credential_state' then
    select * into c from public.access_credentials where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; k := app.ops_in(d, 'state', array['extraviada', 'revogada']); if not found or not (mgr or (c.unit_id is not null and app.is_unit_member(p_tenant, c.unit_id) and k = 'extraviada')) then perform app.ops_fail('Credencial não encontrada.'); end if; if c.state = 'revogada' then perform app.ops_fail('Credencial já revogada.'); end if;
    update public.access_credentials set state = k, state_reason = app.ops_s(d, 'reason', 3, 200, 'Motivo'), version = version + 1, changed_at = app.now() where id = c.id; perform app.emit_event(p_tenant, 'credential.revoked.v1', 'grant', c.id, jsonb_build_object('credential_id', c.id, 'version', c.version + 1), 'credential.revoked.v1:' || c.id || ':' || (c.version + 1));
    return jsonb_build_object('id', c.id, 'state', k, 'note', 'Recusada pelo sistema de imediato. A controladora física deixa de aceitar quando confirmar a nova lista.');
  elsif p_action = 'plate_read' then
    perform app.require(st); pl := left(regexp_replace(upper(coalesce(d->>'plate', '')), '[^A-Z0-9?]', '', 'g'), 8); x := app.plate_suggest(p_tenant, pl, app.ops_n(d, 'confidence', 0, 1, 1), nullif(d->>'credential', ''));
    insert into public.plate_reads (id, tenant_id, source, read_plate, confidence, condition, suggestion, vehicle_id, credential_id, detail, created_at) values (p_id, p_tenant, app.ops_in(d, 'source', array['manual', 'simulador'], 'manual'), pl, app.ops_n(d, 'confidence', 0, 1, 1), nullif(d->>'condition', ''), x->>'suggestion', (x->>'vehicle_id')::uuid, (x->>'credential_id')::uuid, x->>'detail', app.now());
    return x - 'vehicle_id' - 'credential_id' || jsonb_build_object('id', p_id, 'state', x->>'suggestion', 'opens', false);
  elsif p_action = 'plate_review' then
    perform app.require(st); k := app.ops_in(d, 'result', array['confirmada', 'corrigida', 'ilegivel']); pl := app.norm_plate(d->>'true_plate'); if k = 'corrigida' and pl is null then perform app.ops_fail('Informe a placa conferida.'); end if;
    update public.plate_reads set reviewed = k, true_plate = case k when 'confirmada' then case when app.valid_plate(read_plate) then read_plate end when 'corrigida' then pl end, reviewed_by = auth.uid(), reviewed_at = app.now() where tenant_id = p_tenant and id = app.ops_id(d, 'id') and reviewed is null returning id into v; if v is null then perform app.ops_fail('Leitura não encontrada ou já conferida.'); end if; return jsonb_build_object('id', v, 'state', k);
  end if;
  return null;
end $$;
select app.ops_seal('parking_spots', 'parking_rights', 'parking_stays', 'access_credentials', 'plate_reads');
revoke all on function app.spot_right_ok(uuid, uuid, timestamptz, timestamp), app.credential_check(uuid, text), app.plate_suggest(uuid, text, numeric, text) from public, anon, authenticated;

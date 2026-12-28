-- =============================================================================
-- Entrega 51 · equipamentos: homologação por função (PP-18/24), telemetria e mapa (PP-19/21), arquivo (PP-20) e PTZ (PP-22).
-- O motor V5 (pareamento, heartbeat, ticket de 60 s, homologação de vídeo) não muda; aqui só entram funções ao lado dele.
-- =============================================================================

-- Cada função do equipamento é avaliada por si. Vídeo aprovado não libera arquivo, PTZ, interfone, leitor nem sensor.
create table public.device_functions (
  device_id uuid not null references public.gateway_devices(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, fn text not null check (fn in ('arquivo', 'ptz', 'interfone', 'leitor', 'sensor', 'comando')),
  state text not null check (state in ('tested_lab', 'tested_field', 'falhou', 'nao_suportado')), model text not null, firmware text not null, protocol text not null check (length(protocol) between 2 and 40), channel int, evidence text not null check (length(btrim(evidence)) between 8 and 160), reviewed_by uuid references auth.users(id) on delete set null, reviewed_at timestamptz not null default now(), primary key (device_id, fn)
);
create table public.device_telemetry (
  device_id uuid primary key references public.gateway_devices(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, source_ref text check (source_ref ~ '^[0-9a-f]{64}$'), rtsp_ok boolean, decoded_at timestamptz, frozen_since timestamptz, bitrate_kbps int check (bitrate_kbps >= 0), latency_ms int check (latency_ms >= 0),
  power text check (power in ('rede', 'bateria')), battery_pct int check (battery_pct between 0 and 100), storage_pct int check (storage_pct between 0 and 100), detail_stream boolean, sampled_at timestamptz not null default now()
);
create index device_telemetry_tenant_idx on public.device_telemetry (tenant_id);
create table public.device_archive_ranges (device_id uuid not null references public.gateway_devices(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, starts_at timestamptz not null, ends_at timestamptz not null check (ends_at > starts_at), primary key (device_id, starts_at));
create table public.device_maintenance (device_id uuid primary key references public.gateway_devices(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, until_at timestamptz not null, reason text not null check (length(btrim(reason)) between 4 and 200), by_user uuid references auth.users(id) on delete set null);

create function app.fn_ready(p_device uuid, p_fn text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.device_functions f join public.gateway_devices d on d.id = f.device_id join public.gateways g on g.id = d.gateway_id where f.device_id = p_device and f.fn = p_fn and f.state = 'tested_field' and f.model = d.model and f.firmware = d.firmware
    and d.state = 'online' and d.updated_at > now() - interval '2 minutes' and g.status = 'online' and g.last_seen_at > now() - interval '2 minutes')
$$;
create function public.platform_device_function_review(p_tenant uuid, p_device uuid, p_fn text, p_state text, p_protocol text, p_channel int, p_evidence text) returns void language plpgsql security definer set search_path = '' as $$
declare d public.gateway_devices;
begin
  perform app.platform_require('modules_manage'); select * into d from public.gateway_devices where id = p_device and tenant_id = p_tenant for update; if not found or coalesce(btrim(d.model), '') = '' or coalesce(btrim(d.firmware), '') = '' then raise exception 'Informe fabricante, modelo e firmware antes de avaliar.' using errcode = '22023'; end if;
  if p_state = 'tested_field' and not exists (select 1 from public.device_functions where device_id = d.id and fn = p_fn and state = 'tested_lab') then raise exception 'Registre primeiro o ensaio de bancada desta função.' using errcode = '22023'; end if;
  insert into public.device_functions values (d.id, p_tenant, p_fn, p_state, d.model, d.firmware, p_protocol, p_channel, p_evidence, auth.uid(), now()) on conflict (device_id, fn) do update set state = excluded.state, model = excluded.model, firmware = excluded.firmware, protocol = excluded.protocol, channel = excluded.channel, evidence = excluded.evidence, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at;
  perform app.audit(p_tenant, 'device.function_review', 'gateway_device', d.id::text, jsonb_build_object('fn', p_fn, 'state', p_state, 'model', d.model, 'firmware', d.firmware, 'evidence', btrim(p_evidence)));
end $$;
-- Trocou fonte, canal, modelo ou firmware: tudo volta a "sem avaliação", inclusive o vídeo ao vivo.
create function app.device_changed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (old.vendor, old.model, old.firmware, old.driver, old.gateway_id) is distinct from (new.vendor, new.model, new.firmware, new.driver, new.gateway_id) then delete from public.device_functions where device_id = new.id; end if; return null;
end $$;
create trigger gateway_devices_functions_reset after update on public.gateway_devices for each row execute function app.device_changed();
create function app.source_changed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.source_ref is not null and new.source_ref is distinct from old.source_ref then
    delete from public.device_functions where device_id = new.device_id; delete from public.device_archive_ranges where device_id = new.device_id; update public.gateway_devices set homologation_status = 'candidate' where id = new.device_id and homologation_status in ('tested_lab', 'tested_field');
    perform app.audit(new.tenant_id, 'device.remapped', 'gateway_device', new.device_id::text, '{}'::jsonb); perform app.ops_raise(new.tenant_id, 'device.remapped', 'atencao', 'Canal remapeado: exige nova avaliação', 'device', new.device_id, 'remap:' || new.device_id);
  end if; return null;
end $$;
create trigger device_telemetry_source after update on public.device_telemetry for each row execute function app.source_changed();

-- -----------------------------------------------------------------------------
-- PP-21: pontos do mapa e eventos ligados à câmera certa
-- -----------------------------------------------------------------------------
create table public.map_points (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, sector_id uuid, name text not null check (length(btrim(name)) between 2 and 60), x numeric(5,2) not null check (x between 0 and 100), y numeric(5,2) not null check (y between 0 and 100), procedure_id uuid, active boolean not null default true, unique (tenant_id, id),
  foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete set null (sector_id), foreign key (tenant_id, procedure_id) references public.local_procedures (tenant_id, id) on delete set null (procedure_id));
create table public.map_point_devices (device_id uuid primary key references public.gateway_devices(id) on delete cascade, tenant_id uuid not null, point_id uuid not null, foreign key (tenant_id, point_id) references public.map_points (tenant_id, id) on delete cascade);   -- um equipamento pertence a um único ponto
create table public.device_events (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, gateway_id uuid not null references public.gateways(id) on delete cascade, event_id text not null check (event_id ~ '^[A-Za-z0-9_-]{8,64}$'), device_id uuid not null references public.gateway_devices(id) on delete cascade, kind text not null check (kind in ('posicao', 'leitura', 'passagem', 'violacao', 'movimento', 'energia')),
  position text check (position in ('aberto', 'fechado', 'desconhecido')), result text check (result in ('permitido', 'negado')), detail text check (length(detail) <= 160), command_id uuid, simulated boolean not null, occurred_at timestamptz not null, received_at timestamptz not null default now(), unique (gateway_id, event_id)
);
create index device_events_idx on public.device_events (tenant_id, occurred_at desc);
create table public.device_positions (device_id uuid primary key references public.gateway_devices(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, position text not null check (position in ('aberto', 'fechado', 'desconhecido')), source text not null check (source in ('sensor', 'sem_retorno')), at timestamptz not null);
create function app.device_view(d public.gateway_devices) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', d.id, 'name', d.name, 'type', d.device_type, 'driver', d.driver, 'vendor', d.vendor, 'model', d.model, 'firmware', d.firmware, 'homologation', d.homologation_status, 'simulated', d.driver = 'simulator', 'gateway', g.name, 'gateway_online', g.status = 'online' and g.last_seen_at > now() - interval '2 minutes', 'gateway_seen_at', g.last_seen_at, 'source_online', d.state = 'online' and d.updated_at > now() - interval '2 minutes', 'updated_at', d.updated_at,
    'rtsp_ok', t.rtsp_ok, 'decoded_at', t.decoded_at, 'image_age', case when t.decoded_at is not null then extract(epoch from app.now() - t.decoded_at)::int end, 'image', case when t.decoded_at is null then 'sem_medicao' when t.frozen_since is not null or t.decoded_at < app.now() - interval '2 minutes' then 'antiga' else 'recente' end, 'power', t.power, 'battery_pct', t.battery_pct, 'storage_pct', t.storage_pct, 'bitrate_kbps', t.bitrate_kbps, 'detail', coalesce(t.detail_stream, false),
    'maintenance_until', case when m.until_at > app.now() then m.until_at end, 'functions', (select coalesce(jsonb_object_agg(f.fn, f.state), '{}'::jsonb) from public.device_functions f where f.device_id = d.id), 'position', (select jsonb_build_object('value', case when p.at < app.now() - interval '10 minutes' then 'desconhecido' else p.position end, 'source', p.source, 'at', p.at) from public.device_positions p where p.device_id = d.id))
  from public.gateways g left join public.device_telemetry t on t.device_id = d.id left join public.device_maintenance m on m.device_id = d.id where g.id = d.gateway_id
$$;

-- Canal lateral do gateway (mesma credencial do heartbeat). Relata; nunca decide acesso. Evento repetido é ignorado.
create table public.sip_dials (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, gateway_id uuid not null references public.gateways(id) on delete cascade, call_id uuid, target text not null check (target ~ '^[0-9*#+]{2,20}$'), nonce text not null unique, state text not null default 'pendente' check (state in ('pendente', 'enviado', 'chamando', 'atendida', 'ocupada', 'sem_resposta', 'falhou', 'expirada')), simulated boolean not null default true, detail text check (length(detail) <= 160), expires_at timestamptz not null, created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now());
create index sip_dials_open_idx on public.sip_dials (gateway_id) where state in ('pendente', 'enviado', 'chamando');
create function public.gateway_sync(p_secret_hash text, p_data jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.gateways; e jsonb; d public.gateway_devices; pt public.map_points; n int := 0; r int; r2 jsonb; cam uuid; age int; v uuid; bad int := 0; pl text;
begin
  select * into g from public.gateways where secret_hash = p_secret_hash and status <> 'revoked' for update; if not found then raise exception 'Gateway não autorizado.' using errcode = '42501'; end if;
  if not app.module_enabled(g.tenant_id, 'concierge') then return '{"suspended":true,"events":0,"dials":[]}'; end if;
  for e in select * from jsonb_array_elements(case when jsonb_typeof(p_data->'telemetry') = 'array' then p_data->'telemetry' else '[]'::jsonb end) limit 50 loop
    begin
      select * into d from public.gateway_devices where id = (e->>'id')::uuid and gateway_id = g.id; if not found then bad := bad + 1; continue; end if;
      insert into public.device_telemetry as t (device_id, tenant_id, source_ref, rtsp_ok, decoded_at, frozen_since, bitrate_kbps, latency_ms, power, battery_pct, storage_pct, detail_stream, sampled_at) values (d.id, g.tenant_id, e->>'source', (e->>'rtsp_ok')::boolean, least((e->>'decoded_at')::timestamptz, app.now()), (e->>'frozen_since')::timestamptz, (e->>'bitrate_kbps')::int, (e->>'latency_ms')::int, e->>'power', (e->>'battery_pct')::int, (e->>'storage_pct')::int, (e->>'detail')::boolean, app.now())
      on conflict (device_id) do update set source_ref = coalesce(excluded.source_ref, t.source_ref), rtsp_ok = excluded.rtsp_ok, decoded_at = greatest(excluded.decoded_at, t.decoded_at), frozen_since = excluded.frozen_since, bitrate_kbps = excluded.bitrate_kbps, latency_ms = excluded.latency_ms, power = excluded.power, battery_pct = excluded.battery_pct, storage_pct = excluded.storage_pct, detail_stream = excluded.detail_stream, sampled_at = excluded.sampled_at;
      if jsonb_typeof(e->'archive') = 'array' then delete from public.device_archive_ranges where device_id = d.id; insert into public.device_archive_ranges select d.id, g.tenant_id, (x->>'from')::timestamptz, (x->>'until')::timestamptz from jsonb_array_elements(e->'archive') x order by x->>'from' desc limit 500; end if;      -- se passar do limite, fica o mais recente
    exception when others then bad := bad + 1; end;
  end loop;
  for e in select * from jsonb_array_elements(case when jsonb_typeof(p_data->'events') = 'array' then p_data->'events' else '[]'::jsonb end) limit 100 loop
    begin
      select * into d from public.gateway_devices where id = (e->>'device_id')::uuid and gateway_id = g.id; if not found then bad := bad + 1; continue; end if;
      if e->>'kind' = 'placa' then      -- leitor local de placas: só registra a sugestão para conferência; nunca abre nem comanda
        if app.module_enabled(g.tenant_id, 'garage') then pl := left(regexp_replace(upper(coalesce(e->>'plate', '')), '[^A-Z0-9?]', '', 'g'), 8); r2 := app.plate_suggest(g.tenant_id, pl, (e->>'confidence')::numeric, nullif(e->>'credential', ''));
          insert into public.plate_reads (id, tenant_id, source, read_plate, confidence, condition, suggestion, vehicle_id, credential_id, detail, created_at) values (md5(g.id::text || (e->>'event_id'))::uuid, g.tenant_id, 'gateway', pl, (e->>'confidence')::numeric, nullif(e->>'condition', ''), r2->>'suggestion', (r2->>'vehicle_id')::uuid, (r2->>'credential_id')::uuid, r2->>'detail', least((e->>'at')::timestamptz, app.now())) on conflict (id) do nothing; get diagnostics r = row_count; n := n + r; end if; continue;
      end if;
      if e->>'kind' = 'vaga' then       -- sensor de vaga: ocupação observada, separada da informada; evento atrasado não sobrepõe o mais novo
        if app.module_enabled(g.tenant_id, 'garage') and e->>'position' in ('livre', 'ocupada') then update public.parking_spots set sensor_state = e->>'position', sensor_at = least((e->>'at')::timestamptz, app.now()) where tenant_id = g.tenant_id and sensor_device_id = d.id and active and (sensor_at is null or sensor_at < (e->>'at')::timestamptz); get diagnostics r = row_count; n := n + r; end if; continue;
      end if;
      insert into public.device_events (tenant_id, gateway_id, event_id, device_id, kind, position, result, detail, command_id, simulated, occurred_at) values (g.tenant_id, g.id, e->>'event_id', d.id, e->>'kind', e->>'position', e->>'result', left(e->>'detail', 160), (e->>'command_id')::uuid, d.driver = 'simulator', least((e->>'at')::timestamptz, app.now())) on conflict do nothing; get diagnostics r = row_count; if r = 0 then continue; end if; n := n + 1;
      if e->>'kind' = 'posicao' and e->>'position' is not null then     -- fora de ordem: a posição mais recente prevalece
        insert into public.device_positions as p values (d.id, g.tenant_id, e->>'position', 'sensor', least((e->>'at')::timestamptz, app.now())) on conflict (device_id) do update set position = excluded.position, source = excluded.source, at = excluded.at where p.at <= excluded.at; if e->>'position' = 'fechado' then perform app.ops_clear(g.tenant_id, 'porta:' || d.id, 'Sensor informou fechado'); end if;
      end if;
      if (e->>'kind' = 'posicao' and e->>'position' = 'aberto' and app.ops_yes(e, 'forced')) or e->>'kind' in ('violacao', 'movimento') then
        select q.* into pt from public.map_points q join public.map_point_devices x on x.point_id = q.id where x.device_id = d.id; cam := null; age := null;
        select c.id, extract(epoch from app.now() - t.decoded_at)::int into cam, age from public.map_point_devices x join public.gateway_devices c on c.id = x.device_id and c.device_type in ('camera', 'nvr') left join public.device_telemetry t on t.device_id = c.id where x.point_id = pt.id order by t.decoded_at desc nulls last limit 1;   -- só câmera do mesmo ponto
        perform app.ops_raise(g.tenant_id, 'site.' || (e->>'kind'), case when e->>'kind' = 'movimento' then 'atencao' else 'urgente' end, case e->>'kind' when 'posicao' then 'Porta aberta: ' when 'violacao' then 'Violação: ' else 'Movimento: ' end || coalesce(pt.name, d.name), 'device', d.id, case when e->>'kind' = 'posicao' then 'porta:' else (e->>'kind') || ':' end || d.id, interval '5 minutes', jsonb_build_object('point_id', pt.id, 'camera_id', cam, 'image_age', age, 'video', case when cam is null then 'sem_camera' when age is null then 'indisponivel' when age > 120 then 'antiga' else 'recente' end, 'simulated', d.driver = 'simulator'));
      end if;
    exception when others then bad := bad + 1; end;
  end loop;
  for e in select * from jsonb_array_elements(case when jsonb_typeof(p_data->'dials') = 'array' then p_data->'dials' else '[]'::jsonb end) limit 20 loop
    update public.sip_dials set state = e->>'state', detail = left(e->>'detail', 160) where gateway_id = g.id and nonce = e->>'nonce' and state in ('enviado', 'chamando') and expires_at > app.now() and e->>'state' in ('chamando', 'atendida', 'ocupada', 'sem_resposta', 'falhou') returning id into v;
  end loop;
  update public.sip_dials set state = 'expirada' where gateway_id = g.id and state in ('pendente', 'enviado', 'chamando') and expires_at <= app.now();
  with s as (update public.sip_dials set state = 'enviado' where gateway_id = g.id and state = 'pendente' and app.module_enabled(g.tenant_id, 'intercom') returning *) select coalesce(jsonb_agg(jsonb_build_object('id', id, 'target', target, 'nonce', nonce, 'expires_at', expires_at, 'simulated', simulated)), '[]'::jsonb) into r2 from s;
  return jsonb_build_object('gateway_id', g.id, 'suspended', false, 'events', n, 'rejected', bad, 'dials', r2);
end $$;
-- Rotação da credencial do gateway: o agente gera o novo segredo e envia só o hash, autenticado pelo atual.
create function public.gateway_rotate(p_secret_hash text, p_new_hash text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.gateways;
begin
  if coalesce(p_new_hash, '') !~ '^[0-9a-f]{64}$' or p_new_hash = p_secret_hash then raise exception 'Nova credencial inválida.' using errcode = '22023'; end if; select * into g from public.gateways where secret_hash = p_secret_hash and status <> 'revoked' for update; if not found then raise exception 'Gateway não autorizado.' using errcode = '42501'; end if;
  update public.gateways set secret_hash = p_new_hash where id = g.id; perform app.audit(g.tenant_id, 'gateway.rotated', 'gateway', g.id::text, '{}'::jsonb); return jsonb_build_object('gateway_id', g.id);
end $$;
-- Sem retorno do sensor depois de um comando: posição desconhecida e verificação por pessoa. Nada é reenviado.
create function app.command_unknown() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.action = 'pulse_open' and new.status is distinct from old.status and new.status in ('unknown', 'expired', 'failed', 'acknowledged') and app.module_enabled(new.tenant_id, 'access_control') then
    insert into public.device_positions as p values (new.device_id, new.tenant_id, 'desconhecido', 'sem_retorno', app.now()) on conflict (device_id) do update set position = 'desconhecido', source = 'sem_retorno', at = excluded.at where p.at <= excluded.at;
    if new.status <> 'failed' then perform app.ops_task(new.tenant_id, 'Verificar posição no local', 'O equipamento não confirmou a posição pelo sensor. Confira pessoalmente; o comando não será repetido.', 'device', new.device_id, 'posicao:' || new.device_id, 'urgente', interval '15 minutes'); end if;
  end if; return null;
end $$;
create trigger access_commands_unknown after update of status on public.access_commands for each row execute function app.command_unknown();

-- -----------------------------------------------------------------------------
-- PP-20: ao vivo, arquivo e exportação são permissões separadas. Sem linha: só ao vivo, como na V5.
-- -----------------------------------------------------------------------------
create table public.cctv_rights (membership_id uuid primary key references public.tenant_memberships(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, live boolean not null default true, archive boolean not null default false, export boolean not null default false, granted_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now(), check (not export or archive));
create function app.cctv_right(p_tenant uuid, p_what text) returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_staff(p_tenant) and coalesce((select bool_or(case p_what when 'live' then r.live when 'archive' then r.archive when 'export' then r.export else false end) from public.cctv_rights r join public.tenant_memberships m on m.id = r.membership_id where r.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active'), p_what = 'live')
$$;
do $$ declare src text; needle text := 'if p_device is not null then'; n int; begin
  src := pg_get_functiondef('public.prime_cameras(uuid,uuid)'::regprocedure); n := (length(src) - length(replace(src, needle, ''))) / length(needle); if n <> 1 then raise exception 'Definição inesperada em prime_cameras: %', n; end if;
  execute replace(src, needle, needle || E'\n    perform app.require(app.cctv_right(p_tenant,''live''),''Seu acesso às câmeras ao vivo foi restringido.'');');
end $$;
create table public.media_clips (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, device_id uuid references public.gateway_devices(id) on delete set null, device_name text not null, incident_id uuid references public.incidents(id) on delete set null, from_at timestamptz not null, until_at timestamptz not null check (until_at > from_at and until_at <= from_at + interval '30 minutes'),
  reason text not null check (length(btrim(reason)) between 10 and 300), code text not null unique, state text not null default 'autorizado' check (state in ('autorizado', 'baixado', 'revogado')), downloads int not null default 0, expires_at timestamptz not null, requested_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now()
);
create index media_clips_idx on public.media_clips (tenant_id, created_at desc);
create function app.archive_gaps(p_device uuid, p_from timestamptz, p_until timestamptz) returns jsonb language sql stable security definer set search_path = '' as $$
  with r as (select greatest(starts_at, p_from) a, least(ends_at, p_until) b from public.device_archive_ranges where device_id = p_device and starts_at < p_until and ends_at > p_from), g as (select a, b, max(b) over (order by a rows between unbounded preceding and 1 preceding) prev from r), x as (select coalesce(prev, p_from) f, a t from g where a > coalesce(prev, p_from) + interval '1 second' union all select coalesce((select max(b) from r), p_from), p_until where coalesce((select max(b) from r), p_from) < p_until - interval '1 second')
  select coalesce(jsonb_agg(jsonb_build_object('from', f, 'until', t) order by f), '[]'::jsonb) from x
$$;
-- Autoriza leitura de um trecho (a API assina o ticket de 60 s com exatamente este intervalo). Exportar exige clipe justificado.
create function public.archive_open(p_tenant uuid, p_device uuid, p_from timestamptz, p_until timestamptz, p_clip uuid default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare d public.gateway_devices; k public.media_clips;
begin
  perform app.prime_staff(p_tenant, 'cctv'); perform app.require_module(p_tenant, 'concierge'); perform app.require(app.cctv_right(p_tenant, case when p_clip is null then 'archive' else 'export' end), case when p_clip is null then 'Sem permissão para consultar gravações.' else 'Sem permissão para exportar gravações.' end);
  if p_clip is not null then
    select * into k from public.media_clips where id = p_clip and tenant_id = p_tenant and requested_by = auth.uid() for update; if not found or k.state = 'revogado' or k.expires_at <= app.now() then raise exception 'Exportação vencida, revogada ou de outra pessoa.' using errcode = '42501'; end if; p_device := k.device_id; p_from := k.from_at; p_until := k.until_at;
  end if;
  select * into d from public.gateway_devices where id = p_device and tenant_id = p_tenant and device_type in ('camera', 'nvr'); if not found then raise exception 'Canal não encontrado.' using errcode = 'P0002'; end if; if not app.fn_ready(d.id, 'arquivo') then raise exception 'Gravação não homologada ou equipamento indisponível neste canal.' using errcode = 'P0001'; end if;
  if p_from is null or p_until is null or p_until <= p_from or p_until > p_from + interval '30 minutes' or p_from > app.now() then raise exception 'Escolha um trecho de até 30 minutos no passado.' using errcode = '22023'; end if;
  if p_clip is not null then update public.media_clips set state = 'baixado', downloads = downloads + 1 where id = k.id; end if;
  perform app.audit(p_tenant, case when p_clip is null then 'media.archive_view' else 'media.archive_export' end, 'gateway_device', d.id::text, jsonb_build_object('from', p_from, 'until', p_until, 'clip', p_clip)); return jsonb_build_object('device', d.id, 'from', p_from, 'until', p_until, 'mode', case when p_clip is null then 'archive' else 'export' end, 'code', k.code, 'gaps', app.archive_gaps(d.id, p_from, p_until));
end $$;

-- -----------------------------------------------------------------------------
-- PP-22: comando motorizado exige concessão exclusiva, curta e renovada. Perdeu foco, conexão ou permissão: para.
-- -----------------------------------------------------------------------------
create table public.ptz_leases (device_id uuid primary key references public.gateway_devices(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, lease uuid not null, holder uuid not null references auth.users(id) on delete cascade, priority int not null default 1, seq bigint not null default 0, expires_at timestamptz not null);
create table public.mosaic_limits (tenant_id uuid primary key references public.tenants(id) on delete cascade, max_tiles int not null default 4 check (max_tiles in (1, 4, 9, 16, 32)), budget_kbps int not null default 8000 check (budget_kbps between 500 and 200000), measured_tiles int not null default 4 check (measured_tiles between 1 and 32), measured_at timestamptz, evidence text check (length(evidence) <= 160), check (max_tiles <= measured_tiles or max_tiles <= 4));
create function public.ptz_control(p_tenant uuid, p_device uuid, p_action text, p_lease uuid default null, p_move text default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.ptz_leases; pr int := case when app.is_admin(p_tenant) then 2 else 1 end;
begin
  perform app.prime_staff(p_tenant, 'cctv'); perform app.require_module(p_tenant, 'concierge'); perform app.require(app.cctv_right(p_tenant, 'live'), 'Seu acesso às câmeras foi restringido.'); perform 1 from public.gateway_devices where id = p_device and tenant_id = p_tenant for update; if not found then raise exception 'Câmera não encontrada.' using errcode = 'P0002'; end if;
  select * into l from public.ptz_leases where device_id = p_device for update;
  if p_action = 'release' then update public.ptz_leases set expires_at = app.now() where device_id = p_device and holder = auth.uid() and lease = p_lease; return '{"state":"livre"}'; end if; if not app.fn_ready(p_device, 'ptz') then raise exception 'Movimento não homologado ou câmera indisponível.' using errcode = 'P0001'; end if;
  if p_action = 'acquire' then
    if l.device_id is not null and l.expires_at > app.now() and l.holder <> auth.uid() and l.priority >= pr then raise exception 'Câmera em uso por %. Aguarde a liberação.', coalesce(app.who(l.holder), 'outro operador') using errcode = 'P0001'; end if;
    insert into public.ptz_leases as x values (p_device, p_tenant, gen_random_uuid(), auth.uid(), pr, 0, app.now() + interval '15 seconds') on conflict (device_id) do update set lease = excluded.lease, holder = excluded.holder, priority = excluded.priority, seq = x.seq, expires_at = excluded.expires_at returning * into l; perform app.audit(p_tenant, 'media.ptz_acquire', 'gateway_device', p_device::text);
    return jsonb_build_object('state', 'concedido', 'lease', l.lease, 'expires_at', l.expires_at);
  end if;
  if l.device_id is null or l.lease is distinct from p_lease or l.holder <> auth.uid() or l.expires_at <= app.now() then raise exception 'Concessão vencida. Assuma o controle novamente.' using errcode = 'P0001'; end if;
  if p_action = 'move' then if p_move is null or p_move not in ('left', 'right', 'up', 'down', 'in', 'out', 'stop') then raise exception 'Movimento inválido.' using errcode = '22023'; end if; elsif p_action <> 'renew' then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  update public.ptz_leases set expires_at = app.now() + interval '15 seconds', seq = seq + 1 where device_id = p_device returning * into l; return jsonb_build_object('state', 'concedido', 'lease', l.lease, 'seq', l.seq, 'move', p_move, 'device', p_device, 'expires_at', l.expires_at);
end $$;

-- Área "devices": mapa, estado dos equipamentos, arquivo, clipes e permissões de imagem
insert into app.ops_areas values ('devices', 'cctv', 'staff', array['clip_revoke']);
create function app.devices_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v uuid := app.ops_id(p_args, 'device_id'); f timestamptz := app.ops_t(p_args, 'from'); t timestamptz := app.ops_t(p_args, 'until');
begin
  if v is not null then
    perform app.require(app.cctv_right(p_tenant, 'archive'), 'Sem permissão para consultar gravações.'); if not exists (select 1 from public.gateway_devices where id = v and tenant_id = p_tenant) then raise exception 'Canal não encontrado.' using errcode = 'P0002'; end if; f := coalesce(f, app.now() - interval '24 hours'); t := least(coalesce(t, app.now()), f + interval '31 days');
    return jsonb_build_object('device_id', v, 'timezone', (select timezone from public.tenants where id = p_tenant), 'ready', app.fn_ready(v, 'arquivo'), 'from', f, 'until', t, 'ranges', (select coalesce(jsonb_agg(jsonb_build_object('from', greatest(starts_at, f), 'until', least(ends_at, t)) order by starts_at), '[]'::jsonb) from public.device_archive_ranges where device_id = v and starts_at < t and ends_at > f), 'gaps', app.archive_gaps(v, f, t));
  end if;
  return jsonb_build_object('as_of', app.now(), 'can_manage', app.has_perm(p_tenant, 'settings'), 'rights', jsonb_build_object('live', app.cctv_right(p_tenant, 'live'), 'archive', app.cctv_right(p_tenant, 'archive'), 'export', app.cctv_right(p_tenant, 'export')), 'mosaic', coalesce((select to_jsonb(m) - 'tenant_id' from public.mosaic_limits m where m.tenant_id = p_tenant), '{"max_tiles":4,"measured_tiles":4,"budget_kbps":8000}'::jsonb),
    'devices', (select coalesce(jsonb_agg(app.device_view(d) || jsonb_build_object('point_id', x.point_id) order by d.name), '[]'::jsonb) from public.gateway_devices d join public.gateways g on g.id = d.gateway_id and g.status <> 'revoked' left join public.map_point_devices x on x.device_id = d.id where d.tenant_id = p_tenant),
    'points', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'x', p.x, 'y', p.y, 'procedure_id', p.procedure_id, 'sector_id', p.sector_id, 'sector', (select name from public.sectors where id = p.sector_id), 'procedure', (select jsonb_build_object('title', l.title, 'steps', l.steps, 'contacts', l.contacts) from public.local_procedures l where l.id = p.procedure_id and l.active)) order by p.name), '[]'::jsonb) from public.map_points p where p.tenant_id = p_tenant and p.active),
    'incidents', case when app.cctv_right(p_tenant, 'archive') and app.module_enabled(p_tenant, 'incident') then (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', title, 'at', created_at) order by created_at desc), '[]'::jsonb) from (select * from public.incidents where tenant_id = p_tenant order by created_at desc limit 50) z) end, 'procedures', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', title) order by title), '[]'::jsonb) from public.local_procedures where tenant_id = p_tenant and active), 'alerts', (select coalesce(jsonb_agg(app.alert_json(a) order by a.created_at desc), '[]'::jsonb) from (select * from public.ops_alerts where tenant_id = p_tenant and ref_type = 'device' order by (resolved_at is null) desc, created_at desc limit 40) a),
    'events', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'device', d.name, 'device_id', e.device_id, 'kind', e.kind, 'position', e.position, 'result', e.result, 'detail', e.detail, 'simulated', e.simulated, 'at', e.occurred_at) order by e.occurred_at desc), '[]'::jsonb) from (select * from public.device_events where tenant_id = p_tenant order by occurred_at desc limit 50) e join public.gateway_devices d on d.id = e.device_id),
    'clips', case when app.cctv_right(p_tenant, 'export') then (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'device', c.device_name, 'from', c.from_at, 'until', c.until_at, 'reason', c.reason, 'code', c.code, 'state', case when c.state <> 'revogado' and c.expires_at <= app.now() then 'expirado' else c.state end, 'mine', c.requested_by = auth.uid(), 'by', app.who(c.requested_by), 'expires_at', c.expires_at, 'downloads', c.downloads, 'incident_id', c.incident_id) order by c.created_at desc), '[]'::jsonb) from (select * from public.media_clips where tenant_id = p_tenant order by created_at desc limit 50) c) end,
    'team', case when app.has_perm(p_tenant, 'team') then (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', coalesce(app.who(m.user_id), 'Equipe'), 'role', m.role, 'live', coalesce(r.live, true), 'archive', coalesce(r.archive, false), 'export', coalesce(r.export, false)) order by app.who(m.user_id)), '[]'::jsonb) from public.tenant_memberships m left join public.cctv_rights r on r.membership_id = m.id where m.tenant_id = p_tenant and m.role in ('admin', 'porteiro') and m.status = 'active') end);
end $$;
create function app.devices_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid; k public.gateway_devices; c public.media_clips; i public.incidents;
begin
  if p_action in ('point_save', 'point_link', 'maintenance') then perform app.require(app.has_perm(p_tenant, 'settings')); end if;
  if p_action = 'point_save' then v := coalesce(app.ops_id(d, 'id'), p_id); insert into public.map_points as p (id, tenant_id, sector_id, name, x, y, procedure_id, active) values (v, p_tenant, app.ops_id(d, 'sector_id'), app.ops_s(d, 'name', 2, 60, 'Nome'), app.ops_n(d, 'x', 0, 100, 50), app.ops_n(d, 'y', 0, 100, 50), app.ops_id(d, 'procedure_id'), not app.ops_yes(d, 'remove')) on conflict (id) do update set sector_id = excluded.sector_id, name = excluded.name, x = excluded.x, y = excluded.y, procedure_id = excluded.procedure_id, active = excluded.active where p.tenant_id = p_tenant returning id into v; if v is null then perform app.ops_fail('Ponto não encontrado.'); end if; return jsonb_build_object('id', v);
  elsif p_action = 'rights' then
    perform app.require(app.has_perm(p_tenant, 'team')); perform app.mdm_require_recent_auth(); select id into v from public.tenant_memberships where tenant_id = p_tenant and id = app.ops_id(d, 'member_id') and role in ('admin', 'porteiro') and status = 'active'; if v is null then perform app.ops_fail('Pessoa não encontrada na equipe.'); end if;
    insert into public.cctv_rights values (v, p_tenant, coalesce(d->>'live', 'true') <> 'false', app.ops_yes(d, 'archive'), app.ops_yes(d, 'export'), auth.uid(), app.now()) on conflict (membership_id) do update set live = excluded.live, archive = excluded.archive, export = excluded.export, granted_by = excluded.granted_by, updated_at = excluded.updated_at; return jsonb_build_object('id', v, 'state', 'atualizado');
  elsif p_action = 'clip_revoke' then update public.media_clips set state = 'revogado' where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state <> 'revogado' and (requested_by = auth.uid() or app.has_perm(p_tenant, 'team')) returning id into v; if v is null then perform app.ops_fail('Exportação não encontrada.'); end if; return jsonb_build_object('id', v, 'state', 'revogado');
  end if;
  select * into k from public.gateway_devices where tenant_id = p_tenant and id = app.ops_id(d, 'device_id'); if not found then perform app.ops_fail('Equipamento não encontrado.'); end if;
  if p_action = 'point_link' then v := app.ops_id(d, 'point_id'); if v is null then delete from public.map_point_devices where device_id = k.id; else insert into public.map_point_devices values (k.id, p_tenant, v) on conflict (device_id) do update set point_id = excluded.point_id; end if; return jsonb_build_object('id', k.id);
  elsif p_action = 'maintenance' then insert into public.device_maintenance values (k.id, p_tenant, app.now() + make_interval(mins => app.ops_n(d, 'minutes', 5, 10080, 60)::int), app.ops_s(d, 'reason', 4, 200, 'Motivo'), auth.uid()) on conflict (device_id) do update set until_at = excluded.until_at, reason = excluded.reason, by_user = excluded.by_user; return jsonb_build_object('id', k.id, 'state', 'em_manutencao');
  elsif p_action = 'clip' then
    perform app.require(app.cctv_right(p_tenant, 'export'), 'Sem permissão para exportar gravações.'); perform app.mdm_require_recent_auth(); if not app.fn_ready(k.id, 'arquivo') then perform app.ops_fail('Gravação não homologada ou equipamento indisponível neste canal.'); end if; v := app.ops_id(d, 'incident_id'); if v is not null then select * into i from public.incidents where tenant_id = p_tenant and id = v; if not found then perform app.ops_fail('Ocorrência não encontrada.'); end if; end if;
    if app.archive_gaps(k.id, app.ops_t(d, 'from'), app.ops_t(d, 'until')) = jsonb_build_array(jsonb_build_object('from', app.ops_t(d, 'from'), 'until', app.ops_t(d, 'until'))) then perform app.ops_fail('Não há gravação neste trecho.'); end if;
    insert into public.media_clips (id, tenant_id, device_id, device_name, incident_id, from_at, until_at, reason, code, expires_at, requested_by, created_at) values (p_id, p_tenant, k.id, k.name, v, app.ops_t(d, 'from'), app.ops_t(d, 'until'), app.ops_s(d, 'reason', 10, 300, 'Justificativa'), app.ops_code('EV'), app.now() + interval '24 hours', auth.uid(), app.now()) returning * into c; return jsonb_build_object('id', c.id, 'state', 'autorizado', 'code', c.code, 'expires_at', c.expires_at);
  end if;
  return null;
end $$;
create function public.platform_mosaic_limit(p_tenant uuid, p_tiles int, p_measured int, p_budget int, p_evidence text) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform app.platform_require('modules_manage'); if p_tiles > p_measured then raise exception 'Libere só até a quantidade medida em ensaio.' using errcode = '22023'; end if; if length(btrim(coalesce(p_evidence, ''))) < 8 then raise exception 'Informe a referência da medição.' using errcode = '22023'; end if;
  insert into public.mosaic_limits values (p_tenant, p_tiles, p_budget, p_measured, now(), btrim(p_evidence)) on conflict (tenant_id) do update set max_tiles = excluded.max_tiles, budget_kbps = excluded.budget_kbps, measured_tiles = excluded.measured_tiles, measured_at = excluded.measured_at, evidence = excluded.evidence; perform app.audit(p_tenant, 'media.mosaic_limit', 'tenant', p_tenant::text, jsonb_build_object('tiles', p_tiles, 'measured', p_measured));
end $$;

-- Super Admin: só ficha técnica e limites. Sem imagem, endereço de rede, morador ou evento.
create function public.platform_tenant_equipment(p_tenant uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('modules_manage');
  return jsonb_build_object('mosaic', (select to_jsonb(m) - 'tenant_id' from public.mosaic_limits m where m.tenant_id = p_tenant), 'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'type', d.device_type, 'vendor', d.vendor, 'model', d.model, 'firmware', d.firmware, 'simulated', d.driver = 'simulator', 'functions', (select coalesce(jsonb_agg(jsonb_build_object('fn', f.fn, 'state', f.state, 'protocol', f.protocol, 'channel', f.channel, 'evidence', f.evidence, 'at', f.reviewed_at) order by f.fn), '[]'::jsonb) from public.device_functions f where f.device_id = d.id)) order by d.name), '[]'::jsonb)
    from public.gateway_devices d join public.gateways g on g.id = d.gateway_id and g.status <> 'revoked' where d.tenant_id = p_tenant));
end $$;

-- Imagem parada, bateria e disco: alerta com idade e responsável; a volta encerra e o histórico fica. Sem medição, não há alerta nem zero.
create function app.tick_devices() returns int language plpgsql security definer set search_path = '' as $$
declare t record; n int := 0; stale boolean; a uuid;
begin
  for t in select q.*, d.name, d.device_type, d.homologation_status h, d.state dstate, d.updated_at seen, x.point_id, p.name pname from public.device_telemetry q join public.gateway_devices d on d.id = q.device_id join public.gateways g on g.id = d.gateway_id and g.status <> 'revoked' left join public.map_point_devices x on x.device_id = d.id left join public.map_points p on p.id = x.point_id where app.module_enabled(q.tenant_id, 'cctv') limit 2000 loop
    if exists (select 1 from public.device_maintenance m where m.device_id = t.device_id and m.until_at > app.now()) then continue; end if;
    begin      -- problema em um equipamento não interrompe os outros condomínios
    if t.device_type in ('camera', 'nvr') and t.decoded_at is not null then
      stale := t.decoded_at < app.now() - interval '2 minutes' or t.frozen_since < app.now() - interval '2 minutes' or t.dstate <> 'online'; if stale then
        if not exists (select 1 from public.ops_alerts z where z.tenant_id = t.tenant_id and z.dedupe = 'imagem:' || t.device_id and z.resolved_at is null) then
          perform app.ops_raise(t.tenant_id, 'camera.stale', 'atencao', 'Sem imagem atual: ' || coalesce(t.pname || ' · ', '') || t.name, 'device', t.device_id, 'imagem:' || t.device_id, interval '10 minutes', jsonb_build_object('camera_id', t.device_id, 'point_id', t.point_id, 'image_age', extract(epoch from app.now() - t.decoded_at)::int, 'video', case when t.frozen_since is not null then 'congelada' else 'antiga' end)); n := n + 1;
          select id into a from public.assets where tenant_id = t.tenant_id and device_id = t.device_id and active limit 1; if a is not null then perform app.work_failure(t.tenant_id, 'device:' || t.device_id, 'Sem imagem: ' || t.name, a); end if;
        end if;
      else perform app.ops_clear(t.tenant_id, 'imagem:' || t.device_id, 'Imagem voltou'); end if;
    end if;
    if t.power = 'bateria' then if not exists (select 1 from public.ops_alerts z where z.tenant_id = t.tenant_id and z.dedupe = 'energia:' || t.device_id and z.resolved_at is null) then perform app.ops_raise(t.tenant_id, 'power.battery', 'urgente', 'Equipamento na bateria: ' || t.name, 'device', t.device_id, 'energia:' || t.device_id, interval '10 minutes', jsonb_build_object('battery_pct', t.battery_pct)); n := n + 1; end if; elsif t.power = 'rede' then perform app.ops_clear(t.tenant_id, 'energia:' || t.device_id, 'Energia voltou'); end if;
    exception when others then perform app.audit(t.tenant_id, 'device.tick_failed', 'gateway_device', t.device_id::text, jsonb_build_object('code', sqlstate)); end;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_devices', 12);

select app.ops_seal('device_functions', 'device_telemetry', 'device_archive_ranges', 'device_maintenance', 'map_points', 'map_point_devices', 'device_events', 'device_positions', 'sip_dials', 'cctv_rights', 'media_clips', 'ptz_leases', 'mosaic_limits');
revoke all on function app.fn_ready(uuid, text), app.device_changed(), app.source_changed(), app.device_view(public.gateway_devices), app.command_unknown(), app.cctv_right(uuid, text), app.archive_gaps(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.platform_device_function_review(uuid, uuid, text, text, text, int, text), public.gateway_sync(text, jsonb), public.gateway_rotate(text, text), public.archive_open(uuid, uuid, timestamptz, timestamptz, uuid), public.ptz_control(uuid, uuid, text, uuid, text), public.platform_mosaic_limit(uuid, int, int, int, text), public.platform_tenant_equipment(uuid) from public, anon, authenticated;
grant execute on function public.platform_device_function_review(uuid, uuid, text, text, text, int, text), public.archive_open(uuid, uuid, timestamptz, timestamptz, uuid), public.ptz_control(uuid, uuid, text, uuid, text), public.platform_mosaic_limit(uuid, int, int, int, text), public.platform_tenant_equipment(uuid) to authenticated;
grant execute on function public.gateway_sync(text, jsonb), public.gateway_rotate(text, text) to service_role;

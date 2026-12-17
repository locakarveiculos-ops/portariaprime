-- =============================================================================
-- Evolução V3 · Etapas D e F (banco). Aditiva.
--
-- D) Eventos de Encomendas/Portaria (outbox → consumidores):
--   - consumidor com credencial própria (hash), criado só pela plataforma com motivo; segredo mostrado uma vez;
--     reenvio dos eventos recentes (backfill) opcional na criação;
--   - pull/ack autenticados pela credencial do consumidor (a API não confia no nome do consumidor);
--   - reserva vencida após o limite de tentativas vira dead-letter (antes ficava em loop);
--   - retenção não apaga evento com dead-letter recente (180 dias) — antes a falha sumia em 90 dias;
--   - painel da plataforma: fila por consumidor (pendentes, reservados, dead, mais antigo).
-- F) Gateway v2:
--   - módulo Portaria desligado: heartbeat não entrega comando, pendentes vencem e o gateway recebe "suspenso";
--   - resultado de comando desconhecido NÃO lança 42501 (o agente tratava 403 como revogado e parava): devolve
--     'rejected_unknown' e audita;
--   - comando físico por porteiro só com porters_can_command (padrão: só administração);
--   - gateway Linux (agente Go) pode ser criado; comando continua só para dispositivo SIMULADO;
--   - inventário de câmeras/NVR (ONVIF, RTSP) aceito no heartbeat como 'candidate' (pendente de homologação),
--     sem capacidade de comando e sem credenciais (ficam só no gateway).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- D) Eventos
-- -----------------------------------------------------------------------------
alter table public.event_consumers add column if not exists secret_hash text unique check (secret_hash is null or secret_hash ~ '^[0-9a-f]{64}$');
alter table public.event_consumers add column if not exists last_pull_at timestamptz;
alter table public.event_consumers add column if not exists created_by uuid references auth.users(id) on delete set null;

create or replace function public.event_pull(p_consumer text, p_limit int default 50) returns table
  (event_id uuid, seq bigint, tenant_id uuid, event_type text, schema_version int, aggregate_id uuid, correlation_id uuid, occurred_at timestamptz, payload jsonb, attempts int)
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.event_consumers where key = p_consumer and active) then
    raise exception 'Consumidor desconhecido ou inativo.' using errcode = '42501';
  end if;
  -- Reserva vencida depois do limite de tentativas: dead-letter (o consumidor caiu no meio, repetidamente).
  update public.event_deliveries d set status = 'dead', lease_until = null, last_error = coalesce(d.last_error, 'reserva vencida sem ack')
   where d.consumer_key = p_consumer and d.status = 'leased' and d.lease_until < now() and d.attempts >= 6;
  return query
  with due as (
    select d.event_id from public.event_deliveries d
     where d.consumer_key = p_consumer
       and ((d.status = 'pending' and d.next_attempt_at <= now()) or (d.status = 'leased' and d.lease_until < now()))
     order by d.next_attempt_at limit least(greatest(coalesce(p_limit, 50), 1), 500) for update skip locked),
  upd as (
    update public.event_deliveries d set status = 'leased', attempts = d.attempts + 1, lease_until = now() + interval '2 minutes'
      from due where d.consumer_key = p_consumer and d.event_id = due.event_id returning d.event_id, d.attempts)
  select e.id, e.seq, e.tenant_id, e.event_type, e.schema_version, e.aggregate_id, e.correlation_id, e.occurred_at, e.payload, upd.attempts
    from upd join public.domain_events e on e.id = upd.event_id order by e.seq;
end $$;

create or replace function public.event_retention(p_limit int default 5000) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.domain_events e where e.id in (
    select x.id from public.domain_events x where x.occurred_at < now() - interval '90 days'
       and not exists (select 1 from public.event_deliveries d where d.event_id = x.id and d.status in ('pending', 'leased'))
       -- dead-letter fica 180 dias para análise e reprocessamento
       and not (x.occurred_at >= now() - interval '180 days' and exists (select 1 from public.event_deliveries d where d.event_id = x.id and d.status = 'dead'))
     limit least(greatest(coalesce(p_limit, 5000), 1), 50000));
  get diagnostics n = row_count;
  return n;
end $$;

-- Autenticação do consumidor pela própria credencial (hash), nunca pelo nome.
create or replace function app.event_consumer_check(p_key text, p_secret_hash text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_secret_hash, '') !~ '^[0-9a-f]{64}$'
     or not exists (select 1 from public.event_consumers where key = p_key and active and secret_hash = p_secret_hash) then
    raise exception 'Consumidor não autorizado.' using errcode = '42501';
  end if;
  update public.event_consumers set last_pull_at = now() where key = p_key;
end $$;

create or replace function public.event_pull_auth(p_key text, p_secret_hash text, p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform app.event_consumer_check(p_key, p_secret_hash);
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.seq) from public.event_pull(p_key, p_limit) x), '[]'::jsonb);
end $$;

create or replace function public.event_ack_auth(p_key text, p_secret_hash text, p_event uuid, p_ok boolean, p_error text default null) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform app.event_consumer_check(p_key, p_secret_hash);
  return public.event_ack(p_key, p_event, p_ok, p_error);
end $$;

/** Plataforma: cria consumidor (segredo devolvido UMA vez), com escopo de condomínio opcional e backfill limitado. */
create or replace function public.platform_event_consumer_create(p_key text, p_description text, p_types text[], p_tenant uuid,
  p_backfill_hours int, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n int := 0; v_secret text := app.random_token();
begin
  perform app.platform_require('modules_manage');
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo (mín. 5 caracteres).' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_types) t where t !~ '^[a-z_]+\.[a-z_]+\.v[0-9]+$') then raise exception 'Tipo de evento inválido.' using errcode = '22023'; end if;
  insert into public.event_consumers (key, description, event_types, tenant_id, secret_hash, created_by)
  values (p_key, btrim(p_description), p_types, p_tenant, app.sha256_hex(v_secret), auth.uid());
  if coalesce(p_backfill_hours, 0) > 0 then
    insert into public.event_deliveries (consumer_key, event_id)
    select p_key, e.id from public.domain_events e
     where e.occurred_at > now() - make_interval(hours => least(p_backfill_hours, 168)) and e.event_type = any (p_types)
       and (p_tenant is null or e.tenant_id = p_tenant)
    on conflict do nothing;
    get diagnostics n = row_count;
  end if;
  insert into public.audit_logs (tenant_id, actor_id, action, target_type, target_id, data)
  values (p_tenant, auth.uid(), 'event.consumer_created', 'event_consumer', p_key,
    jsonb_build_object('types', p_types, 'backfill', n, 'reason', btrim(p_reason)));
  -- Segredo só aparece aqui (uma vez); o banco guarda o hash.
  return jsonb_build_object('key', p_key, 'secret', v_secret, 'backfilled', n);
exception when unique_violation then raise exception 'Já existe um consumidor com esse nome.' using errcode = 'P0001';
          when check_violation then raise exception 'Nome ou descrição inválidos.' using errcode = '22023';
end $$;

create or replace function public.platform_event_consumer_set(p_key text, p_active boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform app.platform_require('modules_manage');
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo (mín. 5 caracteres).' using errcode = '22023'; end if;
  update public.event_consumers set active = p_active where key = p_key;
  if not found then raise exception 'Consumidor não encontrado.' using errcode = 'P0002'; end if;
  insert into public.audit_logs (tenant_id, actor_id, action, target_type, target_id, data)
  values (null, auth.uid(), case when p_active then 'event.consumer_enabled' else 'event.consumer_disabled' end, 'event_consumer', p_key,
    jsonb_build_object('reason', btrim(p_reason)));
end $$;

/** Painel: saúde da fila por consumidor + volume de eventos sem consumidor (só números). */
create or replace function public.platform_event_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('tenants');
  return jsonb_build_object(
    'events_total', (select count(*) from public.domain_events),
    'events_by_type', (select coalesce(jsonb_object_agg(event_type, n), '{}'::jsonb) from (select event_type, count(*) n from public.domain_events group by 1) x),
    'consumers', (select coalesce(jsonb_agg(jsonb_build_object('key', c.key, 'description', c.description, 'active', c.active, 'tenant_id', c.tenant_id,
        'event_types', c.event_types, 'last_pull_at', c.last_pull_at, 'has_credential', c.secret_hash is not null,
        'pending', (select count(*) from public.event_deliveries d where d.consumer_key = c.key and d.status = 'pending'),
        'leased', (select count(*) from public.event_deliveries d where d.consumer_key = c.key and d.status = 'leased'),
        'dead', (select count(*) from public.event_deliveries d where d.consumer_key = c.key and d.status = 'dead'),
        'oldest_pending', (select min(e.occurred_at) from public.event_deliveries d join public.domain_events e on e.id = d.event_id
                            where d.consumer_key = c.key and d.status in ('pending', 'leased'))) order by c.key), '[]'::jsonb)
      from public.event_consumers c));
end $$;

-- -----------------------------------------------------------------------------
-- F) Gateway v2
-- -----------------------------------------------------------------------------
alter table public.gateways add column if not exists suspended_at timestamptz;

create or replace function public.gateway_create(p_tenant uuid, p_name text, p_kind text default 'simulator') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_code text := upper(substr(app.random_token(), 1, 10)); g public.gateways;
begin
  perform app.require_module(p_tenant, 'concierge');
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  perform app.mdm_require_recent_auth();
  -- Linux = agente Go (gateway/agent). Comando continua restrito a dispositivo simulado até homologação.
  if coalesce(p_kind, 'simulator') not in ('simulator', 'linux') then
    raise exception 'Tipo de gateway indisponível nesta fase.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gateways where tenant_id = p_tenant and (status in ('online', 'offline')
        or (status = 'pending' and pair_expires_at > app.now()))) >= 5 then
    raise exception 'Limite de 5 gateways por condomínio.' using errcode = 'P0001';
  end if;
  insert into public.gateways (tenant_id, name, kind, pair_code_hash, pair_expires_at, created_by)
  values (p_tenant, btrim(p_name), coalesce(p_kind, 'simulator'), app.sha256_hex(v_code), app.now() + interval '15 minutes', auth.uid())
  returning * into g;
  perform app.audit(p_tenant, 'gateway.created', 'gateway', g.id::text, jsonb_build_object('kind', g.kind));
  return jsonb_build_object('id', g.id, 'pair_code', v_code, 'expires_at', g.pair_expires_at);
end $$;

create or replace function public.gateway_heartbeat(p_secret_hash text, p_clock timestamptz, p_devices jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.gateways; d jsonb; v_prev text; v_cmds jsonb; v_on boolean; v_drv text; v_caps text[];
begin
  select * into g from public.gateways where secret_hash = p_secret_hash and status <> 'revoked' for update;
  if not found then raise exception 'Gateway não autorizado.' using errcode = '42501'; end if;
  v_prev := g.status;
  v_on := app.module_enabled(g.tenant_id, 'concierge');
  update public.gateways set status = 'online', last_seen_at = now(), suspended_at = case when v_on then null else coalesce(suspended_at, now()) end,
         clock_drift_ms = least(greatest((extract(epoch from (p_clock - now())) * 1000)::bigint, -2147483647), 2147483647)::int where id = g.id;
  if v_prev <> 'online' then
    perform app.emit_event(g.tenant_id, 'gateway.status_changed.v1', 'gateway', g.id, jsonb_build_object('gateway_id', g.id, 'status', 'online'),
      'gateway.status_changed.v1:' || g.id || ':online:' || floor(extract(epoch from now()) / 60)::text);
  end if;
  for d in select * from jsonb_array_elements(case when jsonb_typeof(p_devices) = 'array' then p_devices else '[]'::jsonb end) limit 50 loop
    v_drv := d->>'driver';
    continue when coalesce(v_drv, '') not in ('simulator', 'onvif', 'rtsp')
      or coalesce(d->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(d->>'device_type', '') not in ('camera', 'nvr', 'access_point', 'intercom', 'sensor')
      or (v_drv <> 'simulator' and d->>'device_type' not in ('camera', 'nvr'))      -- real: só inventário de vídeo
      or coalesce(d->>'state', 'unknown') not in ('online', 'offline', 'unknown', 'error')
      or coalesce(d->>'has_physical_sensor', 'false') not in ('true', 'false')
      or (d ? 'capabilities' and jsonb_typeof(d->'capabilities') <> 'array');
    -- Real (ONVIF/RTSP): nunca comandável; só capacidades de vídeo declaradas e homologação 'candidate'.
    v_caps := coalesce(array(select jsonb_array_elements_text(d->'capabilities')), '{}');
    if v_drv <> 'simulator' then v_caps := array(select c from unnest(v_caps) c where c in ('stream', 'snapshot', 'ptz_status', 'events')); end if;
    insert into public.gateway_devices as x (id, tenant_id, gateway_id, name, device_type, driver, capabilities, has_physical_sensor, state, vendor, model, firmware, homologation_status)
    values ((d->>'id')::uuid, g.tenant_id, g.id, left(coalesce(d->>'name', 'Dispositivo'), 60), d->>'device_type', v_drv, v_caps,
            case when v_drv = 'simulator' then coalesce((d->>'has_physical_sensor')::boolean, false) else false end,
            coalesce(d->>'state', 'unknown'),
            case when v_drv = 'simulator' then 'Portaria Prime' else left(nullif(btrim(d->>'vendor'), ''), 40) end,
            case when v_drv = 'simulator' then 'Simulador' else left(nullif(btrim(d->>'model'), ''), 60) end,
            case when v_drv = 'simulator' then null else left(nullif(btrim(d->>'firmware'), ''), 40) end,
            case when v_drv = 'simulator' then 'simulated' else 'candidate' end)
    on conflict (id) do update set state = excluded.state, capabilities = excluded.capabilities, has_physical_sensor = excluded.has_physical_sensor,
      vendor = excluded.vendor, model = excluded.model, firmware = excluded.firmware, updated_at = now()
      where x.tenant_id = g.tenant_id and x.gateway_id = g.id and x.driver = excluded.driver;
  end loop;
  update public.access_commands set status = 'expired' where gateway_id = g.id and status in ('requested', 'sent') and expires_at <= now();
  if not v_on then
    -- Módulo desligado: nada é entregue; o que estava pendente vence.
    update public.access_commands set status = 'expired', result_detail = 'módulo Portaria desligado'
     where gateway_id = g.id and status in ('requested', 'sent');
    return jsonb_build_object('gateway_id', g.id, 'commands', '[]'::jsonb, 'suspended', true);
  end if;
  with sent as (update public.access_commands x set status = 'sent' where x.gateway_id = g.id and x.status = 'requested' returning x.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'device_id', c.device_id, 'action', c.action, 'seq', c.seq, 'nonce', c.nonce,
      'expires_at', c.expires_at, 'simulated', c.simulated) order by c.seq), '[]'::jsonb) into v_cmds from sent c;
  return jsonb_build_object('gateway_id', g.id, 'commands', v_cmds, 'suspended', false);
end $$;

create or replace function public.access_command_request(p_tenant uuid, p_device uuid, p_action text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d public.gateway_devices; g public.gateways; c public.access_commands; cfg public.concierge_settings := app.concierge_cfg(p_tenant);
begin
  perform app.require_module(p_tenant, 'concierge');
  perform app.require(app.is_staff(p_tenant));
  -- Comando físico: administração; porteiro só se o síndico permitir (padrão: não).
  perform app.require(app.is_admin(p_tenant) or cfg.porters_can_command, 'Comando de acesso pela portaria não está liberado pelo síndico.');
  perform app.mdm_require_recent_auth();
  select * into d from public.gateway_devices where tenant_id = p_tenant and id = p_device;
  if not found then raise exception 'Dispositivo não encontrado.' using errcode = 'P0002'; end if;
  if d.homologation_status <> 'simulated' then
    raise exception 'Comando físico indisponível: dispositivo não homologado nesta fase (pending_hardware).' using errcode = 'P0001';
  end if;
  if p_action not in ('pulse_open', 'read_state') or not (p_action = any (d.capabilities)) then
    raise exception 'Ação não suportada por este dispositivo.' using errcode = '22023';
  end if;
  select * into g from public.gateways where tenant_id = p_tenant and id = d.gateway_id for update;
  if g.status = 'revoked' then raise exception 'Gateway revogado.' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Informe o motivo.' using errcode = '22023'; end if;
  insert into public.access_commands (tenant_id, gateway_id, device_id, action, seq, nonce, reason, expires_at, requested_by, simulated)
  values (p_tenant, g.id, d.id, p_action, coalesce((select max(seq) from public.access_commands where gateway_id = g.id), g.last_seq) + 1,
          substr(app.random_token(), 1, 32), btrim(p_reason), app.now() + interval '30 seconds', auth.uid(), true)
  returning * into c;
  perform app.emit_event(p_tenant, 'access.command_requested.v1', 'access_command', c.id,
    jsonb_build_object('command_id', c.id, 'device_id', d.id, 'action', c.action, 'simulated', true), 'access.command_requested.v1:' || c.id);
  perform app.audit(p_tenant, 'access.command_requested', 'access_command', c.id::text, jsonb_build_object('action', c.action, 'simulated', true));
  return jsonb_build_object('id', c.id, 'seq', c.seq, 'status', c.status, 'expires_at', c.expires_at, 'simulated', true);
end $$;

create or replace function public.gateway_command_result(p_secret_hash text, p_command uuid, p_seq bigint, p_nonce text, p_result text, p_detail text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare g public.gateways; c public.access_commands; d public.gateway_devices; v_status text;
begin
  select * into g from public.gateways where secret_hash = p_secret_hash and status <> 'revoked' for update;
  if not found then raise exception 'Gateway não autorizado.' using errcode = '42501'; end if;
  select * into c from public.access_commands where id = p_command and gateway_id = g.id for update;
  if not found then
    -- Antes: exceção 42501 → HTTP 403 → o agente entendia "revogado" e parava. Agora: recusa auditada, sem lançar.
    perform app.audit(g.tenant_id, 'access.command_rejected', 'gateway', g.id::text, jsonb_build_object('why', 'unknown_command'));
    return 'rejected_unknown';
  end if;
  if c.nonce <> coalesce(p_nonce, '') or c.seq <> p_seq then
    perform app.audit(g.tenant_id, 'access.command_rejected', 'access_command', c.id::text, jsonb_build_object('why', 'signature'));
    return 'rejected_signature';
  end if;
  if c.status not in ('requested', 'sent') then
    perform app.audit(g.tenant_id, 'access.command_rejected', 'access_command', c.id::text, jsonb_build_object('why', 'replay'));
    return 'rejected_replay';
  end if;
  if c.expires_at <= now() then
    update public.access_commands set status = 'unknown', result_detail = left(coalesce('tardio: ' || p_detail, 'resultado após o prazo'), 200) where id = c.id;
    perform app.audit(g.tenant_id, 'access.command_late_result', 'access_command', c.id::text, jsonb_build_object('result', p_result));
    return 'expired';
  end if;
  select * into d from public.gateway_devices where id = c.device_id;
  v_status := case p_result when 'acknowledged' then 'acknowledged'
                            when 'physically_confirmed' then case when d.has_physical_sensor then 'physically_confirmed' else 'unknown' end
                            when 'failed' then 'failed' else 'unknown' end;
  update public.access_commands set status = v_status,
         acknowledged_at = case when v_status in ('acknowledged', 'physically_confirmed') then coalesce(acknowledged_at, now()) end,
         confirmed_at = case when v_status = 'physically_confirmed' then now() end, result_detail = left(p_detail, 200)
   where id = c.id;
  update public.gateways set last_seq = greatest(last_seq, c.seq), last_seen_at = now() where id = g.id;
  perform app.emit_event(g.tenant_id, case v_status when 'physically_confirmed' then 'access.physically_confirmed.v1'
      when 'acknowledged' then 'access.device_acknowledged.v1' else 'access.command_failed.v1' end,
    'access_command', c.id, jsonb_build_object('command_id', c.id, 'status', v_status, 'simulated', c.simulated), 'access.result.v1:' || c.id);
  return v_status;
end $$;

-- Inventário de câmeras para a tela (estado e homologação reais; sem URL nem credencial).
create or replace function public.camera_inventory(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.is_staff(p_tenant));
  perform app.require_module(p_tenant, 'concierge');
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'device_type', d.device_type, 'driver', d.driver,
      'vendor', d.vendor, 'model', d.model, 'firmware', d.firmware, 'capabilities', d.capabilities, 'state', d.state,
      'homologation', d.homologation_status, 'gateway', g.name, 'gateway_status', g.status, 'updated_at', d.updated_at) order by d.name)
    from public.gateway_devices d join public.gateways g on g.id = d.gateway_id
   where d.tenant_id = p_tenant and d.device_type in ('camera', 'nvr') and g.status <> 'revoked'), '[]'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
-- Permissões
-- -----------------------------------------------------------------------------
revoke all on function app.event_consumer_check(text, text) from public, anon, authenticated;
revoke all on function public.event_pull_auth(text, text, int), public.event_ack_auth(text, text, uuid, boolean, text),
  public.platform_event_consumer_create(text, text, text[], uuid, int, text), public.platform_event_consumer_set(text, boolean, text),
  public.platform_event_overview(), public.camera_inventory(uuid) from public, anon;
revoke all on function public.event_pull_auth(text, text, int), public.event_ack_auth(text, text, uuid, boolean, text) from authenticated;
grant execute on function public.event_pull_auth(text, text, int), public.event_ack_auth(text, text, uuid, boolean, text) to service_role;
grant execute on function public.platform_event_consumer_create(text, text, text[], uuid, int, text), public.platform_event_consumer_set(text, boolean, text),
  public.platform_event_overview(), public.camera_inventory(uuid) to authenticated;

-- =============================================================================
-- Evolução V3 · Prime Portaria + Visitantes (aditiva, sobre P0/P1).
--
-- Estabilização (achados da auditoria 09_AUDITORIA_ATUAL.md):
--  B1. Morador não lê por REST as entradas NEGADAS da própria unidade (nome de pessoa bloqueada vazava pela policy).
--  B2. Entrada: idempotência também sob concorrência (dois pedidos com a mesma chave → replay, não erro cru);
--      a mesma pessoa não entra duas vezes sem saída; condomínio com acesso restrito não registra NOVAS entradas
--      (mesma regra de Encomendas: recebimento novo bloqueado, saída/retirada sempre permitidas).
--  B3. "Dentro do condomínio" conta toda visita aberta (antes sumia após 24 h) e sinaliza permanência excedida.
--  B4. Saída idempotente também na auditoria (repetir não gera nova linha).
--
-- Portaria + Visitantes:
--  C1. Convite com dias da semana e faixa de horário (prestador recorrente), placa do veículo e canal de autorização.
--  C2. Veículos por unidade (módulo 'garage', cadastro sem hardware) e placa na visita.
--  C3. Turnos da portaria com passagem de plantão (nota, resumo, recebimento) — não bloqueia operação.
--  C4. Painel ao vivo (concierge_live), resumo da unidade (unit_brief) e busca única (concierge_search).
--  C5. Histórico com filtro por tipo e quem registrou (para exportar CSV).
--  C6. Retenção LGPD configurável: visitas antigas anonimizadas, convites/cadastros antigos removidos.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Configuração: permanência máxima, retenção e comando físico por porteiro
-- -----------------------------------------------------------------------------
alter table public.concierge_settings add column if not exists max_stay_hours int not null default 12 check (max_stay_hours between 1 and 72);
alter table public.concierge_settings add column if not exists retention_days int not null default 365 check (retention_days between 30 and 1825);
alter table public.concierge_settings add column if not exists porters_can_command boolean not null default false;

create or replace function app.concierge_cfg(p_tenant uuid) returns public.concierge_settings
language plpgsql stable security definer set search_path = '' as $$
declare v public.concierge_settings;
begin
  select * into v from public.concierge_settings where tenant_id = p_tenant;
  if not found then
    v.tenant_id := p_tenant; v.pass_default_hours := 24; v.pass_max_days := 30; v.pass_max_uses := 5;
    v.require_document := false; v.residents_can_invite := true; v.notify_resident_on_arrival := true; v.updated_at := now();
    v.max_stay_hours := 12; v.retention_days := 365; v.porters_can_command := false;
  end if;
  return v;
end $$;

create or replace function public.concierge_settings_save(p_tenant uuid, p_cfg jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.concierge_settings; c public.concierge_settings := app.concierge_cfg(p_tenant);
begin
  perform app.require_module(p_tenant, 'visitors');
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  if coalesce(jsonb_typeof(p_cfg), '') <> 'object' then raise exception 'Configuração inválida.' using errcode = '22023'; end if;
  insert into public.concierge_settings as s (tenant_id, pass_default_hours, pass_max_days, pass_max_uses, require_document,
    residents_can_invite, notify_resident_on_arrival, max_stay_hours, retention_days, porters_can_command, updated_by, updated_at)
  values (p_tenant, coalesce((p_cfg->>'pass_default_hours')::int, c.pass_default_hours), coalesce((p_cfg->>'pass_max_days')::int, c.pass_max_days),
          coalesce((p_cfg->>'pass_max_uses')::int, c.pass_max_uses), coalesce((p_cfg->>'require_document')::boolean, c.require_document),
          coalesce((p_cfg->>'residents_can_invite')::boolean, c.residents_can_invite),
          coalesce((p_cfg->>'notify_resident_on_arrival')::boolean, c.notify_resident_on_arrival),
          coalesce((p_cfg->>'max_stay_hours')::int, c.max_stay_hours), coalesce((p_cfg->>'retention_days')::int, c.retention_days),
          coalesce((p_cfg->>'porters_can_command')::boolean, c.porters_can_command), auth.uid(), now())
  on conflict (tenant_id) do update set pass_default_hours = excluded.pass_default_hours, pass_max_days = excluded.pass_max_days,
    pass_max_uses = excluded.pass_max_uses, require_document = excluded.require_document, residents_can_invite = excluded.residents_can_invite,
    notify_resident_on_arrival = excluded.notify_resident_on_arrival, max_stay_hours = excluded.max_stay_hours,
    retention_days = excluded.retention_days, porters_can_command = excluded.porters_can_command,
    updated_by = excluded.updated_by, updated_at = now()
  returning * into v;
  perform app.audit(p_tenant, 'concierge.settings_saved', 'tenant', p_tenant::text, to_jsonb(v) - 'updated_by' - 'tenant_id' - 'updated_at');
  return to_jsonb(v) - 'updated_by' - 'tenant_id';
exception when invalid_text_representation or numeric_value_out_of_range or check_violation then
  raise exception 'Valores fora do permitido.' using errcode = '22023';
end $$;

-- -----------------------------------------------------------------------------
-- Placas (Mercosul AAA1A23 ou antiga AAA1234), canal de autorização, janela do convite
-- -----------------------------------------------------------------------------
create or replace function app.norm_plate(p text) returns text
language sql immutable set search_path = '' as $$
  select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '')
$$;

create or replace function app.valid_plate(p text) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or p ~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$'
$$;

alter table public.visitor_passes add column if not exists allowed_weekdays smallint[]
  check (allowed_weekdays is null or (cardinality(allowed_weekdays) between 1 and 7 and allowed_weekdays <@ array[0,1,2,3,4,5,6]::smallint[]));
alter table public.visitor_passes add column if not exists time_from time;
alter table public.visitor_passes add column if not exists time_until time;
alter table public.visitor_passes add column if not exists vehicle_plate text check (app.valid_plate(vehicle_plate));
do $$ begin
  alter table public.visitor_passes add constraint visitor_passes_time_window_chk
    check ((time_from is null) = (time_until is null) and (time_from is null or time_from <> time_until));
exception when duplicate_object then null; end $$;

alter table public.visitor_visits add column if not exists vehicle_plate text check (app.valid_plate(vehicle_plate));
alter table public.visitor_visits add column if not exists authorization_channel text
  check (authorization_channel is null or authorization_channel in ('qr', 'interfone', 'app', 'whatsapp', 'telefone', 'presencial', 'lista'));
alter table public.visitor_visits add column if not exists anonymized_at timestamptz;
create index if not exists visitor_visits_plate_idx on public.visitor_visits (tenant_id, vehicle_plate) where vehicle_plate is not null;

-- O morador lê só as colunas já liberadas no P1 (placa e canal ficam nas RPCs).
-- B1: e nunca as entradas negadas (o nome de quem foi bloqueado é dado da administração).
drop policy if exists visitor_visits_select on public.visitor_visits;
create policy visitor_visits_select on public.visitor_visits for select to authenticated
  using (app.module_enabled(tenant_id, 'visitors')
         and (app.is_staff(tenant_id) or (app.is_unit_member(tenant_id, unit_id) and not denied)));

-- Hora local do condomínio (dia da semana 0 = domingo).
create or replace function app.tenant_local(p_tenant uuid) returns timestamp
language sql stable security definer set search_path = '' as $$
  select app.now() at time zone coalesce((select timezone from public.tenants where id = p_tenant), 'America/Sao_Paulo')
$$;

-- Convite dentro da janela recorrente? (null = sem restrição)
create or replace function app.pass_window_ok(p public.visitor_passes, p_local timestamp) returns boolean
language sql immutable set search_path = '' as $$
  select (p.allowed_weekdays is null or extract(dow from p_local)::smallint = any (p.allowed_weekdays))
     and (p.time_from is null
          or (p.time_from < p.time_until and p_local::time >= p.time_from and p_local::time < p.time_until)
          or (p.time_from > p.time_until and (p_local::time >= p.time_from or p_local::time < p.time_until)))
$$;

create or replace function app.pass_window_text(p public.visitor_passes) returns text
language sql immutable set search_path = '' as $$
  select nullif(concat_ws(' · ',
    case when p.allowed_weekdays is not null then (select string_agg((array['dom','seg','ter','qua','qui','sex','sáb'])[d + 1], ', ' order by d)
                                                     from unnest(p.allowed_weekdays) d) end,
    case when p.time_from is not null then to_char(p.time_from, 'HH24:MI') || '–' || to_char(p.time_until, 'HH24:MI') end), '')
$$;

-- -----------------------------------------------------------------------------
-- C1. Convite com janela recorrente e placa (mesma regra de configuração do P1)
-- -----------------------------------------------------------------------------
drop function if exists public.visitor_pass_create(uuid, uuid, text, text, timestamptz, timestamptz, int, text, text);
create function public.visitor_pass_create(p_tenant uuid, p_unit uuid, p_name text, p_kind text default 'visita',
  p_valid_from timestamptz default null, p_valid_until timestamptz default null, p_max_uses int default 1,
  p_document_last4 text default null, p_notes text default null, p_weekdays smallint[] default null,
  p_time_from time default null, p_time_until time default null, p_vehicle_plate text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_tok text := app.random_token(); v public.visitor_passes; v_from timestamptz := coalesce(p_valid_from, app.now());
        cfg public.concierge_settings := app.concierge_cfg(p_tenant); v_until timestamptz; v_staff boolean;
        v_plate text := app.norm_plate(p_vehicle_plate); v_days smallint[];
begin
  perform app.require_module(p_tenant, 'visitors');
  v_staff := app.is_staff(p_tenant);
  perform app.require(app.is_unit_member(p_tenant, p_unit) or v_staff, 'Sem permissão para convidar para esta unidade.');
  perform app.require(v_staff or cfg.residents_can_invite, 'Neste condomínio, convites são feitos pela portaria.');
  perform app.require(app.can_operate(p_tenant), 'Condomínio com acesso restrito: novos convites indisponíveis.');
  if not exists (select 1 from public.units where tenant_id = p_tenant and id = p_unit and active) then
    raise exception 'Unidade não encontrada.' using errcode = 'P0002';
  end if;
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'Informe o nome do visitante.' using errcode = '22023'; end if;
  if cfg.require_document and nullif(btrim(p_document_last4), '') is null then
    raise exception 'Este condomínio exige os 4 últimos dígitos do documento do visitante.' using errcode = '22023';
  end if;
  if not app.valid_plate(v_plate) then raise exception 'Placa inválida. Use o formato AAA1A23 ou AAA1234.' using errcode = '22023'; end if;
  if (p_time_from is null) <> (p_time_until is null) or (p_time_from is not null and p_time_from = p_time_until) then
    raise exception 'Informe início e fim do horário permitido (diferentes).' using errcode = '22023';
  end if;
  select array_agg(distinct d order by d) into v_days from unnest(p_weekdays) d;
  if v_days is not null and not (v_days <@ array[0,1,2,3,4,5,6]::smallint[]) then
    raise exception 'Dias da semana inválidos.' using errcode = '22023';
  end if;
  v_until := coalesce(p_valid_until, v_from + make_interval(hours => cfg.pass_default_hours));
  if v_until > v_from + make_interval(days => cfg.pass_max_days) then
    raise exception 'Validade máxima neste condomínio: % dia(s).', cfg.pass_max_days using errcode = '22023';
  end if;
  if coalesce(p_max_uses, 1) > cfg.pass_max_uses then
    raise exception 'Máximo de % entrada(s) por convite neste condomínio.', cfg.pass_max_uses using errcode = '22023';
  end if;
  if (select count(*) from public.visitor_passes where tenant_id = p_tenant and unit_id = p_unit and status = 'active' and valid_until > app.now()) >= 50 then
    raise exception 'Limite de 50 convites ativos por unidade.' using errcode = 'P0001';
  end if;
  insert into public.visitor_passes (tenant_id, unit_id, visitor_name, kind, document_last4, notes, valid_from, valid_until, max_uses, token_hash, created_by,
                                     allowed_weekdays, time_from, time_until, vehicle_plate)
  values (p_tenant, p_unit, regexp_replace(btrim(p_name), '\s+', ' ', 'g'), coalesce(p_kind, 'visita'), nullif(btrim(p_document_last4), ''),
          nullif(btrim(p_notes), ''), v_from, v_until, coalesce(p_max_uses, 1), app.sha256_hex(v_tok), auth.uid(),
          v_days, p_time_from, p_time_until, v_plate)
  returning * into v;
  perform app.emit_event(p_tenant, 'visitor.invited.v1', 'visitor_pass', v.id,
    jsonb_build_object('pass_id', v.id, 'unit_id', v.unit_id, 'kind', v.kind, 'valid_until', v.valid_until), 'visitor.invited.v1:' || v.id);
  perform app.audit(p_tenant, 'visitor.pass_created', 'visitor_pass', v.id::text,
    jsonb_build_object('kind', v.kind, 'max_uses', v.max_uses, 'window', app.pass_window_text(v)));
  return jsonb_build_object('id', v.id, 'qr', 'PV1.' || v_tok, 'valid_from', v.valid_from, 'valid_until', v.valid_until,
    'window', app.pass_window_text(v));
exception when check_violation then raise exception 'Dados do convite inválidos.' using errcode = '22023';
end $$;

-- -----------------------------------------------------------------------------
-- B2 + C1. Entrada completa
-- -----------------------------------------------------------------------------
drop function if exists public.visitor_entry(uuid, text, text, uuid, text, text, text, text, uuid, text, text, text, uuid, boolean);
create function public.visitor_entry(p_tenant uuid, p_idempotency_key text, p_qr text default null, p_unit uuid default null,
  p_name text default null, p_kind text default 'visita', p_authorized_by text default null, p_reason text default null,
  p_profile uuid default null, p_document_last4 text default null, p_company text default null, p_notes text default null,
  p_courier uuid default null, p_confirm_distinct boolean default false, p_vehicle_plate text default null,
  p_channel text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.visitor_passes; r public.visitor_visits; pr public.visitor_profiles; o public.visitor_visits;
        cfg public.concierge_settings := app.concierge_cfg(p_tenant);
        v_method text := case when nullif(btrim(p_qr), '') is null then 'manual' else 'qr' end; v_name text; v_kind text; v_unit uuid;
        v_doc text := nullif(btrim(p_document_last4), ''); v_plate text := app.norm_plate(p_vehicle_plate); v_channel text;
        v_local timestamp := app.tenant_local(p_tenant); v_constraint text;
begin
  perform app.require_module(p_tenant, 'visitors');
  perform app.require(app.is_staff(p_tenant));
  select * into r from public.visitor_visits where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
  if found then return jsonb_build_object('id', r.id, 'replayed', true, 'unit_id', r.unit_id, 'denied', r.denied); end if;
  perform app.require(app.can_operate(p_tenant), 'Condomínio com acesso restrito: novas entradas estão bloqueadas. A saída continua disponível.');
  if not app.valid_plate(v_plate) then raise exception 'Placa inválida. Use o formato AAA1A23 ou AAA1234.' using errcode = '22023'; end if;

  if v_method = 'qr' then
    select * into v from public.visitor_passes where token_hash = app.sha256_hex(regexp_replace(btrim(p_qr), '^PV1\.', '')) for update;
    if not found or v.tenant_id <> p_tenant then raise exception 'Convite não reconhecido neste condomínio.' using errcode = 'P0002'; end if;
    if v.status = 'revoked' then raise exception 'Convite revogado pelo morador.' using errcode = 'P0001'; end if;
    if v.valid_from > app.now() then raise exception 'Convite ainda não começou a valer.' using errcode = 'P0001'; end if;
    if v.valid_until <= app.now() then raise exception 'Convite expirado.' using errcode = 'P0001'; end if;
    if v.uses >= v.max_uses or v.status = 'used' then raise exception 'Convite já utilizado.' using errcode = 'P0001'; end if;
    if not app.pass_window_ok(v, v_local) then
      raise exception 'Convite fora do dia ou horário permitido (%).', app.pass_window_text(v) using errcode = 'P0001', hint = 'window';
    end if;
    if not exists (select 1 from public.units where tenant_id = p_tenant and id = v.unit_id and active)
       or not (exists (select 1 from public.unit_memberships um where um.tenant_id = p_tenant and um.unit_id = v.unit_id
                        and um.user_id = v.created_by and um.status = 'active')
               or exists (select 1 from public.tenant_memberships m where m.tenant_id = p_tenant and m.user_id = v.created_by
                        and m.status = 'active' and m.role in ('admin', 'porteiro'))) then
      raise exception 'Convite sem validade: quem convidou não tem mais vínculo com a unidade.' using errcode = 'P0001';
    end if;
    v_name := v.visitor_name; v_kind := v.kind; v_unit := v.unit_id; v_doc := coalesce(v_doc, v.document_last4);
    v_plate := coalesce(v_plate, v.vehicle_plate); v_channel := 'qr';
  else
    if p_unit is null or not exists (select 1 from public.units where tenant_id = p_tenant and id = p_unit and active) then
      raise exception 'Selecione a unidade.' using errcode = '22023';
    end if;
    if p_profile is not null then
      select * into pr from public.visitor_profiles where tenant_id = p_tenant and id = p_profile;
      if not found then raise exception 'Cadastro não encontrado.' using errcode = 'P0002'; end if;
      v_name := pr.full_name; v_kind := coalesce(p_kind, pr.kind); v_doc := coalesce(v_doc, pr.document_last4);
    else
      v_name := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'); v_kind := coalesce(p_kind, 'visita');
    end if;
    if length(v_name) < 2 then raise exception 'Informe o nome do visitante.' using errcode = '22023'; end if;
    if length(btrim(coalesce(p_authorized_by, ''))) < 2 then raise exception 'Informe quem autorizou a entrada.' using errcode = '22023'; end if;
    v_channel := coalesce(nullif(btrim(p_channel), ''), 'interfone');
    if v_channel not in ('interfone', 'app', 'whatsapp', 'telefone', 'presencial', 'lista') then
      raise exception 'Canal de autorização inválido.' using errcode = '22023';
    end if;
    v_unit := p_unit;
  end if;
  if cfg.require_document and v_doc is null then
    raise exception 'Este condomínio exige os 4 últimos dígitos do documento do visitante.' using errcode = '22023';
  end if;
  if p_courier is not null and not exists (select 1 from public.couriers where tenant_id = p_tenant and id = p_courier) then
    raise exception 'Entregador não encontrado.' using errcode = 'P0002';
  end if;
  if pr.id is null then pr := app.visitor_profile_upsert(p_tenant, v_name, v_kind, v_doc, p_company, p_courier); end if;
  -- Serializa entradas simultâneas da mesma pessoa (duas portarias, dois cliques com chaves diferentes).
  perform 1 from public.visitor_profiles where id = pr.id for update;
  if not pr.blocked and exists (select 1 from public.visitor_profiles b where b.tenant_id = p_tenant and b.blocked and b.id <> pr.id
       and app.norm_text(b.full_name) = app.norm_text(pr.full_name)) then
    if not coalesce(p_confirm_distinct, false) then
      raise exception 'Atenção: há uma pessoa bloqueada com este nome. Confira o documento e confirme que é outra pessoa.' using errcode = 'P0001', hint = 'namesake';
    end if;
    perform app.audit(p_tenant, 'visitor.namesake_confirmed', 'visitor_profile', pr.id::text);
  end if;

  if pr.blocked then
    insert into public.visitor_visits (tenant_id, pass_id, unit_id, visitor_name, kind, method, authorized_by_name, reason, idempotency_key,
                                       checked_in_by, checked_out_at, checked_out_by, profile_id, company, notes, denied, vehicle_plate, authorization_channel)
    values (p_tenant, v.id, v_unit, pr.full_name, v_kind, v_method, nullif(btrim(p_authorized_by), ''), 'Entrada não autorizada (cadastro bloqueado)', p_idempotency_key,
            auth.uid(), now(), auth.uid(), pr.id, coalesce(nullif(btrim(p_company), ''), pr.company), nullif(btrim(p_notes), ''), true, v_plate, v_channel)
    returning * into r;
    perform app.audit(p_tenant, 'visitor.entry_denied', 'visitor_visit', r.id::text, jsonb_build_object('why', 'blocked'));
    perform app.emit_event(p_tenant, 'access.denied.v1', 'visitor_pass', coalesce(v.id, r.id),
      jsonb_build_object('visit_id', r.id, 'unit_id', v_unit, 'why', 'blocked'), 'access.denied.v1:' || r.id);
    return jsonb_build_object('id', r.id, 'replayed', false, 'denied', true, 'reason', pr.blocked_reason, 'visitor_name', pr.full_name);
  end if;

  -- B2: a mesma pessoa não entra de novo sem a saída da visita anterior (evita dois acessos abertos).
  select * into o from public.visitor_visits where tenant_id = p_tenant and profile_id = pr.id and checked_out_at is null and not denied
   order by checked_in_at desc limit 1;
  if found then
    raise exception 'Esta pessoa já está no condomínio (entrada às %, unidade %). Registre a saída antes de uma nova entrada.',
      to_char(o.checked_in_at at time zone coalesce((select timezone from public.tenants where id = p_tenant), 'America/Sao_Paulo'), 'DD/MM HH24:MI'),
      (select app.unit_display(p_tenant, u.block, u.label) from public.units u where u.id = o.unit_id)
      using errcode = 'P0001', hint = 'already_inside';
  end if;

  if v.id is not null then
    update public.visitor_passes set uses = uses + 1, status = case when uses + 1 >= max_uses then 'used' else status end where id = v.id;
  end if;
  insert into public.visitor_visits (tenant_id, pass_id, unit_id, visitor_name, kind, method, authorized_by_name, reason, idempotency_key,
                                     checked_in_by, profile_id, company, notes, vehicle_plate, authorization_channel)
  values (p_tenant, v.id, v_unit, pr.full_name, v_kind, v_method, case when v_method = 'manual' then btrim(p_authorized_by) end,
          nullif(btrim(p_reason), ''), p_idempotency_key, auth.uid(), pr.id, coalesce(nullif(btrim(p_company), ''), pr.company),
          nullif(btrim(p_notes), ''), v_plate, v_channel)
  returning * into r;
  update public.visitor_profiles set visits = visits + 1, last_visit_at = now() where id = pr.id;
  if p_courier is not null then update public.couriers set last_visit_at = now() where tenant_id = p_tenant and id = p_courier; end if;

  perform app.emit_event(p_tenant, 'visitor.arrived.v1', 'visitor_pass', coalesce(r.pass_id, r.id),
    jsonb_build_object('visit_id', r.id, 'pass_id', r.pass_id, 'unit_id', r.unit_id, 'method', r.method, 'kind', r.kind), 'visitor.arrived.v1:' || r.id);
  perform app.emit_event(p_tenant, 'visitor.authorized.v1', 'visitor_pass', coalesce(r.pass_id, r.id),
    jsonb_build_object('visit_id', r.id, 'unit_id', r.unit_id, 'by', r.method, 'channel', r.authorization_channel), 'visitor.authorized.v1:' || r.id);
  perform app.audit(p_tenant, 'visitor.checked_in', 'visitor_visit', r.id::text,
    jsonb_build_object('method', r.method, 'kind', r.kind, 'channel', r.authorization_channel));
  if cfg.notify_resident_on_arrival and r.kind <> 'entrega' then
    insert into public.notifications (tenant_id, user_id, kind, title, body)
    select p_tenant, um.user_id, 'visitor_arrived', 'Visitante na portaria', r.visitor_name || ' entrou às ' ||
           to_char(r.checked_in_at at time zone coalesce((select timezone from public.tenants where id = p_tenant), 'America/Sao_Paulo'), 'HH24:MI') || '.'
      from public.unit_memberships um where um.tenant_id = p_tenant and um.unit_id = r.unit_id and um.status = 'active';
  end if;
  return jsonb_build_object('id', r.id, 'replayed', false, 'denied', false, 'unit_id', r.unit_id, 'visitor_name', r.visitor_name,
    'method', r.method, 'profile_id', pr.id, 'vehicle_plate', r.vehicle_plate);
exception when unique_violation then
  -- Dois pedidos simultâneos com a mesma chave: o segundo devolve o resultado do primeiro (replay), nunca erro cru.
  get stacked diagnostics v_constraint = constraint_name;
  if v_constraint is distinct from 'visitor_visits_tenant_id_idempotency_key_key' then raise; end if;
  select * into r from public.visitor_visits where tenant_id = p_tenant and idempotency_key = p_idempotency_key;
  return jsonb_build_object('id', r.id, 'replayed', true, 'unit_id', r.unit_id, 'denied', r.denied);
end $$;

-- Assinatura do P0 preservada.
create or replace function public.visitor_check_in(p_tenant uuid, p_idempotency_key text, p_qr text default null, p_unit uuid default null,
  p_name text default null, p_kind text default 'visita', p_authorized_by text default null, p_reason text default null) returns jsonb
language sql security definer set search_path = '' as $$
  select public.visitor_entry(p_tenant, p_idempotency_key, p_qr, p_unit, p_name, p_kind, p_authorized_by, p_reason)
$$;

-- B4. Saída idempotente (repetir não gera nova linha de auditoria). Continua sem exigir módulo nem assinatura ativa.
create or replace function public.visitor_check_out(p_tenant uuid, p_visit uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.visitor_visits;
begin
  perform app.require(app.is_staff(p_tenant));
  select * into r from public.visitor_visits where tenant_id = p_tenant and id = p_visit for update;
  if not found then raise exception 'Visita não encontrada.' using errcode = 'P0002'; end if;
  if r.checked_out_at is not null then return jsonb_build_object('id', r.id, 'checked_out_at', r.checked_out_at, 'replayed', true); end if;
  update public.visitor_visits set checked_out_at = now(), checked_out_by = auth.uid() where id = r.id returning * into r;
  perform app.audit(p_tenant, 'visitor.checked_out', 'visitor_visit', r.id::text);
  perform app.emit_event(p_tenant, 'visitor.departed.v1', 'visitor_pass', coalesce(r.pass_id, r.id),
    jsonb_build_object('visit_id', r.id, 'unit_id', r.unit_id), 'visitor.departed.v1:' || r.id);
  return jsonb_build_object('id', r.id, 'checked_out_at', r.checked_out_at, 'replayed', false);
end $$;

-- Lista (equipe e morador): acrescenta janela, placa e canal (equipe), sem mudar o que o morador já via.
create or replace function public.visitor_list(p_tenant uuid, p_unit uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := app.is_staff(p_tenant); cfg public.concierge_settings := app.concierge_cfg(p_tenant);
begin
  perform app.require_module(p_tenant, 'visitors');
  perform app.require(v_staff or (p_unit is not null and app.is_unit_member(p_tenant, p_unit)) or (p_unit is null and app.has_role(p_tenant, array['morador'])));
  return jsonb_build_object(
    'passes', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'unit_id', p.unit_id, 'unit', app.unit_display(p_tenant, u.block, u.label),
        'visitor_name', p.visitor_name, 'kind', p.kind, 'notes', p.notes, 'valid_from', p.valid_from, 'valid_until', p.valid_until,
        'uses', p.uses, 'max_uses', p.max_uses, 'status', app.visitor_pass_status(p), 'window', app.pass_window_text(p),
        'vehicle_plate', p.vehicle_plate) order by p.valid_from desc), '[]'::jsonb)
      from (select * from public.visitor_passes x where x.tenant_id = p_tenant and (p_unit is null or x.unit_id = p_unit)
              and (v_staff or app.is_unit_member(p_tenant, x.unit_id))
              and (x.valid_until > app.now() - interval '7 days') order by x.valid_from desc limit 200) p
      join public.units u on u.id = p.unit_id),
    'visits', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'unit_id', v.unit_id, 'unit', app.unit_display(p_tenant, u.block, u.label),
        'visitor_name', v.visitor_name, 'kind', v.kind, 'method', v.method, 'checked_in_at', v.checked_in_at, 'checked_out_at', v.checked_out_at,
        'authorized_by_name', v.authorized_by_name, 'denied', case when v_staff then v.denied end,
        'vehicle_plate', v.vehicle_plate, 'channel', v.authorization_channel,
        'overstay', v.checked_out_at is null and not v.denied and v.checked_in_at < app.now() - make_interval(hours => cfg.max_stay_hours),
        'checked_in_by_name', case when v_staff then (select full_name from public.profiles where id = v.checked_in_by) end)
        order by v.checked_in_at desc), '[]'::jsonb)
      from (select * from public.visitor_visits x where x.tenant_id = p_tenant and (p_unit is null or x.unit_id = p_unit)
              and (v_staff or (app.is_unit_member(p_tenant, x.unit_id) and not x.denied))
              and (x.checked_out_at is null or x.checked_in_at > app.now() - interval '30 days') order by x.checked_in_at desc limit 200) v
      join public.units u on u.id = v.unit_id));
end $$;

-- Equipe com 'approve' lista os bloqueados (tela de bloqueio).
create or replace function public.visitor_blocked_list(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_module(p_tenant, 'visitors');
  perform app.require(app.has_perm(p_tenant, 'approve'), 'Somente quem aprova cadastros vê a lista de bloqueados.');
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'kind', p.kind, 'company', p.company,
      'document_last4', p.document_last4, 'blocked_reason', p.blocked_reason, 'blocked_at', p.blocked_at,
      'blocked_by_name', (select full_name from public.profiles where id = p.blocked_by)) order by p.blocked_at desc)
    from public.visitor_profiles p where p.tenant_id = p_tenant and p.blocked), '[]'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
-- C2. Veículos (módulo 'garage' — cadastro; leitura de placas por câmera exige equipamento homologado)
-- -----------------------------------------------------------------------------
update public.module_catalog set available = true, requires_hardware = false, phase = 'P1',
  description = 'Veículos e placas por unidade, placa na entrada de visitantes e busca na portaria. Leitura automática de placas exige equipamento homologado.'
 where key = 'garage';

create table if not exists public.vehicles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  unit_id uuid,
  plate text not null check (app.valid_plate(plate) and plate is not null),
  owner_kind text not null default 'morador' check (owner_kind in ('morador', 'visitante', 'prestador', 'condominio')),
  model text check (model is null or length(model) <= 60),
  color text check (color is null or length(color) <= 30),
  notes text check (notes is null or length(notes) <= 200),
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade,
  check (owner_kind = 'condominio' or unit_id is not null)
);
create unique index if not exists vehicles_plate_uq on public.vehicles (tenant_id, plate) where active;
create index if not exists vehicles_unit_idx on public.vehicles (tenant_id, unit_id) where active;
alter table public.vehicles enable row level security;
revoke all on public.vehicles from public, anon, authenticated;
grant all on public.vehicles to service_role;

create or replace function public.vehicle_list(p_tenant uuid, p_unit uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := app.is_staff(p_tenant);
begin
  perform app.require_module(p_tenant, 'garage');
  perform app.require(v_staff or (p_unit is not null and app.is_unit_member(p_tenant, p_unit)), 'Sem permissão para ver estes veículos.');
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'unit_id', x.unit_id, 'unit', app.unit_display(p_tenant, u.block, u.label),
      'plate', x.plate, 'owner_kind', x.owner_kind, 'model', x.model, 'color', x.color, 'notes', case when v_staff then x.notes end)
      order by u.block, u.label, x.plate)
    from public.vehicles x left join public.units u on u.id = x.unit_id
   where x.tenant_id = p_tenant and x.active and (p_unit is null or x.unit_id = p_unit)), '[]'::jsonb);
end $$;

-- Morador cadastra veículos da própria unidade (até 6); equipe com 'settings' cadastra qualquer um.
create or replace function public.vehicle_save(p_tenant uuid, p_id uuid, p_unit uuid, p_plate text, p_model text default null,
  p_color text default null, p_owner_kind text default 'morador', p_notes text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.vehicles; v_plate text := app.norm_plate(p_plate); v_admin boolean := app.has_perm(p_tenant, 'settings');
begin
  perform app.require_module(p_tenant, 'garage');
  perform app.require(v_admin or (p_unit is not null and app.is_unit_member(p_tenant, p_unit) and coalesce(p_owner_kind, 'morador') = 'morador'),
    'Sem permissão para cadastrar veículo nesta unidade.');
  if v_plate is null or not app.valid_plate(v_plate) then raise exception 'Placa inválida. Use o formato AAA1A23 ou AAA1234.' using errcode = '22023'; end if;
  if p_unit is not null and not exists (select 1 from public.units where tenant_id = p_tenant and id = p_unit and active) then
    raise exception 'Unidade não encontrada.' using errcode = 'P0002';
  end if;
  if p_id is null then
    if not v_admin and (select count(*) from public.vehicles where tenant_id = p_tenant and unit_id = p_unit and active) >= 6 then
      raise exception 'Limite de 6 veículos por unidade. Fale com a administração.' using errcode = 'P0001';
    end if;
    insert into public.vehicles (tenant_id, unit_id, plate, owner_kind, model, color, notes, created_by)
    values (p_tenant, p_unit, v_plate, coalesce(p_owner_kind, 'morador'), nullif(btrim(p_model), ''), nullif(btrim(p_color), ''),
            case when v_admin then nullif(btrim(p_notes), '') end, auth.uid())
    returning * into v;
  else
    update public.vehicles set plate = v_plate, model = nullif(btrim(p_model), ''), color = nullif(btrim(p_color), ''),
           owner_kind = coalesce(p_owner_kind, owner_kind), notes = case when v_admin then nullif(btrim(p_notes), '') else notes end,
           unit_id = case when v_admin then p_unit else unit_id end, updated_at = now()
     where tenant_id = p_tenant and id = p_id and active and (v_admin or app.is_unit_member(p_tenant, unit_id))
    returning * into v;
    if not found then raise exception 'Veículo não encontrado.' using errcode = 'P0002'; end if;
  end if;
  perform app.audit(p_tenant, 'vehicle.saved', 'vehicle', v.id::text, jsonb_build_object('plate', v.plate, 'unit_id', v.unit_id));
  return jsonb_build_object('id', v.id, 'plate', v.plate);
exception
  when unique_violation then raise exception 'Esta placa já está cadastrada neste condomínio.' using errcode = 'P0001';
  when check_violation then raise exception 'Dados do veículo inválidos.' using errcode = '22023';
end $$;

-- Remover = desativar (histórico de visitas com placa continua íntegro).
create or replace function public.vehicle_remove(p_tenant uuid, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.vehicles;
begin
  perform app.require_module(p_tenant, 'garage');
  update public.vehicles set active = false, updated_at = now()
   where tenant_id = p_tenant and id = p_id and active and (app.has_perm(p_tenant, 'settings') or app.is_unit_member(p_tenant, unit_id))
  returning * into v;
  if not found then raise exception 'Veículo não encontrado.' using errcode = 'P0002'; end if;
  perform app.audit(p_tenant, 'vehicle.removed', 'vehicle', v.id::text, jsonb_build_object('plate', v.plate));
end $$;

-- -----------------------------------------------------------------------------
-- C3. Turnos da portaria e passagem de plantão (registro operacional; não controla login nem bloqueia ações)
-- -----------------------------------------------------------------------------
create table if not exists public.concierge_shifts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  opened_by uuid references auth.users(id) on delete set null,
  opened_at timestamptz not null default now(),
  closed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  handover_note text check (handover_note is null or length(handover_note) <= 2000),
  summary jsonb,
  received_by uuid references auth.users(id) on delete set null,
  received_at timestamptz,
  unique (tenant_id, id),
  check (closed_at is null or closed_at >= opened_at)
);
create unique index if not exists concierge_shifts_one_open on public.concierge_shifts (tenant_id) where closed_at is null;
create index if not exists concierge_shifts_recent on public.concierge_shifts (tenant_id, opened_at desc);
alter table public.concierge_shifts enable row level security;
revoke all on public.concierge_shifts from public, anon, authenticated;
grant all on public.concierge_shifts to service_role;

create or replace function app.concierge_snapshot(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'inside', (select count(*) from public.visitor_visits where tenant_id = p_tenant and checked_out_at is null and not denied),
    'parcels_waiting', (select count(*) from public.packages where tenant_id = p_tenant and status in ('RECEBIDA', 'ARMAZENADA')),
    'open_incidents', (select count(*) from public.incidents where tenant_id = p_tenant and status = 'aberta'))
$$;

create or replace function app.shift_close(p_tenant uuid, p_shift uuid, p_note text) returns public.concierge_shifts
language plpgsql security definer set search_path = '' as $$
declare s public.concierge_shifts;
begin
  update public.concierge_shifts set closed_at = now(), closed_by = auth.uid(), handover_note = nullif(btrim(p_note), ''),
         summary = app.concierge_snapshot(p_tenant)
   where tenant_id = p_tenant and id = p_shift and closed_at is null returning * into s;
  return s;
end $$;

-- Assumir o turno. Se outro porteiro deixou o turno aberto, ele é encerrado com nota automática (passagem sem nota fica visível).
create or replace function public.concierge_shift_start(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.concierge_shifts; prev public.concierge_shifts;
begin
  perform app.require_module(p_tenant, 'concierge');
  perform app.require(app.is_staff(p_tenant));
  select * into s from public.concierge_shifts where tenant_id = p_tenant and closed_at is null for update;
  if found and s.opened_by = auth.uid() then return jsonb_build_object('id', s.id, 'opened_at', s.opened_at, 'replayed', true); end if;
  if found then
    prev := app.shift_close(p_tenant, s.id, 'Turno encerrado automaticamente: ' ||
      coalesce((select full_name from public.profiles where id = auth.uid()), 'outro porteiro') || ' assumiu sem passagem formal.');
    perform app.audit(p_tenant, 'concierge.shift_taken_over', 'concierge_shift', prev.id::text);
  end if;
  insert into public.concierge_shifts (tenant_id, opened_by) values (p_tenant, auth.uid()) returning * into s;
  perform app.audit(p_tenant, 'concierge.shift_started', 'concierge_shift', s.id::text);
  return jsonb_build_object('id', s.id, 'opened_at', s.opened_at, 'replayed', false, 'took_over', prev.id);
exception when unique_violation then
  select * into s from public.concierge_shifts where tenant_id = p_tenant and closed_at is null;
  return jsonb_build_object('id', s.id, 'opened_at', s.opened_at, 'replayed', true);
end $$;

-- Encerrar o próprio turno (administrador pode encerrar o turno aberto de outro) com nota de passagem.
create or replace function public.concierge_shift_end(p_tenant uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.concierge_shifts;
begin
  perform app.require_module(p_tenant, 'concierge');
  perform app.require(app.is_staff(p_tenant));
  select * into s from public.concierge_shifts where tenant_id = p_tenant and closed_at is null for update;
  if not found then raise exception 'Nenhum turno aberto.' using errcode = 'P0002'; end if;
  perform app.require(s.opened_by = auth.uid() or app.is_admin(p_tenant), 'Só quem abriu o turno (ou a administração) pode encerrá-lo.');
  if length(coalesce(p_note, '')) > 2000 then raise exception 'Nota de passagem muito longa (máx. 2000).' using errcode = '22023'; end if;
  s := app.shift_close(p_tenant, s.id, p_note);
  perform app.audit(p_tenant, 'concierge.shift_ended', 'concierge_shift', s.id::text, s.summary);
  return jsonb_build_object('id', s.id, 'closed_at', s.closed_at, 'summary', s.summary);
end $$;

-- Próximo porteiro confirma que leu a passagem.
create or replace function public.concierge_shift_ack(p_tenant uuid, p_shift uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.concierge_shifts;
begin
  perform app.require_module(p_tenant, 'concierge');
  perform app.require(app.is_staff(p_tenant));
  update public.concierge_shifts set received_by = auth.uid(), received_at = now()
   where tenant_id = p_tenant and id = p_shift and closed_at is not null and received_at is null returning * into s;
  if not found then
    select * into s from public.concierge_shifts where tenant_id = p_tenant and id = p_shift;
    if not found then raise exception 'Turno não encontrado.' using errcode = 'P0002'; end if;
    return jsonb_build_object('id', s.id, 'received_at', s.received_at, 'replayed', true);
  end if;
  perform app.audit(p_tenant, 'concierge.handover_received', 'concierge_shift', s.id::text);
  return jsonb_build_object('id', s.id, 'received_at', s.received_at, 'replayed', false);
end $$;

create or replace function public.concierge_shift_history(p_tenant uuid, p_limit int default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require_module(p_tenant, 'concierge');
  perform app.require(app.is_staff(p_tenant));
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'opened_at', s.opened_at, 'closed_at', s.closed_at,
      'opened_by_name', (select full_name from public.profiles where id = s.opened_by),
      'closed_by_name', (select full_name from public.profiles where id = s.closed_by),
      'received_by_name', (select full_name from public.profiles where id = s.received_by), 'received_at', s.received_at,
      'handover_note', s.handover_note, 'summary', s.summary) order by s.opened_at desc)
    from (select * from public.concierge_shifts where tenant_id = p_tenant order by opened_at desc limit least(greatest(coalesce(p_limit, 30), 1), 200)) s),
    '[]'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
-- C4. Painel ao vivo, resumo da unidade e busca única
-- -----------------------------------------------------------------------------
-- B3: "dentro" = toda visita aberta (sem corte de 24 h) + permanência excedida + ocorrências abertas.
create or replace function public.concierge_overview(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_visitors boolean := app.module_enabled(p_tenant, 'visitors'); cfg public.concierge_settings := app.concierge_cfg(p_tenant);
begin
  perform app.require(app.is_staff(p_tenant));
  perform app.require_module(p_tenant, 'concierge');
  return jsonb_build_object(
    'parcels', (select jsonb_build_object('waiting', count(*) filter (where p.status in ('RECEBIDA', 'ARMAZENADA')),
        'received_today', count(*) filter (where p.received_at >= date_trunc('day', app.now() at time zone t.timezone) at time zone t.timezone),
        'picked_today', count(*) filter (where p.picked_up_at >= date_trunc('day', app.now() at time zone t.timezone) at time zone t.timezone))
      from public.packages p, public.tenants t where p.tenant_id = p_tenant and t.id = p_tenant),
    'visitors', case when not v_visitors then null else jsonb_build_object(
        'expected_today', (select count(*) from public.visitor_passes x where x.tenant_id = p_tenant and x.status = 'active'
                            and x.valid_from <= app.now() + interval '12 hours' and x.valid_until > app.now() and x.uses < x.max_uses),
        'inside', (select count(*) from public.visitor_visits v where v.tenant_id = p_tenant and v.checked_out_at is null and not v.denied),
        'overstay', (select count(*) from public.visitor_visits v where v.tenant_id = p_tenant and v.checked_out_at is null and not v.denied
                      and v.checked_in_at < app.now() - make_interval(hours => cfg.max_stay_hours))) end,
    'open_incidents', case when app.module_enabled(p_tenant, 'incident')
                        then (select count(*) from public.incidents where tenant_id = p_tenant and status = 'aberta') end,
    'gateways', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind, 'status', g.status,
        'last_seen_at', g.last_seen_at, 'devices', (select count(*) from public.gateway_devices d where d.gateway_id = g.id))
        order by g.created_at), '[]'::jsonb)
      from public.gateways g where g.tenant_id = p_tenant and g.status <> 'revoked'),
    'modules', jsonb_build_object('visitors', v_visitors, 'cctv', app.module_enabled(p_tenant, 'cctv'),
      'access_control', app.module_enabled(p_tenant, 'access_control'), 'incident', app.module_enabled(p_tenant, 'incident'),
      'garage', app.module_enabled(p_tenant, 'garage')));
end $$;

create or replace function public.concierge_live(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_vis boolean := app.module_enabled(p_tenant, 'visitors'); v_inc boolean := app.module_enabled(p_tenant, 'incident');
        cfg public.concierge_settings := app.concierge_cfg(p_tenant); v_local timestamp := app.tenant_local(p_tenant);
        s public.concierge_shifts; h public.concierge_shifts;
begin
  perform app.require(app.is_staff(p_tenant));
  perform app.require_module(p_tenant, 'concierge');
  select * into s from public.concierge_shifts where tenant_id = p_tenant and closed_at is null;
  select * into h from public.concierge_shifts where tenant_id = p_tenant and closed_at is not null and received_at is null
     and closed_at > app.now() - interval '48 hours' order by closed_at desc limit 1;
  return jsonb_build_object(
    'now', app.now(),
    'max_stay_hours', cfg.max_stay_hours,
    'shift', case when s.id is null then null else jsonb_build_object('id', s.id, 'opened_at', s.opened_at, 'mine', s.opened_by = auth.uid(),
        'opened_by_name', (select full_name from public.profiles where id = s.opened_by)) end,
    'handover', case when h.id is null then null else jsonb_build_object('id', h.id, 'closed_at', h.closed_at, 'note', h.handover_note,
        'summary', h.summary, 'closed_by_name', (select full_name from public.profiles where id = h.closed_by)) end,
    'parcels', (select jsonb_build_object('waiting', count(*) filter (where status in ('RECEBIDA', 'ARMAZENADA')),
        'refused', count(*) filter (where status in ('RECEBIDA', 'ARMAZENADA') and rejected_at is not null))
      from public.packages where tenant_id = p_tenant),
    'inside', case when not v_vis then null else (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'visitor_name', v.visitor_name,
        'kind', v.kind, 'company', v.company, 'unit', app.unit_display(p_tenant, u.block, u.label), 'unit_id', v.unit_id,
        'vehicle_plate', v.vehicle_plate, 'checked_in_at', v.checked_in_at, 'method', v.method, 'channel', v.authorization_channel,
        'by', (select full_name from public.profiles where id = v.checked_in_by),
        'overstay', v.checked_in_at < app.now() - make_interval(hours => cfg.max_stay_hours)
                    or (p.valid_until is not null and p.valid_until < app.now()))
        order by v.checked_in_at), '[]'::jsonb)
      from (select * from public.visitor_visits x where x.tenant_id = p_tenant and x.checked_out_at is null and not x.denied
             order by x.checked_in_at limit 200) v
      join public.units u on u.id = v.unit_id left join public.visitor_passes p on p.id = v.pass_id) end,
    'expected', case when not v_vis then null else (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'visitor_name', p.visitor_name,
        'kind', p.kind, 'unit', app.unit_display(p_tenant, u.block, u.label), 'unit_id', p.unit_id, 'valid_from', p.valid_from,
        'valid_until', p.valid_until, 'uses', p.uses, 'max_uses', p.max_uses, 'vehicle_plate', p.vehicle_plate,
        'window', app.pass_window_text(p), 'in_window', app.pass_window_ok(p, v_local)) order by p.valid_from), '[]'::jsonb)
      from (select * from public.visitor_passes x where x.tenant_id = p_tenant and x.status = 'active' and x.uses < x.max_uses
             and x.valid_from <= app.now() + interval '12 hours' and x.valid_until > app.now() order by x.valid_from limit 50) p
      join public.units u on u.id = p.unit_id) end,
    'incidents', case when not v_inc then null else (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title,
        'category', i.category, 'severity', i.severity, 'created_at', i.created_at, 'unit', app.unit_display(p_tenant, u.block, u.label))
        order by case i.severity when 'alta' then 0 when 'media' then 1 else 2 end, i.created_at desc), '[]'::jsonb)
      from (select * from public.incidents x where x.tenant_id = p_tenant and x.status = 'aberta' order by x.created_at desc limit 20) i
      left join public.units u on u.id = i.unit_id) end,
    'modules', jsonb_build_object('visitors', v_vis, 'incident', v_inc, 'garage', app.module_enabled(p_tenant, 'garage'),
      'cctv', app.module_enabled(p_tenant, 'cctv'), 'access_control', app.module_enabled(p_tenant, 'access_control')));
end $$;

-- Resumo da unidade para confirmar autorização antes de liberar (moradores, recados, convites, quem está dentro, veículos).
create or replace function public.unit_brief(p_tenant uuid, p_unit uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u public.units; v_vis boolean := app.module_enabled(p_tenant, 'visitors');
begin
  perform app.require(app.is_staff(p_tenant));
  perform app.require_module(p_tenant, 'concierge');
  select * into u from public.units where tenant_id = p_tenant and id = p_unit;
  if not found then raise exception 'Unidade não encontrada.' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'id', u.id, 'unit', app.unit_display(p_tenant, u.block, u.label), 'active', u.active,
    'residents', (select coalesce(jsonb_agg(distinct pf.full_name), '[]'::jsonb) from public.unit_memberships um
                   join public.profiles pf on pf.id = um.user_id where um.tenant_id = p_tenant and um.unit_id = u.id and um.status = 'active'),
    'parcels_waiting', (select count(*) from public.packages where tenant_id = p_tenant and unit_id = u.id and status in ('RECEBIDA', 'ARMAZENADA')),
    'notes', case when app.module_enabled(p_tenant, 'incident') then (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title,
        'description', i.description, 'created_at', i.created_at) order by i.created_at desc), '[]'::jsonb)
      from public.incidents i where i.tenant_id = p_tenant and i.unit_id = u.id and i.status = 'aberta' and i.category = 'recado') end,
    'passes', case when v_vis then (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'visitor_name', p.visitor_name, 'kind', p.kind,
        'valid_until', p.valid_until, 'window', app.pass_window_text(p), 'vehicle_plate', p.vehicle_plate) order by p.valid_from), '[]'::jsonb)
      from public.visitor_passes p where p.tenant_id = p_tenant and p.unit_id = u.id and p.status = 'active' and p.uses < p.max_uses
        and p.valid_from <= app.now() + interval '12 hours' and p.valid_until > app.now()) end,
    'inside', case when v_vis then (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'visitor_name', v.visitor_name,
        'checked_in_at', v.checked_in_at) order by v.checked_in_at), '[]'::jsonb)
      from public.visitor_visits v where v.tenant_id = p_tenant and v.unit_id = u.id and v.checked_out_at is null and not v.denied) end,
    'vehicles', case when app.module_enabled(p_tenant, 'garage') then (select coalesce(jsonb_agg(jsonb_build_object('plate', x.plate,
        'model', x.model, 'color', x.color) order by x.plate), '[]'::jsonb)
      from public.vehicles x where x.tenant_id = p_tenant and x.unit_id = u.id and x.active) end);
end $$;

-- Busca única da portaria: unidade, morador, visitante (cadastro e quem está dentro) e placa.
create or replace function public.concierge_search(p_tenant uuid, p_query text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare q text := app.norm_text(btrim(coalesce(p_query, ''))); v_plate text := app.norm_plate(p_query);
        v_vis boolean := app.module_enabled(p_tenant, 'visitors'); v_gar boolean := app.module_enabled(p_tenant, 'garage');
begin
  perform app.require(app.is_staff(p_tenant));
  perform app.require_module(p_tenant, 'concierge');
  if q is null or length(q) < 2 then
    return jsonb_build_object('units', '[]'::jsonb, 'residents', '[]'::jsonb, 'visitors', '[]'::jsonb, 'vehicles', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'units', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'unit', x.d)), '[]'::jsonb) from (
        select u.id, app.unit_display(p_tenant, u.block, u.label) d from public.units u where u.tenant_id = p_tenant and u.active
           and (app.norm_text(app.unit_display(p_tenant, u.block, u.label)) like '%' || q || '%'
                or app.norm_text(coalesce(u.block, '') || u.label) like '%' || replace(q, ' ', '') || '%')
         order by u.block, u.label limit 10) x),
    'residents', (select coalesce(jsonb_agg(jsonb_build_object('name', x.full_name, 'unit_id', x.unit_id, 'unit', x.d)), '[]'::jsonb) from (
        select distinct pf.full_name, um.unit_id, app.unit_display(p_tenant, u.block, u.label) d
          from public.unit_memberships um join public.profiles pf on pf.id = um.user_id join public.units u on u.id = um.unit_id
         where um.tenant_id = p_tenant and um.status = 'active'
           and not exists (select 1 from unnest(string_to_array(q, ' ')) w where strpos(app.norm_text(coalesce(pf.full_name, '')), w) = 0)
         limit 10) x),
    'visitors', case when not v_vis then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name,
        'kind', p.kind, 'company', p.company, 'blocked', p.blocked, 'last_visit_at', p.last_visit_at,
        'inside_visit_id', (select v.id from public.visitor_visits v where v.tenant_id = p_tenant and v.profile_id = p.id and v.checked_out_at is null
                             and not v.denied limit 1))), '[]'::jsonb)
      from (select * from public.visitor_profiles x where x.tenant_id = p_tenant
              and not exists (select 1 from unnest(string_to_array(q, ' ')) w where strpos(app.norm_text(x.full_name), w) = 0)
             order by x.last_visit_at desc nulls last limit 10) p) end,
    'vehicles', (select coalesce(jsonb_agg(x.j), '[]'::jsonb) from (
        select jsonb_build_object('plate', ve.plate, 'model', ve.model, 'color', ve.color, 'owner_kind', ve.owner_kind,
                 'unit_id', ve.unit_id, 'unit', app.unit_display(p_tenant, u.block, u.label), 'source', 'cadastro') j
          from public.vehicles ve left join public.units u on u.id = ve.unit_id
         where v_gar and v_plate is not null and length(v_plate) >= 3 and ve.tenant_id = p_tenant and ve.active and ve.plate like '%' || v_plate || '%'
        union all
        select jsonb_build_object('plate', v.vehicle_plate, 'visitor_name', v.visitor_name, 'unit_id', v.unit_id,
                 'unit', app.unit_display(p_tenant, u.block, u.label), 'source', 'visita', 'visit_id', v.id)
          from public.visitor_visits v join public.units u on u.id = v.unit_id
         where v_vis and v_plate is not null and length(v_plate) >= 3 and v.tenant_id = p_tenant and v.checked_out_at is null and not v.denied
           and v.vehicle_plate like '%' || v_plate || '%'
        limit 10) x));
end $$;

-- -----------------------------------------------------------------------------
-- C5. Histórico com filtro por tipo e autor (exportação CSV pela tela)
-- -----------------------------------------------------------------------------
drop function if exists public.portaria_timeline(uuid, uuid, timestamptz, timestamptz, int);
create function public.portaria_timeline(p_tenant uuid, p_unit uuid default null, p_from timestamptz default null,
  p_to timestamptz default null, p_limit int default 100, p_types text[] default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_from timestamptz := coalesce(p_from, app.now() - interval '7 days'); v_to timestamptz := coalesce(p_to, app.now());
        v_lim int := least(greatest(coalesce(p_limit, 100), 1), 1000); v_vis boolean := app.module_enabled(p_tenant, 'visitors');
        v_inc boolean := app.module_enabled(p_tenant, 'incident');
begin
  perform app.require(app.is_staff(p_tenant));
  perform app.require_module(p_tenant, 'concierge');
  if v_to - v_from > interval '93 days' then raise exception 'Período máximo de 93 dias.' using errcode = '22023'; end if;
  return coalesce((select jsonb_agg(e order by (e->>'at') desc) from (
    select x.e from (
      select jsonb_build_object('type', 'parcel_received', 'at', p.received_at, 'id', p.id, 'unit', app.unit_display(p_tenant, u.block, u.label),
               'title', p.carrier || coalesce(' · ' || p.tracking_code, ''), 'detail', p.courier_name) e, p.received_at at
        from public.packages p left join public.units u on u.id = p.unit_id
       where (p_types is null or 'parcel_received' = any (p_types))
         and p.tenant_id = p_tenant and p.received_at between v_from and v_to and (p_unit is null or p.unit_id = p_unit)
      union all
      select jsonb_build_object('type', 'parcel_picked_up', 'at', p.picked_up_at, 'id', p.id, 'unit', app.unit_display(p_tenant, u.block, u.label),
               'title', p.carrier, 'detail', p.picked_up_by_name), p.picked_up_at
        from public.packages p left join public.units u on u.id = p.unit_id
       where (p_types is null or 'parcel_picked_up' = any (p_types))
         and p.tenant_id = p_tenant and p.picked_up_at between v_from and v_to and (p_unit is null or p.unit_id = p_unit)
      union all
      select jsonb_build_object('type', case when v.denied then 'visit_denied' else 'visit_in' end, 'at', v.checked_in_at, 'id', v.id,
               'unit', app.unit_display(p_tenant, u.block, u.label), 'title', v.visitor_name, 'detail', v.kind || ' · ' || v.method ||
               coalesce(' · ' || v.authorization_channel, '') || coalesce(' · autorizado por ' || v.authorized_by_name, '') ||
               coalesce(' · ' || v.company, '') || coalesce(' · placa ' || v.vehicle_plate, ''),
               'by', (select full_name from public.profiles where id = v.checked_in_by),
               'parcels', (select count(*) from public.visit_parcels vp where vp.visit_id = v.id)), v.checked_in_at
        from public.visitor_visits v join public.units u on u.id = v.unit_id
       where v_vis and (p_types is null or (case when v.denied then 'visit_denied' else 'visit_in' end) = any (p_types))
         and v.tenant_id = p_tenant and v.checked_in_at between v_from and v_to and (p_unit is null or v.unit_id = p_unit)
      union all
      select jsonb_build_object('type', 'visit_out', 'at', v.checked_out_at, 'id', v.id, 'unit', app.unit_display(p_tenant, u.block, u.label),
               'title', v.visitor_name, 'detail', v.kind, 'by', (select full_name from public.profiles where id = v.checked_out_by)), v.checked_out_at
        from public.visitor_visits v join public.units u on u.id = v.unit_id
       where v_vis and (p_types is null or 'visit_out' = any (p_types)) and not v.denied and v.tenant_id = p_tenant
         and v.checked_out_at between v_from and v_to and (p_unit is null or v.unit_id = p_unit)
      union all
      select jsonb_build_object('type', 'incident', 'at', i.created_at, 'id', i.id, 'unit', app.unit_display(p_tenant, u.block, u.label),
               'title', i.title, 'detail', i.category || ' · ' || i.severity || ' · ' || i.status,
               'by', (select full_name from public.profiles where id = i.created_by)), i.created_at
        from public.incidents i left join public.units u on u.id = i.unit_id
       where v_inc and (p_types is null or 'incident' = any (p_types))
         and i.tenant_id = p_tenant and i.created_at between v_from and v_to and (p_unit is null or i.unit_id = p_unit)
    ) x order by x.at desc limit v_lim) t(e)), '[]'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
-- C6. Retenção LGPD (worker). Visitas além do prazo do condomínio ficam anônimas (o número da visita, unidade e
-- horário permanecem para estatística); convites vencidos e cadastros sem visita no prazo saem. Bloqueados ficam
-- (a lista restrita é decisão da administração e precisa da justificativa). Ocorrências não são apagadas aqui.
-- -----------------------------------------------------------------------------
create or replace function public.concierge_retention(p_limit int default 2000) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_lim int := least(greatest(coalesce(p_limit, 2000), 1), 20000); n_visits int; n_passes int; n_profiles int;
begin
  with due as (
    select v.id from public.visitor_visits v
      join lateral (select coalesce((select retention_days from public.concierge_settings s where s.tenant_id = v.tenant_id), 365) d) c on true
     where v.anonymized_at is null and coalesce(v.checked_out_at, v.checked_in_at) < now() - make_interval(days => c.d)
     limit v_lim)
  update public.visitor_visits v set visitor_name = 'Visitante (anonimizado)', company = null, notes = null, authorized_by_name = null,
         reason = null, vehicle_plate = null, profile_id = null, anonymized_at = now()
    from due where v.id = due.id;
  get diagnostics n_visits = row_count;

  with due as (
    select p.id from public.visitor_passes p
      join lateral (select coalesce((select retention_days from public.concierge_settings s where s.tenant_id = p.tenant_id), 365) d) c on true
     where p.valid_until < now() - make_interval(days => c.d) limit v_lim)
  delete from public.visitor_passes p using due where p.id = due.id;
  get diagnostics n_passes = row_count;

  with due as (
    select p.id from public.visitor_profiles p
      join lateral (select coalesce((select retention_days from public.concierge_settings s where s.tenant_id = p.tenant_id), 365) d) c on true
     where not p.blocked and coalesce(p.last_visit_at, p.created_at) < now() - make_interval(days => c.d)
       and not exists (select 1 from public.visitor_visits v where v.profile_id = p.id and v.checked_out_at is null)
     limit v_lim)
  delete from public.visitor_profiles p using due where p.id = due.id;
  get diagnostics n_profiles = row_count;

  return jsonb_build_object('visits_anonymized', n_visits, 'passes_deleted', n_passes, 'profiles_deleted', n_profiles);
end $$;

-- -----------------------------------------------------------------------------
-- Permissões
-- -----------------------------------------------------------------------------
revoke all on function app.norm_plate(text), app.valid_plate(text), app.tenant_local(uuid),
  app.pass_window_ok(public.visitor_passes, timestamp), app.pass_window_text(public.visitor_passes),
  app.concierge_snapshot(uuid), app.shift_close(uuid, uuid, text) from public, anon;
grant execute on function app.norm_plate(text), app.valid_plate(text) to authenticated, service_role;
revoke all on function app.tenant_local(uuid), app.pass_window_ok(public.visitor_passes, timestamp), app.pass_window_text(public.visitor_passes),
  app.concierge_snapshot(uuid), app.shift_close(uuid, uuid, text) from authenticated;

revoke all on function
  public.visitor_pass_create(uuid, uuid, text, text, timestamptz, timestamptz, int, text, text, smallint[], time, time, text),
  public.visitor_entry(uuid, text, text, uuid, text, text, text, text, uuid, text, text, text, uuid, boolean, text, text),
  public.visitor_blocked_list(uuid), public.vehicle_list(uuid, uuid),
  public.vehicle_save(uuid, uuid, uuid, text, text, text, text, text), public.vehicle_remove(uuid, uuid),
  public.concierge_shift_start(uuid), public.concierge_shift_end(uuid, text), public.concierge_shift_ack(uuid, uuid),
  public.concierge_shift_history(uuid, int), public.concierge_live(uuid), public.unit_brief(uuid, uuid), public.concierge_search(uuid, text),
  public.portaria_timeline(uuid, uuid, timestamptz, timestamptz, int, text[]), public.concierge_retention(int)
  from public, anon;
grant execute on function
  public.visitor_pass_create(uuid, uuid, text, text, timestamptz, timestamptz, int, text, text, smallint[], time, time, text),
  public.visitor_entry(uuid, text, text, uuid, text, text, text, text, uuid, text, text, text, uuid, boolean, text, text),
  public.visitor_blocked_list(uuid), public.vehicle_list(uuid, uuid),
  public.vehicle_save(uuid, uuid, uuid, text, text, text, text, text), public.vehicle_remove(uuid, uuid),
  public.concierge_shift_start(uuid), public.concierge_shift_end(uuid, text), public.concierge_shift_ack(uuid, uuid),
  public.concierge_shift_history(uuid, int), public.concierge_live(uuid), public.unit_brief(uuid, uuid), public.concierge_search(uuid, text),
  public.portaria_timeline(uuid, uuid, timestamptz, timestamptz, int, text[]) to authenticated, service_role;
revoke all on function public.concierge_retention(int) from authenticated;
grant execute on function public.concierge_retention(int) to service_role;

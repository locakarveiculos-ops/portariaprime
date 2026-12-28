-- =============================================================================
-- Entrega 51 · núcleo. Estritamente aditiva: nenhum módulo novo nasce ligado e nada muda sem contratação.
--
-- Quatro verificações separadas para usar um recurso:
--   1. contrato      -> tenant_module_entitlements (Super Admin, com justificativa e validade; já existia)
--   2. configuração  -> tenant_module_prefs (síndico pausa/retoma o que foi contratado; nunca contrata)
--   3. pessoa        -> papel, permissões e tenant_module_denials (restrição por funcionário)
--   4. aptidão       -> homologação por dispositivo e função (migration de equipamentos)
--
-- Telas novas usam só duas RPCs: ops_view (leitura) e ops_do (ação). O despachante confere vínculo, módulo, público,
-- estado comercial, idempotência e auditoria; cada área tem funções privadas app.<area>_view / app.<area>_do.
-- Nenhuma tabela nova tem leitura direta pelo PostgREST.
-- =============================================================================

insert into public.module_catalog (key, name, description, phase, requires_hardware, default_on, available, sort) values
  ('sites', 'Setores e guaritas', 'Torres, ruas, quadras, docas, postos, rotas autorizadas e responsáveis por setor.', 'P1', false, false, true, 110),
  ('setup_guide', 'Entrada em operação', 'Perfil do empreendimento, diagnóstico, importação com reversão, treinamento e aceite.', 'P1', false, false, true, 111),
  ('occupancy', 'Ocupantes e delegações', 'Proprietário, inquilino, dependente e procurador com vigência, troca de ocupante e delegação.', 'P1', false, false, true, 112),
  ('portaria_plus', 'Portaria avançada', 'Aprovação de visita, prestadores recorrentes, pendências do plantão, tarefas e atendimento assistido.', 'P1', false, false, true, 113),
  ('notice_recovery', 'Recuperação de avisos', 'Situação comprovada de cada aviso, canal alternativo permitido e fila com responsável.', 'P1', false, false, true, 114),
  ('parcel_inventory', 'Inventário de volumes', 'Contagem, conciliação, etiqueta interna, contestação e armários.', 'P2', false, false, true, 115),
  ('custody', 'Chaves e achados', 'Empréstimo, devolução, atraso e perda de chaves, controles e objetos.', 'P2', false, false, true, 116),
  ('patrol', 'Rondas e emergência', 'Roteiros, pontos, janelas, procedimentos locais e contatos.', 'P2', false, false, true, 117),
  ('unattended', 'Entrada sem porteiro', 'Plantão, chamada de contingência e alternativa humana. Nunca libera por falha.', 'P1', false, false, true, 118),
  ('booking', 'Agenda e reservas', 'Espaços, elevador, vagas, obras, mudanças e docas em uma única agenda.', 'P2', false, false, true, 119),
  ('business', 'Empresas e crachás', 'Empresas ocupantes, recepção, salas compartilhadas e credenciais temporárias.', 'P2', false, false, true, 120),
  ('lodging', 'Temporada e hospedagem', 'Estadias, acompanhantes, prorrogação e revogação.', 'P2', false, false, true, 121),
  ('documents', 'Documentos', 'Regulamentos, atas e documentos por público, com versão, leitura e aceite separados.', 'P2', false, false, true, 122),
  ('maintenance', 'Manutenção e ativos', 'Equipamentos, planos preventivos, fornecedores, cotações e ordens de serviço.', 'P2', false, false, true, 123),
  ('condo_finance', 'Financeiro do condomínio', 'Segunda via, consumos, orçamento e prestação de contas importados. Separado da assinatura Portaria Prime.', 'P2', false, false, true, 124),
  ('assembly', 'Assembleias e enquetes', 'Pauta, procurações, pesos, quórum, votação e ata, com regras a validar pelo responsável.', 'P3', false, false, true, 125),
  ('community', 'Convivência', 'Pets, bicicletas, classificados moderados, relatos restritos, advertência e recurso.', 'P3', false, false, true, 126),
  ('continuity', 'Continuidade e saúde', 'Contingência, fila offline, saúde operacional, alertas e plantão.', 'P1', false, false, true, 127),
  ('privacy_desk', 'Pedidos de privacidade', 'Pedidos do titular, retenção por classe, exceções justificadas e descarte.', 'P1', false, false, true, 128),
  ('integrations', 'Integrações', 'Eventos versionados com origem autenticada, reprocessamento e conciliação.', 'P2', false, false, true, 129),
  ('biometrics', 'Biometria opcional', 'Somente com finalidade, base e alternativa registradas e equipamento homologado. Indisponível por padrão.', 'P3', true, false, true, 130)
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- Configuração do síndico e restrição por funcionário
-- -----------------------------------------------------------------------------
create table public.tenant_module_prefs (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  module_key text not null references public.module_catalog(key) check (module_key <> 'parcels'),
  paused boolean not null default false,
  reason text check (reason is null or length(reason) <= 200),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, module_key)
);
create table public.tenant_module_denials (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  membership_id uuid not null references public.tenant_memberships(id) on delete cascade,
  module_key text not null references public.module_catalog(key) check (module_key <> 'parcels'),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (membership_id, module_key)
);
create index tenant_module_denials_tenant_idx on public.tenant_module_denials (tenant_id, module_key);

-- Mesma assinatura e mesmo resultado de antes para quem não tem pausa nem restrição registrada.
create or replace function app.module_enabled(p_tenant uuid, p_module text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenants t where t.id = p_tenant and t.status = 'active')
     and coalesce(
       (select e.enabled and (e.valid_from is null or e.valid_from <= app.now()) and (e.valid_until is null or e.valid_until > app.now())
          from public.tenant_module_entitlements e where e.tenant_id = p_tenant and e.module_key = p_module),
       (select c.default_on from public.module_catalog c where c.key = p_module),
       false)
     and not exists (select 1 from public.tenant_module_prefs f where f.tenant_id = p_tenant and f.module_key = p_module and f.paused)
     and not exists (select 1 from public.tenant_module_denials d join public.tenant_memberships m on m.id = d.membership_id
                      where d.tenant_id = p_tenant and d.module_key = p_module and m.user_id = auth.uid() and m.status = 'active')
$$;

-- -----------------------------------------------------------------------------
-- Auxiliares de validação (o navegador nunca decide tipo, papel ou vínculo)
-- -----------------------------------------------------------------------------
create function app.ops_fail(p_msg text) returns void language plpgsql set search_path = '' as $$
begin raise exception '%', p_msg using errcode = 'P0001'; end $$;

create function app.ops_s(d jsonb, k text, mn int, mx int, lbl text) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := nullif(btrim(coalesce(d->>k, '')), '');
begin
  if v is null and mn = 0 then return null; end if;
  if v is null or length(v) < mn or length(v) > mx then
    raise exception '%: informe de % a % caracteres.', lbl, greatest(mn, 1), mx using errcode = '22023';
  end if;
  return v;
end $$;
create function app.ops_in(d jsonb, k text, opts text[], def text default null) returns text
language plpgsql immutable set search_path = '' as $$
declare v text := coalesce(nullif(btrim(coalesce(d->>k, '')), ''), def);
begin
  if v is null or not (v = any (opts)) then raise exception 'Opção inválida em %.', k using errcode = '22023'; end if;
  return v;
end $$;
create function app.ops_id(d jsonb, k text) returns uuid language plpgsql immutable set search_path = '' as $$
begin return nullif(d->>k, '')::uuid;
exception when others then raise exception 'Identificador inválido em %.', k using errcode = '22023'; end $$;
create function app.ops_t(d jsonb, k text) returns timestamptz language plpgsql stable set search_path = '' as $$
begin return nullif(d->>k, '')::timestamptz;
exception when others then raise exception 'Data ou hora inválida em %.', k using errcode = '22023'; end $$;
create function app.ops_day(d jsonb, k text) returns date language plpgsql stable set search_path = '' as $$
begin return nullif(d->>k, '')::date;
exception when others then raise exception 'Data inválida em %.', k using errcode = '22023'; end $$;
create function app.ops_hour(d jsonb, k text) returns time language plpgsql stable set search_path = '' as $$
begin return nullif(d->>k, '')::time;
exception when others then raise exception 'Horário inválido em %.', k using errcode = '22023'; end $$;
create function app.ops_n(d jsonb, k text, mn numeric, mx numeric, def numeric default null) returns numeric
language plpgsql immutable set search_path = '' as $$
declare v numeric;
begin
  v := coalesce(nullif(d->>k, '')::numeric, def);
  if v is null or v < mn or v > mx then raise exception 'Valor fora do permitido em %.', k using errcode = '22023'; end if;
  return v;
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'Valor inválido em %.', k using errcode = '22023';
end $$;
create function app.ops_yes(d jsonb, k text) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(d->>k, '') in ('true', 'on', 'sim')
$$;
create function app.ops_days(d jsonb, k text) returns smallint[] language plpgsql immutable set search_path = '' as $$
declare v smallint[];
begin
  if coalesce(jsonb_typeof(d->k), 'null') = 'null' then return null; end if;
  select array_agg(distinct x::smallint order by x::smallint) into v from jsonb_array_elements_text(d->k) x;
  if v is null then return null; end if;
  if not (v <@ array[0,1,2,3,4,5,6]::smallint[]) then raise exception 'Dias inválidos.' using errcode = '22023'; end if;
  return v;
exception when others then raise exception 'Dias da semana inválidos.' using errcode = '22023';
end $$;
create function app.ops_ids(d jsonb, k text, mx int default 200) returns uuid[] language plpgsql immutable set search_path = '' as $$
declare v uuid[];
begin
  if coalesce(jsonb_typeof(d->k), 'null') <> 'array' then return '{}'; end if;
  select coalesce(array_agg(distinct x::uuid), '{}') into v from jsonb_array_elements_text(d->k) x;
  if cardinality(v) > mx then raise exception 'x'; end if;
  return v;
exception when others then raise exception 'Lista inválida em %.', k using errcode = '22023';
end $$;

create function app.who(p uuid) returns text language sql stable security definer set search_path = '' as $$
  select nullif(btrim(full_name), '') from public.profiles where id = p
$$;
create function app.unit_name(p_tenant uuid, p_unit uuid) returns text language sql stable security definer set search_path = '' as $$
  select app.unit_display(p_tenant, u.block, u.label) from public.units u where u.tenant_id = p_tenant and u.id = p_unit
$$;
create function app.ops_unit(p_tenant uuid, d jsonb, k text, p_required boolean default true) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := app.ops_id(d, k);
begin
  if v is null and not p_required then return null; end if;
  if v is null or not exists (select 1 from public.units where tenant_id = p_tenant and id = v and active) then
    raise exception 'Unidade não encontrada.' using errcode = 'P0002';
  end if;
  return v;
end $$;
-- Funcionário ativo (administração ou portaria) deste condomínio, pelo vínculo.
create function app.ops_staff_user(p_tenant uuid, d jsonb, k text, p_required boolean default true) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := app.ops_id(d, k);
begin
  if v is null and not p_required then return null; end if;
  if v is null or not exists (select 1 from public.tenant_memberships where tenant_id = p_tenant and user_id = v
      and role in ('admin', 'porteiro') and status = 'active') then
    raise exception 'Escolha uma pessoa ativa da equipe deste condomínio.' using errcode = '22023';
  end if;
  return v;
end $$;
create function app.ops_team(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.user_id, 'name', coalesce(app.who(x.user_id), 'Equipe'), 'role', x.role) order by app.who(x.user_id)), '[]'::jsonb)
    from (select user_id, min(role) role from public.tenant_memberships where tenant_id = p_tenant and role in ('admin', 'porteiro') and status = 'active' group by 1) x
$$;
create function app.ops_units(p_tenant uuid, p_mine boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', app.unit_display(p_tenant, u.block, u.label)) order by u.block nulls first, length(u.label), u.label), '[]'::jsonb)
    from public.units u where u.tenant_id = p_tenant and u.active and (not p_mine or u.id = any (app.resident_units(p_tenant)))
$$;
-- Janela recorrente em hora local (com virada do dia). Janela 22h–6h da terça vale até 6h da quarta.
create function app.ops_window_ok(p_days smallint[], p_from time, p_until time, p_local timestamp) returns boolean
language sql immutable set search_path = '' as $$
  select case
    when p_from is null then p_days is null or extract(dow from p_local)::smallint = any (p_days)
    when p_from < p_until then (p_days is null or extract(dow from p_local)::smallint = any (p_days)) and p_local::time >= p_from and p_local::time < p_until
    when p_local::time >= p_from then p_days is null or extract(dow from p_local)::smallint = any (p_days)
    else p_local::time < p_until and (p_days is null or extract(dow from p_local - interval '1 day')::smallint = any (p_days)) end
$$;
create function app.ops_window_text(p_days smallint[], p_from time, p_until time) returns text language sql immutable set search_path = '' as $$
  select nullif(concat_ws(' · ', (select string_agg((array['dom','seg','ter','qua','qui','sex','sáb'])[d + 1], ', ' order by d) from unnest(p_days) d),
    case when p_from is not null then to_char(p_from, 'HH24:MI') || '–' || to_char(p_until, 'HH24:MI') end), '')
$$;

-- -----------------------------------------------------------------------------
-- Eventos de domínio: novos agregados (o CHECK antigo é ampliado, nunca reescrito)
-- -----------------------------------------------------------------------------
alter table public.domain_events drop constraint domain_events_aggregate_type_check;
alter table public.domain_events add constraint domain_events_aggregate_type_check check (aggregate_type in
  ('parcel', 'visitor_pass', 'access_command', 'gateway', 'grant', 'booking', 'work_order', 'charge', 'locker', 'alert', 'device'));

-- -----------------------------------------------------------------------------
-- Aviso interno + push genérico. O texto da tela bloqueada nunca leva nome, unidade, foto ou assunto.
-- -----------------------------------------------------------------------------
do $$ declare def text; begin
  select pg_get_constraintdef(oid) into def from pg_constraint where conrelid = 'public.notification_jobs'::regclass and conname = 'notification_jobs_event_check';
  if def is null then raise exception 'CHECK de eventos não encontrado'; end if;
  if position('ops_notice' in def) = 0 then
    alter table public.notification_jobs drop constraint notification_jobs_event_check;
    execute 'alter table public.notification_jobs add constraint notification_jobs_event_check check (event = ''ops_notice'' or (' || substr(def, 7) || '))';
  end if;
end $$;
create or replace function app.notification_allowed(j public.notification_jobs) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if j.event = 'ops_notice' then
    return j.channel = 'push' and exists (select 1 from public.notifications n join public.tenant_memberships m on m.tenant_id = n.tenant_id
      and m.user_id = n.user_id and m.status = 'active' where n.id::text = j.ref_id and n.tenant_id = j.tenant_id and n.user_id::text = j.recipient);
  end if;
  if j.event = 'package_received' and j.ref_id ~ '^[0-9a-f-]{36}:c:[0-9a-f-]{36}$' then
    return app.package_correction_notice_allowed(j);
  end if;
  return app.notification_allowed_before_corrections(j);
end $$;
create function app.ops_notify(p_tenant uuid, p_user uuid, p_title text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare n uuid;
begin
  if p_user is null or not exists (select 1 from public.tenant_memberships where tenant_id = p_tenant and user_id = p_user and status = 'active') then return; end if;
  insert into public.notifications (tenant_id, user_id, kind, title, body) values (p_tenant, p_user, 'ops_notice', left(p_title, 120), left(p_body, 500)) returning id into n;
  if coalesce((select notify_push from public.tenant_settings where tenant_id = p_tenant), true) then
    insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload)
    values (p_tenant, 'ops_notice', 'push', p_user::text, n::text, '{}'::jsonb) on conflict do nothing;
  end if;
end $$;
create function app.ops_notify_unit(p_tenant uuid, p_unit uuid, p_title text, p_body text) returns void
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select user_id from public.unit_memberships where tenant_id = p_tenant and unit_id = p_unit and status = 'active' loop
    perform app.ops_notify(p_tenant, r.user_id, p_title, p_body);
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Despachante único: registro privado de áreas e repetição idempotente
-- -----------------------------------------------------------------------------
create table app.ops_areas (
  area text primary key check (area ~ '^[a-z_]{3,30}$'),
  module_key text not null references public.module_catalog(key),
  audience text not null check (audience in ('admin', 'staff', 'member')),
  always text[] not null default '{}'       -- ações permitidas com assinatura restrita (devolver, dar saída, revogar)
);
create table app.ops_requests (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null,
  request uuid not null,
  area text not null,
  action text not null,
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id, request)
);
create index ops_requests_age_idx on app.ops_requests (created_at);
revoke all on app.ops_areas, app.ops_requests from public, anon, authenticated;

create function app.ops_gate(p_tenant uuid, p_area text) returns app.ops_areas
language plpgsql stable security definer set search_path = '' as $$
declare a app.ops_areas;
begin
  select * into a from app.ops_areas where area = p_area;
  if not found then raise exception 'Área desconhecida.' using errcode = '42501'; end if;
  perform app.require(case a.audience when 'admin' then app.is_admin(p_tenant) when 'staff' then app.is_staff(p_tenant)
    else app.is_staff(p_tenant) or app.has_role(p_tenant, array['morador']) end);
  perform app.require_module(p_tenant, a.module_key);
  return a;
end $$;

create function public.ops_view(p_tenant uuid, p_area text, p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a app.ops_areas := app.ops_gate(p_tenant, p_area); r jsonb;
begin
  execute format('select app.%I($1, $2)', a.area || '_view') into r using p_tenant, coalesce(p_args, '{}'::jsonb);
  return r;
end $$;

create function public.ops_do(p_tenant uuid, p_area text, p_action text, p_request uuid, p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a app.ops_areas := app.ops_gate(p_tenant, p_area); r jsonb; q app.ops_requests;
begin
  if p_request is null or coalesce(p_action, '') !~ '^[a-z_]{2,30}$' or jsonb_typeof(coalesce(p_data, '{}'::jsonb)) <> 'object'
     or length(p_data::text) > (case when p_area = 'import' then 4000000 else 200000 end) then raise exception 'Requisição inválida.' using errcode = '22023'; end if;
  perform app.require(p_action = any (a.always) or app.can_operate(p_tenant), 'Condomínio com acesso restrito: novos registros indisponíveis.');
  -- A mesma requisição simultânea espera a primeira terminar e devolve o mesmo resultado.
  insert into app.ops_requests (tenant_id, user_id, request, area, action) values (p_tenant, auth.uid(), p_request, p_area, p_action) on conflict do nothing;
  if not found then
    select * into q from app.ops_requests where tenant_id = p_tenant and user_id = auth.uid() and request = p_request;
    perform app.require(q.area = p_area and q.action = p_action, 'Requisição já utilizada em outra ação.');
    return coalesce(q.result, '{}'::jsonb) || jsonb_build_object('replayed', true);
  end if;
  execute format('select app.%I($1, $2, $3, $4)', a.area || '_do') into r using p_tenant, p_action, coalesce(p_data, '{}'::jsonb), p_request;
  if r is null then raise exception 'Ação indisponível nesta área.' using errcode = '22023'; end if;
  update app.ops_requests set result = r - 'secret' - 'qr' where tenant_id = p_tenant and user_id = auth.uid() and request = p_request;
  -- Relato com identidade protegida: a auditoria registra que houve um relato, sem autor nem identificador (a administração lê audit_logs).
  if p_area = 'community' and p_action = 'complain' and not app.ops_yes(coalesce(p_data, '{}'::jsonb), 'identified') then
    insert into public.audit_logs (tenant_id, action, target_type, data) values (p_tenant, 'ops.community.complain', p_area, jsonb_build_object('protegido', true));
  else perform app.audit(p_tenant, 'ops.' || p_area || '.' || p_action, p_area, r->>'id', jsonb_strip_nulls(jsonb_build_object('state', r->>'state'))); end if;
  return r;
exception
  when unique_violation then raise exception 'Já existe um registro igual ou em conflito.' using errcode = 'P0001';
  when check_violation then raise exception 'Dados fora do permitido.' using errcode = '22023';
  when not_null_violation then raise exception 'Preencha os campos obrigatórios.' using errcode = '22023';
  when foreign_key_violation then raise exception 'Registro relacionado não encontrado neste condomínio.' using errcode = 'P0002';
end $$;

-- -----------------------------------------------------------------------------
-- Plantão e alertas (deduplicados, com aceite, substituto e recuperação)
-- -----------------------------------------------------------------------------
create table public.duty_roster (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  position int not null default 1 check (position between 1 and 20),
  weekdays smallint[], time_from time, time_until time,
  phone text check (phone is null or phone ~ '^\+?\d{10,15}$'),
  active boolean not null default true,
  check ((time_from is null) = (time_until is null) and (time_from is null or time_from <> time_until)),
  unique (tenant_id, id)
);
create index duty_roster_idx on public.duty_roster (tenant_id, position) where active;
-- Quem está de plantão agora (só vínculo ativo). Sem escala vigente: administração, para nunca ficar sem responsável.
create function app.on_duty(p_tenant uuid) returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(nullif((select array_agg(user_id order by position, id) from public.duty_roster r where tenant_id = p_tenant and active
      and app.ops_window_ok(weekdays, time_from, time_until, app.tenant_local(p_tenant))
      and exists (select 1 from public.tenant_memberships m where m.tenant_id = p_tenant and m.user_id = r.user_id and m.status = 'active' and m.role in ('admin', 'porteiro'))), '{}'),
    (select array_agg(user_id order by created_at) from public.tenant_memberships where tenant_id = p_tenant and role = 'admin' and status = 'active'), '{}')
$$;

create table public.ops_alerts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z_.]{3,40}$'),
  severity text not null check (severity in ('info', 'atencao', 'urgente')),
  title text not null check (length(title) between 3 and 160),
  ref_type text, ref_id uuid,
  dedupe text not null check (length(dedupe) <= 160),
  occurrences int not null default 1,
  assignee uuid references auth.users(id) on delete set null,
  substitute uuid references auth.users(id) on delete set null,
  due_at timestamptz not null,
  acked_by uuid references auth.users(id) on delete set null, acked_at timestamptz,
  escalated_at timestamptz,
  resolved_at timestamptz, resolved_by uuid references auth.users(id) on delete set null, resolution text check (length(resolution) <= 300),
  data jsonb not null default '{}'::jsonb check (length(data::text) <= 2000),
  created_at timestamptz not null default now(), last_at timestamptz not null default now()
);
create unique index ops_alerts_open_uq on public.ops_alerts (tenant_id, dedupe) where resolved_at is null;
create index ops_alerts_due_idx on public.ops_alerts (due_at) where resolved_at is null and acked_at is null and escalated_at is null;
create index ops_alerts_tenant_idx on public.ops_alerts (tenant_id, created_at desc);

create function app.ops_raise(p_tenant uuid, p_kind text, p_severity text, p_title text, p_ref_type text, p_ref uuid, p_dedupe text,
  p_within interval default interval '10 minutes', p_data jsonb default '{}'::jsonb, p_assignee uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v public.ops_alerts; duty uuid[] := app.on_duty(p_tenant); who uuid;
begin
  who := coalesce(p_assignee, duty[1]);
  insert into public.ops_alerts as a (tenant_id, kind, severity, title, ref_type, ref_id, dedupe, assignee, substitute, due_at, data, created_at, last_at)
  values (p_tenant, p_kind, p_severity, left(p_title, 160), p_ref_type, p_ref, p_dedupe, who,
    (select u from unnest(duty) with ordinality x(u, o) where u is distinct from who order by o limit 1), app.now() + p_within, p_data, app.now(), app.now())
  on conflict (tenant_id, dedupe) where resolved_at is null do update set occurrences = a.occurrences + 1, last_at = excluded.last_at, data = a.data || excluded.data
  returning * into v;
  if v.occurrences = 1 then
    perform app.ops_notify(p_tenant, v.assignee, 'Alerta operacional', v.title);
    perform app.emit_event(p_tenant, 'alert.raised.v1', 'alert', v.id, jsonb_build_object('alert_id', v.id, 'kind', v.kind, 'severity', v.severity), 'alert.raised.v1:' || v.id);
  end if;
  return v.id;
end $$;
create function app.ops_clear(p_tenant uuid, p_dedupe text, p_note text) returns void
language sql security definer set search_path = '' as $$
  update public.ops_alerts set resolved_at = app.now(), resolved_by = auth.uid(), resolution = left(p_note, 300)
   where tenant_id = p_tenant and dedupe = p_dedupe and resolved_at is null
$$;

-- Escalonamento e rotinas das áreas. Uma falha não interrompe as demais; sem módulo ligado não há trabalho a fazer.
create table app.ops_ticks (fn text primary key check (fn ~ '^[a-z_]{3,40}$'), sort int not null default 100);
revoke all on app.ops_ticks from public, anon, authenticated;
create function public.ops_tick() returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.ops_alerts; n int := 0; r record; out jsonb := '{}'::jsonb;
begin
  for a in update public.ops_alerts set escalated_at = app.now()
     where resolved_at is null and acked_at is null and escalated_at is null and due_at <= app.now() returning * loop
    perform app.ops_notify(a.tenant_id, coalesce(a.substitute, (app.on_duty(a.tenant_id))[1]), 'Alerta sem aceite', a.title);
    n := n + 1;
  end loop;
  out := jsonb_build_object('escalated', n);
  for r in select fn from app.ops_ticks order by sort, fn loop
    begin
      execute format('select app.%I()', r.fn) into n;
      out := out || jsonb_build_object(r.fn, n);
    exception when others then out := out || jsonb_build_object(r.fn, 'erro ' || sqlstate);
    end;
  end loop;
  delete from app.ops_requests where created_at < now() - interval '30 days';
  return out;
end $$;

-- Área "alerts": lista, aceite, resolução e escala de plantão (módulo Continuidade).
insert into app.ops_areas values ('alerts', 'continuity', 'staff', array['ack', 'resolve']);
create function app.alert_json(a public.ops_alerts) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'kind', a.kind, 'severity', a.severity, 'title', a.title, 'ref_type', a.ref_type, 'ref_id', a.ref_id, 'occurrences', a.occurrences,
    'assignee', app.who(a.assignee), 'mine', a.assignee = auth.uid() or a.substitute = auth.uid(), 'substitute', app.who(a.substitute), 'due_at', a.due_at,
    'acked_at', a.acked_at, 'acked_by', app.who(a.acked_by), 'escalated_at', a.escalated_at, 'resolved_at', a.resolved_at, 'resolution', a.resolution,
    'data', a.data, 'created_at', a.created_at, 'last_at', a.last_at,
    'state', case when a.resolved_at is not null then 'resolvido' when a.acked_at is not null then 'em_atendimento' when a.escalated_at is not null then 'escalonado' else 'aberto' end)
$$;
create function app.alerts_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'items', (select coalesce(jsonb_agg(app.alert_json(a) order by (a.resolved_at is null) desc, array_position(array['urgente', 'atencao', 'info'], a.severity), a.created_at desc), '[]'::jsonb)
      from (select * from public.ops_alerts where tenant_id = p_tenant order by (resolved_at is null) desc, created_at desc limit 100) a),
    'duty', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'user_id', d.user_id, 'name', app.who(d.user_id), 'position', d.position,
        'window', app.ops_window_text(d.weekdays, d.time_from, d.time_until), 'phone', d.phone) order by d.position), '[]'::jsonb) from public.duty_roster d where d.tenant_id = p_tenant and d.active),
    'now', (select coalesce(jsonb_agg(app.who(u)), '[]'::jsonb) from unnest(app.on_duty(p_tenant)) u),
    'team', app.ops_team(p_tenant), 'can_manage', app.has_perm(p_tenant, 'team'))
$$;
create function app.alerts_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.ops_alerts; v uuid;
begin
  if p_action in ('duty_add', 'duty_remove') then
    perform app.require(app.has_perm(p_tenant, 'team'), 'Somente quem gerencia a equipe altera o plantão.');
    if p_action = 'duty_add' then
      insert into public.duty_roster (id, tenant_id, user_id, position, weekdays, time_from, time_until, phone)
      values (p_id, p_tenant, app.ops_staff_user(p_tenant, d, 'user_id'), app.ops_n(d, 'position', 1, 20, 1)::int, app.ops_days(d, 'weekdays'), app.ops_hour(d, 'time_from'),
        app.ops_hour(d, 'time_until'), app.digits(d->>'phone')) returning id into v;
    else
      update public.duty_roster set active = false where tenant_id = p_tenant and id = app.ops_id(d, 'id') returning id into v;
      if v is null then perform app.ops_fail('Plantão não encontrado.'); end if;
    end if;
    return jsonb_build_object('id', v);
  end if;
  select * into a from public.ops_alerts where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
  if not found then perform app.ops_fail('Alerta não encontrado.'); end if;
  if p_action = 'to_incident' then      -- o mesmo alerta gera uma ocorrência só, com a referência guardada nos dois lados
    perform app.require_module(p_tenant, 'incident'); if a.data ? 'incident_id' then return jsonb_build_object('id', a.data->>'incident_id', 'state', 'aberta', 'repeated', true); end if;
    insert into public.incidents (tenant_id, category, severity, title, description, created_by, idempotency_key, created_at) values (p_tenant, 'seguranca', case a.severity when 'urgente' then 'alta' when 'atencao' then 'media' else 'baixa' end, left(a.title, 120), 'Aberta a partir de um alerta operacional.', auth.uid(), 'alerta-' || a.id, app.now()) returning id into v;
    update public.ops_alerts set data = data || jsonb_build_object('incident_id', v) where id = a.id; return jsonb_build_object('id', v, 'state', 'aberta');
  end if;
  if a.resolved_at is not null then perform app.ops_fail('Alerta já encerrado.'); end if;
  if p_action = 'ack' then
    if a.acked_at is not null then perform app.ops_fail('Alerta já assumido por ' || coalesce(app.who(a.acked_by), 'outra pessoa') || '.'); end if;
    update public.ops_alerts set acked_at = app.now(), acked_by = auth.uid(), assignee = auth.uid() where id = a.id;
    return jsonb_build_object('id', a.id, 'state', 'em_atendimento');
  elsif p_action = 'resolve' then
    update public.ops_alerts set resolved_at = app.now(), resolved_by = auth.uid(), resolution = app.ops_s(d, 'note', 3, 300, 'Resultado') where id = a.id;
    return jsonb_build_object('id', a.id, 'state', 'resolvido');
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- PP-01: diagnóstico das quatro camadas, sem ligar nada por conta própria
-- -----------------------------------------------------------------------------
create table app.module_needs (module_key text not null references public.module_catalog(key), needs text not null references public.module_catalog(key), why text not null, primary key (module_key, needs));
insert into app.module_needs values
  ('cctv', 'concierge', 'O gateway local é gerenciado na Portaria.'), ('unattended', 'continuity', 'Plantão e alertas ficam em Continuidade.'),
  ('portaria_plus', 'visitors', 'As fichas de visita ficam em Visitantes.'), ('portaria_plus', 'concierge', 'O plantão fica na Central da portaria.'),
  ('lodging', 'visitors', 'Hóspedes entram pela ficha de visita.'), ('business', 'visitors', 'Visitantes de empresas entram pela ficha de visita.'),
  ('biometrics', 'access_control', 'A biometria só complementa o controle de acesso.'), ('patrol', 'continuity', 'O atraso da ronda gera alerta com responsável.');
revoke all on app.module_needs from public, anon, authenticated;

create function app.module_layers(p_tenant uuid, p_user uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', c.key, 'name', c.name, 'description', c.description,
      'contract', case when not c.available then 'indisponivel' when e.tenant_id is null then case when c.default_on then 'contratado' else 'nao_contratado' end
        when not e.enabled then 'nao_contratado' when e.valid_until <= app.now() then 'vencido' else 'contratado' end,
      'valid_until', e.valid_until, 'paused', coalesce(f.paused, false),
      'denied', (select count(*) from public.tenant_module_denials x where x.tenant_id = p_tenant and x.module_key = c.key),
      'enabled', app.module_enabled(p_tenant, c.key),
      'missing', (select coalesce(jsonb_agg(jsonb_build_object('key', n.needs, 'name', q.name, 'why', n.why)), '[]'::jsonb) from app.module_needs n join public.module_catalog q on q.key = n.needs
                   where n.module_key = c.key and not app.module_enabled(p_tenant, n.needs)),
      'technical', case when c.key = 'cctv' then (select jsonb_build_object('devices', count(*), 'ready', count(*) filter (where g.homologation_status = 'tested_field' and g.state = 'online'))
          from public.gateway_devices g where g.tenant_id = p_tenant and g.device_type in ('camera', 'nvr'))
        when c.key = 'access_control' then (select jsonb_build_object('devices', count(*), 'ready', 0) from public.gateway_devices g where g.tenant_id = p_tenant and g.device_type = 'access_point') end)
      order by c.sort), '[]'::jsonb)
    from public.module_catalog c left join public.tenant_module_entitlements e on e.tenant_id = p_tenant and e.module_key = c.key
    left join public.tenant_module_prefs f on f.tenant_id = p_tenant and f.module_key = c.key
$$;
create function public.module_diagnostics(p_tenant uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  return jsonb_build_object('modules', app.module_layers(p_tenant, auth.uid()), 'team', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', coalesce(app.who(m.user_id), 'Equipe'), 'role', m.role,
      'denied', (select coalesce(jsonb_agg(x.module_key), '[]'::jsonb) from public.tenant_module_denials x where x.membership_id = m.id)) order by app.who(m.user_id)), '[]'::jsonb)
    from public.tenant_memberships m where m.tenant_id = p_tenant and m.role in ('admin', 'porteiro') and m.status = 'active'));
end $$;
-- Síndico pausa/retoma módulo CONTRATADO ou restringe um funcionário. Não contrata nem homologa equipamento.
create function public.module_configure(p_tenant uuid, p_module text, p_paused boolean, p_reason text default null, p_member uuid default null, p_deny boolean default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  if p_module = 'parcels' or not exists (select 1 from public.module_catalog where key = p_module) then raise exception 'Este módulo não pode ser alterado aqui.' using errcode = '22023'; end if;
  if p_member is not null then
    perform app.require(app.has_perm(p_tenant, 'team'), 'Requer permissão da equipe.');
    if not exists (select 1 from public.tenant_memberships where id = p_member and tenant_id = p_tenant and role in ('admin', 'porteiro') and status = 'active' and user_id <> auth.uid()) then
      raise exception 'Escolha outra pessoa ativa da equipe.' using errcode = '22023'; end if;
    if p_deny then insert into public.tenant_module_denials (tenant_id, membership_id, module_key, created_by) values (p_tenant, p_member, p_module, auth.uid()) on conflict do nothing;
    else delete from public.tenant_module_denials where membership_id = p_member and module_key = p_module; end if;
    perform app.audit(p_tenant, 'module.member', 'membership', p_member::text, jsonb_build_object('module', p_module, 'denied', p_deny));
    return jsonb_build_object('ok', true);
  end if;
  if not coalesce((select enabled and (valid_until is null or valid_until > app.now()) from public.tenant_module_entitlements where tenant_id = p_tenant and module_key = p_module),
      (select default_on from public.module_catalog where key = p_module)) then
    raise exception 'Módulo não contratado. Fale com o Portaria Prime.' using errcode = 'P0001'; end if;
  if p_paused and length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo da pausa (mín. 5 caracteres).' using errcode = '22023'; end if;
  insert into public.tenant_module_prefs (tenant_id, module_key, paused, reason, updated_by) values (p_tenant, p_module, p_paused, left(btrim(p_reason), 200), auth.uid())
  on conflict (tenant_id, module_key) do update set paused = excluded.paused, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now();
  perform app.audit(p_tenant, case when p_paused then 'module.paused' else 'module.resumed' end, 'module', p_module, jsonb_build_object('reason', left(p_reason, 200)));
  return jsonb_build_object('ok', true, 'enabled', app.module_enabled(p_tenant, p_module));
end $$;

-- Fecha só as tabelas informadas (as novas) e as funções privadas das áreas. Chamada no fim de cada migration da entrega.
create function app.ops_seal(variadic p_tables text[]) returns void language plpgsql set search_path = '' as $$
declare r record;
begin
  for r in select format('public.%I', x) t from unnest(p_tables) x loop
    execute format('alter table %s enable row level security', r.t);
    execute format('revoke all on %s from public, anon, authenticated', r.t);
    execute format('grant all on %s to service_role', r.t);
  end loop;
  for r in select p.oid::regprocedure f from pg_catalog.pg_proc p where p.pronamespace = 'app'::regnamespace
      and (p.proname like 'ops\_%' or p.proname in (select area || '_view' from app.ops_areas union select area || '_do' from app.ops_areas union select fn from app.ops_ticks)
        or p.proname in ('who', 'unit_name', 'on_duty', 'alert_json', 'module_layers')) loop
    execute format('revoke all on function %s from public, anon, authenticated', r.f);
  end loop;
end $$;
select app.ops_seal('tenant_module_prefs', 'tenant_module_denials', 'duty_roster', 'ops_alerts');
revoke all on function public.ops_view(uuid, text, jsonb), public.ops_do(uuid, text, text, uuid, jsonb), public.ops_tick(), public.module_diagnostics(uuid),
  public.module_configure(uuid, text, boolean, text, uuid, boolean) from public, anon;
revoke all on function public.ops_tick() from authenticated;
grant execute on function public.ops_view(uuid, text, jsonb), public.ops_do(uuid, text, text, uuid, jsonb), public.module_diagnostics(uuid),
  public.module_configure(uuid, text, boolean, text, uuid, boolean) to authenticated;
grant execute on function public.ops_tick() to service_role;

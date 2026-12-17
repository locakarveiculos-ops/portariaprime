-- =============================================================================
-- OCR de etiquetas · modos por condomínio (PaddleOCR local + Gemini de reserva). Aditiva. Só ensaiada localmente.
--
-- Padrão: TODO condomínio fica no modo 'current' (fluxo atual, Gemini, sem nenhuma dependência do serviço novo).
-- Ausência de configuração = 'current'. Chave geral ('ocr_new_paths' = 'off') força 'current' para todos e
-- prevalece sobre o modo gravado em itens do lote.
--
-- Modos: current | shadow (comparação silenciosa, sem efeito) | hybrid (local primeiro, 1 reserva no máximo,
-- operador confirma) | local (só serviço próprio, zero Gemini) | economy (bancada, Gemini econômico).
--
-- Peças:
--  1) ocr_policies + histórico imutável; alteração só pela plataforma (modules_manage), com motivo e auditoria.
--  2) Franquia por LEITURA LÓGICA (consume_ocr_op / batch_consume_ocr_op): fallback, comparação e repetição de
--     transporte não debitam duas vezes. O caminho atual continua usando consume_ocr como hoje.
--  3) Orçamento externo atômico (ocr_external_reserve/finish): limite diário e mensal por condomínio, 1 chamada por
--     leitura lógica, disjuntor após falhas seguidas; despesa externa separada do consumo do cliente.
--  4) Hipóteses de unidade conferidas no cadastro em 1 chamada (match_recipient_hypotheses / batch_match_hypotheses).
--  5) Lote: modo congelado por item; itens claros confirmados em conjunto pelo operador (batch_confirm_items) —
--     nenhum novo caminho de gravação automática.
--  6) Comparação silenciosa: fila própria (ocr_shadow_jobs), amostragem e capacidade limitadas, papel ocr_eval sem
--     permissão nas RPCs operacionais, resultados só agregados para a plataforma.
-- =============================================================================

create table if not exists public.ocr_policies (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  mode text not null default 'current' check (mode in ('current', 'shadow', 'hybrid', 'local', 'economy')),
  shadow_sample_pct int not null default 0 check (shadow_sample_pct between 0 and 100),
  shadow_max_pending int not null default 50 check (shadow_max_pending between 0 and 500),
  shadow_max_per_hour int not null default 60 check (shadow_max_per_hour between 0 and 2000),
  gemini_daily_limit int not null default 0 check (gemini_daily_limit between 0 and 5000),
  gemini_monthly_limit int not null default 0 check (gemini_monthly_limit between 0 and 100000),
  gemini_breaker_failures int not null default 5 check (gemini_breaker_failures between 1 and 50),
  ui_deadline_ms int not null default 8000 check (ui_deadline_ms between 2000 and 15000),
  -- Híbrido: fração ESTÁVEL (pelo id da operação) das leituras individuais; lote é ativação separada.
  hybrid_pct int not null default 0 check (hybrid_pct between 0 and 100),
  hybrid_batch boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create table if not exists public.ocr_policy_history (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  before jsonb, after jsonb not null, reason text not null check (length(btrim(reason)) between 5 and 300),
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now()
);
create or replace function app.ocr_history_immutable() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'Histórico de política de OCR é imutável.' using errcode = '42501'; end $$;
drop trigger if exists ocr_policy_history_immutable on public.ocr_policy_history;
create trigger ocr_policy_history_immutable before update or delete on public.ocr_policy_history
  for each row execute function app.ocr_history_immutable();

alter table public.ocr_policies enable row level security;
alter table public.ocr_policy_history enable row level security;
revoke all on public.ocr_policies, public.ocr_policy_history from public, anon, authenticated;
grant all on public.ocr_policies, public.ocr_policy_history to service_role;

-- Chave geral: só 'off' explícito desliga os caminhos novos (padrão = permitido, pois cada condomínio é 'current').
create or replace function app.ocr_new_paths_on() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select value from app.config where key = 'ocr_new_paths'), 'on') <> 'off'
$$;

-- Piloto: lista de permissão com EXATAMENTE um condomínio, mantida no servidor (app.config 'ocr_pilot_tenant' = uuid).
-- Valor ausente, inválido ou de condomínio inativo = ninguém sai do modo atual. Nunca vem do navegador.
create or replace function app.ocr_pilot_tenant() returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v text := (select value from app.config where key = 'ocr_pilot_tenant'); t uuid;
begin
  if v is null or v !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
  select id into t from public.tenants where id = v::uuid and status = 'active';
  return t;
end $$;

create or replace function app.ocr_policy(p_tenant uuid) returns public.ocr_policies
language plpgsql stable security definer set search_path = '' as $$
declare v public.ocr_policies;
begin
  select * into v from public.ocr_policies where tenant_id = p_tenant;
  if not found then v.tenant_id := p_tenant; v.mode := 'current'; v.shadow_sample_pct := 0; v.shadow_max_pending := 50;
    v.shadow_max_per_hour := 60; v.gemini_daily_limit := 0; v.gemini_monthly_limit := 0; v.gemini_breaker_failures := 5;
    v.ui_deadline_ms := 8000; v.hybrid_pct := 0; v.hybrid_batch := false;
  end if;
  -- Chave geral desligada OU condomínio fora da lista do piloto = modo atual (nenhuma política é herdada por outro).
  if not app.ocr_new_paths_on() or p_tenant is distinct from app.ocr_pilot_tenant() then v.mode := 'current'; v.shadow_sample_pct := 0; end if;
  return v;
end $$;

/** Modo efetivo para a equipe (o servidor usa com a sessão do operador; a tela só ajusta textos). */
create or replace function public.ocr_policy_for(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.ocr_policies := app.ocr_policy(p_tenant);
begin
  perform app.require(app.is_staff(p_tenant));
  return jsonb_build_object('mode', v.mode, 'ui_deadline_ms', v.ui_deadline_ms, 'shadow_sample_pct', v.shadow_sample_pct, 'hybrid_pct', v.hybrid_pct,
    'gemini_allowed', v.mode in ('hybrid', 'economy') and v.gemini_daily_limit > 0 and v.gemini_monthly_limit > 0);
end $$;

/** Plataforma (owner, modules_manage): altera a política de um condomínio, com motivo, histórico e auditoria. */
create or replace function public.platform_ocr_policy_set(p_tenant uuid, p_cfg jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.ocr_policies; a public.ocr_policies; c public.ocr_policies;
begin
  perform app.platform_require('modules_manage');
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo (mín. 5 caracteres).' using errcode = '22023'; end if;
  if coalesce(jsonb_typeof(p_cfg), '') <> 'object' then raise exception 'Configuração inválida.' using errcode = '22023'; end if;
  if not exists (select 1 from public.tenants where id = p_tenant) then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
  select * into b from public.ocr_policies where tenant_id = p_tenant for update;
  if b.tenant_id is not null then c := b; else c := app.ocr_policy(p_tenant); c.mode := 'current'; end if;
  if coalesce(p_cfg->>'mode', c.mode) <> 'current' and p_tenant is distinct from app.ocr_pilot_tenant() then
    raise exception 'Somente o condomínio piloto pode sair do modo atual.' using errcode = '42501';
  end if;
  insert into public.ocr_policies as x (tenant_id, mode, shadow_sample_pct, shadow_max_pending, shadow_max_per_hour, gemini_daily_limit,
    gemini_monthly_limit, gemini_breaker_failures, ui_deadline_ms, hybrid_pct, hybrid_batch, updated_by, updated_at)
  values (p_tenant, coalesce(p_cfg->>'mode', c.mode), coalesce((p_cfg->>'shadow_sample_pct')::int, c.shadow_sample_pct),
    coalesce((p_cfg->>'shadow_max_pending')::int, c.shadow_max_pending), coalesce((p_cfg->>'shadow_max_per_hour')::int, c.shadow_max_per_hour),
    coalesce((p_cfg->>'gemini_daily_limit')::int, c.gemini_daily_limit), coalesce((p_cfg->>'gemini_monthly_limit')::int, c.gemini_monthly_limit),
    coalesce((p_cfg->>'gemini_breaker_failures')::int, c.gemini_breaker_failures), coalesce((p_cfg->>'ui_deadline_ms')::int, c.ui_deadline_ms),
    coalesce((p_cfg->>'hybrid_pct')::int, c.hybrid_pct, 0), coalesce((p_cfg->>'hybrid_batch')::boolean, c.hybrid_batch, false),
    auth.uid(), now())
  on conflict (tenant_id) do update set mode = excluded.mode, shadow_sample_pct = excluded.shadow_sample_pct,
    shadow_max_pending = excluded.shadow_max_pending, shadow_max_per_hour = excluded.shadow_max_per_hour,
    gemini_daily_limit = excluded.gemini_daily_limit, gemini_monthly_limit = excluded.gemini_monthly_limit,
    gemini_breaker_failures = excluded.gemini_breaker_failures, ui_deadline_ms = excluded.ui_deadline_ms,
    hybrid_pct = excluded.hybrid_pct, hybrid_batch = excluded.hybrid_batch,
    updated_by = excluded.updated_by, updated_at = now()
  returning * into a;
  insert into public.ocr_policy_history (tenant_id, before, after, reason, changed_by)
  values (p_tenant, case when b.tenant_id is null then null else to_jsonb(b) - 'updated_by' end, to_jsonb(a) - 'updated_by', btrim(p_reason), auth.uid());
  perform app.audit(p_tenant, 'ocr.policy_changed', 'tenant', p_tenant::text,
    jsonb_build_object('mode', a.mode, 'before', b.mode, 'reason', btrim(p_reason)));
  return to_jsonb(a) - 'updated_by';
exception when check_violation or invalid_text_representation then raise exception 'Valores fora do permitido.' using errcode = '22023';
end $$;

/** Chave geral (plataforma): 'off' devolve todos ao modo atual imediatamente, inclusive itens em fila. */
create or replace function public.platform_ocr_global_set(p_on boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform app.platform_require('modules_manage');
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo (mín. 5 caracteres).' using errcode = '22023'; end if;
  insert into app.config (key, value) values ('ocr_new_paths', case when p_on then 'on' else 'off' end)
  on conflict (key) do update set value = excluded.value;
  if not p_on then   -- desligar invalida a comparação pendente (o oficial nunca depende dela)
    update public.ocr_shadow_jobs set status = 'dropped', drop_reason = 'global_off', locked_until = null, finished_at = now()
     where status in ('queued', 'running');
  end if;
  insert into public.audit_logs (tenant_id, actor_id, action, target_type, target_id, data)
  values (null, auth.uid(), 'ocr.global_switch', 'platform', 'ocr_new_paths', jsonb_build_object('on', p_on, 'reason', btrim(p_reason)));
  return jsonb_build_object('on', p_on);
end $$;

/**
 * Define o ÚNICO condomínio do piloto pelo id imutável (ativo). null = nenhum (todos no modo atual).
 * Trocar de piloto exige o anterior já de volta ao modo atual.
 */
create or replace function public.platform_ocr_pilot_set(p_tenant uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare cur uuid := app.ocr_pilot_tenant(); t public.tenants;
begin
  perform app.platform_require('modules_manage');
  if length(btrim(coalesce(p_reason, ''))) < 5 then raise exception 'Informe o motivo (mín. 5 caracteres).' using errcode = '22023'; end if;
  if p_tenant is not null then
    select * into t from public.tenants where id = p_tenant;
    if not found or t.status <> 'active' then raise exception 'Condomínio não encontrado ou inativo.' using errcode = 'P0002'; end if;
  end if;
  if cur is not null and cur is distinct from p_tenant
     and exists (select 1 from public.ocr_policies where tenant_id = cur and mode <> 'current') then
    raise exception 'Volte o piloto atual ao modo atual antes de trocar.' using errcode = '55000';
  end if;
  if p_tenant is null then delete from app.config where key = 'ocr_pilot_tenant';
  else insert into app.config (key, value) values ('ocr_pilot_tenant', p_tenant::text) on conflict (key) do update set value = excluded.value; end if;
  insert into public.audit_logs (tenant_id, actor_id, action, target_type, target_id, data)
  values (p_tenant, auth.uid(), 'ocr.pilot_set', 'platform', 'ocr_pilot_tenant',
          jsonb_build_object('before', cur, 'after', p_tenant, 'reason', btrim(p_reason)));
  return jsonb_build_object('pilot_tenant', p_tenant);
end $$;

/** "Voltar ao Gemini": condomínio no modo atual na hora, amostragem zero e comparação pendente invalidada. */
create or replace function public.platform_ocr_revert(p_tenant uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb; n int;
begin
  r := public.platform_ocr_policy_set(p_tenant, jsonb_build_object('mode', 'current', 'shadow_sample_pct', 0, 'hybrid_pct', 0, 'hybrid_batch', false), p_reason);
  update public.ocr_shadow_jobs set status = 'dropped', drop_reason = 'reverted', locked_until = null, finished_at = now()
   where tenant_id = p_tenant and status in ('queued', 'running');
  get diagnostics n = row_count;
  return r || jsonb_build_object('pending_dropped', n);
end $$;

create or replace function public.platform_ocr_policies() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('tenants');
  return jsonb_build_object('global_on', app.ocr_new_paths_on(),
    'pilot', (select jsonb_build_object('tenant_id', t.id, 'name', t.name, 'slug', t.slug, 'effective_mode', (app.ocr_policy(t.id)).mode,
                'effective_sample_pct', (app.ocr_policy(t.id)).shadow_sample_pct) from public.tenants t where t.id = app.ocr_pilot_tenant()),
    'non_current_outside_pilot', (select count(*) from public.ocr_policies p where p.mode <> 'current' and p.tenant_id is distinct from app.ocr_pilot_tenant()),
    'policies', coalesce((select jsonb_agg(to_jsonb(p) - 'updated_by' || jsonb_build_object('tenant_name', t.name) order by t.name)
      from public.ocr_policies p join public.tenants t on t.id = p.tenant_id), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('tenant_id', h.tenant_id, 'mode_before', h.before->>'mode', 'mode_after', h.after->>'mode',
        'reason', h.reason, 'changed_at', h.changed_at) order by h.changed_at desc)
      from (select * from public.ocr_policy_history order by changed_at desc limit 50) h), '[]'::jsonb));
end $$;

-- -----------------------------------------------------------------------------
-- 2) Franquia por leitura lógica
-- -----------------------------------------------------------------------------
create table if not exists public.ocr_operations (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  op_id text not null check (op_id ~ '^[A-Za-z0-9:_-]{8,80}$'),
  flow text not null check (flow in ('single', 'batch')),
  mode text not null check (mode in ('current', 'shadow', 'hybrid', 'local', 'economy')),
  consumed boolean not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, op_id)
);
alter table public.ocr_operations enable row level security;
revoke all on public.ocr_operations from public, anon, authenticated;
grant all on public.ocr_operations to service_role;

create or replace function public.consume_ocr_op(p_tenant uuid, p_op text, p_mode text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v boolean;
begin
  perform app.require(app.is_staff(p_tenant));
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':ocrop:' || coalesce(p_op, ''), 0));
  select consumed into v from public.ocr_operations where tenant_id = p_tenant and op_id = p_op;
  if found then return v; end if;                       -- repetição de transporte: mesma decisão, sem novo débito
  v := public.consume_ocr(p_tenant);
  insert into public.ocr_operations (tenant_id, op_id, flow, mode, consumed) values (p_tenant, p_op, 'single', p_mode, v);
  return v;
end $$;

create or replace function public.batch_consume_ocr_op(p_item uuid, p_mode text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items; v boolean;
begin
  select * into i from public.package_batch_items where id = p_item;
  if not found then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(i.tenant_id::text || ':ocrop:item:' || i.id::text, 0));
  select consumed into v from public.ocr_operations where tenant_id = i.tenant_id and op_id = 'item:' || i.id::text;
  if found then return v; end if;                       -- nova tentativa do mesmo item: não debita de novo
  perform app.batch_as(i.batch_id);
  v := public.consume_ocr(i.tenant_id);
  insert into public.ocr_operations (tenant_id, op_id, flow, mode, consumed) values (i.tenant_id, 'item:' || i.id::text, 'batch', p_mode, v);
  return v;
end $$;

-- -----------------------------------------------------------------------------
-- 3) Orçamento externo (Gemini) atômico, separado do consumo do cliente
-- -----------------------------------------------------------------------------
create table if not exists public.ocr_external_usage (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  op_id text not null,
  provider text not null default 'gemini',
  model_requested text not null check (length(model_requested) <= 80),
  model_returned text check (model_returned is null or length(model_returned) <= 80),
  reason text check (reason is null or length(reason) <= 80),
  status text not null default 'reserved' check (status in ('reserved', 'ok', 'error', 'timeout_uncertain', 'invalid_response')),
  latency_ms int,
  prompt_tokens int, candidates_tokens int, thoughts_tokens int, cached_tokens int,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (tenant_id, op_id, provider)
);
create index if not exists ocr_external_usage_recent on public.ocr_external_usage (tenant_id, created_at desc);
alter table public.ocr_external_usage enable row level security;
revoke all on public.ocr_external_usage from public, anon, authenticated;
grant all on public.ocr_external_usage to service_role;

create or replace function public.ocr_external_reserve(p_tenant uuid, p_op text, p_model text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.ocr_policies := app.ocr_policy(p_tenant); tz text; n_day int; n_month int; fails int; r public.ocr_external_usage;
begin
  if v.mode not in ('hybrid', 'economy') then return jsonb_build_object('refused', 'mode'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':ocr_budget', 0));   -- disputa entre filas concorrentes
  if exists (select 1 from public.ocr_external_usage where tenant_id = p_tenant and op_id = p_op) then
    return jsonb_build_object('refused', 'already_used');                                -- 1 consulta por leitura lógica
  end if;
  select timezone into tz from public.tenants where id = p_tenant;
  select count(*) filter (where created_at >= date_trunc('day', now() at time zone coalesce(tz, 'America/Sao_Paulo')) at time zone coalesce(tz, 'America/Sao_Paulo')),
         count(*) filter (where created_at >= date_trunc('month', now() at time zone coalesce(tz, 'America/Sao_Paulo')) at time zone coalesce(tz, 'America/Sao_Paulo'))
    into n_day, n_month from public.ocr_external_usage where tenant_id = p_tenant and created_at > now() - interval '32 days';
  if n_day >= v.gemini_daily_limit then return jsonb_build_object('refused', 'daily_limit'); end if;
  if n_month >= v.gemini_monthly_limit then return jsonb_build_object('refused', 'monthly_limit'); end if;
  -- Disjuntor: N falhas seguidas nos últimos 30 min interrompem novas consultas.
  select count(*) into fails from (select status from public.ocr_external_usage where tenant_id = p_tenant and created_at > now() - interval '30 minutes'
                                     and status <> 'reserved' order by created_at desc limit v.gemini_breaker_failures) s
   where s.status <> 'ok';
  if fails >= v.gemini_breaker_failures then return jsonb_build_object('refused', 'breaker'); end if;
  insert into public.ocr_external_usage (tenant_id, op_id, model_requested, reason) values (p_tenant, p_op, left(p_model, 80), left(p_reason, 80))
  returning * into r;
  return jsonb_build_object('id', r.id);
end $$;

create or replace function public.ocr_external_finish(p_id uuid, p_status text, p_model_returned text, p_latency_ms int, p_usage jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.ocr_external_usage set status = p_status, model_returned = left(p_model_returned, 80), latency_ms = p_latency_ms,
    prompt_tokens = (p_usage->>'promptTokenCount')::int, candidates_tokens = (p_usage->>'candidatesTokenCount')::int,
    thoughts_tokens = (p_usage->>'thoughtsTokenCount')::int, cached_tokens = (p_usage->>'cachedContentTokenCount')::int, finished_at = now()
   where id = p_id and status = 'reserved';
end $$;

-- -----------------------------------------------------------------------------
-- 4) Hipóteses de unidade conferidas no cadastro (até 4 por leitura), sem criar nada
-- -----------------------------------------------------------------------------
create or replace function public.match_recipient_hypotheses(p_tenant uuid, p_name text, p_hyps jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare h jsonb; out jsonb := '[]'::jsonb; n int := 0;
begin
  perform app.require(app.is_staff(p_tenant));
  if jsonb_typeof(p_hyps) <> 'array' or jsonb_array_length(p_hyps) > 4 then raise exception 'Hipóteses inválidas.' using errcode = '22023'; end if;
  for h in select * from jsonb_array_elements(p_hyps) loop
    out := out || jsonb_build_array(jsonb_build_object(
      'idx', n,
      'match', public.match_recipient(p_tenant, p_name, h->>'block', h->>'unit'),
      'unit_exists', exists (select 1 from public.units u where u.tenant_id = p_tenant and u.active and nullif(h->>'unit', '') is not null
        and app.norm_unit_nz(u.label) = app.norm_unit_nz(h->>'unit')
        and (nullif(h->>'block', '') is null or app.norm_block(u.block) = app.norm_block(h->>'block')))));
    n := n + 1;
  end loop;
  -- Sem hipótese de unidade: só o nome (name_only/ambiguous/not_found), como hoje.
  if n = 0 then out := jsonb_build_array(jsonb_build_object('idx', -1, 'match', public.match_recipient(p_tenant, p_name, null, null), 'unit_exists', false)); end if;
  return out;
end $$;

create or replace function public.batch_match_hypotheses(p_item uuid, p_name text, p_hyps jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  select * into i from public.package_batch_items where id = p_item;
  if not found then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  perform app.batch_as(i.batch_id);
  return public.match_recipient_hypotheses(i.tenant_id, p_name, p_hyps);
end $$;

-- -----------------------------------------------------------------------------
-- 5) Lote: modo congelado por item; confirmação coletiva de itens claros pelo operador
-- -----------------------------------------------------------------------------
alter table public.package_batch_items add column if not exists ocr_mode text
  check (ocr_mode is null or ocr_mode in ('current', 'shadow', 'hybrid', 'local', 'economy'));

/** Modo do item: gravado na primeira leitura e mantido nas retomadas; a chave geral desligada prevalece. */
create or replace function public.batch_item_mode(p_item uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  update public.package_batch_items x set ocr_mode = coalesce(x.ocr_mode, (select case when p.mode = 'hybrid' and not coalesce(p.hybrid_batch, false) then 'current' else p.mode end
                                                                 from app.ocr_policy(x.tenant_id) p))
   where x.id = p_item returning x.* into i;
  if not found then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  return case when app.ocr_new_paths_on() then i.ocr_mode else 'current' end;
end $$;

/**
 * Operador confere e confirma, em conjunto, itens CLAROS sugeridos pelo híbrido (reason = 'ready_to_confirm' e
 * ocr.suggestion.bulk = true). Cada item precisa vir com a mesma unidade exibida na tela; dúvidas nunca entram.
 * Mesmo caminho transacional da pendência (duplicidade, guarda, QR e avisos). Idempotente por item.
 */
create or replace function public.batch_confirm_items(p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare x jsonb; i public.package_batch_items; r jsonb; ok jsonb := '[]'::jsonb; skipped jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 40 then raise exception 'Seleção inválida.' using errcode = '22023'; end if;
  for x in select * from jsonb_array_elements(p_items) loop
    select * into i from public.package_batch_items where id = (x->>'id')::uuid;
    if not found or not app.is_staff(i.tenant_id) then skipped := skipped || jsonb_build_array(jsonb_build_object('id', x->>'id', 'why', 'not_found')); continue; end if;
    if i.status = 'done' then ok := ok || jsonb_build_array(jsonb_build_object('id', i.id, 'package_id', i.package_id, 'replayed', true)); continue; end if;
    if i.status <> 'review' or i.reason is distinct from 'ready_to_confirm' or coalesce((i.ocr->'suggestion'->>'bulk')::boolean, false) is not true
       or i.unit_id is null or i.unit_id::text is distinct from x->>'unit_id' then
      skipped := skipped || jsonb_build_array(jsonb_build_object('id', i.id, 'why', 'needs_individual_review')); continue;
    end if;
    begin
      r := public.batch_resolve_checked(i.id, i.unit_id, i.ocr->>'recipientName', null, null);
      if r ? 'review' then skipped := skipped || jsonb_build_array(jsonb_build_object('id', i.id, 'why', r->>'reason'));
      else ok := ok || jsonb_build_array(jsonb_build_object('id', i.id, 'package_id', r->>'package_id', 'replayed', (r->>'replayed')::boolean)); end if;
    exception when others then
      skipped := skipped || jsonb_build_array(jsonb_build_object('id', i.id, 'why', left(sqlerrm, 120)));
    end;
  end loop;
  return jsonb_build_object('confirmed', ok, 'skipped', skipped);
end $$;

-- -----------------------------------------------------------------------------
-- 6) Comparação silenciosa: fila, papel restrito e agregados
-- -----------------------------------------------------------------------------
do $$ begin create role ocr_eval nologin; exception when duplicate_object then null; end $$;

create table if not exists public.ocr_shadow_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  flow text not null check (flow in ('single', 'batch')),
  item_id uuid references public.package_batch_items(id) on delete set null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'dropped', 'unavailable')),
  drop_reason text check (drop_reason is null or length(drop_reason) <= 40),
  attempts int not null default 0,
  locked_until timestamptz,
  result jsonb check (result is null or length(result::text) <= 4000),   -- só ids, decisão, presença de campos e tempos
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  expires_at timestamptz not null default now() + interval '30 days'
);
create index if not exists ocr_shadow_queue on public.ocr_shadow_jobs (status, created_at) where status in ('queued', 'running');
create index if not exists ocr_shadow_tenant on public.ocr_shadow_jobs (tenant_id, created_at desc);
alter table public.ocr_shadow_jobs enable row level security;
revoke all on public.ocr_shadow_jobs from public, anon, authenticated;
grant all on public.ocr_shadow_jobs to service_role;

/**
 * Chamado pelo fluxo oficial DEPOIS do resultado oficial. Nunca lança para o chamador sem necessidade: devolve o
 * estado (queued | unavailable | dropped | off). Amostragem determinística pelo id opaco.
 */
create or replace function public.ocr_shadow_enqueue(p_tenant uuid, p_flow text, p_ref text, p_item uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v public.ocr_policies := app.ocr_policy(p_tenant); pend int; hour int;
begin
  if v.mode <> 'shadow' or v.shadow_sample_pct = 0 then return 'off'; end if;
  if (('x' || substr(md5(coalesce(p_ref, '')), 1, 8))::bit(32)::bigint % 100) >= v.shadow_sample_pct then return 'not_sampled'; end if;
  if p_flow = 'single' or p_item is null then
    -- Leitura individual não retém a foto: a amostra é contabilizada como indisponível (perda conhecida).
    insert into public.ocr_shadow_jobs (tenant_id, flow, status, drop_reason, finished_at) values (p_tenant, p_flow, 'unavailable', 'no_photo', now());
    return 'unavailable';
  end if;
  select count(*) filter (where status in ('queued', 'running')), count(*) filter (where created_at > now() - interval '1 hour')
    into pend, hour from public.ocr_shadow_jobs where tenant_id = p_tenant and created_at > now() - interval '1 day';
  if pend >= v.shadow_max_pending or hour >= v.shadow_max_per_hour then
    insert into public.ocr_shadow_jobs (tenant_id, flow, item_id, status, drop_reason, finished_at)
    values (p_tenant, p_flow, p_item, 'dropped', case when pend >= v.shadow_max_pending then 'queue_full' else 'hour_cap' end, now());
    return 'dropped';
  end if;
  insert into public.ocr_shadow_jobs (tenant_id, flow, item_id) values (p_tenant, p_flow, p_item);
  return 'queued';
end $$;

/** Consumidor da comparação (papel ocr_eval): reserva jobs e recebe só o caminho da foto e o tenant do item. */
create or replace function public.ocr_shadow_claim(p_limit int default 4) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  update public.ocr_shadow_jobs set status = 'failed', drop_reason = 'expired', finished_at = now()
   where status in ('queued', 'running') and (created_at < now() - interval '2 days' or (status = 'running' and attempts >= 2 and locked_until < now()));
  with picked as (
    update public.ocr_shadow_jobs j set status = 'running', attempts = attempts + 1, locked_until = now() + interval '2 minutes'
     where j.id in (select x.id from public.ocr_shadow_jobs x where (x.status = 'queued' or (x.status = 'running' and x.locked_until < now()))
                     and (app.ocr_policy(x.tenant_id)).mode = 'shadow'
                     order by x.created_at limit least(greatest(coalesce(p_limit, 4), 1), 20) for update skip locked)
    returning j.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'tenant_id', p.tenant_id, 'item_id', p.item_id, 'photo_path', i.photo_path)), '[]'::jsonb)
    into r from picked p left join public.package_batch_items i on i.id = p.item_id;
  return r;
end $$;

/** Conferência no cadastro para a comparação: somente leitura, como o porteiro do lote (mesmas regras). */
create or replace function public.ocr_shadow_match(p_job uuid, p_name text, p_hyps jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j public.ocr_shadow_jobs;
begin
  select * into j from public.ocr_shadow_jobs where id = p_job and status = 'running';
  if not found or j.item_id is null then raise exception 'Job não encontrado.' using errcode = 'P0002'; end if;
  return public.batch_match_hypotheses(j.item_id, p_name, p_hyps);
end $$;

create or replace function public.ocr_shadow_complete(p_job uuid, p_status text, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('done', 'failed') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  update public.ocr_shadow_jobs set status = p_status, result = p_result, locked_until = null, finished_at = now() where id = p_job and status = 'running';
end $$;

/**
 * Agregados para a plataforma. Gabarito = destino registrado por HUMANO (pendência resolvida/confirmada);
 * registro automático do fluxo atual NÃO é gabarito (fica "sem verificação"). Abstenção nunca conta como acerto.
 */
create or replace function public.platform_ocr_shadow_stats(p_tenant uuid default null, p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('tenants');
  return (
    with j as (
      select s.*, i.package_id, i.status item_status, p.unit_id official_unit,
             exists (select 1 from public.audit_logs a where a.target_type = 'package_batch_item' and a.target_id = i.id::text
                      and a.action = 'package_batch.item_resolved') human_verified
        from public.ocr_shadow_jobs s left join public.package_batch_items i on i.id = s.item_id
        left join public.packages p on p.id = i.package_id
       where (p_tenant is null or s.tenant_id = p_tenant) and s.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365)))
    select jsonb_build_object(
      'total', count(*),
      'by_status', coalesce(jsonb_object_agg(st, n) filter (where st is not null), '{}'::jsonb),
      'verdicts', (select jsonb_build_object(
          'agree', count(*) filter (where j2.status = 'done' and j2.human_verified and (j2.result->>'decision') = 'suggest' and (j2.result->>'unit_id') = j2.official_unit::text),
          'disagree', count(*) filter (where j2.status = 'done' and j2.human_verified and (j2.result->>'decision') = 'suggest' and (j2.result->>'unit_id') is distinct from j2.official_unit::text),
          'abstained', count(*) filter (where j2.status = 'done' and j2.human_verified and (j2.result->>'decision') <> 'suggest'),
          'unverified', count(*) filter (where j2.status = 'done' and not j2.human_verified),
          'would_call_gemini', count(*) filter (where j2.status = 'done' and (j2.result->>'would_call_gemini') = 'true')) from j j2),
      -- Tempo do MOTOR (serviço local, medido no servidor). Tempo no celular não existe na comparação silenciosa.
      'engine_ms', (select jsonb_build_object('n', count(*),
          'p50', round(percentile_cont(0.5) within group (order by (j3.result->'timings'->>'local')::numeric)),
          'p95', round(percentile_cont(0.95) within group (order by (j3.result->'timings'->>'local')::numeric)))
        from j j3 where j3.status = 'done' and jsonb_typeof(j3.result->'timings'->'local') = 'number'),
      'phone_ms', null,
      'last_done_at', (select max(j4.finished_at) from j j4 where j4.status = 'done'),
      'by_flow', (select coalesce(jsonb_object_agg(f, n), '{}'::jsonb) from (select flow f, count(*) n from j group by flow) x),
      'drop_reasons', (select coalesce(jsonb_object_agg(r, n), '{}'::jsonb) from (select drop_reason r, count(*) n from j where drop_reason is not null group by drop_reason) y),
      'engine_versions', (select coalesce(jsonb_agg(distinct j5.result->>'version'), '[]'::jsonb) from j j5 where j5.status = 'done'),
      -- Chamadas REAIS ao Gemini pelos caminhos novos (híbrido). No modo silencioso o gasto normal do fluxo atual continua.
      'gemini_real_calls', (select count(*) from public.ocr_external_usage u where (p_tenant is null or u.tenant_id = p_tenant)
          and u.created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365))))
    from (select status st, count(*) n from j group by status) g);
end $$;

/** Retenção: jobs da comparação expiram (sem foto; só ids e números). */
create or replace function public.ocr_housekeeping() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a int; b int;
begin
  delete from public.ocr_shadow_jobs where expires_at < now(); get diagnostics a = row_count;
  delete from public.ocr_operations where created_at < now() - interval '90 days'; get diagnostics b = row_count;
  return jsonb_build_object('shadow_jobs', a, 'operations', b);
end $$;

-- -----------------------------------------------------------------------------
-- Permissões
-- -----------------------------------------------------------------------------
revoke all on function app.ocr_history_immutable(), app.ocr_new_paths_on(), app.ocr_policy(uuid), app.ocr_pilot_tenant() from public, anon, authenticated;
revoke all on function public.platform_ocr_pilot_set(uuid, text), public.platform_ocr_revert(uuid, text) from public, anon;
grant execute on function public.platform_ocr_pilot_set(uuid, text), public.platform_ocr_revert(uuid, text) to authenticated;
revoke all on function public.ocr_policy_for(uuid), public.platform_ocr_policy_set(uuid, jsonb, text), public.platform_ocr_global_set(boolean, text),
  public.platform_ocr_policies(), public.consume_ocr_op(uuid, text, text), public.batch_consume_ocr_op(uuid, text),
  public.ocr_external_reserve(uuid, text, text, text), public.ocr_external_finish(uuid, text, text, int, jsonb),
  public.match_recipient_hypotheses(uuid, text, jsonb), public.batch_match_hypotheses(uuid, text, jsonb), public.batch_item_mode(uuid),
  public.batch_confirm_items(jsonb), public.ocr_shadow_enqueue(uuid, text, text, uuid), public.ocr_shadow_claim(int),
  public.ocr_shadow_match(uuid, text, jsonb), public.ocr_shadow_complete(uuid, text, jsonb), public.platform_ocr_shadow_stats(uuid, int),
  public.ocr_housekeeping() from public, anon, authenticated;
grant execute on function public.ocr_policy_for(uuid), public.platform_ocr_policy_set(uuid, jsonb, text), public.platform_ocr_global_set(boolean, text),
  public.platform_ocr_policies(), public.consume_ocr_op(uuid, text, text), public.match_recipient_hypotheses(uuid, text, jsonb),
  public.batch_confirm_items(jsonb), public.platform_ocr_shadow_stats(uuid, int) to authenticated;
grant execute on function public.ocr_policy_for(uuid), public.consume_ocr_op(uuid, text, text), public.batch_consume_ocr_op(uuid, text),
  public.ocr_external_reserve(uuid, text, text, text), public.ocr_external_finish(uuid, text, text, int, jsonb),
  public.match_recipient_hypotheses(uuid, text, jsonb), public.batch_match_hypotheses(uuid, text, jsonb), public.batch_item_mode(uuid),
  public.ocr_shadow_enqueue(uuid, text, text, uuid), public.ocr_shadow_claim(int), public.ocr_shadow_match(uuid, text, jsonb),
  public.ocr_shadow_complete(uuid, text, jsonb), public.ocr_housekeeping() to service_role;
-- Papel da comparação: SÓ a fila e a conferência somente leitura. Nada de batch_receive, batch_item_result, consumo de
-- franquia, avisos ou QR (sem grant = permissão negada no banco).
grant usage on schema public to ocr_eval;
grant execute on function public.ocr_shadow_claim(int), public.ocr_shadow_match(uuid, text, jsonb), public.ocr_shadow_complete(uuid, text, jsonb) to ocr_eval;

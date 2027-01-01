-- Confiabilidade · saúde, leitura por IA e arquivos (M03, M08, M09). Medição e consulta; nenhuma rotina, exclusão ou decisão de leitura muda.
-- Tudo restrito ao Super Admin por capacidade. Nada aqui devolve nome, contato, rastreio, texto, foto ou endereço de arquivo.

set local lock_timeout = '5s';
create index if not exists notification_jobs_created_idx on public.notification_jobs (created_at);

-- 1) Execuções do agendador por hora (o último resultado já existia em worker_runs).
create table app.worker_hours (
  name text not null, hour timestamptz not null, runs int not null default 0, degraded int not null default 0, errors int not null default 0, ms_sum bigint not null default 0, ms_max int not null default 0,
  primary key (name, hour));
revoke all on app.worker_hours from public, anon, authenticated;

-- 2) Uma linha por chamada de leitura. Sem imagem, texto ou dado da etiqueta: a foto é só uma impressão irreversível.
create table app.ai_calls (
  id bigint generated always as identity primary key, at timestamptz not null default now(), tenant_id uuid references public.tenants(id) on delete cascade,
  op text not null check (length(op) between 1 and 90), flow text not null check (flow in ('individual', 'lote', 'cnh')), label_hash text check (label_hash ~ '^[0-9a-f]{16,64}$'),
  engine text not null check (engine in ('local', 'gemini')), model text check (length(model) <= 80), attempt int not null default 1,
  status text not null check (status in ('ok', 'erro', 'tempo', 'invalida')), reason text check (length(reason) <= 60), ms int,
  tokens_in int, tokens_out int, tokens_think int, tokens_cache int);
create index ai_calls_at_idx on app.ai_calls (at);
create table app.ai_prices (
  id uuid primary key default gen_random_uuid(), model text not null check (length(model) between 2 and 80), currency text not null check (currency ~ '^[A-Z]{3}$'),
  unit text not null default 'por 1 milhão de tokens', price_in numeric(14,6) not null check (price_in >= 0), price_out numeric(14,6) not null check (price_out >= 0),
  valid_from timestamptz not null, valid_until timestamptz, source text not null check (length(btrim(source)) between 5 and 300), created_by uuid, created_at timestamptz not null default now(),
  check (valid_until is null or valid_until > valid_from));
revoke all on app.ai_calls, app.ai_prices from public, anon, authenticated;

create function public.ai_calls_log(p_calls jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if p_calls is null or jsonb_typeof(p_calls) <> 'array' or jsonb_array_length(p_calls) > 20 then return 0; end if;
  insert into app.ai_calls (tenant_id, op, flow, label_hash, engine, model, attempt, status, reason, ms, tokens_in, tokens_out, tokens_think, tokens_cache)
  select (x->>'tenant')::uuid, left(x->>'op', 90), x->>'flow', x->>'hash', x->>'engine', left(x->>'model', 80), coalesce((x->>'attempt')::int, 1), x->>'status', left(x->>'reason', 60), (x->>'ms')::int,
         (x->>'in')::int, (x->>'out')::int, (x->>'think')::int, (x->>'cache')::int from jsonb_array_elements(p_calls) x;
  get diagnostics n = row_count; return n;
end $$;

create or replace function public.record_worker_run(p_name text, p_result jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v jsonb := coalesce(p_result, '{}'::jsonb); v_ms int; v_errors int;
begin
  insert into public.worker_runs (name, last_finished_at, last_result) values (p_name, now(), v)
  on conflict (name) do update set last_finished_at = now(), last_result = excluded.last_result;
  -- Telemetria nunca derruba a rotina.
  begin
    v_ms := case when jsonb_typeof(v->'ms') = 'number' then (v->>'ms')::numeric::int else 0 end;
    select count(*) into v_errors from jsonb_each(v) e where jsonb_typeof(e.value) = 'object' and e.value ? 'error' and jsonb_typeof(e.value->'error') <> 'number';
    insert into app.worker_hours as h (name, hour, runs, degraded, errors, ms_sum, ms_max) values (left(p_name, 40), date_trunc('hour', now()), 1, coalesce(v->>'degraded' = 'true', false)::int, v_errors, v_ms, v_ms)
    on conflict (name, hour) do update set runs = h.runs + 1, degraded = h.degraded + excluded.degraded, errors = h.errors + excluded.errors, ms_sum = h.ms_sum + excluded.ms_sum, ms_max = greatest(h.ms_max, excluded.ms_max);
    if p_name = 'tick' and extract(minute from now())::int = 7 then
      delete from app.worker_hours where hour < now() - interval '30 days';
      delete from app.ai_calls where id in (select id from app.ai_calls where at < now() - interval '180 days' order by id limit 5000);
      delete from app.notification_sends where token in (select token from app.notification_sends where state in ('concluido', 'falhou') and created_at < now() - interval '90 days' limit 5000);
    end if;
  exception when others then raise warning 'record_worker_run: %', sqlstate; end;
end $$;

-- 3) Saúde. Falta de medição é "sem dados", nunca "normal".
create function app.health_item(p_key text, p_label text, p_source text, p_at timestamptz, p_state text, p_oldest timestamptz, p_errors bigint, p_ms numeric, p_metrics jsonb, p_cause text, p_next text, p_view text default null) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('key', p_key, 'label', p_label, 'source', p_source, 'at', p_at, 'state', p_state, 'oldest', p_oldest, 'errors', p_errors, 'ms', round(p_ms), 'metrics', coalesce(p_metrics, '{}'::jsonb),
    'cause', case when p_state <> 'normal' then p_cause end, 'next', case when p_state <> 'normal' then p_next end, 'view', p_view)
$$;

create function public.platform_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb := '[]'::jsonb; w record; h record; q record; b record; a record; g record; p record; s record; c record; v_state text;
begin
  perform app.platform_require('notifications');
  -- Rotinas
  for w in select * from (values ('tick', 'Rotina completa', interval '3 minutes', interval '15 minutes'), ('tick-fila', 'Rotina da fila de avisos', null, null)) x(name, label, ok, bad) loop
    select last_finished_at at, last_result res into h from public.worker_runs where name = w.name;
    select coalesce(sum(errors), 0) errors, coalesce(sum(degraded), 0) degraded, coalesce(sum(runs), 0) runs, case when sum(runs) > 0 then sum(ms_sum) / sum(runs) end ms, max(ms_max) ms_max into q from app.worker_hours where name = w.name and hour > now() - interval '24 hours';
    v_state := case when h.at is null then 'sem_dados' when w.ok is not null and h.at < now() - w.bad then 'indisponivel' when (w.ok is not null and h.at < now() - w.ok) or h.res->>'degraded' = 'true' then 'degradado' else 'normal' end;
    r := r || app.health_item('rotina:' || w.name, w.label, 'Registro de execução do agendador', h.at, v_state, null, case when q.runs > 0 then q.errors end, q.ms,
      jsonb_build_object('execucoes_24h', q.runs, 'degradadas_24h', q.degraded, 'maior_ms_24h', q.ms_max),
      case v_state when 'sem_dados' then 'Nenhuma execução registrada.' when 'indisponivel' then 'O agendador parou de chamar a rotina.' else coalesce(case when h.res->>'degraded' = 'true' then 'A última execução terminou com confirmação pendente.' end, 'A rotina está atrasada.') end,
      case v_state when 'sem_dados' then 'Aguarde a próxima execução natural.' else 'Confira o agendador do banco e os registros da hospedagem.' end);
  end loop;
  -- Banco
  begin
    select count(*) n, count(*) filter (where state = 'active') ativas, min(xact_start) filter (where state <> 'idle') velha, current_setting('max_connections')::int lim into c from pg_catalog.pg_stat_activity where datname = current_database();
    v_state := case when c.n > c.lim * 0.9 or c.velha < now() - interval '10 minutes' then 'degradado' else 'normal' end;
    r := r || app.health_item('banco', 'Banco de dados', 'Conexões e transações do PostgreSQL', now(), v_state, c.velha, null, null, jsonb_build_object('conexoes', c.n, 'limite', c.lim, 'ativas', c.ativas, 'tamanho_mb', round(pg_database_size(current_database()) / 1048576.0)),
      'Muitas conexões ou transação aberta há mais de dez minutos.', 'Veja as consultas em andamento no painel do banco.');
  exception when others then r := r || app.health_item('banco', 'Banco de dados', 'Conexões e transações do PostgreSQL', now(), 'sem_dados', null, null, null, null, 'A medição não está liberada neste ambiente.', 'Use o painel do provedor do banco.'); end;
  -- Fila de avisos
  select count(*) filter (where status = 'queued' and next_attempt_at <= now()) vencidos, count(*) filter (where status = 'sending') reservados, min(next_attempt_at) filter (where status = 'queued' and next_attempt_at <= now()) velho,
    count(*) filter (where status = 'failed' and attempts < 5) repetir into q from public.notification_jobs where status in ('queued', 'sending', 'failed');
  select count(*) n, min(j.updated_at) velho into p from public.notification_jobs j where j.status = 'failed' and j.last_error ~* '^ambiguous' and j.created_at > now() - interval '7 days';
  v_state := case when q.velho < now() - interval '60 minutes' then 'indisponivel' when q.velho < now() - interval '15 minutes' or p.n > 0 then 'degradado' else 'normal' end;
  r := r || app.health_item('avisos', 'Fila de avisos', 'Avisos aguardando envio', now(), v_state, q.velho, p.n, null, jsonb_build_object('vencidos', q.vencidos, 'reservados', q.reservados, 'nova_tentativa', q.repetir, 'confirmacao_pendente', p.n),
    case when p.n > 0 then 'Há envios sem confirmação do provedor nos últimos sete dias.' else 'Avisos vencidos esperando há mais tempo que o normal.' end, 'Abra os avisos e confira os que estão aguardando confirmação.', 'avisos');
  -- Provedores de envio, pelo que os próprios envios mostram
  for a in select ch.c, count(j.id) n, count(j.id) filter (where j.status in ('accepted', 'delivered')) ok, count(j.id) filter (where j.status = 'failed') erros, max(j.updated_at) at
      from (values ('email'), ('whatsapp'), ('push')) ch(c) left join public.notification_jobs j on j.channel = ch.c and j.created_at > now() - interval '24 hours' and j.status in ('accepted', 'delivered', 'failed') group by ch.c order by 1 loop
    v_state := case when a.n = 0 then 'sem_dados' when a.n >= 5 and a.ok = 0 then 'indisponivel' when a.erros > greatest(3, a.n * 0.1) then 'degradado' else 'normal' end;
    r := r || app.health_item('provedor:' || a.c, 'Envio por ' || case a.c when 'email' then 'e-mail' when 'whatsapp' then 'WhatsApp' else 'notificação do aplicativo' end, 'Respostas dos provedores em 24 horas', a.at, v_state, null, case when a.n > 0 then a.erros end, null, jsonb_build_object('envios_24h', a.n, 'aceitos_24h', a.ok),
      case when a.n = 0 then 'Nenhum envio concluído em 24 horas.' else 'O provedor está recusando ou não responde.' end, case when a.n = 0 then 'Sem envios não há como medir.' else 'Abra os avisos por canal e veja o motivo técnico.' end, 'avisos');
  end loop;
  -- Lotes
  select count(*) n, min(i.updated_at) velho into b from public.package_batch_items i join public.package_batches x on x.id = i.batch_id and x.status = 'processing' where i.status in ('queued', 'reading');
  select count(*) filter (where photo_state is not null) problema, count(*) filter (where status = 'done' and not photo_done and photo_state is null) fotos into p from public.package_batch_items where status = 'done' and not photo_done;
  v_state := case when b.velho < now() - interval '30 minutes' then 'indisponivel' when b.velho < now() - interval '10 minutes' or p.problema > 0 then 'degradado' else 'normal' end;
  r := r || app.health_item('lotes', 'Lotes de encomendas', 'Etiquetas aguardando leitura', now(), v_state, b.velho, p.problema, null, jsonb_build_object('na_fila', b.n, 'fotos_a_guardar', p.fotos, 'fotos_em_revisao', p.problema),
    case when p.problema > 0 then 'Há foto de etiqueta com conflito ou sem cópia.' else 'Etiquetas esperando há mais tempo que o normal.' end, 'Confira o leitor de etiquetas e a rotina completa.', 'arquivos');
  -- Leitura de etiquetas
  select count(*) n, count(*) filter (where status <> 'ok') erros, max(at) at, avg(ms) ms, count(*) filter (where engine = 'gemini') externa into s from app.ai_calls where at > now() - interval '24 hours';
  v_state := case when s.n = 0 then 'sem_dados' when s.n >= 5 and s.erros = s.n then 'indisponivel' when s.erros > greatest(3, s.n * 0.1) then 'degradado' else 'normal' end;
  r := r || app.health_item('leitura', 'Leitura de etiquetas', 'Chamadas de leitura em 24 horas', s.at, v_state, null, case when s.n > 0 then s.erros end, s.ms, jsonb_build_object('chamadas_24h', s.n, 'externas_24h', s.externa),
    case when s.n = 0 then 'Nenhuma leitura medida em 24 horas.' else 'O leitor está recusando ou demorando.' end, case when s.n = 0 then 'Sem leituras não há como medir.' else 'Abra a leitura por IA e veja os erros por leitor.' end, 'leitura');
  -- Comprovantes e pagamentos
  select count(*) filter (where pdf_status = 'pending') pend, min(issued_at) filter (where pdf_status = 'pending') velho, count(*) filter (where pdf_status = 'failed') falhas into p from public.receipts where pdf_status in ('pending', 'failed') and issued_at > now() - interval '30 days';
  v_state := case when p.velho < now() - interval '30 minutes' or p.falhas > 0 then 'degradado' else 'normal' end;
  r := r || app.health_item('comprovantes', 'Comprovantes em PDF', 'Fila de geração', now(), v_state, p.velho, p.falhas, null, jsonb_build_object('pendentes', p.pend), 'Comprovante não gerado. A retirada continua registrada.', 'Confira a rotina completa e o armazenamento.');
  select count(*) filter (where status = 'received') pend, min(received_at) filter (where status = 'received') velho, count(*) filter (where status in ('error', 'review')) falhas into p from public.payment_events where received_at > now() - interval '30 days';
  v_state := case when p.velho < now() - interval '30 minutes' or p.falhas > 0 then 'degradado' else 'normal' end;
  r := r || app.health_item('pagamentos', 'Confirmações de pagamento', 'Eventos recebidos dos provedores', now(), v_state, p.velho, p.falhas, null, jsonb_build_object('pendentes', p.pend), 'Há confirmação de pagamento sem processamento.', 'Abra Pedidos e incidentes. Nada é cobrado de novo por aqui.');
  -- Armazenamento e gateways
  select finished_at at, state, (select sum(bytes) from app.storage_totals t where t.scan_id = x.id) bytes, (select sum(files) from app.storage_totals t where t.scan_id = x.id) files, (select count(*) from app.storage_findings f where f.scan_id = x.id and f.kind <> 'repetido_em_uso') achados
    into s from app.storage_scans x where x.state = 'concluida' order by finished_at desc limit 1;
  v_state := case when s.at is null or s.at < now() - interval '30 days' then 'sem_dados' when s.achados > 0 then 'degradado' else 'normal' end;
  r := r || app.health_item('arquivos', 'Armazenamento', 'Última análise concluída', s.at, v_state, null, s.achados, null, jsonb_build_object('arquivos', s.files, 'mb', round(s.bytes / 1048576.0)), case when v_state = 'sem_dados' then 'Nenhuma análise recente.' else 'A análise encontrou itens para conferir.' end, 'Abra Arquivos. A análise só lê; nada é apagado.', 'arquivos');
  select count(*) n, count(*) filter (where status = 'online' and last_seen_at > now() - interval '5 minutes') on_, min(last_seen_at) filter (where status <> 'revoked') velho, max(last_seen_at) at into g from public.gateways where revoked_at is null and status not in ('revoked', 'pending', 'pairing');
  v_state := case when g.n = 0 then 'sem_dados' when g.on_ = 0 then 'indisponivel' when g.on_ < g.n then 'degradado' else 'normal' end;
  r := r || app.health_item('gateways', 'Gateways nos condomínios', 'Contato do computador local', g.at, v_state, case when v_state in ('degradado', 'indisponivel') then g.velho end, g.n - g.on_, null, jsonb_build_object('pareados', g.n, 'em_contato', g.on_), case when g.n = 0 then 'Nenhum gateway pareado.' else 'Há gateway sem contato há mais de cinco minutos.' end, case when g.n = 0 then 'Nada a fazer.' else 'Peça para conferir energia e internet no local.' end);
  return jsonb_build_object('as_of', now(), 'items', r, 'hours', (select coalesce(jsonb_agg(jsonb_build_object('hour', hour, 'name', name, 'runs', runs, 'errors', errors, 'degraded', degraded, 'ms', case when runs > 0 then ms_sum / runs end) order by hour), '[]'::jsonb) from app.worker_hours where hour > now() - interval '24 hours'));
end $$;

-- 4) Leitura por IA: etiqueta, foto, reprocessamento e chamada são coisas diferentes.
create function public.platform_ai_monitor(p_from timestamptz default null, p_to timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare a timestamptz := coalesce(p_from, now() - interval '7 days'); b timestamptz := coalesce(p_to, now() + interval '1 minute'); r jsonb;
begin
  perform app.platform_require('costs');
  if b <= a or b - a > interval '93 days' then raise exception 'Escolha um período de até 93 dias.' using errcode = '22023'; end if;
  with c as materialized (select x.*, p.id price_id, p.currency, case when p.id is not null and x.tokens_in is not null then (x.tokens_in * p.price_in + (coalesce(x.tokens_out, 0) + coalesce(x.tokens_think, 0)) * p.price_out) / 1000000 end cost
      from app.ai_calls x left join lateral (select * from app.ai_prices q where q.model = x.model and q.valid_from <= x.at and (q.valid_until is null or q.valid_until > x.at) order by q.valid_from desc limit 1) p on x.engine = 'gemini' where x.at >= a and x.at < b),
  lab as (select * from c where flow <> 'cnh'), ops as (select tenant_id, op, flow, max(label_hash) h, bool_or(engine = 'local') loc, bool_or(engine = 'gemini') ext, count(*) filter (where engine = 'local' and status <> 'ok') loc_bad, max(attempt) att from lab group by 1, 2, 3)
  select jsonb_build_object('from', a, 'to', b, 'as_of', now(), 'since', (select min(at) from app.ai_calls),
    'photos', (select count(*) from ops), 'labels', (select count(distinct (tenant_id, coalesce(h, op))) from ops), 'repeated', (select count(*) from ops) - (select count(distinct (tenant_id, coalesce(h, op))) from ops), 'calls', (select count(*) from lab),
    'local', jsonb_build_object('photos', (select count(*) from ops where loc), 'calls', (select count(*) from lab where engine = 'local')),
    'external', jsonb_build_object('photos', (select count(*) from ops where ext), 'calls', (select count(*) from lab where engine = 'gemini')),
    'fallback', jsonb_build_object('photos', (select count(*) from ops where loc and ext), 'reasons', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select coalesce(reason, 'sem motivo') k, count(distinct (tenant_id, op)) n from lab where engine = 'gemini' and (tenant_id, op) in (select tenant_id, op from ops where loc and ext) group by 1) z)),
    'failed_both', (select count(*) from ops o where not exists (select 1 from lab l where l.op = o.op and l.tenant_id is not distinct from o.tenant_id and l.status = 'ok')),
    'status', (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from (select engine k, jsonb_object_agg(status, n) v from (select engine, status, count(*) n from lab group by 1, 2) z group by 1) y),
    'latency', (select coalesce(jsonb_object_agg(engine, jsonb_build_object('n', n, 'p50', p50, 'p95', p95)), '{}'::jsonb) from (select engine, count(ms) n, round(percentile_cont(0.5) within group (order by ms)) p50, round(percentile_cont(0.95) within group (order by ms)) p95 from lab where ms is not null group by engine) z),
    'tokens', (select jsonb_build_object('in', sum(tokens_in), 'out', sum(tokens_out), 'think', sum(tokens_think), 'cache', sum(tokens_cache), 'calls_measured', count(tokens_in), 'calls', count(*)) from c where engine = 'gemini'),
    -- Revisão humana só é registrada no lote; na leitura individual quem confere é sempre o porteiro.
    'batch', (select jsonb_build_object('items', count(*), 'review', count(*) filter (where i.status in ('review', 'error') or i.reason is not null)) from public.package_batch_items i join public.package_batches x on x.id = i.batch_id where x.submitted_at >= a and x.submitted_at < b),
    'cost', jsonb_build_object('measured', (select coalesce(jsonb_object_agg(currency, v), '{}'::jsonb) from (select currency, round(sum(cost), 4) v from c where cost is not null group by 1) z), 'calls_priced', (select count(*) from c where cost is not null), 'calls_external', (select count(*) from c where engine = 'gemini'),
      'models_without_price', (select coalesce(jsonb_agg(distinct model), '[]'::jsonb) from c where engine = 'gemini' and price_id is null), 'local', null),
    'models', (select coalesce(jsonb_agg(jsonb_build_object('engine', engine, 'model', model, 'calls', n, 'errors', e) order by n desc), '[]'::jsonb) from (select engine, model, count(*) n, count(*) filter (where status <> 'ok') e from c group by 1, 2) z),
    'prices', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'model', model, 'currency', currency, 'unit', unit, 'in', price_in, 'out', price_out, 'from', valid_from, 'until', valid_until, 'source', source) order by valid_from desc), '[]'::jsonb) from (select * from app.ai_prices order by valid_from desc limit 20) z)) into r;
  return r;
end $$;

/** Registra o preço publicado pelo provedor, com fonte e vigência. Só serve para calcular o valor mostrado. */
create function public.platform_ai_price_set(p_model text, p_currency text, p_in numeric, p_out numeric, p_from date, p_source text, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v app.ai_prices; v_from timestamptz := p_from::timestamp at time zone 'America/Sao_Paulo';
begin
  perform app.platform_require('costs_manage');
  if length(btrim(coalesce(p_reason, ''))) not between 10 and 500 then raise exception 'Informe a justificativa (mín. 10 caracteres).' using errcode = '22023'; end if;
  if v_from is null or exists (select 1 from app.ai_prices where model = btrim(p_model) and valid_from >= v_from) then raise exception 'Informe um início posterior ao último preço deste modelo.' using errcode = '22023'; end if;
  update app.ai_prices set valid_until = v_from where model = btrim(p_model) and valid_until is null;
  insert into app.ai_prices (model, currency, price_in, price_out, valid_from, source, created_by) values (btrim(p_model), upper(btrim(p_currency)), p_in, p_out, v_from, btrim(p_source), auth.uid()) returning * into v;
  perform app.audit(null, 'platform.ai_price', 'ai_price', v.id::text, jsonb_build_object('model', v.model, 'currency', v.currency, 'in', v.price_in, 'out', v.price_out, 'from', v.valid_from, 'source', v.source, 'reason', btrim(p_reason)));
  return jsonb_build_object('id', v.id);
end $$;

-- 5) Inventário de arquivos: começa por ação da pessoa, em partes pequenas, retomável e só leitura.
create table app.storage_scans (
  id uuid primary key default gen_random_uuid(), state text not null default 'aberta' check (state in ('aberta', 'concluida', 'encerrada')), started_by uuid, started_at timestamptz not null default now(), finished_at timestamptz,
  as_of timestamptz not null default now(), cursor_bucket text, cursor_name text, scanned int not null default 0);
create unique index storage_scans_open_uq on app.storage_scans ((true)) where state = 'aberta';
create table app.storage_totals (scan_id uuid not null references app.storage_scans(id) on delete cascade, bucket text not null, kind text not null, files int not null default 0, bytes bigint not null default 0, primary key (scan_id, bucket, kind));
create table app.storage_findings (
  id bigint generated always as identity primary key, scan_id uuid not null references app.storage_scans(id) on delete cascade, kind text not null check (kind in ('sem_vinculo', 'temporario_parado', 'repetido_sem_vinculo', 'repetido_em_uso', 'vinculo_sem_arquivo', 'foto_em_revisao')),
  bucket text not null, file_kind text not null, ref text not null, bytes bigint, at timestamptz);
create index storage_findings_scan_idx on app.storage_findings (scan_id, kind);
create table app.storage_scan_tags (scan_id uuid not null references app.storage_scans(id) on delete cascade, bucket text not null, ref text not null, tag text not null, used boolean not null, file_kind text not null, bytes bigint, at timestamptz, primary key (scan_id, bucket, ref));
create index storage_scan_tags_idx on app.storage_scan_tags (scan_id, tag);
revoke all on app.storage_scans, app.storage_totals, app.storage_findings, app.storage_scan_tags from public, anon, authenticated;

/** Tipo do arquivo pelo caminho, sem identificar condomínio ou pessoa. */
create function app.storage_kind(p_bucket text, p_name text) returns text
language sql immutable set search_path = '' as $$
  select case when p_bucket = 'tenant-private' and split_part(p_name, '/', 2) = 'batches' then 'temporário de lote'
    when p_bucket = 'tenant-private' and split_part(p_name, '/', 2) = 'packages' then case when p_name ~ '/label' then 'foto de etiqueta' when p_name ~* 'sign|assin' then 'assinatura' else 'foto de encomenda' end
    when p_bucket = 'tenant-private' then coalesce(case split_part(p_name, '/', 2) when 'couriers' then 'documento de entregador' when 'porters' then 'foto da portaria' when 'porter' then 'foto da portaria' end, 'outro arquivo privado')
    when p_bucket = 'tenant-receipts' then 'comprovante' when p_bucket = 'tenant-contracts' then 'contrato' when p_bucket = 'tenant-public' then 'identidade visual' when p_bucket = 'tenant-chat' then 'mídia de conversa'
    when p_bucket = 'announcement-files' then 'comunicado' when p_bucket = 'ops-files' then 'anexo de área' when p_bucket = 'comodato-devices' then 'comodato' when p_bucket = 'quote-attachments' then 'anexo de proposta' else 'outro' end
$$;

/** Quais destes caminhos estão em uso, em qualquer lugar conhecido. */
create function app.storage_used(p_names text[]) returns setof text
language sql stable security definer set search_path = '' as $$
  select object_path from public.package_attachments where object_path = any (p_names)
  union select photo_path from public.package_batch_items where photo_path = any (p_names)
  union select pdf_path from public.receipts where pdf_path = any (p_names)
  union select snapshot->>'signature_path' from public.receipts where snapshot->>'signature_path' = any (p_names)
  union select snapshot->>'handover_path' from public.receipts where snapshot->>'handover_path' = any (p_names)
  union select path from public.announcement_files where path = any (p_names) union select image_path from public.announcements where image_path = any (p_names)
  union select path from public.ops_files where path = any (p_names) union select path from public.ops_purge where path = any (p_names)
  union select pdf_path from public.contract_acceptances where pdf_path = any (p_names) union select signed_pdf_path from public.contract_signatures where signed_pdf_path = any (p_names)
  union select cnh_photo_path from public.couriers where cnh_photo_path = any (p_names) union select photo_path from public.porter_attempts where photo_path = any (p_names) union select photo_path from public.porter_faces where photo_path = any (p_names)
  union select path from public.porter_photo_deletions where path = any (p_names) union select attachment_path from public.quote_requests where attachment_path = any (p_names) union select logo_path from public.tenant_branding where logo_path = any (p_names)
  union select x from public.comodato_devices d, unnest(d.delivery_photos || d.return_photos || array[d.term_signed_pdf_path]) x where x = any (p_names)
$$;

create function public.platform_storage_scan(p_action text default 'passo', p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.storage_scans; v_names text[]; v_used text[]; n int; v_last record; v_limit int := least(greatest(coalesce(p_limit, 500), 1), 1000);
begin
  perform app.platform_require('support_manage');
  perform pg_advisory_xact_lock(hashtextextended('storage_scan', 0));
  select * into s from app.storage_scans where state = 'aberta' for update;
  if p_action = 'encerrar' then
    if found then update app.storage_scans set state = 'encerrada', finished_at = now() where id = s.id; delete from app.storage_scan_tags where scan_id = s.id; end if;
    return jsonb_build_object('state', 'encerrada');
  elsif p_action <> 'passo' then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  if s.id is null then
    insert into app.storage_scans (started_by) values (auth.uid()) returning * into s;
    perform app.audit(null, 'platform.storage_scan', 'storage_scan', s.id::text, '{}'::jsonb);
    delete from app.storage_scans where id in (select id from app.storage_scans where state <> 'aberta' order by started_at desc offset 24);
  end if;
  create temp table if not exists _scan_page (bucket_id text, name text, metadata jsonb, created_at timestamptz) on commit drop; truncate _scan_page;
  insert into _scan_page select o.bucket_id, o.name, o.metadata, o.created_at from storage.objects o
   where o.created_at <= s.as_of and (s.cursor_bucket is null or (o.bucket_id, o.name) > (s.cursor_bucket, s.cursor_name)) order by o.bucket_id, o.name limit v_limit;
  get diagnostics n = row_count;
  select coalesce(array_agg(name), '{}') into v_names from _scan_page; select coalesce(array_agg(x), '{}') into v_used from app.storage_used(v_names) x;
  insert into app.storage_totals as t (scan_id, bucket, kind, files, bytes)
  select s.id, bucket_id, app.storage_kind(bucket_id, name), count(*), coalesce(sum((metadata->>'size')::bigint), 0) from _scan_page group by 2, 3
  on conflict (scan_id, bucket, kind) do update set files = t.files + excluded.files, bytes = t.bytes + excluded.bytes;
  insert into app.storage_scan_tags (scan_id, bucket, ref, tag, used, file_kind, bytes, at)
  select s.id, bucket_id, app.sha256_hex(bucket_id || '/' || name), app.sha256_hex((metadata->>'size') || ':' || (metadata->>'eTag')), name = any (v_used), app.storage_kind(bucket_id, name), (metadata->>'size')::bigint, created_at
    from _scan_page where metadata->>'eTag' is not null and metadata->>'size' is not null on conflict do nothing;
  -- Arquivo recente pode estar no meio de um envio: só entra depois de 48 horas. Conversas têm prazo próprio de limpeza.
  insert into app.storage_findings (scan_id, kind, bucket, file_kind, ref, bytes, at)
  select s.id, case when app.storage_kind(bucket_id, name) = 'temporário de lote' then 'temporario_parado' else 'sem_vinculo' end, bucket_id, app.storage_kind(bucket_id, name), app.sha256_hex(bucket_id || '/' || name), (metadata->>'size')::bigint, created_at
    from _scan_page p where created_at < s.as_of - interval '48 hours' and bucket_id <> 'tenant-chat'
     and (not name = any (v_used) or exists (select 1 from public.package_batch_items i where i.photo_path = p.name and p.name like '%/batches/%' and i.status = 'done' and not i.photo_done and i.updated_at < s.as_of - interval '48 hours'));
  if n = v_limit then
    select bucket_id, name into v_last from _scan_page order by bucket_id desc, name desc limit 1;
    update app.storage_scans set cursor_bucket = v_last.bucket_id, cursor_name = v_last.name, scanned = scanned + n where id = s.id;
  else
    insert into app.storage_findings (scan_id, kind, bucket, file_kind, ref, bytes, at)
    select s.id, case when t.used then 'repetido_em_uso' else 'repetido_sem_vinculo' end, t.bucket, t.file_kind, t.ref, t.bytes, t.at from app.storage_scan_tags t
     where t.scan_id = s.id and t.at < s.as_of - interval '48 hours' and exists (select 1 from app.storage_scan_tags o where o.scan_id = s.id and o.tag = t.tag and (o.bucket, o.ref) <> (t.bucket, t.ref)) limit 5000;
    insert into app.storage_findings (scan_id, kind, bucket, file_kind, ref, at)
    select s.id, 'vinculo_sem_arquivo', 'tenant-private', 'foto de encomenda', app.sha256_hex('tenant-private/' || a.object_path), a.created_at from public.package_attachments a
     where a.created_at > s.as_of - interval '60 days' and a.created_at < s.as_of - interval '1 hour' and not exists (select 1 from storage.objects o where o.bucket_id = 'tenant-private' and o.name = a.object_path) limit 5000;
    insert into app.storage_findings (scan_id, kind, bucket, file_kind, ref, at)
    select s.id, 'foto_em_revisao', 'tenant-private', 'foto de etiqueta', app.sha256_hex('tenant-private/' || i.photo_path), i.updated_at from public.package_batch_items i where i.photo_state is not null limit 5000;
    delete from app.storage_scan_tags where scan_id = s.id;
    update app.storage_scans set state = 'concluida', finished_at = now(), scanned = scanned + n where id = s.id;
  end if;
  return public.platform_storage_inventory();
end $$;

create function public.platform_storage_inventory(p_kind text default null, p_page int default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o app.storage_scans; c app.storage_scans;
begin
  perform app.platform_require('support');
  select * into o from app.storage_scans where state = 'aberta'; select * into c from app.storage_scans where state = 'concluida' order by finished_at desc limit 1;
  return jsonb_build_object('running', case when o.id is not null then jsonb_build_object('id', o.id, 'started_at', o.started_at, 'scanned', o.scanned) end,
    'last', case when c.id is not null then jsonb_build_object('id', c.id, 'finished_at', c.finished_at, 'as_of', c.as_of, 'scanned', c.scanned,
      'totals', (select coalesce(jsonb_agg(jsonb_build_object('bucket', bucket, 'kind', kind, 'files', files, 'bytes', bytes) order by bytes desc), '[]'::jsonb) from app.storage_totals where scan_id = c.id),
      'findings', (select coalesce(jsonb_object_agg(kind, jsonb_build_object('n', n, 'bytes', b)), '{}'::jsonb) from (select kind, count(*) n, sum(bytes) b from app.storage_findings where scan_id = c.id group by 1) z),
      'rows', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'bucket', bucket, 'file_kind', file_kind, 'ref', left(ref, 12), 'bytes', bytes, 'at', at) order by at desc nulls last), '[]'::jsonb) from (select * from app.storage_findings where scan_id = c.id and (p_kind is null or kind = p_kind) order by at desc nulls last, id limit 25 offset greatest(coalesce(p_page, 0), 0) * 25) z)) end,
    'trend', (select coalesce(jsonb_agg(jsonb_build_object('at', x.finished_at, 'files', t.f, 'bytes', t.b) order by x.finished_at), '[]'::jsonb) from (select * from app.storage_scans where state = 'concluida' order by finished_at desc limit 12) x cross join lateral (select sum(files) f, sum(bytes) b from app.storage_totals where scan_id = x.id) t));
end $$;

revoke all on function public.ai_calls_log(jsonb), public.record_worker_run(text, jsonb), app.health_item(text, text, text, timestamptz, text, timestamptz, bigint, numeric, jsonb, text, text, text), public.platform_health(),
  public.platform_ai_monitor(timestamptz, timestamptz), public.platform_ai_price_set(text, text, numeric, numeric, date, text, text), app.storage_kind(text, text), app.storage_used(text[]), public.platform_storage_scan(text, int), public.platform_storage_inventory(text, int) from public, anon, authenticated;
grant execute on function public.ai_calls_log(jsonb), public.record_worker_run(text, jsonb) to service_role;
grant execute on function public.platform_health(), public.platform_ai_monitor(timestamptz, timestamptz), public.platform_ai_price_set(text, text, numeric, numeric, date, text, text), public.platform_storage_scan(text, int), public.platform_storage_inventory(text, int) to authenticated;

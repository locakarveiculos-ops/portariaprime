-- Confiabilidade · avisos (C06, C07, M04, M07). Só acrescenta estrutura; nenhum aviso existente é reaberto ou reenviado.
-- Regra: a intenção fica gravada ANTES do envio. Sem confirmação, o aviso vai para revisão e nunca é repetido às cegas.

create table app.notification_sends (
  token uuid primary key,
  job_id uuid not null references public.notification_jobs(id) on delete cascade,
  attempt int not null,
  state text not null default 'enviando' check (state in ('enviando', 'aceito', 'concluido', 'falhou', 'incerto')),
  provider_ref text check (length(provider_ref) <= 512),
  error text check (length(error) <= 500),
  created_at timestamptz not null default now(),
  finished_at timestamptz);
create unique index notification_sends_open_uq on app.notification_sends (job_id) where state in ('enviando', 'aceito');
create index notification_sends_job_idx on app.notification_sends (job_id, created_at desc);
revoke all on app.notification_sends from public, anon, authenticated;

/**
 * Conclusão do aviso. p_attempt (novo, opcional): só conclui se a tentativa ainda é desta execução. Sem ele, vale como antes.
 * Aviso já aceito não volta a falhar por uma resposta atrasada. Devolve false quando nada foi gravado.
 */
drop function public.complete_notification_job(uuid, text, text, text, boolean);
create function public.complete_notification_job(p_job uuid, p_status text, p_provider_ref text default null, p_error text default null, p_final boolean default false,
  p_attempt int default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare j public.notification_jobs;
begin
  if p_status not in ('accepted', 'delivered', 'failed', 'disabled') then raise exception 'status inválido'; end if;
  select * into j from public.notification_jobs where id = p_job for update;
  if not found then return false; end if;
  if p_attempt is not null and (j.status <> 'sending' or j.attempts <> p_attempt) then return false; end if;
  if j.status in ('accepted', 'delivered') and p_status in ('failed', 'disabled') then return false; end if;
  update public.notification_jobs set status = p_status, last_error = left(p_error, 500), locked_until = null,
    -- Tempo esgotado depois do envio é ambíguo: não repete sozinho (evita mensagem duplicada).
    attempts = case when p_status = 'failed' and (p_final or p_error ~* '^ambiguous') then greatest(attempts, 5) else attempts end,
    next_attempt_at = case when p_status = 'failed'
      then now() + make_interval(mins => power(4, least(attempts, 4) - 1)::int) + random() * interval '30 seconds'
      else next_attempt_at end,
    updated_at = now()
  where id = p_job returning * into j;
  insert into public.notification_attempts (job_id, tenant_id, ok, provider_ref, error)
  values (j.id, j.tenant_id, p_status in ('accepted', 'delivered'), p_provider_ref, left(p_error, 500));
  if p_status in ('accepted', 'delivered') then
    -- Canal oficial: se só esta gravação chegou, o comprovante da Meta não se perde.
    if p_provider_ref like 'wamid.%' then update app.meta_package_dispatch set wamid = p_provider_ref where job_id = j.id and wamid is null; end if;
    if j.event = 'package_received' then
      update public.packages set notified_at = coalesce(notified_at, now())
       where tenant_id = j.tenant_id and id = (j.payload ->> 'package_id')::uuid;
    end if;
  end if;
  if j.status = 'failed' and j.attempts >= 5 and j.event <> 'ops_alert' then
    perform app.ops_alert(j.tenant_id, 'Avisos com falha',
      'Alguns avisos não puderam ser enviados. Abra Configurações › Avisos e WhatsApp para ver e reenviar.');
  end if;
  return true;
end $$;

/** Aviso cuja execução parou: conclui pelo comprovante, ou encaminha para revisão. Nunca volta sozinho para a fila de envio. */
create function app.notification_settle(p_job uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare s app.notification_sends; d app.meta_package_dispatch; c_unsure constant text := 'ambiguous: envio anterior sem confirmação; conferir provedor';
begin
  select * into s from app.notification_sends where job_id = p_job and state in ('enviando', 'aceito');
  if found then
    if s.state = 'aceito' then
      perform public.complete_notification_job(p_job, 'accepted', s.provider_ref, null, false);
      update app.notification_sends set state = 'concluido' where token = s.token; return 'aceito';
    end if;
    update app.notification_sends set state = 'incerto', error = c_unsure, finished_at = now() where token = s.token;
    perform public.complete_notification_job(p_job, 'failed', null, c_unsure, true); return 'incerto';
  end if;
  select * into d from app.meta_package_dispatch where job_id = p_job;
  if found then
    if d.wamid is not null then perform public.complete_notification_job(p_job, 'accepted', d.wamid, null, false); return 'aceito'; end if;
    perform public.complete_notification_job(p_job, 'failed', null, c_unsure, true); return 'incerto';
  end if;
  if exists (select 1 from app.package_email_dispatch where job_id = p_job) then
    perform public.complete_notification_job(p_job, 'failed', null, c_unsure, true); return 'incerto';
  end if;
  return 'livre';
end $$;

/** Canal oficial: devolve a reserva quando nada chegou a ser enviado (consulta de franquia indisponível). */
create function public.meta_package_release(p_job uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  delete from app.meta_package_dispatch d using public.notification_jobs j where d.job_id = p_job and j.id = d.job_id and j.status = 'sending' and d.wamid is null and d.receipt is null;
  return found;
end $$;

/** Mantém a reserva enquanto a execução trabalha. Falso: outra execução assumiu; esta deve parar. */
create function public.notification_attempt_renew(p_job uuid, p_attempt int) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.notification_jobs set locked_until = now() + interval '2 minutes' where id = p_job and status = 'sending' and attempts = p_attempt;
  return found;
end $$;

/** Grava a intenção imediatamente antes do envio e confere outra vez posse, autorização e estado da encomenda. */
create function public.notification_send_begin(p_job uuid, p_attempt int, p_token uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare j public.notification_jobs;
begin
  if p_token is null then raise exception 'Identificador obrigatório.' using errcode = '22023'; end if;
  select * into j from public.notification_jobs where id = p_job for update;
  if not found or j.status <> 'sending' or j.attempts is distinct from p_attempt then return 'perdido'; end if;
  if exists (select 1 from app.notification_sends where token = p_token and job_id = j.id and state = 'enviando') then return 'pronto'; end if;
  -- Mesma trava que já existia nos e-mails de encomenda. Boas-vindas, cópia de contrato e afins podem ser reenviados por escolha da pessoa.
  if j.channel = 'email' and j.event in ('package_received', 'package_reminder', 'package_picked_up') and exists (select 1 from public.notification_attempts where job_id = j.id and ok) then
    update public.notification_jobs set status = 'accepted', locked_until = null, updated_at = now() where id = j.id; return 'perdido';
  end if;
  if exists (select 1 from app.notification_sends where job_id = j.id and state in ('enviando', 'aceito'))
     or exists (select 1 from app.package_email_dispatch where job_id = j.id) then
    perform app.notification_settle(j.id); return 'perdido';
  end if;
  if not public.notification_is_authorized(j.id) then return 'nao_autorizado'; end if;
  insert into app.notification_sends (token, job_id, attempt) values (p_token, j.id, j.attempts);
  update public.notification_jobs set locked_until = now() + interval '2 minutes' where id = j.id;
  return 'pronto';
end $$;

/**
 * Resultado do envio, repetível com o mesmo identificador. O comprovante é guardado mesmo que a conclusão do aviso falhe ('pendente').
 * Confirmação que chega depois de o aviso ter ido para revisão também é aproveitada.
 */
create function public.notification_send_finish(p_token uuid, p_status text, p_ref text default null, p_error text default null, p_final boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare s app.notification_sends; v_ok boolean := p_status in ('accepted', 'delivered'); v_unsure boolean := coalesce(p_error, '') ~* '^ambiguous';
begin
  if p_status not in ('accepted', 'delivered', 'failed', 'disabled') then raise exception 'status inválido'; end if;
  select * into s from app.notification_sends where token = p_token for update;
  if not found then return 'desconhecido'; end if;
  if s.state in ('concluido', 'falhou') or (s.state in ('incerto', 'aceito') and not v_ok) then return 'repetido'; end if;
  update app.notification_sends set state = case when v_ok then 'aceito' when v_unsure then 'incerto' else 'falhou' end, provider_ref = coalesce(left(p_ref, 512), provider_ref),
    error = left(p_error, 500), finished_at = coalesce(finished_at, now()) where token = p_token;
  begin
    if v_ok then
      if not public.complete_notification_job(s.job_id, p_status, coalesce(p_ref, s.provider_ref), null, false) then return 'perdido'; end if;
      update app.notification_sends set state = 'concluido' where token = p_token;
    elsif not public.complete_notification_job(s.job_id, p_status, p_ref, p_error, p_final, s.attempt) then return 'perdido'; end if;
  exception when others then
    if v_ok then return 'pendente'; end if; raise;
  end;
  return 'gravado';
end $$;

-- As duas versões do agendador reservam por aqui: antes de entregar trabalho, o que ficou sem confirmação é separado.
-- Um condomínio com fila grande não segura os demais: a vez alterna entre eles; dentro de cada um, vale a ordem de chegada.
create or replace function public.claim_notification_jobs_paced(p_limit int default 50) returns setof public.notification_jobs
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select j.id from public.notification_jobs j where j.status = 'sending' and j.locked_until < now()
      and (exists (select 1 from app.notification_sends s where s.job_id = j.id and s.state in ('enviando', 'aceito'))
        or exists (select 1 from app.meta_package_dispatch d where d.job_id = j.id) or exists (select 1 from app.package_email_dispatch e where e.job_id = j.id))
      order by j.locked_until limit 200 for update of j skip locked loop
    begin perform app.notification_settle(r.id); exception when others then raise warning 'notification_settle: %', sqlstate; end;
  end loop;
  return query
  with due as (
    select j.id, j.tenant_id, j.next_attempt_at from public.notification_jobs j
     where ((j.status in ('queued', 'failed') and (j.status = 'queued' or j.attempts < 5) and j.next_attempt_at <= app.now()) or (j.status = 'sending' and j.locked_until < now()))
       and not exists (select 1 from app.notification_sends s where s.job_id = j.id and s.state in ('enviando', 'aceito'))
     order by j.next_attempt_at, j.id limit 5000),
  turn as (select d.id, d.next_attempt_at, row_number() over (partition by d.tenant_id order by d.next_attempt_at, d.id) n from due d),
  picked as (
    select j.id, t.n, t.next_attempt_at from public.notification_jobs j join turn t on t.id = j.id
     where (j.status in ('queued', 'failed') and (j.status = 'queued' or j.attempts < 5) and j.next_attempt_at <= app.now()) or (j.status = 'sending' and j.locked_until < now())
     order by t.n, t.next_attempt_at, j.id limit least(greatest(coalesce(p_limit, 50), 1), 200) for update of j skip locked),
  taken as (
    update public.notification_jobs j set status = 'sending', attempts = j.attempts + 1, locked_until = now() + interval '2 minutes', updated_at = now()
      from picked p where j.id = p.id returning j.*)
  select k.* from taken k join picked p on p.id = k.id order by p.n, p.next_attempt_at, k.id;
end $$;
create or replace function public.claim_notification_jobs(p_limit int default 50) returns setof public.notification_jobs
language sql security definer set search_path = '' as $$ select * from public.claim_notification_jobs_paced(p_limit) $$;

-- Recibo da Meta que chega depois: confirma (ou nega) o aviso que estava em revisão, sem novo envio.
create function app.meta_dispatch_reconcile() returns trigger
language plpgsql security definer set search_path = '' as $$
declare j public.notification_jobs;
begin
  select * into j from public.notification_jobs where id = new.job_id;
  if j.status = 'failed' and coalesce(j.last_error, '') ~* '^ambiguous' then
    if new.receipt = 'failed' then
      update public.notification_jobs set last_error = 'Meta informou falha na entrega' || coalesce(' (código ' || new.error_code || ')', ''), updated_at = now() where id = j.id;
    else perform public.complete_notification_job(j.id, 'accepted', new.wamid, null, false); end if;
  end if;
  return null;
end $$;
create trigger meta_dispatch_reconcile after update of wamid, receipt on app.meta_package_dispatch for each row
  when (new.wamid is not null and (old.wamid is distinct from new.wamid or old.receipt is distinct from new.receipt)) execute function app.meta_dispatch_reconcile();

-- Monitor (Super Admin): situação calculada no servidor, sem destinatário, telefone, e-mail ou texto.
create function app.notification_state(j public.notification_jobs) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when j.status = 'delivered' or exists (select 1 from app.meta_package_dispatch d where d.job_id = j.id and d.receipt in ('delivered', 'read')) then 'entregue'
    when j.status = 'accepted' and exists (select 1 from app.meta_package_dispatch d where d.job_id = j.id and d.receipt = 'failed') then 'falha_final'
    when j.status = 'accepted' then 'aceito'
    when j.status in ('queued', 'hold') then 'pendente'
    when j.status = 'sending' and exists (select 1 from app.notification_sends s where s.job_id = j.id and s.state in ('enviando', 'aceito'))
      then case when j.locked_until < now() then 'confirmacao_pendente' else 'enviado' end
    when j.status = 'sending' then 'reservado'
    when j.status = 'failed' and coalesce(j.last_error, '') ~* '^ambiguous' then 'confirmacao_pendente'
    when j.status = 'failed' and j.attempts < 5 then 'falha_temporaria'
    when j.status = 'failed' then 'falha_final'
    when coalesce(j.last_error, '') ~* 'sem autoriza|não autorizado|unauthorized' then 'sem_autorizacao'
    else 'bloqueado_regra' end
$$;

create function public.platform_notification_monitor(p_from timestamptz default null, p_to timestamptz default null, p_channel text default null, p_state text default null, p_page int default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare a timestamptz := coalesce(p_from, now() - interval '24 hours'); b timestamptz := coalesce(p_to, now() + interval '1 minute'); r jsonb;
begin
  perform app.platform_require('notifications');
  if b <= a or b - a > interval '31 days 1 minute' then raise exception 'Escolha um período de até 31 dias.' using errcode = '22023'; end if;
  if p_channel is not null and p_channel not in ('email', 'push', 'whatsapp') then raise exception 'Canal inválido.' using errcode = '22023'; end if;
  with x as materialized (
    select j.id, j.event, j.channel, j.attempts, j.created_at, j.updated_at, j.next_attempt_at, j.last_error, j.platform_retry_count, j.platform_retried_at, app.notification_state(j) state,
        (select count(*) from public.notification_attempts t where t.job_id = j.id) tries
      from public.notification_jobs j where j.created_at >= a and j.created_at < b and (p_channel is null or j.channel = p_channel)),
  f as (select * from x where p_state is null or state = p_state)
  select jsonb_build_object('from', a, 'to', b, 'as_of', now(), 'total', (select count(*) from f), 'events', (select count(*) from x), 'tries', (select coalesce(sum(tries), 0) from x),
    'states', (select coalesce(jsonb_object_agg(s, n), '{}'::jsonb) from (select state s, count(*) n from x group by state) g),
    'channels', (select coalesce(jsonb_object_agg(channel, n), '{}'::jsonb) from (select channel, jsonb_build_object('total', count(*), 'errors', count(*) filter (where state in ('falha_temporaria', 'falha_final', 'confirmacao_pendente'))) n from x group by channel) g),
    'oldest_pending', (select min(j.next_attempt_at) from public.notification_jobs j where j.status = 'queued' and j.next_attempt_at <= now()),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'event', q.event, 'channel', q.channel, 'state', q.state, 'attempts', q.attempts, 'tries', q.tries, 'created_at', q.created_at, 'updated_at', q.updated_at,
          'next_attempt_at', case when q.state in ('pendente', 'falha_temporaria') then q.next_attempt_at end,
          -- Motivo técnico, sem número, e-mail ou identificador longo que o provedor possa ter devolvido.
          'reason', left(regexp_replace(regexp_replace(q.last_error, '[^[:space:]<>"]+@[^[:space:]<>"]+', '[e-mail]', 'g'), '\+?\d[\d ().-]{6,}\d', '[número]', 'g'), 200),
          'can_settle', q.state = 'confirmacao_pendente', 'can_retry', q.state = 'falha_final' and q.platform_retry_count < 3 and (q.platform_retried_at is null or q.platform_retried_at < now() - interval '1 hour')) order by q.created_at desc, q.id)
        from (select * from f order by created_at desc, id limit 25 offset greatest(coalesce(p_page, 0), 0) * 25) q), '[]'::jsonb)) into r;
  return r;
end $$;

/** Conciliação humana de um aviso sem confirmação, com justificativa e repetição segura. Não envia nada. */
create function public.platform_notification_settle(p_job uuid, p_outcome text, p_reason text, p_request uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare j public.notification_jobs; prior app.platform_requests; v_print text; v jsonb;
begin
  perform app.platform_require('notification_retry');
  if p_request is null or p_outcome is null or p_outcome not in ('aceito', 'nao_enviado') or length(btrim(coalesce(p_reason, ''))) not between 10 and 1000 then
    raise exception 'Informe o resultado e uma justificativa de pelo menos 10 caracteres.' using errcode = '22023'; end if;
  v_print := app.sha256_hex(jsonb_build_array('notification_settle', p_job, p_outcome, btrim(p_reason))::text);
  perform pg_advisory_xact_lock(hashtextextended(p_request::text, 210002));
  select * into prior from app.platform_requests where request_id = p_request;
  if found then
    if prior.actor_id <> auth.uid() or prior.fingerprint <> v_print then raise exception 'Conflito de idempotência.' using errcode = '22023'; end if;
    return prior.result || jsonb_build_object('replayed', true);
  end if;
  select * into j from public.notification_jobs where id = p_job for update;
  if not found then raise exception 'Notificação não encontrada.' using errcode = 'P0002'; end if;
  if app.notification_state(j) <> 'confirmacao_pendente' then raise exception 'Este aviso não está aguardando confirmação.' using errcode = 'P0001'; end if;
  if p_outcome = 'aceito' then
    perform public.complete_notification_job(j.id, 'accepted', null, null, false);
    update app.notification_sends set state = 'concluido' where job_id = j.id and state in ('enviando', 'aceito', 'incerto');
  else
    update public.notification_jobs set status = 'failed', attempts = greatest(attempts, 5), locked_until = null, last_error = 'Conferido: o provedor não recebeu', updated_at = now() where id = j.id;
    update app.notification_sends set state = 'falhou' where job_id = j.id and state in ('enviando', 'incerto');
    delete from app.meta_package_dispatch where job_id = j.id and wamid is null and receipt is null;
    delete from app.package_email_dispatch where job_id = j.id;
  end if;
  v := jsonb_build_object('ok', true, 'job', j.id, 'outcome', p_outcome, 'request_id', p_request);
  perform app.audit(j.tenant_id, 'platform.notification_settle', 'notification_job', j.id::text, jsonb_build_object('outcome', p_outcome, 'reason', btrim(p_reason), 'request_id', p_request));
  insert into app.platform_requests (request_id, actor_id, fingerprint, result) values (p_request, auth.uid(), v_print, v);
  return v;
end $$;

revoke all on function public.complete_notification_job(uuid, text, text, text, boolean, int), public.notification_attempt_renew(uuid, int), public.meta_package_release(uuid), public.notification_send_begin(uuid, int, uuid),
  public.notification_send_finish(uuid, text, text, text, boolean), app.notification_settle(uuid), app.meta_dispatch_reconcile(), app.notification_state(public.notification_jobs),
  public.platform_notification_monitor(timestamptz, timestamptz, text, text, int), public.platform_notification_settle(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.complete_notification_job(uuid, text, text, text, boolean, int), public.notification_attempt_renew(uuid, int), public.meta_package_release(uuid), public.notification_send_begin(uuid, int, uuid),
  public.notification_send_finish(uuid, text, text, text, boolean) to service_role;
grant execute on function public.platform_notification_monitor(timestamptz, timestamptz, text, text, int), public.platform_notification_settle(uuid, text, text, uuid) to authenticated;

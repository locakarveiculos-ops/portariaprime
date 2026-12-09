-- Avisos de encomenda: 1 por minuto por número de WhatsApp e por condomínio no e-mail, contado do
-- início do envio anterior (antes era 60 s após a resposta + espera do agendador de 1 min = ~2 min).
-- Nunca menos de 10 s após a resposta do provedor. Uma passada leve da fila (sem manutenção) roda
-- a cada 10 s no banco e só chama o worker quando há aviso de encomenda vencido com vaga livre.

alter table public.whatsapp_pacing add column slot_started_at timestamptz;
alter table app.package_email_slots add column started_at timestamptz;

-- Mesma reserva de antes (45 s cobre RPC + POST; worker que morrer só libera 60 s depois dela).
create or replace function public.package_whatsapp_slot_begin(p_instance text) returns uuid
language plpgsql security definer set search_path='' as $$
declare token uuid := gen_random_uuid();
begin
  if not public.whatsapp_pace_claim(p_instance) then return null; end if;
  update public.whatsapp_pacing set slot_token=token, slot_started_at=clock_timestamp(),
    last_at=clock_timestamp()+interval '45 seconds' where instance=p_instance;
  return token;
end $$;

-- last_at passa a ser o início do envio; resposta lenta empurra para no mínimo 10 s após ela.
create or replace function public.package_whatsapp_slot_finish(p_instance text, p_token uuid) returns void
language sql security definer set search_path='' as $$
  update public.whatsapp_pacing set slot_token=null,
    last_at=greatest(coalesce(slot_started_at, clock_timestamp()), clock_timestamp()-interval '50 seconds')
   where instance=p_instance and slot_token=p_token
$$;

-- Sem vaga: volta para a fila exatamente quando a vaga do número abre (sem gastar tentativa).
create function public.package_whatsapp_requeue(p_job uuid, p_instance text) returns void
language sql security definer set search_path='' as $$
  update public.notification_jobs j set status='queued', attempts=greatest(j.attempts-1,0), locked_until=null,
    next_attempt_at=greatest(now()+interval '1 second', coalesce((
      select case when p.slot_token is null then p.last_at else coalesce(p.slot_started_at, p.last_at) end
        from public.whatsapp_pacing p where p.instance=p_instance), now()) + interval '60 seconds'),
    updated_at=now()
   where j.id=p_job and j.status='sending'
$$;

create or replace function public.package_email_begin(p_job uuid,p_attempt int) returns uuid
language plpgsql security definer set search_path='' as $$
declare j public.notification_jobs; tok uuid:=gen_random_uuid(); available timestamptz;
begin
  select * into j from public.notification_jobs where id=p_job for update;
  if not found or j.status<>'sending' or j.attempts is distinct from p_attempt or j.locked_until<=now() or j.channel<>'email' or j.event not in ('package_received','package_reminder','package_picked_up') then return null; end if;
  if exists(select 1 from public.notification_attempts where job_id=j.id and ok) then
    update public.notification_jobs set status='accepted',locked_until=null where id=j.id; return null;
  end if;
  if exists(select 1 from app.package_email_dispatch where job_id=j.id) then
    if exists(select 1 from app.package_email_dispatch where job_id=j.id and attempt<>p_attempt) then
      perform public.complete_notification_job(j.id,'failed',null,'ambiguous: envio anterior sem confirmação; conferir provedor',true);
    end if;
    return null;
  end if;
  insert into app.package_email_slots as s (tenant_id,available_at,token,started_at)
    values(j.tenant_id,clock_timestamp()+interval '2 minutes',tok,clock_timestamp())
    on conflict(tenant_id) do update set available_at=excluded.available_at,token=excluded.token,started_at=excluded.started_at
    where s.available_at<=clock_timestamp();
  if not found then
    select available_at into available from app.package_email_slots where tenant_id=j.tenant_id;
    update public.notification_jobs set status='queued',attempts=greatest(attempts-1,0),locked_until=null,next_attempt_at=greatest(next_attempt_at,available) where id=j.id;
    return null;
  end if;
  insert into app.package_email_dispatch values(j.id,tok,p_attempt);
  return tok;
end $$;

create or replace function public.package_email_finish(p_job uuid,p_token uuid,p_status text,p_ref text,p_error text,p_final boolean) returns void
language plpgsql security definer set search_path='' as $$
declare t uuid;
begin
  select tenant_id into t from public.notification_jobs where id=p_job for update;
  delete from app.package_email_dispatch where job_id=p_job and token=p_token;
  if not found then return; end if;
  perform public.complete_notification_job(p_job,p_status,p_ref,p_error,p_final);
  update app.package_email_slots
     set available_at=greatest(coalesce(started_at,clock_timestamp())+interval '60 seconds', clock_timestamp()+interval '10 seconds')
   where tenant_id=t and token=p_token;
end $$;

-- Há aviso de encomenda vencido que pode sair agora? (e-mail só com a vaga do condomínio livre)
create function app.package_queue_due() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.notification_jobs j
      left join app.package_email_slots s on j.channel='email' and s.tenant_id=j.tenant_id
     where j.status in ('queued','failed') and (j.status='queued' or j.attempts<5) and j.next_attempt_at<=app.now()
       and j.channel in ('whatsapp','email') and j.event in ('package_received','package_reminder','package_picked_up')
       and (j.channel='whatsapp' or s.available_at is null or s.available_at<=clock_timestamp()))
$$;

-- Passada leve: só a fila de avisos (sem manutenção), e só quando houver aviso de encomenda para sair.
create function app.trigger_queue_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare v_secret text; v_url text;
begin
  if not app.package_queue_due() then return; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'pp_cron_secret';
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'pp_app_url';
  if v_secret is null or v_url is null then return; end if;
  perform net.http_post(url := v_url || '/api/jobs/tick?fila=1',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret, 'Content-Type', 'application/json'),
    body := '{}'::jsonb, timeout_milliseconds := 60000);
end $$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('pp-notification-queue', '10 seconds', 'select app.trigger_queue_tick()');
    -- Histórico do agendador cresce 6x com a passada de 10 s: guarda 7 dias.
    perform cron.schedule('pp-cron-history-cleanup', '23 7 * * *',
      $c$delete from cron.job_run_details where end_time < now() - interval '7 days'$c$);
  end if;
end $$;

revoke all on function public.package_whatsapp_slot_begin(text), public.package_whatsapp_slot_finish(text,uuid),
  public.package_whatsapp_requeue(uuid,text), public.package_email_begin(uuid,int),
  public.package_email_finish(uuid,uuid,text,text,text,boolean), app.package_queue_due(), app.trigger_queue_tick()
  from public, anon, authenticated;
grant execute on function public.package_whatsapp_slot_begin(text), public.package_whatsapp_slot_finish(text,uuid),
  public.package_whatsapp_requeue(uuid,text), public.package_email_begin(uuid,int),
  public.package_email_finish(uuid,uuid,text,text,text,boolean) to service_role;

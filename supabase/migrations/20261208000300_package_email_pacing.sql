-- Reserva por condomínio, compartilhada por chegada, lembrete e retirada. Não recria jobs.
create table app.package_email_slots (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  available_at timestamptz not null, token uuid not null
);
-- Se o processo terminar depois do POST, o resultado é desconhecido: não fazer outro POST às cegas.
create table app.package_email_dispatch (
  job_id uuid primary key references public.notification_jobs(id) on delete cascade,
  token uuid not null, attempt int not null
);
revoke all on app.package_email_slots, app.package_email_dispatch from public,anon,authenticated;

-- Mantém a seleção original de outros canais. Apenas um e-mail de encomenda elegível por
-- condomínio participa do limite global. A reserva final também protege workers concorrentes.
create function public.claim_notification_jobs_paced(p_limit int default 50) returns setof public.notification_jobs
language sql security definer set search_path='' as $$
  with due as materialized (
    select j.id,j.tenant_id,j.next_attempt_at,(j.channel='email' and j.event in ('package_received','package_reminder','package_picked_up')) paced
    from public.notification_jobs j
    where (j.status in ('queued','failed') and (j.status='queued' or j.attempts<5) and j.next_attempt_at<=app.now())
       or (j.status='sending' and j.locked_until<now())
  ), emails as (
    select distinct on (d.tenant_id) d.id from due d left join app.package_email_slots s using (tenant_id)
    where d.paced and (s.available_at is null or s.available_at<=clock_timestamp())
    order by d.tenant_id,d.next_attempt_at,d.id
  ), picked as (
    select j.id from public.notification_jobs j join due d on d.id=j.id
    where (not d.paced or d.id in (select id from emails))
      and ((j.status in ('queued','failed') and (j.status='queued' or j.attempts<5) and j.next_attempt_at<=app.now()) or (j.status='sending' and j.locked_until<now()))
    order by d.next_attempt_at,j.id limit least(greatest(p_limit,1),200) for update of j skip locked
  ) update public.notification_jobs j set status='sending',attempts=j.attempts+1,locked_until=now()+interval '2 minutes',updated_at=now()
    from picked where j.id=picked.id returning j.*
$$;

create function public.package_email_begin(p_job uuid,p_attempt int) returns uuid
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
  insert into app.package_email_slots as s values(j.tenant_id,clock_timestamp()+interval '2 minutes',tok)
    on conflict(tenant_id) do update set available_at=excluded.available_at,token=excluded.token where s.available_at<=clock_timestamp();
  if not found then
    select available_at into available from app.package_email_slots where tenant_id=j.tenant_id;
    update public.notification_jobs set status='queued',attempts=greatest(attempts-1,0),locked_until=null,next_attempt_at=greatest(next_attempt_at,available) where id=j.id;
    return null;
  end if;
  insert into app.package_email_dispatch values(j.id,tok,p_attempt);
  return tok;
end $$;

create function public.package_email_finish(p_job uuid,p_token uuid,p_status text,p_ref text,p_error text,p_final boolean) returns void
language plpgsql security definer set search_path='' as $$
declare t uuid;
begin
  select tenant_id into t from public.notification_jobs where id=p_job for update;
  delete from app.package_email_dispatch where job_id=p_job and token=p_token;
  if not found then return; end if;
  perform public.complete_notification_job(p_job,p_status,p_ref,p_error,p_final);
  update app.package_email_slots set available_at=clock_timestamp()+interval '60 seconds' where tenant_id=t and token=p_token;
end $$;
revoke all on function public.claim_notification_jobs_paced(int),public.package_email_begin(uuid,int),public.package_email_finish(uuid,uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.claim_notification_jobs_paced(int),public.package_email_begin(uuid,int),public.package_email_finish(uuid,uuid,text,text,text,boolean) to service_role;

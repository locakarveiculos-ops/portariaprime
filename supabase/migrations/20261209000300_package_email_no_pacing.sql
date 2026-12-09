-- Regra definida pelo responsável em 09/12: e-mail de encomenda NÃO é espaçado (sai tudo de uma vez);
-- só o WhatsApp mantém 1 aviso por minuto por número (proteção contra bloqueio da Meta).
-- Mantém a prova de aceite: um e-mail já aceito nunca é reenviado e um envio sem confirmação vira falha
-- final ("ambiguous"), em vez de outro POST às cegas.

-- Seleção da fila: e-mail volta a entrar como qualquer outro canal (sem 1 por condomínio).
create or replace function public.claim_notification_jobs_paced(p_limit int default 50) returns setof public.notification_jobs
language sql security definer set search_path='' as $$
  with picked as (
    select j.id from public.notification_jobs j
    where (j.status in ('queued','failed') and (j.status='queued' or j.attempts<5) and j.next_attempt_at<=app.now())
       or (j.status='sending' and j.locked_until<now())
    order by j.next_attempt_at, j.id limit least(greatest(p_limit,1),200) for update of j skip locked
  ) update public.notification_jobs j set status='sending',attempts=j.attempts+1,locked_until=now()+interval '2 minutes',updated_at=now()
    from picked where j.id=picked.id returning j.*
$$;

-- Reserva por job (prova de despacho), sem vaga por condomínio.
create or replace function public.package_email_begin(p_job uuid,p_attempt int) returns uuid
language plpgsql security definer set search_path='' as $$
declare j public.notification_jobs; tok uuid:=gen_random_uuid();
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
  insert into app.package_email_dispatch values(j.id,tok,p_attempt);
  return tok;
end $$;

create or replace function public.package_email_finish(p_job uuid,p_token uuid,p_status text,p_ref text,p_error text,p_final boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.notification_jobs where id=p_job for update;
  delete from app.package_email_dispatch where job_id=p_job and token=p_token;
  if not found then return; end if;
  perform public.complete_notification_job(p_job,p_status,p_ref,p_error,p_final);
end $$;

-- Passada leve: dispara com qualquer aviso de encomenda vencido (e-mail não espera vaga).
create or replace function app.package_queue_due() returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from public.notification_jobs j
     where j.status in ('queued','failed') and (j.status='queued' or j.attempts<5) and j.next_attempt_at<=app.now()
       and j.channel in ('whatsapp','email') and j.event in ('package_received','package_reminder','package_picked_up'))
$$;

-- Vagas antigas de e-mail não seguram mais nada.
delete from app.package_email_slots;

revoke all on function public.claim_notification_jobs_paced(int), public.package_email_begin(uuid,int),
  public.package_email_finish(uuid,uuid,text,text,text,boolean), app.package_queue_due() from public, anon, authenticated;
grant execute on function public.claim_notification_jobs_paced(int), public.package_email_begin(uuid,int),
  public.package_email_finish(uuid,uuid,text,text,text,boolean) to service_role;

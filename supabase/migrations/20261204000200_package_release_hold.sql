-- Prazo congelado no recebimento. NULL preserva a visibilidade de registros anteriores.
alter table public.tenant_settings add column resident_release_minutes integer not null default 60 check (resident_release_minutes between 0 and 240);
grant update (resident_release_minutes) on public.tenant_settings to authenticated;
alter table public.packages add column resident_release_at timestamptz;
alter table public.notifications add column visible_after timestamptz;

create function app.stamp_package_release() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if app.occupies_space(new.status) and (tg_op='INSERT' or old.status='PRE_REGISTRADA') then
    new.resident_release_at := app.now() + make_interval(mins => coalesce((select resident_release_minutes from public.tenant_settings where tenant_id=new.tenant_id),60));
  end if;
  return new;
end $$;
create trigger packages_stamp_release before insert or update of status on public.packages for each row execute function app.stamp_package_release();

-- A mesma política cobre as consultas diretas de eventos, anexos e comprovantes que consultam packages.
create policy packages_release on public.packages as restrictive for select to authenticated
using (resident_release_at is null or resident_release_at <= (select app.now()) or app.is_staff(tenant_id));
create policy notifications_release on public.notifications as restrictive for all to authenticated
using (visible_after is null or visible_after <= (select app.now())) with check (visible_after is null or visible_after <= (select app.now()));

-- O prazo é piso, inclusive em reenvios manuais e quando o PDF de retirada fica pronto.
-- O controle de um WhatsApp por minuto continua independente no worker.
drop trigger notification_package_whatsapp_delay on public.notification_jobs;
create function app.defer_package_notice() returns trigger language plpgsql security definer set search_path='' as $$
declare v_release timestamptz;
begin
  select resident_release_at into v_release from public.packages where tenant_id=new.tenant_id and id=(new.payload->>'package_id')::uuid;
  new.next_attempt_at := greatest(new.next_attempt_at,v_release);
  return new;
end $$;
create trigger notification_package_release before insert or update of next_attempt_at on public.notification_jobs for each row
when (new.event in ('package_received','package_picked_up','package_reminder')) execute function app.defer_package_notice();
create function app.defer_package_inbox() returns trigger language plpgsql security definer set search_path='' as $$
begin
  select resident_release_at into new.visible_after from public.packages where tenant_id=new.tenant_id and id=new.package_id;
  if new.visible_after > app.now() then new.created_at := new.visible_after; end if;
  return new;
end $$;
create trigger notification_inbox_release before insert on public.notifications for each row
when (new.kind in ('package_received','package_picked_up','package_reminder')) execute function app.defer_package_inbox();

-- Só descarta avisos de chegada que ainda não chegaram à central. Não apaga histórico já visível.
create function app.cancel_held_arrival() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.resident_release_at > app.now() and (not app.occupies_space(new.status) or new.rejected_at is not null or new.unit_id is distinct from old.unit_id) then
    delete from public.notifications where tenant_id=new.tenant_id and package_id=new.id and kind in ('package_received','package_reminder') and visible_after > app.now();
  end if;
  return new;
end $$;
create trigger packages_cancel_held_arrival after update of status,rejected_at,unit_id on public.packages for each row execute function app.cancel_held_arrival();
revoke all on function app.stamp_package_release(), app.defer_package_notice(), app.defer_package_inbox(), app.cancel_held_arrival() from public, anon, authenticated;

-- Separado do guard de INSERT: enfileirar antes da hora é correto, enviar não.
create or replace function public.notification_is_authorized(p_job uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select app.notification_allowed(j) and (j.event not in ('package_received','package_reminder','package_picked_up') or exists (
    select 1 from public.packages p where p.tenant_id=j.tenant_id and p.id=(j.payload->>'package_id')::uuid
      and (p.resident_release_at is null or p.resident_release_at <= app.now())
      and (j.event='package_picked_up' or (app.occupies_space(p.status) and p.rejected_at is null)))) from public.notification_jobs j where j.id=p_job),false)
$$;

-- RPCs SECURITY DEFINER não passam por RLS. Inserção dos filtros ANTES da paginação e contagem;
-- manter assinaturas, OIDs, grants e extensões de migrations posteriores. Falha se a base divergir.
do $$
declare r record; src text;
begin
  for r in select * from (values
    ('public.resident_home(uuid,uuid)', 'and unit_id = any (v_sel)', 'and (resident_release_at is null or resident_release_at <= app.now()) and unit_id = any (v_sel)',2),
    ('public.resident_home(uuid,uuid)', 'and read_at is null','and (visible_after is null or visible_after <= app.now()) and read_at is null',1),
    ('public.resident_history(uuid,uuid,text,text,date,date,timestamptz,uuid,int)', 'and unit_id = any (v_units)','and (resident_release_at is null or resident_release_at <= app.now()) and unit_id = any (v_units)',1),
    ('public.resident_package(uuid,uuid)', 'if not found or p.status', 'if not found or p.resident_release_at > app.now() or p.status',1),
    ('public.issue_pickup_token(uuid,uuid)', 'or app.is_unit_member(p_tenant, v.unit_id)', 'or ((v.resident_release_at is null or v.resident_release_at <= app.now()) and app.is_unit_member(p_tenant, v.unit_id))',1),
    ('public.resident_reject_package(uuid,uuid,text,text)', 'found and app.is_unit_member', 'found and (v.resident_release_at is null or v.resident_release_at <= app.now()) and app.is_unit_member',1),
    ('public.receipt_pdf_access(uuid,uuid)', 'and app.is_unit_member', 'and (v.resident_release_at is null or v.resident_release_at <= app.now()) and app.is_unit_member',1),
    ('app.can_read_package_file_base(text)', 'and app.is_unit_member', 'and (p.resident_release_at is null or p.resident_release_at <= app.now()) and app.is_unit_member',1),
    ('public.my_notifications(uuid,boolean,timestamptz,int)', 'where tenant_id = p_tenant and user_id = auth.uid()', 'where tenant_id = p_tenant and user_id = auth.uid() and (visible_after is null or visible_after <= app.now())',2),
    ('public.enqueue_package_reminders(int)', 'where s.reminder_enabled', 'where s.reminder_enabled and p.rejected_at is null and (p.resident_release_at is null or p.resident_release_at <= v_now)',1)
  ) as rules(fn,needle,replacement,hits) loop
    src := pg_get_functiondef(r.fn::regprocedure);
    if (length(src)-length(replace(src,r.needle,'')))/length(r.needle) <> r.hits then raise exception 'Definição inesperada: %',r.fn; end if;
    execute replace(src,r.needle,r.replacement);
  end loop;
end $$;

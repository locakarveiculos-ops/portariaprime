-- Prime V4. Licença de software e capacidade do equipamento são decisões distintas.
-- Não inserir contratos. Manter todos os novos módulos desligados por padrão.
do $$
begin
  if exists(select from public.tenant_module_entitlements where enabled and module_key in
    ('cctv','access_control','intercom','remote_operations','analytics_ai')) then
    raise exception 'Existem contratos ativos nos cinco módulos. Revise antes de instalar.';
  end if;
end $$;
update public.module_catalog set available=true, default_on=false,
  requires_hardware=(key='cctv'),
  description=case key
    when 'cctv' then 'Inventário e vídeo HLS com gateway, servidor de mídia e fonte homologada.'
    when 'access_control' then 'Solicitações e autorizações de passagem manual. Comandos somente em simulador.'
    when 'intercom' then 'Chamadas de voz pelo navegador entre unidade e portaria. Sem ramal SIP.'
    when 'remote_operations' then 'Fila por condomínio, com escopo explícito, responsável e conclusão.'
    when 'analytics_ai' then 'Indicadores operacionais e alertas estatísticos agregados, sem biometria.'
  end
where key in ('cctv','access_control','intercom','remote_operations','analytics_ai');

-- Sem leitura direta, inclusive por usuários autenticados. Somente RPCs com autorização.
create table public.prime_operators (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  membership_id uuid not null references public.tenant_memberships(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key(tenant_id,membership_id)
);
create table public.prime_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  module_key text not null check(module_key in ('access_control','remote_operations')),
  subject text not null check(length(btrim(subject)) between 4 and 140),
  priority text not null check(priority in ('normal','urgent')),
  state text not null check(state in ('pending','accepted','denied','revoked','completed')),
  creator uuid references auth.users(id) on delete set null,
  handler uuid references auth.users(id) on delete set null,
  note text check(length(note)<=200),
  request_id uuid not null,
  created_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  expires_at timestamptz,
  unique(tenant_id,creator,request_id)
);
create index prime_task_board on public.prime_tasks(tenant_id,module_key,state,created_at desc);
create table public.prime_calls (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  unit_id uuid not null,
  from_staff boolean not null,
  caller uuid not null references auth.users(id) on delete cascade,
  callee uuid references auth.users(id) on delete cascade,
  offer text check(octet_length(offer)<=16384),
  answer text check(octet_length(answer)<=16384),
  state text not null check(state in ('ringing','answered','declined','ended','missed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key(tenant_id,unit_id) references public.units(tenant_id,id) on delete cascade
);
create index prime_call_expiry on public.prime_calls(expires_at);
create unique index prime_unit_busy on public.prime_calls(tenant_id,unit_id) where state in ('ringing','answered');
create unique index prime_caller_busy on public.prime_calls(tenant_id,caller) where state in ('ringing','answered');
alter table public.prime_calls enable row level security;
alter table public.prime_operators enable row level security;
alter table public.prime_tasks enable row level security;
revoke all on public.prime_calls,public.prime_operators,public.prime_tasks from public,anon,authenticated;

create function app.prime_staff(p_tenant uuid,p_module text) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  perform app.require(app.is_staff(p_tenant) and app.can_operate(p_tenant));
  perform app.require_module(p_tenant,p_module);
  perform app.require(exists(select from public.module_catalog where key=p_module and available));
end $$;

create function app.prime_operator(p_tenant uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select app.has_perm(p_tenant,'team') or exists(
    select from public.prime_operators o join public.tenant_memberships m
      on m.id=o.membership_id and m.tenant_id=o.tenant_id
    where o.tenant_id=p_tenant and m.status='active' and m.role in ('admin','porteiro') and m.user_id=auth.uid())
$$;

-- Um vínculo encerrado não recupera automaticamente a autorização ao voltar.
create function app.prime_revoke_operator() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' or new.status<>'active' or new.role<>old.role or new.user_id<>old.user_id or new.tenant_id<>old.tenant_id then
    delete from public.prime_operators where membership_id=old.id;
    update public.prime_tasks set handler=null,state='pending',changed_at=now()
      where tenant_id=old.tenant_id and handler=old.user_id and module_key='remote_operations' and state='accepted';
  end if;
  return old;
end $$;
create trigger prime_release_operator after update or delete on public.tenant_memberships
  for each row execute function app.prime_revoke_operator();

create function public.prime_operator_set(p_tenant uuid,p_member uuid,p_enabled boolean) returns void
language plpgsql security definer set search_path='' as $$
declare m public.tenant_memberships;
begin
  perform app.prime_staff(p_tenant,'remote_operations');
  perform app.require(app.has_perm(p_tenant,'team') and p_enabled is not null);
  select * into m from public.tenant_memberships where tenant_id=p_tenant and id=p_member
    and role in ('admin','porteiro') and status='active' for update;
  perform app.require(found and not ('team'=any(m.permissions)));
  if p_enabled then
    insert into public.prime_operators(tenant_id,membership_id,granted_by) values(p_tenant,m.id,auth.uid()) on conflict do nothing;
  else
    delete from public.prime_operators where membership_id=m.id and tenant_id=p_tenant;
    update public.prime_tasks set handler=null,state='pending',changed_at=app.now()
      where tenant_id=p_tenant and handler=m.user_id and module_key='remote_operations' and state='accepted';
  end if;
  perform app.audit(p_tenant,'prime.operator','membership',m.id::text,jsonb_build_object('enabled',p_enabled));
end $$;

create function public.prime_board(p_tenant uuid,p_module text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare access_mode boolean := p_module='access_control'; manage boolean;
begin
  perform app.require(p_module in ('access_control','remote_operations'));
  perform app.prime_staff(p_tenant,p_module);
  manage:=case when access_mode then app.has_perm(p_tenant,'approve') else app.has_perm(p_tenant,'team') end;
  if not access_mode then perform app.require(app.prime_operator(p_tenant),'Solicite acesso à central ao gestor da equipe.'); end if;
  return jsonb_build_object('manage',manage,
   'team',case when manage and not access_mode then (select coalesce(jsonb_agg(jsonb_build_object(
      'id',m.id,'name',coalesce(p.full_name,m.role),'enabled',o.membership_id is not null) order by p.full_name),'[]'::jsonb)
      from public.tenant_memberships m left join public.profiles p on p.id=m.user_id
      left join public.prime_operators o on o.tenant_id=m.tenant_id and o.membership_id=m.id
      where m.tenant_id=p_tenant and m.role in ('admin','porteiro') and m.status='active' and not ('team'=any(m.permissions))) end,
   'items',(select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from (
     select t.id,t.subject,t.priority,t.created_at,t.expires_at,t.note,p.full_name as operator,
       t.handler=auth.uid() as mine, t.creator=auth.uid() as own,
       case when t.state in ('pending','accepted') and t.expires_at<=app.now() then 'expired' else t.state end as status
     from public.prime_tasks t left join public.profiles p on t.handler=p.id
     where t.tenant_id=p_tenant and t.module_key=p_module
     order by (t.state in ('pending','accepted') and (t.expires_at is null or t.expires_at>app.now())) desc,
       (t.priority='urgent') desc,t.created_at desc limit 100) x),
   'devices',case when access_mode and app.module_enabled(p_tenant,'concierge') then
      (select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,'state',d.state,
        'simulated',d.driver='simulator' and d.homologation_status='simulated','online',g.status='online' and g.last_seen_at>now()-interval '2 minutes',
        'capabilities',d.capabilities)),'[]'::jsonb) from public.gateway_devices d join public.gateways g on d.gateway_id=g.id
       where d.tenant_id=p_tenant and d.device_type='access_point' and g.status<>'revoked') end,
   'commands',case when access_mode and app.module_enabled(p_tenant,'concierge') then
      (select coalesce(jsonb_agg(to_jsonb(c)),'[]'::jsonb) from (select id,device_id,status,requested_at,expires_at,simulated
        from public.access_commands where tenant_id=p_tenant order by requested_at desc limit 10) c) end);
end $$;

create function public.prime_task(p_tenant uuid,p_module text,p_action text,p_id uuid,p_text text default '',p_urgent boolean default false) returns uuid
language plpgsql security definer set search_path='' as $$
declare is_access boolean:=p_module='access_control'; manage boolean; t public.prime_tasks; dest text; v uuid; msg text:=btrim(coalesce(p_text,''));
begin
  perform app.require(p_module in ('access_control','remote_operations') and p_id is not null);
  perform app.prime_staff(p_tenant,p_module);
  manage:=case when is_access then app.has_perm(p_tenant,'approve') else app.has_perm(p_tenant,'team') end;
  if not is_access then
    perform 1 from public.tenant_memberships where tenant_id=p_tenant and user_id=auth.uid() for share;
    perform app.require(app.prime_operator(p_tenant));
  end if;
  if p_action='create' then
    perform app.require(length(msg) between 4 and 140,'Informe uma descrição de 4 a 140 caracteres.');
    insert into public.prime_tasks(tenant_id,module_key,subject,priority,state,creator,request_id,created_at,changed_at,expires_at)
      values(p_tenant,p_module,msg,case when p_urgent then 'urgent' else 'normal' end,'pending',auth.uid(),p_id,app.now(),app.now(),
        case when is_access then app.now()+interval '15 minutes' end)
      on conflict (tenant_id,creator,request_id) do nothing returning id into v;
    if v is null then
      select id into v from public.prime_tasks where tenant_id=p_tenant and creator=auth.uid() and request_id=p_id
        and module_key=p_module and subject=msg and priority=case when p_urgent then 'urgent' else 'normal' end;
      perform app.require(v is not null,'A solicitação já foi utilizada.'); return v;
    end if;
  else
    select * into t from public.prime_tasks where tenant_id=p_tenant and module_key=p_module and id=p_id for update;
    perform app.require(found and (t.expires_at is null or t.expires_at>app.now()),'Solicitação ausente ou vencida.');
    if is_access then
      if t.state='pending' and manage and t.creator<>auth.uid() and p_action in ('approve','deny') then
        dest:=case when p_action='approve' then 'accepted' else 'denied' end;
      elsif t.state='accepted' and p_action='consume' then dest:='completed';
      elsif t.state in ('pending','accepted') and p_action='revoke' and (manage or t.creator=auth.uid()) then dest:='revoked';
      end if;
    elsif t.state='pending' and p_action='claim' then dest:='accepted';
    elsif t.state='accepted' and (t.handler=auth.uid() or manage) then
      if p_action='release' then dest:='pending';
      elsif p_action='close' and t.handler=auth.uid() then dest:='completed';
      end if;
    end if;
    perform app.require(dest is not null,'Ação indisponível. Atualize a fila e confira seu perfil.');
    if p_action in ('approve','deny','close','revoke','consume','release') then
      perform app.require(length(msg) between 4 and 200,'Informe a justificativa ou resultado.');
    end if;
    update public.prime_tasks set state=dest,changed_at=app.now(),note=nullif(msg,''),
      handler=case when dest='pending' then null when p_action='consume' then t.handler else auth.uid() end
      where tenant_id=p_tenant and id=t.id returning id into v;
  end if;
  perform app.audit(p_tenant,'prime.task.'||p_action,p_module,v::text,jsonb_build_object('state',coalesce(dest,'pending')));
  return v;
end $$;

-- Interfonia. Somente sinalização temporária, nunca áudio. O primeiro a atender ganha o bloqueio.
create function public.prime_call(p_tenant uuid,p_action text,p_id uuid default null,p_sdp text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.prime_calls; staff boolean:=app.is_staff(p_tenant); me uuid:=auth.uid(); incoming boolean;
begin
  perform app.require_module(p_tenant,'intercom');
  perform app.require((staff or app.has_role(p_tenant,array['morador'])) and app.can_operate(p_tenant));
  update public.prime_calls set state=case when state='ringing' then 'missed' else 'ended' end,offer=null,answer=null
    where tenant_id=p_tenant and state in ('ringing','answered') and expires_at<=app.now();
  if p_action='list' then
    return (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from (
      select a.id,app.unit_display(p_tenant,u.block,u.label) as unit,a.state,a.caller=me as mine,
        a.callee=me as picked,a.created_at,a.expires_at,
        case when a.state='ringing' and a.caller<>me then a.offer end as offer,
        case when a.caller=me and a.state='answered' then a.answer end as answer
      from public.prime_calls a join public.units u on u.id=a.unit_id and u.tenant_id=p_tenant and u.active
      where a.tenant_id=p_tenant and (staff or app.is_unit_member(p_tenant,a.unit_id))
        and ((a.caller=me and staff=a.from_staff) or (a.callee=me and staff<>a.from_staff)
          or (a.state='ringing' and staff<>a.from_staff))
      order by (a.state in ('ringing','answered')) desc,a.created_at desc limit 30) x);
  end if;
  if p_action in ('start','answer') then
    perform app.require(octet_length(p_sdp) between 40 and 16384 and left(p_sdp,3)='v=0'
      and p_sdp like E'%\nm=audio %' and p_sdp not like E'%\nm=video %' and p_sdp not like E'%\nm=application %',
      'A sessão deve conter apenas áudio.');
    perform pg_advisory_xact_lock(hashtext(p_tenant::text),hashtext(me::text));
    perform app.require(not exists(select from public.prime_calls where tenant_id=p_tenant and
      (caller=me or callee=me) and state in ('ringing','answered')),'Você já está em uma chamada.');
  end if;
  if p_action='start' then
    perform app.require((staff or app.is_unit_member(p_tenant,p_id)) and exists(
      select from public.units where tenant_id=p_tenant and id=p_id and active));
    perform app.require((select count(*) from public.prime_calls where tenant_id=p_tenant and caller=me
      and created_at>app.now()-interval '5 minutes')<10,'Aguarde antes de ligar novamente.');
    insert into public.prime_calls(tenant_id,unit_id,caller,from_staff,offer,state,created_at,expires_at)
      values(p_tenant,p_id,me,staff,p_sdp,'ringing',app.now(),app.now()+interval '60 seconds')
      on conflict do nothing returning * into c;
    perform app.require(found,'A unidade já tem uma chamada.');
  else
    select * into c from public.prime_calls where tenant_id=p_tenant and id=p_id for update;
    perform app.require(found and (staff or app.is_unit_member(p_tenant,c.unit_id)));
    incoming:=staff<>c.from_staff and c.caller<>me and c.state='ringing';
    if p_action='answer' and incoming then
      update public.prime_calls set callee=me,state='answered',offer=null,answer=p_sdp,expires_at=app.now()+interval '5 minutes'
        where id=c.id returning * into c;
    elsif (p_action='decline' and incoming) or (p_action='end' and me in(c.caller,c.callee) and c.state in ('ringing','answered')) then
      update public.prime_calls set state=case when incoming then 'declined' else 'ended' end,offer=null,answer=null,expires_at=app.now()
        where id=c.id returning * into c;
    else raise exception 'Chamada indisponível.' using errcode='42501'; end if;
  end if;
  perform app.audit(p_tenant,'prime.call.'||p_action,'intercom',c.id::text);
  return jsonb_build_object('id',c.id,'state',c.state);
end $$;

create function public.prime_cleanup() returns void language plpgsql security definer set search_path='' as $$
begin
  update public.prime_calls set offer=null,answer=null,state=case when state='ringing' then 'missed' else 'ended' end
    where state in ('ringing','answered') and expires_at<=now();
  delete from public.prime_calls where expires_at<now()-interval '7 days';
  delete from public.prime_tasks where changed_at<now()-interval '90 days'
    and (state in ('completed','revoked','denied') or expires_at<=now());
end $$;
revoke all on function public.prime_cleanup() from public,anon,authenticated;
grant execute on function public.prime_cleanup() to service_role;

-- Catálogo de fontes. Autorizar por dispositivo, com credencial curta emitida fora do banco.
create function public.prime_cameras(p_tenant uuid,p_device uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare data jsonb;
begin
  perform app.prime_staff(p_tenant,'cctv');
  perform app.require_module(p_tenant,'concierge');
  select coalesce(jsonb_agg(to_jsonb(x) order by x.name),'[]'::jsonb) into data from (
    select d.id,d.name,d.model,d.firmware,d.vendor,d.driver,d.homologation_status as homologation,
       g.name as gateway,d.state,d.updated_at,
       coalesce(g.status='online' and g.last_seen_at>now()-interval '2 minutes' and d.updated_at>now()-interval '2 minutes'
         and d.state='online' and g.kind<>'simulator' and d.driver<>'simulator'
         and d.homologation_status='tested_field' and 'stream'=any(d.capabilities),false) as ready
    from public.gateway_devices d join public.gateways g on g.id=d.gateway_id and g.tenant_id=d.tenant_id
    where d.tenant_id=p_tenant and d.device_type in ('camera','nvr') and g.status<>'revoked'
      and (p_device is null or d.id=p_device)) x;
  if p_device is not null then
    perform app.require((data->0->>'ready')::boolean,'Fonte sem homologação, offline ou sem vídeo.');
    perform app.audit(p_tenant,'prime.media.request','gateway_device',p_device::text);
    return data->0;
  end if;
  return data;
end $$;

-- Não herdar homologação depois de troca de equipamento ou firmware.
create function app.prime_camera_changed() returns trigger language plpgsql set search_path='' as $$
begin
  if old.homologation_status in ('tested_lab','tested_field') and
    (old.vendor,old.model,old.firmware,old.driver,old.gateway_id) is distinct from
    (new.vendor,new.model,new.firmware,new.driver,new.gateway_id) then new.homologation_status:='candidate'; end if;
  return new;
end $$;
create trigger prime_recheck_camera before update on public.gateway_devices for each row execute function app.prime_camera_changed();

-- Painel estatístico. Dia civil do condomínio, sem nomes, placas, fotos ou outros identificadores.
create function public.prime_analytics(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare tz text; today date;
begin
  perform app.prime_staff(p_tenant,'analytics_ai');
  perform app.require(app.is_admin(p_tenant));
  select timezone into tz from public.tenants where id=p_tenant;
  today:=(app.now() at time zone tz)::date;
  return (with days as (select today-i as day from generate_series(0,7) i),
    events as (select (occurred_at at time zone tz)::date as day,event_type from public.domain_events
      where tenant_id=p_tenant and occurred_at>=((today-7)::timestamp at time zone tz) and occurred_at<=app.now()
        and event_type in ('parcel.received.v1','parcel.picked_up.v1','parcel.exception.v1')),
    volumes as (select d.day,count(*) filter(where event_type='parcel.received.v1') as received,
      count(*) filter(where event_type='parcel.picked_up.v1') as picked,
      count(*) filter(where event_type='parcel.exception.v1') as exceptions
      from days d left join events e using(day) group by d.day)
    select jsonb_build_object('days',jsonb_agg(to_jsonb(v) order by v.day),'baseline',round(avg(received) filter(where day<today),1),
      'active_days',count(*) filter(where day<today and received>0),
      'alerts',jsonb_build_object(
        'peak',count(*) filter(where day<today and received>0)>=4 and max(received) filter(where day=today)>
          avg(received) filter(where day<today)+greatest(3,2*stddev_pop(received) filter(where day<today)),
        'exceptions',max(exceptions) filter(where day=today)>0,
        'backlog',case when app.module_enabled(p_tenant,'remote_operations') and app.prime_operator(p_tenant) then
          (select count(*) from public.prime_tasks where tenant_id=p_tenant and module_key='remote_operations'
            and state='pending' and created_at<app.now()-interval '15 minutes') end))
    from volumes v);
end $$;

revoke all on function app.prime_staff(uuid,text),app.prime_operator(uuid),app.prime_revoke_operator(),
  app.prime_camera_changed() from public,anon,authenticated;
revoke all on function public.prime_operator_set(uuid,uuid,boolean),public.prime_board(uuid,text),
  public.prime_task(uuid,text,text,uuid,text,boolean),public.prime_call(uuid,text,uuid,text),
  public.prime_cameras(uuid,uuid),public.prime_analytics(uuid) from public,anon,authenticated;
grant execute on function public.prime_operator_set(uuid,uuid,boolean),public.prime_board(uuid,text),
  public.prime_task(uuid,text,text,uuid,text,boolean),public.prime_call(uuid,text,uuid,text),
  public.prime_cameras(uuid,uuid),public.prime_analytics(uuid) to authenticated;

create function app.prime_command_guard() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    perform app.prime_staff(new.tenant_id,'access_control');
    perform app.require(new.simulated and exists(select from public.gateway_devices d join public.gateways g on g.id=d.gateway_id
      where d.id=new.device_id and d.tenant_id=new.tenant_id and d.gateway_id=new.gateway_id and d.device_type='access_point'
        and d.driver='simulator' and d.homologation_status='simulated' and d.state='online'
        and g.last_seen_at>now()-interval '2 minutes' and g.status='online'),'Apenas simulador online.');
  elsif new.status='sent' and not app.module_enabled(new.tenant_id,'access_control') then
    return null;
  end if;
  return new;
end $$;
revoke all on function app.prime_command_guard() from public,anon,authenticated;
create trigger prime_guard_command before insert or update of status on public.access_commands
  for each row execute function app.prime_command_guard();

create function app.prime_suspend() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if not new.enabled then
    if new.module_key='intercom' then
      update public.prime_calls set state='ended',offer=null,answer=null,expires_at=now()
        where tenant_id=new.tenant_id and state in ('ringing','answered');
    elsif new.module_key='access_control' then
      update public.prime_tasks set state='revoked',changed_at=now() where tenant_id=new.tenant_id
        and module_key='access_control' and state in ('pending','accepted') and expires_at>app.now();
      update public.access_commands set status='expired' where tenant_id=new.tenant_id and status in ('requested','sent');
    elsif new.module_key='remote_operations' then
      delete from public.prime_operators where tenant_id=new.tenant_id;
      update public.prime_tasks set state='pending',handler=null,changed_at=now()
        where tenant_id=new.tenant_id and module_key='remote_operations' and state='accepted';
    end if;
  end if;
  return new;
end $$;
revoke all on function app.prime_suspend() from public,anon,authenticated;
create trigger prime_suspend_module after insert or update on public.tenant_module_entitlements
  for each row execute function app.prime_suspend();

create function public.prime_desks() returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('slug',t.slug,'name',t.name,'waiting',
    (select count(*) from public.prime_tasks r where r.tenant_id=t.id and r.module_key='remote_operations' and r.state='pending'))
    order by t.name),'[]'::jsonb)
  from public.tenants t where t.id in (select tenant_id from public.tenant_memberships
    where user_id=auth.uid() and role in ('admin','porteiro') and status='active')
    and app.is_staff(t.id) and app.can_operate(t.id) and app.module_enabled(t.id,'remote_operations') and app.prime_operator(t.id)
$$;
revoke all on function public.prime_desks() from public,anon,authenticated;
grant execute on function public.prime_desks() to authenticated;

-- Campainha leve. Não retorna nomes nem descrições SDP.
create function public.prime_ringing(p_tenant uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select app.module_enabled(p_tenant,'intercom') and app.can_operate(p_tenant) and exists (
    select from public.prime_calls c where c.tenant_id=p_tenant and c.state='ringing' and c.expires_at>app.now()
      and c.caller<>auth.uid() and ((c.from_staff and app.is_unit_member(p_tenant,c.unit_id))
        or (not c.from_staff and app.is_staff(p_tenant))))
$$;
revoke all on function public.prime_ringing(uuid) from public,anon;
grant execute on function public.prime_ringing(uuid) to authenticated;

-- Homologação manual, nunca concedida pelo heartbeat nem pelo condomínio.
-- Exige o mesmo modelo e firmware do relatório de bancada/campo e uma referência de evidência.
create function public.platform_prime_camera_review(p_tenant uuid,p_device uuid,p_model text,p_firmware text,p_state text,p_evidence text)
returns void language plpgsql security definer set search_path='' as $$
declare d public.gateway_devices;
begin
  perform app.platform_require('modules_manage');
  perform app.require(p_state in ('tested_lab','tested_field','candidate','unsupported')
    and length(btrim(p_evidence)) between 8 and 160,'Informe uma referência de evidência sem dados pessoais.');
  select * into d from public.gateway_devices where id=p_device and tenant_id=p_tenant and device_type in ('camera','nvr')
    and driver in ('onvif','rtsp') for update;
  perform app.require(found and d.model=p_model and d.firmware=p_firmware
    and length(btrim(p_model))>0 and length(btrim(p_firmware))>0,'Confira a fonte, o modelo e a versão do firmware.');
  if p_state in ('tested_field','tested_lab') then
    perform app.require_module(p_tenant,'cctv');
    perform app.require_module(p_tenant,'concierge');
    perform app.require('stream'=any(d.capabilities) and d.state='online' and d.updated_at>now()-interval '2 minutes'
      and exists(select from public.gateways g where g.id=d.gateway_id and g.tenant_id=p_tenant and g.status='online'
        and g.kind='linux' and g.last_seen_at>now()-interval '2 minutes'),'Fonte sem telemetria válida.');
    perform app.require(p_state<>'tested_field' or d.homologation_status='tested_lab','Confirme primeiro os testes de bancada.');
  end if;
  update public.gateway_devices set homologation_status=p_state where id=d.id;
  perform app.audit(p_tenant,'prime.camera_review','gateway_device',d.id::text,
    jsonb_build_object('previous',d.homologation_status,'current',p_state,'model',p_model,'firmware',p_firmware,'evidence',btrim(p_evidence)));
end $$;
revoke all on function public.platform_prime_camera_review(uuid,uuid,text,text,text,text) from public,anon;
grant execute on function public.platform_prime_camera_review(uuid,uuid,text,text,text,text) to authenticated;

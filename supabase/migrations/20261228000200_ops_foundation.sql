-- =============================================================================
-- Entrega 51 · fundação: setores e guaritas (PP-03/31/33), ocupantes e delegação (PP-04), importação reversível (PP-02),
-- entrada em operação (PP-06) e credencial derivada (transversal). Aditiva; sem linha nova, tudo segue como antes.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Setores, postos, vínculos e rotas. IDs de unidade não mudam; texto de rótulo nunca vira permissão.
-- -----------------------------------------------------------------------------
create table public.sectors (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 60),
  kind text not null check (kind in ('torre', 'rua', 'quadra', 'conjunto', 'doca', 'area', 'comercial', 'residencial', 'servico', 'comum')),
  parent_id uuid,
  shared boolean not null default false,            -- área comum: qualquer visita autorizada pode circular
  responsible uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, parent_id) references public.sectors (tenant_id, id) on delete set null (parent_id)
);
create unique index sectors_name_uq on public.sectors (tenant_id, kind, app.norm_text(name)) where active;
create table public.guard_posts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (length(btrim(name)) between 2 and 60),
  kind text not null default 'guarita' check (kind in ('guarita', 'recepcao', 'doca', 'totem', 'remota')),
  concierge_location_id uuid,
  phone text check (phone is null or phone ~ '^\+?\d{8,15}$'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, concierge_location_id) references public.concierge_locations (tenant_id, id) on delete set null (concierge_location_id)
);
create unique index guard_posts_name_uq on public.guard_posts (tenant_id, app.norm_text(name)) where active;
create table public.unit_sites (
  tenant_id uuid not null, unit_id uuid not null, sector_id uuid not null,
  situation text not null default 'ocupada' check (situation in ('ocupada', 'vaga', 'obra')),
  primary key (unit_id),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade,
  foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete cascade
);
create index unit_sites_sector_idx on public.unit_sites (tenant_id, sector_id);
create table public.sector_posts (
  tenant_id uuid not null, sector_id uuid not null, post_id uuid not null, position int not null default 1 check (position between 1 and 20),
  primary key (sector_id, post_id),
  foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete cascade,
  foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete cascade
);
create table public.sector_routes (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null,
  post_id uuid not null, sector_id uuid not null,
  allow boolean not null, reason text not null check (length(btrim(reason)) between 4 and 200),
  weekdays smallint[], time_from time, time_until time, valid_until timestamptz, active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
  check ((time_from is null) = (time_until is null)),
  foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete cascade,
  foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete cascade
);
create index sector_routes_idx on public.sector_routes (tenant_id, sector_id, post_id) where active;
-- Posto em que a pessoa da equipe está agora. Vale para todas as telas, inclusive as que já existiam.
create table public.staff_posts (tenant_id uuid not null, user_id uuid not null references auth.users(id) on delete cascade, post_id uuid not null, at timestamptz not null default now(), primary key (tenant_id, user_id), foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete cascade);

-- Trajeto posto -> setor. Sem setores configurados não há restrição (comportamento de sempre). Com setores: nega por padrão.
-- O motivo nunca cita morador nem lista de unidades. Não comanda porta, elevador ou saída de emergência.
create function app.route_check(p_tenant uuid, p_post uuid, p_sector uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.sectors; r public.sector_routes; v_local timestamp := app.tenant_local(p_tenant);
begin
  if p_sector is null or not app.module_enabled(p_tenant, 'sites') then return '{"ok":true}'; end if;
  select * into s from public.sectors where tenant_id = p_tenant and id = p_sector;
  if p_post is null then       -- sem saber por onde a pessoa entra não há trajeto autorizado; só passa em área comum ou se ainda não há postos
    if s.shared or not exists (select 1 from public.guard_posts where tenant_id = p_tenant and active) then return '{"ok":true}'; end if;
    return '{"ok":false,"reason":"Escolha o posto de entrada: este setor só é atendido por postos definidos."}';
  end if;
  select * into r from public.sector_routes where tenant_id = p_tenant and sector_id = p_sector and post_id = p_post and active
     and (valid_until is null or valid_until > app.now()) and app.ops_window_ok(weekdays, time_from, time_until, v_local)
   order by allow, created_at desc limit 1;      -- negativa vigente vence
  if found then return jsonb_build_object('ok', r.allow, 'reason', case when r.allow then 'Exceção vigente: ' || r.reason else 'Trajeto bloqueado: ' || r.reason end); end if;
  if s.shared or exists (select 1 from public.sector_posts where sector_id = p_sector and post_id = p_post) then return '{"ok":true}'; end if;
  return jsonb_build_object('ok', false, 'reason', 'Este posto não atende o setor ' || s.name || '. Encaminhe para: ' ||
    coalesce((select string_agg(g.name, ', ' order by sp.position) from public.sector_posts sp join public.guard_posts g on g.id = sp.post_id and g.active where sp.sector_id = p_sector), 'administração') || '.');
end $$;

insert into app.ops_areas values ('sites', 'sites', 'staff', '{}');
create function app.sites_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare u uuid := app.ops_id(p_args, 'unit_id'); s public.sectors;
begin
  if app.ops_yes(p_args, 'mine') then return jsonb_build_object('my_post', app.ops_current_post(p_tenant), 'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.guard_posts where tenant_id = p_tenant and active)); end if;
  if u is not null then       -- destino de uma unidade: setor, responsável e postos na ordem certa
    select x.* into s from public.sectors x join public.unit_sites l on l.sector_id = x.id where l.tenant_id = p_tenant and l.unit_id = u;
    return jsonb_build_object('unit', app.unit_name(p_tenant, u), 'sector_id', s.id, 'sector', s.name, 'kind', s.kind, 'responsible', app.who(s.responsible),
      'situation', (select situation from public.unit_sites where unit_id = u and tenant_id = p_tenant),
      'route', app.route_check(p_tenant, app.ops_id(p_args, 'post_id'), s.id),
      'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'phone', g.phone) order by sp.position), '[]'::jsonb) from public.sector_posts sp join public.guard_posts g on g.id = sp.post_id and g.active where sp.sector_id = s.id));
  end if;
  return jsonb_build_object('can_manage', app.has_perm(p_tenant, 'settings'), 'team', app.ops_team(p_tenant), 'units', app.ops_units(p_tenant, false),
    'sectors', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'kind', x.kind, 'parent_id', x.parent_id, 'shared', x.shared, 'responsible', app.who(x.responsible), 'responsible_id', x.responsible,
        'units', (select count(*) from public.unit_sites l where l.sector_id = x.id), 'vacant', (select count(*) from public.unit_sites l where l.sector_id = x.id and l.situation = 'vaga'),
        'works', (select count(*) from public.unit_sites l where l.sector_id = x.id and l.situation = 'obra'),
        'posts', (select coalesce(jsonb_agg(g.name order by sp.position), '[]'::jsonb) from public.sector_posts sp join public.guard_posts g on g.id = sp.post_id where sp.sector_id = x.id)) order by x.kind, x.name), '[]'::jsonb)
      from public.sectors x where x.tenant_id = p_tenant and x.active),
    'posts', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'kind', g.kind, 'phone', g.phone) order by g.name), '[]'::jsonb) from public.guard_posts g where g.tenant_id = p_tenant and g.active),
    'routes', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'post', g.name, 'sector', x.name, 'allow', r.allow, 'reason', r.reason, 'window', app.ops_window_text(r.weekdays, r.time_from, r.time_until), 'valid_until', r.valid_until) order by r.created_at desc), '[]'::jsonb)
      from public.sector_routes r join public.guard_posts g on g.id = r.post_id join public.sectors x on x.id = r.sector_id where r.tenant_id = p_tenant and r.active));
end $$;
create function app.sites_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid := coalesce(app.ops_id(d, 'id'), p_id); n int;
begin
  if p_action = 'my_post' then
    if app.ops_id(d, 'post_id') is null then delete from public.staff_posts where tenant_id = p_tenant and user_id = auth.uid(); return jsonb_build_object('id', null, 'state', 'sem posto'); end if;
    if not exists (select 1 from public.guard_posts where tenant_id = p_tenant and id = app.ops_id(d, 'post_id') and active) then perform app.ops_fail('Posto não encontrado.'); end if;
    insert into public.staff_posts values (p_tenant, auth.uid(), app.ops_id(d, 'post_id'), app.now()) on conflict (tenant_id, user_id) do update set post_id = excluded.post_id, at = excluded.at; return jsonb_build_object('id', app.ops_id(d, 'post_id'), 'state', 'definido');
  end if;
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.');
  if p_action = 'sector_save' then
    if app.ops_id(d, 'parent_id') = v then perform app.ops_fail('Um setor não pode conter a si mesmo.'); end if;
    insert into public.sectors as s (id, tenant_id, name, kind, parent_id, shared, responsible)
    values (v, p_tenant, app.ops_s(d, 'name', 1, 60, 'Nome'), app.ops_in(d, 'kind', array['torre','rua','quadra','conjunto','doca','area','comercial','residencial','servico','comum']),
      app.ops_id(d, 'parent_id'), app.ops_yes(d, 'shared'), app.ops_staff_user(p_tenant, d, 'responsible', false))
    on conflict (id) do update set name = excluded.name, kind = excluded.kind, parent_id = excluded.parent_id, shared = excluded.shared, responsible = excluded.responsible
      where s.tenant_id = p_tenant returning id into v;
  elsif p_action = 'post_save' then
    insert into public.guard_posts as g (id, tenant_id, name, kind, concierge_location_id, phone)
    values (v, p_tenant, app.ops_s(d, 'name', 2, 60, 'Nome'), app.ops_in(d, 'kind', array['guarita','recepcao','doca','totem','remota'], 'guarita'), app.ops_id(d, 'concierge_location_id'), app.digits(d->>'phone'))
    on conflict (id) do update set name = excluded.name, kind = excluded.kind, phone = excluded.phone, concierge_location_id = coalesce(excluded.concierge_location_id, g.concierge_location_id) where g.tenant_id = p_tenant returning id into v;
  elsif p_action = 'link_units' then
    insert into public.unit_sites (tenant_id, unit_id, sector_id, situation)
    select p_tenant, u.id, app.ops_id(d, 'sector_id'), app.ops_in(d, 'situation', array['ocupada','vaga','obra'], 'ocupada') from public.units u where u.tenant_id = p_tenant and u.id = any (app.ops_ids(d, 'units', 5000))
    on conflict (unit_id) do update set sector_id = excluded.sector_id, situation = excluded.situation;
    get diagnostics n = row_count;
    return jsonb_build_object('id', app.ops_id(d, 'sector_id'), 'linked', n);
  elsif p_action = 'link_post' then
    insert into public.sector_posts values (p_tenant, app.ops_id(d, 'sector_id'), app.ops_id(d, 'post_id'), app.ops_n(d, 'position', 1, 20, 1)::int)
    on conflict (sector_id, post_id) do update set position = excluded.position; v := app.ops_id(d, 'sector_id');
  elsif p_action = 'unlink_post' then
    delete from public.sector_posts where tenant_id = p_tenant and sector_id = app.ops_id(d, 'sector_id') and post_id = app.ops_id(d, 'post_id'); v := app.ops_id(d, 'sector_id');
  elsif p_action = 'route_save' then
    insert into public.sector_routes (id, tenant_id, post_id, sector_id, allow, reason, weekdays, time_from, time_until, valid_until, created_by)
    values (p_id, p_tenant, app.ops_id(d, 'post_id'), app.ops_id(d, 'sector_id'), app.ops_yes(d, 'allow'), app.ops_s(d, 'reason', 4, 200, 'Motivo'), app.ops_days(d, 'weekdays'),
      app.ops_hour(d, 'time_from'), app.ops_hour(d, 'time_until'), app.ops_t(d, 'valid_until'), auth.uid()) returning id into v;
  elsif p_action = 'archive' then
    if d->>'type' = 'sector' then update public.sectors set active = false where tenant_id = p_tenant and id = v;
    elsif d->>'type' = 'post' then update public.guard_posts set active = false where tenant_id = p_tenant and id = v;
    else update public.sector_routes set active = false where tenant_id = p_tenant and id = v; end if;
    if not found then v := null; end if;
  else return null; end if;
  if v is null then perform app.ops_fail('Registro não encontrado neste condomínio.'); end if;
  return jsonb_build_object('id', v);
end $$;

-- -----------------------------------------------------------------------------
-- Visitas: guarita de entrada e de saída, setor e origem da autorização
-- -----------------------------------------------------------------------------
alter table public.visitor_visits add column if not exists post_in uuid;
alter table public.visitor_visits add column if not exists post_out uuid;
alter table public.visitor_visits add column if not exists grant_type text check (grant_type is null or length(grant_type) <= 30);
alter table public.visitor_visits add column if not exists grant_id uuid;
do $$ begin
  alter table public.visitor_visits add constraint visitor_visits_post_in_fk foreign key (tenant_id, post_in) references public.guard_posts (tenant_id, id) on delete set null (post_in);
  alter table public.visitor_visits add constraint visitor_visits_post_out_fk foreign key (tenant_id, post_out) references public.guard_posts (tenant_id, id) on delete set null (post_out);
exception when duplicate_object then null; end $$;

create function app.ops_current_post(p_tenant uuid) returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v uuid := nullif(current_setting('app.ops_post', true), '')::uuid;
begin
  if v is not null and exists (select 1 from public.guard_posts where tenant_id = p_tenant and id = v and active) then return v; end if;
  if not app.module_enabled(p_tenant, 'sites') then return null; end if;
  select p.post_id into v from public.staff_posts p join public.guard_posts g on g.id = p.post_id and g.active where p.tenant_id = p_tenant and p.user_id = auth.uid() and p.at > app.now() - interval '16 hours';
  if v is null then select min(id::text)::uuid into v from public.guard_posts where tenant_id = p_tenant and active having count(*) = 1; end if;       -- um posto só: não há o que escolher
  return v;
exception when others then return null; end $$;
-- Vale também para o caminho antigo (visitor_entry direto): o trajeto é conferido no banco, não na tela.
create function app.visit_route_guard() returns trigger language plpgsql security definer set search_path = '' as $$
declare r jsonb; dest uuid;
begin
  new.post_in := coalesce(new.post_in, app.ops_current_post(new.tenant_id));
  if new.denied then return new; end if;
  -- Destino real: o espaço reservado ou o equipamento da ordem de serviço, quando têm setor; senão, o setor da unidade.
  if new.pass_id is not null then
    select coalesce(q.sector_id, a.sector_id) into dest from public.pass_origins o left join public.bookings b on o.origin_type = 'booking' and b.id = o.origin_id left join public.booking_resources q on q.id = b.resource_id
      left join public.work_orders w on o.origin_type = 'work_order' and w.id = o.origin_id left join public.assets a on a.id = w.asset_id where o.pass_id = new.pass_id and o.ended_at is null and coalesce(q.sector_id, a.sector_id) is not null limit 1;
  end if;
  dest := coalesce(dest, (select sector_id from public.unit_sites where tenant_id = new.tenant_id and unit_id = new.unit_id));
  r := app.route_check(new.tenant_id, new.post_in, dest);
  if not (r->>'ok')::boolean then raise exception '%', r->>'reason' using errcode = 'P0001', hint = 'route'; end if;
  return new;
end $$;
create trigger visitor_visits_route before insert on public.visitor_visits for each row execute function app.visit_route_guard();

-- Credencial derivada: revogar a origem invalida só o que não tiver outra origem ativa.
create table public.pass_origins (
  tenant_id uuid not null, pass_id uuid not null, origin_type text not null check (origin_type ~ '^[a-z_]{3,30}$'), origin_id uuid not null,
  ended_at timestamptz, created_at timestamptz not null default now(),
  primary key (pass_id, origin_type, origin_id),
  foreign key (tenant_id, pass_id) references public.visitor_passes (tenant_id, id) on delete cascade
);
create index pass_origins_origin_idx on public.pass_origins (tenant_id, origin_type, origin_id) where ended_at is null;
create function app.grant_pass(p_tenant uuid, p_unit uuid, p_name text, p_kind text, p_from timestamptz, p_until timestamptz, p_uses int, p_type text, p_origin uuid,
  p_days smallint[] default null, p_tf time default null, p_tu time default null, p_plate text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_tok text := app.random_token(); v uuid; v_until timestamptz := least(p_until, p_from + interval '30 days'); pl text := app.norm_plate(p_plate);
begin
  if not app.valid_plate(pl) then raise exception 'Placa inválida.' using errcode = '22023'; end if;
  insert into public.visitor_passes (tenant_id, unit_id, visitor_name, kind, valid_from, valid_until, max_uses, token_hash, created_by, allowed_weekdays, time_from, time_until, vehicle_plate)
  values (p_tenant, p_unit, regexp_replace(btrim(p_name), '\s+', ' ', 'g'), p_kind, p_from, v_until, p_uses, app.sha256_hex(v_tok), auth.uid(), p_days, p_tf, p_tu, pl) returning id into v;
  insert into public.pass_origins (tenant_id, pass_id, origin_type, origin_id) values (p_tenant, v, p_type, p_origin);
  return jsonb_build_object('pass_id', v, 'name', p_name, 'qr', 'PV1.' || v_tok, 'valid_until', v_until);
end $$;
create function app.end_origin(p_tenant uuid, p_type text, p_origin uuid) returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.pass_origins set ended_at = app.now() where tenant_id = p_tenant and origin_type = p_type and origin_id = p_origin and ended_at is null;
  update public.visitor_passes p set status = 'revoked', revoked_at = now() where p.tenant_id = p_tenant and p.status = 'active'
     and exists (select 1 from public.pass_origins o where o.pass_id = p.id and o.origin_type = p_type and o.origin_id = p_origin)
     and not exists (select 1 from public.pass_origins o where o.pass_id = p.id and o.ended_at is null);
  get diagnostics n = row_count;
  return n;
end $$;

-- -----------------------------------------------------------------------------
-- PP-04: ocupantes com vigência, troca de responsável e delegação
-- -----------------------------------------------------------------------------
create table public.unit_occupancies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null, unit_id uuid not null, user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('proprietario', 'inquilino', 'dependente', 'funcionario', 'procurador', 'cuidador')),
  responsible boolean not null default false,
  starts_at timestamptz not null, ends_at timestamptz,
  status text not null default 'active' check (status in ('active', 'ended')),
  ended_at timestamptz, ended_by uuid references auth.users(id) on delete set null, end_reason text check (length(end_reason) <= 300),
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade, unique (tenant_id, id)
);
create unique index unit_occupancies_person_uq on public.unit_occupancies (unit_id, user_id) where status = 'active';
create unique index unit_occupancies_responsible_uq on public.unit_occupancies (unit_id) where status = 'active' and responsible;
create index unit_occupancies_end_idx on public.unit_occupancies (ends_at) where status = 'active' and ends_at is not null;
create table public.unit_turnovers (tenant_id uuid not null, unit_id uuid not null, at timestamptz not null, by_user uuid references auth.users(id) on delete set null,
  primary key (unit_id, at), foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade);
create table public.unit_delegations (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null,
  from_user uuid not null references auth.users(id) on delete cascade, to_user uuid not null references auth.users(id) on delete cascade,
  scopes text[] not null check (cardinality(scopes) between 1 and 6 and scopes <@ array['visitas', 'encomendas', 'reservas', 'chamados', 'documentos', 'financeiro']),
  starts_at timestamptz not null, ends_at timestamptz not null, revoked_at timestamptz, created_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at <= starts_at + interval '366 days' and from_user <> to_user),
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create index unit_delegations_to_idx on public.unit_delegations (tenant_id, to_user) where revoked_at is null;

-- Quem delegou este escopo à pessoa da sessão. O direito exercido é sempre o de quem delegou, nunca maior.
create function app.delegators(p_tenant uuid, p_unit uuid, p_scope text) returns setof uuid language sql stable security definer set search_path = '' as $$
  select g.from_user from public.unit_delegations g join public.unit_memberships m on m.tenant_id = g.tenant_id and m.unit_id = g.unit_id and m.user_id = g.from_user and m.status = 'active'
   where app.module_enabled(p_tenant, 'occupancy') and app.is_member(p_tenant) and g.tenant_id = p_tenant and g.unit_id = p_unit and g.to_user = auth.uid() and (p_scope is null or p_scope = any (g.scopes)) and g.revoked_at is null and g.starts_at <= app.now() and g.ends_at > app.now()
$$;
create function app.delegated(p_tenant uuid, p_unit uuid, p_scope text) returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from app.delegators(p_tenant, p_unit, p_scope)) $$;
-- Pessoa da unidade ou delegado no escopo. Usada só pelas áreas novas.
create function app.acts_for(p_tenant uuid, p_unit uuid, p_scope text) returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_unit_member(p_tenant, p_unit) or app.delegated(p_tenant, p_unit, p_scope)
$$;
-- Histórico anterior à troca de ocupante fica fora da visão de quem chegou depois. Sem troca registrada: tudo como hoje. Pausar o módulo não reabre o histórico alheio.
create function app.resident_sees_as(p_tenant uuid, p_unit uuid, p_at timestamptz, p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.unit_turnovers t where t.tenant_id = p_tenant and t.unit_id = p_unit and t.at > p_at
      and t.at <= coalesce((select o.starts_at from public.unit_occupancies o where o.unit_id = p_unit and o.user_id = p_user and o.status = 'active'),
                           (select m.created_at from public.unit_memberships m where m.unit_id = p_unit and m.user_id = p_user and m.status = 'active')))
$$;
create function app.resident_sees(p_tenant uuid, p_unit uuid, p_at timestamptz) returns boolean language sql stable security definer set search_path = '' as $$
  select case when not exists (select 1 from public.unit_turnovers t where t.tenant_id = p_tenant and t.unit_id = p_unit and t.at > p_at) then true
    when exists (select 1 from public.unit_memberships m where m.unit_id = p_unit and m.user_id = auth.uid() and m.status = 'active') then app.resident_sees_as(p_tenant, p_unit, p_at, auth.uid())
    else coalesce((select bool_or(app.resident_sees_as(p_tenant, p_unit, p_at, u)) from app.delegators(p_tenant, p_unit, null) u), false) end
$$;
create function app.end_occupancy(p_tenant uuid, p_unit uuid, p_user uuid, p_reason text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.unit_occupancies; n int; g int; s int; k int := 0; c record; last boolean;
begin
  update public.unit_occupancies set status = 'ended', ended_at = app.now(), ended_by = auth.uid(), end_reason = left(p_reason, 300)
   where tenant_id = p_tenant and unit_id = p_unit and user_id = p_user and status = 'active' returning * into o;
  update public.unit_memberships set status = 'revoked' where tenant_id = p_tenant and unit_id = p_unit and user_id = p_user and status = 'active';
  if not found and o.id is null then perform app.ops_fail('Vínculo não encontrado nesta unidade.'); end if;
  update public.resident_contacts set active = false where tenant_id = p_tenant and unit_id = p_unit and user_id = p_user;
  update public.visitor_passes set status = 'revoked', revoked_at = now() where tenant_id = p_tenant and unit_id = p_unit and created_by = p_user and status = 'active';
  get diagnostics n = row_count;
  update public.service_grants set state = 'revogada', revoked_at = app.now() where tenant_id = p_tenant and unit_id = p_unit and created_by = p_user and state = 'ativa'; get diagnostics s = row_count;
  for c in update public.stays set state = 'cancelada', note = 'Vínculo do anfitrião encerrado' where tenant_id = p_tenant and unit_id = p_unit and host = p_user and state in ('pendente', 'aprovada') and ends_at > app.now() returning id loop n := n + app.end_origin(p_tenant, 'stay', c.id); end loop;
  for c in select b from public.bookings b where b.tenant_id = p_tenant and b.unit_id = p_unit and b.requested_by = p_user and b.parent_id is null and b.state in ('pendente', 'confirmada', 'fila') and b.starts_at > app.now() loop n := n + app.booking_close(c.b, 'cancelada', 'Vínculo encerrado'); end loop;
  update public.unit_delegations set revoked_at = app.now() where tenant_id = p_tenant and unit_id = p_unit and (from_user = p_user or to_user = p_user) and revoked_at is null;
  get diagnostics g = row_count;
  update public.notification_jobs j set status = 'disabled', last_error = 'Vínculo encerrado' where j.tenant_id = p_tenant and j.status in ('queued', 'hold') and j.recipient = p_user::text
     and j.payload ? 'package_id' and exists (select 1 from public.packages p where p.id::text = j.payload->>'package_id' and p.unit_id = p_unit);
  -- Sem outra unidade nem outro papel aqui: a conta deixa de ser moradora deste condomínio (outros condomínios não mudam).
  if not exists (select 1 from public.unit_memberships where tenant_id = p_tenant and user_id = p_user and status = 'active') then
    update public.tenant_memberships set status = 'revoked', updated_at = now() where tenant_id = p_tenant and user_id = p_user and role = 'morador' and status = 'active';
    delete from public.push_subscriptions s where s.tenant_id = p_tenant and s.user_id = p_user and not exists (select 1 from public.tenant_memberships m where m.tenant_id = p_tenant and m.user_id = p_user and m.status = 'active');
  end if;
  last := not exists (select 1 from public.unit_memberships where unit_id = p_unit and status = 'active');
  if o.responsible or last then insert into public.unit_turnovers values (p_tenant, p_unit, app.now(), auth.uid()) on conflict do nothing; end if;
  -- TAG e cartão são da unidade, não da pessoa: unidade vazia perde todos; com gente morando, uma pessoa confere quais ficam.
  if last then
    for c in update public.access_credentials set state = 'revogada', state_reason = 'Unidade desocupada', version = version + 1, changed_at = app.now() where tenant_id = p_tenant and unit_id = p_unit and state <> 'revogada' returning id, version loop
      k := k + 1; perform app.emit_event(p_tenant, 'credential.revoked.v1', 'grant', c.id, jsonb_build_object('credential_id', c.id, 'version', c.version), 'credential.revoked.v1:' || c.id || ':' || c.version); end loop;
  elsif exists (select 1 from public.access_credentials where tenant_id = p_tenant and unit_id = p_unit and state = 'ativa') then
    perform app.ops_task(p_tenant, 'Conferir credenciais da unidade', 'Uma pessoa deixou a unidade e ainda há TAG ou cartão ativo. Recolha ou revogue o que era dela.', 'occupancy', p_unit, 'credenciais:' || p_unit || ':' || p_user, 'urgente', interval '1 day');
  end if;
  return jsonb_build_object('id', coalesce(o.id, p_unit), 'state', 'ended', 'passes_revoked', n, 'delegations_revoked', g, 'providers_revoked', s, 'credentials_revoked', k);
end $$;

insert into app.ops_areas values ('occupancy', 'occupancy', 'member', array['end', 'revoke_delegation']);
create function app.occupancy_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_manage boolean := app.has_perm(p_tenant, 'approve'); mine uuid[] := app.resident_units(p_tenant);
begin
  perform app.require(v_manage or app.has_role(p_tenant, array['morador']), 'Somente quem aprova cadastros vê os ocupantes.');
  return jsonb_build_object('can_manage', v_manage, 'units', app.ops_units(p_tenant, not v_manage),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('unit_id', m.unit_id, 'unit', app.unit_name(p_tenant, m.unit_id), 'user_id', m.user_id, 'name', coalesce(app.who(m.user_id), 'Morador'), 'me', m.user_id = auth.uid(),
        'occupancy_id', o.id, 'role', o.role, 'responsible', coalesce(o.responsible, false), 'starts_at', o.starts_at, 'ends_at', o.ends_at) order by app.unit_name(p_tenant, m.unit_id), o.responsible desc nulls last), '[]'::jsonb)
      from public.unit_memberships m left join public.unit_occupancies o on o.unit_id = m.unit_id and o.user_id = m.user_id and o.status = 'active'
      where m.tenant_id = p_tenant and m.status = 'active' and (v_manage or m.unit_id = any (mine))),
    'delegations', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'unit', app.unit_name(p_tenant, g.unit_id), 'from', app.who(g.from_user), 'to', app.who(g.to_user), 'scopes', g.scopes, 'ends_at', g.ends_at,
        'state', case when g.revoked_at is not null then 'revogada' when g.ends_at <= app.now() then 'vencida' when g.starts_at > app.now() then 'futura' else 'vigente' end, 'mine', g.from_user = auth.uid()) order by g.created_at desc), '[]'::jsonb)
      from (select * from public.unit_delegations where tenant_id = p_tenant and (v_manage or from_user = auth.uid() or to_user = auth.uid()) order by created_at desc limit 100) g));
end $$;
create function app.occupancy_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_manage boolean := app.has_perm(p_tenant, 'approve'); u uuid; who uuid := app.ops_id(d, 'user_id'); v uuid; v_from timestamptz := coalesce(app.ops_t(d, 'starts_at'), app.now()); arr text[];
begin
  if p_action in ('assign', 'end') then
    perform app.require(v_manage, 'Somente quem aprova cadastros altera ocupantes.');
    u := app.ops_unit(p_tenant, d, 'unit_id');
    if p_action = 'end' then perform app.mdm_require_recent_auth(); return app.end_occupancy(p_tenant, u, who, app.ops_s(d, 'reason', 4, 300, 'Motivo')); end if;
    if not exists (select 1 from public.unit_memberships where tenant_id = p_tenant and unit_id = u and user_id = who and status = 'active') then perform app.ops_fail('A pessoa precisa ter cadastro aprovado nesta unidade.'); end if;
    if app.ops_yes(d, 'responsible') then update public.unit_occupancies set responsible = false where unit_id = u and status = 'active' and responsible and user_id <> who; end if;
    insert into public.unit_occupancies as o (id, tenant_id, unit_id, user_id, role, responsible, starts_at, ends_at, created_by)
    values (p_id, p_tenant, u, who, app.ops_in(d, 'role', array['proprietario','inquilino','dependente','funcionario','procurador','cuidador']), app.ops_yes(d, 'responsible'), v_from, app.ops_t(d, 'ends_at'), auth.uid())
    on conflict (unit_id, user_id) where status = 'active' do update set role = excluded.role, responsible = excluded.responsible, starts_at = excluded.starts_at, ends_at = excluded.ends_at returning id into v;
    return jsonb_build_object('id', v, 'state', 'active');
  elsif p_action = 'delegate' then
    u := app.ops_unit(p_tenant, d, 'unit_id');
    perform app.require(app.is_unit_member(p_tenant, u), 'Só quem é da unidade delega.');
    select u2.id into who from auth.users u2 join public.tenant_memberships m on m.user_id = u2.id and m.tenant_id = p_tenant and m.status = 'active' where lower(u2.email) = lower(btrim(coalesce(d->>'email', '')));
    if who is null then perform app.ops_fail('A pessoa precisa ter conta ativa neste condomínio com esse e-mail.'); end if;
    select array_agg(distinct x) into arr from jsonb_array_elements_text(case when jsonb_typeof(d->'scopes') = 'array' then d->'scopes' else '[]'::jsonb end) x;
    insert into public.unit_delegations (id, tenant_id, unit_id, from_user, to_user, scopes, starts_at, ends_at) values (p_id, p_tenant, u, auth.uid(), who, arr, v_from, app.ops_t(d, 'ends_at'));
    perform app.ops_notify(p_tenant, who, 'Delegação recebida', 'Você recebeu uma delegação temporária. Confira em Ocupantes.');
    return jsonb_build_object('id', p_id, 'state', 'vigente');
  elsif p_action = 'revoke_delegation' then
    update public.unit_delegations set revoked_at = app.now() where tenant_id = p_tenant and id = app.ops_id(d, 'id') and revoked_at is null and (from_user = auth.uid() or to_user = auth.uid() or v_manage) returning id into v;
    if v is null then perform app.ops_fail('Delegação não encontrada.'); end if;
    return jsonb_build_object('id', v, 'state', 'revogada');
  end if;
  return null;
end $$;
create function app.tick_occupancy() returns int language plpgsql security definer set search_path = '' as $$
declare o record; n int := 0;
begin
  for o in select tenant_id, unit_id, user_id from public.unit_occupancies where status = 'active' and ends_at <= app.now() and app.module_enabled(tenant_id, 'occupancy') limit 200 loop
    perform app.end_occupancy(o.tenant_id, o.unit_id, o.user_id, 'Vigência encerrada'); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_occupancy', 10);

-- Encomendas e visitas do morador: filtro de troca de ocupante nas RPCs e na leitura direta. Edição cirúrgica, com trava de unicidade.
do $$ declare r record; src text; n int; begin
  for r in select * from (values
    ('public.resident_history(uuid,uuid,text,text,date,date,timestamptz,uuid,int)', '(resident_release_at is null or resident_release_at <= app.now()) and unit_id', '(resident_release_at is null or resident_release_at <= app.now()) and app.resident_sees(tenant_id, unit_id, received_at) and unit_id', 1),
    ('public.resident_home(uuid,uuid)', '(resident_release_at is null or resident_release_at <= app.now()) and unit_id', '(resident_release_at is null or resident_release_at <= app.now()) and app.resident_sees(tenant_id, unit_id, received_at) and unit_id', 2),
    ('public.resident_package(uuid,uuid)', 'p.resident_release_at > app.now() or', 'p.resident_release_at > app.now() or not app.resident_sees(p.tenant_id, p.unit_id, p.received_at) or', 1),
    ('app.can_read_package_file_base(text)', 'app.is_unit_member(p.tenant_id,p.unit_id)', 'app.is_unit_member(p.tenant_id,p.unit_id) and app.resident_sees(p.tenant_id,p.unit_id,p.received_at)', 1),
    ('public.visitor_list(uuid,uuid)', '(v_staff or app.is_unit_member(p_tenant, x.unit_id))', '(v_staff or (app.is_unit_member(p_tenant, x.unit_id) and app.resident_sees(p_tenant, x.unit_id, x.created_at)))', 1),
    ('public.visitor_list(uuid,uuid)', '(app.is_unit_member(p_tenant, x.unit_id) and not x.denied)', '(app.is_unit_member(p_tenant, x.unit_id) and not x.denied and app.resident_sees(p_tenant, x.unit_id, x.checked_in_at))', 1)
  ) t(fn, needle, repl, times) loop
    src := pg_get_functiondef(r.fn::regprocedure);
    n := (length(src) - length(replace(src, r.needle, ''))) / length(r.needle);
    if n <> r.times then raise exception 'Definição inesperada em %: %', r.fn, n; end if;
    execute replace(src, r.needle, r.repl);
  end loop;
end $$;
create policy packages_turnover on public.packages as restrictive for select to authenticated using (app.is_staff(tenant_id) or app.resident_sees(tenant_id, unit_id, received_at));
create policy visitor_visits_turnover on public.visitor_visits as restrictive for select to authenticated using (app.is_staff(tenant_id) or app.resident_sees(tenant_id, unit_id, checked_in_at));
create policy visitor_passes_turnover on public.visitor_passes as restrictive for select to authenticated using (app.is_staff(tenant_id) or app.resident_sees(tenant_id, unit_id, created_at));

-- -----------------------------------------------------------------------------
-- PP-02: importação com prévia, relatório por linha, origem e reversão do lote
-- -----------------------------------------------------------------------------
alter table public.resident_import_batches add column if not exists source_name text check (length(source_name) <= 120);
alter table public.resident_import_batches add column if not exists source_hash text check (source_hash is null or source_hash ~ '^[0-9a-f]{64}$');
alter table public.resident_import_batches add column if not exists reverted_at timestamptz;
create table public.resident_import_changes (
  batch_id uuid not null references public.resident_import_batches(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade,
  entry_id uuid not null, before jsonb, after jsonb not null, reverted boolean not null default false, primary key (batch_id, entry_id)
);
-- Texto que uma planilha executaria como fórmula perde o prefixo antes de ser gravado.
create function app.ops_cell(p text) returns text language sql immutable set search_path = '' as $$ select btrim(regexp_replace(coalesce(p, ''), '^[\s=+@\-]+', '')) $$;
create function app.import_lines(p_tenant uuid, p_rows jsonb) returns table (line int, unit_id uuid, name text, phone text, email text, kind text, extra jsonb, entry public.resident_import_entries, result text)
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; i int := 0; seen text[] := '{}'; k text;
begin
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; line := coalesce((r->>'line')::int, i); name := left(regexp_replace(app.ops_cell(r->>'full_name'), '\s+', ' ', 'g'), 120);
    unit_id := case when coalesce(r->>'unit_id', '') ~* '^[0-9a-f-]{36}$' then (r->>'unit_id')::uuid end;
    if unit_id is null and nullif(btrim(coalesce(r->>'unit', '')), '') is not null then     -- bloco + número exatos: 101 do A nunca vira 101 do B; zero à esquerda conta
      select min(u.id::text)::uuid into unit_id from public.units u where u.tenant_id = p_tenant and u.active and app.norm_unit(u.label) = app.norm_unit(r->>'unit')
         and coalesce(app.norm_block(u.block), '') = coalesce(app.norm_block(r->>'block'), '') having count(*) = 1;
    end if;
    begin phone := app.phone_e164(r->>'phone'); exception when others then phone := null; end;
    email := lower(btrim(coalesce(r->>'email', ''))); if email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(email) > 254 then email := null; end if;
    kind := left(nullif(app.ops_cell(r->>'kind'), ''), 30); extra := case when jsonb_typeof(r->'extra') = 'object' and length((r->'extra')::text) <= 1000 then r->'extra' else '{}'::jsonb end; entry := null;
    if length(name) < 2 or app.norm_text(name) is null then result := 'nome_invalido';
    elsif unit_id is null or not exists (select 1 from public.units u where u.tenant_id = p_tenant and u.id = unit_id and u.active) then result := 'unidade_nao_encontrada'; unit_id := null;
    else
      k := unit_id::text || '|' || app.norm_text(name);
      if k = any (seen) then result := 'duplicada_no_arquivo';
      else
        seen := seen || k;
        select e.* into entry from public.resident_import_entries e where e.tenant_id = p_tenant and e.unit_id = import_lines.unit_id and app.norm_text(e.full_name) = app.norm_text(name);
        result := case when entry.id is null then case when app.import_contact_known(p_tenant, coalesce(phone, email)) then 'nova_contato_ja_usado' else 'nova' end
          when entry.status = 'completed' then 'ja_cadastrada'
          when coalesce(phone, entry.phone) is not distinct from entry.phone and coalesce(email, entry.email) is not distinct from entry.email and coalesce(kind, entry.kind) is not distinct from entry.kind then 'igual' else 'atualiza' end;
      end if;
    end if;
    return next;
  end loop;
end $$;
insert into app.ops_areas values ('import', 'setup_guide', 'admin', array['revert']);
create function app.import_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.has_perm(p_tenant, 'approve'), 'Somente quem aprova cadastros importa moradores.');
  return jsonb_build_object('batches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'source', b.source_name, 'at', b.created_at, 'by', app.who(b.created_by), 'reverted_at', b.reverted_at,
      'created', (select count(*) from public.resident_import_changes c where c.batch_id = b.id and c.before is null), 'updated', (select count(*) from public.resident_import_changes c where c.batch_id = b.id and c.before is not null)) order by b.created_at desc), '[]'::jsonb)
    from (select * from public.resident_import_batches where tenant_id = p_tenant order by created_at desc limit 30) b));
end $$;
create function app.import_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare rows jsonb := d->'rows'; rep jsonb; b public.resident_import_batches; l record; c record; e public.resident_import_entries; n_ok int := 0; kept jsonb := '[]'::jsonb;
begin
  perform app.require(app.has_perm(p_tenant, 'approve'), 'Somente quem aprova cadastros importa moradores.');
  if p_action in ('preview', 'commit') then
    if jsonb_typeof(rows) is distinct from 'array' or jsonb_array_length(rows) not between 1 and 5000 then raise exception 'Envie de 1 a 5.000 linhas.' using errcode = '22023'; end if;
    select jsonb_build_object('counts', (select jsonb_object_agg(result, n) from (select result, count(*) n from app.import_lines(p_tenant, rows) group by 1) x),
      'lines', (select jsonb_agg(jsonb_build_object('line', line, 'name', name, 'unit', app.unit_name(p_tenant, unit_id), 'result', result) order by line) from app.import_lines(p_tenant, rows) where result <> 'igual')) into rep;
    if p_action = 'preview' then return rep || jsonb_build_object('id', null, 'same_file', (select max(created_at) from public.resident_import_batches where tenant_id = p_tenant and source_hash = d->>'hash' and reverted_at is null)); end if;
    insert into public.resident_import_batches (id, tenant_id, created_by, stats, source_name, source_hash) values (p_id, p_tenant, auth.uid(), rep->'counts', left(app.ops_cell(d->>'source'), 120), nullif(d->>'hash', '')) returning * into b;
    for l in select * from app.import_lines(p_tenant, rows) where result in ('nova', 'nova_contato_ja_usado', 'atualiza') loop
      if l.entry is null or (l.entry).id is null then
        insert into public.resident_import_entries (tenant_id, batch_id, unit_id, full_name, kind, phone, email, extra) values (p_tenant, b.id, l.unit_id, l.name, l.kind, l.phone, l.email, l.extra) returning * into e;
      else
        update public.resident_import_entries x set phone = coalesce(l.phone, x.phone), email = coalesce(l.email, x.email), kind = coalesce(l.kind, x.kind), batch_id = b.id, updated_at = clock_timestamp(),
          status = case when x.status = 'no_contact' then 'pending' else x.status end where x.id = (l.entry).id returning * into e;
      end if;
      insert into public.resident_import_changes values (b.id, p_tenant, e.id, case when (l.entry).id is not null then to_jsonb(l.entry) end, to_jsonb(e)); n_ok := n_ok + 1;
    end loop;
    return rep || jsonb_build_object('id', b.id, 'changed', n_ok, 'state', 'importado');
  elsif p_action = 'revert' then
    select * into b from public.resident_import_batches where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if b.id is null or b.reverted_at is not null then perform app.ops_fail('Lote não encontrado ou já revertido.'); end if;
    for c in select * from public.resident_import_changes where batch_id = b.id and not reverted loop
      select * into e from public.resident_import_entries where id = c.entry_id for update;
      if not found then continue; end if;
      if e.updated_at::text <> (c.after->>'updated_at')::timestamptz::text or e.status is distinct from c.after->>'status' or e.request_id is not null then
        kept := kept || jsonb_build_object('name', e.full_name, 'unit', app.unit_name(p_tenant, e.unit_id), 'why', case when e.status in ('completed', 'invited') then 'convite enviado ou cadastro concluído' else 'alterado depois da importação' end);
        continue;
      end if;
      if c.before is null then delete from public.resident_import_entries where id = e.id;
      else update public.resident_import_entries set phone = c.before->>'phone', email = c.before->>'email', kind = c.before->>'kind', status = c.before->>'status', batch_id = (c.before->>'batch_id')::uuid, updated_at = (c.before->>'updated_at')::timestamptz where id = e.id; end if;
      update public.resident_import_changes set reverted = true where batch_id = b.id and entry_id = c.entry_id; n_ok := n_ok + 1;
    end loop;
    if jsonb_array_length(kept) = 0 then update public.resident_import_batches set reverted_at = app.now() where id = b.id; end if;
    return jsonb_build_object('id', b.id, 'state', case when jsonb_array_length(kept) = 0 then 'revertido' else 'parcial' end, 'reverted', n_ok, 'kept', kept);
  end if;
  return null;
end $$;

select app.ops_seal('sectors', 'guard_posts', 'unit_sites', 'sector_posts', 'sector_routes', 'staff_posts', 'pass_origins', 'unit_occupancies', 'unit_turnovers', 'unit_delegations', 'resident_import_changes');
revoke all on function app.delegators(uuid, uuid, text), app.resident_sees_as(uuid, uuid, timestamptz, uuid), app.route_check(uuid, uuid, uuid), app.visit_route_guard(), app.grant_pass(uuid, uuid, text, text, timestamptz, timestamptz, int, text, uuid, smallint[], time, time, text), app.end_origin(uuid, text, uuid),
  app.delegated(uuid, uuid, text), app.acts_for(uuid, uuid, text), app.resident_sees(uuid, uuid, timestamptz), app.end_occupancy(uuid, uuid, uuid, text), app.import_lines(uuid, jsonb) from public, anon, authenticated;
grant execute on function app.resident_sees(uuid, uuid, timestamptz) to authenticated;   -- usada nas policies de leitura

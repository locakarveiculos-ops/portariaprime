-- =============================================================================
-- Entrega 51 · empresas, recepção e crachás (PP-32) e temporada (PP-34). Credencial sempre derivada: encerrar a origem revoga.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- PP-32: empresa ocupante, pessoas, salas compartilhadas por horário e crachás
-- -----------------------------------------------------------------------------
create table public.companies (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 100), hours text check (length(hours) <= 120),
  state text not null default 'ativa' check (state in ('ativa', 'encerrada')), ended_at timestamptz, end_reason text check (length(end_reason) <= 300), created_at timestamptz not null default now(), unique (tenant_id, id)
);
create unique index companies_name_uq on public.companies (tenant_id, app.norm_text(name)) where state = 'ativa';
create table public.company_rooms (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, company_id uuid not null, unit_id uuid not null, weekdays smallint[], time_from time, time_until time, active boolean not null default true,
  check ((time_from is null) = (time_until is null) and (time_from is null or time_from < time_until)),
  foreign key (tenant_id, company_id) references public.companies (tenant_id, id) on delete cascade, foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create index company_rooms_unit_idx on public.company_rooms (unit_id) where active;
create table public.company_people (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, company_id uuid not null, user_id uuid references auth.users(id) on delete set null, name text not null check (length(btrim(name)) between 2 and 120),
  role text not null check (role in ('responsavel', 'recepcao', 'funcionario', 'representante')), active boolean not null default true, reviewed_at timestamptz not null default now(), ended_at timestamptz, created_at timestamptz not null default now(),
  foreign key (tenant_id, company_id) references public.companies (tenant_id, id) on delete cascade
);
create unique index company_people_user_uq on public.company_people (company_id, user_id) where active and user_id is not null;
create index company_people_member_idx on public.company_people (tenant_id, user_id) where active;
create table public.badges (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, company_id uuid not null, code text not null unique, holder text not null check (length(btrim(holder)) between 2 and 120), kind text not null check (kind in ('visitante', 'temporario', 'funcionario')),
  visit_id uuid, issued_at timestamptz not null default now(), issued_by uuid references auth.users(id) on delete set null, valid_until timestamptz not null, state text not null default 'ativo' check (state in ('ativo', 'devolvido', 'perdido', 'revogado')), closed_at timestamptz,
  check (valid_until > issued_at and valid_until <= issued_at + interval '90 days'), foreign key (tenant_id, company_id) references public.companies (tenant_id, id) on delete cascade
);
create index badges_company_idx on public.badges (tenant_id, company_id, state);

create function app.company_role(p_tenant uuid, p_company uuid) returns text language sql stable security definer set search_path = '' as $$
  -- nunca nulo: comparação com nulo deixaria passar quem não tem papel
  select coalesce((select x.role from public.company_people x join public.companies c on c.id = x.company_id and c.state = 'ativa' where x.tenant_id = p_tenant and x.company_id = p_company and x.user_id = auth.uid() and x.active and app.is_member(p_tenant) limit 1), '')
$$;
-- Convite emitido pela recepção vale enquanto a empresa e a pessoa que convidou estiverem ativas (não exige vínculo de morador).
create function app.pass_sponsored(p_pass uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pass_origins o join public.visitor_passes p on p.id = o.pass_id join public.companies c on c.id = o.origin_id and c.tenant_id = p.tenant_id and c.state = 'ativa'
    join public.company_people x on x.company_id = c.id and x.user_id = p.created_by and x.active where o.pass_id = p_pass and o.origin_type = 'company' and o.ended_at is null)
$$;
do $$ declare src text; needle text := 'and m.status = ''active'' and m.role in (''admin'', ''porteiro''))) then'; n int; begin
  src := pg_get_functiondef((select p.oid from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'visitor_entry'));
  n := (length(src) - length(replace(src, needle, ''))) / length(needle);
  if n <> 1 then raise exception 'Definição inesperada em visitor_entry: %', n; end if;
  execute replace(src, needle, 'and m.status = ''active'' and m.role in (''admin'', ''porteiro'')) or app.pass_sponsored(v.id)) then');
end $$;

insert into app.ops_areas values ('companies', 'business', 'member', array['badge_return', 'badge_lost', 'company_end', 'person_end', 'expect_cancel']);
create function app.companies_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); ids uuid[];
begin
  select coalesce(array_agg(c.id), '{}') into ids from public.companies c where c.tenant_id = p_tenant and (st or app.company_role(p_tenant, c.id) in ('responsavel', 'recepcao'));
  perform app.require(st or cardinality(ids) > 0, 'Sem empresa vinculada à sua conta.');
  return jsonb_build_object('staff', st, 'can_manage', app.has_perm(p_tenant, 'settings'), 'units', case when st then app.ops_units(p_tenant, false) else '[]'::jsonb end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'state', c.state, 'hours', c.hours, 'my_role', app.company_role(p_tenant, c.id),
        'rooms', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'unit', app.unit_name(p_tenant, r.unit_id), 'window', coalesce(app.ops_window_text(r.weekdays, r.time_from, r.time_until), 'sempre'))), '[]'::jsonb) from public.company_rooms r where r.company_id = c.id and r.active),
        'people', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'role', x.role, 'account', x.user_id is not null, 'reviewed_at', x.reviewed_at) order by x.role, x.name), '[]'::jsonb) from public.company_people x where x.company_id = c.id and x.active)) order by c.state, c.name), '[]'::jsonb) from public.companies c where c.id = any (ids)),
    'expected', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'company', c.name, 'name', p.visitor_name, 'from', p.valid_from, 'until', p.valid_until, 'state', case when p.status = 'active' and p.valid_until <= app.now() then 'vencido' when p.status = 'active' and p.uses > 0 then 'entrou' when p.status = 'active' then 'aguardando' when p.status = 'used' then 'entrou' else 'cancelado' end) order by p.valid_from desc), '[]'::jsonb)
      from public.pass_origins o join public.visitor_passes p on p.id = o.pass_id join public.companies c on c.id = o.origin_id where o.tenant_id = p_tenant and o.origin_type = 'company' and o.origin_id = any (ids) and p.created_at > app.now() - interval '30 days'),
    'visits', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'company', c.name, 'name', v.visitor_name, 'in', v.checked_in_at, 'out', v.checked_out_at) order by v.checked_in_at desc), '[]'::jsonb) from public.visitor_visits v left join public.pass_origins o on o.pass_id = v.pass_id and o.origin_type = 'company'
      join public.companies c on c.id = coalesce(o.origin_id, case when v.grant_type = 'company' then v.grant_id end) where v.tenant_id = p_tenant and c.id = any (ids) and not v.denied and v.checked_in_at > app.now() - interval '30 days'),
    'badges', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'company', c.name, 'code', b.code, 'holder', b.holder, 'kind', b.kind, 'valid_until', b.valid_until, 'state', case when b.state = 'ativo' and b.valid_until <= app.now() then 'vencido' else b.state end) order by b.issued_at desc), '[]'::jsonb) from (select * from public.badges where tenant_id = p_tenant and company_id = any (ids) order by issued_at desc limit 100) b join public.companies c on c.id = b.company_id));
end $$;
create function app.companies_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.companies; b public.badges; r record; k text; u uuid; who uuid; rl text; days smallint[]; f time; t time; n int; m int; dt timestamptz;
begin
  if p_action = 'company_save' then
    perform app.require(app.has_perm(p_tenant, 'settings')); insert into public.companies (id, tenant_id, name, hours) values (p_id, p_tenant, app.ops_s(d, 'name', 2, 100, 'Empresa'), app.ops_s(d, 'hours', 0, 120, 'Horário'));
    return jsonb_build_object('id', p_id, 'state', 'ativa');
  end if;
  if p_action in ('badge_return', 'badge_lost') then
    select * into b from public.badges where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found or not (app.is_staff(p_tenant) or app.company_role(p_tenant, b.company_id) in ('responsavel', 'recepcao')) then perform app.ops_fail('Crachá não encontrado.'); end if;
    if b.state <> 'ativo' then perform app.ops_fail('Crachá já encerrado.'); end if;
    k := case p_action when 'badge_lost' then 'perdido' else 'devolvido' end; update public.badges set state = k, closed_at = app.now() where id = b.id; return jsonb_build_object('id', b.id, 'state', k);
  end if;
  select * into c from public.companies where tenant_id = p_tenant and id = app.ops_id(d, 'company_id') for update;
  rl := app.company_role(p_tenant, c.id);
  if c.id is null or not (app.is_staff(p_tenant) or rl in ('responsavel', 'recepcao')) then raise exception 'Empresa não encontrada.' using errcode = 'P0002'; end if;
  if c.state <> 'ativa' then perform app.ops_fail('Empresa com ocupação encerrada.'); end if;
  if p_action = 'room_add' then
    perform app.require(app.has_perm(p_tenant, 'settings')); u := app.ops_unit(p_tenant, d, 'unit_id'); days := app.ops_days(d, 'weekdays'); f := app.ops_hour(d, 'time_from'); t := app.ops_hour(d, 'time_until');
    perform 1 from public.units where id = u for update;       -- sala compartilhada: horários que se cruzam são recusados
    if exists (select 1 from public.company_rooms x where x.unit_id = u and x.active and (x.weekdays is null or days is null or x.weekdays && days) and (x.time_from is null or f is null or (x.time_from < t and f < x.time_until))) then perform app.ops_fail('Já existe empresa nesta sala no mesmo horário.'); end if;
    insert into public.company_rooms (id, tenant_id, company_id, unit_id, weekdays, time_from, time_until) values (p_id, p_tenant, c.id, u, days, f, t); return jsonb_build_object('id', p_id);
  elsif p_action = 'person_add' then
    perform app.require(app.has_perm(p_tenant, 'settings') or rl = 'responsavel', 'Somente o responsável da empresa inclui pessoas.'); k := app.ops_in(d, 'role', array['responsavel', 'recepcao', 'funcionario', 'representante'], 'funcionario');
    if nullif(btrim(coalesce(d->>'email', '')), '') is not null then
      select x.id into who from auth.users x join public.tenant_memberships y on y.user_id = x.id and y.tenant_id = p_tenant and y.status = 'active' where lower(x.email) = lower(btrim(d->>'email')); if who is null then perform app.ops_fail('A pessoa precisa ter conta ativa neste condomínio.'); end if;
    elsif k in ('responsavel', 'recepcao') then perform app.ops_fail('Responsável e recepção precisam de conta (e-mail).'); end if;
    insert into public.company_people (id, tenant_id, company_id, user_id, name, role) values (p_id, p_tenant, c.id, who, app.ops_s(d, 'name', 2, 120, 'Nome'), k); return jsonb_build_object('id', p_id);
  elsif p_action in ('person_end', 'person_review') then
    perform app.require(app.has_perm(p_tenant, 'settings') or rl = 'responsavel'); select * into r from public.company_people where company_id = c.id and id = app.ops_id(d, 'id') and active for update; if not found then perform app.ops_fail('Pessoa não encontrada.'); end if;
    if p_action = 'person_review' then update public.company_people set reviewed_at = app.now() where id = r.id; return jsonb_build_object('id', r.id, 'state', 'revisado'); end if;
    update public.company_people set active = false, ended_at = app.now() where id = r.id; update public.badges set state = 'revogado', closed_at = app.now() where company_id = c.id and state = 'ativo' and app.norm_text(holder) = app.norm_text(r.name);
    return jsonb_build_object('id', r.id, 'state', 'encerrado');
  elsif p_action = 'expect' then
    select x.unit_id into u from public.company_rooms x where x.company_id = c.id and x.active order by app.ops_window_ok(x.weekdays, x.time_from, x.time_until, app.tenant_local(p_tenant)) desc limit 1; if u is null then perform app.ops_fail('Vincule uma sala à empresa antes.'); end if;
    dt := coalesce(app.ops_t(d, 'from'), app.now()); if app.ops_t(d, 'until') is null or app.ops_t(d, 'until') > dt + interval '7 days' then perform app.ops_fail('Visita de empresa vale no máximo 7 dias.'); end if;
    return app.grant_pass(p_tenant, u, app.ops_s(d, 'name', 2, 120, 'Nome'), 'visita', dt, app.ops_t(d, 'until'), 1, 'company', c.id) || jsonb_build_object('id', p_id, 'state', 'aguardando');
  elsif p_action = 'expect_cancel' then
    update public.visitor_passes p set status = 'revoked', revoked_at = now() where p.tenant_id = p_tenant and p.id = app.ops_id(d, 'id') and p.status = 'active' and exists (select 1 from public.pass_origins o where o.pass_id = p.id and o.origin_type = 'company' and o.origin_id = c.id) returning p.id into u;
    if u is null then perform app.ops_fail('Convite não encontrado.'); end if; return jsonb_build_object('id', u, 'state', 'cancelado');
  elsif p_action = 'badge' then
    dt := coalesce(app.ops_t(d, 'valid_until'), app.now() + interval '12 hours');
    insert into public.badges (id, tenant_id, company_id, code, holder, kind, visit_id, issued_at, issued_by, valid_until) values (p_id, p_tenant, c.id, app.ops_code('B'), app.ops_s(d, 'holder', 2, 120, 'Nome'), app.ops_in(d, 'kind', array['visitante', 'temporario', 'funcionario'], 'visitante'), app.ops_id(d, 'visit_id'), app.now(), auth.uid(), dt) returning * into b;
    return jsonb_build_object('id', b.id, 'code', b.code, 'state', 'ativo', 'valid_until', b.valid_until);
  elsif p_action = 'company_end' then
    perform app.require(app.has_perm(p_tenant, 'settings')); perform app.mdm_require_recent_auth();
    update public.companies set state = 'encerrada', ended_at = app.now(), end_reason = app.ops_s(d, 'reason', 4, 300, 'Motivo') where id = c.id; n := app.end_origin(p_tenant, 'company', c.id);
    update public.badges set state = 'revogado', closed_at = app.now() where company_id = c.id and state = 'ativo'; get diagnostics m = row_count;
    update public.company_people set active = false, ended_at = app.now() where company_id = c.id and active; update public.company_rooms set active = false where company_id = c.id;
    return jsonb_build_object('id', c.id, 'state', 'encerrada', 'passes_revoked', n, 'badges_revoked', m);
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- PP-34: temporada. Só existe se o condomínio habilitar as próprias regras; hóspede nunca vira morador.
-- -----------------------------------------------------------------------------
create table public.lodging_rules (
  tenant_id uuid primary key references public.tenants(id) on delete cascade, allowed boolean not null default false, needs_approval boolean not null default true, max_guests int not null default 6 check (max_guests between 1 and 30), max_nights int not null default 30 check (max_nights between 1 and 30),
  checkin time not null default '14:00', checkout time not null default '12:00', rules text check (length(rules) <= 2000), updated_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now()
);
create table public.stays (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null, host uuid references auth.users(id) on delete set null, checkin_day date not null, checkout_day date not null, starts_at timestamptz not null, ends_at timestamptz not null,
  state text not null check (state in ('pendente', 'aprovada', 'recusada', 'cancelada', 'encerrada')), note text check (length(note) <= 300), created_at timestamptz not null default now(), decided_by uuid references auth.users(id) on delete set null, unique (tenant_id, id),
  check (checkout_day > checkin_day and ends_at > starts_at), foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create index stays_tenant_idx on public.stays (tenant_id, starts_at desc);
create table public.stay_guests (id uuid primary key default gen_random_uuid(), stay_id uuid not null references public.stays(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 120), responsible boolean not null default false, pass_id uuid, removed_at timestamptz);
create function app.stay_issue(p_tenant uuid, s public.stays) returns jsonb language plpgsql security definer set search_path = '' as $$
declare g record; r jsonb; out jsonb := '[]'::jsonb;
begin
  perform app.end_origin(p_tenant, 'stay', s.id);       -- qualquer mudança invalida todas as credenciais anteriores
  for g in select * from public.stay_guests where stay_id = s.id and removed_at is null order by responsible desc, name loop
    r := app.grant_pass(p_tenant, s.unit_id, g.name, 'visita', greatest(s.starts_at, app.now()), s.ends_at, 20, 'stay', s.id);
    update public.visitor_passes set created_by = coalesce(s.host, created_by) where id = (r->>'pass_id')::uuid; update public.stay_guests set pass_id = (r->>'pass_id')::uuid where id = g.id; out := out || jsonb_build_object('name', g.name, 'qr', r->>'qr', 'valid_until', r->>'valid_until');
  end loop;
  return out;
end $$;
insert into app.ops_areas values ('lodging', 'lodging', 'member', array['cancel', 'finish', 'guest_remove']);
create function app.lodging_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant);
begin
  return jsonb_build_object('staff', st, 'can_manage', app.has_perm(p_tenant, 'approve'), 'units', app.ops_units(p_tenant, not st), 'rules', (select to_jsonb(x) - 'tenant_id' - 'updated_by' from public.lodging_rules x where x.tenant_id = p_tenant),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'unit', app.unit_name(p_tenant, s.unit_id), 'host', app.who(s.host), 'checkin', s.checkin_day, 'checkout', s.checkout_day, 'ends_at', s.ends_at, 'state', case when s.state = 'aprovada' and s.ends_at <= app.now() then 'encerrada' else s.state end, 'note', s.note,
        'guests', (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'responsible', g.responsible, 'inside', exists (select 1 from public.visitor_visits v where v.pass_id = g.pass_id and v.checked_out_at is null and not v.denied))), '[]'::jsonb) from public.stay_guests g where g.stay_id = s.id and g.removed_at is null)) order by s.starts_at desc), '[]'::jsonb)
      from (select * from public.stays x where x.tenant_id = p_tenant and (st or app.acts_for(p_tenant, x.unit_id, 'reservas')) and (st or app.resident_sees(p_tenant, x.unit_id, x.created_at)) order by starts_at desc limit 80) s));
end $$;
create function app.lodging_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare z text := (select timezone from public.tenants where id = p_tenant); g public.lodging_rules; s public.stays; u uuid; a date := case when p_action <> 'rules_save' then app.ops_day(d, 'checkin') end; b date := case when p_action <> 'rules_save' then app.ops_day(d, 'checkout') end; names text[]; n int; k text; qr jsonb := '[]'::jsonb;
begin
  if p_action = 'rules_save' then
    perform app.require(app.has_perm(p_tenant, 'settings'));
    insert into public.lodging_rules values (p_tenant, app.ops_yes(d, 'allowed'), coalesce(d->>'needs_approval', 'true') <> 'false', app.ops_n(d, 'max_guests', 1, 30, 6)::int, app.ops_n(d, 'max_nights', 1, 30, 30)::int, coalesce(app.ops_hour(d, 'checkin'), '14:00'), coalesce(app.ops_hour(d, 'checkout'), '12:00'), app.ops_s(d, 'rules', 0, 2000, 'Regras'), auth.uid(), app.now())
    on conflict (tenant_id) do update set allowed = excluded.allowed, needs_approval = excluded.needs_approval, max_guests = excluded.max_guests, max_nights = excluded.max_nights, checkin = excluded.checkin, checkout = excluded.checkout, rules = excluded.rules, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    return jsonb_build_object('id', p_tenant, 'state', case when app.ops_yes(d, 'allowed') then 'permitida' else 'proibida' end);
  end if;
  select * into g from public.lodging_rules where tenant_id = p_tenant;
  if p_action = 'open' then
    if not coalesce(g.allowed, false) then perform app.ops_fail('Este condomínio não habilitou hospedagem por temporada.'); end if;
    u := app.ops_unit(p_tenant, d, 'unit_id'); perform app.require(app.is_unit_member(p_tenant, u) or app.has_perm(p_tenant, 'approve'), 'Somente quem é da unidade registra hóspedes.');
    select array_agg(btrim(x)) into names from jsonb_array_elements_text(case when jsonb_typeof(d->'guests') = 'array' then d->'guests' else '[]'::jsonb end) x where length(btrim(x)) > 1; n := coalesce(cardinality(names), 0);
    if n < 1 or n > g.max_guests then perform app.ops_fail(format('Informe de 1 a %s hóspedes.', g.max_guests)); end if; if a is null or b is null or b <= a or b - a > g.max_nights then perform app.ops_fail(format('Estadia de 1 a %s noites.', g.max_nights)); end if;
    perform 1 from public.units where id = u for update; if exists (select 1 from public.stays x where x.unit_id = u and x.state in ('pendente', 'aprovada') and x.starts_at < (b + g.checkout) at time zone z and x.ends_at > (a + g.checkin) at time zone z and x.ends_at > app.now()) then perform app.ops_fail('A unidade já tem estadia neste período.'); end if;
    insert into public.stays (id, tenant_id, unit_id, host, checkin_day, checkout_day, starts_at, ends_at, state, created_at) values (p_id, p_tenant, u, auth.uid(), a, b, (a + g.checkin) at time zone z, (b + g.checkout) at time zone z, case when g.needs_approval and not app.has_perm(p_tenant, 'approve') then 'pendente' else 'aprovada' end, app.now()) returning * into s;
    insert into public.stay_guests (stay_id, name, responsible) select p_id, x, o = 1 from unnest(names) with ordinality y(x, o); if s.state = 'aprovada' then qr := app.stay_issue(p_tenant, s); end if;
    return jsonb_build_object('id', p_id, 'state', s.state, 'secret', qr);
  end if;
  select * into s from public.stays where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
  if not found or not (app.has_perm(p_tenant, 'approve') or app.is_unit_member(p_tenant, s.unit_id)) then raise exception 'Estadia não encontrada.' using errcode = 'P0002'; end if;
  if s.state not in ('pendente', 'aprovada') or s.ends_at <= app.now() then perform app.ops_fail('Estadia já encerrada.'); end if;
  if p_action in ('approve', 'change', 'issue') and not coalesce(g.allowed, false) then perform app.ops_fail('Este condomínio não habilitou hospedagem por temporada.'); end if;
  if p_action in ('approve', 'refuse') then
    perform app.require(app.has_perm(p_tenant, 'approve')); if s.state <> 'pendente' then perform app.ops_fail('Estadia já respondida.'); end if;
    update public.stays set state = case p_action when 'approve' then 'aprovada' else 'recusada' end, note = app.ops_s(d, 'note', case p_action when 'refuse' then 4 else 0 end, 300, 'Motivo'), decided_by = auth.uid() where id = s.id returning * into s;
    perform app.ops_notify(p_tenant, s.host, 'Estadia respondida', 'A administração respondeu o registro de hospedagem.'); return jsonb_build_object('id', s.id, 'state', s.state);
  elsif p_action in ('cancel', 'finish') then
    update public.stays set state = case p_action when 'cancel' then 'cancelada' else 'encerrada' end, note = app.ops_s(d, 'note', 0, 300, 'Nota') where id = s.id returning * into s; return jsonb_build_object('id', s.id, 'state', s.state, 'passes_revoked', app.end_origin(p_tenant, 'stay', s.id));
  elsif p_action = 'change' then
    a := coalesce(a, s.checkin_day); b := coalesce(b, s.checkout_day); if b <= a or b - a > g.max_nights then perform app.ops_fail(format('Estadia de 1 a %s noites.', g.max_nights)); end if;
    perform 1 from public.units where id = s.unit_id for update; if exists (select 1 from public.stays x where x.unit_id = s.unit_id and x.id <> s.id and x.state in ('pendente', 'aprovada') and x.starts_at < (b + g.checkout) at time zone z and x.ends_at > (a + g.checkin) at time zone z) then perform app.ops_fail('A unidade já tem estadia neste período.'); end if;
    k := case when g.needs_approval and not app.has_perm(p_tenant, 'approve') and (a, b) is distinct from (s.checkin_day, s.checkout_day) then 'pendente' else s.state end;
    update public.stays set checkin_day = a, checkout_day = b, starts_at = (a + g.checkin) at time zone z, ends_at = (b + g.checkout) at time zone z, state = k where id = s.id returning * into s; if k = 'pendente' then perform app.end_origin(p_tenant, 'stay', s.id); end if;
    if s.state = 'aprovada' then qr := app.stay_issue(p_tenant, s); end if; return jsonb_build_object('id', s.id, 'state', s.state, 'secret', qr);
  elsif p_action = 'issue' then if s.state <> 'aprovada' then perform app.ops_fail('A estadia aguarda aprovação.'); end if; return jsonb_build_object('id', s.id, 'state', s.state, 'secret', app.stay_issue(p_tenant, s));
  elsif p_action = 'guest_remove' then
    update public.stay_guests set removed_at = app.now() where stay_id = s.id and id = app.ops_id(d, 'guest_id') and removed_at is null returning pass_id into u; if not found then perform app.ops_fail('Hóspede não encontrado.'); end if;
    update public.visitor_passes set status = 'revoked', revoked_at = now() where id = u and status = 'active'; return jsonb_build_object('id', s.id, 'state', s.state);
  end if;
  return null;
end $$;

select app.ops_seal('companies', 'company_rooms', 'company_people', 'badges', 'lodging_rules', 'stays', 'stay_guests');
revoke all on function app.company_role(uuid, uuid), app.pass_sponsored(uuid), app.stay_issue(uuid, public.stays) from public, anon, authenticated;

-- =============================================================================
-- Entrega 75 · chegadas: guia por guarita (S2), reuniões por empresa (S3), calendário de temporada (S5) e credencial de tarefa (S8).
-- Aditiva e desligada por padrão. Nenhuma entrada nova: tudo usa o convite (visitor_passes) e a ficha de visita que já existem.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- S2 · guia de chegada. Texto escrito e aprovado pela administração, por setor e guarita; link opaco preso ao convite.
-- -----------------------------------------------------------------------------
create table public.e75_arrival_guides (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, sector_id uuid not null, post_id uuid not null, version int not null check (version > 0),
  entrance text not null check (length(entrance) between 4 and 160), landmark text check (length(landmark) <= 300), steps text not null check (length(steps) between 10 and 1500), accessible text not null check (length(accessible) between 10 and 800),
  state text not null default 'rascunho' check (state in ('rascunho', 'aprovado', 'substituido', 'arquivado')), written_by uuid references auth.users(id) on delete set null, approved_by uuid references auth.users(id) on delete set null, approved_at timestamptz, created_at timestamptz not null default now(),
  unique (tenant_id, id), foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete cascade, foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete cascade
);
create unique index e75_arrival_guides_live_uq on public.e75_arrival_guides (tenant_id, sector_id, post_id) where state = 'aprovado';
create unique index e75_arrival_guides_draft_uq on public.e75_arrival_guides (tenant_id, sector_id, post_id) where state = 'rascunho';
create table public.e75_arrival_links (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, pass_id uuid not null, sector_id uuid not null, post_id uuid not null, token_hash text not null unique,
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), revoked_at timestamptz, opens int not null default 0, last_open_at timestamptz,
  foreign key (tenant_id, pass_id) references public.visitor_passes (tenant_id, id) on delete cascade, foreign key (tenant_id, sector_id) references public.sectors (tenant_id, id) on delete cascade, foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete cascade
);
create unique index e75_arrival_links_live_uq on public.e75_arrival_links (pass_id) where revoked_at is null;
create index e75_arrival_links_tenant_idx on public.e75_arrival_links (tenant_id, created_at desc);
-- Medida: desvio de guarita e ligação para explicar o trajeto, anotados pela portaria. Sem nome.
create table public.e75_arrival_marks (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, kind text not null check (kind in ('posto_errado', 'ligacao')), post_id uuid, by_user uuid references auth.users(id) on delete set null, at timestamptz not null default now(), foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete set null (post_id));
create index e75_arrival_marks_idx on public.e75_arrival_marks (tenant_id, at desc);

-- Motivo para recusar o texto, ou nulo. O texto é público para quem tem o link: nada de código, telefone, link ou nome de morador.
create function app.e75_guide_check(p_tenant uuid, p text) returns text language plpgsql stable security definer set search_path = '' as $$
declare t text := coalesce(p, ''); n text := ' ' || coalesce(app.norm_text(t), '') || ' '; m text;
begin
  if t ~* '(https?:|www\.|@)' then return 'Retire links e e-mails do texto.'; end if;
  for m in select (regexp_matches(t, '\d[\d\s().+-]{6,}\d', 'g'))[1] loop
    if length(regexp_replace(m, '\D', '', 'g')) >= 8 then return 'Retire telefones e números longos. O telefone da guarita aparece sozinho.'; end if;
  end loop;
  if t ~* '(senha|c[oó]digo|\mpin\M|digite|tecle|teclado)[^\d\n]{0,30}\d{3,}' or t ~ '[#*]\s*\d{3,}' or t ~ '\d{3,}\s*[#*]' then return 'Retire códigos e senhas de acesso.'; end if;
  if (select count(*) from regexp_split_to_table(t, '\n') l where l ~* '^\s*((ap|apto|apartamento|casa|unidade|bloco|sala)\.?\s*)?[a-z]?\d{2,5}[a-z]?\s*[-:;,–]\s*[[:alpha:]]') >= 3 then return 'Retire a lista de pessoas ou unidades.'; end if;
  if exists (select 1 from (select app.norm_text(f.full_name) x from public.tenant_memberships m2 join public.profiles f on f.id = m2.user_id where m2.tenant_id = p_tenant and m2.role = 'morador' and m2.status = 'active'
      union select app.norm_text(e.full_name) from public.resident_import_entries e where e.tenant_id = p_tenant) y where position(' ' in y.x) > 0 and position(' ' || y.x || ' ' in n) > 0) then return 'Retire o nome de moradores.'; end if;
  return null;
end $$;
-- Mesmo destino usado na entrada (visit_route_guard): recurso reservado ou equipamento da ordem; senão, a unidade.
create function app.e75_pass_sector(p_pass uuid) returns uuid language sql stable security definer set search_path = '' as $$
  select coalesce((select coalesce(q.sector_id, a.sector_id) from public.pass_origins o left join public.bookings b on o.origin_type = 'booking' and b.id = o.origin_id left join public.booking_resources q on q.id = b.resource_id
      left join public.work_orders w on o.origin_type = 'work_order' and w.id = o.origin_id left join public.assets a on a.id = w.asset_id where o.pass_id = p_pass and o.ended_at is null and coalesce(q.sector_id, a.sector_id) is not null limit 1),
    (select u.sector_id from public.visitor_passes p join public.unit_sites u on u.tenant_id = p.tenant_id and u.unit_id = p.unit_id where p.id = p_pass))
$$;
-- A guarita atende o setor hoje: vínculo ou exceção vigente, sem bloqueio integral.
create function app.e75_post_serves(p_tenant uuid, p_post uuid, p_sector uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.guard_posts g join public.sectors s on s.tenant_id = g.tenant_id and s.id = p_sector and s.active where g.tenant_id = p_tenant and g.id = p_post and g.active
    and not exists (select 1 from public.sector_routes r where r.sector_id = s.id and r.post_id = g.id and r.active and not r.allow and r.weekdays is null and r.time_from is null and (r.valid_until is null or r.valid_until > app.now()))
    and (s.shared or exists (select 1 from public.sector_posts x where x.sector_id = s.id and x.post_id = g.id) or exists (select 1 from public.sector_routes r where r.sector_id = s.id and r.post_id = g.id and r.active and r.allow and (r.valid_until is null or r.valid_until > app.now()))))
$$;
create function app.e75_guide_posts(p_tenant uuid, p_sector uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'guide', a.id is not null) order by a.id is null, coalesce(x.position, 99), g.name), '[]'::jsonb) from public.guard_posts g left join public.sector_posts x on x.post_id = g.id and x.sector_id = p_sector
    left join public.e75_arrival_guides a on a.tenant_id = p_tenant and a.sector_id = p_sector and a.post_id = g.id and a.state = 'aprovado' where g.tenant_id = p_tenant and app.e75_post_serves(p_tenant, g.id, p_sector)
$$;
-- Conferido a cada abertura: convite, guarita, setor, texto aprovado, módulos e condomínio. Nada disso é gravado no link.
create function app.e75_link_ok(l public.e75_arrival_links) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(l.revoked_at is null and app.module_enabled(l.tenant_id, 'arrival_guide') and app.module_enabled(l.tenant_id, 'visitors')
    and exists (select 1 from public.visitor_passes p where p.id = l.pass_id and app.visitor_pass_status(p) = 'active') and app.e75_pass_sector(l.pass_id) = l.sector_id and app.e75_post_serves(l.tenant_id, l.post_id, l.sector_id)
    and exists (select 1 from public.e75_arrival_guides g where g.tenant_id = l.tenant_id and g.sector_id = l.sector_id and g.post_id = l.post_id and g.state = 'aprovado'), false)
$$;

insert into app.ops_areas values ('arrival_guide', 'arrival_guide', 'member', '{link_revoke,guide_archive}');
create function app.arrival_guide_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mgr boolean := app.has_perm(p_tenant, 'settings');
begin
  return jsonb_build_object('staff', st, 'can_manage', mgr,
    'sectors', case when mgr then (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name), '[]'::jsonb) from public.sectors s where s.tenant_id = p_tenant and s.active) end,
    'posts', case when st then (select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) order by g.name), '[]'::jsonb) from public.guard_posts g where g.tenant_id = p_tenant and g.active) end,
    'missing', case when mgr then (select coalesce(jsonb_agg(s.name || ' · ' || g.name order by s.name, g.name), '[]'::jsonb) from public.sector_posts x join public.sectors s on s.id = x.sector_id and s.active join public.guard_posts g on g.id = x.post_id and g.active
      where x.tenant_id = p_tenant and not exists (select 1 from public.e75_arrival_guides a where a.sector_id = s.id and a.post_id = g.id and a.state = 'aprovado')) end,
    'guides', case when st then (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'sector_id', a.sector_id, 'post_id', a.post_id, 'sector', s.name, 'post', g.name, 'phone', g.phone, 'version', a.version, 'entrance', a.entrance, 'landmark', a.landmark, 'steps', a.steps, 'accessible', a.accessible, 'state', a.state, 'approved_by', app.who(a.approved_by), 'approved_at', a.approved_at, 'serves', app.e75_post_serves(p_tenant, a.post_id, a.sector_id)) order by a.state = 'aprovado', s.name, g.name), '[]'::jsonb)
      from public.e75_arrival_guides a join public.sectors s on s.id = a.sector_id join public.guard_posts g on g.id = a.post_id where a.tenant_id = p_tenant and (a.state = 'aprovado' or (mgr and a.state = 'rascunho'))) end,
    'passes', case when app.module_enabled(p_tenant, 'visitors') then (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.visitor_name, 'unit', app.unit_name(p_tenant, p.unit_id), 'from', p.valid_from, 'until', p.valid_until, 'sector', (select name from public.sectors where id = p.dest), 'posts', app.e75_guide_posts(p_tenant, p.dest),
        'link', (select jsonb_build_object('id', l.id, 'post', (select name from public.guard_posts where id = l.post_id), 'opens', l.opens, 'state', case when app.e75_link_ok(l) then 'ativo' else 'indisponivel' end) from public.e75_arrival_links l where l.pass_id = p.id and l.revoked_at is null)) order by p.valid_from), '[]'::jsonb)
      from (select v.*, app.e75_pass_sector(v.id) dest from public.visitor_passes v where v.tenant_id = p_tenant and v.status = 'active' and v.valid_until > app.now() and v.uses < v.max_uses and (st or (app.is_unit_member(p_tenant, v.unit_id) and app.resident_sees(p_tenant, v.unit_id, v.created_at))) order by v.valid_from limit 100) p) else '[]'::jsonb end,
    'metrics', case when st then jsonb_build_object('links', (select count(*) from public.e75_arrival_links where tenant_id = p_tenant and created_at > app.now() - interval '30 days'),
      'arrivals', (select count(*) from public.e75_arrival_links l join public.visitor_visits v on v.pass_id = l.pass_id and not v.denied where l.tenant_id = p_tenant and l.revoked_at is null and l.created_at > app.now() - interval '30 days'),
      'other_post', (select count(*) from public.e75_arrival_links l join public.visitor_visits v on v.pass_id = l.pass_id and not v.denied and v.post_in is distinct from l.post_id where l.tenant_id = p_tenant and l.revoked_at is null and l.created_at > app.now() - interval '30 days'),
      'wrong_post', (select count(*) from public.e75_arrival_marks where tenant_id = p_tenant and kind = 'posto_errado' and at > app.now() - interval '30 days'), 'calls', (select count(*) from public.e75_arrival_marks where tenant_id = p_tenant and kind = 'ligacao' and at > app.now() - interval '30 days')) end);
end $$;
create function app.arrival_guide_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.e75_arrival_guides; p public.visitor_passes; l public.e75_arrival_links; s uuid; x uuid; tok text; why text; v uuid;
begin
  if p_action in ('guide_save', 'guide_approve', 'guide_archive') then
    perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente a administração escreve e aprova o guia.');
    if app.ops_id(d, 'id') is not null then select * into g from public.e75_arrival_guides where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; if not found then perform app.ops_fail('Guia não encontrado.'); end if; end if;
    if p_action = 'guide_save' then
      s := coalesce(g.sector_id, app.ops_id(d, 'sector_id')); x := coalesce(g.post_id, app.ops_id(d, 'post_id'));
      if s is null or x is null or not app.e75_post_serves(p_tenant, x, s) then perform app.ops_fail('Esta guarita não atende este setor. Ajuste em Setores e guaritas.'); end if;
      why := app.e75_guide_check(p_tenant, concat_ws(E'\n', d->>'entrance', d->>'landmark', d->>'steps', d->>'accessible')); if why is not null then perform app.ops_fail(why); end if;
      insert into public.e75_arrival_guides as a (id, tenant_id, sector_id, post_id, version, entrance, landmark, steps, accessible, written_by, created_at)
      values (p_id, p_tenant, s, x, (select coalesce(max(version), 0) + 1 from public.e75_arrival_guides where sector_id = s and post_id = x), app.ops_s(d, 'entrance', 4, 160, 'Entrada'), app.ops_s(d, 'landmark', 0, 300, 'Referência'), app.ops_s(d, 'steps', 10, 1500, 'Orientações'), app.ops_s(d, 'accessible', 10, 800, 'Alternativa acessível'), auth.uid(), app.now())
      on conflict (tenant_id, sector_id, post_id) where state = 'rascunho' do update set entrance = excluded.entrance, landmark = excluded.landmark, steps = excluded.steps, accessible = excluded.accessible, written_by = excluded.written_by returning id into v;
      return jsonb_build_object('id', v, 'state', 'rascunho');
    end if;
    if g.id is null then perform app.ops_fail('Guia não encontrado.'); end if;
    if p_action = 'guide_archive' then update public.e75_arrival_guides set state = 'arquivado' where id = g.id and state in ('rascunho', 'aprovado'); return jsonb_build_object('id', g.id, 'state', 'arquivado'); end if;
    if g.state <> 'rascunho' then perform app.ops_fail('Este texto já foi aprovado ou substituído.'); end if;
    if not app.ops_yes(d, 'checked') then perform app.ops_fail('Confirme que o texto não traz rota privativa, código ou nome.'); end if;
    why := app.e75_guide_check(p_tenant, concat_ws(E'\n', g.entrance, g.landmark, g.steps, g.accessible)); if why is not null then perform app.ops_fail(why); end if;
    update public.e75_arrival_guides set state = 'substituido' where tenant_id = p_tenant and sector_id = g.sector_id and post_id = g.post_id and state = 'aprovado';
    update public.e75_arrival_guides set state = 'aprovado', approved_by = auth.uid(), approved_at = app.now() where id = g.id; return jsonb_build_object('id', g.id, 'state', 'aprovado');
  elsif p_action = 'mark' then
    perform app.require(app.is_staff(p_tenant)); insert into public.e75_arrival_marks values (p_id, p_tenant, app.ops_in(d, 'kind', array['posto_errado', 'ligacao']), coalesce(app.ops_id(d, 'post_id'), app.ops_current_post(p_tenant)), auth.uid(), app.now()); return jsonb_build_object('id', p_id, 'state', 'registrado');
  end if;
  if p_action = 'link_revoke' then select pass_id into v from public.e75_arrival_links where tenant_id = p_tenant and id = app.ops_id(d, 'id'); else v := app.ops_id(d, 'pass_id'); end if;
  select * into p from public.visitor_passes where tenant_id = p_tenant and id = v for update;
  if not found or not (app.is_staff(p_tenant) or app.is_unit_member(p_tenant, p.unit_id)) then raise exception 'Convite não encontrado.' using errcode = 'P0002'; end if;
  if p_action = 'link_revoke' then update public.e75_arrival_links set revoked_at = app.now() where pass_id = p.id and revoked_at is null; return jsonb_build_object('id', app.ops_id(d, 'id'), 'state', 'revogado'); end if;
  if p_action = 'link' then
    perform app.require_module(p_tenant, 'visitors'); if app.visitor_pass_status(p) <> 'active' then perform app.ops_fail('Este convite não vale mais.'); end if;
    s := app.e75_pass_sector(p.id); if s is null then perform app.ops_fail('A unidade ainda não tem setor. Peça à administração.'); end if;
    x := coalesce(app.ops_id(d, 'post_id'), (select (e->>'id')::uuid from jsonb_array_elements(app.e75_guide_posts(p_tenant, s)) with ordinality y(e, o) where (e->>'guide')::boolean order by o limit 1));
    if x is null or not exists (select 1 from jsonb_array_elements(app.e75_guide_posts(p_tenant, s)) e where e->>'id' = x::text and (e->>'guide')::boolean) then perform app.ops_fail('Ainda não há guia aprovado para esta entrada.'); end if;
    update public.e75_arrival_links set revoked_at = app.now() where pass_id = p.id and revoked_at is null; tok := app.random_token();      -- trocar a guarita ou gerar de novo derruba o link anterior
    insert into public.e75_arrival_links (id, tenant_id, pass_id, sector_id, post_id, token_hash, created_by, created_at) values (p_id, p_tenant, p.id, s, x, app.sha256_hex(tok), auth.uid(), app.now());
    return jsonb_build_object('id', p_id, 'state', 'ativo', 'secret', tok);
  end if;
  return null;
end $$;
-- Página pública. Qualquer impedimento devolve a mesma resposta, sem motivo. Nunca traz visitante, unidade ou morador.
create function public.arrival_guide_open(p_slug text, p_token text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.e75_arrival_links; r jsonb;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then return '{"ok":false}'; end if;
  select x.* into l from public.e75_arrival_links x join public.tenants t on t.id = x.tenant_id and t.slug = p_slug where x.token_hash = app.sha256_hex(p_token);
  if not found or not app.e75_link_ok(l) then return '{"ok":false}'; end if;
  select jsonb_build_object('ok', true, 'condo', t.name, 'timezone', t.timezone, 'sector', s.name, 'post', g.name, 'phone', g.phone, 'entrance', a.entrance, 'landmark', a.landmark, 'steps', a.steps, 'accessible', a.accessible, 'from', p.valid_from, 'until', p.valid_until, 'window', app.pass_window_text(p)) into r
    from public.e75_arrival_guides a join public.tenants t on t.id = a.tenant_id join public.sectors s on s.id = a.sector_id join public.guard_posts g on g.id = a.post_id join public.visitor_passes p on p.id = l.pass_id where a.tenant_id = l.tenant_id and a.sector_id = l.sector_id and a.post_id = l.post_id and a.state = 'aprovado';
  update public.e75_arrival_links set opens = opens + 1, last_open_at = app.now() where id = l.id;
  return coalesce(r, '{"ok":false}');
end $$;
revoke all on function public.arrival_guide_open(text, text) from public;
grant execute on function public.arrival_guide_open(text, text) to anon, authenticated;

-- -----------------------------------------------------------------------------
-- S3 · reunião por empresa. Lista ou evento vira rascunho; convite só existe depois da aprovação do anfitrião ou do responsável.
-- O convite nasce com origem 'company': encerrar a empresa ou o vínculo de quem aprovou derruba a entrada pelas regras já vigentes.
-- -----------------------------------------------------------------------------
create unique index if not exists company_people_tenant_uq on public.company_people (tenant_id, id);
create table public.e75_meetings (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, company_id uuid not null, title text not null check (length(btrim(title)) between 3 and 120), host_id uuid,
  starts_at timestamptz not null, ends_at timestamptz not null, source text not null check (source in ('lista', 'agenda')), ext_uid text check (length(ext_uid) <= 255), sequence int not null default 0 check (sequence >= 0),
  state text not null default 'rascunho' check (state in ('rascunho', 'aprovada', 'recusada', 'cancelada')), note text check (length(note) <= 300), took_seconds int check (took_seconds between 0 and 7200),
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), approved_by uuid references auth.users(id) on delete set null, approved_at timestamptz,
  unique (tenant_id, id), check (ends_at > starts_at and ends_at <= starts_at + interval '7 days'),
  foreign key (tenant_id, company_id) references public.companies (tenant_id, id) on delete cascade, foreign key (tenant_id, host_id) references public.company_people (tenant_id, id) on delete set null (host_id)
);
create unique index e75_meetings_uid_uq on public.e75_meetings (company_id, ext_uid) where ext_uid is not null and state in ('rascunho', 'aprovada');
create index e75_meetings_tenant_idx on public.e75_meetings (tenant_id, starts_at desc);
create index e75_meetings_host_idx on public.e75_meetings (host_id) where state in ('rascunho', 'aprovada');
create table public.e75_meeting_people (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, meeting_id uuid not null, name text not null check (length(btrim(name)) between 2 and 120), org text check (length(org) <= 80), doc4 text check (doc4 ~ '^[0-9A-Za-z]{4}$'),
  state text not null default 'rascunho' check (state in ('rascunho', 'aprovado', 'cancelado')), pass_id uuid references public.visitor_passes(id) on delete set null, badge_id uuid references public.badges(id) on delete set null,
  foreign key (tenant_id, meeting_id) references public.e75_meetings (tenant_id, id) on delete cascade
);
create unique index e75_meeting_people_uq on public.e75_meeting_people (meeting_id, app.norm_text(name), coalesce(doc4, '')) where state <> 'cancelado';
create index e75_meeting_people_pass_idx on public.e75_meeting_people (pass_id) where pass_id is not null;

create function app.e75_is_host(m public.e75_meetings) returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_member(m.tenant_id) and exists (select 1 from public.company_people x join public.companies c on c.id = x.company_id and c.state = 'ativa' where x.id = m.host_id and x.company_id = m.company_id and x.active and x.role <> 'recepcao' and x.user_id = auth.uid())
$$;
-- Linhas conferidas. Conflito com outra reunião só considera a mesma empresa: nada da empresa vizinha aparece aqui.
create function app.e75_meeting_lines(p_company uuid, p_rows jsonb, p_from timestamptz, p_until timestamptz, p_meeting uuid) returns table (line int, name text, org text, doc4 text, result text) language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; seen jsonb := '[]'::jsonb; k text;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 200 or length(p_rows::text) > 100000 then raise exception 'Envie de 1 a 200 participantes por reunião.' using errcode = '22023'; end if;
  line := 0;
  for r in select * from jsonb_array_elements(p_rows) loop
    line := line + 1; name := left(regexp_replace(app.ops_cell(r->>'name'), '\s+', ' ', 'g'), 120); org := left(nullif(app.ops_cell(r->>'org'), ''), 80); doc4 := upper(nullif(btrim(coalesce(r->>'doc4', '')), '')); k := app.norm_text(name);
    result := case when k is null or length(name) < 2 or name !~ '[[:alpha:]]{2}' then 'nome_invalido' when doc4 is not null and doc4 !~ '^[0-9A-Z]{4}$' then 'documento_invalido'
      when exists (select 1 from jsonb_array_elements(seen) s where s->>'k' = k and (s->>'d' is null or doc4 is null or s->>'d' = doc4)) then 'duplicada_no_arquivo'
      when p_meeting is not null and exists (select 1 from public.e75_meeting_people q where q.meeting_id = p_meeting and q.state <> 'cancelado' and app.norm_text(q.name) = k and (q.doc4 is null or e75_meeting_lines.doc4 is null or q.doc4 = e75_meeting_lines.doc4)) then 'ja_na_lista'
      when exists (select 1 from public.e75_meeting_people q join public.e75_meetings m on m.id = q.meeting_id and m.state in ('rascunho', 'aprovada') where m.company_id = p_company and m.id is distinct from p_meeting and q.state <> 'cancelado' and app.norm_text(q.name) = k and m.starts_at < p_until and m.ends_at > p_from) then 'em_outra_reuniao' else 'ok' end;
    if result in ('ok', 'em_outra_reuniao', 'ja_na_lista') then seen := seen || jsonb_build_object('k', k, 'd', doc4); end if;
    return next;
  end loop;
end $$;
-- Horário ou anfitrião mudou, ou a reunião acabou antes: derruba os convites de quem ainda não entrou. Visita em andamento segue com saída normal.
create function app.e75_meeting_reset(p_meeting uuid, p_state text, p_note text) returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.visitor_passes p set status = 'revoked', revoked_at = now() from public.e75_meeting_people q where q.meeting_id = p_meeting and q.pass_id = p.id and p.status = 'active'; get diagnostics n = row_count;
  update public.e75_meeting_people q set state = case when p_state in ('cancelada', 'recusada') then 'cancelado' else 'rascunho' end, pass_id = null where q.meeting_id = p_meeting and q.state in ('aprovado', 'rascunho') and not exists (select 1 from public.visitor_visits v where v.pass_id = q.pass_id and not v.denied);
  update public.e75_meetings set state = p_state, note = left(p_note, 300), approved_by = null, approved_at = null where id = p_meeting; return n;
end $$;
create function app.e75_company_ended() returns trigger language plpgsql security definer set search_path = '' as $$
declare m uuid;
begin
  if tg_table_name = 'companies' then for m in select id from public.e75_meetings where company_id = new.id and state in ('rascunho', 'aprovada') loop perform app.e75_meeting_reset(m, 'cancelada', 'Empresa com ocupação encerrada'); end loop;
  else for m in select id from public.e75_meetings where company_id = new.company_id and state in ('rascunho', 'aprovada') and ends_at > app.now() and (host_id = new.id or (new.user_id is not null and approved_by = new.user_id)) loop perform app.e75_meeting_reset(m, 'rascunho', 'Vínculo de quem respondia foi encerrado. Aprove de novo.'); end loop; end if;
  return null;
end $$;
create trigger e75_company_ended after update of state on public.companies for each row when (old.state = 'ativa' and new.state = 'encerrada') execute function app.e75_company_ended();
create trigger e75_company_person_ended after update of active on public.company_people for each row when (old.active and not new.active) execute function app.e75_company_ended();

insert into app.ops_areas values ('meeting_desk', 'meeting_desk', 'member', '{cancel,person_cancel,refuse,badge_return}');
create function app.meeting_desk_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); ids uuid[]; q jsonb := p_args->'preview'; c uuid; f timestamptz; t timestamptz; m public.e75_meetings; lines jsonb;
begin
  select coalesce(array_agg(x.id), '{}') into ids from public.companies x where x.tenant_id = p_tenant and x.state = 'ativa' and (st or app.company_role(p_tenant, x.id) in ('responsavel', 'recepcao'));
  if jsonb_typeof(q) = 'object' then       -- prévia: só leitura, nada é gravado
    c := app.ops_id(q, 'company_id'); if c is null or not c = any (ids) then raise exception 'Empresa não encontrada.' using errcode = 'P0002'; end if;
    f := app.ops_t(q, 'starts_at'); t := app.ops_t(q, 'ends_at'); if f is null or t is null or t <= f or t > f + interval '7 days' then perform app.ops_fail('Informe início e fim, com até 7 dias.'); end if;
    if app.ops_s(q, 'uid', 0, 255, 'Evento') is not null then select * into m from public.e75_meetings where company_id = c and ext_uid = app.ops_s(q, 'uid', 0, 255, 'Evento') and state in ('rascunho', 'aprovada'); end if;
    select coalesce(jsonb_agg(to_jsonb(l) order by l.line), '[]'::jsonb) into lines from app.e75_meeting_lines(c, q->'rows', f, t, m.id) l;
    return jsonb_build_object('preview', jsonb_build_object('lines', lines, 'counts', (select jsonb_object_agg(k, n) from (select e->>'result' k, count(*) n from jsonb_array_elements(lines) e group by 1) z),
      'existing', case when m.id is not null then jsonb_build_object('id', m.id, 'starts_at', m.starts_at, 'ends_at', m.ends_at, 'state', m.state, 'time_changed', (m.starts_at, m.ends_at) is distinct from (f, t), 'older', app.ops_n(q, 'sequence', 0, 1000000, 0) < m.sequence,
        'absent', (select coalesce(jsonb_agg(p.name order by p.name), '[]'::jsonb) from public.e75_meeting_people p where p.meeting_id = m.id and p.state <> 'cancelado' and not exists (select 1 from jsonb_array_elements(lines) e where app.norm_text(e->>'name') = app.norm_text(p.name)))) end));
  end if;
  return jsonb_build_object('staff', st, 'can_import', cardinality(ids) > 0,
    'companies', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'room', exists (select 1 from public.company_rooms r where r.company_id = x.id and r.active), 'hosts', (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'name', y.name || case when y.user_id is null then ' (sem conta)' else '' end) order by y.name), '[]'::jsonb) from public.company_people y where y.company_id = x.id and y.active and y.role <> 'recepcao')) order by x.name), '[]'::jsonb) from public.companies x where x.id = any (ids)),
    'badges', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'holder', b.holder, 'code', b.code, 'company', x.name, 'valid_until', b.valid_until, 'left', exists (select 1 from public.visitor_visits v where v.id = b.visit_id and v.checked_out_at is not null)) order by b.valid_until), '[]'::jsonb) from public.badges b join public.companies x on x.id = b.company_id
      where b.tenant_id = p_tenant and b.company_id = any (ids) and b.state = 'ativo' and (b.valid_until <= app.now() or exists (select 1 from public.visitor_visits v where v.id = b.visit_id and v.checked_out_at is not null))),
    'metrics', case when cardinality(ids) > 0 then jsonb_build_object('meetings', (select count(*) from public.e75_meetings z where z.company_id = any (ids) and z.created_at > app.now() - interval '30 days'), 'avg_seconds', (select round(avg(z.took_seconds)) from public.e75_meetings z where z.company_id = any (ids) and z.created_at > app.now() - interval '30 days')) end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'company_id', z.company_id, 'company', (select name from public.companies where id = z.company_id), 'title', z.title, 'host_id', z.host_id, 'host', (select name from public.company_people where id = z.host_id), 'starts_at', z.starts_at, 'ends_at', z.ends_at, 'source', z.source, 'state', z.state, 'note', z.note, 'approved_by', app.who(z.approved_by),
        'can_approve', app.e75_is_host(z) or app.company_role(p_tenant, z.company_id) = 'responsavel', 'can_edit', z.company_id = any (ids) or app.e75_is_host(z), 'over', z.ends_at <= app.now(),
        'people', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'org', p.org, 'doc4', p.doc4, 'badge_id', b.id, 'badge', b.code, 'badge_state', b.state, 'state', case when p.state <> 'aprovado' then p.state when v.id is not null then case when v.checked_out_at is null then 'entrou' else 'saiu' end when s.status = 'revoked' or s.id is null then 'cancelado' when s.valid_until <= app.now() then 'vencido' else 'aguardando' end) order by p.name), '[]'::jsonb)
          from public.e75_meeting_people p left join public.visitor_passes s on s.id = p.pass_id left join lateral (select * from public.visitor_visits w where w.pass_id = p.pass_id and not w.denied order by w.checked_in_at desc limit 1) v on true left join public.badges b on b.id = p.badge_id where p.meeting_id = z.id)) order by z.starts_at), '[]'::jsonb)
      from (select * from public.e75_meetings k where k.tenant_id = p_tenant and k.ends_at > app.now() - interval '7 days' and (k.company_id = any (ids) or app.e75_is_host(k)) order by k.starts_at limit 40) z));
end $$;
create function app.meeting_desk_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare m public.e75_meetings; q public.e75_meeting_people; c public.companies; v public.visitor_visits; f timestamptz := app.ops_t(d, 'starts_at'); t timestamptz := app.ops_t(d, 'ends_at'); h uuid := app.ops_id(d, 'host_id'); rl text; mine boolean; u uuid; r jsonb; out jsonb := '[]'::jsonb; n int := 0; k int := 0; uid text; seq int; hu uuid;
begin
  if p_action in ('draft', 'edit', 'people_add', 'approve', 'reissue', 'badge') then perform app.require_module(p_tenant, 'business'); end if;      -- Empresas pausada: nada novo; cancelar e devolver continuam
  if p_action = 'badge_return' then return app.companies_do(p_tenant, 'badge_return', jsonb_build_object('id', coalesce(d->>'badge_id', d->>'id')), p_id); end if;
  if p_action = 'draft' then
    select * into c from public.companies where tenant_id = p_tenant and id = app.ops_id(d, 'company_id') for update;
    if not found or c.state <> 'ativa' or not (app.is_staff(p_tenant) or app.company_role(p_tenant, c.id) in ('responsavel', 'recepcao')) then raise exception 'Empresa não encontrada.' using errcode = 'P0002'; end if;
    uid := app.ops_s(d, 'uid', 0, 255, 'Evento'); seq := app.ops_n(d, 'sequence', 0, 1000000, 0)::int; if f is null or t is null then perform app.ops_fail('Informe início e fim da reunião.'); end if; if t <= app.now() then perform app.ops_fail('Esta reunião já terminou.'); end if;
    if h is null or not exists (select 1 from public.company_people where id = h and company_id = c.id and active and role <> 'recepcao') then perform app.ops_fail('Escolha o anfitrião desta empresa.'); end if;
    if uid is not null then select * into m from public.e75_meetings where company_id = c.id and ext_uid = uid and state in ('rascunho', 'aprovada') for update; end if;
    if m.id is not null then       -- o mesmo evento de novo: atualiza a reunião, não cria outra
      if seq < m.sequence then perform app.ops_fail('Este arquivo é uma versão mais antiga do evento.'); end if;
      if (m.starts_at, m.ends_at, m.host_id) is distinct from (f, t, h) then k := app.e75_meeting_reset(m.id, 'rascunho', 'Horário ou anfitrião alterado. Aprove de novo.'); end if;
      if app.ops_yes(d, 'remove_absent') then
        for q in select * from public.e75_meeting_people p where p.meeting_id = m.id and p.state <> 'cancelado' and not exists (select 1 from jsonb_array_elements(d->'rows') e where app.norm_text(app.ops_cell(e->>'name')) = app.norm_text(p.name)) loop
          update public.visitor_passes set status = 'revoked', revoked_at = now() where id = q.pass_id and status = 'active'; update public.e75_meeting_people set state = 'cancelado' where id = q.id; end loop; end if;
      insert into public.e75_meeting_people (tenant_id, meeting_id, name, org, doc4) select p_tenant, m.id, l.name, l.org, l.doc4 from app.e75_meeting_lines(c.id, d->'rows', f, t, m.id) l where l.result in ('ok', 'em_outra_reuniao'); get diagnostics n = row_count;
      update public.e75_meetings set starts_at = f, ends_at = t, host_id = h, sequence = seq, title = app.ops_s(d, 'title', 3, 120, 'Assunto') where id = m.id returning * into m;
    else
      insert into public.e75_meetings (id, tenant_id, company_id, title, host_id, starts_at, ends_at, source, ext_uid, sequence, took_seconds, created_by, created_at) values (p_id, p_tenant, c.id, app.ops_s(d, 'title', 3, 120, 'Assunto'), h, f, t, app.ops_in(d, 'source', array['lista', 'agenda'], 'lista'), uid, seq, least(greatest(app.ops_n(d, 'took_seconds', 0, 1000000, 0), 0), 7200)::int, auth.uid(), app.now()) returning * into m;
      insert into public.e75_meeting_people (tenant_id, meeting_id, name, org, doc4) select p_tenant, m.id, l.name, l.org, l.doc4 from app.e75_meeting_lines(c.id, d->'rows', f, t, null) l where l.result in ('ok', 'em_outra_reuniao'); get diagnostics n = row_count;
      if n = 0 then perform app.ops_fail('Nenhum participante válido. Confira a prévia.'); end if;
    end if;
    if (select count(*) from public.e75_meeting_people where meeting_id = m.id and state <> 'cancelado') > 200 then perform app.ops_fail('Limite de 200 participantes por reunião.'); end if;
    select user_id into hu from public.company_people where id = h; if hu is distinct from auth.uid() then perform app.ops_notify(p_tenant, hu, 'Reunião aguardando você', 'Há uma lista de visitantes para conferir e aprovar.'); end if;
    return jsonb_build_object('id', m.id, 'state', m.state, 'added', n, 'skipped', jsonb_array_length(d->'rows') - n, 'passes_revoked', k);
  end if;
  select * into m from public.e75_meetings where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; rl := app.company_role(p_tenant, m.company_id); mine := coalesce(app.e75_is_host(m), false);
  if m.id is null or not (app.is_staff(p_tenant) or rl in ('responsavel', 'recepcao') or mine) then raise exception 'Reunião não encontrada.' using errcode = 'P0002'; end if;
  if m.state in ('recusada', 'cancelada') then perform app.ops_fail('Reunião já encerrada.'); end if;
  if p_action = 'cancel' then return jsonb_build_object('passes_revoked', app.e75_meeting_reset(m.id, 'cancelada', coalesce(app.ops_s(d, 'reason', 0, 300, 'Motivo'), 'Cancelada')), 'id', m.id, 'state', 'cancelada'); end if;
  if p_action = 'person_cancel' then
    select * into q from public.e75_meeting_people where meeting_id = m.id and id = app.ops_id(d, 'person_id') and state <> 'cancelado' for update; if not found then perform app.ops_fail('Participante não encontrado.'); end if;
    update public.visitor_passes set status = 'revoked', revoked_at = now() where id = q.pass_id and status = 'active'; update public.e75_meeting_people set state = 'cancelado' where id = q.id; return jsonb_build_object('id', m.id, 'state', m.state);
  end if;
  if p_action = 'badge' then
    select * into q from public.e75_meeting_people where meeting_id = m.id and id = app.ops_id(d, 'person_id') and state = 'aprovado' for update; if not found then perform app.ops_fail('Só participante aprovado recebe crachá.'); end if;
    select * into v from public.visitor_visits where pass_id = q.pass_id and checked_out_at is null and not denied order by checked_in_at desc limit 1; if not found then perform app.ops_fail('Registre a entrada antes de entregar o crachá.'); end if;
    if exists (select 1 from public.badges where id = q.badge_id and state = 'ativo') then perform app.ops_fail('Este participante já está com um crachá.'); end if;
    r := app.companies_do(p_tenant, 'badge', jsonb_build_object('company_id', m.company_id, 'holder', q.name, 'kind', 'visitante', 'visit_id', v.id, 'valid_until', greatest(m.ends_at, app.now() + interval '1 hour')), p_id); update public.e75_meeting_people set badge_id = p_id where id = q.id; return r;
  end if;
  if m.ends_at <= app.now() then perform app.ops_fail('Esta reunião já terminou.'); end if;
  if p_action = 'edit' then
    f := coalesce(f, m.starts_at); t := coalesce(t, m.ends_at); h := coalesce(h, m.host_id); if t <= app.now() then perform app.ops_fail('O novo horário já passou.'); end if;
    if h is null or not exists (select 1 from public.company_people where id = h and company_id = m.company_id and active and role <> 'recepcao') then perform app.ops_fail('Escolha o anfitrião desta empresa.'); end if;
    if (m.starts_at, m.ends_at, m.host_id) is distinct from (f, t, h) then k := app.e75_meeting_reset(m.id, 'rascunho', 'Horário ou anfitrião alterado. Aprove de novo.'); end if;
    update public.e75_meetings set starts_at = f, ends_at = t, host_id = h, title = coalesce(app.ops_s(d, 'title', 0, 120, 'Assunto'), title) where id = m.id returning * into m; return jsonb_build_object('id', m.id, 'state', m.state, 'passes_revoked', k);
  elsif p_action = 'people_add' then
    insert into public.e75_meeting_people (tenant_id, meeting_id, name, org, doc4) select p_tenant, m.id, l.name, l.org, l.doc4 from app.e75_meeting_lines(m.company_id, d->'rows', m.starts_at, m.ends_at, m.id) l where l.result in ('ok', 'em_outra_reuniao'); get diagnostics n = row_count;
    if (select count(*) from public.e75_meeting_people where meeting_id = m.id and state <> 'cancelado') > 200 then perform app.ops_fail('Limite de 200 participantes por reunião.'); end if; if n = 0 then perform app.ops_fail('Ninguém novo para incluir.'); end if; return jsonb_build_object('id', m.id, 'state', m.state, 'added', n);
  elsif p_action in ('approve', 'refuse', 'reissue') then
    perform app.require(mine or rl = 'responsavel', 'Somente o anfitrião ou quem responde pela empresa aprova.');
    if p_action = 'refuse' then return jsonb_build_object('passes_revoked', app.e75_meeting_reset(m.id, 'recusada', app.ops_s(d, 'reason', 4, 300, 'Motivo')), 'id', m.id, 'state', 'recusada'); end if;
    perform app.require_module(p_tenant, 'visitors'); perform app.require_module(p_tenant, 'business');
    select x.unit_id into u from public.company_rooms x where x.company_id = m.company_id and x.active order by app.ops_window_ok(x.weekdays, x.time_from, x.time_until, m.starts_at at time zone (select timezone from public.tenants where id = p_tenant)) desc limit 1; if u is null then perform app.ops_fail('Vincule uma sala à empresa antes.'); end if;
    for q in select * from public.e75_meeting_people p where p.meeting_id = m.id and ((p_action = 'approve' and p.state = 'rascunho') or (p_action = 'reissue' and p.state = 'aprovado' and p.id = app.ops_id(d, 'person_id') and not exists (select 1 from public.visitor_visits w where w.pass_id = p.pass_id and not w.denied))) order by p.name for update loop
      update public.visitor_passes set status = 'revoked', revoked_at = now() where id = q.pass_id and status = 'active';
      r := app.grant_pass(p_tenant, u, q.name, 'visita', m.starts_at - interval '1 hour', m.ends_at, 1, 'company', m.company_id); update public.visitor_passes set document_last4 = q.doc4 where id = (r->>'pass_id')::uuid;
      update public.e75_meeting_people set state = 'aprovado', pass_id = (r->>'pass_id')::uuid where id = q.id; out := out || jsonb_build_object('name', q.name, 'qr', r->>'qr'); n := n + 1;
    end loop;
    if n = 0 then perform app.ops_fail('Não há participante aguardando aprovação.'); end if;
    if p_action = 'approve' then update public.e75_meetings set state = 'aprovada', note = null, approved_by = auth.uid(), approved_at = app.now() where id = m.id; end if; return jsonb_build_object('id', m.id, 'state', 'aprovada', 'approved', n, 'secret', out);
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- S5 · calendário de temporada. Lê, compara e pede revisão. Quem decide é o anfitrião; estadia, convite e revogação são os de Temporada.
-- Fonte sincronizada só existe com app.config 'calendar_sync' = {"hosts":["exemplo.com"],"timeout_ms":8000,"max_bytes":262144}. Ausente = desligada.
-- -----------------------------------------------------------------------------
create table public.e75_calendars (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null, host uuid references auth.users(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 60), kind text not null check (kind in ('arquivo', 'fonte')), host_name text check (length(host_name) <= 120),
  auto_revoke boolean not null default false, state text not null default 'ativa' check (state in ('ativa', 'encerrada')), last_try_at timestamptz, last_ok_at timestamptz, last_error text check (last_error in ('tempo', 'tamanho', 'bloqueado', 'formato', 'falha')), fails int not null default 0, last_hash text check (length(last_hash) <= 64), next_at timestamptz, created_at timestamptz not null default now(),
  unique (tenant_id, id), foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create index e75_calendars_unit_idx on public.e75_calendars (tenant_id, unit_id);
create index e75_calendars_due_idx on public.e75_calendars (next_at) where kind = 'fonte' and state = 'ativa';
-- O endereço completo fica fora do alcance da API: nem a chave de serviço lê a tabela, só a rotina abaixo.
create table app.e75_calendar_links (calendar_id uuid primary key references public.e75_calendars(id) on delete cascade, url text not null check (length(url) <= 1000));
revoke all on app.e75_calendar_links from public, anon, authenticated, service_role;
create table public.e75_calendar_events (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, calendar_id uuid not null, uid text not null check (length(uid) between 1 and 255), rid text not null default '' check (length(rid) <= 40), seq int not null default 0, stamp timestamptz, status text not null check (status in ('confirmado', 'tentativo', 'cancelado')),
  title text check (length(title) <= 80), all_day boolean not null default false, starts_at timestamptz not null, ends_at timestamptz not null, day_in date not null, day_out date not null, missing boolean not null default false, stay_id uuid, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (calendar_id, uid, rid), unique (tenant_id, id), foreign key (tenant_id, calendar_id) references public.e75_calendars (tenant_id, id) on delete cascade, foreign key (tenant_id, stay_id) references public.stays (tenant_id, id) on delete set null (stay_id)
);
create table public.e75_calendar_reviews (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, event_id uuid not null, kind text not null check (kind in ('novo', 'horario', 'cancelado', 'ausente')), before jsonb, after jsonb,
  state text not null default 'pendente' check (state in ('pendente', 'aceita', 'mantida', 'substituida', 'aplicada')), created_at timestamptz not null default now(), decided_at timestamptz, decided_by uuid references auth.users(id) on delete set null,
  foreign key (tenant_id, event_id) references public.e75_calendar_events (tenant_id, id) on delete cascade
);
create unique index e75_calendar_reviews_open_uq on public.e75_calendar_reviews (event_id) where state = 'pendente';
create index e75_calendar_reviews_tenant_idx on public.e75_calendar_reviews (tenant_id, created_at desc);

create function app.e75_cal_cfg() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare j jsonb;
begin
  j := (select value::jsonb from app.config where key = 'calendar_sync'); if jsonb_typeof(j->'hosts') is distinct from 'array' or jsonb_array_length(j->'hosts') = 0 then return null; end if;
  return jsonb_build_object('hosts', j->'hosts', 'timeout_ms', least(greatest(coalesce((j->>'timeout_ms')::int, 8000), 1000), 15000), 'max_bytes', least(greatest(coalesce((j->>'max_bytes')::int, 262144), 1024), 1048576));
exception when others then return null; end $$;       -- configuração ilegível vale como desligada
create function app.e75_stay_live(p_stay uuid) returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from public.stays s where s.id = p_stay and s.state in ('pendente', 'aprovada') and s.ends_at > app.now()) $$;
-- Eventos recebidos já lidos (navegador ou rotina do servidor). Dias no fuso do condomínio; dia inteiro usa o fim exclusivo do iCalendar.
create function app.e75_cal_rows(p_tenant uuid, p_events jsonb) returns table (uid text, rid text, seq int, stamp timestamptz, status text, title text, all_day boolean, starts_at timestamptz, ends_at timestamptz, day_in date, day_out date) language plpgsql stable security definer set search_path = '' as $$
declare e jsonb; z text := (select timezone from public.tenants where id = p_tenant);
begin
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) > 200 or length(p_events::text) > 150000 then raise exception 'Calendário fora do limite de 200 eventos.' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(p_events) loop
    uid := app.ops_s(e, 'uid', 1, 255, 'Identificador do evento'); rid := coalesce(left(e->>'rid', 40), ''); seq := app.ops_n(e, 'seq', 0, 1000000000, 0)::int; stamp := app.ops_t(e, 'stamp'); status := app.ops_in(e, 'status', array['confirmado', 'tentativo', 'cancelado'], 'confirmado'); all_day := app.ops_yes(e, 'all_day');
    title := left(nullif(btrim(regexp_replace(coalesce(e->>'title', ''), '(https?:\S+|\S+@\S+|\+?\d[\d\s().-]{6,}\d)', '', 'gi')), ''), 80);
    if all_day then day_in := app.ops_day(e, 'start'); day_out := app.ops_day(e, 'end'); starts_at := day_in::timestamp at time zone z; ends_at := day_out::timestamp at time zone z;
    else starts_at := app.ops_t(e, 'start'); ends_at := app.ops_t(e, 'end'); day_in := (starts_at at time zone z)::date; day_out := (ends_at at time zone z)::date; end if;
    if starts_at is null or ends_at is null or ends_at <= starts_at or ends_at > starts_at + interval '400 days' then raise exception 'Evento com início ou fim inválido.' using errcode = '22023'; end if;
    return next;
  end loop;
end $$;
-- Comparação por UID, ocorrência e versão. Versão mais antiga nunca vence. Cancelar a série inteira alcança todas as ocorrências.
create function app.e75_cal_diff(p_tenant uuid, p_calendar uuid, p_events jsonb, p_full boolean) returns table (event_id uuid, uid text, rid text, seq int, stamp timestamptz, status text, title text, all_day boolean, starts_at timestamptz, ends_at timestamptz, day_in date, day_out date, was jsonb, stay_id uuid, result text) language sql stable security definer set search_path = '' as $$
  with r as (select distinct on (x.uid, x.rid) x.* from app.e75_cal_rows(p_tenant, p_events) x order by x.uid, x.rid, x.seq desc, x.stamp desc nulls last),
  series as (select r.uid, r.seq, r.stamp from r where r.rid = '' and r.status = 'cancelado'),
  e as (select ev.* from public.e75_calendar_events ev where ev.calendar_id = p_calendar)
  select e.id, r.uid, r.rid, r.seq, r.stamp, r.status, r.title, r.all_day, r.starts_at, r.ends_at, r.day_in, r.day_out, case when e.id is not null then jsonb_build_object('starts_at', e.starts_at, 'ends_at', e.ends_at, 'day_in', e.day_in, 'day_out', e.day_out, 'status', e.status) end, e.stay_id,
    case when e.id is null then case when r.status = 'cancelado' then 'ignorado' when r.ends_at <= app.now() then 'passado' when r.day_out <= r.day_in then 'sem_pernoite' else 'novo' end
      when r.seq < e.seq or (r.seq = e.seq and r.stamp < e.stamp) then 'antiga' when r.status = 'cancelado' then case when e.status = 'cancelado' then 'igual' else 'cancelado' end
      when e.status = 'cancelado' or (r.starts_at, r.ends_at) is distinct from (e.starts_at, e.ends_at) then case when r.day_out <= r.day_in and not app.e75_stay_live(e.stay_id) then 'sem_pernoite' else 'alterado' end else 'igual' end      -- com estadia vigente, perder o pernoite é mudança para revisar
    from r left join e on e.uid = r.uid and e.rid = r.rid
  union all
  select e.id, e.uid, e.rid, coalesce(s.seq, e.seq), coalesce(s.stamp, e.stamp), case when s.uid is not null then 'cancelado' else e.status end, e.title, e.all_day, e.starts_at, e.ends_at, e.day_in, e.day_out, jsonb_build_object('starts_at', e.starts_at, 'ends_at', e.ends_at, 'day_in', e.day_in, 'day_out', e.day_out, 'status', e.status), e.stay_id, case when s.uid is not null then 'cancelado' else 'ausente' end
    from e left join series s on s.uid = e.uid and s.seq >= e.seq where not exists (select 1 from r where r.uid = e.uid and r.rid = e.rid) and e.status <> 'cancelado' and (s.uid is not null or (p_full and not e.missing and e.ends_at > app.now()))
$$;
-- Sobreposição na mesma unidade: outro evento importado ou estadia vigente que não seja a deste evento.
create function app.e75_cal_overlap(p_tenant uuid, p_unit uuid, p_uid text, p_rid text, p_stay uuid, p_in date, p_out date) returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x), '[]'::jsonb) from (
    select format('%s, %s a %s', c.name, to_char(e.day_in, 'DD/MM'), to_char(e.day_out, 'DD/MM')) x from public.e75_calendar_events e join public.e75_calendars c on c.id = e.calendar_id and c.state = 'ativa' where c.tenant_id = p_tenant and c.unit_id = p_unit and e.status <> 'cancelado' and not e.missing and (e.uid, e.rid) is distinct from (p_uid, p_rid) and e.day_in < p_out and e.day_out > p_in
    union select format('Estadia de %s a %s', to_char(s.checkin_day, 'DD/MM'), to_char(s.checkout_day, 'DD/MM')) from public.stays s where s.tenant_id = p_tenant and s.unit_id = p_unit and s.state in ('pendente', 'aprovada') and s.ends_at > app.now() and s.id is distinct from p_stay and s.checkin_day < p_out and s.checkout_day > p_in) y
$$;
create function app.e75_stay_cancel(p_tenant uuid, p_stay uuid, p_note text) returns int language plpgsql security definer set search_path = '' as $$
begin
  update public.stays set state = 'cancelada', note = p_note where tenant_id = p_tenant and id = p_stay and state in ('pendente', 'aprovada'); return app.end_origin(p_tenant, 'stay', p_stay);
end $$;
-- Grava a leitura. Nunca cria estadia nem convite e nunca muda datas: só abre revisão. A única ação própria é encerrar, quando o anfitrião deixou isso autorizado.
create function app.e75_cal_apply(c public.e75_calendars, p_events jsonb, p_full boolean) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r record; e uuid; live boolean; n int := 0; m int := 0; now_ jsonb; k text;
begin
  for r in select * from app.e75_cal_diff(c.tenant_id, c.id, p_events, p_full) loop
    e := r.event_id; live := app.e75_stay_live(r.stay_id); now_ := jsonb_build_object('starts_at', r.starts_at, 'ends_at', r.ends_at, 'day_in', r.day_in, 'day_out', r.day_out, 'status', r.status);
    if r.result = 'igual' then
      update public.e75_calendar_events set seq = r.seq, stamp = coalesce(r.stamp, stamp), missing = false where id = e; update public.e75_calendar_reviews set state = 'substituida', decided_at = app.now() where event_id = e and state = 'pendente' and kind = 'ausente'; continue;
    elsif r.result = 'sem_pernoite' and e is not null then      -- nada autorizado e deixou de ter pernoite: a sugestão antiga não pode mais ser aceita
      update public.e75_calendar_events set seq = r.seq, stamp = r.stamp, status = r.status, title = r.title, all_day = r.all_day, starts_at = r.starts_at, ends_at = r.ends_at, day_in = r.day_in, day_out = r.day_out, missing = false, updated_at = app.now() where id = e;
      update public.e75_calendar_reviews set state = 'substituida', decided_at = app.now() where event_id = e and state = 'pendente'; continue;
    elsif r.result not in ('novo', 'alterado', 'cancelado', 'ausente') then continue; end if;
    if r.result = 'novo' then insert into public.e75_calendar_events (tenant_id, calendar_id, uid, rid, seq, stamp, status, title, all_day, starts_at, ends_at, day_in, day_out, created_at, updated_at) values (c.tenant_id, c.id, r.uid, r.rid, r.seq, r.stamp, r.status, r.title, r.all_day, r.starts_at, r.ends_at, r.day_in, r.day_out, app.now(), app.now()) returning id into e;
    else update public.e75_calendar_events set seq = r.seq, stamp = r.stamp, status = r.status, title = r.title, all_day = r.all_day, starts_at = r.starts_at, ends_at = r.ends_at, day_in = r.day_in, day_out = r.day_out, missing = r.result = 'ausente', updated_at = app.now() where id = e; end if;
    update public.e75_calendar_reviews set state = 'substituida', decided_at = app.now() where event_id = e and state = 'pendente';
    k := case r.result when 'alterado' then case when live then 'horario' else 'novo' end else r.result end;
    if r.result in ('cancelado', 'ausente') and not live then continue; end if;       -- nada foi autorizado: só some da lista
    if r.result = 'cancelado' and c.auto_revoke then
      perform app.e75_stay_cancel(c.tenant_id, r.stay_id, 'Reserva cancelada no calendário'); insert into public.e75_calendar_reviews (tenant_id, event_id, kind, before, after, state, created_at, decided_at) values (c.tenant_id, e, 'cancelado', r.was, now_, 'aplicada', app.now(), app.now()); m := m + 1; continue;
    end if;
    insert into public.e75_calendar_reviews (tenant_id, event_id, kind, before, after, created_at) values (c.tenant_id, e, k, r.was, now_, app.now()); n := n + 1;
  end loop;
  if n + m > 0 and c.host is distinct from auth.uid() then perform app.ops_notify(c.tenant_id, c.host, 'Calendário para revisar', 'Há mudanças no calendário aguardando sua decisão.'); end if;
  return jsonb_build_object('reviews', n, 'revoked', m);
end $$;

-- Saiu da unidade: os calendários da pessoa param de ser lidos e deixam de contar para quem chega.
create function app.e75_calendar_host_left() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from app.e75_calendar_links l using public.e75_calendars c where c.id = l.calendar_id and c.unit_id = new.unit_id and c.host = new.user_id;
  update public.e75_calendars set state = 'encerrada', next_at = null where unit_id = new.unit_id and host = new.user_id and state = 'ativa'; return null;
end $$;
create trigger e75_calendar_host_left after update of status on public.unit_memberships for each row when (old.status = 'active' and new.status <> 'active') execute function app.e75_calendar_host_left();
revoke all on function app.e75_calendar_host_left() from public, anon, authenticated;

insert into app.ops_areas values ('calendar_review', 'calendar_review', 'member', '{end,cancel_stay,dismiss}');
create function app.calendar_review_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare st boolean := app.is_staff(p_tenant); mgr boolean := app.has_perm(p_tenant, 'approve'); q jsonb := p_args->'preview'; c public.e75_calendars; u uuid; cfg jsonb := app.e75_cal_cfg();
begin
  if jsonb_typeof(q) = 'object' then       -- prévia: só leitura
    if app.ops_id(q, 'calendar_id') is not null then select * into c from public.e75_calendars where tenant_id = p_tenant and id = app.ops_id(q, 'calendar_id') and state = 'ativa'; end if; u := coalesce(c.unit_id, app.ops_unit(p_tenant, q, 'unit_id')); perform app.require(app.is_unit_member(p_tenant, u), 'Somente quem é da unidade lê calendários.');
    return jsonb_build_object('preview', (select coalesce(jsonb_agg(jsonb_build_object('uid', r.uid, 'rid', r.rid, 'seq', r.seq, 'title', r.title, 'status', r.status, 'day_in', r.day_in, 'day_out', r.day_out, 'was', r.was, 'result', r.result, 'stay', app.e75_stay_live(r.stay_id),
        'overlap', case when r.result in ('novo', 'alterado') then app.e75_cal_overlap(p_tenant, u, r.uid, r.rid, r.stay_id, r.day_in, r.day_out) || (select coalesce(jsonb_agg('Neste arquivo, ' || to_char(o.day_in, 'DD/MM') || ' a ' || to_char(o.day_out, 'DD/MM')), '[]'::jsonb) from app.e75_cal_rows(p_tenant, q->'events') o where (o.uid, o.rid) is distinct from (r.uid, r.rid) and o.status <> 'cancelado' and o.day_in < r.day_out and o.day_out > r.day_in) else '[]'::jsonb end) order by r.day_in, r.uid), '[]'::jsonb)
      from app.e75_cal_diff(p_tenant, c.id, q->'events', app.ops_yes(q, 'full')) r));
  end if;
  return jsonb_build_object('staff', st, 'units', app.ops_units(p_tenant, true), 'allowed', coalesce((select allowed from public.lodging_rules where tenant_id = p_tenant), false), 'sync', jsonb_build_object('configured', cfg is not null, 'hosts', cfg->'hosts'),
    'calendars', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'unit', app.unit_name(p_tenant, x.unit_id), 'name', x.name, 'kind', x.kind, 'origin', case x.kind when 'fonte' then x.host_name || '/…' else 'Arquivo enviado' end, 'auto_revoke', x.auto_revoke, 'state', x.state, 'last_ok_at', x.last_ok_at, 'last_try_at', x.last_try_at, 'error', x.last_error, 'late', x.state = 'ativa' and x.kind = 'fonte' and coalesce(x.last_ok_at, x.created_at) < app.now() - interval '24 hours', 'mine', app.is_unit_member(p_tenant, x.unit_id),
        'pending', (select count(*) from public.e75_calendar_reviews v join public.e75_calendar_events e on e.id = v.event_id where e.calendar_id = x.id and v.state = 'pendente')) order by x.state, x.created_at), '[]'::jsonb) from public.e75_calendars x where x.tenant_id = p_tenant and (st or (app.is_unit_member(p_tenant, x.unit_id) and app.resident_sees(p_tenant, x.unit_id, x.created_at)))),
    'reviews', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'calendar', x.name, 'unit', app.unit_name(p_tenant, x.unit_id), 'title', case when st then null else e.title end, 'kind', v.kind, 'before', v.before, 'after', v.after, 'state', v.state, 'at', v.created_at, 'decided_at', v.decided_at, 'mine', app.is_unit_member(p_tenant, x.unit_id),
        'stay', (select jsonb_build_object('checkin', s.checkin_day, 'checkout', s.checkout_day, 'state', s.state) from public.stays s where s.id = e.stay_id), 'no_night', e.day_out <= e.day_in, 'widens', v.kind = 'horario' and exists (select 1 from public.stays s where s.id = e.stay_id and (e.day_in < s.checkin_day or e.day_out > s.checkout_day)),
        'overlap', case when v.state = 'pendente' and v.kind in ('novo', 'horario') then app.e75_cal_overlap(p_tenant, x.unit_id, e.uid, e.rid, e.stay_id, e.day_in, e.day_out) else '[]'::jsonb end) order by (v.state <> 'pendente'), e.day_in), '[]'::jsonb)
      from (select * from public.e75_calendar_reviews y where y.tenant_id = p_tenant and (y.state = 'pendente' or y.decided_at > app.now() - interval '30 days') and y.state <> 'substituida' and (st or exists (select 1 from public.e75_calendar_events g join public.e75_calendars k on k.id = g.calendar_id where g.id = y.event_id and k.unit_id = any (app.resident_units(p_tenant)))) order by (y.state = 'pendente') desc, y.created_at desc limit 200) v
      join public.e75_calendar_events e on e.id = v.event_id join public.e75_calendars x on x.id = e.calendar_id and x.state = 'ativa' where st or app.resident_sees(p_tenant, x.unit_id, x.created_at)),
    'metrics', case when mgr then jsonb_build_object('active_after_cancel', (select count(*) from public.e75_calendar_events e where e.tenant_id = p_tenant and (e.status = 'cancelado' or e.missing) and app.e75_stay_live(e.stay_id)), 'expired_active', (select count(*) from public.pass_origins o join public.visitor_passes p on p.id = o.pass_id join public.stays s on s.id = o.origin_id where o.tenant_id = p_tenant and o.origin_type = 'stay' and p.status = 'active' and p.valid_until > app.now() and s.state in ('cancelada', 'encerrada', 'recusada')),
      'avg_hours', (select round((avg(extract(epoch from decided_at - created_at)) / 3600)::numeric, 1) from public.e75_calendar_reviews where tenant_id = p_tenant and state in ('aceita', 'mantida', 'aplicada') and created_at > app.now() - interval '90 days')) end);
end $$;
create function app.calendar_review_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.e75_calendars; v public.e75_calendar_reviews; e public.e75_calendar_events; s public.stays; u uuid; r jsonb := '{}'::jsonb; link text; h text; cfg jsonb; n int := 0;
begin
  if p_action in ('import', 'source_save') then
    if app.ops_id(d, 'calendar_id') is not null then select * into c from public.e75_calendars where tenant_id = p_tenant and id = app.ops_id(d, 'calendar_id') and state = 'ativa' for update; if not found then raise exception 'Calendário não encontrado.' using errcode = 'P0002'; end if; end if;
    u := coalesce(c.unit_id, app.ops_unit(p_tenant, d, 'unit_id')); perform app.require(app.is_unit_member(p_tenant, u), 'Somente quem é da unidade cadastra calendários.');
    if c.id is null and (select count(*) from public.e75_calendars where unit_id = u and state = 'ativa') >= 5 then perform app.ops_fail('Limite de 5 calendários por unidade.'); end if;
    if p_action = 'source_save' then
      cfg := app.e75_cal_cfg(); if cfg is null then perform app.ops_fail('Leitura automática não configurada. Envie o arquivo do calendário.'); end if;
      link := btrim(coalesce(d->>'url', '')); h := lower(substring(link from '^https://([A-Za-z0-9.-]+)/')); if h is null or length(link) > 1000 or link ~ '\s' or not ((cfg->'hosts') ? h) then perform app.ops_fail('Este endereço não está na lista autorizada. Envie o arquivo do calendário.'); end if;
      insert into public.e75_calendars (id, tenant_id, unit_id, host, name, kind, host_name, auto_revoke, next_at, created_at) values (p_id, p_tenant, u, auth.uid(), app.ops_s(d, 'name', 2, 60, 'Nome'), 'fonte', h, app.ops_yes(d, 'auto_revoke'), app.now(), app.now()); insert into app.e75_calendar_links values (p_id, link);
      return jsonb_build_object('id', p_id, 'state', 'ativa');
    end if;
    if c.kind = 'fonte' then perform app.ops_fail('Este calendário é lido da fonte. Crie outro para enviar arquivos.'); end if;
    if c.id is null then insert into public.e75_calendars (id, tenant_id, unit_id, host, name, kind, auto_revoke, created_at) values (p_id, p_tenant, u, auth.uid(), app.ops_s(d, 'name', 2, 60, 'Nome'), 'arquivo', app.ops_yes(d, 'auto_revoke'), app.now()) returning * into c; end if;
    r := app.e75_cal_apply(c, d->'events', app.ops_yes(d, 'full')); update public.e75_calendars set last_ok_at = app.now(), last_try_at = app.now(), last_error = null where id = c.id; return r || jsonb_build_object('id', c.id, 'state', 'lido');
  elsif p_action in ('end', 'auto_revoke') then
    select * into c from public.e75_calendars where tenant_id = p_tenant and id = app.ops_id(d, 'id') and state = 'ativa' for update; if not found or not (app.is_unit_member(p_tenant, c.unit_id) or (p_action = 'end' and app.has_perm(p_tenant, 'approve'))) then raise exception 'Calendário não encontrado.' using errcode = 'P0002'; end if;
    if p_action = 'auto_revoke' then update public.e75_calendars set auto_revoke = app.ops_yes(d, 'auto_revoke') where id = c.id; return jsonb_build_object('id', c.id, 'state', 'ativa'); end if;
    update public.e75_calendars set state = 'encerrada', next_at = null where id = c.id; delete from app.e75_calendar_links where calendar_id = c.id; return jsonb_build_object('id', c.id, 'state', 'encerrada');
  end if;
  -- Mesma ordem de trava da leitura (calendário, depois revisão): duas pessoas e a rotina não se cruzam.
  select x.* into c from public.e75_calendars x join public.e75_calendar_events y on y.calendar_id = x.id join public.e75_calendar_reviews z on z.event_id = y.id where z.tenant_id = p_tenant and z.id = app.ops_id(d, 'id') for update of x;
  if c.id is null or not app.is_unit_member(p_tenant, c.unit_id) then raise exception 'Revisão não encontrada.' using errcode = 'P0002'; end if;
  select * into v from public.e75_calendar_reviews where id = app.ops_id(d, 'id') for update; select * into e from public.e75_calendar_events where id = v.event_id;
  if v.state <> 'pendente' or c.state <> 'ativa' then perform app.ops_fail('Esta mudança já foi tratada ou substituída por outra mais nova.'); end if;
  if p_action = 'dismiss' then update public.e75_calendar_reviews set state = 'mantida', decided_at = app.now(), decided_by = auth.uid() where id = v.id; return jsonb_build_object('id', v.id, 'state', 'mantida'); end if;
  if p_action = 'cancel_stay' then
    if v.kind not in ('cancelado', 'ausente') and not (v.kind = 'horario' and e.day_out <= e.day_in) then perform app.ops_fail('Esta mudança não é um cancelamento.'); end if; n := app.e75_stay_cancel(p_tenant, e.stay_id, 'Reserva cancelada no calendário');
    update public.e75_calendar_reviews set state = 'aceita', decided_at = app.now(), decided_by = auth.uid() where id = v.id; return jsonb_build_object('id', v.id, 'state', 'aceita', 'passes_revoked', n);
  elsif p_action = 'accept' then       -- datas e aprovação seguem as regras de Temporada; o calendário só sugere
    perform app.require_module(p_tenant, 'lodging'); if e.day_out <= e.day_in then perform app.ops_fail('A reserva ficou sem pernoite. Encerre a estadia ou mantenha como está.'); end if;
    if v.kind = 'novo' then r := app.lodging_do(p_tenant, 'open', jsonb_build_object('unit_id', c.unit_id, 'checkin', e.day_in, 'checkout', e.day_out, 'guests', d->'guests'), p_id); update public.e75_calendar_events set stay_id = p_id where id = e.id;
    elsif v.kind = 'horario' then select * into s from public.stays where id = e.stay_id; if (s.checkin_day, s.checkout_day) is distinct from (e.day_in, e.day_out) then r := app.lodging_do(p_tenant, 'change', jsonb_build_object('id', s.id, 'checkin', e.day_in, 'checkout', e.day_out), p_id); end if;
    else perform app.ops_fail('Use Encerrar estadia para um cancelamento.'); end if;
    update public.e75_calendar_reviews set state = 'aceita', decided_at = app.now(), decided_by = auth.uid() where id = v.id; return jsonb_build_object('id', v.id, 'state', 'aceita', 'stay', r->>'state', 'secret', coalesce(r->'secret', '[]'::jsonb));
  end if;
  return null;
end $$;

-- Contrato da fonte sincronizada. Só a rotina do servidor chama. Falha de busca nunca muda estadia, convite ou evento.
create function public.calendar_sources_due(p_limit int default 10) returns jsonb language plpgsql security definer set search_path = '' as $$
declare cfg jsonb := app.e75_cal_cfg(); r jsonb;
begin
  if cfg is null then return '[]'::jsonb; end if;
  with x as (select c.id from public.e75_calendars c where c.kind = 'fonte' and c.state = 'ativa' and c.next_at <= app.now() and (cfg->'hosts') ? c.host_name and app.module_enabled(c.tenant_id, 'calendar_review') and exists (select 1 from public.unit_memberships m where m.tenant_id = c.tenant_id and m.unit_id = c.unit_id and m.user_id = c.host and m.status = 'active') order by c.next_at limit least(greatest(p_limit, 1), 50) for update skip locked),
    y as (update public.e75_calendars c set next_at = app.now() + interval '15 minutes', last_try_at = app.now() from x where c.id = x.id returning c.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'url', l.url, 'host', y.host_name, 'timezone', t.timezone, 'timeout_ms', cfg->'timeout_ms', 'max_bytes', cfg->'max_bytes')), '[]'::jsonb) into r from y join app.e75_calendar_links l on l.calendar_id = y.id join public.tenants t on t.id = y.tenant_id;
  return r;
end $$;
create function public.calendar_reconcile(p_calendar uuid, p_result text, p_events jsonb default null, p_hash text default null) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.e75_calendars; r jsonb := '{}'::jsonb; res text := coalesce(p_result, 'falha');
begin
  select * into c from public.e75_calendars where id = p_calendar and kind = 'fonte' and state = 'ativa' for update; if not found then return '{"state":"ignorado"}'; end if;
  if not app.module_enabled(c.tenant_id, 'calendar_review') or not exists (select 1 from public.unit_memberships m where m.unit_id = c.unit_id and m.user_id = c.host and m.status = 'active') then return '{"state":"pausado"}'; end if;
  if res = 'ok' and (p_hash is null or p_hash is distinct from c.last_hash) then
    begin r := app.e75_cal_apply(c, p_events, true); exception when others then res := 'formato'; end;
  end if;
  if res = 'ok' then update public.e75_calendars set last_ok_at = app.now(), last_try_at = app.now(), last_error = null, fails = 0, last_hash = left(p_hash, 64), next_at = app.now() + interval '3 hours' where id = c.id; return r || '{"state":"lido"}'; end if;
  update public.e75_calendars set last_try_at = app.now(), last_error = case when res in ('tempo', 'tamanho', 'bloqueado', 'formato') then res else 'falha' end, fails = fails + 1, next_at = app.now() + least(interval '1 hour' * power(2, least(fails, 5)), interval '24 hours') where id = c.id;
  if c.last_error is null then perform app.ops_notify(c.tenant_id, c.host, 'Calendário sem atualização', 'A última leitura falhou. As autorizações atuais não mudaram.'); end if;
  return jsonb_build_object('state', 'falha', 'error', res);
end $$;
revoke all on function public.calendar_sources_due(int), public.calendar_reconcile(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.calendar_sources_due(int), public.calendar_reconcile(uuid, text, jsonb, text) to service_role;

-- -----------------------------------------------------------------------------
-- S8 · credencial de tarefa. Uma pessoa por ordem de serviço, com autorização da administração. O convite continua sendo o da própria ordem.
-- -----------------------------------------------------------------------------
create table public.e75_task_credentials (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, order_id uuid not null, supplier_id uuid not null, unit_id uuid not null, person text not null check (length(btrim(person)) between 2 and 120), doc4 text check (doc4 ~ '^[0-9A-Za-z]{4}$'), place text not null check (length(btrim(place)) between 2 and 120),
  window_from timestamptz not null, window_until timestamptz not null, state text not null default 'pendente' check (state in ('pendente', 'aprovada', 'recusada', 'substituida', 'encerrada', 'vencida')), pass_id uuid references public.visitor_passes(id) on delete set null, replaces uuid references public.e75_task_credentials(id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null, requested_at timestamptz not null default now(), approved_by uuid references auth.users(id) on delete set null, approved_at timestamptz, ended_at timestamptz, end_reason text check (length(end_reason) <= 300),
  check (window_until > window_from and window_until <= window_from + interval '3 days'), foreign key (tenant_id, order_id) references public.work_orders (tenant_id, id) on delete cascade, foreign key (tenant_id, supplier_id) references public.suppliers (tenant_id, id) on delete cascade, foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create unique index e75_task_credentials_live_uq on public.e75_task_credentials (order_id) where state in ('pendente', 'aprovada');
create index e75_task_credentials_tenant_idx on public.e75_task_credentials (tenant_id, requested_at desc);
create index e75_task_credentials_due_idx on public.e75_task_credentials (window_until) where state in ('pendente', 'aprovada');
-- Encerra a credencial viva da ordem e o convite dela. O final do documento sai junto: não vira cadastro de profissionais.
create function app.e75_task_close(p_tenant uuid, p_order uuid, p_state text, p_reason text) returns int language plpgsql security definer set search_path = '' as $$
begin
  update public.e75_task_credentials set state = p_state, ended_at = app.now(), end_reason = left(p_reason, 300), doc4 = null where tenant_id = p_tenant and order_id = p_order and state in ('pendente', 'aprovada'); return app.end_origin(p_tenant, 'work_order', p_order);
end $$;
-- Ordem concluída, cancelada ou com outro fornecedor: a credencial cai, por qualquer caminho e mesmo com o módulo pausado.
create function app.e75_task_order_changed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.state in ('concluida', 'cancelada') and old.state not in ('concluida', 'cancelada') then
    if exists (select 1 from public.e75_task_credentials where order_id = new.id and state in ('pendente', 'aprovada')) then perform app.e75_task_close(new.tenant_id, new.id, 'encerrada', case new.state when 'concluida' then 'Ordem concluída' else 'Ordem cancelada' end); end if;
  elsif new.supplier_id is distinct from old.supplier_id and exists (select 1 from public.e75_task_credentials where order_id = new.id and state in ('pendente', 'aprovada') and supplier_id is distinct from new.supplier_id) then perform app.e75_task_close(new.tenant_id, new.id, 'encerrada', 'Fornecedor da ordem alterado'); end if;
  return null;
end $$;
create trigger e75_task_order_changed after update of state, supplier_id on public.work_orders for each row execute function app.e75_task_order_changed();
-- Ordem que já passou por credencial de tarefa só recebe convite pela aprovação: agendar direto não contorna a administração.
create function app.e75_task_pass_guard() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.e75_task', true), '') <> new.origin_id::text and exists (select 1 from public.e75_task_credentials where tenant_id = new.tenant_id and order_id = new.origin_id) then
    if app.module_enabled(new.tenant_id, 'task_credential') then raise exception 'Esta ordem usa credencial de tarefa. Troque ou aprove o profissional em Credencial de tarefa.' using errcode = 'P0001'; end if;
    update public.e75_task_credentials set state = 'encerrada', ended_at = app.now(), end_reason = 'Agendada direto na ordem', doc4 = null where order_id = new.origin_id and state in ('pendente', 'aprovada');
  end if;
  return new;
end $$;
create trigger e75_task_pass_guard before insert on public.pass_origins for each row when (new.origin_type = 'work_order') execute function app.e75_task_pass_guard();

insert into app.ops_areas values ('task_credential', 'task_credential', 'staff', '{end,refuse}');
create function app.task_credential_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('can_manage', app.has_perm(p_tenant, 'settings'), 'units', app.ops_units(p_tenant, false), 'suppliers', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name), '[]'::jsonb) from public.suppliers s where s.tenant_id = p_tenant and s.active),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'title', w.title, 'supplier_id', w.supplier_id, 'supplier', s.name, 'place', coalesce(nullif(concat_ws(', ', a.name, a.place), ''), 'Área comum'), 'state', w.state) order by w.created_at desc), '[]'::jsonb) from (select * from public.work_orders o where o.tenant_id = p_tenant and (o.state in ('aprovada', 'agendada') or (o.state = 'aberta' and o.priority = 'urgente'))
        and not exists (select 1 from public.e75_task_credentials c where c.order_id = o.id and c.state in ('pendente', 'aprovada') and c.window_until > app.now()) order by o.created_at desc limit 60) w left join public.assets a on a.id = w.asset_id left join public.suppliers s on s.id = w.supplier_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'order_id', c.order_id, 'order', w.title, 'order_state', w.state, 'supplier', s.name, 'unit', app.unit_name(p_tenant, c.unit_id), 'person', c.person, 'doc4', c.doc4, 'place', c.place, 'window_from', c.window_from, 'window_until', c.window_until, 'state', case when c.state in ('pendente', 'aprovada') and c.window_until <= app.now() then 'vencida' else c.state end,
        'requested_by', app.who(c.requested_by), 'approved_by', app.who(c.approved_by), 'end_reason', c.end_reason, 'swap', c.replaces is not null, 'inside', exists (select 1 from public.visitor_visits v where v.pass_id = c.pass_id and v.checked_out_at is null and not v.denied)) order by (c.state in ('pendente', 'aprovada')) desc, c.window_from desc), '[]'::jsonb)
      from (select * from public.e75_task_credentials k where k.tenant_id = p_tenant and (k.state in ('pendente', 'aprovada') or k.ended_at > app.now() - interval '30 days') order by k.requested_at desc limit 100) c join public.work_orders w on w.id = c.order_id join public.suppliers s on s.id = c.supplier_id),
    'metrics', case when app.is_admin(p_tenant) then jsonb_build_object('left_over', (select count(*) from public.pass_origins o join public.visitor_passes p on p.id = o.pass_id join public.work_orders w on w.id = o.origin_id where o.tenant_id = p_tenant and o.origin_type = 'work_order' and p.status = 'active' and p.valid_until > app.now() and w.state in ('concluida', 'cancelada')),
      'no_owner', (select count(*) from public.visitor_visits v where v.tenant_id = p_tenant and v.kind = 'prestador' and not v.denied and v.pass_id is null and v.grant_id is null and v.checked_in_at > app.now() - interval '30 days')) end)
$$;
create function app.task_credential_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.e75_task_credentials; w public.work_orders; sup uuid; f timestamptz := app.ops_t(d, 'from'); t timestamptz := app.ops_t(d, 'until'); r jsonb; m record; n int := 0;
begin
  if p_action in ('request', 'swap') then perform app.require_module(p_tenant, 'maintenance'); perform app.require_module(p_tenant, 'visitors'); end if;
  if p_action = 'request' then select * into w from public.work_orders where tenant_id = p_tenant and id = app.ops_id(d, 'order_id') for update;
  else select * into c from public.e75_task_credentials where tenant_id = p_tenant and id = app.ops_id(d, 'id'); select * into w from public.work_orders where tenant_id = p_tenant and id = c.order_id for update; select * into c from public.e75_task_credentials where id = c.id for update; end if;
  if w.id is null then perform app.ops_fail('Ordem não encontrada.'); end if;
  if p_action = 'request' then
    if not (w.state in ('aprovada', 'agendada') or (w.state = 'aberta' and w.priority = 'urgente')) then perform app.ops_fail('A ordem precisa estar aprovada e em aberto.'); end if;
    sup := coalesce(w.supplier_id, app.ops_id(d, 'supplier_id')); if sup is null or not exists (select 1 from public.suppliers where tenant_id = p_tenant and id = sup and active) then perform app.ops_fail('Escolha a empresa desta ordem.'); end if;
    f := coalesce(f, app.now()); if t is null or t <= greatest(f, app.now()) or t > f + interval '3 days' then perform app.ops_fail('Janela de até 3 dias, com fim no futuro.'); end if;
    if exists (select 1 from public.e75_task_credentials where order_id = w.id and state in ('pendente', 'aprovada') and window_until > app.now()) then perform app.ops_fail('Esta ordem já tem um profissional. Use Trocar profissional.'); end if;
    n := app.e75_task_close(p_tenant, w.id, 'vencida', 'Janela encerrada');       -- também derruba convite antigo desta ordem
    insert into public.e75_task_credentials (id, tenant_id, order_id, supplier_id, unit_id, person, doc4, place, window_from, window_until, requested_by, requested_at) values (p_id, p_tenant, w.id, sup, app.ops_unit(p_tenant, d, 'unit_id'), app.ops_s(d, 'person', 2, 120, 'Profissional'), upper(nullif(btrim(coalesce(d->>'doc4', '')), '')), app.ops_s(d, 'place', 2, 120, 'Local'), f, t, auth.uid(), app.now()) returning * into c;
  elsif p_action = 'swap' then       -- nada passa de uma pessoa para a outra: convite, documento e aprovação começam do zero
    if c.state not in ('pendente', 'aprovada') or c.window_until <= app.now() then perform app.ops_fail('Credencial já encerrada. Faça um novo pedido.'); end if;
    if app.norm_text(d->>'person') = app.norm_text(c.person) then perform app.ops_fail('Informe outra pessoa.'); end if;
    n := app.e75_task_close(p_tenant, w.id, 'substituida', app.ops_s(d, 'reason', 4, 300, 'Motivo'));
    insert into public.e75_task_credentials (id, tenant_id, order_id, supplier_id, unit_id, person, doc4, place, window_from, window_until, requested_by, requested_at, replaces) values (p_id, p_tenant, w.id, c.supplier_id, c.unit_id, app.ops_s(d, 'person', 2, 120, 'Profissional'), upper(nullif(btrim(coalesce(d->>'doc4', '')), '')), c.place, c.window_from, c.window_until, auth.uid(), app.now(), c.id) returning * into c;
  elsif p_action in ('approve', 'reissue', 'refuse') then
    perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente a administração autoriza.');
    if c.state <> (case p_action when 'reissue' then 'aprovada' else 'pendente' end) then perform app.ops_fail('Pedido já respondido ou encerrado.'); end if;
    if p_action = 'refuse' then perform app.e75_task_close(p_tenant, w.id, 'recusada', app.ops_s(d, 'reason', 4, 300, 'Motivo')); return jsonb_build_object('id', c.id, 'state', 'recusada'); end if;
    if c.window_until <= app.now() then perform app.ops_fail('A janela deste pedido já terminou.'); end if; perform app.require_module(p_tenant, 'maintenance'); perform app.require_module(p_tenant, 'visitors');
    perform set_config('app.e75_task', w.id::text, true);
    r := app.maintenance_do(p_tenant, 'schedule', jsonb_build_object('id', w.id, 'unit_id', c.unit_id, 'person', c.person, 'from', c.window_from, 'until', c.window_until, 'supplier_id', c.supplier_id), p_id); perform set_config('app.e75_task', '', true);
    update public.visitor_passes set document_last4 = c.doc4, notes = left(format('Ordem: %s. Local: %s. Empresa: %s.', w.title, c.place, (select name from public.suppliers where id = c.supplier_id)), 300) where id = (r->>'pass_id')::uuid;
    update public.e75_task_credentials set state = 'aprovada', pass_id = (r->>'pass_id')::uuid, approved_by = auth.uid(), approved_at = app.now() where id = c.id; return jsonb_build_object('id', c.id, 'state', 'aprovada', 'secret', jsonb_build_array(jsonb_build_object('name', c.person, 'qr', r->>'qr')));
  elsif p_action = 'end' then
    if c.state not in ('pendente', 'aprovada') then perform app.ops_fail('Credencial já encerrada.'); end if; return jsonb_build_object('passes_revoked', app.e75_task_close(p_tenant, w.id, 'encerrada', app.ops_s(d, 'reason', 4, 300, 'Motivo')), 'id', c.id, 'state', 'encerrada');
  else return null; end if;
  for m in select user_id from public.tenant_memberships where tenant_id = p_tenant and role = 'admin' and status = 'active' and 'settings' = any (permissions) and user_id <> auth.uid() loop perform app.ops_notify(p_tenant, m.user_id, 'Prestador aguardando autorização', 'Há uma credencial de tarefa para conferir.'); end loop;
  return jsonb_build_object('id', c.id, 'state', 'pendente', 'passes_revoked', n);
end $$;

-- Rotina única do grupo: janela vencida encerra a credencial (e avisa se a pessoa continua dentro) e registros antigos saem pelo mesmo prazo das visitas.
create function app.tick_chegadas() returns int language plpgsql security definer set search_path = '' as $$
declare c record; n int := 0;
begin
  for c in select * from public.e75_task_credentials where state in ('pendente', 'aprovada') and window_until <= app.now() order by window_until limit 200 for update skip locked loop
    if app.module_enabled(c.tenant_id, 'task_credential') and exists (select 1 from public.visitor_visits v where v.pass_id = c.pass_id and v.checked_out_at is null and not v.denied) then perform app.ops_raise(c.tenant_id, 'task.overstay', 'atencao', 'Prestador no local após a janela autorizada', 'work_order', c.order_id, 'task-overstay:' || c.id); end if;
    perform app.e75_task_close(c.tenant_id, c.order_id, 'vencida', 'Janela encerrada'); n := n + 1;
  end loop;
  delete from public.e75_meetings where id in (select m.id from public.e75_meetings m where m.ends_at < app.now() - interval '30 days' and m.ends_at < app.now() - make_interval(days => (app.concierge_cfg(m.tenant_id)).retention_days) limit 200);
  delete from public.e75_task_credentials where id in (select k.id from public.e75_task_credentials k where k.ended_at < app.now() - interval '30 days' and k.ended_at < app.now() - make_interval(days => (app.concierge_cfg(k.tenant_id)).retention_days) limit 200);
  delete from public.e75_calendar_events where id in (select e.id from public.e75_calendar_events e where e.ends_at < app.now() - interval '30 days' and e.ends_at < app.now() - make_interval(days => (app.concierge_cfg(e.tenant_id)).retention_days) limit 200);
  return n;
end $$;
insert into app.ops_ticks values ('tick_chegadas', 72);

select app.ops_seal('e75_arrival_guides', 'e75_arrival_links', 'e75_arrival_marks', 'e75_meetings', 'e75_meeting_people', 'e75_calendars', 'e75_calendar_events', 'e75_calendar_reviews', 'e75_task_credentials');
do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_catalog.pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname = any (array['e75_guide_check', 'e75_pass_sector', 'e75_post_serves', 'e75_guide_posts', 'e75_link_ok', 'e75_is_host', 'e75_meeting_lines', 'e75_meeting_reset', 'e75_company_ended', 'e75_cal_cfg', 'e75_stay_live', 'e75_cal_rows', 'e75_cal_diff', 'e75_cal_overlap', 'e75_stay_cancel', 'e75_cal_apply', 'e75_task_close', 'e75_task_order_changed', 'e75_task_pass_guard']) loop
    execute format('revoke all on function %s from public, anon, authenticated', f); end loop;
end $$;

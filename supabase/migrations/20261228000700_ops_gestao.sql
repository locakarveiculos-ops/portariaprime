-- =============================================================================
-- Entrega 51 · documentos com versão, leitura e aceite (PP-36) e manutenção com alçada e janela do prestador (PP-38).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- PP-36: público definido por setor/bloco/unidade. Recebido, lido e aceito são três registros diferentes.
-- -----------------------------------------------------------------------------
create table public.docs (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, kind text not null check (kind in ('regulamento', 'ata', 'convencao', 'contrato', 'comunicado', 'outro')), title text not null check (length(btrim(title)) between 3 and 140),
  scope text not null check (scope in ('todos', 'setor', 'bloco', 'unidades', 'equipe')), targets text[] not null default '{}' check (cardinality(targets) <= 500), needs_ack boolean not null default false, valid_until timestamptz, state text not null default 'publicado' check (state in ('publicado', 'arquivado')), created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), unique (tenant_id, id),
  check (scope in ('todos', 'equipe') or cardinality(targets) > 0)
);
create table public.doc_versions (id uuid primary key default gen_random_uuid(), tenant_id uuid not null, doc_id uuid not null, number int not null, body text check (length(body) <= 20000), change_note text check (length(change_note) <= 300), audience jsonb not null, published_by uuid references auth.users(id) on delete set null, published_at timestamptz not null default now(), unique (doc_id, number), foreign key (tenant_id, doc_id) references public.docs (tenant_id, id) on delete cascade);
create table public.doc_receipts (version_id uuid not null references public.doc_versions(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, received_at timestamptz not null, read_at timestamptz, accepted_at timestamptz, refused_at timestamptz, primary key (version_id, user_id));
create function app.doc_audience(p_doc public.docs, p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenant_memberships m where m.tenant_id = p_doc.tenant_id and m.user_id = p_user and m.status = 'active' and (m.role = 'admin' or (m.role = 'porteiro' and p_doc.scope in ('todos', 'equipe'))))
    or (p_doc.scope <> 'equipe' and exists (select 1 from public.unit_memberships x join public.units u on u.id = x.unit_id join public.tenant_memberships m on m.tenant_id = x.tenant_id and m.user_id = x.user_id and m.status = 'active' where x.tenant_id = p_doc.tenant_id and x.user_id = p_user and x.status = 'active' and case p_doc.scope when 'todos' then true
      when 'unidades' then u.id::text = any (p_doc.targets) when 'bloco' then coalesce(app.norm_block(u.block), '') = any (select app.norm_block(t) from unnest(p_doc.targets) t) else exists (select 1 from public.unit_sites s where s.unit_id = u.id and s.sector_id::text = any (p_doc.targets)) end))
$$;
-- Quem chegou depois da troca de ocupante continua vendo documentos do condomínio (são da unidade, não do antigo morador).
create function app.doc_visible(p_doc public.docs) returns boolean language sql stable security definer set search_path = '' as $$ select p_doc.state = 'publicado' and (p_doc.valid_until is null or p_doc.valid_until > app.now()) and app.doc_audience(p_doc, auth.uid()) or app.has_perm(p_doc.tenant_id, 'settings') $$;
insert into app.ops_areas values ('documents', 'documents', 'member', array['read', 'accept', 'refuse', 'archive']);
create function app.documents_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare mgr boolean := app.has_perm(p_tenant, 'settings');
begin
  return jsonb_build_object('can_manage', mgr, 'sectors', case when mgr then (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]'::jsonb) from public.sectors where tenant_id = p_tenant and active) end, 'blocks', case when mgr then (select coalesce(jsonb_agg(distinct block), '[]'::jsonb) from public.units where tenant_id = p_tenant and active and block is not null) end, 'units', case when mgr then app.ops_units(p_tenant, false) end,
    -- Histórico: quem pôde consultar aquela versão e o que fez com ela.
    'people', case when mgr and app.ops_id(p_args, 'version_id') is not null then (select coalesce(jsonb_agg(jsonb_build_object('name', app.who(r.user_id), 'received_at', r.received_at, 'read_at', r.read_at, 'accepted_at', r.accepted_at, 'refused_at', r.refused_at) order by app.who(r.user_id)), '[]'::jsonb) from public.doc_receipts r where r.tenant_id = p_tenant and r.version_id = app.ops_id(p_args, 'version_id')) end,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'title', x.title, 'scope', x.scope, 'needs_ack', x.needs_ack, 'valid_until', x.valid_until, 'state', x.state, 'version', v.number, 'version_id', v.id, 'body', v.body, 'change_note', v.change_note, 'published_at', v.published_at, 'files', app.ops_file_list(p_tenant, 'document', v.id, false),
        'mine', (select jsonb_build_object('received_at', r.received_at, 'read_at', r.read_at, 'accepted_at', r.accepted_at, 'refused_at', r.refused_at) from public.doc_receipts r where r.version_id = v.id and r.user_id = auth.uid()),
        'history', (select jsonb_agg(jsonb_build_object('version', h.number, 'at', h.published_at, 'note', h.change_note) || case when mgr then jsonb_build_object('by', app.who(h.published_by), 'audience', h.audience, 'received', (select count(*) from public.doc_receipts r where r.version_id = h.id), 'read', (select count(*) from public.doc_receipts r where r.version_id = h.id and r.read_at is not null), 'accepted', (select count(*) from public.doc_receipts r where r.version_id = h.id and r.accepted_at is not null), 'refused', (select count(*) from public.doc_receipts r where r.version_id = h.id and r.refused_at is not null)) else '{}'::jsonb end order by h.number desc) from public.doc_versions h where h.doc_id = x.id)) order by v.published_at desc), '[]'::jsonb)
      from public.docs x join lateral (select * from public.doc_versions y where y.doc_id = x.id order by y.number desc limit 1) v on true where x.tenant_id = p_tenant and app.doc_visible(x)));
end $$;
create function app.doc_publish(p_doc public.docs, d jsonb, p_version uuid) returns int language plpgsql security definer set search_path = '' as $$
declare n int; m record; c int := 0;
begin
  select coalesce(max(number), 0) + 1 into n from public.doc_versions where doc_id = p_doc.id;
  if app.ops_s(d, 'body', 0, 20000, 'Texto') is null and coalesce(jsonb_array_length(case when jsonb_typeof(d->'files') = 'array' then d->'files' end), 0) = 0 then perform app.ops_fail('Escreva o texto ou anexe o arquivo.'); end if;
  insert into public.doc_versions (id, tenant_id, doc_id, number, body, change_note, audience, published_by, published_at) values (p_version, p_doc.tenant_id, p_doc.id, n, app.ops_s(d, 'body', 0, 20000, 'Texto'), app.ops_s(d, 'change_note', case when n > 1 then 4 else 0 end, 300, 'O que mudou'), jsonb_build_object('scope', p_doc.scope, 'targets', to_jsonb(p_doc.targets)), auth.uid(), app.now()); perform app.ops_attach(p_doc.tenant_id, d, 'document', p_version);
  for m in select distinct user_id from public.tenant_memberships where tenant_id = p_doc.tenant_id and status = 'active' and user_id <> auth.uid() loop
    if app.doc_audience(p_doc, m.user_id) then insert into public.doc_receipts (version_id, user_id, tenant_id, received_at) values (p_version, m.user_id, p_doc.tenant_id, app.now()) on conflict do nothing; perform app.ops_notify(p_doc.tenant_id, m.user_id, 'Documento publicado', 'Há um documento novo do condomínio para você.'); c := c + 1; end if;
  end loop;
  return c;
end $$;
create function app.documents_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare x public.docs; v public.doc_versions; tg text[]; n int;
begin
  if p_action = 'publish' then
    perform app.require(app.has_perm(p_tenant, 'settings')); select coalesce(array_agg(distinct btrim(t)), '{}') into tg from jsonb_array_elements_text(case when jsonb_typeof(d->'targets') = 'array' then d->'targets' else '[]'::jsonb end) t where btrim(t) <> '';
    insert into public.docs (id, tenant_id, kind, title, scope, targets, needs_ack, valid_until, created_by) values (p_id, p_tenant, app.ops_in(d, 'kind', array['regulamento', 'ata', 'convencao', 'contrato', 'comunicado', 'outro']), app.ops_s(d, 'title', 3, 140, 'Título'), app.ops_in(d, 'scope', array['todos', 'setor', 'bloco', 'unidades', 'equipe'], 'todos'), tg, app.ops_yes(d, 'needs_ack'), app.ops_t(d, 'valid_until'), auth.uid()) returning * into x;
    return jsonb_build_object('id', x.id, 'state', 'publicado', 'version', 1, 'recipients', app.doc_publish(x, d, gen_random_uuid()));
  end if;
  select * into x from public.docs where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; if not found or not app.doc_visible(x) then raise exception 'Documento não encontrado.' using errcode = 'P0002'; end if;
  if p_action = 'revise' then perform app.require(app.has_perm(p_tenant, 'settings')); if x.state <> 'publicado' then perform app.ops_fail('Documento arquivado.'); end if; n := app.doc_publish(x, d, p_id); return jsonb_build_object('id', x.id, 'state', 'publicado', 'version', (select number from public.doc_versions where id = p_id), 'recipients', n);
  elsif p_action = 'archive' then perform app.require(app.has_perm(p_tenant, 'settings')); update public.docs set state = 'arquivado' where id = x.id; return jsonb_build_object('id', x.id, 'state', 'arquivado');
  elsif p_action in ('read', 'accept', 'refuse') then
    select * into v from public.doc_versions where doc_id = x.id order by number desc limit 1; if app.ops_n(d, 'version', 1, 10000, v.number) <> v.number then perform app.ops_fail('Há uma versão mais nova. Abra o documento novamente.'); end if; if p_action <> 'read' and not x.needs_ack then perform app.ops_fail('Este documento não pede aceite.'); end if;
    insert into public.doc_receipts as r (version_id, user_id, tenant_id, received_at, read_at) values (v.id, auth.uid(), p_tenant, app.now(), app.now()) on conflict (version_id, user_id) do update set read_at = coalesce(r.read_at, excluded.read_at);
    if p_action <> 'read' then update public.doc_receipts set accepted_at = case p_action when 'accept' then coalesce(accepted_at, app.now()) end, refused_at = case p_action when 'refuse' then app.now() end where version_id = v.id and user_id = auth.uid(); end if; return jsonb_build_object('id', x.id, 'version', v.number, 'state', case p_action when 'read' then 'lido' when 'accept' then 'aceito' else 'recusado' end);
  end if;
  return null;
end $$;
create function app.file_document(p_tenant uuid, p_ref uuid, p_internal boolean) returns boolean language sql stable security definer set search_path = '' as $$ select app.module_enabled(p_tenant, 'documents') and exists (select 1 from public.doc_versions v join public.docs x on x.id = v.doc_id where v.id = p_ref and v.tenant_id = p_tenant and app.doc_visible(x)) $$;
insert into app.ops_file_rules values ('document', 'file_document');

-- -----------------------------------------------------------------------------
-- PP-38: ativos, fornecedores, planos, cotações por alçada e ordem de serviço com janela do prestador
-- -----------------------------------------------------------------------------
create table public.assets (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 100), place text check (length(place) <= 100), device_id uuid, warranty_until date, contract_until date, active boolean not null default true, created_at timestamptz not null default now(), unique (tenant_id, id));
create table public.suppliers (id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, name text not null check (length(btrim(name)) between 2 and 100), phone text check (phone ~ '^\+?\d{10,15}$'), specialty text check (length(specialty) <= 80), active boolean not null default true, unique (tenant_id, id));
create table public.maintenance_plans (id uuid primary key default gen_random_uuid(), tenant_id uuid not null, asset_id uuid not null, title text not null check (length(btrim(title)) between 3 and 120), every_days int not null check (every_days between 1 and 1825), checklist text[] not null default '{}' check (cardinality(checklist) <= 40), next_on date not null, active boolean not null default true, foreign key (tenant_id, asset_id) references public.assets (tenant_id, id) on delete cascade);
create table public.maintenance_limits (tenant_id uuid primary key references public.tenants(id) on delete cascade, limit_cents int not null check (limit_cents between 0 and 1000000000), quotes_required int not null default 1 check (quotes_required between 1 and 5));
create table public.work_orders (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, asset_id uuid, title text not null check (length(btrim(title)) between 3 and 140), detail text check (length(detail) <= 2000), origin text not null check (origin in ('manual', 'plano', 'falha')), dedupe text, occurrences int not null default 1, priority text not null default 'normal' check (priority in ('normal', 'urgente')),
  state text not null default 'aberta' check (state in ('aberta', 'aprovada', 'agendada', 'concluida', 'cancelada')), supplier_id uuid, quote_id uuid, approved_by uuid references auth.users(id) on delete set null, approved_at timestamptz, window_from timestamptz, window_until timestamptz, due_at timestamptz, checklist jsonb not null default '[]'::jsonb, cost_cents int check (cost_cents between 0 and 1000000000), result text check (length(result) <= 1000), warranty_until date,
  created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), closed_at timestamptz, unique (tenant_id, id), foreign key (tenant_id, asset_id) references public.assets (tenant_id, id) on delete set null (asset_id), foreign key (tenant_id, supplier_id) references public.suppliers (tenant_id, id) on delete set null (supplier_id)
);
create unique index work_orders_dedupe_uq on public.work_orders (tenant_id, dedupe) where dedupe is not null and state not in ('concluida', 'cancelada');
create index work_orders_tenant_idx on public.work_orders (tenant_id, created_at desc);
create table public.work_quotes (id uuid primary key default gen_random_uuid(), tenant_id uuid not null, order_id uuid not null, supplier_id uuid not null, amount_cents int not null check (amount_cents between 0 and 1000000000), note text check (length(note) <= 500), created_at timestamptz not null default now(), foreign key (tenant_id, order_id) references public.work_orders (tenant_id, id) on delete cascade, foreign key (tenant_id, supplier_id) references public.suppliers (tenant_id, id) on delete cascade, unique (order_id, supplier_id));
-- Falha repetida do mesmo equipamento soma ocorrência na ordem aberta em vez de abrir outra.
create function app.work_failure(p_tenant uuid, p_key text, p_title text, p_asset uuid default null) returns uuid language plpgsql security definer set search_path = '' as $$
declare v public.work_orders;
begin
  if not app.module_enabled(p_tenant, 'maintenance') then return null; end if;
  insert into public.work_orders as w (tenant_id, asset_id, title, origin, dedupe, priority, due_at, created_at) values (p_tenant, p_asset, left(p_title, 140), 'falha', p_key, 'urgente', app.now() + interval '1 day', app.now()) on conflict (tenant_id, dedupe) where dedupe is not null and state not in ('concluida', 'cancelada') do update set occurrences = w.occurrences + 1 returning * into v;
  if v.occurrences = 1 then perform app.ops_notify(p_tenant, (app.on_duty(p_tenant))[1], 'Falha registrada', 'Uma ordem de serviço foi aberta para um equipamento.'); perform app.emit_event(p_tenant, 'work_order.opened.v1', 'work_order', v.id, jsonb_build_object('order_id', v.id), 'work_order.opened.v1:' || v.id); end if; return v.id;
end $$;
insert into app.ops_areas values ('maintenance', 'maintenance', 'staff', array['finish', 'cancel']);
create function app.maintenance_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('can_manage', app.has_perm(p_tenant, 'settings'), 'limit', (select jsonb_build_object('cents', limit_cents, 'quotes', quotes_required) from public.maintenance_limits where tenant_id = p_tenant), 'units', app.ops_units(p_tenant, false),
    'assets', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'place', a.place, 'warranty_until', a.warranty_until, 'contract_until', a.contract_until, 'in_warranty', a.warranty_until >= app.now()::date, 'open', (select count(*) from public.work_orders w where w.asset_id = a.id and w.state not in ('concluida', 'cancelada'))) order by a.name), '[]'::jsonb) from public.assets a where a.tenant_id = p_tenant and a.active),
    'suppliers', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'phone', phone, 'specialty', specialty) order by name), '[]'::jsonb) from public.suppliers where tenant_id = p_tenant and active),
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'asset', a.name, 'every_days', p.every_days, 'next_on', p.next_on, 'checklist', p.checklist) order by p.next_on), '[]'::jsonb) from public.maintenance_plans p join public.assets a on a.id = p.asset_id where p.tenant_id = p_tenant and p.active),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'title', w.title, 'detail', w.detail, 'asset', a.name, 'origin', w.origin, 'occurrences', w.occurrences, 'priority', w.priority, 'state', w.state, 'late', w.due_at < app.now() and w.state not in ('concluida', 'cancelada'), 'due_at', w.due_at, 'supplier', s.name, 'window_from', w.window_from, 'window_until', w.window_until, 'approved_by', app.who(w.approved_by), 'cost_cents', w.cost_cents, 'result', w.result, 'checklist', w.checklist, 'warranty_until', w.warranty_until, 'files', app.ops_file_list(p_tenant, 'work_order', w.id, true),
        'quotes', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'supplier', y.name, 'amount_cents', q.amount_cents, 'note', q.note, 'chosen', q.id = w.quote_id) order by q.amount_cents), '[]'::jsonb) from public.work_quotes q join public.suppliers y on y.id = q.supplier_id where q.order_id = w.id)) order by (w.state in ('concluida', 'cancelada')), (w.priority = 'urgente') desc, w.created_at desc), '[]'::jsonb)
      from (select * from public.work_orders where tenant_id = p_tenant order by created_at desc limit 100) w left join public.assets a on a.id = w.asset_id left join public.suppliers s on s.id = w.supplier_id))
$$;
create function app.maintenance_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare mgr boolean := app.has_perm(p_tenant, 'settings'); w public.work_orders; q public.work_quotes; l public.maintenance_limits; u uuid; c jsonb; ck text[]; n int;
begin
  if p_action in ('asset_save', 'supplier_save', 'plan_save', 'limit_save', 'approve', 'plan_stop') then perform app.require(mgr, 'Ação da administração.'); end if;
  if p_action = 'asset_save' then insert into public.assets (id, tenant_id, name, place, device_id, warranty_until, contract_until) values (p_id, p_tenant, app.ops_s(d, 'name', 2, 100, 'Nome'), app.ops_s(d, 'place', 0, 100, 'Local'), app.ops_id(d, 'device_id'), app.ops_day(d, 'warranty_until'), app.ops_day(d, 'contract_until')); return jsonb_build_object('id', p_id);
  elsif p_action = 'supplier_save' then insert into public.suppliers (id, tenant_id, name, phone, specialty) values (p_id, p_tenant, app.ops_s(d, 'name', 2, 100, 'Nome'), app.digits(d->>'phone'), app.ops_s(d, 'specialty', 0, 80, 'Especialidade')); return jsonb_build_object('id', p_id);
  elsif p_action = 'limit_save' then insert into public.maintenance_limits values (p_tenant, app.ops_n(d, 'limit_cents', 0, 1000000000)::int, app.ops_n(d, 'quotes_required', 1, 5, 1)::int) on conflict (tenant_id) do update set limit_cents = excluded.limit_cents, quotes_required = excluded.quotes_required; return jsonb_build_object('id', p_tenant);
  elsif p_action = 'plan_save' then
    select coalesce(array_agg(left(btrim(x), 200)), '{}') into ck from jsonb_array_elements_text(case when jsonb_typeof(d->'checklist') = 'array' then d->'checklist' else '[]'::jsonb end) x where btrim(x) <> '';
    insert into public.maintenance_plans (id, tenant_id, asset_id, title, every_days, checklist, next_on) values (p_id, p_tenant, app.ops_id(d, 'asset_id'), app.ops_s(d, 'title', 3, 120, 'Título'), app.ops_n(d, 'every_days', 1, 1825)::int, ck, coalesce(app.ops_day(d, 'next_on'), app.now()::date)); return jsonb_build_object('id', p_id);
  elsif p_action = 'plan_stop' then update public.maintenance_plans set active = false where tenant_id = p_tenant and id = app.ops_id(d, 'id'); return jsonb_build_object('id', app.ops_id(d, 'id'), 'state', 'parado');
  elsif p_action = 'open' then
    if app.ops_yes(d, 'failure') and app.ops_id(d, 'asset_id') is not null then return jsonb_build_object('id', app.work_failure(p_tenant, 'asset:' || app.ops_id(d, 'asset_id'), app.ops_s(d, 'title', 3, 140, 'Título'), app.ops_id(d, 'asset_id')), 'state', 'aberta'); end if;
    insert into public.work_orders (id, tenant_id, asset_id, title, detail, origin, priority, due_at, created_by, created_at) values (p_id, p_tenant, app.ops_id(d, 'asset_id'), app.ops_s(d, 'title', 3, 140, 'Título'), app.ops_s(d, 'detail', 0, 2000, 'Detalhe'), 'manual', app.ops_in(d, 'priority', array['normal', 'urgente'], 'normal'), app.ops_t(d, 'due_at'), auth.uid(), app.now()); perform app.ops_attach(p_tenant, d, 'work_order', p_id); return jsonb_build_object('id', p_id, 'state', 'aberta');
  end if;
  select * into w from public.work_orders where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; if not found then perform app.ops_fail('Ordem não encontrada.'); end if; if w.state in ('concluida', 'cancelada') then perform app.ops_fail('Ordem já encerrada.'); end if;
  if p_action = 'quote' then insert into public.work_quotes (id, tenant_id, order_id, supplier_id, amount_cents, note) values (p_id, p_tenant, w.id, app.ops_id(d, 'supplier_id'), app.ops_n(d, 'amount_cents', 0, 1000000000)::int, app.ops_s(d, 'note', 0, 500, 'Nota')); return jsonb_build_object('id', w.id, 'state', w.state);
  elsif p_action = 'approve' then
    select * into q from public.work_quotes where order_id = w.id and id = app.ops_id(d, 'quote_id'); if not found then perform app.ops_fail('Escolha uma cotação desta ordem.'); end if; select * into l from public.maintenance_limits where tenant_id = p_tenant; select count(*) into n from public.work_quotes where order_id = w.id;
    -- Acima da alçada: quantidade mínima de cotações e aprovação por pessoa diferente de quem abriu.
    if l.tenant_id is not null and q.amount_cents > l.limit_cents then if n < l.quotes_required then perform app.ops_fail(format('Acima da alçada: registre ao menos %s cotações.', l.quotes_required)); end if; if w.created_by = auth.uid() then perform app.ops_fail('Acima da alçada: outra pessoa da administração precisa aprovar.'); end if; end if;
    update public.work_orders set state = 'aprovada', quote_id = q.id, supplier_id = q.supplier_id, cost_cents = q.amount_cents, approved_by = auth.uid(), approved_at = app.now() where id = w.id; return jsonb_build_object('id', w.id, 'state', 'aprovada');
  elsif p_action = 'schedule' then
    if w.state not in ('aprovada', 'agendada') and w.priority <> 'urgente' then perform app.ops_fail('Aprove uma cotação antes de agendar.'); end if; u := app.ops_unit(p_tenant, d, 'unit_id'); if app.ops_t(d, 'until') is null or app.ops_t(d, 'until') <= coalesce(app.ops_t(d, 'from'), app.now()) or app.ops_t(d, 'until') > coalesce(app.ops_t(d, 'from'), app.now()) + interval '3 days' then perform app.ops_fail('Janela do prestador de até 3 dias.'); end if; perform app.end_origin(p_tenant, 'work_order', w.id);
    c := app.grant_pass(p_tenant, u, app.ops_s(d, 'person', 2, 120, 'Quem vem'), 'prestador', coalesce(app.ops_t(d, 'from'), app.now()), app.ops_t(d, 'until'), 5, 'work_order', w.id); update public.work_orders set state = 'agendada', window_from = coalesce(app.ops_t(d, 'from'), app.now()), window_until = app.ops_t(d, 'until'), supplier_id = coalesce(app.ops_id(d, 'supplier_id'), supplier_id) where id = w.id; return c || jsonb_build_object('id', w.id, 'state', 'agendada');
  elsif p_action = 'check' then n := app.ops_n(d, 'index', 0, 39)::int; if w.checklist->n is null then perform app.ops_fail('Item não encontrado.'); end if; update public.work_orders set checklist = jsonb_set(checklist, array[n::text, 'done'], to_jsonb(app.ops_yes(d, 'done'))) where id = w.id; return jsonb_build_object('id', w.id, 'state', w.state);
  elsif p_action in ('finish', 'cancel') then
    if p_action = 'finish' and exists (select 1 from jsonb_array_elements(w.checklist) e where not coalesce((e->>'done')::boolean, false)) then perform app.ops_fail('Conclua os itens da lista de verificação.'); end if;
    update public.work_orders set state = case p_action when 'finish' then 'concluida' else 'cancelada' end, closed_at = app.now(), result = app.ops_s(d, 'result', 4, 1000, 'Resultado'), cost_cents = coalesce(nullif(d->>'cost_cents', '')::int, cost_cents), warranty_until = app.ops_day(d, 'warranty_until') where id = w.id; perform app.ops_attach(p_tenant, d, 'work_order', w.id); if w.origin = 'plano' and p_action = 'finish' then update public.maintenance_plans set next_on = app.now()::date + every_days where 'plan:' || id = w.dedupe; end if;
    return jsonb_build_object('id', w.id, 'state', case p_action when 'finish' then 'concluida' else 'cancelada' end, 'passes_revoked', app.end_origin(p_tenant, 'work_order', w.id));
  end if;
  return null;
end $$;
create function app.file_work_order(p_tenant uuid, p_ref uuid, p_internal boolean) returns boolean language sql stable security definer set search_path = '' as $$ select app.module_enabled(p_tenant, 'maintenance') and app.is_staff(p_tenant) $$;
insert into app.ops_file_rules values ('work_order', 'file_work_order');
create function app.tick_maintenance() returns int language plpgsql security definer set search_path = '' as $$
declare p record; n int := 0; v uuid;
begin
  for p in select m.*, a.name from public.maintenance_plans m join public.assets a on a.id = m.asset_id and a.active where m.active and m.next_on <= app.now()::date and app.module_enabled(m.tenant_id, 'maintenance') limit 200 loop
    v := null; insert into public.work_orders (tenant_id, asset_id, title, origin, dedupe, due_at, checklist, created_at) values (p.tenant_id, p.asset_id, left(p.title || ' · ' || p.name, 140), 'plano', 'plan:' || p.id, app.now() + interval '7 days', (select coalesce(jsonb_agg(jsonb_build_object('text', x, 'done', false)), '[]'::jsonb) from unnest(p.checklist) x), app.now()) on conflict do nothing returning id into v; if v is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_maintenance', 70);

select app.ops_seal('docs', 'doc_versions', 'doc_receipts', 'assets', 'suppliers', 'maintenance_plans', 'maintenance_limits', 'work_orders', 'work_quotes');
revoke all on function app.doc_audience(public.docs, uuid), app.doc_visible(public.docs), app.doc_publish(public.docs, jsonb, uuid), app.file_document(uuid, uuid, boolean), app.work_failure(uuid, text, text, uuid), app.file_work_order(uuid, uuid, boolean) from public, anon, authenticated;

-- =============================================================================
-- Entrega 75 · encomendas: recibo de lote (A1), estou chegando (A2), etiqueta conferida (A3) e pré-aviso (A4).
-- Nada aqui registra, avisa, entrega ou lê etiqueta: encomenda, QR, assinatura, lote e leitura seguem nas RPCs atuais.
-- Os gatilhos só atualizam linhas destas tabelas; sem uso do recurso não há linha e eles não têm o que fazer. Uma falha
-- neles vira aviso no log do banco e nunca impede receber, corrigir ou entregar uma encomenda.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- A1: recibo de lote com ressalvas
-- -----------------------------------------------------------------------------
create table public.e75_batch_receipts (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade,
  batch_id uuid references public.package_batches(id) on delete set null,          -- o lote é apagado em 30 dias; o protocolo fica
  code text not null unique check (code ~ '^L[0-9A-F]{10}$'), version int not null default 1,
  state text not null check (state in ('conferido', 'divergente', 'resolvido')),
  declared int not null check (declared between 0 and 500), physical int not null check (physical between 0 and 500),
  conditions text[] not null default '{}' check (conditions <@ array['embalagem_avariada', 'embalagem_aberta', 'volume_molhado', 'sem_contagem_conjunta']),
  counts jsonb not null check (length(counts::text) <= 400), first_gap int not null,
  started_at timestamptz not null, issued_at timestamptz not null, issued_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null,
  unique (tenant_id, id)
);
create unique index e75_batch_receipts_batch_uq on public.e75_batch_receipts (batch_id) where batch_id is not null;
create index e75_batch_receipts_tenant_idx on public.e75_batch_receipts (tenant_id, issued_at desc);
-- Cada versão entregue fica guardada: corrigir ou resolver acrescenta, nunca reescreve.
create table public.e75_batch_receipt_versions (
  tenant_id uuid not null, receipt_id uuid not null, version int not null, outcome text not null check (outcome in ('emissao', 'chegou_depois', 'declaracao_corrigida', 'contagem_corrigida', 'excesso_devolvido', 'falta_confirmada', 'excesso_confirmado', 'leitura_concluida')),
  declared int not null, physical int not null, counts jsonb not null, note text check (length(note) <= 300), by_user uuid references auth.users(id) on delete set null, at timestamptz not null,
  primary key (receipt_id, version), foreign key (tenant_id, receipt_id) references public.e75_batch_receipts (tenant_id, id) on delete cascade
);
create index e75_batch_receipt_versions_tenant_idx on public.e75_batch_receipt_versions (tenant_id, at desc);

-- Fotos do lote. Repetida = suspeita de duplicata cujo primeiro registro saiu deste mesmo lote (pendente ou já tirada).
create function app.e75_batch_counts(p_batch uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('photos', count(*), 'identified', count(*) filter (where status = 'done'), 'repeated', count(*) filter (where dup), 'repeated_open', count(*) filter (where dup and status = 'review'),
      'review', count(*) filter (where status in ('review', 'error') and not dup), 'reading', count(*) filter (where status in ('queued', 'reading')), 'removed', count(*) filter (where status = 'discarded' and not dup))
    from (select i.status, i.status in ('review', 'discarded') and i.reason is not distinct from 'possible_duplicate'
        and exists (select 1 from public.package_batch_items o where o.batch_id = i.batch_id and o.package_id is not null and o.package_id::text = i.ocr->>'duplicateOf') dup
      from public.package_batch_items i where i.batch_id = p_batch) x
$$;
-- O que sai do condomínio: só números, data, ressalvas fixas e o código. Nunca nome, etiqueta, rastreio, unidade ou texto livre.
create function app.e75_receipt_public(r public.e75_batch_receipts) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('code', r.code, 'version', r.version, 'condo', (select name from public.tenants where id = r.tenant_id), 'issued_at', r.issued_at, 'updated_at', r.updated_at,
    'declared', r.declared, 'received', r.physical, 'missing', greatest(r.declared - r.physical, 0), 'extra', greatest(r.physical - r.declared, 0),
    'photos', (r.counts->>'photos')::int, 'repeated', (r.counts->>'repeated')::int, 'review', (r.counts->>'review')::int, 'reading', (r.counts->>'reading')::int, 'conditions', to_jsonb(r.conditions), 'state', r.state)
$$;
create function app.e75_receipt_json(r public.e75_batch_receipts) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'batch_id', r.batch_id, 'code', r.code, 'version', r.version, 'state', r.state, 'declared', r.declared, 'physical', r.physical, 'custody', r.physical, 'missing', greatest(r.declared - r.physical, 0),
    'extra', greatest(r.physical - r.declared, 0), 'conditions', to_jsonb(r.conditions), 'issued_at', r.issued_at, 'updated_at', r.updated_at, 'by', app.who(r.issued_by), 'courier', (select b.courier_name from public.package_batches b where b.id = r.batch_id),
    'now', x.c, 'without_photo', greatest(r.physical - x.used, 0), 'over', greatest(x.used - r.physical, 0), 'public', app.e75_receipt_public(r),
    'versions', (select jsonb_agg(jsonb_build_object('version', v.version, 'outcome', v.outcome, 'declared', v.declared, 'physical', v.physical, 'note', v.note, 'by', app.who(v.by_user), 'at', v.at) order by v.version desc) from public.e75_batch_receipt_versions v where v.receipt_id = r.id))
    from (select c, (c->>'identified')::int + (c->>'review')::int + (c->>'reading')::int used from (select case when r.batch_id is null then r.counts else app.e75_batch_counts(r.batch_id) end c) y) x
$$;

-- Protocolo emitido com fotos ainda em leitura: quando a última termina, sai uma versão nova com os números finais. Declarado e contado não mudam.
create function app.tick_batch_receipt() returns int language plpgsql security definer set search_path = '' as $$
declare r public.e75_batch_receipts; c jsonb; n int := 0;
begin
  for r in select x.* from public.e75_batch_receipts x where (x.counts->>'reading')::int > 0 and x.batch_id is not null and x.issued_at > app.now() - interval '35 days'
      and not exists (select 1 from public.package_batch_items i where i.batch_id = x.batch_id and i.status in ('queued', 'reading')) order by x.issued_at limit 100 for update skip locked loop
    c := app.e75_batch_counts(r.batch_id); update public.e75_batch_receipts set version = version + 1, counts = c, updated_at = app.now() where id = r.id;
    insert into public.e75_batch_receipt_versions values (r.tenant_id, r.id, r.version + 1, 'leitura_concluida', r.declared, r.physical, c, null, null, app.now()); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_batch_receipt', 31);

insert into app.ops_areas values ('batch_receipt', 'batch_receipt', 'staff', array['resolve']);
create function app.batch_receipt_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v uuid := app.ops_id(p_args, 'batch_id');
begin
  if v is not null then
    return jsonb_build_object('batch', (select jsonb_build_object('id', b.id, 'status', b.status, 'counts', app.e75_batch_counts(b.id)) from public.package_batches b where b.tenant_id = p_tenant and b.id = v),
      'receipt', (select app.e75_receipt_json(r) from public.e75_batch_receipts r where r.tenant_id = p_tenant and r.batch_id = v));
  end if;
  return jsonb_build_object(
    'waiting', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'courier', b.courier_name, 'carrier', b.carrier, 'at', coalesce(b.submitted_at, b.created_at), 'counts', app.e75_batch_counts(b.id)) order by b.created_at desc), '[]'::jsonb)
      from (select * from public.package_batches b where b.tenant_id = p_tenant and b.status <> 'open' and b.created_at > now() - interval '48 hours' and not exists (select 1 from public.e75_batch_receipts r where r.batch_id = b.id) order by b.created_at desc limit 50) b),
    'receipts', (select coalesce(jsonb_agg(app.e75_receipt_json(r) order by (r.state = 'divergente') desc, r.issued_at desc), '[]'::jsonb) from (select * from public.e75_batch_receipts where tenant_id = p_tenant order by (state = 'divergente') desc, issued_at desc limit 60) r),
    'stats', (select jsonb_build_object('receipts', count(*), 'volumes', coalesce(sum(physical), 0), 'gaps', coalesce(sum(first_gap), 0), 'per_thousand', round(1000.0 * sum(first_gap) / nullif(sum(physical), 0), 1),
        'median_minutes', round((percentile_cont(0.5) within group (order by extract(epoch from issued_at - started_at)) / 60)::numeric, 1)) from public.e75_batch_receipts where tenant_id = p_tenant and issued_at > app.now() - interval '30 days'));
end $$;
create function app.batch_receipt_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.package_batches; r public.e75_batch_receipts; c jsonb; cond text[]; k text; dec int; phy int; st text;
begin
  if p_action = 'issue' then
    if nullif(d->>'declared', '') is null or nullif(d->>'physical', '') is null then perform app.ops_fail('Informe o total declarado e os volumes que você contou.'); end if;
    dec := app.ops_n(d, 'declared', 0, 500)::int; phy := app.ops_n(d, 'physical', 0, 500)::int;
    select coalesce(array_agg(distinct x order by x), '{}') into cond from jsonb_array_elements_text(case when jsonb_typeof(d->'conditions') = 'array' then d->'conditions' else '[]'::jsonb end) x;
    select * into b from public.package_batches where tenant_id = p_tenant and id = app.ops_id(d, 'batch_id') for update;      -- dois porteiros ao mesmo tempo: o segundo espera e recebe o mesmo protocolo
    if not found then raise exception 'Lote não encontrado.' using errcode = 'P0002'; end if;
    if b.status = 'open' then perform app.ops_fail('Conclua o lote antes de gerar o protocolo.'); end if;
    select * into r from public.e75_batch_receipts where batch_id = b.id;
    if found then
      if r.declared = dec and r.physical = phy and r.conditions = cond then return app.e75_receipt_json(r) || '{"repeated": true}'::jsonb; end if;
      perform app.ops_fail('Este lote já tem o protocolo ' || r.code || '. Use Corrigir ou resolver.');
    end if;
    c := app.e75_batch_counts(b.id);
    insert into public.e75_batch_receipts (id, tenant_id, batch_id, code, state, declared, physical, conditions, counts, first_gap, started_at, issued_at, issued_by, updated_at)
    values (p_id, p_tenant, b.id, app.ops_code('L'), case when dec = phy then 'conferido' else 'divergente' end, dec, phy, cond, c, abs(dec - phy), b.created_at, app.now(), auth.uid(), app.now()) returning * into r;
    insert into public.e75_batch_receipt_versions values (p_tenant, r.id, 1, 'emissao', dec, phy, c, null, auth.uid(), app.now());
    if dec <> phy then perform app.ops_task(p_tenant, 'Divergência no lote ' || r.code, format('Declarados: %s. Contados: %s. Trate no recibo do lote.', dec, phy), 'batch_receipt', r.id, 'batch_receipt:' || r.id); end if;
    return app.e75_receipt_json(r);
  elsif p_action = 'resolve' then
    select * into r from public.e75_batch_receipts where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found then perform app.ops_fail('Protocolo não encontrado.'); end if;
    if app.ops_n(d, 'version', 1, 10000)::int <> r.version then perform app.ops_fail('Este protocolo mudou em outra tela. Confira a versão atual e tente de novo.'); end if;
    k := app.ops_in(d, 'outcome', array['chegou_depois', 'declaracao_corrigida', 'contagem_corrigida', 'excesso_devolvido', 'falta_confirmada', 'excesso_confirmado']);
    dec := app.ops_n(d, 'declared', 0, 500, r.declared)::int; phy := app.ops_n(d, 'physical', 0, 500, r.physical)::int;
    if k in ('chegou_depois', 'contagem_corrigida', 'excesso_devolvido') and dec <> r.declared or k = 'declaracao_corrigida' and phy <> r.physical or k in ('falta_confirmada', 'excesso_confirmado') and (dec <> r.declared or phy <> r.physical) then
      perform app.ops_fail('Os números não combinam com o motivo escolhido.'); end if;
    if k = 'chegou_depois' and phy <= r.physical or k = 'excesso_devolvido' and phy >= r.physical or k = 'declaracao_corrigida' and dec = r.declared or k = 'contagem_corrigida' and phy = r.physical
       or k = 'falta_confirmada' and phy >= dec or k = 'excesso_confirmado' and phy <= dec then perform app.ops_fail('Os números não combinam com o motivo escolhido.'); end if;
    st := case when k in ('falta_confirmada', 'excesso_confirmado') or dec = phy then 'resolvido' else 'divergente' end;
    c := case when r.batch_id is null then r.counts else app.e75_batch_counts(r.batch_id) end;
    update public.e75_batch_receipts set version = version + 1, declared = dec, physical = phy, counts = c, state = st, updated_at = app.now() where id = r.id returning * into r;
    insert into public.e75_batch_receipt_versions values (p_tenant, r.id, r.version, k, dec, phy, c, app.ops_s(d, 'note', 4, 300, 'O que foi apurado'), auth.uid(), app.now());
    if st = 'resolvido' then update public.ops_tasks set state = 'concluida', closed_at = app.now(), closed_by = auth.uid(), result = 'Divergência resolvida no recibo do lote' where tenant_id = p_tenant and dedupe = 'batch_receipt:' || r.id and state = 'aberta';
    else perform app.ops_task(p_tenant, 'Divergência no lote ' || r.code, format('Declarados: %s. Contados: %s. Trate no recibo do lote.', dec, phy), 'batch_receipt', r.id, 'batch_receipt:' || r.id); end if;
    return app.e75_receipt_json(r);
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- A2: estou chegando para retirar. Pedido temporário de preparação; não é QR, baixa, fila nem reserva.
-- -----------------------------------------------------------------------------
create table public.e75_pickup_etas (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null, requested_by uuid references auth.users(id) on delete set null,
  state text not null default 'pedido' check (state in ('pedido', 'aceito', 'concluido', 'desistiu', 'expirado', 'cancelado')),
  created_at timestamptz not null, eta_at timestamptz not null, expires_at timestamptz not null check (expires_at > created_at and expires_at <= created_at + interval '1 hour'),
  accepted_by uuid references auth.users(id) on delete set null, accepted_at timestamptz, post_id uuid, closed_at timestamptz, close_reason text check (length(close_reason) <= 200),
  unique (tenant_id, id), foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade, foreign key (tenant_id, post_id) references public.guard_posts (tenant_id, id) on delete set null (post_id),
  check ((closed_at is null) = (state in ('pedido', 'aceito')))
);
create unique index e75_pickup_etas_open_uq on public.e75_pickup_etas (unit_id) where closed_at is null;
create index e75_pickup_etas_due_idx on public.e75_pickup_etas (expires_at) where closed_at is null;
create index e75_pickup_etas_tenant_idx on public.e75_pickup_etas (tenant_id, created_at desc);
create table public.e75_pickup_eta_items (
  tenant_id uuid not null, eta_id uuid not null, package_id uuid not null, shelf_id uuid,       -- local de guarda quando o pedido foi feito: revela movimento
  state text not null default 'aberto' check (state in ('aberto', 'retirado', 'encerrado')), prepared_at timestamptz, prepared_by uuid references auth.users(id) on delete set null,
  primary key (eta_id, package_id), foreign key (tenant_id, eta_id) references public.e75_pickup_etas (tenant_id, id) on delete cascade, foreign key (tenant_id, package_id) references public.packages (tenant_id, id) on delete cascade
);
create unique index e75_pickup_eta_items_open_uq on public.e75_pickup_eta_items (package_id) where state = 'aberto';
create index e75_pickup_eta_items_tenant_idx on public.e75_pickup_eta_items (tenant_id, eta_id);

-- Quem pediu ainda representa a unidade? Vínculo próprio ou delegação de encomendas de alguém com vínculo.
create function app.e75_eta_holder(p_tenant uuid, p_unit uuid, p_user uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select p_user is not null and exists (select 1 from public.tenant_memberships m where m.tenant_id = p_tenant and m.user_id = p_user and m.status = 'active') and (
    exists (select 1 from public.unit_memberships u where u.tenant_id = p_tenant and u.unit_id = p_unit and u.user_id = p_user and u.status = 'active')
    or app.module_enabled(p_tenant, 'occupancy') and exists (select 1 from public.unit_delegations g join public.unit_memberships f on f.unit_id = g.unit_id and f.user_id = g.from_user and f.status = 'active'
      where g.tenant_id = p_tenant and g.unit_id = p_unit and g.to_user = p_user and 'encomendas' = any (g.scopes) and g.revoked_at is null and g.starts_at <= app.now() and g.ends_at > app.now()))
$$;
-- Volume que o morador já pode ver e retirar: na portaria, liberado, sem recusa e sem contestação aberta.
create function app.e75_eta_ready(p public.packages) returns boolean language sql stable security definer set search_path = '' as $$
  select app.occupies_space(p.status) and p.rejected_at is null and (p.resident_release_at is null or p.resident_release_at <= app.now()) and app.resident_sees(p.tenant_id, p.unit_id, p.received_at)
    and not exists (select 1 from public.parcel_disputes x where x.package_id = p.id and x.state = 'aberta')
$$;
create function app.e75_eta_recheck(p_tenant uuid, p_eta uuid, p_why text) returns void language sql security definer set search_path = '' as $$
  select app.ops_task(p_tenant, 'Reconferir local de guarda', left(p_why || ' Confira se cada volume separado voltou ao local registrado.', 1000), 'pickup_eta', p_eta, 'pickup_eta:' || p_eta, 'normal', interval '1 hour')
$$;
-- Encerra o pedido (linha já travada por quem chama). Com volume separado ou movido que continua aqui, nasce a reconferência.
create function app.e75_eta_close(p_eta uuid, p_state text, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
declare e public.e75_pickup_etas; moved boolean;
begin
  select exists (select 1 from public.e75_pickup_eta_items i join public.packages p on p.id = i.package_id where i.eta_id = p_eta and i.state = 'aberto' and app.occupies_space(p.status) and (i.prepared_at is not null or p.storage_location_id is distinct from i.shelf_id)) into moved;
  update public.e75_pickup_etas set state = p_state, closed_at = app.now(), close_reason = p_reason where id = p_eta and closed_at is null returning * into e;
  if e.id is null then return; end if;
  update public.e75_pickup_eta_items set state = 'encerrado' where eta_id = p_eta and state = 'aberto';
  if moved then perform app.e75_eta_recheck(e.tenant_id, p_eta, p_reason); end if;
end $$;
-- A encomenda saiu da preparação (entregue, baixada, recusada, contestada ou trocada de unidade). Ordem de travas: encomenda, pedido, itens.
create function app.e75_eta_drop(p_tenant uuid, p_package uuid, p_picked boolean, p_reason text) returns void language plpgsql security definer set search_path = '' as $$
declare e uuid; i public.e75_pickup_eta_items;
begin
  select eta_id into e from public.e75_pickup_eta_items where package_id = p_package and state = 'aberto'; if e is null then return; end if;
  perform 1 from public.e75_pickup_etas where id = e for update;
  update public.e75_pickup_eta_items set state = case when p_picked then 'retirado' else 'encerrado' end where eta_id = e and package_id = p_package and state = 'aberto' returning * into i;
  if i.eta_id is null then return; end if;
  if i.prepared_at is not null and exists (select 1 from public.packages where id = p_package and app.occupies_space(status)) then perform app.e75_eta_recheck(p_tenant, e, p_reason); end if;
  if not exists (select 1 from public.e75_pickup_eta_items where eta_id = e and state = 'aberto') then
    update public.e75_pickup_etas set state = case when exists (select 1 from public.e75_pickup_eta_items where eta_id = e and state = 'retirado') then 'concluido' else 'cancelado' end, closed_at = app.now(), close_reason = p_reason where id = e and closed_at is null;
  end if;
end $$;
create function app.e75_eta_package() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    if new.unit_id is distinct from old.unit_id then perform app.e75_eta_drop(new.tenant_id, new.id, false, 'A encomenda mudou de unidade.');
    elsif not app.occupies_space(new.status) then perform app.e75_eta_drop(new.tenant_id, new.id, new.status = 'RETIRADA', case new.status when 'RETIRADA' then 'Retirada concluída.' else 'A encomenda teve baixa.' end);
    elsif new.rejected_at is not null then perform app.e75_eta_drop(new.tenant_id, new.id, false, 'A encomenda foi recusada.'); end if;
  exception when others then raise warning 'pickup_eta: %', sqlstate; end;
  return null;
end $$;
create trigger packages_e75_eta after update of status, unit_id, rejected_at on public.packages for each row
  when (old.status is distinct from new.status or old.unit_id is distinct from new.unit_id or old.rejected_at is distinct from new.rejected_at) execute function app.e75_eta_package();
create function app.e75_eta_dispute() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin perform app.e75_eta_drop(new.tenant_id, new.package_id, false, 'A encomenda foi contestada.'); exception when others then raise warning 'pickup_eta: %', sqlstate; end;
  return null;
end $$;
create trigger parcel_disputes_e75_eta after insert on public.parcel_disputes for each row execute function app.e75_eta_dispute();

insert into app.ops_areas values ('pickup_eta', 'pickup_eta', 'member', array['give_up', 'recheck']);
create function app.pickup_eta_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare mine uuid[];
begin
  if app.is_staff(p_tenant) then
    return jsonb_build_object('staff', true,
      -- Lista curta por ordem de estante: local, volume, unidade e hora prevista.
      'queue', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'eta_id', e.id, 'state', e.state, 'prepared', i.prepared_at is not null, 'shelf', coalesce(nullif(concat_ws(' › ', s.rack, s.shelf), ''), s.code), 'ref', app.package_ref(p.id), 'carrier', p.carrier,
          'unit', app.unit_name(p_tenant, p.unit_id), 'eta_at', e.eta_at, 'expires_at', e.expires_at, 'accepted_by', app.who(e.accepted_by), 'mine', e.accepted_by = auth.uid(), 'post', (select g.name from public.guard_posts g where g.id = e.post_id))
          order by s.is_contingency nulls last, s.sort_order nulls last, s.code nulls last, e.eta_at, p.received_at), '[]'::jsonb)
        from public.e75_pickup_etas e join public.e75_pickup_eta_items i on i.eta_id = e.id and i.state = 'aberto' join public.packages p on p.id = i.package_id left join public.storage_locations s on s.id = p.storage_location_id
        where e.tenant_id = p_tenant and e.closed_at is null and e.expires_at > app.now() and app.e75_eta_holder(p_tenant, e.unit_id, e.requested_by)),
      'rechecks', (select coalesce(jsonb_agg(jsonb_build_object('id', t.ref_id, 'title', t.title, 'why', (select x.close_reason from public.e75_pickup_etas x where x.id = t.ref_id), 'at', t.created_at, 'due_at', t.due_at,
          'volumes', (select coalesce(jsonb_agg(jsonb_build_object('ref', app.package_ref(p.id), 'shelf', coalesce(nullif(concat_ws(' › ', s.rack, s.shelf), ''), s.code)) order by s.sort_order, s.code), '[]'::jsonb) from public.e75_pickup_eta_items i join public.packages p on p.id = i.package_id left join public.storage_locations s on s.id = p.storage_location_id
            where i.eta_id = t.ref_id and i.state = 'encerrado' and app.occupies_space(p.status) and (i.prepared_at is not null or p.storage_location_id is distinct from i.shelf_id))) order by t.created_at), '[]'::jsonb)
        from public.ops_tasks t where t.tenant_id = p_tenant and t.state = 'aberta' and t.ref_type = 'pickup_eta'),
      'stats', (select jsonb_build_object('total', count(*), 'picked', count(*) filter (where e.state = 'concluido'), 'gave_up', count(*) filter (where e.state = 'desistiu'), 'expired', count(*) filter (where e.state = 'expirado'),
          'median_minutes', round((percentile_cont(0.5) within group (order by extract(epoch from e.closed_at - e.created_at)) filter (where e.state = 'concluido') / 60)::numeric, 1)) from public.e75_pickup_etas e where e.tenant_id = p_tenant and e.created_at > app.now() - interval '30 days'));
  end if;
  select coalesce(array_agg(u), '{}') into mine from (select unnest(app.resident_units(p_tenant)) u union select g.unit_id from public.unit_delegations g where g.tenant_id = p_tenant and g.to_user = auth.uid() and app.delegated(p_tenant, g.unit_id, 'encomendas')) x;
  -- O morador vê prazo e andamento; o local de guarda nunca entra nesta resposta.
  return jsonb_build_object('staff', false,
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'unit_id', e.unit_id, 'unit', app.unit_name(p_tenant, e.unit_id), 'state', e.state, 'eta_at', e.eta_at, 'expires_at', e.expires_at,
        'ready', not exists (select 1 from public.e75_pickup_eta_items i where i.eta_id = e.id and i.state = 'aberto' and i.prepared_at is null),
        'packages', (select coalesce(jsonb_agg(i.package_id), '[]'::jsonb) from public.e75_pickup_eta_items i where i.eta_id = e.id and i.state = 'aberto'), 'refs', (select string_agg(app.package_ref(i.package_id), ', ') from public.e75_pickup_eta_items i where i.eta_id = e.id and i.state = 'aberto')) order by e.eta_at), '[]'::jsonb)
      from public.e75_pickup_etas e where e.tenant_id = p_tenant and e.unit_id = any (mine) and e.closed_at is null and e.expires_at > app.now()),
    'available', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', app.package_ref(p.id) || ' · ' || p.carrier, 'unit', app.unit_name(p_tenant, p.unit_id)) order by p.received_at), '[]'::jsonb)
      from public.packages p where p.tenant_id = p_tenant and p.unit_id = any (mine) and app.e75_eta_ready(p) and not exists (select 1 from public.e75_pickup_eta_items i join public.e75_pickup_etas e on e.id = i.eta_id where i.package_id = p.id and i.state = 'aberto' and e.expires_at > app.now())));
end $$;
create function app.pickup_eta_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare e public.e75_pickup_etas; ids uuid[]; ok uuid[]; u uuid; n int; joined boolean := true; no constant text := 'Esta encomenda não está disponível para separar.';
begin
  if p_action = 'request' then
    ids := app.ops_ids(d, 'packages', 40);
    if cardinality(ids) = 0 then perform app.ops_fail('Escolha ao menos uma encomenda.'); end if;
    n := app.ops_in(d, 'minutes', array['5', '10', '15', '20', '30'], '10')::int;
    -- A mesma resposta para volume inexistente, de outra unidade, ainda não liberado, recusado ou contestado.
    select (array_agg(distinct unit_id))[1] into u from public.packages where tenant_id = p_tenant and id = any (ids) having count(*) = cardinality(ids) and count(distinct unit_id) = 1;
    if u is null or not app.acts_for(p_tenant, u, 'encomendas') then perform app.ops_fail(no); end if;
    perform pg_advisory_xact_lock(hashtextextended('e75_pickup_eta:' || u, 0));              -- duas pessoas da unidade no mesmo instante: um pedido só
    select coalesce(array_agg(x.id), '{}') into ok from (select p.id from public.packages p where p.tenant_id = p_tenant and p.id = any (ids) and p.unit_id = u and app.e75_eta_ready(p) order by p.id for share of p) x;
    if cardinality(ok) <> cardinality(ids) then perform app.ops_fail(no); end if;
    select * into e from public.e75_pickup_etas where unit_id = u and closed_at is null for update;
    if e.id is not null and (e.expires_at <= app.now() or not app.e75_eta_holder(p_tenant, u, e.requested_by)) then perform app.e75_eta_close(e.id, 'expirado', 'Prazo encerrado sem retirada.'); e := null; end if;
    if e.id is not null and not (e.eta_at >= app.now() + make_interval(mins => n)) then      -- pedido aberto acompanha a previsão nova, até uma hora depois de criado
      if app.now() + make_interval(mins => n) > e.created_at + interval '60 minutes' then perform app.ops_fail('O pedido aberto desta unidade só vai até ' || to_char((e.created_at + interval '60 minutes') at time zone (select timezone from public.tenants where id = p_tenant), 'HH24:MI') || '. Escolha menos tempo, ou desista dele e peça de novo.'); end if;
      update public.e75_pickup_etas set eta_at = app.now() + make_interval(mins => n), expires_at = greatest(expires_at, least(app.now() + make_interval(mins => n + 10), created_at + interval '60 minutes')) where id = e.id returning * into e;
    end if;
    if e.id is null then
      insert into public.e75_pickup_etas (id, tenant_id, unit_id, requested_by, created_at, eta_at, expires_at) values (p_id, p_tenant, u, auth.uid(), app.now(), app.now() + make_interval(mins => n), app.now() + make_interval(mins => n + 10)) returning * into e; joined := false;
    end if;
    insert into public.e75_pickup_eta_items (tenant_id, eta_id, package_id, shelf_id) select p_tenant, e.id, p.id, p.storage_location_id from public.packages p where p.id = any (ok)
      on conflict (eta_id, package_id) do update set state = 'aberto', prepared_at = null, prepared_by = null, shelf_id = excluded.shelf_id where e75_pickup_eta_items.state <> 'aberto';
    return jsonb_build_object('id', e.id, 'state', e.state, 'eta_at', e.eta_at, 'expires_at', e.expires_at, 'joined', joined);
  elsif p_action = 'give_up' then
    select * into e from public.e75_pickup_etas where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update;
    if not found or not app.acts_for(p_tenant, e.unit_id, 'encomendas') then raise exception 'Pedido não encontrado.' using errcode = 'P0002'; end if;
    if e.closed_at is not null then perform app.ops_fail('Este pedido já foi encerrado.'); end if;
    perform app.e75_eta_close(e.id, 'desistiu', 'O morador desistiu.');
    return jsonb_build_object('id', e.id, 'state', 'desistiu');
  end if;
  perform app.require(app.is_staff(p_tenant));
  if p_action in ('accept', 'prepare') then
    select x.* into e from public.e75_pickup_etas x where x.tenant_id = p_tenant and x.id = app.ops_id(d, 'eta_id') for update;
    if not found or e.closed_at is not null or e.expires_at <= app.now() then perform app.ops_fail('Este pedido já foi encerrado ou venceu.'); end if;
    if not app.e75_eta_holder(p_tenant, e.unit_id, e.requested_by) then perform app.ops_fail('O vínculo de quem pediu terminou. Não separe os volumes.'); end if;
    if p_action = 'accept' and e.state = 'aceito' then perform app.ops_fail('Pedido já aceito por ' || coalesce(app.who(e.accepted_by), 'outra pessoa') || '.'); end if;
    if e.state = 'pedido' then update public.e75_pickup_etas set state = 'aceito', accepted_by = auth.uid(), accepted_at = app.now(), post_id = app.ops_current_post(p_tenant) where id = e.id; end if;
    if p_action = 'prepare' then
      update public.e75_pickup_eta_items set prepared_at = coalesce(prepared_at, app.now()), prepared_by = coalesce(prepared_by, auth.uid()) where eta_id = e.id and package_id = app.ops_id(d, 'id') and state = 'aberto'; get diagnostics n = row_count;
      if n = 0 then perform app.ops_fail('Este volume saiu do pedido. Deixe-o no local de guarda.'); end if;
    end if;
    return jsonb_build_object('id', e.id, 'state', 'aceito', 'prepared', p_action = 'prepare');
  elsif p_action = 'recheck' then
    update public.ops_tasks set state = 'concluida', closed_at = app.now(), closed_by = auth.uid(), result = app.ops_s(d, 'note', 4, 300, 'O que foi conferido') where tenant_id = p_tenant and dedupe = 'pickup_eta:' || app.ops_id(d, 'id') and state = 'aberta' returning ref_id into u;
    if u is null then perform app.ops_fail('Reconferência não encontrada ou já concluída.'); end if;
    return jsonb_build_object('id', u, 'state', 'conferida');
  end if;
  return null;
end $$;
-- Prazo vencido ou vínculo encerrado. Continua mesmo com o recurso pausado; sem pedido aberto não há linha para ler.
create function app.tick_pickup_eta() returns int language plpgsql security definer set search_path = '' as $$
declare e record; n int := 0;
begin
  for e in select id, expires_at <= app.now() late from public.e75_pickup_etas where closed_at is null and (expires_at <= app.now() or not app.e75_eta_holder(tenant_id, unit_id, requested_by)) order by expires_at limit 200 for update skip locked loop
    perform app.e75_eta_close(e.id, case when e.late then 'expirado' else 'cancelado' end, case when e.late then 'Prazo encerrado sem retirada.' else 'O vínculo de quem pediu terminou.' end); n := n + 1;
  end loop;
  return n;
end $$;
insert into app.ops_ticks values ('tick_pickup_eta', 32);

-- -----------------------------------------------------------------------------
-- A3: etiqueta conferida antes do envio. Observação: só números e motivo, por foto do lote. Some com o lote (30 dias).
-- -----------------------------------------------------------------------------
create table public.e75_label_checks (
  item_id uuid primary key references public.package_batch_items(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, batch_id uuid not null references public.package_batches(id) on delete cascade,
  sharpness int check (sharpness between 0 and 1000), glare int check (glare between 0 and 100), cut int check (cut between 0 and 100),
  issues text[] not null default '{}' check (issues <@ array['sem_nitidez', 'cortada', 'reflexo', 'repetida']),
  shape text check (shape ~ '^[0-9a-f]{64}$'), code_hash text check (code_hash ~ '^[0-9a-f]{64}$'),        -- desenho de claro e escuro da foto (256 bits) e código cifrado com chave do condomínio
  repeated_of uuid, repeated_by text check (repeated_by in ('codigo', 'imagem')),
  tap_at timestamptz, ms_check int, ms_prepare int, ms_queue int, ms_upload int, read_at timestamptz, read_done_at timestamptz, created_at timestamptz not null default now()
);
create index e75_label_checks_batch_idx on public.e75_label_checks (batch_id);
create index e75_label_checks_tenant_idx on public.e75_label_checks (tenant_id, created_at desc);
-- Chave própria de cada condomínio: o mesmo código em dois condomínios gera cifras diferentes. Nunca sai do esquema privado.
create table app.e75_code_keys (tenant_id uuid primary key references public.tenants(id) on delete cascade, key text not null default (app.random_token()) check (length(key) >= 64));
revoke all on app.e75_code_keys from public, anon, authenticated;
create function app.e75_code(p text) returns text language sql immutable set search_path = '' as $$ select nullif(regexp_replace(upper(coalesce(p, '')), '[^A-Z0-9]', '', 'g'), '') $$;
create function app.e75_code_hash(p_tenant uuid, p_code text) returns text language plpgsql security definer set search_path = '' as $$
declare k text; c text := app.e75_code(p_code);
begin
  if c is null then return null; end if;
  select key into k from app.e75_code_keys where tenant_id = p_tenant;
  if k is null then insert into app.e75_code_keys (tenant_id) values (p_tenant) on conflict do nothing; select key into k from app.e75_code_keys where tenant_id = p_tenant; end if;
  return app.sha256_hex(k || app.sha256_hex(k || ':' || c));
end $$;

insert into app.ops_areas values ('label_check', 'label_check', 'staff', '{}');
create function app.label_check_view(p_tenant uuid, p_args jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  with c as (select k.*, i.status, i.reason, i.attempts, i.ocr_mode, b.submitted_at, (select count(*) from public.ocr_external_usage u where u.tenant_id = p_tenant and u.op_id = 'item:' || i.id) external
      from public.e75_label_checks k join public.package_batch_items i on i.id = k.item_id join public.package_batches b on b.id = k.batch_id where k.tenant_id = p_tenant and k.created_at > now() - interval '30 days'),
    t as (select c.*, cardinality(issues) > 0 flagged, status in ('review', 'error', 'discarded') doubtful, status in ('done', 'review', 'error', 'discarded') finished,
        -- Leitura paga: no fluxo atual cada tentativa pode ser uma; nos modos locais, só o que foi reservado fora.
        case when coalesce(ocr_mode, 'current') in ('current', 'shadow') then attempts else external end paid from c)
  select jsonb_build_object(
    'summary', (select jsonb_build_object('photos', count(*), 'flagged', count(*) filter (where flagged), 'flagged_doubt', count(*) filter (where flagged and doubtful), 'flagged_done', count(*) filter (where flagged and finished),
        'clean_doubt', count(*) filter (where not flagged and doubtful), 'clean_done', count(*) filter (where not flagged and finished), 'repeated', count(*) filter (where repeated_of is not null), 'repeated_confirmed', count(*) filter (where repeated_of is not null and (status = 'discarded' or reason = 'possible_duplicate')),
        'coded', count(*) filter (where code_hash is not null), 'reviews_per_thousand', round(1000.0 * count(*) filter (where doubtful) / nullif(count(*) filter (where finished), 0)), 'paid_per_thousand', round(1000.0 * sum(paid) filter (where finished) / nullif(count(*) filter (where finished), 0))) from t),
    'times', (select jsonb_agg(jsonb_build_object('id', x.k, 'label', x.l, 'n', x.n, 'p50', x.p50, 'p95', x.p95) order by x.o) from (
        select v.o, v.k, v.l, count(v.ms) n, round(percentile_cont(0.5) within group (order by v.ms)) p50, round(percentile_cont(0.95) within group (order by v.ms)) p95 from t cross join lateral (values
          (1, 'conferencia', 'Conferência no aparelho', t.ms_check::numeric), (2, 'preparo', 'Do toque à foto pronta', t.ms_prepare), (3, 'fila', 'Espera para enviar', t.ms_queue), (4, 'envio', 'Envio da foto', t.ms_upload),
          (5, 'servidor', 'Espera no servidor', greatest(extract(epoch from t.read_at - t.submitted_at) * 1000, 0)), (6, 'motor', 'Leitura da etiqueta', extract(epoch from t.read_done_at - t.read_at) * 1000),
          (7, 'total', 'Do toque à sugestão', extract(epoch from t.read_done_at - t.tap_at) * 1000)) v(o, k, l, ms) group by v.o, v.k, v.l) x),
    'batches', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'courier', b.courier_name, 'at', b.created_at, 'photos', x.n, 'blur', x.blur, 'cut', x.cut, 'glare', x.glare, 'repeated', x.rep) order by b.created_at desc), '[]'::jsonb)
      from (select batch_id, count(*) n, count(*) filter (where 'sem_nitidez' = any (issues)) blur, count(*) filter (where 'cortada' = any (issues)) cut, count(*) filter (where 'reflexo' = any (issues)) glare, count(*) filter (where repeated_of is not null) rep from t group by 1) x join public.package_batches b on b.id = x.batch_id))
$$;
create function app.label_check_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.package_batches; i public.package_batch_items; x jsonb; h text; s text; o record; n int := 0; iss text[]; ms int[]; age int; k text;
begin
  if p_action = 'report' then
    select * into b from public.package_batches where tenant_id = p_tenant and id = app.ops_id(d, 'batch_id') for no key update;      -- um envio de medidas por vez no lote: a repetição enxerga as anteriores
    if not found then raise exception 'Lote não encontrado.' using errcode = 'P0002'; end if;
    if jsonb_typeof(coalesce(d->'items', 'null'::jsonb)) <> 'array' or jsonb_array_length(d->'items') > 40 then raise exception 'Medidas inválidas.' using errcode = '22023'; end if;
    for x in select * from jsonb_array_elements(d->'items') loop
      select * into i from public.package_batch_items where batch_id = b.id and id = app.ops_id(x, 'item_id'); if not found then continue; end if;
      select coalesce(array_agg(distinct q), '{}') into iss from jsonb_array_elements_text(case when jsonb_typeof(x->'issues') = 'array' then x->'issues' else '[]'::jsonb end) q where q in ('sem_nitidez', 'cortada', 'reflexo');
      ms := array[app.ops_n(x, 'ms_check', 0, 600000, 0), app.ops_n(x, 'ms_prepare', 0, 600000, 0), app.ops_n(x, 'ms_queue', 0, 3600000, 0), app.ops_n(x, 'ms_upload', 0, 600000, 0)]::int[]; age := app.ops_n(x, 'age_ms', 0, 86400000, 0)::int;
      s := lower(x->>'shape'); if coalesce(s, '') !~ '^[0-9a-f]{64}$' then s := null; end if;
      h := case when length(app.e75_code(x->>'code')) between 6 and 400 then app.e75_code_hash(p_tenant, x->>'code') end;      -- o texto do código não é guardado
      -- Repetição provável no mesmo lote: código igual, ou imagem quase igual sem códigos diferentes. Não lê a etiqueta de novo.
      select l.item_id, case when l.code_hash = h then 'codigo' else 'imagem' end how into o from public.e75_label_checks l join public.package_batch_items y on y.id = l.item_id
       where l.batch_id = b.id and l.item_id <> i.id and (l.code_hash = h or (l.code_hash is null or h is null) and bit_count(('x' || l.shape)::bit(256) # ('x' || s)::bit(256)) <= 16) order by (l.code_hash = h) desc nulls last, y.position limit 1;
      if o.item_id is not null then iss := iss || 'repetida'::text; end if;
      insert into public.e75_label_checks (item_id, tenant_id, batch_id, sharpness, glare, cut, issues, shape, code_hash, repeated_of, repeated_by, tap_at, ms_check, ms_prepare, ms_queue, ms_upload)
      values (i.id, p_tenant, b.id, app.ops_n(x, 'sharpness', 0, 1000, 0)::int, app.ops_n(x, 'glare', 0, 100, 0)::int, app.ops_n(x, 'cut', 0, 100, 0)::int, iss, s, h, o.item_id, case when o.item_id is not null then o.how end, now() - make_interval(secs => age / 1000.0), ms[1], ms[2], ms[3], ms[4]) on conflict (item_id) do nothing;
      get diagnostics age = row_count; n := n + age;
    end loop;
    return jsonb_build_object('id', b.id, 'state', 'observado', 'saved', n, 'repeated', (select coalesce(jsonb_agg(jsonb_build_object('position', y.position, 'of', z.position, 'by', l.repeated_by) order by y.position), '[]'::jsonb)
      from public.e75_label_checks l join public.package_batch_items y on y.id = l.item_id join public.package_batch_items z on z.id = l.repeated_of where l.batch_id = b.id));
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- A4: pré-aviso privado. O rastreio fica cifrado; o dono vê só os 4 últimos caracteres.
-- -----------------------------------------------------------------------------
create table public.e75_pre_alerts (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null, unit_id uuid not null, created_by uuid not null references auth.users(id) on delete cascade,
  code_hash text check (code_hash ~ '^[0-9a-f]{64}$'), last4 text not null check (last4 ~ '^[A-Z0-9]{4}$'), label text check (length(label) <= 60),
  state text not null default 'ativo' check (state in ('ativo', 'retirado', 'vencido', 'sem_vinculo')), created_at timestamptz not null, expires_at timestamptz not null check (expires_at > created_at and expires_at <= created_at + interval '61 days'), closed_at timestamptz,
  check ((state = 'ativo') = (code_hash is not null) and (state = 'ativo') = (closed_at is null)),           -- encerrado perde a cifra na hora
  foreign key (tenant_id, unit_id) references public.units (tenant_id, id) on delete cascade
);
create unique index e75_pre_alerts_own_uq on public.e75_pre_alerts (created_by, unit_id, code_hash) where state = 'ativo';
create index e75_pre_alerts_match_idx on public.e75_pre_alerts (tenant_id, code_hash) where state = 'ativo';
create index e75_pre_alerts_due_idx on public.e75_pre_alerts (expires_at) where state = 'ativo';
create index e75_pre_alerts_mine_idx on public.e75_pre_alerts (tenant_id, created_by, created_at desc);
-- O que a coincidência mostrou ao operador e onde o volume acabou registrado: mede ajuda e falso vínculo.
create table public.e75_pre_alert_hits (
  item_id uuid primary key references public.package_batch_items(id) on delete cascade, tenant_id uuid not null references public.tenants(id) on delete cascade, state text not null check (state in ('confira', 'conflito')), unit_id uuid,
  shown_by uuid references auth.users(id) on delete set null, shown_at timestamptz not null, final_unit_id uuid, resolved_at timestamptz
);
create index e75_pre_alert_hits_tenant_idx on public.e75_pre_alert_hits (tenant_id, shown_at desc);
create function app.e75_alert_live(a public.e75_pre_alerts) returns boolean language sql stable security definer set search_path = '' as $$
  select a.state = 'ativo' and a.expires_at > app.now() and exists (select 1 from public.unit_memberships u join public.tenant_memberships m on m.tenant_id = u.tenant_id and m.user_id = u.user_id and m.role = 'morador' and m.status = 'active'
    where u.tenant_id = a.tenant_id and u.unit_id = a.unit_id and u.user_id = a.created_by and u.status = 'active')
$$;

insert into app.ops_areas values ('pre_alert', 'pre_alert', 'member', array['remove']);
create function app.pre_alert_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if app.is_staff(p_tenant) then       -- a equipe não vê a lista de pré-avisos: só volumes que já chegaram e estão em conferência
    return jsonb_build_object('staff', true,
      'reviews', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'position', i.position, 'courier', b.courier_name, 'at', b.submitted_at, 'coded', length(app.e75_code(i.ocr->>'trackingCode')) >= 8, 'state', h.state, 'unit', case when h.state = 'confira' then app.unit_name(p_tenant, h.unit_id) end) order by b.submitted_at desc, i.position), '[]'::jsonb)
        from public.package_batches b join public.package_batch_items i on i.batch_id = b.id left join public.e75_pre_alert_hits h on h.item_id = i.id where b.tenant_id = p_tenant and b.status <> 'open' and b.created_at > now() - interval '48 hours' and i.status in ('review', 'error')),
      'stats', (select jsonb_build_object('shown', count(*) filter (where state = 'confira'), 'conflicts', count(*) filter (where state = 'conflito'), 'confirmed', count(*) filter (where state = 'confira' and final_unit_id = unit_id), 'wrong', count(*) filter (where state = 'confira' and final_unit_id <> unit_id),
          'median_minutes', round((percentile_cont(0.5) within group (order by extract(epoch from resolved_at - shown_at)) / 60)::numeric, 1)) from public.e75_pre_alert_hits where tenant_id = p_tenant and shown_at > app.now() - interval '30 days'));
  end if;
  return jsonb_build_object('staff', false, 'units', app.ops_units(p_tenant, true),
    'alerts', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'last4', a.last4, 'label', a.label, 'unit', app.unit_name(p_tenant, a.unit_id), 'created_at', a.created_at, 'expires_at', a.expires_at,
        'state', case when a.state <> 'ativo' or app.e75_alert_live(a) then a.state when a.expires_at <= app.now() then 'vencido' else 'sem_vinculo' end) order by a.created_at desc), '[]'::jsonb)
      from (select * from public.e75_pre_alerts where tenant_id = p_tenant and created_by = auth.uid() order by created_at desc limit 60) a));
end $$;
create function app.pre_alert_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.e75_pre_alerts; i public.package_batch_items; c text; h text; u uuid; us uuid[]; n int; st text;
begin
  if p_action = 'add' then
    u := app.ops_unit(p_tenant, d, 'unit_id'); perform app.require(app.is_unit_member(p_tenant, u), 'Sem vínculo ativo com esta unidade.');
    c := app.e75_code(d->>'code'); if c is null or length(c) not between 8 and 40 or c !~ '[0-9]' then raise exception 'Confira o rastreio: use de 8 a 40 letras e números.' using errcode = '22023'; end if;
    n := app.ops_in(d, 'days', array['7', '15', '30', '60'], '30')::int; h := app.e75_code_hash(p_tenant, c);
    perform pg_advisory_xact_lock(hashtextextended('e75_pre_alert:' || auth.uid(), 0));
    -- Só os pré-avisos da própria pessoa influenciam a resposta. Outra pessoa com o mesmo rastreio não muda nada aqui.
    select * into a from public.e75_pre_alerts where created_by = auth.uid() and unit_id = u and code_hash = h and state = 'ativo' for update;
    if a.id is null then
      if (select count(*) from public.e75_pre_alerts where tenant_id = p_tenant and created_by = auth.uid() and state = 'ativo' and expires_at > app.now()) >= 20 then perform app.ops_fail('Você já tem 20 pré-avisos ativos. Retire um para incluir outro.'); end if;
      insert into public.e75_pre_alerts (id, tenant_id, unit_id, created_by, code_hash, last4, label, created_at, expires_at) values (p_id, p_tenant, u, auth.uid(), h, right(c, 4), app.ops_s(d, 'label', 0, 60, 'Apelido'), app.now(), app.now() + make_interval(days => n)) returning * into a;
    else update public.e75_pre_alerts set expires_at = greatest(expires_at, least(app.now() + make_interval(days => n), created_at + interval '61 days')), label = coalesce(app.ops_s(d, 'label', 0, 60, 'Apelido'), label) where id = a.id returning * into a; end if;
    return jsonb_build_object('id', a.id, 'state', 'ativo', 'last4', a.last4, 'expires_at', a.expires_at);
  elsif p_action = 'remove' then
    update public.e75_pre_alerts set state = 'retirado', code_hash = null, closed_at = app.now() where tenant_id = p_tenant and id = app.ops_id(d, 'id') and created_by = auth.uid() and state = 'ativo' returning * into a;
    if a.id is null then perform app.ops_fail('Pré-aviso não encontrado ou já encerrado.'); end if;
    return jsonb_build_object('id', a.id, 'state', 'retirado');
  elsif p_action = 'check' then        -- só com o volume já na portaria e em conferência; nunca registra, avisa ou escolhe a unidade
    perform app.require(app.is_staff(p_tenant));
    select * into i from public.package_batch_items where tenant_id = p_tenant and id = app.ops_id(d, 'item_id') for update;
    if not found or i.status not in ('review', 'error') then perform app.ops_fail('A coincidência só aparece para um volume que já chegou e está em conferência.'); end if;
    c := app.e75_code(coalesce(nullif(btrim(d->>'code'), ''), i.ocr->>'trackingCode'));
    if c is null or length(c) not between 8 and 40 then return jsonb_build_object('id', i.id, 'state', 'sem_codigo'); end if;
    h := app.e75_code_hash(p_tenant, c);
    select coalesce(array_agg(distinct x.unit_id), '{}') into us from public.e75_pre_alerts x where x.tenant_id = p_tenant and x.code_hash = h and x.state = 'ativo' and app.e75_alert_live(x);
    st := case cardinality(us) when 0 then 'sem_coincidencia' when 1 then 'confira' else 'conflito' end;
    if st = 'sem_coincidencia' then return jsonb_build_object('id', i.id, 'state', st); end if;
    insert into public.e75_pre_alert_hits (item_id, tenant_id, state, unit_id, shown_by, shown_at) values (i.id, p_tenant, st, case when st = 'confira' then us[1] end, auth.uid(), app.now()) on conflict (item_id) do update set state = excluded.state, unit_id = excluded.unit_id;
    if st = 'conflito' then perform app.ops_task(p_tenant, 'Pré-avisos em conflito', 'O mesmo rastreio foi informado por unidades diferentes. Decida só pelo endereço da etiqueta.', 'pre_alert', i.id, 'pre_alert:' || i.id); end if;
    return jsonb_build_object('id', i.id, 'state', st) || case when st = 'confira' then jsonb_build_object('unit', app.unit_name(p_tenant, us[1])) else '{}'::jsonb end;
  end if;
  return null;
end $$;
create function app.tick_pre_alert() returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.e75_pre_alerts set state = case when expires_at <= app.now() then 'vencido' else 'sem_vinculo' end, code_hash = null, closed_at = app.now()
   where id in (select x.id from public.e75_pre_alerts x where x.state = 'ativo' and (x.expires_at <= app.now() or not exists (select 1 from public.unit_memberships u join public.tenant_memberships m on m.tenant_id = u.tenant_id and m.user_id = u.user_id and m.role = 'morador' and m.status = 'active'
     where u.tenant_id = x.tenant_id and u.unit_id = x.unit_id and u.user_id = x.created_by and u.status = 'active')) order by x.expires_at limit 500 for update skip locked);
  get diagnostics n = row_count;
  delete from public.e75_pre_alerts where closed_at < app.now() - interval '90 days';
  return n;
end $$;
insert into app.ops_ticks values ('tick_pre_alert', 34);

-- Item do lote mudou de situação: tempos da leitura (A3) e destino final da coincidência (A4). Não altera o item.
create function app.e75_batch_item() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    if new.status = 'reading' then update public.e75_label_checks set read_at = coalesce(read_at, clock_timestamp()) where item_id = new.id;
    elsif old.status = 'reading' then update public.e75_label_checks set read_done_at = clock_timestamp() where item_id = new.id; end if;
    if new.status in ('done', 'discarded') then
      update public.e75_pre_alert_hits set final_unit_id = case when new.status = 'done' then new.unit_id end, resolved_at = app.now() where item_id = new.id and resolved_at is null;
      if found then update public.ops_tasks set state = 'concluida', closed_at = app.now(), closed_by = auth.uid(), result = 'Destino decidido na conferência do lote' where tenant_id = new.tenant_id and dedupe = 'pre_alert:' || new.id and state = 'aberta'; end if;
    end if;
  exception when others then raise warning 'e75_batch_item: %', sqlstate; end;
  return null;
end $$;
create trigger package_batch_items_e75 after update of status on public.package_batch_items for each row when (old.status is distinct from new.status) execute function app.e75_batch_item();

select app.ops_seal('e75_batch_receipts', 'e75_batch_receipt_versions', 'e75_pickup_etas', 'e75_pickup_eta_items', 'e75_label_checks', 'e75_pre_alerts', 'e75_pre_alert_hits');
revoke all on function app.e75_batch_counts(uuid), app.e75_receipt_public(public.e75_batch_receipts), app.e75_receipt_json(public.e75_batch_receipts), app.e75_eta_holder(uuid, uuid, uuid), app.e75_eta_ready(public.packages),
  app.e75_eta_recheck(uuid, uuid, text), app.e75_eta_close(uuid, text, text), app.e75_eta_drop(uuid, uuid, boolean, text), app.e75_eta_package(), app.e75_eta_dispute(), app.e75_code(text), app.e75_code_hash(uuid, text), app.e75_alert_live(public.e75_pre_alerts), app.e75_batch_item() from public, anon, authenticated;

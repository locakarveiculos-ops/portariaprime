-- =============================================================================
-- Recebimento em lote no servidor (aditiva).
-- O porteiro fotografa e envia; a leitura (OCR) e o registro rodam no worker (/api/jobs/tick e o disparo logo após o
-- envio), fora da tela. Cada item é processado COMO o porteiro que criou o lote (app.batch_as fixa auth.uid() e a
-- sessão do turno), chamando as MESMAS regras do recebimento normal: consume_ocr, match_recipient, receive_and_store.
-- Só registra sozinho com morador ativo confirmado ("matched"); o resto vira pendência com a foto.
-- Fotos: tenant-private/<tenant>/batches/<lote>/<32 hex>.jpg; depois do registro são movidas para a encomenda.
-- Avisos de chegada por WhatsApp: no mínimo 5 min após o registro (todas as origens) e no máximo 1 por minuto por
-- número do condomínio (whatsapp_pace_claim no envio).
-- =============================================================================

create table public.package_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  session_id text,                                   -- turno do porteiro (identidade facial), quando houver
  courier_name text not null check (length(btrim(courier_name)) between 2 and 80),
  carrier text check (carrier is null or length(carrier) <= 40),
  received_by_name text not null check (length(btrim(received_by_name)) between 2 and 120),
  status text not null default 'open' check (status in ('open', 'processing', 'done')),
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  finished_at timestamptz
);
create index package_batches_tenant_idx on public.package_batches (tenant_id, created_at desc);

create table public.package_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.package_batches(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  position smallint not null check (position between 1 and 40),
  photo_path text not null,
  label_sha256 text not null check (label_sha256 ~ '^[0-9a-f]{64}$'),
  idempotency_key text not null default gen_random_uuid()::text,
  status text not null default 'queued' check (status in ('queued', 'reading', 'done', 'review', 'error', 'discarded')),
  attempts int not null default 0,
  locked_until timestamptz,
  reason text check (reason is null or length(reason) <= 300),
  ocr jsonb check (ocr is null or length(ocr::text) <= 8000),
  unit_id uuid,
  package_id uuid,
  photo_done boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (batch_id, label_sha256)
);
create index package_batch_items_queue_idx on public.package_batch_items (status, locked_until) where status in ('queued', 'reading');
create index package_batch_items_photo_idx on public.package_batch_items (photo_done) where status = 'done' and not photo_done;

alter table public.package_batches enable row level security;
alter table public.package_batch_items enable row level security;
revoke all on public.package_batches, public.package_batch_items from public, anon, authenticated;

-- Upload das fotos do lote: só o porteiro dono do lote, enquanto aberto. Função security definer (a tabela não é
-- acessível ao usuário; a política é avaliada em todo upload do bucket, inclusive de outras pastas).
create function app.can_upload_batch_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(p_name, '/', 2) = 'batches' and app.is_staff(app.path_tenant(p_name))
     and exists (select 1 from public.package_batches b where b.tenant_id = app.path_tenant(p_name)
                  and b.id::text = split_part(p_name, '/', 3) and b.created_by = auth.uid() and b.status = 'open')
$$;
revoke all on function app.can_upload_batch_file(text) from public, anon;
grant execute on function app.can_upload_batch_file(text) to authenticated;
drop policy if exists pp_private_batch_insert on storage.objects;
create policy pp_private_batch_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'tenant-private' and app.can_upload_batch_file(name));

-- -----------------------------------------------------------------------------
-- Helpers
-- -----------------------------------------------------------------------------
/** Age como o porteiro do lote nesta transação (as RPCs leem auth.uid() e o turno). */
create function app.batch_as(p_batch uuid) returns public.package_batches
language plpgsql security definer set search_path = '' as $$
declare b public.package_batches;
begin
  select * into b from public.package_batches where id = p_batch;
  if not found then raise exception 'Lote não encontrado.' using errcode = 'P0002'; end if;
  perform set_config('request.jwt.claim.sub', b.created_by::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', b.created_by, 'role', 'authenticated', 'session_id', b.session_id,
    'via', 'batch')::text, true);
  return b;
end $$;

/** Lote sem item pendente de leitura = concluído. */
create function app.batch_finish(p_batch uuid) returns void
language sql security definer set search_path = '' as $$
  update public.package_batches b set status = 'done', finished_at = coalesce(finished_at, now())
   where b.id = p_batch and b.status = 'processing'
     and not exists (select 1 from public.package_batch_items i where i.batch_id = b.id and i.status in ('queued', 'reading'))
$$;

/** Registra a encomenda de um item (idempotente por item), como o porteiro, com o primeiro local com vaga. */
create function app.batch_register(i public.package_batch_items, p_unit uuid, p_recipient text, p_carrier text, p_tracking text, p_loc uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.package_batches; v_loc uuid := p_loc; r jsonb;
begin
  select * into b from public.package_batches where id = i.batch_id;
  if v_loc is null then v_loc := app.pick_storage(b.tenant_id, app.default_concierge(b.tenant_id), null); end if;
  r := public.receive_and_store(b.tenant_id, i.idempotency_key, p_unit, nullif(btrim(coalesce(p_tracking, '')), ''),
    coalesce(nullif(btrim(coalesce(p_carrier, '')), ''), b.carrier, 'Outra'), nullif(btrim(coalesce(p_recipient, '')), ''),
    'Recebida no lote.', v_loc, i.label_sha256, b.courier_name, b.received_by_name);
  update public.package_batch_items set status = 'done', package_id = (r->>'id')::uuid, unit_id = p_unit, reason = null,
    locked_until = null, updated_at = now() where id = i.id;
  perform app.batch_finish(b.id);
  return r;
end $$;

revoke all on function app.batch_as(uuid), app.batch_finish(uuid),
  app.batch_register(public.package_batch_items, uuid, text, text, text, uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Porteiro (sessão do usuário)
-- -----------------------------------------------------------------------------
create function public.batch_create(p_tenant uuid, p_courier text, p_carrier text, p_received_by_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.package_batches;
begin
  perform app.require(app.is_staff(p_tenant));
  if length(btrim(coalesce(p_courier, ''))) < 2 then raise exception 'Informe o nome do entregador.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_received_by_name, ''))) < 2 then raise exception 'Informe o porteiro que está recebendo.' using errcode = '22023'; end if;
  insert into public.package_batches (tenant_id, created_by, session_id, courier_name, carrier, received_by_name)
  values (p_tenant, auth.uid(), app.porter_session(), left(btrim(p_courier), 80), nullif(left(btrim(coalesce(p_carrier, '')), 40), ''),
          left(btrim(p_received_by_name), 120))
  returning * into b;
  return jsonb_build_object('id', b.id, 'status', b.status);
end $$;

create function public.batch_add_item(p_batch uuid, p_path text, p_sha text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.package_batches; i public.package_batch_items; n int;
begin
  select * into b from public.package_batches where id = p_batch for update;
  if not found or b.created_by <> auth.uid() or not app.is_staff(b.tenant_id) then
    raise exception 'Lote não encontrado.' using errcode = 'P0002';
  end if;
  select * into i from public.package_batch_items where batch_id = b.id and label_sha256 = p_sha;
  if found then return jsonb_build_object('id', i.id, 'status', i.status, 'position', i.position); end if;
  if b.status <> 'open' then raise exception 'Este lote já foi enviado. Comece outro.' using errcode = 'P0001'; end if;
  if coalesce(p_sha, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_path, '') !~ ('^' || b.tenant_id::text || '/batches/' || b.id::text || '/[0-9a-f]{32}\.jpg$') then
    raise exception 'Foto inválida.' using errcode = '22023';
  end if;
  perform app.require(exists (select 1 from storage.objects o where o.bucket_id = 'tenant-private' and o.name = p_path and o.owner = auth.uid()),
    'A foto não foi enviada. Tente novamente.');
  select count(*) into n from public.package_batch_items where batch_id = b.id;
  if n >= 40 then raise exception 'Até 40 encomendas por lote. Envie este lote e comece outro.' using errcode = 'P0001'; end if;
  insert into public.package_batch_items (batch_id, tenant_id, position, photo_path, label_sha256)
  values (b.id, b.tenant_id, n + 1, p_path, p_sha) returning * into i;
  return jsonb_build_object('id', i.id, 'status', i.status, 'position', i.position);
end $$;

create function public.batch_submit(p_batch uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.package_batches; n int;
begin
  select * into b from public.package_batches where id = p_batch for update;
  if not found or b.created_by <> auth.uid() or not app.is_staff(b.tenant_id) then
    raise exception 'Lote não encontrado.' using errcode = 'P0002';
  end if;
  select count(*) into n from public.package_batch_items where batch_id = b.id;
  if n = 0 then raise exception 'Fotografe pelo menos uma etiqueta.' using errcode = '22023'; end if;
  if b.status = 'open' then
    update public.package_batches set status = 'processing', submitted_at = now() where id = b.id returning * into b;
    perform app.audit(b.tenant_id, 'package_batch.submitted', 'package_batch', b.id::text, jsonb_build_object('items', n, 'courier', b.courier_name));
  end if;
  return jsonb_build_object('id', b.id, 'status', b.status, 'total', n, 'courier', b.courier_name, 'carrier', b.carrier,
    'received_by_name', b.received_by_name, 'created_at', b.created_at, 'submitted_at', b.submitted_at);
end $$;

create function public.batch_status(p_batch uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b public.package_batches;
begin
  select * into b from public.package_batches where id = p_batch;
  if not found or not app.is_staff(b.tenant_id) then raise exception 'Lote não encontrado.' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', b.id, 'status', b.status, 'courier', b.courier_name, 'carrier', b.carrier,
    'received_by_name', b.received_by_name, 'created_at', b.created_at, 'submitted_at', b.submitted_at, 'finished_at', b.finished_at,
    'total', (select count(*) from public.package_batch_items where batch_id = b.id),
    'counts', (select jsonb_build_object(
        'queued', count(*) filter (where status = 'queued'), 'reading', count(*) filter (where status = 'reading'),
        'done', count(*) filter (where status = 'done'), 'review', count(*) filter (where status = 'review'),
        'error', count(*) filter (where status = 'error'), 'discarded', count(*) filter (where status = 'discarded'))
      from public.package_batch_items where batch_id = b.id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'position', i.position, 'status', i.status, 'reason', i.reason,
        'ocr', i.ocr, 'unit_id', i.unit_id, 'package_id', i.package_id, 'photo_path', i.photo_path,
        'unit', (select app.unit_display(u.tenant_id, u.block, u.label) from public.units u where u.id = coalesce(p.unit_id, i.unit_id)),
        'storage', (select coalesce(nullif(concat_ws(' › ', c.name, sl.rack, sl.shelf), ''), sl.code)
                      from public.storage_locations sl left join public.concierge_locations c on c.id = sl.concierge_location_id
                     where sl.id = p.storage_location_id),
        'recipient', coalesce(p.recipient_name, i.ocr->>'recipientName'), 'carrier', coalesce(p.carrier, i.ocr->>'carrier'))
        order by i.position)
      from public.package_batch_items i left join public.packages p on p.tenant_id = i.tenant_id and p.id = i.package_id
      where i.batch_id = b.id), '[]'::jsonb));
end $$;

/** Lotes das últimas 48 h do condomínio (para voltar ao relatório e às pendências). */
create function public.batch_list(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.is_staff(p_tenant));
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'status', b.status, 'courier', b.courier_name, 'created_at', b.created_at,
      'total', c.total, 'done', c.done, 'pending', c.pending, 'processing', c.processing) order by b.created_at desc)
    from public.package_batches b
    cross join lateral (select count(*) total, count(*) filter (where status = 'done') done,
        count(*) filter (where status in ('review', 'error')) pending, count(*) filter (where status in ('queued', 'reading')) processing
        from public.package_batch_items i where i.batch_id = b.id) c
   where b.tenant_id = p_tenant and b.status <> 'open' and b.created_at > now() - interval '48 hours'), '[]'::jsonb);
end $$;

/** Pendência: o porteiro escolhe a unidade (e o destinatário) e registra. Mesmas regras do recebimento normal. */
create function public.batch_resolve_item(p_item uuid, p_unit uuid, p_recipient text, p_storage_location uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items; b public.package_batches; r jsonb;
begin
  select * into i from public.package_batch_items where id = p_item for update;
  if not found or not app.is_staff(i.tenant_id) then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  if i.status = 'done' then return jsonb_build_object('package_id', i.package_id, 'replayed', true); end if;
  if i.status not in ('review', 'error') then raise exception 'Este item ainda está sendo lido. Aguarde.' using errcode = 'P0001'; end if;
  select * into b from public.package_batches where id = i.batch_id;
  -- Registro como QUEM resolve (auth.uid() atual); entregador e porteiro do lote continuam no registro.
  r := app.batch_register(i, p_unit, p_recipient, coalesce(i.ocr->>'carrier', b.carrier), i.ocr->>'trackingCode', p_storage_location);
  perform app.audit(i.tenant_id, 'package_batch.item_resolved', 'package_batch_item', i.id::text, jsonb_build_object('package_id', r->>'id'));
  return jsonb_build_object('package_id', r->>'id', 'replayed', false);
end $$;

create function public.batch_discard_item(p_item uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  select * into i from public.package_batch_items where id = p_item for update;
  if not found or not app.is_staff(i.tenant_id) then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  if i.status not in ('review', 'error') then raise exception 'Só pendências podem ser tiradas do lote.' using errcode = 'P0001'; end if;
  update public.package_batch_items set status = 'discarded', updated_at = now() where id = i.id;
  perform app.audit(i.tenant_id, 'package_batch.item_discarded', 'package_batch_item', i.id::text, '{}'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
-- Worker (service_role)
-- -----------------------------------------------------------------------------
/** Reserva itens para leitura (3 tentativas; travado há mais de 3 min volta para a fila). p_batch limita a um lote. */
create function public.batch_claim_items(p_limit int default 10, p_batch uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb; v_batches uuid[];
begin
  with gone as (
    update public.package_batch_items set status = 'review', reason = 'timeout', locked_until = null, updated_at = now()
     where status = 'reading' and locked_until < now() and attempts >= 3 and (p_batch is null or batch_id = p_batch)
    returning batch_id)
  select array_agg(distinct batch_id) into v_batches from gone;
  perform app.batch_finish(x) from unnest(coalesce(v_batches, '{}')) x;
  with picked as (
    update public.package_batch_items i set status = 'reading', attempts = attempts + 1, locked_until = now() + interval '3 minutes', updated_at = now()
     where i.id in (select x.id from public.package_batch_items x join public.package_batches b on b.id = x.batch_id and b.status = 'processing'
                     where (p_batch is null or x.batch_id = p_batch)
                       and (x.status = 'queued' or (x.status = 'reading' and x.locked_until < now() and x.attempts < 3))
                     order by b.submitted_at, x.position limit least(greatest(coalesce(p_limit, 10), 1), 40)
                     for update of x skip locked)
    returning i.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'batch_id', p.batch_id, 'tenant_id', p.tenant_id, 'position', p.position,
      'photo_path', p.photo_path, 'attempts', p.attempts, 'actor', b.created_by, 'courier', b.courier_name, 'carrier', b.carrier)
      order by p.position), '[]'::jsonb) into r
    from picked p join public.package_batches b on b.id = p.batch_id;
  return r;
end $$;

/** Franquia de OCR consumida como o porteiro do lote (mesma regra do recebimento normal). */
create function public.batch_consume_ocr(p_item uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  select * into i from public.package_batch_items where id = p_item;
  if not found then return false; end if;
  perform app.batch_as(i.batch_id);
  return public.consume_ocr(i.tenant_id);
end $$;

/** Correspondência da leitura com moradores, como o porteiro (match_recipient). */
create function public.batch_match(p_item uuid, p_name text, p_block text, p_unit text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  select * into i from public.package_batch_items where id = p_item;
  if not found then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  perform app.batch_as(i.batch_id);
  return public.match_recipient(i.tenant_id, p_name, p_block, p_unit);
end $$;

/** Registra o item lido com morador confirmado, como o porteiro do lote. Idempotente por item. */
create function public.batch_receive(p_item uuid, p_unit uuid, p_recipient text, p_carrier text, p_tracking text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  select * into i from public.package_batch_items where id = p_item for update;
  if not found then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  if i.package_id is not null then return jsonb_build_object('id', i.package_id, 'replayed', true); end if;
  perform app.batch_as(i.batch_id);
  return app.batch_register(i, p_unit, p_recipient, p_carrier, p_tracking, null);
end $$;

/** Resultado sem registro: pendência (review) ou erro, com a leitura para o porteiro conferir. */
create function public.batch_item_result(p_item uuid, p_status text, p_reason text, p_ocr jsonb, p_unit uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  if p_status not in ('review', 'error') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  update public.package_batch_items set status = p_status, reason = left(p_reason, 300), ocr = coalesce(p_ocr, ocr),
    unit_id = coalesce(p_unit, unit_id), locked_until = null, updated_at = now()
   where id = p_item and status = 'reading' returning * into i;
  if found then perform app.batch_finish(i.batch_id); end if;
end $$;

/** Fotos de itens registrados que ainda precisam ir para a encomenda. */
create function public.batch_photo_pending(p_limit int default 20) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'tenant_id', i.tenant_id, 'package_id', i.package_id, 'photo_path', i.photo_path)), '[]'::jsonb)
  from (select * from public.package_batch_items where status = 'done' and not photo_done and package_id is not null
         order by updated_at limit least(greatest(coalesce(p_limit, 20), 1), 50)) i
$$;

/** Foto movida para a encomenda: vira a etiqueta (posição 1). Idempotente. */
create function public.batch_attach_photo(p_item uuid, p_path text) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items; b public.package_batches;
begin
  select * into i from public.package_batch_items where id = p_item for update;
  if not found or i.package_id is null then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  if i.photo_done then return; end if;
  if coalesce(p_path, '') !~ ('^' || i.tenant_id::text || '/packages/' || i.package_id::text || '/label-1-[A-Za-z0-9-]{8,64}\.jpg$')
     or not exists (select 1 from storage.objects o where o.bucket_id = 'tenant-private' and o.name = p_path) then
    raise exception 'Foto inválida.' using errcode = '22023';
  end if;
  select * into b from public.package_batches where id = i.batch_id;
  insert into public.package_attachments (tenant_id, package_id, kind, object_path, created_by, position)
  values (i.tenant_id, i.package_id, 'label_photo', p_path, b.created_by, 1)
  on conflict do nothing;
  update public.package_batch_items set photo_done = true, photo_path = p_path, updated_at = now() where id = i.id;
end $$;

-- -----------------------------------------------------------------------------
-- Avisos de chegada por WhatsApp: 5 min após o registro + 1 por minuto por número do condomínio
-- -----------------------------------------------------------------------------
create function app.package_whatsapp_delay() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.event = 'package_received' and new.channel = 'whatsapp' then
    new.next_attempt_at := greatest(coalesce(new.next_attempt_at, now()), now() + interval '5 minutes');
  end if;
  return new;
end $$;
revoke all on function app.package_whatsapp_delay() from public, anon, authenticated;
create trigger notification_package_whatsapp_delay before insert on public.notification_jobs
  for each row execute function app.package_whatsapp_delay();

create table public.whatsapp_pacing (
  instance text primary key check (length(instance) between 1 and 120),
  last_at timestamptz not null
);
alter table public.whatsapp_pacing enable row level security;
revoke all on public.whatsapp_pacing from public, anon, authenticated;

/** Vaga de envio de aviso de encomenda nesta instância (1 por minuto; 55 s de folga para o atraso do agendador). */
create function public.whatsapp_pace_claim(p_instance text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare ok text;
begin
  insert into public.whatsapp_pacing (instance, last_at) values (p_instance, now())
  on conflict (instance) do update set last_at = now() where public.whatsapp_pacing.last_at <= now() - interval '55 seconds'
  returning instance into ok;
  return ok is not null;
end $$;

/** Sem vaga agora: volta para a fila daqui a 1 min, sem gastar tentativa (não é falha). */
create function public.pace_notification_job(p_job uuid) returns void
language sql security definer set search_path = '' as $$
  update public.notification_jobs set status = 'queued', attempts = greatest(attempts - 1, 0), locked_until = null,
    next_attempt_at = now() + interval '60 seconds', updated_at = now()
   where id = p_job and status = 'sending'
$$;

/** Limpeza: lotes com mais de 30 dias. */
create function public.batch_housekeeping() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.package_batches where created_at < now() - interval '30 days'; get diagnostics n = row_count;
  return jsonb_build_object('batches', n);
end $$;

revoke all on function public.batch_create(uuid, text, text, text), public.batch_add_item(uuid, text, text), public.batch_submit(uuid),
  public.batch_status(uuid), public.batch_list(uuid), public.batch_resolve_item(uuid, uuid, text, uuid), public.batch_discard_item(uuid),
  public.batch_claim_items(int, uuid), public.batch_consume_ocr(uuid), public.batch_match(uuid, text, text, text),
  public.batch_receive(uuid, uuid, text, text, text), public.batch_item_result(uuid, text, text, jsonb, uuid),
  public.batch_photo_pending(int), public.batch_attach_photo(uuid, text), public.whatsapp_pace_claim(text),
  public.pace_notification_job(uuid), public.batch_housekeeping() from public, anon, authenticated;
grant execute on function public.batch_create(uuid, text, text, text), public.batch_add_item(uuid, text, text), public.batch_submit(uuid),
  public.batch_status(uuid), public.batch_list(uuid), public.batch_resolve_item(uuid, uuid, text, uuid), public.batch_discard_item(uuid)
  to authenticated, service_role;
grant execute on function public.batch_claim_items(int, uuid), public.batch_consume_ocr(uuid), public.batch_match(uuid, text, text, text),
  public.batch_receive(uuid, uuid, text, text, text), public.batch_item_result(uuid, text, text, jsonb, uuid),
  public.batch_photo_pending(int), public.batch_attach_photo(uuid, text), public.whatsapp_pace_claim(text),
  public.pace_notification_job(uuid), public.batch_housekeeping() to service_role;

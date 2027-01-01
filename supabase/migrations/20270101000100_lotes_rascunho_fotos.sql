-- Confiabilidade · lotes (C01, C02, C08, M01, M04).
-- Só acrescenta: colunas novas vazias, tabela nova e funções. Nenhum lote, item ou foto existente é alterado.
-- Aplicativo e agendador anteriores continuam funcionando: as assinaturas usadas por eles são preservadas.

-- 1) Rascunho: o lote aberto volta para quem o começou, no condomínio e turno autorizados.
alter table public.package_batches add column discarded_at timestamptz;
create index package_batches_draft_idx on public.package_batches (tenant_id, created_by, created_at desc) where status = 'open' and discarded_at is null;

-- O que a pessoa digitou e ainda não confirmou (contagem do recibo, conferência aberta). Cada pessoa vê só o seu.
create table app.package_batch_drafts (
  batch_id uuid not null references public.package_batches(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and pg_column_size(data) <= 16000),
  updated_at timestamptz not null default now(),
  primary key (batch_id, user_id));
revoke all on app.package_batch_drafts from public, anon, authenticated;

create function public.batch_drafts(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.is_staff(p_tenant));
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'courier', b.courier_name, 'carrier', b.carrier, 'created_at', b.created_at,
      'total', c.total, 'updated_at', c.at) order by c.at desc)
    from public.package_batches b
    cross join lateral (select count(*) total, max(i.updated_at) at from public.package_batch_items i where i.batch_id = b.id) c
   where b.tenant_id = p_tenant and b.created_by = auth.uid() and b.status = 'open' and b.discarded_at is null
     and b.created_at > now() - interval '48 hours' and c.total > 0), '[]'::jsonb);
end $$;

/** Lote para continuar: cabeçalho, fotos confirmadas na ordem e o que estava sendo digitado. Não lê etiqueta nem gera aviso. */
create function public.batch_draft(p_batch uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare b public.package_batches;
begin
  select * into b from public.package_batches where id = p_batch;
  if not found or not app.is_staff(b.tenant_id) or (b.status = 'open' and (b.created_by <> auth.uid() or b.discarded_at is not null)) then
    raise exception 'Lote não encontrado.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', b.id, 'status', b.status, 'courier', b.courier_name, 'carrier', b.carrier, 'received_by_name', b.received_by_name,
    'created_at', b.created_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'position', i.position, 'photo_path', i.photo_path, 'sha', i.label_sha256) order by i.position)
      from public.package_batch_items i where i.batch_id = b.id), '[]'::jsonb),
    'data', coalesce((select d.data from app.package_batch_drafts d where d.batch_id = b.id and d.user_id = auth.uid()), '{}'::jsonb));
end $$;

/** Guarda a digitação em andamento. Cada chave enviada substitui a anterior; as demais ficam. */
create function public.batch_draft_save(p_batch uuid, p_data jsonb) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare b public.package_batches; v_at timestamptz := clock_timestamp();
begin
  select * into b from public.package_batches where id = p_batch;
  if not found or not app.is_staff(b.tenant_id) or (b.status = 'open' and (b.created_by <> auth.uid() or b.discarded_at is not null)) then
    raise exception 'Lote não encontrado.' using errcode = 'P0002';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or pg_column_size(p_data) > 8000
     or exists (select 1 from jsonb_object_keys(p_data) k where k not in ('receipt', 'item')) then
    raise exception 'Rascunho inválido.' using errcode = '22023';
  end if;
  insert into app.package_batch_drafts as d (batch_id, user_id, data, updated_at) values (b.id, auth.uid(), p_data, v_at)
  on conflict (batch_id, user_id) do update set data = d.data || excluded.data, updated_at = excluded.updated_at;
  return v_at;
end $$;

/** Descarte explícito do rascunho. As fotos e os vínculos ficam guardados pelo prazo normal do lote. */
create function public.batch_discard(p_batch uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.package_batches;
begin
  select * into b from public.package_batches where id = p_batch for update;
  if not found or b.created_by <> auth.uid() or not app.is_staff(b.tenant_id) then raise exception 'Lote não encontrado.' using errcode = 'P0002'; end if;
  if b.status <> 'open' then raise exception 'Este lote já foi concluído e não pode ser descartado.' using errcode = 'P0001'; end if;
  if b.discarded_at is not null then return; end if;
  update public.package_batches set discarded_at = now() where id = b.id;
  delete from app.package_batch_drafts where batch_id = b.id;
  perform app.audit(b.tenant_id, 'package_batch.draft_discarded', 'package_batch', b.id::text,
    jsonb_build_object('items', (select count(*) from public.package_batch_items where batch_id = b.id)));
end $$;

-- Alterações pontuais em funções existentes: só a regra nova entra; se o texto vigente for outro, a migração para.
do $$
declare d text; n text; f text; a text; b text;
begin
  for f, a, b in values
    ('public.batch_add_item(uuid,text,text)', 'if b.status <> ''open'' then', 'if b.discarded_at is not null then raise exception ''Este rascunho foi descartado. Comece outro lote.'' using errcode = ''P0001''; end if;' || chr(10) || '  if b.status <> ''open'' then'),
    ('public.batch_submit(uuid)', 'select count(*) into n from', 'if b.discarded_at is not null then raise exception ''Este rascunho foi descartado. Comece outro lote.'' using errcode = ''P0001''; end if;' || chr(10) || '  select count(*) into n from'),
    -- Rascunho é de quem começou: outra pessoa da equipe não abre pelo endereço. Lote concluído continua igual.
    ('public.batch_status(uuid)', 'if not found or not app.is_staff(b.tenant_id) then', 'if not found or not app.is_staff(b.tenant_id) or (b.status = ''open'' and b.created_by <> auth.uid()) then')
  loop
    d := pg_get_functiondef(f::regprocedure);
    if (length(d) - length(replace(d, a, ''))) / length(a) <> 1 then raise exception '% diferente do esperado', f; end if;
    execute replace(d, a, b);
  end loop;
end $$;

-- 2) Foto do item: uma execução por vez, destino fixo por item e resultado declarado.
alter table public.package_batch_items
  add column photo_token uuid, add column photo_locked_until timestamptz, add column photo_attempts int not null default 0,
  add column photo_state text check (photo_state in ('conflito', 'revisar')), add column photo_note text check (length(photo_note) <= 200);

create function app.batch_photo_reserve(p_limit int, p_owned boolean) returns setof public.package_batch_items
language sql security definer set search_path = '' as $$
  update public.package_batch_items i set photo_token = case when p_owned then gen_random_uuid() end, photo_locked_until = clock_timestamp() + interval '3 minutes', photo_attempts = photo_attempts + 1
   where i.id in (select x.id from public.package_batch_items x
                   where x.status = 'done' and not x.photo_done and x.package_id is not null and x.photo_state is null
                     and (x.photo_locked_until is null or x.photo_locked_until < clock_timestamp())
                   order by x.photo_attempts, x.updated_at limit least(greatest(coalesce(p_limit, 20), 1), 50) for update skip locked)
  returning i.*
$$;
/** Reserva itens com foto pendente. Quem reserva tem 3 minutos; vencido o prazo, outra execução assume com outro comprovante. */
create function public.batch_photo_claim(p_limit int default 20) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'tenant_id', p.tenant_id, 'package_id', p.package_id, 'photo_path', p.photo_path, 'token', p.photo_token,
    'dest', p.tenant_id || '/packages/' || p.package_id || '/label-1-' || p.id || '.jpg', 'attempts', p.photo_attempts)), '[]'::jsonb) from app.batch_photo_reserve(p_limit, true) p
$$;
-- O agendador anterior usa esta consulta: agora ela também reserva, para as duas versões não copiarem o mesmo item.
create or replace function public.batch_photo_pending(p_limit int default 20) returns jsonb
language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'tenant_id', p.tenant_id, 'package_id', p.package_id, 'photo_path', p.photo_path)), '[]'::jsonb) from app.batch_photo_reserve(p_limit, false) p
$$;

/** Vincula a cópia conferida: 'criado', 'existente', 'conflito' ou 'perdido' (outra execução assumiu). Só 'criado' conta como sucesso. */
create function public.batch_photo_attach(p_item uuid, p_token uuid, p_path text) returns text
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items; b public.package_batches; v_new uuid; v_old text;
begin
  select * into i from public.package_batch_items where id = p_item for update;
  if not found or i.package_id is null then raise exception 'Item não encontrado.' using errcode = 'P0002'; end if;
  if i.photo_done then return case when i.photo_path = p_path then 'existente' else 'perdido' end; end if;
  if p_token is null or i.photo_token is distinct from p_token then return 'perdido'; end if;
  if coalesce(p_path, '') <> i.tenant_id::text || '/packages/' || i.package_id::text || '/label-1-' || i.id::text || '.jpg'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'tenant-private' and o.name = p_path) then
    raise exception 'Foto inválida.' using errcode = '22023';
  end if;
  select * into b from public.package_batches where id = i.batch_id;
  insert into public.package_attachments (tenant_id, package_id, kind, object_path, created_by, position)
  values (i.tenant_id, i.package_id, 'label_photo', p_path, b.created_by, 1) on conflict do nothing returning id into v_new;
  if v_new is null then
    select object_path into v_old from public.package_attachments where tenant_id = i.tenant_id and package_id = i.package_id and kind = 'label_photo' and position = 1;
    if v_old is distinct from p_path then
      update public.package_batch_items set photo_state = 'conflito', photo_note = 'A encomenda já tem outra foto de etiqueta.', photo_token = null, photo_locked_until = null where id = i.id;
      return 'conflito';
    end if;
  end if;
  update public.package_batch_items set photo_done = true, photo_path = p_path, photo_token = null, photo_locked_until = null, photo_note = null, updated_at = now() where id = i.id;
  return case when v_new is null then 'existente' else 'criado' end;
end $$;

/** Falha: espera crescente e, na oitava, revisão. Conflito de conteúdo para na hora; nada é apagado. */
create function public.batch_photo_fail(p_item uuid, p_token uuid, p_note text, p_conflict boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items; v text;
begin
  select * into i from public.package_batch_items where id = p_item for update;
  if not found or i.photo_done or p_token is null or i.photo_token is distinct from p_token then return 'perdido'; end if;
  v := case when p_conflict then 'conflito' when i.photo_attempts >= 8 then 'revisar' end;
  update public.package_batch_items set photo_token = null, photo_state = v, photo_note = left(p_note, 200),
    photo_locked_until = case when v is null then clock_timestamp() + make_interval(mins => least(power(2, least(i.photo_attempts, 6) - 1)::int, 30)) end where id = i.id;
  return coalesce(v, 'nova tentativa');
end $$;

-- 3) Leitura: a execução antiga não conclui a tentativa que outra assumiu. Sem p_attempt (agendador anterior), nada muda.
drop function public.batch_item_result(uuid, text, text, jsonb, uuid);
create function public.batch_item_result(p_item uuid, p_status text, p_reason text, p_ocr jsonb, p_unit uuid, p_attempt int default null) returns void
language plpgsql security definer set search_path = '' as $$
declare i public.package_batch_items;
begin
  if p_status not in ('review', 'error') then raise exception 'Status inválido.' using errcode = '22023'; end if;
  update public.package_batch_items set status = p_status, reason = left(p_reason, 300), ocr = coalesce(p_ocr, ocr),
    unit_id = coalesce(p_unit, unit_id), locked_until = null, updated_at = now()
   where id = p_item and status = 'reading' and (p_attempt is null or attempts = p_attempt) returning * into i;
  if found then perform app.batch_finish(i.batch_id); end if;
end $$;

revoke all on function public.batch_drafts(uuid), public.batch_draft(uuid), public.batch_draft_save(uuid, jsonb), public.batch_discard(uuid),
  app.batch_photo_reserve(int, boolean), public.batch_photo_claim(int), public.batch_photo_attach(uuid, uuid, text), public.batch_photo_fail(uuid, uuid, text, boolean),
  public.batch_item_result(uuid, text, text, jsonb, uuid, int) from public, anon, authenticated;
grant execute on function public.batch_drafts(uuid), public.batch_draft(uuid), public.batch_draft_save(uuid, jsonb), public.batch_discard(uuid) to authenticated;
grant execute on function public.batch_photo_claim(int), public.batch_photo_attach(uuid, uuid, text), public.batch_photo_fail(uuid, uuid, text, boolean),
  public.batch_item_result(uuid, text, text, jsonb, uuid, int) to service_role;

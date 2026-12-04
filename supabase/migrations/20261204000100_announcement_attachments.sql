-- =============================================================================
-- Anexos de comunicado (aditiva). Até 5 arquivos de 20 MB por comunicado:
-- PDF, Word, Excel, PowerPoint, texto, CSV e imagens. Executáveis e compactados não são aceitos.
-- Bucket próprio (announcement-files): o tenant-private continua só imagens até 5 MB (fotos de encomenda).
-- Caminho: <tenant>/announcement-files/<32 hex>.<ext>. Tipo conferido pela extensão E pelo MIME gravado no
-- Storage. Leitura: equipe do condomínio ou quem recebeu o comunicado. A imagem antiga (image_path) continua.
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('announcement-files', 'announcement-files', false, 20971520, array[
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'text/csv'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table public.announcement_files (
  id uuid primary key default gen_random_uuid(),
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  position smallint not null check (position between 1 and 5),
  path text not null unique,
  name text not null check (length(name) between 1 and 120),
  mime text not null,
  kind text not null check (kind in ('pdf', 'image', 'doc', 'sheet', 'slides', 'text')),
  size bigint not null check (size between 1 and 20971520),
  unique (announcement_id, position)
);
alter table public.announcement_files enable row level security;
revoke all on public.announcement_files from public, anon, authenticated;

/** Extensão → (tipo exibido, MIME aceito). Fonte única para upload, envio e leitura. */
create function app.announcement_file_kind(p_ext text, p_mime text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_ext = 'pdf' and p_mime = 'application/pdf' then 'pdf'
    when p_ext in ('jpg', 'jpeg') and p_mime = 'image/jpeg' then 'image'
    when p_ext = 'png' and p_mime = 'image/png' then 'image'
    when p_ext = 'webp' and p_mime = 'image/webp' then 'image'
    when p_ext = 'doc' and p_mime = 'application/msword' then 'doc'
    when p_ext = 'docx' and p_mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then 'doc'
    when p_ext = 'xls' and p_mime = 'application/vnd.ms-excel' then 'sheet'
    when p_ext = 'xlsx' and p_mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' then 'sheet'
    when p_ext = 'csv' and p_mime in ('text/csv', 'text/plain') then 'sheet'
    when p_ext = 'ppt' and p_mime = 'application/vnd.ms-powerpoint' then 'slides'
    when p_ext = 'pptx' and p_mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation' then 'slides'
    when p_ext = 'txt' and p_mime = 'text/plain' then 'text'
  end
$$;

-- Upload: equipe com permissão de comunicado, pasta do próprio condomínio e extensão permitida.
create function app.can_upload_announcement_attachment(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_name ~ '^[0-9a-f-]{36}/announcement-files/[0-9a-f]{32}\.(pdf|jpg|jpeg|png|webp|doc|docx|xls|xlsx|csv|ppt|pptx|txt)$'
     and app.can_announce(app.path_tenant(p_name))
$$;

-- Leitura: equipe do condomínio ou destinatário do comunicado que contém o arquivo.
create function app.can_read_announcement_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_staff(app.path_tenant(p_name)) or exists (select 1 from public.announcement_files f
      join public.announcement_recipients r on r.announcement_id = f.announcement_id and r.user_id = auth.uid()
     where f.tenant_id = app.path_tenant(p_name) and f.path = p_name)
$$;
revoke all on function app.announcement_file_kind(text, text), app.can_upload_announcement_attachment(text), app.can_read_announcement_file(text)
  from public, anon;
grant execute on function app.can_upload_announcement_attachment(text), app.can_read_announcement_file(text) to authenticated;

drop policy if exists pp_announcement_files_insert on storage.objects;
create policy pp_announcement_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'announcement-files' and app.can_upload_announcement_attachment(name));
drop policy if exists pp_announcement_files_select on storage.objects;
create policy pp_announcement_files_select on storage.objects for select to authenticated
  using (bucket_id = 'announcement-files' and app.can_read_announcement_file(name));

/** Anexos de um comunicado, em ordem (para central, pop-up e histórico). */
create function app.announcement_files_json(p_announcement uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('path', f.path, 'name', f.name, 'kind', f.kind, 'mime', f.mime, 'size', f.size) order by f.position), '[]'::jsonb)
    from public.announcement_files f where f.announcement_id = p_announcement
$$;
revoke all on function app.announcement_files_json(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Envio com anexos. Reusa announcement_send (destino, central, push) e grava os arquivos na mesma transação.
-- -----------------------------------------------------------------------------
create function public.announcement_send_v2(p_tenant uuid, p_title text, p_body text, p_scope text, p_blocks text[], p_units uuid[], p_files jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb; f jsonb; i int := 0; v_ext text; v_kind text; o record; v_name text;
begin
  perform app.require(app.can_announce(p_tenant), 'Somente o síndico ou quem gerencia o condomínio envia comunicados.');
  if p_files is not null and jsonb_typeof(p_files) <> 'array' then raise exception 'Anexos inválidos.' using errcode = '22023'; end if;
  if jsonb_array_length(coalesce(p_files, '[]'::jsonb)) > 5 then raise exception 'Anexe no máximo 5 arquivos.' using errcode = '22023'; end if;
  -- Valida tudo antes de enviar (nada parcial).
  for f in select value from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) loop
    v_name := btrim(coalesce(f->>'name', ''));
    if length(v_name) not between 1 and 120 or v_name ~ '[/\\:*?"<>|]' or v_name ~ '^\.' then
      raise exception 'Nome de arquivo inválido: use só letras, números, espaços e pontos.' using errcode = '22023';
    end if;
    if coalesce(f->>'path', '') !~ ('^' || p_tenant::text || '/announcement-files/[0-9a-f]{32}\.[a-z]{3,4}$') then
      raise exception 'Anexo inválido. Envie o arquivo de novo.' using errcode = '22023';
    end if;
    select o2.metadata into o from storage.objects o2 where o2.bucket_id = 'announcement-files' and o2.name = f->>'path';
    if not found then raise exception 'Anexo inválido. Envie o arquivo de novo.' using errcode = '22023'; end if;
    if coalesce((o.metadata->>'size')::bigint, 0) > 20971520 then raise exception 'Cada arquivo pode ter no máximo 20 MB.' using errcode = '22023'; end if;
    v_ext := lower(substring(f->>'path' from '\.([a-z]+)$'));
    if app.announcement_file_kind(v_ext, o.metadata->>'mimetype') is null then
      raise exception 'Tipo de arquivo não permitido: use PDF, Word, Excel, PowerPoint, texto, CSV ou imagem.' using errcode = '22023';
    end if;
    if exists (select 1 from public.announcement_files x where x.path = f->>'path') then
      raise exception 'Este arquivo já foi usado em outro comunicado. Anexe de novo.' using errcode = '22023';
    end if;
  end loop;
  r := public.announcement_send(p_tenant, p_title, p_body, p_scope, p_blocks, p_units, null);
  for f in select value from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) loop
    i := i + 1;
    select o2.metadata into o from storage.objects o2 where o2.bucket_id = 'announcement-files' and o2.name = f->>'path';
    v_ext := lower(substring(f->>'path' from '\.([a-z]+)$'));
    v_kind := app.announcement_file_kind(v_ext, o.metadata->>'mimetype');
    insert into public.announcement_files (announcement_id, tenant_id, position, path, name, mime, kind, size)
    values ((r->>'id')::uuid, p_tenant, i, f->>'path', btrim(f->>'name'), o.metadata->>'mimetype', v_kind, coalesce((o.metadata->>'size')::bigint, 1));
  end loop;
  return r || jsonb_build_object('attachments', i);
end $$;
revoke all on function public.announcement_send_v2(uuid, text, text, text, text[], uuid[], jsonb) from public, anon;
grant execute on function public.announcement_send_v2(uuid, text, text, text, text[], uuid[], jsonb) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Leituras com anexos (mesmas assinaturas e grants)
-- -----------------------------------------------------------------------------
create or replace function public.my_notifications(p_tenant uuid, p_unread boolean default false, p_before timestamptz default null, p_limit int default 20)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when app.is_member(p_tenant) then jsonb_build_object(
    'unread', (select count(*) from public.notifications where tenant_id = p_tenant and user_id = auth.uid() and read_at is null),
    'items', coalesce((select jsonb_agg(to_jsonb(n) - 'user_id' - 'tenant_id' || jsonb_build_object('package_status', (
        select pk.status from public.packages pk where pk.tenant_id = p_tenant and pk.id = n.package_id
           and (app.is_staff(p_tenant) or pk.unit_id = any (app.resident_units(p_tenant)))),
        'image_path', (select a.image_path from public.announcements a where a.id = n.announcement_id and a.tenant_id = p_tenant),
        'attachments', case when n.announcement_id is null then '[]'::jsonb else app.announcement_files_json(n.announcement_id) end) order by n.created_at desc) from (
        select * from public.notifications where tenant_id = p_tenant and user_id = auth.uid()
          and (not p_unread or read_at is null) and (p_before is null or created_at < p_before)
        order by created_at desc limit least(greatest(coalesce(p_limit, 20), 1), 50)) n), '[]'::jsonb)) end
$$;

create or replace function public.resident_pending_announcement(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', n.id, 'title', n.title, 'body', n.body, 'image_path', a.image_path, 'created_at', n.created_at,
      'attachments', app.announcement_files_json(a.id))
    from public.notifications n
    join public.announcements a on a.id = n.announcement_id and a.tenant_id = n.tenant_id
   where n.tenant_id = p_tenant and n.user_id = auth.uid() and n.kind = 'announcement' and n.read_at is null
     and app.has_role(p_tenant, array['morador'])
   order by n.created_at, n.id limit 1
$$;

create or replace function public.announcement_list(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.can_announce(p_tenant), 'Somente o síndico ou quem gerencia o condomínio vê os comunicados.');
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'body', a.body, 'scope', a.scope, 'blocks', a.blocks,
      'units', (select jsonb_agg(app.unit_display(p_tenant, u.block, u.label)) from public.units u where u.id = any (a.unit_ids)),
      'image_path', a.image_path, 'attachments', app.announcement_files_json(a.id), 'recipients', a.recipients, 'created_at', a.created_at,
      'read', (select count(*) from public.notifications n where n.announcement_id = a.id and n.read_at is not null),
      'author', (select p.full_name from public.profiles p where p.id = a.created_by)) order by a.created_at desc)
    from (select * from public.announcements where tenant_id = p_tenant order by created_at desc limit 50) a), '[]'::jsonb);
end $$;

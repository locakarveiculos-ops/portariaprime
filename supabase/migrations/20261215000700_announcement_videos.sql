-- Comunicados com vídeo (aditiva): MP4, MOV (iPhone) e WebM, até 50 MB (limite de upload do projeto).
-- Demais anexos continuam até 20 MB. Mesmas regras de acesso: envia quem pode comunicar; lê equipe ou destinatário.

update storage.buckets
   set file_size_limit = 52428800,
       allowed_mime_types = (select array_agg(distinct m) from unnest(coalesce(allowed_mime_types, '{}'::text[])
         || array['video/mp4', 'video/quicktime', 'video/webm']) m)
 where id = 'announcement-files';

alter table public.announcement_files drop constraint if exists announcement_files_kind_check;
alter table public.announcement_files add constraint announcement_files_kind_check
  check (kind in ('pdf', 'image', 'doc', 'sheet', 'slides', 'text', 'video'));
alter table public.announcement_files drop constraint if exists announcement_files_size_check;
alter table public.announcement_files add constraint announcement_files_size_check
  check (size >= 1 and size <= case when kind = 'video' then 52428800 else 20971520 end);

create or replace function app.announcement_file_kind(p_ext text, p_mime text) returns text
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
    when p_ext = 'mp4' and p_mime = 'video/mp4' then 'video'
    when p_ext = 'mov' and p_mime = 'video/quicktime' then 'video'
    when p_ext = 'webm' and p_mime = 'video/webm' then 'video'
  end
$$;

create or replace function app.can_upload_announcement_attachment(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_name ~ '^[0-9a-f-]{36}/announcement-files/[0-9a-f]{32}\.(pdf|jpg|jpeg|png|webp|doc|docx|xls|xlsx|csv|ppt|pptx|txt|mp4|mov|webm)$'
     and app.can_announce(app.path_tenant(p_name))
$$;

-- Envio: limite por tipo (vídeo 50 MB, demais 20 MB) e mensagem de tipo atualizada.
do $$
declare src text; r record;
begin
  src := pg_get_functiondef('public.announcement_send_v2(uuid,text,text,text,text[],uuid[],jsonb)'::regprocedure);
  for r in select * from (values
    ('if coalesce((o.metadata->>''size'')::bigint, 0) > 20971520 then raise exception ''Cada arquivo pode ter no máximo 20 MB.'' using errcode = ''22023''; end if;',
     'if coalesce((o.metadata->>''size'')::bigint, 0) > (case when app.announcement_file_kind(lower(substring(f->>''path'' from ''\.([a-z0-9]+)$'')), o.metadata->>''mimetype'') = ''video'' then 52428800 else 20971520 end) then
      raise exception ''Arquivo grande demais: vídeo até 50 MB; demais arquivos até 20 MB.'' using errcode = ''22023''; end if;'),
    ('Tipo de arquivo não permitido: use PDF, Word, Excel, PowerPoint, texto, CSV ou imagem.',
     'Tipo de arquivo não permitido: use PDF, Word, Excel, PowerPoint, texto, CSV, imagem ou vídeo (MP4, MOV ou WebM).'),
    ('/announcement-files/[0-9a-f]{32}\.[a-z]{3,4}$''',
     '/announcement-files/[0-9a-f]{32}\.[a-z0-9]{3,4}$'''),
    ('v_ext := lower(substring(f->>''path'' from ''\.([a-z]+)$''));',
     'v_ext := lower(substring(f->>''path'' from ''\.([a-z0-9]+)$''));')
  ) as x(needle, replacement) loop
    if (length(src) - length(replace(src, r.needle, ''))) / length(r.needle) < 1 then
      raise exception 'Definição inesperada: announcement_send_v2 (%)', left(r.needle, 40);
    end if;
    src := replace(src, r.needle, r.replacement);
  end loop;
  execute src;
end $$;

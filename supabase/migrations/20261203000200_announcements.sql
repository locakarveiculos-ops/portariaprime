-- =============================================================================
-- Comunicados do síndico pelo app (aditiva). Sem WhatsApp e sem e-mail.
-- O síndico (permissão 'settings' ou 'approve') envia título, texto e uma imagem opcional para:
--   todos os moradores ativos, um ou mais blocos, ou unidades específicas.
-- Cada morador ativo do destino recebe na central do app (sino / Notificações) e um push no celular
-- (só quem ativou as notificações do app). A imagem fica no bucket privado e só abre para a equipe e
-- para quem recebeu o comunicado.
-- =============================================================================

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  title text not null check (length(btrim(title)) between 2 and 120),
  body text not null check (length(btrim(body)) between 2 and 2000),
  scope text not null check (scope in ('all', 'blocks', 'units')),
  blocks text[],
  unit_ids uuid[],
  image_path text,
  recipients int not null default 0,
  created_at timestamptz not null default now()
);
create index announcements_tenant_idx on public.announcements (tenant_id, created_at desc);

create table public.announcement_recipients (
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (announcement_id, user_id)
);
create index announcement_recipients_user_idx on public.announcement_recipients (tenant_id, user_id);

alter table public.announcements enable row level security;
alter table public.announcement_recipients enable row level security;
revoke all on public.announcements, public.announcement_recipients from public, anon, authenticated;

-- Liga a notificação da central ao comunicado (imagem e texto completo vêm de lá).
alter table public.notifications add column if not exists announcement_id uuid references public.announcements(id) on delete cascade;

create function app.can_announce(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.has_perm(p_tenant, 'settings') or app.has_perm(p_tenant, 'approve')
$$;

-- -----------------------------------------------------------------------------
-- Envio
-- -----------------------------------------------------------------------------
create function public.announcement_send(p_tenant uuid, p_title text, p_body text, p_scope text, p_blocks text[], p_units uuid[], p_image_path text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.announcements; v_n int; v_blocks text[];
begin
  perform app.require(app.can_announce(p_tenant), 'Somente o síndico ou quem gerencia o condomínio envia comunicados.');
  if length(btrim(coalesce(p_title, ''))) not between 2 and 120 then raise exception 'Informe um título (2 a 120 caracteres).' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_body, ''))) not between 2 and 2000 then raise exception 'Escreva a mensagem (2 a 2000 caracteres).' using errcode = '22023'; end if;
  if coalesce(p_scope, '') not in ('all', 'blocks', 'units') then raise exception 'Escolha para quem enviar.' using errcode = '22023'; end if;
  if p_scope = 'blocks' then
    v_blocks := array(select distinct app.norm_block(b) from unnest(coalesce(p_blocks, '{}')) b where app.norm_block(b) is not null);
    if cardinality(v_blocks) = 0 then raise exception 'Escolha pelo menos um bloco.' using errcode = '22023'; end if;
  end if;
  if p_scope = 'units' then
    if cardinality(coalesce(p_units, '{}')) = 0 then raise exception 'Escolha pelo menos uma unidade.' using errcode = '22023'; end if;
    if exists (select 1 from unnest(p_units) x where not exists (select 1 from public.units u where u.tenant_id = p_tenant and u.id = x and u.active)) then
      raise exception 'Unidade inválida para este condomínio.' using errcode = '22023';
    end if;
  end if;
  if p_image_path is not null then
    if p_image_path !~ ('^' || p_tenant::text || '/announcements/[0-9a-f]{32}\.jpg$')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'tenant-private' and o.name = p_image_path) then
      raise exception 'Imagem inválida. Envie a foto de novo.' using errcode = '22023';
    end if;
  end if;

  insert into public.announcements (tenant_id, created_by, title, body, scope, blocks, unit_ids, image_path)
  values (p_tenant, auth.uid(), btrim(p_title), btrim(p_body), p_scope, v_blocks, case when p_scope = 'units' then p_units end, p_image_path)
  returning * into a;

  -- Destinatários: moradores ativos com vínculo ativo em unidade ativa do destino (uma linha por pessoa).
  insert into public.announcement_recipients (announcement_id, tenant_id, user_id)
  select distinct a.id, p_tenant, um.user_id
    from public.unit_memberships um
    join public.tenant_memberships m on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
    join public.units u on u.tenant_id = um.tenant_id and u.id = um.unit_id and u.active
   where um.tenant_id = p_tenant and um.status = 'active'
     and (p_scope = 'all' or (p_scope = 'blocks' and app.norm_block(u.block) = any (v_blocks)) or (p_scope = 'units' and u.id = any (p_units)));
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'Nenhum morador ativo nesse destino.' using errcode = 'P0001'; end if;
  update public.announcements set recipients = v_n where id = a.id;

  insert into public.notifications (tenant_id, user_id, kind, title, body, announcement_id)
  select p_tenant, r.user_id, 'announcement', a.title, a.body, a.id from public.announcement_recipients r where r.announcement_id = a.id;
  -- Push pela fila (respeita a configuração do condomínio); o texto completo fica no app.
  insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload)
  select p_tenant, 'announcement', 'push', r.user_id::text, a.id::text, '{}'::jsonb
    from public.announcement_recipients r
   where r.announcement_id = a.id and coalesce((select s.notify_push from public.tenant_settings s where s.tenant_id = p_tenant), true)
  on conflict do nothing;
  perform app.audit(p_tenant, 'announcement.sent', 'announcement', a.id::text, jsonb_build_object('scope', p_scope, 'recipients', v_n));
  return jsonb_build_object('id', a.id, 'recipients', v_n);
end $$;

/** Histórico do condomínio (síndico). */
create function public.announcement_list(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.can_announce(p_tenant), 'Somente o síndico ou quem gerencia o condomínio vê os comunicados.');
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'body', a.body, 'scope', a.scope, 'blocks', a.blocks,
      'units', (select jsonb_agg(app.unit_display(p_tenant, u.block, u.label)) from public.units u where u.id = any (a.unit_ids)),
      'image_path', a.image_path, 'recipients', a.recipients, 'created_at', a.created_at,
      'read', (select count(*) from public.notifications n where n.announcement_id = a.id and n.read_at is not null),
      'author', (select p.full_name from public.profiles p where p.id = a.created_by)) order by a.created_at desc)
    from (select * from public.announcements where tenant_id = p_tenant order by created_at desc limit 50) a), '[]'::jsonb);
end $$;

/** Blocos do condomínio (para o seletor do síndico). */
create function public.announcement_blocks(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.can_announce(p_tenant));
  return coalesce((select jsonb_agg(b order by b) from (select distinct btrim(block) b from public.units
     where tenant_id = p_tenant and active and nullif(btrim(block), '') is not null) x), '[]'::jsonb);
end $$;

revoke all on function app.can_announce(uuid) from public, anon, authenticated;
revoke all on function public.announcement_send(uuid, text, text, text, text[], uuid[], text), public.announcement_list(uuid),
  public.announcement_blocks(uuid) from public, anon;
grant execute on function public.announcement_send(uuid, text, text, text, text[], uuid[], text), public.announcement_list(uuid),
  public.announcement_blocks(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Central do morador: a notificação do comunicado traz a imagem (mesma assinatura e grants).
-- -----------------------------------------------------------------------------
create or replace function public.my_notifications(p_tenant uuid, p_unread boolean default false, p_before timestamptz default null, p_limit int default 20)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when app.is_member(p_tenant) then jsonb_build_object(
    'unread', (select count(*) from public.notifications where tenant_id = p_tenant and user_id = auth.uid() and read_at is null),
    'items', coalesce((select jsonb_agg(to_jsonb(n) - 'user_id' - 'tenant_id' || jsonb_build_object('package_status', (
        select pk.status from public.packages pk where pk.tenant_id = p_tenant and pk.id = n.package_id
           and (app.is_staff(p_tenant) or pk.unit_id = any (app.resident_units(p_tenant)))),
        'image_path', (select a.image_path from public.announcements a where a.id = n.announcement_id and a.tenant_id = p_tenant)) order by n.created_at desc) from (
        select * from public.notifications where tenant_id = p_tenant and user_id = auth.uid()
          and (not p_unread or read_at is null) and (p_before is null or created_at < p_before)
        order by created_at desc limit least(greatest(coalesce(p_limit, 20), 1), 50)) n), '[]'::jsonb)) end
$$;

-- -----------------------------------------------------------------------------
-- Storage: imagem do comunicado (upload pelo síndico; leitura pela equipe e por quem recebeu)
-- -----------------------------------------------------------------------------
create function app.can_upload_announcement_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select split_part(p_name, '/', 2) = 'announcements' and app.can_announce(app.path_tenant(p_name))
     and p_name ~ '^[0-9a-f-]{36}/announcements/[0-9a-f]{32}\.jpg$'
$$;
revoke all on function app.can_upload_announcement_file(text) from public, anon;
grant execute on function app.can_upload_announcement_file(text) to authenticated;
drop policy if exists pp_private_announcement_insert on storage.objects;
create policy pp_private_announcement_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'tenant-private' and app.can_upload_announcement_file(name));

-- Leitura do bucket privado: regra vigente + imagem de comunicado para quem recebeu.
-- NÃO renomeia app.can_read_package_file: as políticas do Storage guardam a função pelo OID; renomear faria todas as
-- políticas chamarem a versão antiga (sem grant) e quebraria a leitura de todas as fotos. Em vez disso, copia a regra
-- vigente para app.can_read_package_file_base e redefine a original (mesmo OID, mesma assinatura e grants).
do $$ declare src text; begin
  select pg_get_functiondef('app.can_read_package_file(text)'::regprocedure) into src;
  if position('announcement_recipients' in src) = 0 then
    src := regexp_replace(src, 'FUNCTION app\.can_read_package_file\(', 'FUNCTION app.can_read_package_file_base(');
    if position('can_read_package_file_base' in src) = 0 then raise exception 'Não foi possível copiar a regra de leitura'; end if;
    execute src;
  end if;
end $$;
revoke all on function app.can_read_package_file_base(text) from public, anon;
grant execute on function app.can_read_package_file_base(text) to authenticated;
create or replace function app.can_read_package_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when split_part(p_name, '/', 2) = 'announcements' then
      app.is_staff(app.path_tenant(p_name)) or exists (select 1 from public.announcements a
        join public.announcement_recipients r on r.announcement_id = a.id and r.user_id = auth.uid()
       where a.tenant_id = app.path_tenant(p_name) and a.image_path = p_name)
    else app.can_read_package_file_base(p_name) end
$$;

-- -----------------------------------------------------------------------------
-- Fila: evento novo (push ao destinatário, enquanto morador ativo do condomínio)
-- -----------------------------------------------------------------------------
do $$ declare def text; begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.notification_jobs'::regclass and conname = 'notification_jobs_event_check';
  if def is null then raise exception 'CHECK de eventos não encontrado'; end if;
  if position('announcement' in def) = 0 then
    alter table public.notification_jobs drop constraint notification_jobs_event_check;
    execute 'alter table public.notification_jobs add constraint notification_jobs_event_check CHECK (event = ''announcement'' OR (' || substr(def, 7) || '))';
  end if;
end $$;

create function app.announcement_allowed(j public.notification_jobs) returns boolean
language sql stable security definer set search_path = '' as $$
  select j.channel = 'push' and exists (select 1 from public.announcement_recipients r
      join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = r.user_id and m.role = 'morador' and m.status = 'active'
      join public.tenants t on t.id = r.tenant_id and t.status = 'active'
     where r.announcement_id::text = j.ref_id and r.tenant_id = j.tenant_id and r.user_id::text = j.recipient)
$$;
revoke all on function app.announcement_allowed(public.notification_jobs) from public, anon, authenticated;

do $$ declare src text; begin
  select pg_get_functiondef('app.notification_allowed(public.notification_jobs)'::regprocedure) into src;
  if position('announcement_allowed' in src) = 0 then
    src := regexp_replace(src, '(begin\s*\r?\n)', E'\\1  if j.event = ''announcement'' then return app.announcement_allowed(j); end if;\n');
    if position('announcement_allowed' in src) = 0 then raise exception 'Não foi possível encadear autorização do comunicado'; end if;
    execute src;
  end if;
end $$;

-- Contexto do push: título do comunicado (o texto completo fica no app).
alter function public.notification_context(uuid) rename to notification_context_before_announcements;
alter function public.notification_context_before_announcements(uuid) set schema app;
create function public.notification_context(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb := app.notification_context_before_announcements(p_job); j public.notification_jobs;
begin
  select * into j from public.notification_jobs where id = p_job;
  if j.event = 'announcement' then
    v := coalesce(v, '{}'::jsonb) || coalesce((select jsonb_build_object('announcement', jsonb_build_object('title', a.title, 'body', left(a.body, 140)))
      from public.announcements a where a.id::text = j.ref_id and a.tenant_id = j.tenant_id), '{}'::jsonb);
  end if;
  return v;
end $$;
revoke all on function public.notification_context(uuid), app.notification_context_before_announcements(uuid) from public, anon, authenticated;
grant execute on function public.notification_context(uuid), app.notification_context_before_announcements(uuid) to service_role;

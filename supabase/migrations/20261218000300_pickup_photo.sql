-- =============================================================================
-- Foto na retirada (opcional, por condomínio). DESLIGADA em todos os condomínios por padrão.
--  * app.pickup_photo_settings: decisão do síndico (has_perm 'settings') do próprio condomínio, com controle de versão.
--  * Ativar/desativar = transação única: preferência + nova versão do termo LGPD do condomínio (privacy_terms, seção
--    com chave estável) + comunicado individual a cada morador ativo (caixa + push genérico) + auditoria.
--  * app.pickup_photo_acts: escolha de quem retira (com/sem foto) por ato de retirada, foto opcional (só metadados; os
--    bytes ficam no R2 privado, nunca no banco/Storage), prazo calculado no servidor, autorização de envio de uso único.
--  * Consulta: só síndico com 'settings', senha recente, motivo estruturado; tentativas registradas (append-only).
--  * Trava de emergência (app.config) só DESLIGA captura/consulta; nunca liga ninguém.
-- Nenhum dado é alterado por esta migration: nenhum condomínio fica habilitado e nenhum aviso é criado.
-- =============================================================================

-- 1) Preferência por condomínio --------------------------------------------------------------------------------------
create table app.pickup_photo_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  enabled boolean not null default false,
  retention_days int not null default 90 check (retention_days between 1 and 90),
  legal_basis text check (legal_basis is null or legal_basis in ('consentimento', 'legitimo_interesse', 'exercicio_regular_direitos')),
  controller_contact text check (controller_contact is null or length(controller_contact) between 5 and 200),
  request_channel text check (request_channel is null or length(request_channel) between 5 and 200),
  assessment text check (assessment is null or length(assessment) between 20 and 1000),
  privacy_term_id uuid,
  notice_pending boolean not null default false,
  version int not null default 0,
  enabled_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
revoke all on app.pickup_photo_settings from public, anon, authenticated;

create or replace function app.pickup_photo_emergency() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value = 'on' from app.config where key = 'pickup_photo_emergency_stop'), false)
$$;
create or replace function app.pickup_photo_view_blocked() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value = 'on' from app.config where key = 'pickup_photo_view_block'), false)
$$;

-- 2) Comunicados de privacidade e destinatários ------------------------------------------------------------------------
create table public.privacy_notices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  privacy_term_id uuid not null,
  kind text not null check (kind in ('pickup_photo_enabled', 'pickup_photo_disabled', 'pickup_photo_changed')),
  title text not null,
  body text not null,
  change_summary text not null,
  retention_days int,
  effective_at timestamptz not null,
  idempotency_key uuid not null,
  recipients_total int not null default 0,
  status text not null default 'published' check (status in ('published', 'superseded')),
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key),
  unique (tenant_id, id),
  foreign key (tenant_id, privacy_term_id) references public.privacy_terms (tenant_id, id)
);
alter table public.privacy_notices enable row level security;
revoke all on public.privacy_notices from public, anon, authenticated;

create table public.privacy_notice_recipients (
  notice_id uuid not null,
  tenant_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null default 'publicacao' check (source in ('publicacao', 'acesso_posterior')),
  available_at timestamptz not null default now(),
  opened_at timestamptz,
  acknowledged_at timestamptz,
  deferred_at timestamptz,
  primary key (notice_id, user_id),
  foreign key (tenant_id, notice_id) references public.privacy_notices (tenant_id, id) on delete cascade
);
create index privacy_notice_recipients_user on public.privacy_notice_recipients (user_id, tenant_id);
alter table public.privacy_notice_recipients enable row level security;
revoke all on public.privacy_notice_recipients from public, anon, authenticated;

-- 3) Atos de retirada (escolha + foto opcional) e trilha de consultas -------------------------------------------------
create table app.pickup_photo_acts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  act_id uuid not null,
  choice text not null check (choice in ('com_foto', 'sem_foto')),
  status text not null check (status in ('sem_foto', 'aguardando_envio', 'disponivel', 'falha', 'expirada', 'excluida')),
  operator_id uuid not null,
  privacy_term_id uuid,
  retention_days int,
  picked_up_at timestamptz not null,
  object_key text unique check (object_key is null or object_key ~ '^t/[0-9a-f-]{36}/[0-9a-f]{32}\.jpg$'),
  upload_token_hash text unique,
  upload_expires_at timestamptz,
  bytes int check (bytes is null or bytes between 1 and 1048576),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  stored_at timestamptz,
  expires_at timestamptz,
  deleted_at timestamptz,
  delete_attempts int not null default 0,
  next_delete_at timestamptz,
  last_error text check (last_error is null or length(last_error) <= 300),
  created_at timestamptz not null default now(),
  unique (tenant_id, act_id),
  check (choice = 'com_foto' or (status = 'sem_foto' and object_key is null)),
  check (status <> 'disponivel' or (sha256 is not null and bytes is not null and expires_at is not null))
);
create index pickup_photo_acts_cleanup on app.pickup_photo_acts (status, expires_at) where deleted_at is null and object_key is not null;
revoke all on app.pickup_photo_acts from public, anon, authenticated;

create table app.pickup_photo_packages (
  act uuid not null references app.pickup_photo_acts(id) on delete cascade,
  tenant_id uuid not null,
  package_id uuid primary key,                       -- uma escolha/foto por encomenda: nunca reaproveitada
  foreign key (tenant_id, package_id) references public.packages (tenant_id, id)
);
revoke all on app.pickup_photo_packages from public, anon, authenticated;

create table app.pickup_photo_access_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  user_id uuid,
  package_id uuid,
  act uuid,
  action text not null check (action in ('view', 'delete_early')),
  result text not null check (result in ('allowed', 'denied')),
  reason_category text,
  reason_text text check (reason_text is null or length(reason_text) <= 500),
  case_ref text check (case_ref is null or length(case_ref) <= 80),
  detail text check (detail is null or length(detail) <= 200),
  created_at timestamptz not null default now()
);
create index pickup_photo_access_log_tenant on app.pickup_photo_access_log (tenant_id, created_at desc);
revoke all on app.pickup_photo_access_log from public, anon, authenticated;
create trigger pickup_photo_access_log_append_only before update or delete on app.pickup_photo_access_log
  for each row execute function app.block_mutation();

-- 4) Textos (preenchidos com os dados do cadastro na data da publicação) ---------------------------------------------
create or replace function app.pickup_photo_basis_label(p text) returns text
language sql immutable set search_path = '' as $$
  select case p when 'consentimento' then 'consentimento específico de quem retira, livre e revogável (art. 7º, I, e art. 11, I, da LGPD)'
                when 'legitimo_interesse' then 'legítimo interesse do condomínio na segurança das entregas (art. 7º, IX, da LGPD), com avaliação registrada'
                when 'exercicio_regular_direitos' then 'exercício regular de direitos em eventual contestação (art. 7º, VI, e art. 11, II, d, da LGPD)'
                else 'a definir pelo controlador' end
$$;

create or replace function app.pickup_photo_section(p_tenant uuid, s app.pickup_photo_settings, p_enabled boolean, p_at timestamptz) returns text
language plpgsql stable security definer set search_path = '' as $$
declare t public.tenants; v_date text;
begin
  select * into t from public.tenants where id = p_tenant;
  v_date := to_char(p_at at time zone coalesce(t.timezone, 'America/Sao_Paulo'), 'DD/MM/YYYY');
  if not p_enabled then
    return '[secao:foto-retirada]' || E'\n' || 'Foto na retirada de encomendas — coleta desativada' || E'\n\n' ||
      'Desde ' || v_date || ', o condomínio não registra mais fotos de quem retira encomendas. Fotos registradas antes seguem o prazo de exclusão informado quando foram feitas e são excluídas automaticamente ao fim dele.' || E'\n' ||
      'Para exercer seus direitos (acesso, informação, eliminação): ' || coalesce(s.request_channel, 'administração do condomínio') || '.' || E'\n' ||
      '[/secao:foto-retirada]';
  end if;
  return '[secao:foto-retirada]' || E'\n' || 'Foto na retirada de encomendas' || E'\n\n' ||
    'Finalidade: esclarecer dúvidas e contestações sobre a retirada de encomendas na portaria.' || E'\n' ||
    'Responsável pelo tratamento (controlador): ' || t.name || coalesce(', CPF/CNPJ ' || nullif(t.document, ''), '') || '. Contato: ' || s.controller_contact || '.' || E'\n' ||
    'Base legal definida pelo controlador: ' || app.pickup_photo_basis_label(s.legal_basis) || '.' || E'\n' ||
    'A foto é opcional: em cada retirada, quem retira escolhe na tela "Continuar com foto" ou "Continuar sem foto". A retirada sem foto continua disponível, com as mesmas conferências de sempre. A escolha de um morador não vale para familiares, entregadores ou outras pessoas.' || E'\n' ||
    'Dados envolvidos: uma imagem de quem retira, registrada ao confirmar a assinatura, com data e horário, ligada ao comprovante daquela retirada. Não há reconhecimento facial, biometria, áudio, vídeo, nem envio a inteligência artificial.' || E'\n' ||
    'Acesso: somente o síndico autorizado, no painel, com motivo registrado (contestação ou apuração de ocorrência). Cada consulta é registrada. Porteiros, moradores e o suporte da plataforma não veem a foto.' || E'\n' ||
    'Armazenamento: armazenamento privado de objetos (Cloudflare R2), operado para o condomínio pela plataforma Portaria Prime, com aplicação hospedada na Vercel e banco de dados no Supabase. Esses operadores podem tratar dados fora do Brasil; a transferência internacional segue as garantias contratuais de cada operador.' || E'\n' ||
    'Prazo: a foto é excluída em até ' || s.retention_days || ' dias após a retirada. Exceção: preservação específica por obrigação legal ou ordem de autoridade, registrada com responsável, motivo e data de revisão.' || E'\n' ||
    'Direitos do titular (acesso, informação, correção, eliminação' || case when s.legal_basis = 'consentimento' then ', revogação do consentimento' else '' end || '): ' || s.request_channel || '. Quem retira em nome de outra pessoa tem os mesmos direitos.' || E'\n' ||
    'Necessidade e proporcionalidade (avaliação do condomínio): ' || s.assessment || E'\n' ||
    'Vigência desta seção: ' || v_date || '.' || E'\n' ||
    '[/secao:foto-retirada]';
end $$;

create or replace function app.pickup_photo_notice_body(p_tenant uuid, s app.pickup_photo_settings, p_enabled boolean, p_at timestamptz) returns text
language sql stable security definer set search_path = '' as $$
  select case when p_enabled then
    t.name || ' passou a oferecer, a partir de ' || to_char(p_at at time zone coalesce(t.timezone, 'America/Sao_Paulo'), 'DD/MM/YYYY') ||
    ', a opção de tirar uma foto de quem retira a encomenda para ajudar a esclarecer dúvidas sobre a entrega. Você pode retirar normalmente sem foto. ' ||
    'Se escolher a foto ao confirmar a assinatura, ela ficará em armazenamento privado por até ' || s.retention_days ||
    ' dias. Só o síndico autorizado poderá consultá-la no painel, com justificativa. Consulte o aviso completo ou fale com ' ||
    s.request_channel || ' para exercer seus direitos.'
  else
    t.name || ' deixou de registrar fotos na retirada de encomendas a partir de ' || to_char(p_at at time zone coalesce(t.timezone, 'America/Sao_Paulo'), 'DD/MM/YYYY') ||
    '. Fotos feitas antes seguem o prazo de exclusão informado na época. Dúvidas ou pedidos: ' || coalesce(s.request_channel, 'administração do condomínio') || '.'
  end from public.tenants t where t.id = p_tenant
$$;

-- 5) Publicação: nova versão do termo + comunicado individual (mesma transação do chamador) --------------------------
create or replace function app.pickup_photo_publish(p_tenant uuid, s app.pickup_photo_settings, p_enabled boolean, p_kind text, p_idem uuid)
returns public.privacy_notices
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := app.now(); cur public.privacy_terms; base text; v_content text; v_term public.privacy_terms;
        n public.privacy_notices; v_title text := 'Atualização de privacidade na retirada de encomendas'; v_rec int;
begin
  perform pg_advisory_xact_lock(hashtext('privacy_term:' || p_tenant::text));
  select * into cur from public.privacy_terms where tenant_id = p_tenant and status = 'published' for update;
  -- Sem termo próprio: parte do termo efetivo (global da plataforma com o nome do condomínio) ou do padrão do cadastro.
  base := coalesce(cur.content, app.privacy_term_effective(p_tenant)->>'content', app.privacy_term_default());
  -- Chave estável: a seção é substituída, nunca duplicada; o restante do termo personalizado é preservado.
  base := btrim(regexp_replace(base, '\n*\[secao:foto-retirada\].*?\[/secao:foto-retirada\]\n*', E'\n\n', 'g'));
  v_content := base || E'\n\n' || app.pickup_photo_section(p_tenant, s, p_enabled, v_now);
  if cur.id is not null then update public.privacy_terms set status = 'archived' where id = cur.id; end if;
  insert into public.privacy_terms (tenant_id, version, title, content, content_hash, change_note, status, published_at, effective_at, published_by, created_by)
  values (p_tenant, 'foto-' || to_char(v_now at time zone 'UTC', 'YYYYMMDDHH24MISS') || '-' || left(replace(gen_random_uuid()::text, '-', ''), 6),
          coalesce(cur.title, app.privacy_term_effective(p_tenant)->>'title', 'Termo de ciência e aceite — Proteção de dados pessoais'), v_content, '',
          case when p_enabled then 'Seção "Foto na retirada de encomendas" incluída ou atualizada.' else 'Coleta de foto na retirada desativada.' end,
          'published', v_now, v_now, auth.uid(), auth.uid())
  returning * into v_term;
  -- Avisos anteriores deste módulo deixam de ser os vigentes (continuam no histórico de cada morador).
  update public.privacy_notices set status = 'superseded' where tenant_id = p_tenant and status = 'published';
  insert into public.privacy_notices (tenant_id, privacy_term_id, kind, title, body, change_summary, retention_days, effective_at, idempotency_key, created_by)
  values (p_tenant, v_term.id, p_kind, v_title, app.pickup_photo_notice_body(p_tenant, s, p_enabled, v_now),
          case when p_enabled then 'Nova seção "Foto na retirada de encomendas" no termo de privacidade do condomínio (versão ' || v_term.version || '). Prazo de guarda: até ' || s.retention_days || ' dias.'
               else 'A coleta de foto na retirada foi desativada (versão ' || v_term.version || ').' end,
          s.retention_days, v_now, p_idem, auth.uid())
  returning * into n;
  -- Um aviso por morador ativo (todas as unidades, sem duplicar quem tem mais de uma).
  insert into public.privacy_notice_recipients (notice_id, tenant_id, user_id, available_at)
  select n.id, p_tenant, m.user_id, v_now
    from public.tenant_memberships m
   where m.tenant_id = p_tenant and m.role = 'morador' and m.status = 'active'
     and exists (select 1 from public.unit_memberships um join public.units u on u.id = um.unit_id and u.tenant_id = um.tenant_id
                 where um.tenant_id = p_tenant and um.user_id = m.user_id and um.status = 'active' and u.active)
  on conflict do nothing;
  get diagnostics v_rec = row_count;
  update public.privacy_notices set recipients_total = v_rec where id = n.id returning * into n;
  insert into public.notifications (tenant_id, user_id, kind, title, body)
  select p_tenant, r.user_id, 'privacy_update', v_title, n.body from public.privacy_notice_recipients r where r.notice_id = n.id;
  -- Push só como complemento e com texto genérico (sem nome, unidade, foto ou entrega).
  insert into public.notification_jobs (tenant_id, event, channel, recipient, ref_id, payload)
  select p_tenant, 'privacy_update', 'push', r.user_id::text, n.id::text, jsonb_build_object('notice_id', n.id)
    from public.privacy_notice_recipients r
   where r.notice_id = n.id and coalesce((select st.notify_push from public.tenant_settings st where st.tenant_id = p_tenant), true)
     and exists (select 1 from public.push_subscriptions ps where ps.tenant_id = p_tenant and ps.user_id = r.user_id)
  on conflict do nothing;
  perform app.audit(p_tenant, 'privacy_term.published', 'privacy_term', v_term.id::text,
    jsonb_build_object('version', v_term.version, 'hash', v_term.content_hash, 'previous_id', cur.id, 'source', 'pickup_photo'));
  return n;
end $$;
revoke all on function app.pickup_photo_publish(uuid, app.pickup_photo_settings, boolean, text, uuid) from public, anon, authenticated;

-- 6) Síndico: painel, prévia, ativar, desativar, reprocessar --------------------------------------------------------
create or replace function app.pickup_photo_require_sindico(p_tenant uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente o síndico com permissão de configurações altera esta função.');
end $$;

create or replace function public.pickup_photo_admin(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s app.pickup_photo_settings; t public.privacy_terms; tn public.tenants;
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  select * into s from app.pickup_photo_settings where tenant_id = p_tenant;
  select * into t from public.privacy_terms where tenant_id = p_tenant and status = 'published';
  select * into tn from public.tenants where id = p_tenant;
  return jsonb_build_object(
    'tenant', jsonb_build_object('id', tn.id, 'name', tn.name, 'document', tn.document, 'timezone', tn.timezone),
    'enabled', coalesce(s.enabled, false), 'version', coalesce(s.version, 0),
    'retention_days', coalesce(s.retention_days, 90), 'legal_basis', s.legal_basis, 'controller_contact', s.controller_contact,
    'request_channel', s.request_channel, 'assessment', s.assessment, 'enabled_at', s.enabled_at, 'updated_at', s.updated_at,
    'updated_by', (select coalesce(p.full_name, 'Síndico') from public.profiles p where p.id = s.updated_by),
    'notice_pending', coalesce(s.notice_pending, false), 'emergency_stop', app.pickup_photo_emergency(),
    'term', case when t.id is null then null else jsonb_build_object('id', t.id, 'version', t.version, 'published_at', t.published_at,
      'has_section', position('[secao:foto-retirada]' in t.content) > 0) end,
    'active_residents', (select count(*) from public.tenant_memberships m where m.tenant_id = p_tenant and m.role = 'morador' and m.status = 'active'
       and exists (select 1 from public.unit_memberships um join public.units u on u.id = um.unit_id and u.tenant_id = um.tenant_id
                   where um.tenant_id = p_tenant and um.user_id = m.user_id and um.status = 'active' and u.active)),
    'contacts_without_account', (select count(*) from public.resident_contacts c where c.tenant_id = p_tenant and c.active and c.user_id is null),
    'notices', coalesce((select jsonb_agg(x order by x.created_at desc) from (
      select n.id, n.kind, n.status, n.created_at, n.effective_at, n.recipients_total, n.change_summary,
             (select version from public.privacy_terms where id = n.privacy_term_id) term_version,
             (select count(*) from public.privacy_notice_recipients r where r.notice_id = n.id) available,
             (select count(*) from public.privacy_notice_recipients r where r.notice_id = n.id and r.opened_at is not null) opened,
             (select count(*) from public.privacy_notice_recipients r where r.notice_id = n.id and r.acknowledged_at is not null) acknowledged,
             (select count(*) from public.privacy_notice_recipients r where r.notice_id = n.id and r.acknowledged_at is null) pending,
             (select count(*) from public.notification_jobs j where j.tenant_id = p_tenant and j.event = 'privacy_update' and j.ref_id = n.id::text and j.status in ('accepted', 'delivered')) push_accepted,
             (select count(*) from public.notification_jobs j where j.tenant_id = p_tenant and j.event = 'privacy_update' and j.ref_id = n.id::text and j.status = 'failed') push_failed,
             (select count(*) from public.notification_jobs j where j.tenant_id = p_tenant and j.event = 'privacy_update' and j.ref_id = n.id::text and j.status in ('queued', 'sending')) push_queued
        from public.privacy_notices n where n.tenant_id = p_tenant order by n.created_at desc limit 20) x), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('action', a.action, 'at', a.created_at, 'data', a.data) order by a.created_at desc)
        from (select * from public.audit_logs a where a.tenant_id = p_tenant and a.action like 'pickup_photo.%' order by a.created_at desc limit 30) a), '[]'::jsonb));
end $$;

/** Prévia: texto da seção que entraria no termo, diferença resumida, data e público. Não grava nada. */
create or replace function public.pickup_photo_preview(p_tenant uuid, p_retention int, p_legal_basis text, p_controller_contact text,
  p_request_channel text, p_assessment text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s app.pickup_photo_settings; t public.privacy_terms; missing text[] := '{}';
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  select * into s from app.pickup_photo_settings where tenant_id = p_tenant;
  s.tenant_id := p_tenant; s.retention_days := coalesce(p_retention, 90); s.legal_basis := p_legal_basis;
  s.controller_contact := nullif(btrim(p_controller_contact), ''); s.request_channel := nullif(btrim(p_request_channel), ''); s.assessment := nullif(btrim(p_assessment), '');
  if s.legal_basis is null then missing := array_append(missing, 'legal_basis'); end if;
  if coalesce(length(s.controller_contact), 0) < 5 then missing := array_append(missing, 'controller_contact'); end if;
  if coalesce(length(s.request_channel), 0) < 5 then missing := array_append(missing, 'request_channel'); end if;
  if coalesce(length(s.assessment), 0) < 20 then missing := array_append(missing, 'assessment'); end if;
  if s.retention_days not between 1 and 90 then missing := array_append(missing, 'retention_days'); end if;
  select * into t from public.privacy_terms where tenant_id = p_tenant and status = 'published';
  return jsonb_build_object('missing', to_jsonb(missing),
    'section', case when cardinality(missing) = 0 then app.pickup_photo_section(p_tenant, s, true, app.now()) end,
    'notice', case when cardinality(missing) = 0 then app.pickup_photo_notice_body(p_tenant, s, true, app.now()) end,
    'current_term', case when t.id is null then null else jsonb_build_object('version', t.version, 'published_at', t.published_at) end,
    'diff', case when t.id is null then 'O condomínio usa o termo geral da plataforma: será publicada uma versão própria do condomínio com o mesmo texto e a nova seção.'
                 when position('[secao:foto-retirada]' in t.content) > 0 then 'A seção "Foto na retirada de encomendas" será substituída; o restante do termo fica igual.'
                 else 'Será incluída a seção "Foto na retirada de encomendas" ao final do termo vigente; o restante fica igual.' end,
    'effective_at', app.now(),
    'recipients', (select count(*) from public.tenant_memberships m where m.tenant_id = p_tenant and m.role = 'morador' and m.status = 'active'
       and exists (select 1 from public.unit_memberships um join public.units u on u.id = um.unit_id and u.tenant_id = um.tenant_id
                   where um.tenant_id = p_tenant and um.user_id = m.user_id and um.status = 'active' and u.active)));
end $$;

create or replace function public.pickup_photo_activate(p_tenant uuid, p_expected_version int, p_retention int, p_legal_basis text,
  p_controller_contact text, p_request_channel text, p_assessment text, p_idem uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.pickup_photo_settings; prev app.pickup_photo_settings; n public.privacy_notices; v_kind text;
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  perform app.mdm_require_recent_auth();
  if p_idem is null then raise exception 'Operação sem identificador.' using errcode = '22023'; end if;
  -- Repetição do mesmo pedido (clique duplo, rede): devolve a operação original.
  select * into n from public.privacy_notices where tenant_id = p_tenant and idempotency_key = p_idem;
  if found then return jsonb_build_object('replayed', true, 'notice_id', n.id, 'recipients', n.recipients_total); end if;
  if app.pickup_photo_emergency() then raise exception 'Função suspensa temporariamente pela plataforma.' using errcode = 'P0001'; end if;
  insert into app.pickup_photo_settings (tenant_id) values (p_tenant) on conflict do nothing;
  select * into s from app.pickup_photo_settings where tenant_id = p_tenant for update;
  if s.version <> coalesce(p_expected_version, -1) then
    raise exception 'A configuração foi alterada por outra pessoa. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  prev := s;
  s.retention_days := coalesce(p_retention, s.retention_days); s.legal_basis := p_legal_basis;
  s.controller_contact := nullif(btrim(p_controller_contact), ''); s.request_channel := nullif(btrim(p_request_channel), '');
  s.assessment := nullif(btrim(p_assessment), '');
  if s.legal_basis is null or coalesce(length(s.controller_contact), 0) < 5 or coalesce(length(s.request_channel), 0) < 5
     or coalesce(length(s.assessment), 0) < 20 or s.retention_days not between 1 and 90 then
    raise exception 'Preencha base legal, contato do responsável, canal para pedidos, avaliação (mín. 20 caracteres) e prazo de 1 a 90 dias.' using errcode = '22023';
  end if;
  -- Salvar sem mudança não cria versão nem aviso.
  if prev.enabled and prev.retention_days = s.retention_days and prev.legal_basis = s.legal_basis and prev.controller_contact = s.controller_contact
     and prev.request_channel = s.request_channel and prev.assessment = s.assessment then
    return jsonb_build_object('unchanged', true, 'version', prev.version);
  end if;
  v_kind := case when prev.enabled then 'pickup_photo_changed' else 'pickup_photo_enabled' end;
  n := app.pickup_photo_publish(p_tenant, s, true, v_kind, p_idem);
  update app.pickup_photo_settings set enabled = true, retention_days = s.retention_days, legal_basis = s.legal_basis,
    controller_contact = s.controller_contact, request_channel = s.request_channel, assessment = s.assessment,
    privacy_term_id = n.privacy_term_id, notice_pending = false, version = version + 1,
    enabled_at = case when prev.enabled then enabled_at else app.now() end, updated_at = app.now(), updated_by = auth.uid()
   where tenant_id = p_tenant returning * into s;
  perform app.audit(p_tenant, case when prev.enabled then 'pickup_photo.changed' else 'pickup_photo.enabled' end, 'tenant', p_tenant::text,
    jsonb_build_object('retention_days', s.retention_days, 'legal_basis', s.legal_basis, 'notice_id', n.id, 'privacy_term_id', n.privacy_term_id,
      'recipients', n.recipients_total, 'version', s.version));
  return jsonb_build_object('enabled', true, 'version', s.version, 'notice_id', n.id, 'recipients', n.recipients_total);
end $$;

create or replace function public.pickup_photo_deactivate(p_tenant uuid, p_expected_version int, p_idem uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.pickup_photo_settings; n public.privacy_notices; v_inv int; v_published boolean := false;
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  if p_idem is null then raise exception 'Operação sem identificador.' using errcode = '22023'; end if;
  select * into n from public.privacy_notices where tenant_id = p_tenant and idempotency_key = p_idem;
  if found then return jsonb_build_object('replayed', true, 'enabled', false, 'notice_id', n.id); end if;
  select * into s from app.pickup_photo_settings where tenant_id = p_tenant for update;
  if not found or not s.enabled then return jsonb_build_object('unchanged', true, 'enabled', false); end if;
  if s.version <> coalesce(p_expected_version, -1) then
    raise exception 'A configuração foi alterada por outra pessoa. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  -- Para a coleta JÁ (inclusive autorizações de envio ainda não usadas), sem depender da publicação do aviso.
  update app.pickup_photo_settings set enabled = false, version = version + 1, notice_pending = true, updated_at = app.now(), updated_by = auth.uid()
   where tenant_id = p_tenant returning * into s;
  update app.pickup_photo_acts set status = 'falha', upload_token_hash = null, last_error = 'coleta desativada'
   where tenant_id = p_tenant and status = 'aguardando_envio';
  get diagnostics v_inv = row_count;
  perform app.audit(p_tenant, 'pickup_photo.disabled', 'tenant', p_tenant::text, jsonb_build_object('version', s.version, 'pending_invalidated', v_inv));
  begin
    n := app.pickup_photo_publish(p_tenant, s, false, 'pickup_photo_disabled', p_idem);
    update app.pickup_photo_settings set notice_pending = false, privacy_term_id = n.privacy_term_id where tenant_id = p_tenant;
    v_published := true;
  exception when others then
    -- A coleta continua desligada; o aviso fica pendente para "Reprocessar falhas".
    perform app.audit(p_tenant, 'pickup_photo.notice_failed', 'tenant', p_tenant::text, jsonb_build_object('error', left(sqlerrm, 200)));
  end;
  return jsonb_build_object('enabled', false, 'version', s.version, 'notice_published', v_published, 'notice_id', n.id, 'recipients', n.recipients_total);
end $$;

/** Reprocessar: publica o aviso de desativação pendente e devolve à fila só os pushes que falharam (sem reenviar a quem recebeu). */
create or replace function public.pickup_photo_retry(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.pickup_photo_settings; n public.privacy_notices; v_jobs int := 0; v_pub boolean := false;
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  select * into s from app.pickup_photo_settings where tenant_id = p_tenant for update;
  if found and s.notice_pending and not s.enabled then
    n := app.pickup_photo_publish(p_tenant, s, false, 'pickup_photo_disabled', gen_random_uuid());
    update app.pickup_photo_settings set notice_pending = false, privacy_term_id = n.privacy_term_id where tenant_id = p_tenant;
    v_pub := true;
  end if;
  update public.notification_jobs j set status = 'queued', next_attempt_at = now()
   where j.tenant_id = p_tenant and j.event = 'privacy_update' and j.status = 'failed'
     and j.ref_id in (select id::text from public.privacy_notices where tenant_id = p_tenant and status = 'published');
  get diagnostics v_jobs = row_count;
  perform app.audit(p_tenant, 'pickup_photo.retry', 'tenant', p_tenant::text, jsonb_build_object('notice_published', v_pub, 'push_requeued', v_jobs));
  return jsonb_build_object('notice_published', v_pub, 'push_requeued', v_jobs);
end $$;

-- 7) Morador: caixa de avisos de privacidade -------------------------------------------------------------------------
create or replace function public.my_privacy_notices(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_active boolean;
begin
  perform app.require(auth.uid() is not null, 'Faça login para continuar.');
  select exists (select 1 from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id and t.status = 'active'
                  where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.status = 'active') into v_active;
  if not v_active then return jsonb_build_object('notices', '[]'::jsonb); end if;
  -- Quem passou a ter acesso depois da publicação (pré-cadastro, convite, novo vínculo) recebe o aviso vigente.
  insert into public.privacy_notice_recipients (notice_id, tenant_id, user_id, source)
  select n.id, p_tenant, auth.uid(), 'acesso_posterior' from public.privacy_notices n
   where n.tenant_id = p_tenant and n.status = 'published'
     and exists (select 1 from public.tenant_memberships m where m.tenant_id = p_tenant and m.user_id = auth.uid() and m.role = 'morador' and m.status = 'active')
  on conflict do nothing;
  return jsonb_build_object('notices', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'title', n.title, 'body', n.body,
      'change_summary', n.change_summary, 'effective_at', n.effective_at, 'current', n.status = 'published',
      'available_at', r.available_at, 'opened_at', r.opened_at, 'acknowledged_at', r.acknowledged_at, 'deferred_at', r.deferred_at,
      'term', (select jsonb_build_object('version', t.version, 'title', t.title, 'content', t.content) from public.privacy_terms t where t.id = n.privacy_term_id))
      order by n.created_at desc)
    from public.privacy_notice_recipients r join public.privacy_notices n on n.id = r.notice_id
   where r.tenant_id = p_tenant and r.user_id = auth.uid()), '[]'::jsonb));
end $$;

create or replace function public.privacy_notice_mark(p_tenant uuid, p_notice uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r public.privacy_notice_recipients;
begin
  perform app.require(auth.uid() is not null, 'Faça login para continuar.');
  if p_action not in ('opened', 'acknowledged', 'deferred') then raise exception 'Ação inválida.' using errcode = '22023'; end if;
  update public.privacy_notice_recipients set
    opened_at = coalesce(opened_at, app.now()),
    acknowledged_at = case when p_action = 'acknowledged' then coalesce(acknowledged_at, app.now()) else acknowledged_at end,
    deferred_at = case when p_action = 'deferred' then app.now() else deferred_at end
   where notice_id = p_notice and tenant_id = p_tenant and user_id = auth.uid() returning * into r;
  if not found then raise exception 'Aviso não encontrado.' using errcode = 'P0002'; end if;
  -- Lido na caixa geral também.
  update public.notifications set read_at = coalesce(read_at, now())
   where tenant_id = p_tenant and user_id = auth.uid() and kind = 'privacy_update' and p_action in ('opened', 'acknowledged');
  return jsonb_build_object('opened_at', r.opened_at, 'acknowledged_at', r.acknowledged_at, 'deferred_at', r.deferred_at);
end $$;

-- 8) Portaria: política vigente e registro da escolha de cada ato ---------------------------------------------------
create or replace function public.pickup_photo_policy(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s app.pickup_photo_settings; t public.privacy_terms; tn public.tenants;
begin
  perform app.require(app.is_staff(p_tenant), 'Sem permissão.');
  select * into s from app.pickup_photo_settings where tenant_id = p_tenant;
  select * into t from public.privacy_terms where tenant_id = p_tenant and status = 'published';
  select * into tn from public.tenants where id = p_tenant;
  -- Só oferece foto com termo vigente igual ao publicado na ativação (aviso divergente = sem foto).
  if not coalesce(s.enabled, false) or app.pickup_photo_emergency() or t.id is null or t.id is distinct from s.privacy_term_id then
    return jsonb_build_object('enabled', false);
  end if;
  return jsonb_build_object('enabled', true, 'tenant_name', tn.name, 'retention_days', s.retention_days, 'request_channel', s.request_channel,
    'privacy_term_id', t.id, 'privacy_version', t.version, 'slug', tn.slug,
    'notice', 'Para esclarecer dúvidas sobre esta entrega, o ' || tn.name || ' pode registrar uma foto sua ao confirmar a assinatura. O prazo normal de guarda é de ' ||
      s.retention_days || ' dias. Só o síndico autorizado pode consultar a foto no painel para apurar uma ocorrência. Você pode retirar a encomenda sem foto.',
    'section', substring(t.content from '\[secao:foto-retirada\]\n(.*?)\n\[/secao:foto-retirada\]'));
end $$;

/**
 * Depois das baixas (deliver_package) de UM ato: grava a escolha. Com foto: devolve autorização de envio de uso único
 * (2 min). Só encomendas RETIRADAS agora (≤ 15 min) por este porteiro, para a mesma pessoa; nunca retroativa.
 */
create or replace function public.pickup_photo_record(p_tenant uuid, p_act uuid, p_packages uuid[], p_choice text, p_term uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.pickup_photo_settings; t public.privacy_terms; a app.pickup_photo_acts; v_n int; v_names int; v_first timestamptz;
        v_token text; v_ok boolean;
begin
  perform app.require(app.is_staff(p_tenant), 'Sem permissão.');
  if p_act is null or p_choice not in ('com_foto', 'sem_foto') or coalesce(cardinality(p_packages), 0) not between 1 and 20 then
    raise exception 'Dados da retirada inválidos.' using errcode = '22023';
  end if;
  select * into a from app.pickup_photo_acts where tenant_id = p_tenant and act_id = p_act;
  if found then raise exception 'Escolha já registrada para esta retirada.' using errcode = '23505'; end if;
  select count(*), count(distinct lower(btrim(p.picked_up_by_name))), min(p.picked_up_at) into v_n, v_names, v_first
    from public.packages p
   where p.tenant_id = p_tenant and p.id = any(p_packages) and p.status = 'RETIRADA' and p.delivered_by = auth.uid()
     and p.picked_up_at >= app.now() - interval '15 minutes';
  if v_n <> cardinality(p_packages) or v_names <> 1 then
    raise exception 'Retirada não encontrada ou fora do prazo para registrar a escolha.' using errcode = 'P0002';
  end if;
  if exists (select 1 from app.pickup_photo_packages where package_id = any(p_packages)) then
    raise exception 'Esta retirada já tem escolha registrada.' using errcode = '23505';
  end if;
  if p_choice = 'com_foto' then
    select * into s from app.pickup_photo_settings where tenant_id = p_tenant;
    select * into t from public.privacy_terms where tenant_id = p_tenant and status = 'published';
    v_ok := coalesce(s.enabled, false) and not app.pickup_photo_emergency() and t.id is not null and t.id = s.privacy_term_id and t.id = p_term;
    if not v_ok then
      -- Aviso divergente ou função desligada: a retirada vale, sem foto.
      p_choice := 'sem_foto';
    end if;
  end if;
  if p_choice = 'sem_foto' then
    insert into app.pickup_photo_acts (tenant_id, act_id, choice, status, operator_id, privacy_term_id, picked_up_at)
    values (p_tenant, p_act, 'sem_foto', 'sem_foto', auth.uid(), (select id from public.privacy_terms where tenant_id = p_tenant and status = 'published'), v_first)
    returning * into a;
  else
    v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');   -- ~244 bits aleatórios
    insert into app.pickup_photo_acts (tenant_id, act_id, choice, status, operator_id, privacy_term_id, retention_days, picked_up_at,
      object_key, upload_token_hash, upload_expires_at, expires_at)
    values (p_tenant, p_act, 'com_foto', 'aguardando_envio', auth.uid(), t.id, s.retention_days, v_first,
      't/' || p_tenant::text || '/' || replace(gen_random_uuid()::text, '-', '') || '.jpg', app.sha256_hex(v_token), app.now() + interval '2 minutes',
      v_first + make_interval(days => s.retention_days))
    returning * into a;
  end if;
  insert into app.pickup_photo_packages (act, tenant_id, package_id) select a.id, p_tenant, unnest(p_packages);
  perform app.audit(p_tenant, 'pickup_photo.choice', 'pickup_photo_act', a.id::text,
    jsonb_build_object('choice', a.choice, 'packages', cardinality(p_packages), 'privacy_term_id', a.privacy_term_id));
  return jsonb_build_object('choice', a.choice, 'upload_token', v_token);
end $$;

-- 9) Envio (service_role, chamado pela API com a autorização de uso único) ------------------------------------------
create or replace function public.pickup_photo_upload_begin(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a app.pickup_photo_acts; s app.pickup_photo_settings;
begin
  select * into a from app.pickup_photo_acts where upload_token_hash = app.sha256_hex(coalesce(p_token, '')) for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'token'); end if;
  -- Uso único: a autorização some na primeira tentativa (repetição/replay é recusada).
  update app.pickup_photo_acts set upload_token_hash = null where id = a.id;
  if a.status <> 'aguardando_envio' or a.upload_expires_at < app.now() then
    update app.pickup_photo_acts set status = 'falha', last_error = 'autorização vencida' where id = a.id and status = 'aguardando_envio';
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;
  select * into s from app.pickup_photo_settings where tenant_id = a.tenant_id;
  if not coalesce(s.enabled, false) or app.pickup_photo_emergency() then
    update app.pickup_photo_acts set status = 'falha', last_error = 'coleta desativada' where id = a.id;
    return jsonb_build_object('ok', false, 'reason', 'disabled');
  end if;
  return jsonb_build_object('ok', true, 'id', a.id, 'tenant_id', a.tenant_id, 'operator_id', a.operator_id, 'object_key', a.object_key);
end $$;

create or replace function public.pickup_photo_upload_finish(p_id uuid, p_ok boolean, p_bytes int, p_sha text, p_error text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a app.pickup_photo_acts;
begin
  select * into a from app.pickup_photo_acts where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'missing'); end if;
  -- Envio tardio (desativado/vencido entre o início e o fim): o objeto deve ser apagado pela API.
  if a.status <> 'aguardando_envio' then return jsonb_build_object('ok', false, 'reason', 'late', 'status', a.status); end if;
  if p_ok then
    update app.pickup_photo_acts set status = 'disponivel', bytes = p_bytes, sha256 = p_sha, stored_at = app.now(), last_error = null where id = p_id;
  else
    update app.pickup_photo_acts set status = 'falha', last_error = left(p_error, 300) where id = p_id;
  end if;
  return jsonb_build_object('ok', p_ok);
end $$;

-- 10) Consulta do síndico -------------------------------------------------------------------------------------------
create or replace function public.pickup_photo_lookup(p_tenant uuid, p_package uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare a app.pickup_photo_acts;
begin
  perform app.require(app.is_staff(p_tenant) or app.has_perm(p_tenant, 'settings'), 'Sem permissão.');
  select x.* into a from app.pickup_photo_acts x join app.pickup_photo_packages pp on pp.act = x.id
   where pp.package_id = p_package and x.tenant_id = p_tenant;
  if not found then return jsonb_build_object('status', 'sem_registro'); end if;
  return jsonb_build_object('status', case when a.status = 'disponivel' and a.expires_at <= app.now() then 'expirada' else a.status end,
    'choice', a.choice, 'expires_at', a.expires_at, 'can_view', app.has_perm(p_tenant, 'settings') and a.status = 'disponivel'
      and a.expires_at > app.now() and not app.pickup_photo_view_blocked());
end $$;

create or replace function public.pickup_photo_reveal(p_tenant uuid, p_package uuid, p_category text, p_reason text, p_case text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a app.pickup_photo_acts;
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente o síndico autorizado consulta a foto.');
  if app.pickup_photo_view_blocked() then raise exception 'Consulta suspensa temporariamente pela plataforma.' using errcode = '42501'; end if;
  perform app.mdm_require_recent_auth();
  -- Limite de frequência por usuário (consulta é exceção, não rotina).
  if (select count(*) from app.pickup_photo_access_log where user_id = auth.uid() and action = 'view' and created_at > app.now() - interval '1 hour') >= 30 then
    raise exception 'Limite de consultas atingido. Tente mais tarde.' using errcode = 'P0001';
  end if;
  if p_category not in ('contestacao_retirada', 'apuracao_ocorrencia', 'pedido_do_titular', 'ordem_de_autoridade') then
    raise exception 'Escolha o motivo da consulta.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) not between 10 and 500 then raise exception 'Descreva o motivo (10 a 500 caracteres).' using errcode = '22023'; end if;
  select x.* into a from app.pickup_photo_acts x join app.pickup_photo_packages pp on pp.act = x.id
   where pp.package_id = p_package and x.tenant_id = p_tenant;
  if not found or a.status <> 'disponivel' or a.expires_at <= app.now() then
    raise exception 'Foto indisponível para esta retirada.' using errcode = 'P0002';
  end if;
  insert into app.pickup_photo_access_log (tenant_id, user_id, package_id, act, action, result, reason_category, reason_text, case_ref)
  values (p_tenant, auth.uid(), p_package, a.id, 'view', 'allowed', p_category, btrim(p_reason), nullif(btrim(p_case), ''));
  perform app.audit(p_tenant, 'pickup_photo.viewed', 'package', p_package::text, jsonb_build_object('category', p_category, 'case', nullif(btrim(p_case), '')));
  return jsonb_build_object('object_key', a.object_key, 'sha256', a.sha256, 'expires_at', a.expires_at);
end $$;

/** Tentativa negada (registrada pela API com o usuário da sessão; nunca recebe bytes, URL ou chave). */
create or replace function public.pickup_photo_log_denied(p_tenant uuid, p_user uuid, p_package uuid, p_category text, p_detail text) returns void
language sql security definer set search_path = '' as $$
  insert into app.pickup_photo_access_log (tenant_id, user_id, package_id, action, result, reason_category, detail)
  values (p_tenant, p_user, p_package, 'view', 'denied', left(p_category, 40), left(p_detail, 200))
$$;

create or replace function public.pickup_photo_access_list(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  return coalesce((select jsonb_agg(jsonb_build_object('at', l.created_at, 'result', l.result, 'action', l.action, 'category', l.reason_category,
      'case_ref', l.case_ref, 'package_id', l.package_id, 'by', (select coalesce(p.full_name, 'Usuário') from public.profiles p where p.id = l.user_id))
      order by l.created_at desc)
    from (select * from app.pickup_photo_access_log where tenant_id = p_tenant order by created_at desc limit 100) l), '[]'::jsonb);
end $$;

/** Exclusão antecipada autorizada pelo síndico (a limpeza remove o objeto no R2 na próxima rodada). */
create or replace function public.pickup_photo_delete_early(p_tenant uuid, p_package uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a app.pickup_photo_acts;
begin
  perform app.pickup_photo_require_sindico(p_tenant);
  perform app.mdm_require_recent_auth();
  if length(btrim(coalesce(p_reason, ''))) not between 10 and 500 then raise exception 'Descreva o motivo (10 a 500 caracteres).' using errcode = '22023'; end if;
  update app.pickup_photo_acts x set expires_at = app.now(), status = 'expirada'
   from app.pickup_photo_packages pp where pp.act = x.id and pp.package_id = p_package and x.tenant_id = p_tenant and x.status = 'disponivel'
  returning x.* into a;
  if not found then raise exception 'Foto indisponível para esta retirada.' using errcode = 'P0002'; end if;
  insert into app.pickup_photo_access_log (tenant_id, user_id, package_id, act, action, result, reason_text)
  values (p_tenant, auth.uid(), p_package, a.id, 'delete_early', 'allowed', btrim(p_reason));
  perform app.audit(p_tenant, 'pickup_photo.deleted_early', 'package', p_package::text, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end $$;

-- 11) Limpeza (service_role): vence, recolhe envios abandonados e devolve objetos a remover --------------------------
create or replace function public.pickup_photo_cleanup_claim(p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_exp int; v_stale int;
begin
  update app.pickup_photo_acts set status = 'expirada' where status = 'disponivel' and expires_at <= app.now();
  get diagnostics v_exp = row_count;
  update app.pickup_photo_acts set status = 'falha', upload_token_hash = null, last_error = coalesce(last_error, 'envio não concluído')
   where status = 'aguardando_envio' and created_at < app.now() - interval '15 minutes';
  get diagnostics v_stale = row_count;
  return jsonb_build_object('expired', v_exp, 'stale', v_stale, 'items', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'object_key', x.object_key)) from (
    select id, object_key from app.pickup_photo_acts
     where object_key is not null and deleted_at is null and status in ('expirada', 'falha')
       and (next_delete_at is null or next_delete_at <= app.now())
     order by created_at limit least(greatest(coalesce(p_limit, 50), 1), 200) for update skip locked) x), '[]'::jsonb));
end $$;

create or replace function public.pickup_photo_cleanup_done(p_id uuid, p_ok boolean, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_ok then
    update app.pickup_photo_acts set deleted_at = app.now(), status = case when status = 'expirada' then 'excluida' else status end, last_error = null
     where id = p_id and deleted_at is null;
  else
    update app.pickup_photo_acts set delete_attempts = delete_attempts + 1, last_error = left(p_error, 300),
      next_delete_at = app.now() + make_interval(mins => least(60 * 24, 5 * power(2, least(delete_attempts, 8))::int))
     where id = p_id and deleted_at is null;
  end if;
end $$;

-- 12) Aviso no outbox: evento novo, só push, só para destinatário vigente ------------------------------------------
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.notification_jobs'::regclass and conname = 'notification_jobs_event_check';
  if def is null then raise exception 'notification_jobs_event_check ausente'; end if;
  if position('privacy_update' in def) = 0 then
    execute 'alter table public.notification_jobs drop constraint notification_jobs_event_check';
    execute 'alter table public.notification_jobs add constraint notification_jobs_event_check check (event = ''privacy_update'' or (' || substr(def, 7) || '))';
  end if;
end $$;

do $$ declare src text; begin
  if to_regprocedure('app.notification_allowed_before_privacy(public.notification_jobs)') is null then
    select pg_get_functiondef('app.notification_allowed(public.notification_jobs)'::regprocedure) into src;
    src := regexp_replace(src, 'FUNCTION app\.notification_allowed\(', 'FUNCTION app.notification_allowed_before_privacy(');
    if position('notification_allowed_before_privacy' in src) = 0 then raise exception 'não foi possível copiar notification_allowed'; end if;
    execute src;
  end if;
end $$;
revoke all on function app.notification_allowed_before_privacy(public.notification_jobs) from public, anon, authenticated;

create or replace function app.notification_allowed(j public.notification_jobs) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if j.event = 'privacy_update' then
    return j.channel = 'push' and exists (
      select 1 from public.privacy_notice_recipients r
      join public.privacy_notices n on n.id = r.notice_id and n.tenant_id = r.tenant_id and n.status = 'published'
      join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = r.user_id and m.status = 'active'
      join public.tenants t on t.id = r.tenant_id and t.status = 'active'
      where n.id::text = j.ref_id and r.tenant_id = j.tenant_id and r.user_id::text = j.recipient);
  end if;
  return app.notification_allowed_before_privacy(j);
end $$;

-- 13) Permissões ----------------------------------------------------------------------------------------------------
revoke all on function public.pickup_photo_admin(uuid), public.pickup_photo_preview(uuid, int, text, text, text, text),
  public.pickup_photo_activate(uuid, int, int, text, text, text, text, uuid), public.pickup_photo_deactivate(uuid, int, uuid),
  public.pickup_photo_retry(uuid), public.my_privacy_notices(uuid), public.privacy_notice_mark(uuid, uuid, text),
  public.pickup_photo_policy(uuid), public.pickup_photo_record(uuid, uuid, uuid[], text, uuid), public.pickup_photo_upload_begin(text),
  public.pickup_photo_upload_finish(uuid, boolean, int, text, text), public.pickup_photo_lookup(uuid, uuid),
  public.pickup_photo_reveal(uuid, uuid, text, text, text), public.pickup_photo_log_denied(uuid, uuid, uuid, text, text),
  public.pickup_photo_access_list(uuid), public.pickup_photo_delete_early(uuid, uuid, text), public.pickup_photo_cleanup_claim(int),
  public.pickup_photo_cleanup_done(uuid, boolean, text) from public, anon, authenticated;
revoke all on function app.pickup_photo_section(uuid, app.pickup_photo_settings, boolean, timestamptz),
  app.pickup_photo_notice_body(uuid, app.pickup_photo_settings, boolean, timestamptz), app.pickup_photo_require_sindico(uuid),
  app.pickup_photo_emergency(), app.pickup_photo_view_blocked() from public, anon, authenticated;
grant execute on function public.pickup_photo_admin(uuid), public.pickup_photo_preview(uuid, int, text, text, text, text),
  public.pickup_photo_activate(uuid, int, int, text, text, text, text, uuid), public.pickup_photo_deactivate(uuid, int, uuid),
  public.pickup_photo_retry(uuid), public.my_privacy_notices(uuid), public.privacy_notice_mark(uuid, uuid, text),
  public.pickup_photo_policy(uuid), public.pickup_photo_record(uuid, uuid, uuid[], text, uuid), public.pickup_photo_lookup(uuid, uuid),
  public.pickup_photo_reveal(uuid, uuid, text, text, text), public.pickup_photo_access_list(uuid), public.pickup_photo_delete_early(uuid, uuid, text)
  to authenticated;
grant execute on function public.pickup_photo_upload_begin(text), public.pickup_photo_upload_finish(uuid, boolean, int, text, text),
  public.pickup_photo_log_denied(uuid, uuid, uuid, text, text), public.pickup_photo_cleanup_claim(int), public.pickup_photo_cleanup_done(uuid, boolean, text),
  public.pickup_photo_policy(uuid), public.pickup_photo_lookup(uuid, uuid) to service_role;

-- =============================================================================
-- Entrega 75 · plataforma: conferência da versão (E4), diagnóstico de instalação (X3), painel de continuidade (X4),
-- implantação e resultado (X6). Aditiva. Nada aqui contrata, liga, homologa equipamento ou envia comando.
-- =============================================================================

-- Marcas de ensaio sintético e de segredo. Usadas pelos laudos para rotular e para recusar endereço, usuário ou senha.
create function app.e75_synthetic(p text) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p, '') ~* '(sint[eé]tic|simulad|laborat|fict[ií]ci)'
$$;
create function app.e75_secret(p text, p_firmware boolean default false) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p, '') ~* '(://|@|\m(senha|password|passwd|pwd|token|secret|segredo)\M|\m(usu[aá]rio|username|user|login|chave)\M *[:=])'
      or coalesce(p, '') ~ '([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}' or coalesce(p, '') ~ ':[0-9]{2,5}\M'
      or case when p_firmware then coalesce(p, '') ~ '(^|[^0-9.vV])(10|127|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]{1,3}\.[0-9]{1,3}'
           else coalesce(p, '') ~ '(^|[^0-9.])([0-9]{1,3}\.){3}[0-9]{1,3}($|[^0-9.])' end
$$;
create function app.e75_plain(d jsonb, k text, mn int, mx int, lbl text, p_firmware boolean default false) returns text language plpgsql immutable set search_path = '' as $$
declare v text := app.ops_s(d, k, mn, mx, lbl);
begin
  if app.e75_secret(v, p_firmware) then raise exception '%: não registre endereço de rede, usuário ou senha.', lbl using errcode = '22023'; end if;
  return v;
end $$;

-- -----------------------------------------------------------------------------
-- X3 · tabelas do diagnóstico (antes do E4, que lê os ensaios vigentes)
-- -----------------------------------------------------------------------------
create table public.e75_survey_items (
  id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, device_id uuid, origin text not null check (origin in ('gateway', 'manual', 'planilha')),
  kind text not null check (kind in ('camera', 'gravador', 'interfone', 'controle', 'sensor')), label text not null check (length(btrim(label)) between 2 and 60), vendor text not null check (length(btrim(vendor)) between 2 and 60), model text not null check (length(btrim(model)) between 1 and 60), firmware text not null check (length(btrim(firmware)) between 1 and 60),
  channels int not null default 1 check (channels between 1 and 64), channel int not null default 1 check (channel between 1 and 64), simulated boolean not null default false,
  promised text[] not null default '{}' check (promised <@ array['ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'eventos', 'atuacao']),
  by_user uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(), changed_at timestamptz not null default now(), archived_at timestamptz,
  unique (tenant_id, id), foreign key (tenant_id, device_id) references public.gateway_devices (tenant_id, id) on delete set null (device_id)
);
create unique index e75_survey_items_device_uq on public.e75_survey_items (device_id) where device_id is not null and archived_at is null;
create index e75_survey_items_idx on public.e75_survey_items (tenant_id) where archived_at is null;
-- Um ensaio vale para um modelo, uma versão, um canal e uma função. Mudou um deles, aquele registro termina e o motivo fica.
create table public.e75_survey_tests (
  id uuid primary key, tenant_id uuid not null, item_id uuid not null, fn text not null check (fn in ('ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'eventos', 'atuacao', 'rede')), channel int not null check (channel between 1 and 64),
  capability text not null, result text not null check (result in ('ok', 'parcial', 'falhou', 'nao_suportado')), origin text not null check (origin in ('sintetico', 'bancada', 'campo')), protocol text not null, pending text not null,
  vendor text not null, model text not null, firmware text not null, note text check (length(note) <= 300), drop_seconds int check (drop_seconds between 1 and 86400), back_seconds int check (back_seconds between 0 and 86400), stale_shown boolean,
  by_user uuid references auth.users(id) on delete set null, at timestamptz not null default now(), ended_at timestamptz, ended_why text check (ended_why in ('substituido', 'canal', 'versao', 'modelo')), moved_to int,
  check ((ended_at is null) = (ended_why is null)), check (fn <> 'rede' or (drop_seconds is not null and stale_shown is not null)), foreign key (tenant_id, item_id) references public.e75_survey_items (tenant_id, id) on delete cascade
);
create unique index e75_survey_tests_live_uq on public.e75_survey_tests (item_id, fn, channel) where ended_at is null;
create index e75_survey_tests_idx on public.e75_survey_tests (tenant_id, item_id, at desc);
create table public.e75_survey_visits (id uuid primary key, tenant_id uuid not null, item_id uuid not null, done boolean not null, why text check (why in ('acesso', 'rede', 'energia', 'versao', 'licenca', 'peca', 'outro')), by_user uuid references auth.users(id) on delete set null, at timestamptz not null default now(), check (done or why is not null), foreign key (tenant_id, item_id) references public.e75_survey_items (tenant_id, id) on delete cascade);
create index e75_survey_visits_idx on public.e75_survey_visits (tenant_id, item_id, at);
create table public.e75_survey_reports (id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, number int not null, doc jsonb not null check (length(doc::text) <= 900000), by_user uuid references auth.users(id) on delete set null, issued_at timestamptz not null default now(), unique (tenant_id, number));

-- -----------------------------------------------------------------------------
-- E4 · leitura restrita. Contrato, configuração, pessoa, aptidão, ensaio e retorno, cada um com a sua origem.
-- -----------------------------------------------------------------------------
create table app.e75_module_facts (module_key text primary key references public.module_catalog(key) on delete cascade, owner text not null check (owner in ('Administração', 'Portaria')), manual text not null check (length(manual) between 15 and 200));
revoke all on app.e75_module_facts from public, anon, authenticated;
insert into app.e75_module_facts values
  ('parcels', 'Portaria', 'Livro de protocolo na portaria e assinatura na retirada.'),
  ('visitors', 'Portaria', 'Confirmar pelo interfone e anotar no livro de visitas.'),
  ('concierge', 'Portaria', 'Folha de plantão impressa na guarita.'),
  ('incident', 'Portaria', 'Livro de ocorrências da portaria.'),
  ('cctv', 'Portaria', 'Conferir no gravador do condomínio ou ir ao local.'),
  ('access_control', 'Portaria', 'Abrir pelo controle local, com registro no livro.'),
  ('intercom', 'Portaria', 'Telefone alternativo da portaria.'),
  ('garage', 'Portaria', 'Planilha de vagas e conferência no local.'),
  ('remote_operations', 'Portaria', 'Plantonista no local e telefone de contingência.'),
  ('analytics_ai', 'Administração', 'Relatórios em CSV conferidos pela administração.'),
  ('sites', 'Administração', 'Mapa impresso com torres, ruas e guaritas.'),
  ('setup_guide', 'Administração', 'Lista de implantação em papel, assinada pelo responsável.'),
  ('occupancy', 'Administração', 'Cadastro de ocupantes mantido pela administração.'),
  ('portaria_plus', 'Portaria', 'Autorização por telefone, anotada no livro.'),
  ('notice_recovery', 'Portaria', 'Ligar para a unidade e registrar quem atendeu.'),
  ('parcel_inventory', 'Portaria', 'Contagem das prateleiras em folha impressa.'),
  ('custody', 'Portaria', 'Quadro de chaves com assinatura na retirada e na volta.'),
  ('patrol', 'Portaria', 'Ronda com folha impressa e assinatura.'),
  ('unattended', 'Portaria', 'Telefone de contingência e pessoa no local. A entrada continua fechada.'),
  ('booking', 'Administração', 'Agenda em papel na administração.'),
  ('business', 'Portaria', 'Lista de empresas e crachás com controle na recepção.'),
  ('lodging', 'Administração', 'Lista de hóspedes entregue pelo anfitrião à portaria.'),
  ('documents', 'Administração', 'Documentos impressos no mural e na administração.'),
  ('maintenance', 'Administração', 'Chamado por telefone ao fornecedor, com anotação.'),
  ('condo_finance', 'Administração', 'Segunda via pedida à administradora.'),
  ('assembly', 'Administração', 'Assembleia presencial com lista e ata.'),
  ('community', 'Administração', 'Atendimento presencial pela administração.'),
  ('continuity', 'Portaria', 'Procedimentos impressos e escala de plantão na guarita.'),
  ('privacy_desk', 'Administração', 'Pedido por escrito entregue à administração.'),
  ('integrations', 'Administração', 'Lançamento manual a partir do relatório do fornecedor.'),
  ('biometrics', 'Portaria', 'TAG, chave ou identificação pela portaria.'),
  ('batch_receipt', 'Portaria', 'Contar os volumes com o entregador e anotar as faltas.'),
  ('pickup_eta', 'Portaria', 'O morador retira no balcão, sem aviso prévio.'),
  ('label_check', 'Portaria', 'O porteiro confere a foto e digita o destino.'),
  ('pre_alert', 'Portaria', 'O porteiro confere a etiqueta sem pré-aviso.'),
  ('shift_digest', 'Portaria', 'Passagem de plantão lida e aceita pelo próximo porteiro.'),
  ('my_day', 'Administração', 'Cada aviso continua na sua própria tela.'),
  ('capacity_forecast', 'Administração', 'Olhar as prateleiras e o volume da semana anterior.'),
  ('arrival_guide', 'Portaria', 'A portaria orienta o caminho pelo telefone.'),
  ('meeting_desk', 'Portaria', 'Lista de participantes impressa na recepção.'),
  ('event_planner', 'Administração', 'Reservar espaço, vaga e elevador em separado.'),
  ('calendar_review', 'Administração', 'Cadastrar a estadia à mão.'),
  ('dock_queue', 'Portaria', 'Ordem de chegada anotada na doca.'),
  ('assisted_help', 'Portaria', 'Ligar para a portaria ou para o telefone de contingência.'),
  ('task_credential', 'Portaria', 'Conferir a ordem de serviço e acompanhar o profissional.'),
  ('rule_simulator', 'Administração', 'Reunião com a equipe antes de mudar a regra.'),
  ('rules_assistant', 'Administração', 'Consultar o regimento publicado ou perguntar ao síndico.'),
  ('site_survey', 'Administração', 'Vistoria com ficha em papel assinada pelo instalador.'),
  ('continuity_board', 'Administração', 'Ligar para cada portaria no começo do turno.'),
  ('consumption_watch', 'Administração', 'Comparar as leituras em planilha.'),
  ('rollout_results', 'Administração', 'Resumo mensal feito com os relatórios em CSV.');

-- Referência de um ensaio feito fora da tela. Registrar não homologa, não contrata e não liga.
create table public.e75_release_tests (
  id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, module_key text not null references public.module_catalog(key),
  result text not null check (result in ('ok', 'parcial', 'falhou')), place text not null check (place in ('isolado', 'campo')),
  revision text check (revision ~ '^[0-9A-Za-z._+-]{7,60}$'), db_revision text check (length(db_revision) <= 40), evidence text not null check (length(btrim(evidence)) between 8 and 160),
  by_user uuid references auth.users(id) on delete set null, at timestamptz not null default now()
);
create index e75_release_tests_idx on public.e75_release_tests (tenant_id, module_key, at desc);

-- Última migration conhecida. Sem a tabela de histórico (banco de ensaio, restauração parcial) a resposta é "desconhecida".
create function app.e75_db_revision() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v text; n bigint;
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then return jsonb_build_object('known', false, 'version', null); end if;
  execute 'select max(version::text), count(*) from supabase_migrations.schema_migrations' into v, n;
  return jsonb_build_object('known', v is not null, 'version', v, 'count', n);
exception when others then return jsonb_build_object('known', false, 'version', null);
end $$;

-- Todos os registros que contam como ensaio, com origem. Nada é inferido: sem registro, não há linha.
create function app.e75_release_evidence(p_tenant uuid) returns table (module_key text, result text, place text, at timestamptz, source text, ref text, revision text, who text)
language sql stable security definer set search_path = '' as $$
  select t.module_key, t.result, t.place, t.at, 'Ensaio registrado pela plataforma', t.evidence, t.revision, app.who(t.by_user) from public.e75_release_tests t where t.tenant_id = p_tenant
  union all
  select m.key, case s.value->>'result' when 'ok' then 'ok' else 'falhou' end, 'condominio', (s.value->>'at')::timestamptz, 'Jornada de teste do condomínio', s.value->>'note', null, s.value->>'by'
    from public.setup_guides g, jsonb_each(g.journey) s, (values ('visita', 'visitors'), ('encomenda', 'parcels'), ('assistido', 'portaria_plus'), ('ocorrencia', 'incident'), ('contingencia', 'continuity'), ('plantao', 'portaria_plus'), ('remoto', 'remote_operations'), ('sem_resposta', 'unattended')) m(step, key)
    where g.tenant_id = p_tenant and m.step = s.key
  union all
  select 'continuity', case when e.ok then 'ok' else 'falhou' end, 'condominio', e.started_at, 'Ensaio de contingência', e.note, null, app.who(e.by_user) from public.continuity_events e where e.tenant_id = p_tenant and e.kind = 'ensaio'
  union all
  select case when f.fn in ('arquivo', 'ptz') then 'cctv' when f.fn = 'interfone' then 'intercom' else 'access_control' end, case when f.state in ('tested_lab', 'tested_field') then 'ok' else 'falhou' end,
      case when app.e75_synthetic(concat_ws(' ', f.model, f.protocol, f.evidence, d.vendor)) or d.driver = 'simulator' then 'sintetico' when f.state = 'tested_field' then 'campo' else 'bancada' end, f.reviewed_at, 'Avaliação por função', f.evidence, null, null
    from public.device_functions f join public.gateway_devices d on d.id = f.device_id where f.tenant_id = p_tenant
  union all
  select case when s.fn in ('ao_vivo', 'reproducao', 'exportacao', 'ptz') then 'cctv' when s.fn = 'audio' then 'intercom' when s.fn = 'rede' then 'continuity' else 'access_control' end, s.result, s.origin, s.at, 'Laudo de instalação', null, null, app.who(s.by_user)
    from public.e75_survey_tests s where s.tenant_id = p_tenant and s.ended_at is null and s.result <> 'nao_suportado'
$$;

create function app.e75_release_rows(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  with l as (select x, x->>'key' k, c.requires_hardware hw, c.sort,
      x->>'contract' = 'contratado' and coalesce((select e.valid_from <= app.now() from public.tenant_module_entitlements e where e.tenant_id = p_tenant and e.module_key = c.key and e.valid_from is not null), true) contracted
      from jsonb_array_elements(app.module_layers(p_tenant, null)) x join public.module_catalog c on c.key = x->>'key'),
    live as (select l.*, (x->>'paused')::boolean paused, contracted and not (x->>'paused')::boolean and exists (select 1 from public.tenants t where t.id = p_tenant and t.status = 'active') active from l),
    ev as materialized (select * from app.e75_release_evidence(p_tenant)),
    dev as (select g.device_type, g.homologation_status h, app.e75_synthetic(concat_ws(' ', g.vendor, g.model)) or g.driver = 'simulator' syn, g.id, g.model, g.firmware from public.gateway_devices g join public.gateways w on w.id = g.gateway_id and w.status <> 'revoked' where g.tenant_id = p_tenant),
    hom as (select live.k, case
        when k = 'cctv' then case when exists (select 1 from dev where device_type in ('camera', 'nvr') and h = 'tested_field' and not syn) then 'sim' when exists (select 1 from dev where device_type in ('camera', 'nvr')) then 'nao' else 'desconhecido' end
        when k in ('access_control', 'intercom', 'biometrics') then case
          when exists (select 1 from public.device_functions f join dev on dev.id = f.device_id where f.state = 'tested_field' and f.model = dev.model and f.firmware = dev.firmware and not dev.syn and not app.e75_synthetic(f.protocol || ' ' || f.evidence)
            and f.fn = any (case k when 'intercom' then array['interfone'] when 'biometrics' then array['leitor'] else array['comando', 'leitor', 'sensor'] end)) then 'sim'
          when exists (select 1 from dev where device_type = any (case k when 'intercom' then array['intercom'] else array['access_point', 'sensor'] end)) then 'nao' else 'desconhecido' end
        else coalesce((select case ev.result when 'ok' then 'sim' else 'nao' end from ev where ev.module_key = k and ev.place = 'campo' order by ev.at desc limit 1), 'desconhecido') end homologated from live)
  select coalesce(jsonb_agg(jsonb_build_object('key', live.k, 'name', live.x->>'name', 'contract', live.x->>'contract', 'valid_until', live.x->'valid_until', 'paused', paused, 'denied', live.x->'denied', 'missing', live.x->'missing', 'technical', live.x->'technical', 'hardware', hw,
      'needed_by', (select coalesce(jsonb_agg(q.x->>'name' order by q.sort), '[]'::jsonb) from app.module_needs n join live q on q.k = n.module_key where n.needs = live.k and q.active),
      'contracted', contracted, 'configured', contracted and not paused and live.x->'missing' = '[]'::jsonb, 'homologated', hom.homologated, 'active', active,
      'test', (select jsonb_build_object('result', ev.result, 'place', ev.place, 'at', ev.at, 'source', ev.source, 'ref', ev.ref, 'revision', ev.revision, 'who', ev.who) from ev where ev.module_key = live.k and ev.at <= app.now() order by ev.at desc limit 1),
      'manual', f.manual, 'owner', f.owner, 'keeps', exists (select 1 from app.ops_areas a where a.module_key = live.k and cardinality(a.always) > 0)) order by live.sort), '[]'::jsonb)
  from live join hom on hom.k = live.k left join app.e75_module_facts f on f.module_key = live.k
$$;
-- Ordem de retorno de um recurso: primeiro quem depende dele, depois a pausa, o contrato e o trabalho manual.
create function app.e75_rollback(r jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(s order by o), '[]'::jsonb) from (values
    (1, case when jsonb_array_length(r->'needed_by') > 0 then 'Pause antes o que depende dele: ' || (select string_agg(x, ', ') from jsonb_array_elements_text(r->'needed_by') x) || '.' end),
    (2, case when r->>'key' = 'parcels' then 'Encomendas não é pausado. Volte o aplicativo para a versão anterior.' else 'Pause em Configurações, Recursos e acessos. Registros novos param e o histórico fica.' end),
    (3, case when (r->>'keeps')::boolean then 'O que já começou pode ser concluído: devolução, saída e revogação continuam.' end),
    (4, case when r->>'key' <> 'parcels' then 'Para encerrar, desligue o contrato no Super Admin com justificativa.' end),
    (5, 'Trabalhe pelo meio manual: ' || coalesce(r->>'manual', 'não definido.'))) t(o, s) where s is not null
$$;
-- Detalhe por perfil. O nível comercial é montado campo a campo: o que não está na lista não sai.
create function app.e75_release_view(p_tenant uuid, p_level text) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('level', p_level, 'as_of', app.now(), 'db', case when p_level = 'completo' then app.e75_db_revision() else app.e75_db_revision() - 'count' end,
    'profile', (select profile from public.setup_guides where tenant_id = p_tenant), 'operation', (select operation from public.setup_guides where tenant_id = p_tenant),
    'saved_list', case when p_level <> 'comercial' then (select jsonb_build_object('number', number, 'at', at) from public.setup_versions where tenant_id = p_tenant order by number desc limit 1) end,
    'modules', (select coalesce(jsonb_agg(case p_level
        when 'comercial' then jsonb_build_object('name', r->>'name', 'contracted', r->'contracted', 'configured', r->'configured', 'homologated', r->'homologated', 'active', r->'active', 'manual', r->'manual', 'owner', r->'owner',
          'test', case when jsonb_typeof(r->'test') = 'object' then jsonb_build_object('result', r->'test'->'result', 'place', r->'test'->'place', 'on', left(r->'test'->>'at', 10)) end, 'needs', (select coalesce(jsonb_agg(m->>'name'), '[]'::jsonb) from jsonb_array_elements(r->'missing') m))
        when 'sindico' then (r - 'technical' - 'keeps') || jsonb_build_object('test', case when jsonb_typeof(r->'test') = 'object' then (r->'test') - 'ref' - 'revision' - case when r->'test'->>'source' = 'Ensaio registrado pela plataforma' then 'who' else '' end end, 'rollback', app.e75_rollback(r))
        when 'tecnico' then (r - 'keeps') || jsonb_build_object('test', case when jsonb_typeof(r->'test') = 'object' then (r->'test') - 'ref' - 'who' end, 'rollback', app.e75_rollback(r))
        else (r - 'keeps') || jsonb_build_object('test', case when jsonb_typeof(r->'test') = 'object' then (r->'test') - 'who' - case when r->'test'->>'source' in ('Avaliação por função', 'Ensaio registrado pela plataforma') then '' else 'ref' end end, 'rollback', app.e75_rollback(r)) end order by o), '[]'::jsonb)
      from jsonb_array_elements(app.e75_release_rows(p_tenant)) with ordinality q(r, o)))
$$;
create function public.release_check(p_tenant uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin perform app.require(app.has_perm(p_tenant, 'settings'), 'Requer permissão de configurações.'); return app.e75_release_view(p_tenant, 'sindico'); end $$;
-- Não existe papel comercial na plataforma: quem só tem proposta e cobrança (financeiro) recebe sempre a versão comercial.
create function public.platform_release_check(p_tenant uuid, p_commercial boolean default false) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public.platform_context()->'capabilities';
begin
  perform app.platform_require('tenants');
  if not exists (select 1 from public.tenants where id = p_tenant) then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
  return app.e75_release_view(p_tenant, case when coalesce(p_commercial, true) then 'comercial' when c ? 'modules_manage' or c ? 'audit' then 'completo' when c ? 'support_manage' then 'tecnico' else 'comercial' end);
end $$;
create function public.platform_release_test(p_tenant uuid, p_module text, p_result text, p_place text, p_revision text, p_evidence text, p_request uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare d jsonb := jsonb_build_object('evidence', p_evidence, 'result', p_result, 'place', p_place); n int;
begin
  perform app.platform_require('modules_manage');
  if p_request is null or not exists (select 1 from public.module_catalog where key = p_module and available) then raise exception 'Recurso desconhecido ou em desenvolvimento.' using errcode = '22023'; end if;
  insert into public.e75_release_tests values (p_request, p_tenant, p_module, app.ops_in(d, 'result', array['ok', 'parcial', 'falhou']), app.ops_in(d, 'place', array['isolado', 'campo']), nullif(btrim(p_revision), ''), app.e75_db_revision()->>'version', app.e75_plain(d, 'evidence', 8, 160, 'Referência'), auth.uid(), app.now()) on conflict (id) do nothing;
  get diagnostics n = row_count; if n = 1 then perform app.audit(p_tenant, 'module.test_recorded', 'module', p_module, jsonb_build_object('result', p_result, 'place', p_place)); end if;
  return jsonb_build_object('id', p_request, 'state', 'registrado');
end $$;

-- -----------------------------------------------------------------------------
-- X3 · laudo por modelo, versão, canal e função. O laudo registra o que foi visto; não homologa nem libera equipamento.
-- -----------------------------------------------------------------------------
insert into app.ops_areas values ('site_survey', 'site_survey', 'admin', '{}');
-- Vocabulário fechado: é ele que permite a versão comercial sem texto livre de cliente.
create function app.survey_words() returns jsonb language sql immutable set search_path = '' as $$
  select '{"fns":{"ao_vivo":"Ao vivo","reproducao":"Reprodução","exportacao":"Exportação","ptz":"Movimento (PTZ)","audio":"Áudio","eventos":"Eventos","atuacao":"Atuação","rede":"Perda e retorno de rede"},
    "capability":{"ao_vivo":[["continua","Imagem contínua","ok"],["pausas","Imagem com pausas","parcial"],["parada","Imagem parada","falhou"],["nenhuma","Sem imagem","falhou"]],
      "reproducao":[["trecho","O trecho pedido abre","ok"],["lacunas","Abre com lacunas","parcial"],["nenhuma","A gravação não abre","falhou"]],
      "exportacao":[["completa","Trecho exportado completo","ok"],["parcial","Trecho exportado incompleto","parcial"],["nenhuma","Não exporta","falhou"]],
      "ptz":[["para","Move e para no comando","ok"],["atraso","Move com atraso","parcial"],["nenhuma","Não move","falhou"]],
      "audio":[["duas","Voz nos dois sentidos","ok"],["uma","Voz em um sentido","parcial"],["nenhuma","Sem áudio","falhou"]],
      "eventos":[["horario","Evento chega com o horário certo","ok"],["atraso","Evento chega atrasado","parcial"],["nenhuma","Evento não chega","falhou"]],
      "atuacao":[["sensor","Aciona e o sensor confirma","ok"],["sem_sensor","Aciona sem confirmação","parcial"],["nenhuma","Não aciona","falhou"]],
      "rede":[["volta","Volta sozinha","ok"],["ajuda","Volta com ajuda no local","parcial"],["nenhuma","Não volta","falhou"]]},
    "pending":{"nenhuma":"Nenhuma","campo":"Repetir no local definitivo","versao":"Atualizar a versão do equipamento","licenca":"Licença do fabricante","infraestrutura":"Rede, energia ou cabo no local","documentacao":"Documentação do protocolo","troca":"Trocar o equipamento"},
    "protocol":{"rtsp":"RTSP","onvif_video":"ONVIF, vídeo","onvif_gravacao":"ONVIF, gravação","onvif_eventos":"ONVIF, eventos","fabricante":"Interface do fabricante","sip":"SIP","contato":"Contato seco","simulador":"Simulador","outro":"Outro"},
    "manual":{"ao_vivo":"Ir ao local e conferir pessoalmente","reproducao":"Consultar no gravador do condomínio","exportacao":"Copiar o trecho no gravador, com registro","ptz":"Usar outra câmera ou ir ao local","audio":"Telefone alternativo da portaria","eventos":"Ronda e conferência no local","atuacao":"Abrir pelo controle local, com registro","rede":"Folha impressa de contingência na guarita"},
    "kinds":{"camera":"Câmera","gravador":"Gravador","interfone":"Interfone","controle":"Controle de acesso","sensor":"Sensor"}}'::jsonb
$$;
create function app.survey_end(p_item uuid, p_fns text[], p_channels int[], p_why text, p_moved int default null) returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.e75_survey_tests set ended_at = app.now(), ended_why = p_why, moved_to = p_moved where item_id = p_item and ended_at is null and (p_fns is null or fn = any (p_fns)) and (p_channels is null or channel = any (p_channels));
  get diagnostics n = row_count; return n;
end $$;
-- Equipamento ligado ao gateway: a mudança chega sozinha, mesmo com o módulo pausado. Sem mudança, o gatilho nem é chamado.
create function app.survey_device_changed() returns trigger language plpgsql security definer set search_path = '' as $$
declare i public.e75_survey_items; f text := left(coalesce(nullif(btrim(new.firmware), ''), 'não informada'), 60);
begin
  if app.e75_secret(f, true) then f := 'não informada'; end if;
  for i in select * from public.e75_survey_items where device_id = new.id and archived_at is null for update loop
    update public.e75_survey_items set firmware = f, vendor = case when length(btrim(coalesce(new.vendor, ''))) >= 2 and not app.e75_secret(new.vendor) then left(new.vendor, 60) else 'não informado' end,
      model = case when coalesce(btrim(new.model), '') <> '' and not app.e75_secret(new.model, true) then left(new.model, 60) else 'não informado' end, simulated = new.driver = 'simulator' or app.e75_synthetic(concat_ws(' ', new.vendor, new.model)), changed_at = app.now() where id = i.id;
    perform app.survey_end(i.id, null, null, case when (old.vendor, old.model, old.driver) is distinct from (new.vendor, new.model, new.driver) then 'modelo' else 'versao' end);
  end loop; return null;
end $$;
create trigger gateway_devices_survey after update on public.gateway_devices for each row when ((old.vendor, old.model, old.firmware, old.driver) is distinct from (new.vendor, new.model, new.firmware, new.driver)) execute function app.survey_device_changed();
-- Outra fonte no mesmo canal: cai o que passa pela fonte. A atuação tem saída própria e continua.
create function app.survey_source_changed() returns trigger language plpgsql security definer set search_path = '' as $$
declare i record;
begin
  for i in select id, channel from public.e75_survey_items where device_id = new.device_id and archived_at is null loop perform app.survey_end(i.id, array['ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'eventos', 'rede'], array[i.channel], 'canal'); end loop; return null;
end $$;
create trigger device_telemetry_survey after update on public.device_telemetry for each row when (old.source_ref is not null and new.source_ref is distinct from old.source_ref) execute function app.survey_source_changed();

-- Uma linha por função e canal: ensaio vigente, ensaio que caiu, avaliação da plataforma ou "sem evidência".
create function app.survey_rows(i public.e75_survey_items) returns jsonb language sql stable security definer set search_path = '' as $$
  with w as (select app.survey_words() w), t as (
      select distinct on (x.fn, coalesce(x.moved_to, x.channel)) x.*, coalesce(x.moved_to, x.channel) ch from public.e75_survey_tests x
      where x.item_id = i.id and x.ended_why is distinct from 'substituido' order by x.fn, coalesce(x.moved_to, x.channel), (x.ended_at is null) desc, x.at desc),
    m as (select distinct on (q.fn, q.ch) q.* from (
        select case f.fn when 'arquivo' then 'reproducao' when 'interfone' then 'audio' when 'comando' then 'atuacao' when 'ptz' then 'ptz' else 'eventos' end fn, f.state, f.reviewed_at at, f.protocol, coalesce(f.channel, i.channel) ch, app.e75_synthetic(concat_ws(' ', f.model, f.protocol, f.evidence, i.vendor)) or i.simulated syn
          from public.device_functions f where f.device_id = i.device_id and f.model = i.model and f.firmware = i.firmware
        union all select 'ao_vivo', d.homologation_status, null, d.driver, i.channel, app.e75_synthetic(concat_ws(' ', d.model, d.vendor)) or i.simulated from public.gateway_devices d where d.id = i.device_id and d.device_type in ('camera', 'nvr') and d.homologation_status in ('tested_lab', 'tested_field', 'unsupported')) q order by q.fn, q.ch, q.at desc nulls last),
    f as (select fn, o from unnest(array['ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'eventos', 'atuacao', 'rede']) with ordinality z(fn, o)),
    rows as (
      select f.o, t.ch, jsonb_build_object('fn', f.fn, 'channel', t.ch, 'source', 'ensaio', 'status', case when t.ended_at is null then t.result else 'invalidado' end, 'origin', t.origin, 'at', t.at, 'protocol', w.w->'protocol'->>t.protocol, 'capability', coalesce((select c->>1 from jsonb_array_elements(w.w->'capability'->t.fn) c where c->>0 = t.capability), 'O equipamento não oferece'),
          'pending', case when t.ended_at is null then w.w->'pending'->>t.pending else 'Repetir o ensaio' end, 'manual', w.w->'manual'->>t.fn, 'model', t.model, 'firmware', t.firmware, 'drop_seconds', t.drop_seconds, 'back_seconds', t.back_seconds, 'stale_shown', t.stale_shown,
          'invalid', case t.ended_why when 'canal' then 'O canal mudou' || coalesce(' de ' || t.channel || ' para ' || t.moved_to, '') || '.' when 'versao' then 'A versão mudou: ensaio feito na ' || t.firmware || '.' when 'modelo' then 'O equipamento mudou: ensaio feito no ' || t.model || '.' end, 'note', t.note, 'by', app.who(t.by_user)) r
        from w, f join t on t.fn = f.fn
      union all
      select f.o, m.ch, jsonb_build_object('fn', f.fn, 'channel', m.ch, 'source', 'avaliacao', 'status', case when m.state in ('tested_lab', 'tested_field') then 'ok' when m.state = 'falhou' then 'falhou' else 'nao_suportado' end, 'origin', case when m.syn then 'sintetico' when m.state = 'tested_field' then 'campo' else 'bancada' end, 'at', m.at,
          'protocol', null, 'capability', 'Avaliação da plataforma', 'pending', w.w->'pending'->>(case when m.state = 'tested_field' and not m.syn then 'nenhuma' else 'campo' end), 'manual', w.w->'manual'->>f.fn, 'model', i.model, 'firmware', i.firmware, 'note', 'Protocolo informado: ' || m.protocol)
        from w, f join m on m.fn = f.fn where not exists (select 1 from t where t.fn = f.fn and t.ch = m.ch)
      union all
      select f.o, i.channel, jsonb_build_object('fn', f.fn, 'channel', i.channel, 'source', null, 'status', 'sem_evidencia', 'origin', null, 'pending', 'Fazer o ensaio', 'manual', w.w->'manual'->>f.fn, 'model', i.model, 'firmware', i.firmware)
        from w, f where not exists (select 1 from t where t.fn = f.fn) and not exists (select 1 from m where m.fn = f.fn))
  select coalesce(jsonb_agg(r order by o, ch), '[]'::jsonb) from rows
$$;
-- Promessa coberta: ensaio vigente que funcionou fora do simulador. Sintético não cobre promessa.
create function app.survey_unproved(i public.e75_survey_items, p_rows jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(p), '[]'::jsonb) from unnest(i.promised) p where not exists (select 1 from jsonb_array_elements(p_rows) r where r->>'fn' = p and r->>'status' = 'ok' and r->>'origin' in ('bancada', 'campo'))
$$;
create function app.survey_doc(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  with x as (select i, app.survey_rows(i) r from public.e75_survey_items i where i.tenant_id = p_tenant and i.archived_at is null)
  select jsonb_build_object('as_of', app.now(), 'items', coalesce(jsonb_agg(jsonb_build_object('id', (i).id, 'label', (i).label, 'kind', (i).kind, 'vendor', (i).vendor, 'model', (i).model, 'firmware', (i).firmware, 'channels', (i).channels, 'channel', (i).channel, 'simulated', (i).simulated, 'linked', (i).device_id is not null, 'rows', r) order by (i).created_at, (i).label), '[]'::jsonb),
    'synthetic', coalesce(bool_or((i).simulated or exists (select 1 from jsonb_array_elements(r) z where z->>'origin' = 'sintetico')), false)) from x
$$;
-- Versão comercial: só vocabulário fechado, modelo e versão. Sem nome de local, pessoa, observação, identificador ou condomínio.
create function app.survey_commercial(p jsonb) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('as_of', left(p->>'as_of', 10), 'synthetic', p->'synthetic', 'items', (select coalesce(jsonb_agg(jsonb_build_object('number', n, 'kind', i->'kind', 'vendor', i->'vendor', 'model', i->'model', 'firmware', i->'firmware',
      'rows', (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('fn', r->'fn', 'channel', r->'channel', 'status', r->'status', 'origin', r->'origin', 'on', left(r->>'at', 10), 'protocol', r->'protocol', 'capability', r->'capability', 'pending', r->'pending', 'manual', r->'manual', 'drop_seconds', r->'drop_seconds', 'back_seconds', r->'back_seconds', 'stale_shown', r->'stale_shown')) order by o) from jsonb_array_elements(i->'rows') with ordinality q(r, o))) order by n), '[]'::jsonb)
    from jsonb_array_elements(p->'items') with ordinality z(i, n)))
$$;
create function app.survey_stale(p_tenant uuid, p_at timestamptz) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.e75_survey_items where tenant_id = p_tenant and (changed_at > p_at or archived_at > p_at)) or exists (select 1 from public.e75_survey_tests where tenant_id = p_tenant and (at > p_at or ended_at > p_at))
$$;
create function app.site_survey_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare doc jsonb; r public.e75_survey_reports; k text;
begin
  if p_args ? 'report' then
    k := app.ops_in(p_args, 'kind', array['tecnico', 'comercial'], 'tecnico');
    select * into r from public.e75_survey_reports where tenant_id = p_tenant and id = app.ops_id(p_args, 'report'); if not found then raise exception 'Laudo não encontrado.' using errcode = 'P0002'; end if;
    return jsonb_build_object('kind', k, 'words', app.survey_words(), 'number', r.number, 'issued_at', r.issued_at, 'stale', app.survey_stale(p_tenant, r.issued_at), 'doc', case k when 'comercial' then app.survey_commercial(r.doc) else r.doc end);
  end if;
  doc := app.survey_doc(p_tenant);
  return jsonb_build_object('can_manage', app.has_perm(p_tenant, 'settings'), 'words', app.survey_words(), 'as_of', app.now(), 'synthetic', doc->'synthetic',
    'items', (select coalesce(jsonb_agg(x || jsonb_build_object('origin', i.origin, 'promised', to_jsonb(i.promised), 'unproved', app.survey_unproved(i, x->'rows'), 'visits', (select count(*) from public.e75_survey_visits v where v.item_id = i.id), 'done_at', (select min(at) from public.e75_survey_visits v where v.item_id = i.id and v.done)) order by o), '[]'::jsonb) from jsonb_array_elements(doc->'items') with ordinality q(x, o) join public.e75_survey_items i on i.id = (x->>'id')::uuid),
    'unlinked', (select count(*) from public.gateway_devices d join public.gateways g on g.id = d.gateway_id and g.status <> 'revoked' where d.tenant_id = p_tenant and not exists (select 1 from public.e75_survey_items i where i.device_id = d.id and i.archived_at is null)),
    'reports', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'number', q.number, 'issued_at', q.issued_at, 'by', app.who(q.by_user), 'items', jsonb_array_length(q.doc->'items'), 'synthetic', q.doc->'synthetic', 'stale', app.survey_stale(p_tenant, q.issued_at)) order by q.number desc), '[]'::jsonb) from (select * from public.e75_survey_reports where tenant_id = p_tenant order by number desc limit 30) q),
    -- Denominador zero é "sem visita", nunca 0%.
    'first_visit', (select jsonb_build_object('installed', count(*), 'first', count(*) filter (where v.done)) from (select distinct on (item_id) item_id, done from public.e75_survey_visits where tenant_id = p_tenant order by item_id, at, id) v));
end $$;
create function app.survey_save(p_tenant uuid, d jsonb, p_id uuid, p_origin text, p_device uuid default null, p_simulated boolean default false) returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.e75_survey_items where tenant_id = p_tenant and archived_at is null) >= 120 then perform app.ops_fail('Limite de 120 equipamentos por condomínio.'); end if;
  insert into public.e75_survey_items (id, tenant_id, device_id, origin, kind, label, vendor, model, firmware, channels, simulated, by_user, created_at, changed_at)
  values (p_id, p_tenant, p_device, p_origin, app.ops_in(d, 'kind', array['camera', 'gravador', 'interfone', 'controle', 'sensor']), app.e75_plain(d, 'label', 2, 60, 'Nome'), app.e75_plain(d, 'vendor', 2, 60, 'Fabricante'), app.e75_plain(d, 'model', 1, 60, 'Modelo', true), app.e75_plain(d, 'firmware', 1, 60, 'Versão', true), app.ops_n(d, 'channels', 1, 64, 1)::int,
    p_simulated or app.e75_synthetic(concat_ws(' ', d->>'vendor', d->>'model')), auth.uid(), clock_timestamp(), app.now()); return p_id;
end $$;
create function app.site_survey_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare i public.e75_survey_items; g public.gateway_devices; w jsonb := app.survey_words(); e jsonb; n int := 0; bad int := 0; f text; o text; res text; pend text; prot text; ch int; ch2 int; fns text[];
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente quem altera configurações registra o diagnóstico.');
  if p_action in ('item_add', 'item_import', 'from_gateway') then
    if not app.ops_yes(d, 'authorized') then perform app.ops_fail('Confirme que você tem autorização para registrar este inventário.'); end if;
    if p_action = 'item_add' then return jsonb_build_object('id', app.survey_save(p_tenant, d, p_id, 'manual'), 'state', 'registrado');
    elsif p_action = 'item_import' then
      if jsonb_typeof(d->'rows') is distinct from 'array' or jsonb_array_length(d->'rows') not between 1 and 60 then raise exception 'Envie de 1 a 60 equipamentos.' using errcode = '22023'; end if;
      for e in select * from jsonb_array_elements(d->'rows') loop n := n + 1;      -- tudo ou nada, com a linha do problema
        begin perform app.survey_save(p_tenant, e, gen_random_uuid(), 'planilha'); exception when others then raise exception 'Linha %: %', n, sqlerrm using errcode = 'P0001'; end;
      end loop; return jsonb_build_object('id', p_id, 'state', 'importado', 'count', n);
    end if;
    for g in select x.* from public.gateway_devices x join public.gateways y on y.id = x.gateway_id and y.status <> 'revoked' where x.tenant_id = p_tenant and not exists (select 1 from public.e75_survey_items z where z.device_id = x.id and z.archived_at is null) order by x.name limit 60 loop
      begin
        perform app.survey_save(p_tenant, jsonb_build_object('kind', case g.device_type when 'camera' then 'camera' when 'nvr' then 'gravador' when 'intercom' then 'interfone' when 'sensor' then 'sensor' else 'controle' end, 'label', g.name, 'vendor', coalesce(nullif(btrim(g.vendor), ''), 'não informado'), 'model', coalesce(nullif(btrim(g.model), ''), 'não informado'), 'firmware', coalesce(nullif(btrim(g.firmware), ''), 'não informada')), gen_random_uuid(), 'gateway', g.id, g.driver = 'simulator'); n := n + 1;
      exception when invalid_parameter_value then bad := bad + 1; end;      -- ficha com endereço ou senha fica de fora
    end loop; return jsonb_build_object('id', p_id, 'state', 'importado', 'count', n, 'refused', bad);
  elsif p_action = 'issue' then
    perform pg_advisory_xact_lock(hashtext('laudo:' || p_tenant)); e := app.survey_doc(p_tenant); if e->'items' = '[]'::jsonb then perform app.ops_fail('Registre ao menos um equipamento antes de emitir.'); end if;
    select coalesce(max(number), 0) + 1 into n from public.e75_survey_reports where tenant_id = p_tenant; insert into public.e75_survey_reports values (p_id, p_tenant, n, e, auth.uid(), app.now()); return jsonb_build_object('id', p_id, 'state', 'emitido', 'number', n);
  end if;
  select * into i from public.e75_survey_items where tenant_id = p_tenant and id = app.ops_id(d, 'id') and archived_at is null for update; if not found then perform app.ops_fail('Equipamento não encontrado.'); end if;
  if p_action = 'test' then
    f := app.ops_in(d, 'fn', array['ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'eventos', 'atuacao', 'rede']); ch := app.ops_n(d, 'channel', 1, 64, i.channel)::int; o := app.ops_in(d, 'origin', array['sintetico', 'bancada', 'campo']);
    if d->>'capability' = 'nao_suportado' and f <> 'rede' then res := 'nao_suportado'; else select x->>2 into res from jsonb_array_elements(w->'capability'->f) x where x->>0 = d->>'capability'; end if;
    if res is null then raise exception 'Escolha o que foi observado nesta função.' using errcode = '22023'; end if;
    prot := app.ops_in(d, 'protocol', array(select jsonb_object_keys(w->'protocol')), 'outro'); if i.simulated or prot = 'simulador' then o := 'sintetico'; end if;      -- simulador nunca aparece como bancada ou campo
    pend := app.ops_in(d, 'pending', array(select jsonb_object_keys(w->'pending')), case when o = 'campo' then 'nenhuma' else 'campo' end); if o <> 'campo' and pend = 'nenhuma' then pend := 'campo'; end if;
    if res in ('parcial', 'falhou') and pend = 'nenhuma' then perform app.ops_fail('Informe a pendência quando a função não funcionou por completo.'); end if;
    update public.e75_survey_tests set ended_at = coalesce(ended_at, app.now()), ended_why = 'substituido' where item_id = i.id and fn = f and coalesce(moved_to, channel) = ch and ended_why is distinct from 'substituido';
    insert into public.e75_survey_tests (id, tenant_id, item_id, fn, channel, capability, result, origin, protocol, pending, vendor, model, firmware, note, drop_seconds, back_seconds, stale_shown, by_user, at)
    values (p_id, p_tenant, i.id, f, ch, d->>'capability', res, o, prot, pend, i.vendor, i.model, i.firmware, app.e75_plain(d, 'note', 0, 300, 'Observação'), case when f = 'rede' then app.ops_n(d, 'drop_seconds', 1, 86400)::int end, case when f = 'rede' and res <> 'falhou' then app.ops_n(d, 'back_seconds', 0, 86400)::int end, case when f = 'rede' then app.ops_yes(d, 'stale_shown') end, auth.uid(), app.now());
    return jsonb_build_object('id', p_id, 'state', res, 'origin', o);
  elsif p_action = 'item_update' then
    if i.device_id is not null then perform app.ops_fail('Este equipamento vem do gateway: a versão muda sozinha quando ele informar.'); end if;
    update public.e75_survey_items set vendor = app.e75_plain(d, 'vendor', 2, 60, 'Fabricante'), model = app.e75_plain(d, 'model', 1, 60, 'Modelo', true), firmware = app.e75_plain(d, 'firmware', 1, 60, 'Versão', true), simulated = app.e75_synthetic(concat_ws(' ', d->>'vendor', d->>'model')), changed_at = app.now() where id = i.id;
    if (i.vendor, i.model) is distinct from (btrim(d->>'vendor'), btrim(d->>'model')) then n := app.survey_end(i.id, null, null, 'modelo'); elsif i.firmware is distinct from btrim(d->>'firmware') then n := app.survey_end(i.id, null, null, 'versao'); end if;
    return jsonb_build_object('id', i.id, 'state', 'atualizado', 'invalidated', n);
  elsif p_action = 'remap' then
    ch := app.ops_n(d, 'from', 1, 64)::int; ch2 := app.ops_n(d, 'to', 1, 64)::int; if ch = ch2 then perform app.ops_fail('Informe um canal diferente do atual.'); end if;
    fns := case app.ops_in(d, 'what', array['imagem', 'entrada', 'saida']) when 'imagem' then array['ao_vivo', 'reproducao', 'exportacao', 'ptz', 'audio', 'rede'] when 'entrada' then array['eventos'] else array['atuacao'] end;
    n := app.survey_end(i.id, fns, array[ch2], 'canal') + app.survey_end(i.id, fns, array[ch], 'canal', ch2);      -- os dois canais mudaram de fonte; os demais continuam
    update public.e75_survey_items set channel = case when d->>'what' = 'imagem' and channel = ch then ch2 else channel end, channels = greatest(channels, ch2), changed_at = app.now() where id = i.id; return jsonb_build_object('id', i.id, 'state', 'remapeado', 'invalidated', n);
  elsif p_action = 'promise' then
    select coalesce(array_agg(distinct x), '{}') into fns from jsonb_array_elements_text(case when jsonb_typeof(d->'functions') = 'array' then d->'functions' else '[]'::jsonb end) x; update public.e75_survey_items set promised = fns where id = i.id returning * into i;
    return jsonb_build_object('id', i.id, 'state', 'salvo', 'unproved', app.survey_unproved(i, app.survey_rows(i)));
  elsif p_action = 'visit' then insert into public.e75_survey_visits values (p_id, p_tenant, i.id, app.ops_yes(d, 'done'), case when not app.ops_yes(d, 'done') then app.ops_in(d, 'why', array['acesso', 'rede', 'energia', 'versao', 'licenca', 'peca', 'outro']) end, auth.uid(), app.now()); return jsonb_build_object('id', p_id, 'state', 'registrada');
  elsif p_action = 'item_archive' then update public.e75_survey_items set archived_at = app.now() where id = i.id; return jsonb_build_object('id', i.id, 'state', 'retirado');
  end if;
  return null;
end $$;
-- Plataforma: só a versão comercial do último laudo emitido pelo condomínio.
create function public.platform_site_survey(p_tenant uuid) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r public.e75_survey_reports;
begin
  perform app.platform_require('tenants'); if not app.module_enabled(p_tenant, 'site_survey') then return jsonb_build_object('report', null); end if;
  select * into r from public.e75_survey_reports where tenant_id = p_tenant order by number desc limit 1;
  return jsonb_build_object('report', case when r.id is not null then jsonb_build_object('kind', 'comercial', 'words', app.survey_words(), 'number', r.number, 'issued_at', left(r.issued_at::text, 10), 'stale', app.survey_stale(p_tenant, r.issued_at), 'doc', app.survey_commercial(r.doc)) end);
end $$;

-- -----------------------------------------------------------------------------
-- X4 · painel de continuidade. Sinal vencido é incerto: nem "ok", nem zero, nem recuperação. O painel lê e abre chamado; nunca envia comando.
-- -----------------------------------------------------------------------------
insert into app.ops_areas values ('continuity_board', 'continuity_board', 'admin', array['take', 'close']);
create table public.e75_board_tickets (
  id uuid primary key default gen_random_uuid(), tenant_id uuid not null references public.tenants(id) on delete cascade, number int not null, key text not null check (length(key) <= 80), root text not null check (root in ('conexao', 'imagem', 'fila', 'energia')), ref uuid,
  title text not null check (length(title) between 3 and 120), since timestamptz not null, opened_at timestamptz not null, alert_id uuid references public.ops_alerts(id) on delete set null, assignee uuid references auth.users(id) on delete set null,
  assumed_by uuid references auth.users(id) on delete set null, assumed_at timestamptz, recovered_at timestamptz, returns int not null default 0, closed_by uuid references auth.users(id) on delete set null, closed_at timestamptz, note text check (length(note) <= 300), unique (tenant_id, number)
);
create unique index e75_board_tickets_open_uq on public.e75_board_tickets (tenant_id, key) where closed_at is null;
create index e75_board_tickets_idx on public.e75_board_tickets (tenant_id, opened_at desc);

-- Cada coisa acompanhada: falha, ok ou incerto. Câmera atrás de um gateway sem sinal é incerta, não "ok".
create function app.board_objects(p_tenant uuid) returns table (key text, root text, ref uuid, status text, title text, since timestamptz) language sql stable security definer set search_path = '' as $$
  with g as (select w.id, coalesce(w.last_seen_at, w.created_at) seen, coalesce(w.status = 'online' and w.last_seen_at > app.now() - interval '2 minutes', false) fresh from public.gateways w where w.tenant_id = p_tenant and w.status in ('online', 'offline')),
    t as (select x.*, d.device_type, g.fresh and x.sampled_at > app.now() - interval '5 minutes' known from public.device_telemetry x join public.gateway_devices d on d.id = x.device_id join g on g.id = d.gateway_id
      where x.tenant_id = p_tenant and not exists (select 1 from public.device_maintenance m where m.device_id = x.device_id and m.until_at > app.now())),
    q as (select count(*) n, count(*) filter (where m.due_at <= app.now()) late, min(k.created_at) at, min(m.due_at) filter (where m.due_at <= app.now()) late_at, (select count(*) from public.prime_operators o join public.tenant_memberships s on s.id = o.membership_id and s.status = 'active' where o.tenant_id = p_tenant) ops
      from public.prime_tasks k left join public.remote_meta m on m.task_id = k.id where k.tenant_id = p_tenant and k.module_key = 'remote_operations' and k.state = 'pending')
  select 'conexao:' || id, 'conexao', id, case when fresh then 'ok' else 'falha' end, 'Portaria sem sinal', seen from g
  union all select 'imagem:' || device_id, 'imagem', device_id, case when not known then 'incerto' when frozen_since < app.now() - interval '2 minutes' or decoded_at < app.now() - interval '2 minutes' then 'falha' else 'ok' end, 'Câmera sem imagem nova', least(decoded_at, frozen_since) from t where device_type in ('camera', 'nvr') and decoded_at is not null
  union all select 'fila', 'fila', null, case when n > 0 and (ops = 0 or late > 0) then 'falha' else 'ok' end, 'Fila sem operador', case when ops = 0 then at else late_at end from q where app.module_enabled(p_tenant, 'remote_operations')
  union all select 'energia', 'energia', null, case when bool_or(known and power = 'bateria') then 'falha' when bool_or(known) then 'ok' else 'incerto' end, 'Equipamento na bateria', min(sampled_at) filter (where power = 'bateria') from t where power is not null having count(*) > 0
$$;
create function app.board_signal(p_key text, p_label text, p_state text, p_value numeric, p_unit text, p_at timestamptz, p_why text) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('key', p_key, 'label', p_label, 'state', p_state, 'value', case when p_state in ('incerto', 'nao_usa') then null else p_value end, 'unit', p_unit, 'at', p_at, 'why', p_why)
$$;
create function app.board_signals(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  with o as materialized (select * from app.board_objects(p_tenant)), n as (select app.now() t),
    c as (select count(*) n, count(*) filter (where status = 'ok') ok, min(since) filter (where status = 'falha') lost, max(since) seen from o where root = 'conexao'),
    i as (select count(*) n, count(*) filter (where status = 'falha') bad, count(*) filter (where status = 'incerto') unk, min(since) filter (where status = 'falha') bad_at, min(since) filter (where status = 'incerto') unk_at, min(since) filter (where status = 'ok') ok_at from o where root = 'imagem'),
    a as (select max(x) at from (select max(changed_at) x from public.prime_tasks where tenant_id = p_tenant and module_key = 'remote_operations' and state in ('accepted', 'completed') union all select max(created_at) from public.prime_calls where tenant_id = p_tenant and state in ('answered', 'ended')
      union all select max(checked_in_at) from public.visitor_visits where tenant_id = p_tenant and not denied union all select max(received_at) from public.packages where tenant_id = p_tenant and status <> 'PRE_REGISTRADA' union all select max(picked_up_at) from public.packages where tenant_id = p_tenant and picked_up_at is not null union all select max(closed_at) from public.unattended_calls where tenant_id = p_tenant and state = 'atendido') z),
    q as (select count(*) n from public.prime_tasks where tenant_id = p_tenant and module_key = 'remote_operations' and state = 'pending'),
    p as (select count(*) n, string_agg(x, ', ' order by s) names from (select 1 s, 'telefone de contingência' x where exists (select 1 from public.unattended_plans where tenant_id = p_tenant and fallback_phone is not null) union all select 2, 'telefone do plantão' where exists (select 1 from public.duty_roster where tenant_id = p_tenant and active and phone is not null) union all select 3, 'telefone do interfone' where exists (select 1 from public.intercom_plans where tenant_id = p_tenant and alt_phone is not null)) z),
    f as (select min(kind) kind, min(started_at) at from public.continuity_events where tenant_id = p_tenant and ended_at is null and kind <> 'ensaio'),
    b as (select min(t.battery_pct) pct, max(t.sampled_at) at from public.device_telemetry t where t.tenant_id = p_tenant and t.power is not null), e as (select o.status from o where root = 'energia'),
    d as (select started_at at, ok, round(extract(epoch from ended_at - started_at) / 60) mins from public.continuity_events where tenant_id = p_tenant and kind = 'ensaio' order by started_at desc limit 1)
  select jsonb_build_array(
    app.board_signal('conexao', 'Sinal de ponta a ponta', case when c.n = 0 then 'nao_usa' when c.ok < c.n then 'incerto' else 'ok' end, c.ok, 'de ' || c.n || ' com sinal', coalesce(c.lost, c.seen), case when c.n = 0 then 'Nenhum gateway conectado.' when c.ok < c.n then (c.n - c.ok) || ' de ' || c.n || ' sem sinal. O que depende dele fica incerto.' end),
    app.board_signal('imagem', 'Idade da imagem', case when i.bad > 0 then 'critico' when i.unk > 0 then 'incerto' when i.n = 0 then case when app.module_enabled(p_tenant, 'cctv') then 'incerto' else 'nao_usa' end else 'ok' end, round(extract(epoch from n.t - coalesce(i.bad_at, i.ok_at))), 'segundos', coalesce(i.bad_at, i.unk_at, i.ok_at), case when i.bad > 0 then i.bad || ' de ' || i.n || ' com o gateway ativo e a imagem parada.' when i.unk > 0 then 'Medição vencida. A última imagem conhecida é antiga.' when i.n = 0 then 'Sem medição de imagem.' end),
    app.board_signal('atendimento', 'Último atendimento', case when a.at is null then 'incerto' when a.at < n.t - interval '24 hours' then 'atencao' else 'ok' end, round(extract(epoch from n.t - a.at) / 60), 'minutos atrás', a.at, case when a.at is null then 'Nenhum atendimento registrado.' when a.at < n.t - interval '24 hours' then 'Mais de um dia sem registro.' end),
    app.board_signal('fila', 'Fila da central', case when not app.module_enabled(p_tenant, 'remote_operations') then 'nao_usa' when exists (select 1 from o where root = 'fila' and status = 'falha') then 'critico' when q.n > 0 then 'atencao' else 'ok' end, q.n, 'aguardando', (select since from o where root = 'fila' and status = 'falha'), case when exists (select 1 from o where root = 'fila' and status = 'falha') then 'Há pedido esperando sem operador.' end),
    app.board_signal('canal', 'Canal disponível', case when p.n = 0 and f.kind is not null then 'critico' when p.n = 0 or f.kind is not null then 'atencao' else 'ok' end, p.n, 'telefone(s) de reserva', f.at, case when p.n = 0 then 'Nenhum telefone de reserva cadastrado.' else 'Reserva: ' || p.names || '.' end || case when f.kind is not null then ' Queda registrada em andamento.' else '' end),
    app.board_signal('autonomia', 'Autonomia', case when not exists (select 1 from e) then case when c.n > 0 then 'incerto' else 'nao_usa' end else (select case status when 'falha' then 'critico' when 'incerto' then 'incerto' else 'ok' end from e) end, b.pct, '% de bateria', b.at, case when not exists (select 1 from e) then 'O equipamento não informa a energia.' when (select status from e) = 'incerto' then 'Medição vencida.' when (select status from e) = 'falha' then 'Equipamento funcionando na bateria.' when d.ok and d.mins is not null then 'No último ensaio, sustentou ' || d.mins || ' min.' end),
    app.board_signal('ensaio', 'Ensaio de recuperação', case when d.at is null or not d.ok or d.at < n.t - interval '180 days' then 'atencao' else 'ok' end, floor(extract(epoch from n.t - d.at) / 86400), 'dias atrás', d.at, case when d.at is null then 'Nunca ensaiado.' when not d.ok then 'O último ensaio falhou.' when d.at < n.t - interval '180 days' then 'Refaça o ensaio: passou de seis meses.' end))
  from n, c, i, a, q, p, f, b left join d on true
$$;
create function app.board_worst(p jsonb) returns text language sql immutable set search_path = '' as $$
  select coalesce((select s from unnest(array['critico', 'incerto', 'atencao', 'ok']) with ordinality u(s, o) where exists (select 1 from jsonb_array_elements(p) x where x->>'state' = s) order by o limit 1), 'incerto')
$$;
-- Um incidente, um chamado com responsável. Volta do mesmo problema antes do encerramento usa o mesmo chamado.
create function app.board_run(p_tenant uuid) returns int language plpgsql security definer set search_path = '' as $$
declare o record; t public.e75_board_tickets; a public.ops_alerts; n int := 0; who uuid; keys text[] := '{}'; own uuid;
begin
  perform pg_advisory_xact_lock(hashtext('painel:' || p_tenant));
  for o in select * from app.board_objects(p_tenant) loop
    keys := keys || o.key; t := null; select * into t from public.e75_board_tickets where tenant_id = p_tenant and key = o.key and closed_at is null for update;
    if o.status = 'falha' and (t.id is null or t.recovered_at is not null) then
      -- Se outra rotina já avisou do mesmo problema, o chamado usa aquele alerta e o mesmo responsável: ninguém é avisado duas vezes.
      a := null; select * into a from public.ops_alerts z where z.tenant_id = p_tenant and z.resolved_at is null and case o.root when 'imagem' then z.dedupe = 'imagem:' || o.ref when 'conexao' then z.dedupe = 'saude:gateways' when 'fila' then z.kind = 'remote.late' else z.kind = 'power.battery' end order by z.created_at limit 1;
      if a.id is null then who := case when o.root = 'fila' then (select supervisor from public.remote_settings where tenant_id = p_tenant) end; own := app.ops_raise(p_tenant, 'board.' || o.root, case o.root when 'imagem' then 'atencao' else 'urgente' end, o.title, null, null, 'painel:' || o.key, interval '10 minutes', '{}'::jsonb, who); select * into a from public.ops_alerts where id = own; end if;
      if t.id is null then insert into public.e75_board_tickets (tenant_id, number, key, root, ref, title, since, opened_at, alert_id, assignee) values (p_tenant, (select coalesce(max(number), 0) + 1 from public.e75_board_tickets where tenant_id = p_tenant), o.key, o.root, o.ref, o.title, least(coalesce(o.since, app.now()), app.now()), app.now(), a.id, a.assignee);
      else update public.e75_board_tickets set recovered_at = null, returns = returns + 1, alert_id = a.id where id = t.id; end if; n := n + 1;
    elsif o.status = 'ok' and t.id is not null and t.recovered_at is null then
      update public.e75_board_tickets set recovered_at = app.now() where id = t.id; perform app.ops_clear(p_tenant, 'painel:' || o.key, 'O sinal voltou'); n := n + 1;
    end if;      -- incerto: o chamado fica como está, sem fechar nem abrir
  end loop;
  for t in select * from public.e75_board_tickets where tenant_id = p_tenant and closed_at is null and recovered_at is null and not (key = any (keys)) for update loop update public.e75_board_tickets set recovered_at = app.now(), note = coalesce(note, 'Deixou de ser acompanhado.') where id = t.id; perform app.ops_clear(p_tenant, 'painel:' || t.key, 'Deixou de ser acompanhado'); end loop;
  update public.e75_board_tickets k set assumed_by = z.acked_by, assumed_at = z.acked_at, assignee = z.acked_by from public.ops_alerts z where k.tenant_id = p_tenant and k.closed_at is null and k.assumed_at is null and z.id = k.alert_id and z.acked_at is not null and z.acked_at >= k.opened_at;
  update public.e75_board_tickets set closed_at = app.now(), note = coalesce(note, 'Encerrado sozinho: um dia sem repetir.') where tenant_id = p_tenant and closed_at is null and recovered_at < app.now() - interval '24 hours'; return n;
end $$;
create function app.tick_board() returns int language plpgsql security definer set search_path = '' as $$
declare t uuid; n int := 0;
begin
  for t in select id from public.tenants where app.module_enabled(id, 'continuity_board') and app.module_enabled(id, 'continuity') loop
    begin n := n + app.board_run(t); exception when others then perform app.audit(t, 'board.tick_failed', 'tenant', t::text, jsonb_build_object('code', sqlstate)); end;
  end loop; return n;
end $$;
insert into app.ops_ticks values ('tick_board', 30);

create function app.board_ticket(t public.e75_board_tickets, p_names boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('number', t.number, 'root', t.root, 'title', t.title, 'state', case when t.closed_at is not null then 'encerrado' when t.recovered_at is not null then 'recuperado' when t.assumed_at is not null then 'em_atendimento' else 'aberto' end, 'since', t.since, 'opened_at', t.opened_at, 'assumed_at', t.assumed_at, 'recovered_at', t.recovered_at, 'closed_at', t.closed_at, 'returns', t.returns, 'assigned', t.assignee is not null)
    || case when p_names then jsonb_build_object('id', t.id, 'device', case t.root when 'imagem' then (select name from public.gateway_devices where id = t.ref) when 'conexao' then (select name from public.gateways where id = t.ref) end, 'assignee', app.who(t.assignee), 'assumed_by', app.who(t.assumed_by), 'mine', t.assignee = auth.uid(), 'note', t.note) else '{}'::jsonb end
$$;
create function app.board_times(p_tenant uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  with t as (select * from public.e75_board_tickets where tenant_id = p_tenant and opened_at > app.now() - interval '90 days')
  select jsonb_build_object('days', 90, 'detect', (select jsonb_build_object('n', count(*), 'p50', round((percentile_cont(0.5) within group (order by extract(epoch from opened_at - since) / 60))::numeric, 1)) from t),
    'assume', (select jsonb_build_object('n', count(*), 'p50', round((percentile_cont(0.5) within group (order by extract(epoch from assumed_at - opened_at) / 60))::numeric, 1)) from t where assumed_at is not null),
    'recover', (select jsonb_build_object('n', count(*), 'p50', round((percentile_cont(0.5) within group (order by extract(epoch from recovered_at - opened_at) / 60))::numeric, 1)) from t where recovered_at is not null))
$$;
create function app.continuity_board_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s jsonb;
begin
  perform app.require_module(p_tenant, 'continuity'); s := app.board_signals(p_tenant);
  return jsonb_build_object('as_of', app.now(), 'tenant', (select jsonb_build_object('id', id, 'name', name) from public.tenants where id = p_tenant), 'worst', app.board_worst(s), 'signals', s, 'times', app.board_times(p_tenant), 'team', app.ops_team(p_tenant),
    'tickets', (select coalesce(jsonb_agg(app.board_ticket(t, true) order by (t.closed_at is null) desc, t.opened_at desc), '[]'::jsonb) from (select * from public.e75_board_tickets where tenant_id = p_tenant order by (closed_at is null) desc, opened_at desc limit 60) t),
    'human', jsonb_build_object('on_duty', (select coalesce(jsonb_agg(app.who(u)), '[]'::jsonb) from unnest(app.on_duty(p_tenant)) u), 'phone', (select fallback_phone from public.unattended_plans where tenant_id = p_tenant), 'local', (select local_instructions from public.unattended_plans where tenant_id = p_tenant), 'procedures', (select coalesce(jsonb_agg(title order by title), '[]'::jsonb) from public.local_procedures where tenant_id = p_tenant and active)));
end $$;
create function app.continuity_board_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare t public.e75_board_tickets; a public.ops_alerts; u uuid;
begin
  perform app.require_module(p_tenant, 'continuity');
  if p_action = 'check' then return jsonb_build_object('id', p_id, 'state', 'conferido', 'changed', app.board_run(p_tenant)); end if;
  select * into t from public.e75_board_tickets where tenant_id = p_tenant and id = app.ops_id(d, 'id') for update; if not found then perform app.ops_fail('Chamado não encontrado neste condomínio.'); end if; if t.closed_at is not null then perform app.ops_fail('Chamado já encerrado.'); end if;
  select * into a from public.ops_alerts where id = t.alert_id for update;
  if p_action = 'take' then
    u := coalesce(t.assumed_by, a.acked_by); if u is not null then if u = auth.uid() then return jsonb_build_object('id', t.id, 'state', 'em_atendimento'); end if; perform app.ops_fail('Chamado já assumido por ' || coalesce(app.who(u), 'outra pessoa') || '.'); end if;
    update public.e75_board_tickets set assumed_by = auth.uid(), assumed_at = app.now(), assignee = auth.uid() where id = t.id; update public.ops_alerts set acked_at = app.now(), acked_by = auth.uid(), assignee = auth.uid() where id = a.id and acked_at is null and resolved_at is null; return jsonb_build_object('id', t.id, 'state', 'em_atendimento');
  elsif p_action = 'assign' then
    u := app.ops_staff_user(p_tenant, d, 'user_id'); update public.e75_board_tickets set assignee = u, assumed_by = null, assumed_at = null where id = t.id; update public.ops_alerts set assignee = u, acked_at = null, acked_by = null, due_at = app.now() + interval '10 minutes', escalated_at = null where id = a.id and resolved_at is null; perform app.ops_notify(p_tenant, u, 'Chamado do painel', 'Um chamado foi passado para você.'); return jsonb_build_object('id', t.id, 'state', 'aberto');
  elsif p_action = 'close' then
    if t.recovered_at is null then perform app.ops_fail('A falha continua ou o sinal está incerto. Encerre depois que o sinal voltar.'); end if;
    update public.e75_board_tickets set closed_at = app.now(), closed_by = auth.uid(), note = app.ops_s(d, 'note', 4, 300, 'O que foi feito') where id = t.id; return jsonb_build_object('id', t.id, 'state', 'encerrado');
  end if;
  return null;
end $$;

-- Carteira: o condomínio delega "continuidade" à parte. Escopo novo; os quatro anteriores não mudam.
do $$ declare c record; n int := 0; begin
  for c in select conname from pg_constraint where conrelid = 'public.org_delegations'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%scopes%' loop execute format('alter table public.org_delegations drop constraint %I', c.conname); n := n + 1; end loop;
  if n <> 1 then raise exception 'Restrição de escopos inesperada em org_delegations: %', n; end if;
end $$;
alter table public.org_delegations add constraint org_delegations_scopes_check check (cardinality(scopes) between 1 and 5 and scopes <@ array['prazos', 'indicadores', 'manutencao', 'documentos', 'continuidade']);
-- Só metadados: estado, idade e chamado. Sem nome de pessoa, de câmera, telefone, imagem ou instrução local. A delegação é conferida a cada leitura.
create function app.board_shared(p_tenant uuid, p_detail boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('tenant_id', p_tenant, 'name', (select coalesce(b.display_name, t.name) from public.tenants t left join public.tenant_branding b on b.tenant_id = t.id where t.id = p_tenant), 'as_of', app.now(), 'worst', app.board_worst(s), 'open', (select count(*) from public.e75_board_tickets where tenant_id = p_tenant and closed_at is null and recovered_at is null), 'unassumed', (select count(*) from public.e75_board_tickets where tenant_id = p_tenant and closed_at is null and recovered_at is null and assumed_at is null))
    || case when p_detail then jsonb_build_object('signals', s, 'times', app.board_times(p_tenant), 'tickets', (select coalesce(jsonb_agg(app.board_ticket(t, false) order by (t.closed_at is null) desc, t.opened_at desc), '[]'::jsonb) from (select * from public.e75_board_tickets where tenant_id = p_tenant order by (closed_at is null) desc, opened_at desc limit 20) t)) else '{}'::jsonb end
  from (select app.board_signals(p_tenant) s) z
$$;
create function app.board_on(p_tenant uuid) returns boolean language sql stable security definer set search_path = '' as $$ select app.module_enabled(p_tenant, 'continuity_board') and app.module_enabled(p_tenant, 'continuity') $$;
create function public.org_continuity(p_org uuid, p_tenant uuid default null) returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.org_role(p_org) is not null, 'Você não faz parte desta administradora.');
  if p_tenant is not null then perform app.require(app.org_scope(p_org, p_tenant, 'continuidade') and app.board_on(p_tenant), 'O condomínio não delegou a continuidade ou a delegação terminou.'); return app.board_shared(p_tenant, true); end if;
  return jsonb_build_object('as_of', app.now(), 'items', (select coalesce(jsonb_agg(app.board_shared(l.tenant_id, false) order by t.name), '[]'::jsonb) from public.organization_tenants l join public.tenants t on t.id = l.tenant_id where l.org_id = p_org and l.status = 'active' and app.org_scope(p_org, l.tenant_id, 'continuidade') and app.board_on(l.tenant_id)));
end $$;
-- Plataforma: lista com a situação geral; os sinais de um condomínio só com o suporte autorizado por ele e dentro do prazo.
create function public.platform_continuity(p_tenant uuid default null) returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform app.platform_require('support');
  if p_tenant is not null then
    if not app.board_on(p_tenant) or not exists (select 1 from public.support_access where tenant_id = p_tenant and admin_user = auth.uid() and state = 'autorizado' and expires_at > app.now()) then raise exception 'Sem autorização vigente deste condomínio.' using errcode = '42501'; end if;
    perform app.audit(p_tenant, 'support.continuity_viewed', 'tenant', p_tenant::text, '{}'::jsonb); return app.board_shared(p_tenant, true);
  end if;
  return jsonb_build_object('as_of', app.now(), 'items', (select coalesce(jsonb_agg(app.board_shared(t.id, false) || jsonb_build_object('authorized', exists (select 1 from public.support_access s where s.tenant_id = t.id and s.admin_user = auth.uid() and s.state = 'autorizado' and s.expires_at > app.now())) order by t.name), '[]'::jsonb) from public.tenants t where app.board_on(t.id)));
end $$;

-- -----------------------------------------------------------------------------
-- X6 · resultado mensal. Medido, informado e desconhecido são declarados; amostra pequena não vira percentil; tempo não vira dinheiro.
-- -----------------------------------------------------------------------------
insert into app.ops_areas values ('rollout_results', 'rollout_results', 'admin', '{}');
create table public.e75_rollout_marks (tenant_id uuid primary key references public.tenants(id) on delete cascade, starts_on date not null, weeks int not null check (weeks between 1 and 12), by_user uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now());
-- Medição feita à mão antes da implantação, com fonte. Entra no lugar do "antes" quando o sistema ainda não registrava.
create table public.e75_rollout_baselines (id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, metric text not null check (metric in ('espera', 'resposta', 'remoto', 'ocorrencia')), day_kind text not null check (day_kind in ('util', 'fim_de_semana')), shift text not null check (shift in ('manha', 'tarde', 'noite')), samples int not null check (samples between 1 and 100000), p50 numeric(10,1) not null check (p50 >= 0), p95 numeric(10,1) not null, source text not null check (length(btrim(source)) between 5 and 160), by_user uuid references auth.users(id) on delete set null, at timestamptz not null default now(), check (p95 >= p50), unique (tenant_id, metric, day_kind, shift));
create table public.e75_rollout_costs (id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, month date not null check (extract(day from month) = 1), kind text not null check (kind in ('mensagens', 'leitura', 'internet', 'equipamento', 'central')), amount_cents int not null check (amount_cents between 0 and 1000000000), source text not null check (length(btrim(source)) between 5 and 160), by_user uuid references auth.users(id) on delete set null, at timestamptz not null default now(), unique (tenant_id, month, kind));

-- Uma linha por operação, contada pelo começo dela. value nulo: ainda aberta. Sem nome, unidade ou identificador.
create function app.rollout_samples(p_tenant uuid, a timestamptz, b timestamptz) returns table (metric text, at timestamptz, value numeric) language sql stable security definer set search_path = '' as $$
  select 'espera', received_at, extract(epoch from picked_up_at - received_at) / 3600 from public.packages where tenant_id = p_tenant and status in ('RECEBIDA', 'ARMAZENADA', 'RETIRADA') and received_at >= a and received_at < b
  union all select 'resposta', requested_at, extract(epoch from decided_at - requested_at) from public.visit_requests where tenant_id = p_tenant and state <> 'cancelada' and requested_at >= a and requested_at < b
  union all select 'remoto', created_at, case when state = 'completed' then extract(epoch from changed_at - created_at) / 60 end from public.prime_tasks where tenant_id = p_tenant and module_key = 'remote_operations' and state in ('pending', 'accepted', 'completed') and created_at >= a and created_at < b
  union all select 'ocorrencia', created_at, extract(epoch from closed_at - created_at) / 3600 from public.incidents where tenant_id = p_tenant and created_at >= a and created_at < b
$$;
create function app.rollout_shape(p_n bigint, p_open bigint, p_vals numeric[], p_min int) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('n', p_n, 'open', p_open, 'state', case when p_n + p_open = 0 then 'sem_operacoes' when p_n < p_min then 'amostra_insuficiente' else 'medido' end) || case when p_n >= p_min then app.pcts(p_vals) else '{"p50":null,"p95":null}'::jsonb end
$$;
-- Turno = 8 horas a partir das 6h, no fuso do condomínio; a madrugada pertence ao dia em que o turno começou.
create function app.rollout_compare(p_tenant uuid, p_min int) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m public.e75_rollout_marks; z text := (select timezone from public.tenants where id = p_tenant); w int; a timestamptz; c timestamptz; b timestamptz; r jsonb;
begin
  select * into m from public.e75_rollout_marks where tenant_id = p_tenant; if not found then return jsonb_build_object('state', 'sem_marco'); end if;
  c := (m.starts_on::timestamp + interval '6 hours') at time zone z; w := least(m.weeks, greatest(0, floor(extract(epoch from app.now() - c) / 604800)::int));      -- só semanas completas, a mesma quantidade nos dois lados
  if w = 0 then return jsonb_build_object('state', 'aguarde', 'starts_on', m.starts_on, 'weeks', m.weeks, 'weeks_used', 0); end if;
  a := ((m.starts_on - 7 * w)::timestamp + interval '6 hours') at time zone z; b := ((m.starts_on + 7 * w)::timestamp + interval '6 hours') at time zone z;
  with s as (select x.metric, x.at < c before, x.value, (x.at at time zone z) - interval '6 hours' l from app.rollout_samples(p_tenant, a, b) x),
    k as (select metric, case when extract(isodow from l) >= 6 then 'fim_de_semana' else 'util' end day_kind, (array['manha', 'tarde', 'noite'])[1 + floor(extract(hour from l) / 8)::int] shift, before, value from s),
    g as (select metric, day_kind, shift, app.rollout_shape(count(value) filter (where before), count(*) filter (where before and value is null), array_agg(value) filter (where before and value is not null), p_min) b0, app.rollout_shape(count(value) filter (where not before), count(*) filter (where not before and value is null), array_agg(value) filter (where not before and value is not null), p_min) a0 from k group by 1, 2, 3),
    j as (select coalesce(g.metric, h.metric) metric, coalesce(g.day_kind, h.day_kind) day_kind, coalesce(g.shift, h.shift) shift, coalesce(a0, app.rollout_shape(0, 0, null, p_min)) af,
        case when h.id is not null and coalesce((b0->>'n')::int, 0) < p_min then jsonb_build_object('n', h.samples, 'open', 0, 'p50', case when h.samples >= p_min then h.p50 end, 'p95', case when h.samples >= p_min then h.p95 end, 'state', case when h.samples >= p_min then 'informado' else 'amostra_insuficiente' end, 'source', h.source) else coalesce(b0, app.rollout_shape(0, 0, null, p_min)) end bf
      from g full join (select * from public.e75_rollout_baselines where tenant_id = p_tenant) h on h.metric = g.metric and h.day_kind = g.day_kind and h.shift = g.shift)
  select coalesce(jsonb_agg(jsonb_build_object('metric', metric, 'day_kind', day_kind, 'shift', shift, 'before', bf, 'after', af, 'comparable', ok, 'change', case when ok then round((af->>'p50')::numeric - (bf->>'p50')::numeric, 1) end, 'change_pct', case when ok and (bf->>'p50')::numeric > 0 then round(100 * ((af->>'p50')::numeric - (bf->>'p50')::numeric) / (bf->>'p50')::numeric, 1) end)
      order by array_position(array['espera', 'resposta', 'remoto', 'ocorrencia'], metric), day_kind desc, array_position(array['manha', 'tarde', 'noite'], shift)), '[]'::jsonb) into r from (select *, bf->>'p50' is not null and af->>'p50' is not null ok from j) q;
  return jsonb_build_object('state', 'pronto', 'starts_on', m.starts_on, 'weeks', m.weeks, 'weeks_used', w, 'before', jsonb_build_array(m.starts_on - 7 * w, m.starts_on - 1), 'after', jsonb_build_array(m.starts_on, m.starts_on + 7 * w - 1), 'rows', r);
end $$;
create function app.rollout_ratio(p_part bigint, p_total bigint, p_scale int) returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('count', p_part, 'total', p_total, 'rate', case when p_total > 0 then round(p_scale::numeric * p_part / p_total, 1) end, 'state', case when p_total > 0 then 'medido' else 'sem_operacoes' end)
$$;
create function app.rollout_results_view(p_tenant uuid, p_args jsonb) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare z text := (select timezone from public.tenants where id = p_tenant); min_n constant int := 20; min_ops constant int := 100; today date := (app.now() at time zone z)::date; m date; a timestamptz; b timestamptz; v jsonb; ops bigint; tm jsonb; fl jsonb; dp jsonb; cs jsonb; un jsonb; pr jsonb; s public.subscriptions; f timestamptz; born timestamptz; st date; ad jsonb; r jsonb; cmp jsonb;
begin
  if coalesce(p_args->>'month', '') <> '' and p_args->>'month' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then raise exception 'Mês inválido.' using errcode = '22023'; end if;
  m := coalesce((nullif(p_args->>'month', '') || '-01')::date, date_trunc('month', today)::date); if m > today then raise exception 'Escolha um mês que já começou.' using errcode = '22023'; end if;
  a := m::timestamp at time zone z; b := (m + interval '1 month')::timestamp at time zone z;
  v := jsonb_build_object('recebidas', (select count(*) from public.packages where tenant_id = p_tenant and status <> 'PRE_REGISTRADA' and received_at >= a and received_at < b), 'retiradas', (select count(*) from public.packages where tenant_id = p_tenant and picked_up_at >= a and picked_up_at < b), 'visitas', (select count(*) from public.visitor_visits where tenant_id = p_tenant and not denied and checked_in_at >= a and checked_in_at < b),
    'remotos', (select count(*) from public.prime_tasks where tenant_id = p_tenant and module_key = 'remote_operations' and state = 'completed' and changed_at >= a and changed_at < b), 'ocorrencias', (select count(*) from public.incidents where tenant_id = p_tenant and created_at >= a and created_at < b));
  select sum(value::bigint) into ops from jsonb_each_text(v);
  select jsonb_agg(jsonb_build_object('metric', k) || app.rollout_shape((select count(value) from app.rollout_samples(p_tenant, a, b) x where x.metric = k), (select count(*) from app.rollout_samples(p_tenant, a, b) x where x.metric = k and value is null), (select array_agg(value) from app.rollout_samples(p_tenant, a, b) x where x.metric = k and value is not null), min_n) order by o) into tm from unnest(array['espera', 'resposta', 'remoto', 'ocorrencia']) with ordinality u(k, o);
  fl := jsonb_build_object('avisos', (select app.rollout_ratio(count(*) filter (where app.notice_stage(j) = 'falha_final'), count(*), 100) from public.notification_jobs j where tenant_id = p_tenant and created_at >= a and created_at < b), 'comprovantes', (select app.rollout_ratio(count(*) filter (where pdf_status = 'failed'), count(*), 100) from public.receipts where tenant_id = p_tenant and issued_at >= a and issued_at < b));
  dp := (select app.rollout_ratio(count(*), (v->>'retiradas')::bigint, 1000) || jsonb_build_object('upheld', count(*) filter (where state = 'procedente'), 'open', count(*) filter (where state = 'aberta')) from public.parcel_disputes where tenant_id = p_tenant and opened_at >= a and opened_at < b);
  pr := jsonb_build_object('encomendas_72h', (select count(*) from public.packages where tenant_id = p_tenant and app.occupies_space(status) and received_at <= app.now() - interval '72 hours'), 'ocorrencias', (select count(*) from public.incidents where tenant_id = p_tenant and status = 'aberta'), 'tarefas_vencidas', (select count(*) from public.ops_tasks where tenant_id = p_tenant and state = 'aberta' and due_at < app.now()));
  -- Custo: só o que tem fonte. O que falta é listado pelo nome, e o total diz que é parcial.
  with x as (select 'mensagens' kind, currency, sum(cost)::numeric amount, 'Relatório da Meta' source, null::uuid id from app.meta_cost_daily where tenant_id = p_tenant and day >= m and day < (m + interval '1 month')::date and cost is not null group by currency
      union all select c.kind, 'BRL', c.amount_cents / 100.0, c.source, c.id from public.e75_rollout_costs c where c.tenant_id = p_tenant and c.month = m and not (c.kind = 'mensagens' and exists (select 1 from app.meta_cost_daily d where d.tenant_id = p_tenant and d.day >= m and d.day < (m + interval '1 month')::date and d.cost is not null)))
  select jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'currency', currency, 'amount', round(amount, 2), 'source', source) order by kind, currency), '[]'::jsonb),
      'per_thousand', case when count(*) = 0 then null when ops < min_ops then null else (select jsonb_object_agg(currency, round(1000 * t / ops, 2)) from (select currency, sum(amount) t from x group by 1) y) end, 'state', case when count(*) = 0 then 'desconhecido' when ops = 0 then 'sem_operacoes' when ops < min_ops then 'amostra_insuficiente' else 'conhecido' end),
    (select coalesce(jsonb_agg(k order by o), '[]'::jsonb) from unnest(array['mensagens', 'leitura', 'internet', 'equipamento', 'central']) with ordinality u(k, o) where not exists (select 1 from x where x.kind = k)) into cs, un from x;
  cs := cs || jsonb_build_object('unknown', un, 'partial', un <> '[]'::jsonb, 'min_operations', min_ops);
  -- Adoção: primeiro atendimento completo, uso depois de 30 dias e situação do piloto.
  select created_at into born from public.tenants where id = p_tenant; st := coalesce((select starts_on from public.e75_rollout_marks where tenant_id = p_tenant), (born at time zone z)::date); if (st::timestamp at time zone z) > born then born := st::timestamp at time zone z; end if;
  select min(x) into f from (select min(picked_up_at) x from public.packages where tenant_id = p_tenant and picked_up_at >= born union all select min(checked_out_at) from public.visitor_visits where tenant_id = p_tenant and not denied and checked_out_at >= born union all select min(changed_at) from public.prime_tasks where tenant_id = p_tenant and module_key = 'remote_operations' and state = 'completed' and changed_at >= born) q;
  s := app.effective_subscription(p_tenant);
  ad := jsonb_build_object('since', st, 'first_complete_hours', case when f is not null then round((extract(epoch from f - born) / 3600)::numeric, 1) end,
    'after_30', case when today < st + 31 then jsonb_build_object('state', 'aguarde') else (select jsonb_build_object('state', 'medido', 'active_days', count(distinct (x.at at time zone z)::date), 'days', least(today, st + 60) - (st + 30)) from app.rollout_samples(p_tenant, (st + 30)::timestamp at time zone z, least(today, st + 60)::timestamp at time zone z) x) end,
    'pilot', case when s.current_period_start is not null then 'convertido' when s.trial_ends_at > app.now() then 'em_teste' when s.trial_ends_at is not null then 'nao_convertido' else 'desconhecido' end);
  cmp := app.rollout_compare(p_tenant, min_n);
  r := jsonb_build_object('month', to_char(m, 'YYYY-MM'), 'from', m, 'until', least(today, (m + interval '1 month - 1 day')::date), 'partial', today < (m + interval '1 month')::date, 'timezone', z, 'min_sample', min_n, 'volumes', v, 'operations', ops, 'times', tm, 'failures', fl, 'disputes', dp, 'pending', pr, 'costs', cs, 'adoption', ad, 'compare', cmp,
    'can_manage', app.has_perm(p_tenant, 'settings'), 'profile', (select profile from public.setup_guides where tenant_id = p_tenant), 'baselines', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'metric', metric, 'day_kind', day_kind, 'shift', shift, 'samples', samples, 'p50', p50, 'p95', p95, 'source', source) order by metric, day_kind, shift), '[]'::jsonb) from public.e75_rollout_baselines where tenant_id = p_tenant));
  -- Exportação mínima: números, situação e amostra. Sem condomínio, pessoa, unidade, fonte escrita à mão ou identificador.
  return r || jsonb_build_object('export', (select jsonb_agg(jsonb_build_object('group', g, 'item', i, 'value', x, 'unit', u, 'sample', n, 'state', t) order by o, i) from (
      select 1 o, 'volume' g, key i, value::numeric x, 'operações' u, null::bigint n, 'medido' t from jsonb_each_text(v)
      union all select 2, 'tempo', (y->>'metric') || ' ' || q, (y->>q)::numeric, case y->>'metric' when 'espera' then 'horas' when 'resposta' then 'segundos' when 'remoto' then 'minutos' else 'horas' end, (y->>'n')::bigint, y->>'state' from jsonb_array_elements(tm) y, unnest(array['p50', 'p95']) q
      union all select 3, 'falha', key, (value->>'rate')::numeric, '%', (value->>'total')::bigint, value->>'state' from jsonb_each(fl)
      union all select 4, 'contestação', 'por mil retiradas', (dp->>'rate')::numeric, 'por mil', (dp->>'total')::bigint, dp->>'state'
      union all select 5, 'custo', 'por mil operações ' || k.key, k.value::numeric, k.key, ops, case when un <> '[]'::jsonb then 'parcial' else 'conhecido' end from jsonb_each_text(case when jsonb_typeof(cs->'per_thousand') = 'object' then cs->'per_thousand' else '{}'::jsonb end) k
      union all select 5, 'custo', 'por mil operações', null, null, ops, cs->>'state' where jsonb_typeof(cs->'per_thousand') <> 'object'
      union all select 6, 'antes e depois', concat_ws(' ', y->>'metric', y->>'day_kind', y->>'shift'), (y->>'change_pct')::numeric, '% na metade dos casos', least((y->'before'->>'n')::bigint, (y->'after'->>'n')::bigint), case when (y->>'comparable')::boolean then 'comparavel' else 'amostra_insuficiente' end from jsonb_array_elements(coalesce(cmp->'rows', '[]'::jsonb)) y) e));
end $$;
create function app.rollout_results_do(p_tenant uuid, p_action text, d jsonb, p_id uuid) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v uuid; x date; today date := app.tenant_local(p_tenant)::date;
begin
  perform app.require(app.has_perm(p_tenant, 'settings'), 'Somente quem altera configurações define o marco e os custos.');
  if p_action = 'mark_save' then
    x := app.ops_day(d, 'starts_on'); if x is null or x > today + 90 or x < today - 730 then perform app.ops_fail('Informe o primeiro dia de uso: de dois anos atrás até 90 dias à frente.'); end if;
    insert into public.e75_rollout_marks values (p_tenant, x, app.ops_n(d, 'weeks', 1, 12, 4)::int, auth.uid(), app.now()) on conflict (tenant_id) do update set starts_on = excluded.starts_on, weeks = excluded.weeks, by_user = excluded.by_user, updated_at = excluded.updated_at; return jsonb_build_object('id', p_tenant, 'state', 'salvo');
  elsif p_action = 'baseline_save' then
    insert into public.e75_rollout_baselines values (p_id, p_tenant, app.ops_in(d, 'metric', array['espera', 'resposta', 'remoto', 'ocorrencia']), app.ops_in(d, 'day_kind', array['util', 'fim_de_semana']), app.ops_in(d, 'shift', array['manha', 'tarde', 'noite']), app.ops_n(d, 'samples', 1, 100000)::int, app.ops_n(d, 'p50', 0, 1000000), app.ops_n(d, 'p95', 0, 1000000), app.e75_plain(d, 'source', 5, 160, 'Fonte'), auth.uid(), app.now())
    on conflict (tenant_id, metric, day_kind, shift) do update set samples = excluded.samples, p50 = excluded.p50, p95 = excluded.p95, source = excluded.source, by_user = excluded.by_user, at = excluded.at returning id into v; return jsonb_build_object('id', v, 'state', 'salvo');
  elsif p_action = 'cost_save' then
    if coalesce(d->>'month', '') !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then raise exception 'Mês inválido.' using errcode = '22023'; end if;
    insert into public.e75_rollout_costs values (p_id, p_tenant, ((d->>'month') || '-01')::date, app.ops_in(d, 'kind', array['mensagens', 'leitura', 'internet', 'equipamento', 'central']), app.ops_n(d, 'amount_cents', 0, 1000000000)::int, app.e75_plain(d, 'source', 5, 160, 'Fonte'), auth.uid(), app.now())
    on conflict (tenant_id, month, kind) do update set amount_cents = excluded.amount_cents, source = excluded.source, by_user = excluded.by_user, at = excluded.at returning id into v; return jsonb_build_object('id', v, 'state', 'salvo');
  elsif p_action = 'baseline_remove' then delete from public.e75_rollout_baselines where tenant_id = p_tenant and id = app.ops_id(d, 'id') returning id into v;
  elsif p_action = 'cost_remove' then delete from public.e75_rollout_costs where tenant_id = p_tenant and id = app.ops_id(d, 'id') returning id into v;
  else return null; end if;
  if v is null then perform app.ops_fail('Registro não encontrado.'); end if; return jsonb_build_object('id', v, 'state', 'removido');
end $$;

-- -----------------------------------------------------------------------------
-- Fechamento: tabelas sem leitura direta, funções internas só para o próprio banco
-- -----------------------------------------------------------------------------
select app.ops_seal('e75_release_tests', 'e75_survey_items', 'e75_survey_tests', 'e75_survey_visits', 'e75_survey_reports', 'e75_board_tickets', 'e75_rollout_marks', 'e75_rollout_baselines', 'e75_rollout_costs');
do $$ declare r record; begin
  for r in select p.oid::regprocedure f from pg_proc p where p.pronamespace = 'app'::regnamespace and (p.proname like 'survey\_%' or p.proname like 'board\_%' or p.proname like 'rollout\_%'
      or p.proname in ('e75_synthetic', 'e75_secret', 'e75_plain', 'e75_db_revision', 'e75_release_evidence', 'e75_release_rows', 'e75_rollback', 'e75_release_view')) loop execute format('revoke all on function %s from public, anon, authenticated', r.f); end loop;
end $$;
revoke all on function public.release_check(uuid), public.platform_release_check(uuid, boolean), public.platform_release_test(uuid, text, text, text, text, text, uuid), public.platform_site_survey(uuid), public.org_continuity(uuid, uuid), public.platform_continuity(uuid) from public, anon;
grant execute on function public.release_check(uuid), public.platform_release_check(uuid, boolean), public.platform_release_test(uuid, text, text, text, text, text, uuid), public.platform_site_survey(uuid), public.org_continuity(uuid, uuid), public.platform_continuity(uuid) to authenticated;

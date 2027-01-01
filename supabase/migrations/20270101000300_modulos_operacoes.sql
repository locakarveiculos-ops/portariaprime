-- Confiabilidade · módulos (C03, C04, C05, M05, M06).
-- Só acrescenta estrutura e regras para as próximas alterações. Nenhuma ativação, validade, limite ou pausa existente é tocada.

-- 1) Dependências: obrigatória impede ligar sem a base; recomendada só avisa.
alter table app.module_needs add column kind text not null default 'obrigatoria' check (kind in ('obrigatoria', 'recomendada'));
insert into app.module_needs (module_key, needs, why, kind) values ('incident', 'visitors', 'As ocorrências aparecem dentro da tela de Visitantes.', 'recomendada') on conflict do nothing;

-- Os diagnósticos da operação continuam tratando só a obrigatória como falta.
do $do$
declare r record; d text;
begin
  for r in select * from (values ('app.module_layers(uuid, uuid)', 'n.module_key = c.key and not app.module_enabled(p_tenant, n.needs)'), ('app.e75_release_rows(uuid)', 'n.needs = live.k and q.active')) x(f, needle) loop
    d := pg_get_functiondef(r.f::regprocedure);
    if length(d) - length(replace(d, r.needle, '')) <> length(r.needle) then raise exception '% mudou; revise antes de aplicar.', r.f; end if;
    execute replace(d, r.needle, r.needle || ' and n.kind = ''obrigatoria''');
  end loop;
end $do$;

/** Tudo de que o módulo depende, direta ou indiretamente. O próprio módulo na lista indica ciclo. */
create function app.module_closure(p_module text) returns text[]
language sql stable security definer set search_path = '' as $$
  with recursive r as (select n.needs k from app.module_needs n where n.module_key = p_module and n.kind = 'obrigatoria'
    union select n.needs from app.module_needs n join r on r.k = n.module_key where n.kind = 'obrigatoria')
  select coalesce(array_agg(k), '{}') from r
$$;
create function app.module_needs_acyclic() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.module_key = any (app.module_closure(new.module_key)) then raise exception 'Dependência circular: % e %.', new.module_key, new.needs using errcode = '22023'; end if;
  return null;
end $$;
create trigger module_needs_acyclic after insert or update on app.module_needs for each row execute function app.module_needs_acyclic();

/** Situação do contrato do módulo: desligado, vencido, futuro ou vigente. Pausa do síndico e suspensão do condomínio são informadas à parte. */
create function app.module_contract(p_tenant uuid, p_module text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select case when not e.enabled then 'desligado' when e.valid_until is not null and e.valid_until <= app.now() then 'vencido'
      when e.valid_from is not null and e.valid_from > app.now() then 'futuro' else 'vigente' end
    from public.tenant_module_entitlements e where e.tenant_id = p_tenant and e.module_key = p_module),
    case when (select c.default_on from public.module_catalog c where c.key = p_module) then 'vigente' else 'desligado' end)
$$;

-- 2) Mudança de um módulo, única porta de escrita. Campo omitido é preservado; remoção só quando pedida em p_clear.
alter table public.tenant_module_audit add column operation_id uuid;
create index tenant_module_audit_operation_idx on public.tenant_module_audit (operation_id) where operation_id is not null;

create function app.module_apply(p_tenant uuid, p_module text, p_enabled boolean, p_reason text, p_valid_until timestamptz, p_limits jsonb, p_clear text[], p_expected int, p_operation uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.module_catalog; old public.tenant_module_entitlements; v public.tenant_module_entitlements; v_until timestamptz; v_limits jsonb; v_names text;
begin
  select * into c from public.module_catalog where key = p_module;
  if not found then raise exception 'Módulo inexistente.' using errcode = '22023'; end if;
  if not exists (select 1 from public.tenants where id = p_tenant) then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
  if p_enabled is null then raise exception 'Informe se o módulo fica ligado ou desligado.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_reason, ''))) not between 5 and 300 then raise exception 'Informe a justificativa (mín. 5 caracteres).' using errcode = '22023'; end if;
  if p_enabled and not c.available then raise exception 'Módulo % ainda não está disponível para contratação.', c.name using errcode = 'P0001'; end if;
  if p_limits is not null and jsonb_typeof(p_limits) <> 'object' then raise exception 'Limites inválidos.' using errcode = '22023'; end if;
  if exists (select 1 from unnest(coalesce(p_clear, '{}')) k where k not in ('valid_until', 'limits')) then raise exception 'Campo inválido para remoção.' using errcode = '22023'; end if;
  -- Alterações do mesmo condomínio entram em fila: a conferência de dependências vale até o fim desta mudança.
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':modulos', 0));
  select * into old from public.tenant_module_entitlements where tenant_id = p_tenant and module_key = p_module for update;
  if p_expected is not null and p_expected <> coalesce(old.version, 0) then
    raise exception 'Este módulo mudou depois da sua consulta. Atualize a lista e confirme de novo.' using errcode = 'P0409'; end if;
  v_until := case when 'valid_until' = any (coalesce(p_clear, '{}')) then null else coalesce(p_valid_until, old.valid_until) end;
  v_limits := case when 'limits' = any (coalesce(p_clear, '{}')) then '{}'::jsonb else coalesce(p_limits, old.limits, '{}'::jsonb) end;
  if old.tenant_id is not null and old.enabled = p_enabled and old.valid_until is not distinct from v_until and old.limits = v_limits then
    return jsonb_build_object('module', p_module, 'enabled', old.enabled, 'version', old.version, 'changed', false, 'contract', app.module_contract(p_tenant, p_module));
  end if;
  if p_enabled and not coalesce(old.enabled, c.default_on) then
    select string_agg(q.name, ', ' order by q.sort) into v_names from app.module_needs n join public.module_catalog q on q.key = n.needs
     where n.module_key = p_module and n.kind = 'obrigatoria' and app.module_contract(p_tenant, n.needs) <> 'vigente';
    if v_names is not null then raise exception 'Ligue antes: %.', v_names using errcode = 'P0424'; end if;
  elsif not p_enabled and coalesce(old.enabled, c.default_on) then
    select string_agg(q.name, ', ' order by q.sort) into v_names from app.module_needs n join public.module_catalog q on q.key = n.module_key
     where n.needs = p_module and n.kind = 'obrigatoria' and app.module_contract(p_tenant, n.module_key) = 'vigente';
    if v_names is not null then raise exception 'Desligue antes: %.', v_names using errcode = 'P0424'; end if;
  end if;
  insert into public.tenant_module_entitlements as e (tenant_id, module_key, enabled, valid_from, valid_until, limits, version, reason, updated_by, updated_at)
  values (p_tenant, p_module, p_enabled, case when old.tenant_id is null then app.now() else old.valid_from end, v_until, v_limits, 1, btrim(p_reason), auth.uid(), now())
  on conflict (tenant_id, module_key) do update set enabled = excluded.enabled, valid_until = excluded.valid_until, limits = excluded.limits, version = e.version + 1,
    reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now()
  returning * into v;
  insert into public.tenant_module_audit (tenant_id, module_key, actor_id, before, after, reason, operation_id)
  values (p_tenant, p_module, auth.uid(), case when old.tenant_id is null then null else to_jsonb(old) - 'updated_by' end, to_jsonb(v) - 'updated_by', btrim(p_reason), p_operation);
  return jsonb_build_object('module', p_module, 'enabled', v.enabled, 'version', v.version, 'changed', true, 'contract', app.module_contract(p_tenant, p_module),
    'before', case when old.tenant_id is null then null else jsonb_build_object('enabled', old.enabled, 'valid_from', old.valid_from, 'valid_until', old.valid_until, 'limits', old.limits, 'version', old.version) end,
    'after', jsonb_build_object('enabled', v.enabled, 'valid_from', v.valid_from, 'valid_until', v.valid_until, 'limits', v.limits, 'version', v.version));
end $$;

-- Chamada conhecida pelo aplicativo anterior (quatro campos): o que ele não envia agora é preservado. Uma função só, sem sobrecarga.
drop function public.platform_module_set(uuid, text, boolean, text, timestamptz, jsonb);
create function public.platform_module_set(p_tenant uuid, p_module text, p_enabled boolean, p_reason text, p_valid_until timestamptz default null, p_limits jsonb default null,
  p_clear text[] default null, p_expected_version int default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform app.platform_require('modules_manage');
  return app.module_apply(p_tenant, p_module, p_enabled, p_reason, p_valid_until, p_limits, p_clear, p_expected_version, null);
end $$;

-- 3) Operação em lote, guardada no servidor: fechar a janela não perde nem repete nada.
create table app.module_operations (
  id uuid primary key, tenant_id uuid not null references public.tenants(id) on delete cascade, actor_id uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('mudanca', 'reversao')), reverts uuid references app.module_operations(id) on delete set null,
  reason text not null check (length(btrim(reason)) between 5 and 300), fingerprint text not null,
  state text not null default 'aberta' check (state in ('aberta', 'concluida', 'parcial', 'encerrada')),
  created_at timestamptz not null default now(), finished_at timestamptz);
create unique index module_operations_open_uq on app.module_operations (tenant_id) where state = 'aberta';
create index module_operations_tenant_idx on app.module_operations (tenant_id, created_at desc);
create table app.module_operation_items (
  operation_id uuid not null references app.module_operations(id) on delete cascade, module_key text not null references public.module_catalog(key), seq int not null,
  enabled boolean not null, expected_version int, state text not null default 'pendente' check (state in ('pendente', 'feito', 'igual', 'falhou', 'bloqueado', 'conflito', 'cancelado')),
  error text check (length(error) <= 300), before jsonb, after jsonb, attempts int not null default 0, actor_id uuid, updated_at timestamptz not null default now(),
  primary key (operation_id, module_key));
revoke all on app.module_operations, app.module_operation_items from public, anon, authenticated;

create function app.module_operation_json(p_operation uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'tenant_id', o.tenant_id, 'kind', o.kind, 'reverts', o.reverts, 'reason', o.reason, 'state', o.state, 'by', coalesce(app.who(o.actor_id), 'Equipe da plataforma'),
    'created_at', o.created_at, 'finished_at', o.finished_at, 'reverted_by', (select r.id from app.module_operations r where r.reverts = o.id order by r.created_at desc limit 1),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('module', i.module_key, 'name', c.name, 'enabled', i.enabled, 'state', i.state, 'error', i.error, 'before', i.before, 'after', i.after, 'updated_at', i.updated_at) order by i.seq), '[]'::jsonb)
      from app.module_operation_items i join public.module_catalog c on c.key = i.module_key where i.operation_id = o.id))
    from app.module_operations o where o.id = p_operation
$$;

/** Grava a operação confirmada. O mesmo identificador devolve a mesma operação; nada é ligado aqui. */
create function app.module_operation_new(p_request uuid, p_tenant uuid, p_kind text, p_reverts uuid, p_reason text, p_items jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_print text; o app.module_operations; v_open uuid;
begin
  if p_request is null or p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 60 then raise exception 'Escolha de 1 a 60 módulos.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_reason, ''))) not between 5 and 300 then raise exception 'Informe a justificativa (mín. 5 caracteres).' using errcode = '22023'; end if;
  if not exists (select 1 from public.tenants where id = p_tenant) then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
  v_print := app.sha256_hex(jsonb_build_array(p_tenant, p_kind, p_reverts, btrim(p_reason), p_items)::text);
  perform pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':modulos', 0));
  select * into o from app.module_operations where id = p_request;
  if found then
    if o.fingerprint <> v_print or o.actor_id is distinct from auth.uid() then raise exception 'Conflito de idempotência.' using errcode = '22023'; end if;
    return o.id;
  end if;
  select id into v_open from app.module_operations where tenant_id = p_tenant and state = 'aberta';
  if found then raise exception 'Já existe uma alteração em andamento neste condomínio. Conclua ou encerre antes de começar outra.' using errcode = 'P0001', detail = v_open::text; end if;
  if exists (select 1 from jsonb_array_elements(p_items) x left join public.module_catalog c on c.key = x->>'module' where c.key is null or jsonb_typeof(x->'enabled') is distinct from 'boolean')
     or (select count(distinct x->>'module') from jsonb_array_elements(p_items) x) <> jsonb_array_length(p_items) then raise exception 'Seleção inválida.' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) x where x->>'module' = 'parcels') then raise exception 'Encomendas é a base do sistema e não pode ser alterada aqui.' using errcode = '22023'; end if;
  insert into app.module_operations (id, tenant_id, actor_id, kind, reverts, reason, fingerprint) values (p_request, p_tenant, auth.uid(), p_kind, p_reverts, btrim(p_reason), v_print);
  -- Desligar primeiro, dos dependentes para a base; depois ligar, da base para os dependentes.
  insert into app.module_operation_items (operation_id, module_key, seq, enabled, expected_version)
  select p_request, x.m, row_number() over (order by x.en, case when x.en then x.depth else -x.depth end, x.sort), x.en, x.ver
    from (select e->>'module' m, (e->>'enabled')::boolean en, (e->>'expected_version')::int ver, cardinality(app.module_closure(e->>'module')) depth, c.sort from jsonb_array_elements(p_items) e join public.module_catalog c on c.key = e->>'module') x;
  return p_request;
end $$;

create function public.platform_module_op_start(p_request uuid, p_tenant uuid, p_reason text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform app.platform_require('modules_manage');
  perform app.module_operation_new(p_request, p_tenant, 'mudanca', null, p_reason, p_items);
  return app.module_operation_json(p_request);
end $$;

/** Executa os próximos itens pendentes (um por padrão). Repetir é seguro: item concluído não volta a rodar. */
create function public.platform_module_op_step(p_operation uuid, p_limit int default 1) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o app.module_operations; i app.module_operation_items; r jsonb; v_msg text; v_code text; v_state text;
begin
  perform app.platform_require('modules_manage');
  select * into o from app.module_operations where id = p_operation for update;
  if not found then raise exception 'Alteração não encontrada.' using errcode = 'P0002'; end if;
  if o.state = 'aberta' then
    for n in 1 .. least(greatest(coalesce(p_limit, 1), 1), 60) loop
      select * into i from app.module_operation_items where operation_id = o.id and state = 'pendente' order by seq limit 1 for update;
      exit when not found;
      begin
        r := app.module_apply(o.tenant_id, i.module_key, i.enabled, o.reason, null, null, null, i.expected_version, o.id);
        update app.module_operation_items set state = case when (r->>'changed')::boolean then 'feito' else 'igual' end, error = null, before = r->'before', after = r->'after', attempts = attempts + 1, actor_id = auth.uid(), updated_at = now()
         where operation_id = o.id and module_key = i.module_key;
      exception when others then
        get stacked diagnostics v_msg = message_text, v_code = returned_sqlstate;
        v_state := case v_code when 'P0424' then 'bloqueado' when 'P0409' then 'conflito' else 'falhou' end;
        update app.module_operation_items set state = v_state, error = left(v_msg, 300), attempts = attempts + 1, actor_id = auth.uid(), updated_at = now() where operation_id = o.id and module_key = i.module_key;
      end;
    end loop;
    if not exists (select 1 from app.module_operation_items where operation_id = o.id and state = 'pendente') then
      update app.module_operations set finished_at = now(), state = case when exists (select 1 from app.module_operation_items where operation_id = o.id and state in ('falhou', 'bloqueado', 'conflito')) then 'parcial' else 'concluida' end where id = o.id;
    end if;
  end if;
  return app.module_operation_json(o.id);
end $$;

create function public.platform_module_op_get(p_operation uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb;
begin
  perform app.platform_require('tenants'); r := app.module_operation_json(p_operation);
  if r is null then raise exception 'Alteração não encontrada.' using errcode = 'P0002'; end if; return r;
end $$;

/** Nova tentativa só do que falhou ou ficou bloqueado. Conflito de versão pede nova seleção: alguém mudou o módulo depois. */
create function public.platform_module_op_retry(p_operation uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o app.module_operations;
begin
  perform app.platform_require('modules_manage');
  select * into o from app.module_operations where id = p_operation;
  if not found then raise exception 'Alteração não encontrada.' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(o.tenant_id::text || ':modulos', 0));
  select * into o from app.module_operations where id = p_operation for update;
  if o.state = 'aberta' then return app.module_operation_json(o.id); end if;
  if o.state <> 'parcial' or not exists (select 1 from app.module_operation_items where operation_id = o.id and state in ('falhou', 'bloqueado')) then raise exception 'Não há item para repetir nesta alteração.' using errcode = 'P0001'; end if;
  if exists (select 1 from app.module_operations where tenant_id = o.tenant_id and state = 'aberta') then raise exception 'Já existe uma alteração em andamento neste condomínio. Conclua ou encerre antes de começar outra.' using errcode = 'P0001'; end if;
  update app.module_operations set state = 'aberta', finished_at = null where id = o.id;
  update app.module_operation_items set state = 'pendente', error = null, updated_at = now() where operation_id = o.id and state in ('falhou', 'bloqueado');
  return app.module_operation_json(o.id);
end $$;

/** Encerra o que ainda não rodou. O que já foi feito continua valendo. */
create function public.platform_module_op_cancel(p_operation uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o app.module_operations;
begin
  perform app.platform_require('modules_manage');
  select * into o from app.module_operations where id = p_operation for update;
  if not found then raise exception 'Alteração não encontrada.' using errcode = 'P0002'; end if;
  if o.state = 'aberta' then
    update app.module_operation_items set state = 'cancelado', updated_at = now() where operation_id = o.id and state = 'pendente';
    update app.module_operations set state = 'encerrada', finished_at = now() where id = o.id;
  end if;
  return app.module_operation_json(o.id);
end $$;

-- 4) Consulta antes de confirmar (M05). Só leitura; quem consulta condomínios pode ver, quem gerencia módulos pode confirmar.
create function public.platform_module_plan(p_tenant uuid, p_modules text[], p_enabled boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_tenant public.tenants;
begin
  perform app.platform_require('tenants');
  select * into v_tenant from public.tenants where id = p_tenant;
  if not found then raise exception 'Condomínio não encontrado.' using errcode = 'P0002'; end if;
  if p_modules is null or cardinality(p_modules) not between 1 and 60 then raise exception 'Escolha de 1 a 60 módulos.' using errcode = '22023'; end if;
  return jsonb_build_object('tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'status', v_tenant.status), 'enabled', p_enabled, 'as_of', now(),
    'open_operation', (select id from app.module_operations where tenant_id = p_tenant and state = 'aberta'),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('module', c.key, 'name', c.name, 'contract', app.module_contract(p_tenant, c.key), 'version', coalesce(e.version, 0), 'valid_from', e.valid_from, 'valid_until', e.valid_until,
        'limits', coalesce(e.limits, '{}'::jsonb), 'paused', coalesce(f.paused, false), 'hardware', c.requires_hardware, 'available', c.available,
        'missing', case when p_enabled then (select coalesce(jsonb_agg(jsonb_build_object('module', q.key, 'name', q.name, 'why', n.why, 'kind', n.kind, 'included', q.key = any (p_modules), 'contract', app.module_contract(p_tenant, q.key)) order by q.sort), '[]'::jsonb)
            from app.module_needs n join public.module_catalog q on q.key = n.needs where n.module_key = c.key and app.module_contract(p_tenant, q.key) <> 'vigente') else '[]'::jsonb end,
        'dependents', case when p_enabled then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object('module', q.key, 'name', q.name, 'included', q.key = any (p_modules)) order by q.sort), '[]'::jsonb)
            from app.module_needs n join public.module_catalog q on q.key = n.module_key where n.needs = c.key and n.kind = 'obrigatoria' and app.module_contract(p_tenant, q.key) = 'vigente') end,
        'block', case when c.key = 'parcels' then 'Encomendas fica sempre ligado.' when p_enabled and not c.available then 'Ainda não está disponível.'
          when p_enabled and e.enabled is not true and e.valid_until is not null and e.valid_until <= app.now() then 'A validade terminou. Ligar não renova: o módulo continuará sem uso até haver nova validade.' end,
        'final', c.key <> 'parcels' and (not p_enabled or c.available)) order by c.sort), '[]'::jsonb)
      from public.module_catalog c left join public.tenant_module_entitlements e on e.tenant_id = p_tenant and e.module_key = c.key
      left join public.tenant_module_prefs f on f.tenant_id = p_tenant and f.module_key = c.key where c.key = any (p_modules)));
end $$;

-- 5) Histórico e reversão (M06). Reverter é outra operação: confere a versão de cada item e nunca apaga nem sobrepõe decisão posterior.
create function public.platform_module_history(p_tenant uuid, p_page int default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('tenants');
  return jsonb_build_object(
    'operations', (select coalesce(jsonb_agg(app.module_operation_json(o.id) order by o.created_at desc), '[]'::jsonb) from (select id, created_at from app.module_operations where tenant_id = p_tenant order by created_at desc limit 10 offset greatest(coalesce(p_page, 0), 0) * 10) o),
    'total', (select count(*) from app.module_operations where tenant_id = p_tenant),
    -- Alterações feitas uma a uma ou antes deste recurso: só consulta, porque não há prova suficiente para reverter sozinho.
    'single', (select coalesce(jsonb_agg(jsonb_build_object('module', a.module_key, 'name', c.name, 'enabled', a.after->'enabled', 'was', a.before->'enabled', 'reason', a.reason, 'at', a.created_at, 'by', coalesce(app.who(a.actor_id), 'Equipe da plataforma'), 'version', a.after->'version') order by a.created_at desc), '[]'::jsonb)
      from (select * from public.tenant_module_audit where tenant_id = p_tenant and operation_id is null order by created_at desc limit 30) a join public.module_catalog c on c.key = a.module_key));
end $$;

create function public.platform_module_revert_plan(p_operation uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o app.module_operations;
begin
  perform app.platform_require('tenants');
  select * into o from app.module_operations where id = p_operation;
  if not found then raise exception 'Alteração não encontrada.' using errcode = 'P0002'; end if;
  return jsonb_build_object('operation', o.id, 'tenant_id', o.tenant_id, 'state', o.state, 'items', (select coalesce(jsonb_agg(jsonb_build_object('module', x.module_key, 'name', x.name, 'from', x.now_on, 'to', x.back_to, 'version', x.now_version, 'why', x.why, 'can', x.why is null) order by x.seq desc), '[]'::jsonb) from (
    select i.seq, i.module_key, c.name, e.enabled now_on, coalesce((i.before->>'enabled')::boolean, c.default_on) back_to, e.version now_version,
      case when o.state = 'aberta' then 'A alteração ainda está em andamento.'
        when e.version is distinct from (i.after->>'version')::int then 'Mudou de novo depois desta alteração.'
        when e.enabled = coalesce((i.before->>'enabled')::boolean, c.default_on) then 'Já está como antes.'
        when coalesce((i.before->>'enabled')::boolean, c.default_on) and not c.available then 'O módulo não está mais disponível.'
        when coalesce((i.before->>'enabled')::boolean, c.default_on) and e.valid_until is not null and e.valid_until <= app.now() then 'A validade terminou.' end why
      from app.module_operation_items i join public.module_catalog c on c.key = i.module_key left join public.tenant_module_entitlements e on e.tenant_id = o.tenant_id and e.module_key = i.module_key
     where i.operation_id = o.id and i.state = 'feito') x));
end $$;

create function public.platform_module_revert(p_request uuid, p_operation uuid, p_modules text[], p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_items jsonb; v_tenant uuid;
begin
  perform app.platform_require('modules_manage');
  if exists (select 1 from app.module_operations where id = p_request and kind = 'reversao' and reverts = p_operation and actor_id = auth.uid()) then return app.module_operation_json(p_request); end if;
  v := public.platform_module_revert_plan(p_operation); v_tenant := (v->>'tenant_id')::uuid;
  select jsonb_agg(jsonb_build_object('module', x->>'module', 'enabled', (x->>'to')::boolean, 'expected_version', (x->>'version')::int) order by x->>'module') into v_items
    from jsonb_array_elements(v->'items') x where (x->>'can')::boolean and x->>'module' = any (p_modules);
  if v_items is null or jsonb_array_length(v_items) <> cardinality(array(select distinct unnest(p_modules))) then raise exception 'Algum item escolhido não pode mais ser revertido. Simule de novo.' using errcode = 'P0001'; end if;
  perform app.module_operation_new(p_request, v_tenant, 'reversao', p_operation, p_reason, v_items);
  return app.module_operation_json(p_request);
end $$;

-- 6) A lista do condomínio ganha situação do contrato, pausa, limites e operação em aberto. Os campos anteriores continuam iguais.
create or replace function public.platform_tenant_modules(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.platform_require('tenants');
  return jsonb_build_object(
    'as_of', now(), 'tenant_status', (select status from public.tenants where id = p_tenant),
    'open_operation', (select app.module_operation_json(id) from app.module_operations where tenant_id = p_tenant and state = 'aberta'),
    'modules', (select coalesce(jsonb_agg(jsonb_build_object('key', c.key, 'name', c.name, 'phase', c.phase, 'available', c.available,
        'requires_hardware', c.requires_hardware, 'enabled', app.module_enabled(p_tenant, c.key), 'explicit', e.tenant_id is not null,
        'version', e.version, 'valid_until', e.valid_until, 'reason', e.reason, 'updated_at', e.updated_at,
        'contract', app.module_contract(p_tenant, c.key), 'valid_from', e.valid_from, 'limits', e.limits, 'paused', coalesce(f.paused, false)) order by c.sort), '[]'::jsonb)
      from public.module_catalog c left join public.tenant_module_entitlements e on e.tenant_id = p_tenant and e.module_key = c.key
      left join public.tenant_module_prefs f on f.tenant_id = p_tenant and f.module_key = c.key),
    'audit', (select coalesce(jsonb_agg(jsonb_build_object('module', a.module_key, 'enabled', a.after->'enabled', 'reason', a.reason, 'at', a.created_at)
        order by a.created_at desc), '[]'::jsonb)
      from (select * from public.tenant_module_audit where tenant_id = p_tenant order by created_at desc limit 30) a));
end $$;

revoke all on function app.module_closure(text), app.module_needs_acyclic(), app.module_contract(uuid, text), app.module_apply(uuid, text, boolean, text, timestamptz, jsonb, text[], int, uuid),
  app.module_operation_json(uuid), app.module_operation_new(uuid, uuid, text, uuid, text, jsonb),
  public.platform_module_set(uuid, text, boolean, text, timestamptz, jsonb, text[], int), public.platform_module_op_start(uuid, uuid, text, jsonb), public.platform_module_op_step(uuid, int),
  public.platform_module_op_get(uuid), public.platform_module_op_retry(uuid), public.platform_module_op_cancel(uuid), public.platform_module_plan(uuid, text[], boolean),
  public.platform_module_history(uuid, int), public.platform_module_revert_plan(uuid), public.platform_module_revert(uuid, uuid, text[], text) from public, anon, authenticated;
grant execute on function public.platform_module_set(uuid, text, boolean, text, timestamptz, jsonb, text[], int), public.platform_module_op_start(uuid, uuid, text, jsonb), public.platform_module_op_step(uuid, int),
  public.platform_module_op_get(uuid), public.platform_module_op_retry(uuid), public.platform_module_op_cancel(uuid), public.platform_module_plan(uuid, text[], boolean),
  public.platform_module_history(uuid, int), public.platform_module_revert_plan(uuid), public.platform_module_revert(uuid, uuid, text[], text) to authenticated;

-- Encomendas: o síndico (qualquer administrador ativo do condomínio) corrige o que a portaria registrou, envia aviso
-- das paradas há mais de 72 horas e reabre exceção registrada por engano. Aditiva; não muda dados existentes.
-- * A designação por mandato (20261220000200) deixa de ser exigida. Tabela, histórico e RPCs dela continuam.
-- * A senha recente passa a ser exigida só na troca de unidade, que muda quem tem acesso à encomenda.
-- * Porteiro e morador continuam sem correção. Encomenda retirada nunca é reaberta: só recebe retificação.

create or replace function app.package_correction_allowed(p_tenant uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and app.is_admin(p_tenant)
$$;
revoke all on function app.package_correction_allowed(uuid) from public, anon, authenticated;

do $migration$
declare r record; src text;
begin
  for r in select * from (values
    ('public.package_correction_context(uuid,uuid)', 'Somente o síndico designado pode corrigir encomendas.', 'Somente a administração do condomínio pode corrigir encomendas.'),
    ('public.package_correct(uuid,uuid,text,uuid,text,uuid,text,text,text,boolean)', 'Somente o síndico designado pode corrigir encomendas.', 'Somente a administração do condomínio pode corrigir encomendas.'),
    ('public.package_correct(uuid,uuid,text,uuid,text,uuid,text,text,text,boolean)', '  perform app.mdm_require_recent_auth();', '  -- senha recente: só na troca de unidade (abaixo).'),
    ('public.package_correct(uuid,uuid,text,uuid,text,uuid,text,text,text,boolean)', '  v_unit_changed := p_unit is distinct from v.unit_id;',
      E'  v_unit_changed := p_unit is distinct from v.unit_id;\n  if v_unit_changed then perform app.mdm_require_recent_auth(); end if;'),
    -- O aviso já visível no app mostra a transportadora: acompanha a correção.
    ('public.package_correct(uuid,uuid,text,uuid,text,uuid,text,text,text,boolean)', '  if v_kind = ''corrected'' and v_unit_changed then
    -- O relatório usa a unidade do item',
      '  if v_kind = ''corrected'' and ''carrier'' = any (v_fields) then
    update public.notifications n set body = replace(n.body, ''('' || (v_before->>''carrier'') || '')'', ''('' || v_carrier || '')'')
     where n.tenant_id = p_tenant and n.package_id = v.id and n.kind in (''package_received'', ''package_reminder'');
  end if;

  if v_kind = ''corrected'' and v_unit_changed then
    -- O relatório usa a unidade do item')
  ) as t(fn, needle, repl) loop
    src := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    if position(replace(r.repl, E'\r\n', E'\n') in src) > 0 then continue; end if; -- já aplicada
    if (length(src) - length(replace(src, replace(r.needle, E'\r\n', E'\n'), ''))) <> length(replace(r.needle, E'\r\n', E'\n')) then
      raise exception 'Versão inesperada de %', r.fn; end if;
    execute replace(src, replace(r.needle, E'\r\n', E'\n'), replace(r.repl, E'\r\n', E'\n'));
  end loop;
end $migration$;

-- ---------------------------------------------------------------------------------------------------------
-- Aviso do síndico: encomenda aguardando há 72 horas ou mais. Usa o lembrete já aprovado (WhatsApp, e-mail, push e
-- central do app), com os mesmos destinatários e preferências. Um por encomenda a cada 24 horas.
create or replace function public.package_notice_send(p_tenant uuid, p_package uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.packages; v_now timestamptz := app.now(); v_n int; v_last timestamptz; v_tz text; v_ref text; v_jobs int; v_app int; r jsonb;
begin
  perform app.require(app.is_admin(p_tenant), 'Somente a administração do condomínio pode enviar este aviso.');
  select * into v from public.packages where tenant_id = p_tenant and id = p_package for update;
  if not found then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;
  if not app.occupies_space(v.status) then raise exception 'Esta encomenda não aguarda mais retirada.' using errcode = 'P0001'; end if;
  if v.rejected_at is not null then raise exception 'O morador recusou esta encomenda. Resolva a recusa antes de avisar.' using errcode = 'P0001'; end if;
  if v.received_at > v_now - interval '72 hours' then
    raise exception 'O aviso fica disponível quando a encomenda completa 72 horas na portaria.' using errcode = 'P0001'; end if;
  if v.resident_release_at > v_now then raise exception 'A encomenda mudou de unidade há pouco. Aguarde a liberação ao morador.' using errcode = 'P0001'; end if;

  select timezone into v_tz from public.tenants where id = p_tenant;
  select last_at into v_last from public.assistant_resends where package_id = v.id;
  if v_last > v_now - interval '24 hours' then
    raise exception 'Esta encomenda já foi avisada em %. Um novo aviso pode sair a partir de %.',
      to_char(v_last at time zone v_tz, 'DD/MM "às" HH24:MI'), to_char((v_last + interval '24 hours') at time zone v_tz, 'DD/MM "às" HH24:MI') using errcode = 'P0001'; end if;
  insert into public.assistant_resends as a (tenant_id, package_id, n, last_at) values (p_tenant, v.id, 1, v_now)
  on conflict (package_id) do update set n = a.n + 1, last_at = v_now returning n into v_n;
  if v_n > 50 then raise exception 'Limite de avisos manuais desta encomenda atingido.' using errcode = 'P0001'; end if;
  v_ref := v.id::text || ':' || (49 + v_n)::text; -- mesma numeração do reenvio pelo assistente; não conta no limite dos automáticos
  v_jobs := app.enqueue_package_notifications_ref(v, 'package_reminder', v_ref);
  select count(distinct um.user_id) into v_app from public.unit_memberships um
    join public.tenant_memberships m on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
   where um.tenant_id = p_tenant and um.unit_id = v.unit_id and um.status = 'active';
  if v_jobs = 0 and v_app = 0 then
    raise exception 'Nenhum morador desta unidade tem contato ou aplicativo para receber o aviso.' using errcode = 'P0001'; end if;
  -- O próximo lembrete automático conta o intervalo a partir de agora: evita dois avisos seguidos.
  insert into public.package_reminders as pr (tenant_id, package_id, sent, last_at) values (p_tenant, v.id, 0, v_now)
  on conflict (package_id) do update set last_at = v_now;
  select jsonb_build_object('app', v_app, 'at', v_now, 'whatsapp', count(*) filter (where channel = 'whatsapp'),
      'email', count(*) filter (where channel = 'email'), 'push', count(*) filter (where channel = 'push')) into r
    from public.notification_jobs where tenant_id = p_tenant and event = 'package_reminder' and ref_id = v_ref;
  perform app.audit(p_tenant, 'package.notice_sent', 'package', v.id::text, r - 'at');
  return r;
end $$;

-- Último lembrete (automático ou manual) de cada encomenda ainda na portaria.
create or replace function public.package_notice_state(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.is_admin(p_tenant));
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'manual_at', a.last_at, 'last_at', greatest(a.last_at, case when pr.sent > 0 then pr.last_at end)))
    from public.packages p left join public.assistant_resends a on a.package_id = p.id left join public.package_reminders pr on pr.package_id = p.id
   where p.tenant_id = p_tenant and app.occupies_space(p.status) and (a.package_id is not null or pr.sent > 0)), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Exceção registrada por engano (devolvida, cancelada ou extraviada) volta a aguardar retirada. Sem aviso automático.
create or replace function public.package_reopen(p_tenant uuid, p_package uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.packages; v_from text; v_storage uuid; v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform app.require(app.is_admin(p_tenant), 'Somente a administração do condomínio pode reabrir encomendas.');
  if length(v_reason) < 10 or length(v_reason) > 300 or v_reason ~ '[[:cntrl:]]' then
    raise exception 'Descreva o motivo (10 a 300 caracteres).' using errcode = '22023'; end if;
  select * into v from public.packages where tenant_id = p_tenant and id = p_package for update;
  if not found then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;
  if v.status = 'RETIRADA' then raise exception 'Encomenda retirada tem comprovante e não pode ser reaberta. Use a retificação.' using errcode = 'P0001'; end if;
  if v.status not in ('DEVOLVIDA', 'CANCELADA', 'EXTRAVIADA') then raise exception 'Esta encomenda já está em aberto.' using errcode = 'P0001'; end if;
  if v.unit_id is null then raise exception 'Encomenda sem unidade não pode ser reaberta.' using errcode = 'P0001'; end if;
  v_from := v.status;
  -- Volta ao mesmo local se ainda houver vaga; senão fica sem local, para a portaria guardar de novo.
  if v.storage_location_id is not null then
    begin v_storage := app.pick_storage(p_tenant, v.concierge_location_id, v.storage_location_id);
    exception when sqlstate 'P0001' or sqlstate '22023' then v_storage := null; end;
  end if;
  begin
    update public.packages set status = case when v_storage is null then 'RECEBIDA' else 'ARMAZENADA' end, storage_location_id = v_storage,
      resolution_reason = null, resolved_at = null, resolved_by = null, updated_at = now() where id = v.id returning * into v;
  exception when unique_violation then
    raise exception 'Outra encomenda em aberto já usa esse rastreio.' using errcode = '23505'; end;
  insert into public.package_events (tenant_id, package_id, type, actor_id, data)
  values (p_tenant, v.id, 'reopened', auth.uid(), jsonb_build_object('from', v_from, 'to', v.status, 'reason', v_reason));
  perform app.audit(p_tenant, 'package.reopened', 'package', v.id::text, jsonb_build_object('from', v_from, 'to', v.status));
  return app.package_json(v);
end $$;

revoke all on function public.package_notice_send(uuid, uuid), public.package_notice_state(uuid), public.package_reopen(uuid, uuid, text) from public, anon;
grant execute on function public.package_notice_send(uuid, uuid), public.package_notice_state(uuid), public.package_reopen(uuid, uuid, text) to authenticated;

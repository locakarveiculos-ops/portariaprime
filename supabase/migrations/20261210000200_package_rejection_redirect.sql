-- Encomenda recusada pelo morador: a equipe (porteiro ou síndico) troca para a unidade certa ou desfaz a recusa.
-- Devolver ao remetente continua em resolve_package. Motivo obrigatório; histórico, auditoria e QR novo.
create function public.package_redirect_rejected(p_tenant uuid, p_package uuid, p_unit uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.packages; v_from uuid; v_reason text := btrim(coalesce(p_reason, '')); v_ref text; v_unit text;
begin
  perform app.require(app.is_staff(p_tenant));
  if length(v_reason) < 10 or length(v_reason) > 300 then
    raise exception 'Descreva o motivo (10 a 300 caracteres).' using errcode = '22023';
  end if;
  select * into v from public.packages where tenant_id = p_tenant and id = p_package for update;
  if not found then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;
  if v.rejected_at is null then raise exception 'Esta encomenda não foi recusada pelo morador.' using errcode = 'P0001'; end if;
  if not app.occupies_space(v.status) then raise exception 'Encomenda já finalizada (%).', v.status using errcode = 'P0001'; end if;
  if p_unit is null or not exists (select 1 from public.units where tenant_id = p_tenant and id = p_unit and active) then
    raise exception 'Escolha uma unidade ativa deste condomínio.' using errcode = '22023';
  end if;
  v_from := v.unit_id;
  -- Mesma unidade = desfazer a recusa. Outra unidade = redirecionar.
  update public.packages set unit_id = p_unit, rejected_at = null, rejected_by = null, rejection_reason = null, rejection_note = null,
    unidentified_reason = case when p_unit is distinct from v_from then null else unidentified_reason end, updated_at = now()
   where id = v.id returning * into v;
  -- QR antigo nunca volta a valer (foi revogado na recusa; garante de novo).
  update public.pickup_tokens set revoked_at = now()
   where tenant_id = p_tenant and package_id = v.id and consumed_at is null and revoked_at is null;
  insert into public.package_events (tenant_id, package_id, type, actor_id, data)
  values (p_tenant, v.id, case when p_unit is distinct from v_from then 'redirected' else 'rejection_undone' end, auth.uid(),
    jsonb_build_object('from_unit', v_from, 'to_unit', p_unit, 'reason', v_reason));
  perform app.audit(p_tenant, case when p_unit is distinct from v_from then 'package.redirected' else 'package.rejection_undone' end,
    'package', v.id::text, jsonb_build_object('from_unit', v_from, 'to_unit', p_unit, 'reason', v_reason));
  -- Nova unidade: avisos de chegada com chave própria (os da unidade anterior não se repetem nem vão para ela).
  if p_unit is distinct from v_from then
    v_ref := v.id::text || ':u:' || p_unit::text;
    perform app.enqueue_package_notifications_ref(v, 'package_received', v_ref);
    select app.unit_display(p_tenant, u.block, u.label) into v_unit from public.units u where u.id = p_unit;
  end if;
  return app.package_json(v) || jsonb_build_object('redirected', p_unit is distinct from v_from, 'unit', v_unit);
end $$;
revoke all on function public.package_redirect_rejected(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.package_redirect_rejected(uuid, uuid, uuid, text) to authenticated, service_role;

-- Aviso de chegada da unidade nova usa a chave '<pacote>:u:<unidade>'. A regra de destinatário original só conhece
-- a chave '<pacote>'; ela continua igual (cópia em _before_redirect) e só o caso novo é decidido aqui.
do $$ declare src text; begin
  select pg_get_functiondef('app.notification_allowed(public.notification_jobs)'::regprocedure) into src;
  if to_regprocedure('app.notification_allowed_before_redirect(public.notification_jobs)') is null then
    src := regexp_replace(src, 'FUNCTION app\.notification_allowed\(', 'FUNCTION app.notification_allowed_before_redirect(');
    if position('notification_allowed_before_redirect' in src) = 0 then raise exception 'não foi possível copiar notification_allowed'; end if;
    execute src;
  end if;
end $$;
revoke all on function app.notification_allowed_before_redirect(public.notification_jobs) from public, anon, authenticated;

create or replace function app.notification_allowed(j public.notification_jobs) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_pkg uuid; v_unit uuid;
begin
  if j.event = 'package_received' and j.ref_id ~ '^[0-9a-f-]{36}:u:[0-9a-f-]{36}$' then
    v_pkg := split_part(j.ref_id, ':', 1)::uuid; v_unit := split_part(j.ref_id, ':', 3)::uuid;
    if (j.payload->>'package_id') is distinct from v_pkg::text then return false; end if;
    if not exists (select 1 from public.tenants where id = j.tenant_id and status = 'active') then return false; end if;
    -- A encomenda tem de estar AGORA na unidade da chave (foi redirecionada para ela).
    if not exists (select 1 from public.packages p where p.tenant_id = j.tenant_id and p.id = v_pkg and p.unit_id = v_unit) then return false; end if;
    if j.channel = 'push' then
      return exists(select 1 from public.unit_memberships um join public.tenant_memberships m
        on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
        where um.tenant_id = j.tenant_id and um.unit_id = v_unit and um.user_id::text = j.recipient and um.status = 'active');
    end if;
    -- Mesma regra da chave original: contato ativo da unidade e, se ligado a uma conta, vínculo de morador ativo.
    return exists(select 1 from public.resident_contacts c where c.tenant_id = j.tenant_id and c.unit_id = v_unit and c.active
      and ((j.channel = 'email' and c.notify_email and c.email = j.recipient)
        or (j.channel = 'whatsapp' and c.notify_whatsapp and c.phone = j.recipient))
      and (c.user_id is null or exists(select 1 from public.unit_memberships um join public.tenant_memberships m
        on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
        where um.tenant_id = c.tenant_id and um.unit_id = c.unit_id and um.user_id = c.user_id and um.status = 'active')));
  end if;
  return app.notification_allowed_before_redirect(j);
end $$;

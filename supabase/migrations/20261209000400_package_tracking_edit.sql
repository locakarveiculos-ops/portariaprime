-- Correção cadastral: não altera estado, QR, notificações nem o snapshot de comprovantes emitidos.
create function public.package_edit_tracking(p_tenant uuid, p_package uuid, p_expected text, p_tracking text)
returns text language plpgsql security definer set search_path = '' as $$
declare previous_code text; new_code text := nullif(btrim(p_tracking), '');
begin
  perform app.require(app.is_admin(p_tenant), 'Somente a administração deste condomínio pode editar o rastreio.');
  if length(new_code) > 80 or new_code ~ '[[:cntrl:]]' then
    raise exception 'Informe um rastreio de até 80 caracteres, sem quebras de linha.' using errcode='22023';
  end if;
  select tracking_code into previous_code from public.packages where tenant_id=p_tenant and id=p_package for update;
  if not found then raise exception 'Encomenda não encontrada.' using errcode='P0002'; end if;
  if previous_code is distinct from p_expected then
    raise exception 'O rastreio mudou. Feche e abra a encomenda novamente antes de editar.' using errcode='P0001';
  end if;
  if previous_code is distinct from new_code then
    begin
      update public.packages set tracking_code=new_code, updated_at=now() where tenant_id=p_tenant and id=p_package;
    exception when unique_violation then
      raise exception 'Outra encomenda em aberto já usa esse rastreio.' using errcode='23505';
    end;
    perform app.audit(p_tenant,'package.tracking_edited','package',p_package::text,jsonb_build_object('before',previous_code,'after',new_code));
  end if;
  return new_code;
end $$;
revoke all on function public.package_edit_tracking(uuid,uuid,text,text) from public,anon;
grant execute on function public.package_edit_tracking(uuid,uuid,text,text) to authenticated;

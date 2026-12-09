-- Recebimento em lote: suspeita de duplicata vai para conferência ANTES de gerar encomenda, QR ou avisos.
-- Mesmo volume fotografado de novo (outro lote, outro porteiro) tem foto diferente; por isso o banco compara
-- rastreio, foto e destinatário na mesma unidade. Nunca bloqueia: o porteiro confirma que é outro volume.
-- Duas fotos diferentes do mesmo volume não têm o mesmo SHA. Conferir no banco, antes de gerar
-- encomenda/QR/avisos, inclusive se a outra foto foi registrada em outro lote ou por outro porteiro.
create function app.batch_register_checked(i public.package_batch_items, p_unit uuid, p_recipient text,
  p_carrier text, p_tracking text, p_loc uuid, p_confirm_candidate uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  candidate public.packages;
  tracking text := nullif(regexp_replace(upper(p_tracking), '[^A-Z0-9]', '', 'g'), '');
  recipient text := app.norm_text(p_recipient);
  evidence jsonb;
begin
  -- Mesmo lock em leitura automática e resolução manual. A consulta seguinte (READ COMMITTED)
  -- vê o primeiro registro confirmado, mesmo com lotes e imagens diferentes.
  perform pg_advisory_xact_lock(hashtextextended(i.tenant_id::text || ':' || p_unit::text, 0));
  select p.* into candidate from public.packages p
    cross join lateral (select nullif(regexp_replace(upper(p.tracking_code), '[^A-Z0-9]', '', 'g'), '') code) tr
   where p.tenant_id = i.tenant_id and p.unit_id = p_unit and p.status in ('RECEBIDA','ARMAZENADA','RETIRADA')
     and p.received_at >= app.now() - interval '30 days'
     and (tr.code = tracking or p.label_sha256 = i.label_sha256
       or (p.received_at >= app.now() - interval '24 hours' and app.norm_text(p.recipient_name) = recipient
         and (tracking is null or tr.code is null
           or (least(length(tr.code),length(tracking)) >= 8 and abs(length(tr.code)-length(tracking)) between 1 and 2
             and (starts_with(tr.code,tracking) or starts_with(tracking,tr.code))))))
   order by (p.label_sha256 = i.label_sha256) desc nulls last, (tr.code = tracking) desc nulls last,
     p.received_at desc, p.id limit 1;
  if found and not (i.status = 'review' and i.reason is not distinct from 'possible_duplicate'
                    and i.ocr->>'duplicateOf' is not distinct from candidate.id::text
                    and p_confirm_candidate is not distinct from candidate.id) then
    evidence := coalesce(i.ocr, '{}'::jsonb) || jsonb_build_object('recipientName', p_recipient,
      'trackingCode', p_tracking, 'carrier', p_carrier, 'duplicateOf', candidate.id,
      'duplicateTracking', candidate.tracking_code, 'duplicateReceivedAt', candidate.received_at);
    update public.package_batch_items set status='review', reason='possible_duplicate', ocr=evidence,
      unit_id=p_unit, locked_until=null, updated_at=now() where id=i.id;
    perform app.batch_finish(i.batch_id);
    return jsonb_build_object('review',true,'reason','possible_duplicate');
  end if;
  return app.batch_register(i, p_unit, p_recipient, p_carrier, p_tracking, p_loc);
end $$;
revoke all on function app.batch_register_checked(public.package_batch_items,uuid,text,text,text,uuid,uuid) from public,anon,authenticated;

create or replace function public.batch_receive(p_item uuid,p_unit uuid,p_recipient text,p_carrier text,p_tracking text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i public.package_batch_items;
begin
  select * into i from public.package_batch_items where id=p_item for update;
  if not found then raise exception 'Item não encontrado.' using errcode='P0002'; end if;
  if i.package_id is not null then return jsonb_build_object('id',i.package_id,'replayed',true); end if;
  -- Worker atrasado não anula uma revisão ou um descarte.
  if i.status <> 'reading' then return jsonb_build_object('review',true,'reason',i.reason); end if;
  perform app.batch_as(i.batch_id);
  return app.batch_register_checked(i,p_unit,p_recipient,p_carrier,p_tracking,null,null);
end $$;

create function public.batch_resolve_checked(p_item uuid,p_unit uuid,p_recipient text,p_storage_location uuid,p_candidate uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i public.package_batch_items; b public.package_batches; r jsonb;
begin
  select * into i from public.package_batch_items where id=p_item for update;
  if not found or not app.is_staff(i.tenant_id) then raise exception 'Item não encontrado.' using errcode='P0002'; end if;
  if i.status='done' then return jsonb_build_object('package_id',i.package_id,'replayed',true); end if;
  if i.status not in ('review','error') then raise exception 'Este item não está em conferência.' using errcode='P0001'; end if;
  select * into b from public.package_batches where id=i.batch_id;
  r := app.batch_register_checked(i,p_unit,p_recipient,coalesce(i.ocr->>'carrier',b.carrier),i.ocr->>'trackingCode',p_storage_location,p_candidate);
  if r ? 'review' then return r; end if;
  perform app.audit(i.tenant_id,'package_batch.item_resolved','package_batch_item',i.id::text,
    jsonb_build_object('package_id',r->>'id','compared_package',p_candidate));
  return jsonb_build_object('package_id',r->>'id','replayed',false);
end $$;
revoke all on function public.batch_resolve_checked(uuid,uuid,text,uuid,uuid) from public,anon;
grant execute on function public.batch_resolve_checked(uuid,uuid,text,uuid,uuid) to authenticated,service_role;

-- Cliente anterior pode levar o item à revisão, mas não pode ignorar uma suspeita.
create or replace function public.batch_resolve_item(p_item uuid,p_unit uuid,p_recipient text,p_storage_location uuid default null) returns jsonb
language sql security definer set search_path='' as $$
  select public.batch_resolve_checked(p_item,p_unit,p_recipient,p_storage_location,null)
$$;
revoke all on function public.batch_resolve_item(uuid,uuid,text,uuid), public.batch_receive(uuid,uuid,text,text,text) from public, anon;
grant execute on function public.batch_resolve_item(uuid,uuid,text,uuid) to authenticated, service_role;
revoke execute on function public.batch_receive(uuid,uuid,text,text,text) from authenticated;
grant execute on function public.batch_receive(uuid,uuid,text,text,text) to service_role;

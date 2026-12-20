-- Sem ativação por migration. Sem novo cadastro, histórico de etiquetas ou imagens.
create or replace function app.ocr_d_enabled(p_tenant uuid, p_batch boolean)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce(p_tenant=app.ocr_pilot_tenant() and p.mode='hybrid' and
    (not p_batch or p.hybrid_batch) and exists(select 1 from app.config where key='ocr_d_tenant' and value=p_tenant::text),false)
  from app.ocr_policy(p_tenant) p
$$;
revoke all on function app.ocr_d_enabled(uuid,boolean) from public,anon,authenticated;

create or replace function app.ocr_d_evidence(p_tenant uuid,p_name text,p_pairs jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if p_pairs is null or jsonb_typeof(p_pairs)<>'array' or jsonb_array_length(p_pairs)>4 or length(p_name)>120
     or exists(select 1 from jsonb_array_elements(p_pairs) h where length(h->>'block')>30 or length(h->>'unit')>30) then
    raise exception 'Dados inválidos na conferência.' using errcode='22023'; end if;
  with addresses as materialized (
    select id,app.norm_block(block) b,app.norm_unit(label) a from public.units where tenant_id=p_tenant and active
  ), people as (
    select um.unit_id, 'user:'||um.user_id::text person, coalesce(c.name,p.full_name) nm
    from public.unit_memberships um join public.tenant_memberships m on m.tenant_id=um.tenant_id and m.user_id=um.user_id
      and m.status='active' and m.role='morador'
    join addresses a on a.id=um.unit_id left join public.profiles p on p.id=um.user_id
    left join lateral (select rc.name from public.resident_contacts rc where rc.tenant_id=um.tenant_id and rc.unit_id=um.unit_id
      and rc.user_id=um.user_id and rc.active order by rc.created_at desc,rc.id limit 1) c on true
    where um.tenant_id=p_tenant and um.status='active'
    union all
    select c.unit_id,'contact:'||c.id::text,c.name from public.resident_contacts c join addresses a on a.id=c.unit_id
      where c.tenant_id=p_tenant and c.active and c.user_id is null
  ), exact as materialized (
    select distinct unit_id,person from people where app.norm_text(nm)=app.norm_text(p_name)
  ), matches as (
    select distinct a.id,a.b,a.a from jsonb_array_elements(p_pairs) h join addresses a
      on a.b=app.norm_block(h->>'block') and a.a=app.norm_unit(h->>'unit')
  )
  select jsonb_build_object('enabled',true,'nameUnits',(select count(distinct unit_id) from exact),
    'destinations', (select count(*) from matches),
    'unit', (select case when count(*)=1 then min(id::text) end from matches),
    'peopleHere',(select count(distinct person) from exact e join matches m on e.unit_id=m.id),
    'paired',exists(select 1 from matches m join addresses alt on app.norm_unit_nz(alt.a)=app.norm_unit_nz(m.a)
       and regexp_replace(alt.b,'^0+','')=case when regexp_replace(m.b,'^0+','') like '15%' then substr(regexp_replace(m.b,'^0+',''),2)
        else '1'||regexp_replace(m.b,'^0+','') end where m.b~'^0*1?5[A-Z]?$')) into result;
  return result;
end $$;
revoke all on function app.ocr_d_evidence(uuid,text,jsonb) from public,anon,authenticated,service_role;

-- A API já autenticou a pessoa e debitou a operação via consume_ocr_op ou batch_consume_ocr_op.
create or replace function public.ocr_d_check(p_tenant uuid,p_op text,p_name text,p_pairs jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare batch boolean := p_op like 'item:%';
begin
  if not app.ocr_d_enabled(p_tenant,batch) then return jsonb_build_object('enabled',false); end if;
  perform app.require(exists(select 1 from public.ocr_operations where tenant_id=p_tenant and op_id=p_op
    and consumed and mode='hybrid' and flow=case when batch then 'batch' else 'single' end));
  if batch then
    perform app.require(exists(select 1 from public.package_batch_items i where i.tenant_id=p_tenant
      and p_op='item:'||i.id::text and i.status='reading' and i.ocr_mode='hybrid'));
  end if;
  return app.ocr_d_evidence(p_tenant,p_name,p_pairs);
end $$;
revoke all on function public.ocr_d_check(uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.ocr_d_check(uuid,text,text,jsonb) to service_role;

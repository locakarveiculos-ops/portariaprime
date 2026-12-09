-- Adiciona Asaas mantendo InfinitePay intacto. Um pedido aberto usa um único provedor.
alter table public.billing_orders
  add column payment_provider text check (payment_provider in ('infinitepay', 'asaas')),
  add column asaas_checkout_id text unique;

alter table public.payments
  add column payment_provider text not null default 'infinitepay' check (payment_provider in ('infinitepay', 'asaas')),
  drop constraint payments_verified_via_check,
  add constraint payments_verified_via_check check (verified_via in ('payment_check', 'asaas_payment'));

create or replace function public.claim_checkout_provider(p_order uuid, p_attempt uuid, p_provider text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.billing_orders; r jsonb;
begin
  if p_provider not in ('infinitepay', 'asaas') then raise exception 'Provedor inválido.' using errcode = '22023'; end if;
  select * into o from public.billing_orders where id = p_order for update;
  if not found or o.status not in ('pending', 'link_failed') then
    return jsonb_build_object('claimed', false, 'reason', 'not_open');
  end if;
  if o.link_state = 'ready' and o.checkout_url is not null then
    return jsonb_build_object('claimed', false, 'reason', 'ready', 'checkout_url', o.checkout_url,
      'provider', coalesce(o.payment_provider, 'infinitepay'));
  end if;
  if o.payment_provider is not null and o.payment_provider <> p_provider and o.link_state in ('creating', 'ambiguous') then
    return jsonb_build_object('claimed', false, 'reason', 'provider_locked', 'provider', o.payment_provider);
  end if;
  r := public.claim_checkout_link(p_order, p_attempt);
  if (r ->> 'claimed')::boolean then
    update public.billing_orders set payment_provider = p_provider where id = p_order;
  end if;
  return r || jsonb_build_object('provider', coalesce(o.payment_provider, p_provider));
end $$;

create or replace function public.finish_checkout_provider(
  p_order uuid, p_attempt uuid, p_url text, p_state text, p_asaas_checkout text default null
) returns boolean language plpgsql security definer set search_path = '' as $$
declare ok boolean;
begin
  ok := public.finish_checkout_link(p_order, p_attempt, p_url, p_state);
  if ok then
    if p_state = 'ready' and p_asaas_checkout is not null then
      update public.billing_orders set asaas_checkout_id = p_asaas_checkout where id = p_order;
    elsif p_state = 'failed' then
      update public.billing_orders set payment_provider = null where id = p_order and checkout_url is null;
    end if;
  end if;
  return ok;
end $$;

create or replace function public.order_for_reconcile(p_order uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('order_nsu', o.order_nsu, 'transaction_nsu', o.transaction_nsu, 'slug', o.provider_slug,
    'status', o.status, 'tenant_id', o.tenant_id, 'provider', coalesce(o.payment_provider, 'infinitepay'))
  from public.billing_orders o where o.id = p_order
$$;

-- O núcleo existente já confere o valor e atualiza assinatura/pagamento em uma transação.
-- Só os dois wrappers podem chamá-lo, depois de verificar o provedor do pedido.
alter function public.apply_verified_payment(text,text,text,int,int,int,text,text) rename to apply_verified_payment_core;
revoke all on function public.apply_verified_payment_core(text,text,text,int,int,int,text,text) from public,anon,authenticated,service_role;
create function public.apply_verified_payment(
  p_order_nsu text, p_transaction_nsu text, p_slug text, p_amount int, p_paid_amount int,
  p_installments int, p_capture_method text, p_receipt_url text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare provider text;
begin
  select payment_provider into provider from public.billing_orders where order_nsu=p_order_nsu for update;
  if provider='asaas' or p_transaction_nsu like 'asaas:%' then
    return jsonb_build_object('result','review','reason','provider_mismatch');
  end if;
  return public.apply_verified_payment_core(p_order_nsu,p_transaction_nsu,p_slug,p_amount,p_paid_amount,p_installments,p_capture_method,p_receipt_url);
end $$;
revoke all on function public.apply_verified_payment(text,text,text,int,int,int,text,text) from public,anon,authenticated;
grant execute on function public.apply_verified_payment(text,text,text,int,int,int,text,text) to service_role;

create or replace function public.apply_verified_asaas_payment(
  p_checkout_id text, p_order_nsu text, p_payment_id text, p_amount_cents int, p_billing_type text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.billing_orders; v_tx text; r jsonb;
begin
  if coalesce(p_payment_id, '') !~ '^pay_[A-Za-z0-9_-]{1,90}$' then raise exception 'Cobrança Asaas inválida.' using errcode = '22023'; end if;
  v_tx := 'asaas:' || p_payment_id;
  if exists (select 1 from public.payments where transaction_nsu = v_tx) then
    return jsonb_build_object('result', 'duplicate_ignored');
  end if;
  if nullif(p_checkout_id, '') is not null then
    select * into o from public.billing_orders where asaas_checkout_id = p_checkout_id for update;
  end if;
  if not found and nullif(p_order_nsu, '') is not null then
    select * into o from public.billing_orders where order_nsu = p_order_nsu for update;
  end if;
  if not found then
    insert into public.billing_incidents (kind, detail) values ('unknown_order',
      jsonb_build_object('provider', 'asaas', 'checkout_id', p_checkout_id, 'order_nsu', p_order_nsu, 'payment_id', p_payment_id));
    return jsonb_build_object('result', 'review', 'reason', 'unknown_order');
  end if;
  if o.payment_provider is distinct from 'asaas' or o.asaas_checkout_id is null or o.asaas_checkout_id is distinct from p_checkout_id
     or (nullif(p_order_nsu,'') is not null and o.order_nsu is distinct from p_order_nsu) then
    update public.billing_orders set status = 'review', review_reason = 'Pagamento Asaas sem vínculo íntegro com o checkout', updated_at = now()
      where id = o.id and status in ('pending', 'link_failed');
    insert into public.billing_incidents (tenant_id, order_id, kind, detail) values (o.tenant_id, o.id, 'provider_mismatch',
      jsonb_build_object('expected_provider', o.payment_provider, 'expected_checkout', o.asaas_checkout_id, 'checkout_id', p_checkout_id, 'payment_id', p_payment_id));
    return jsonb_build_object('result', 'review', 'reason', 'provider_mismatch');
  end if;
  r := public.apply_verified_payment_core(o.order_nsu, v_tx, 'asaas:' || p_checkout_id,
    p_amount_cents, p_amount_cents, 1, lower(coalesce(p_billing_type, 'pix')), null);
  if r ->> 'result' = 'activated' then
    update public.payments set payment_provider = 'asaas', verified_via = 'asaas_payment' where transaction_nsu = v_tx;
  end if;
  return r;
end $$;

revoke all on function public.claim_checkout_provider(uuid, uuid, text),
  public.finish_checkout_provider(uuid, uuid, text, text, text),
  public.apply_verified_asaas_payment(text, text, text, int, text) from public, anon, authenticated;
grant execute on function public.claim_checkout_provider(uuid, uuid, text),
  public.finish_checkout_provider(uuid, uuid, text, text, text),
  public.apply_verified_asaas_payment(text, text, text, int, text) to service_role;

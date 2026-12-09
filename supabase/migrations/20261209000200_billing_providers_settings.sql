-- Meios de pagamento da assinatura controlados pela administração global (não por variável de ambiente).
-- Padrão: só Asaas recebe; InfinitePay desligada para checkouts NOVOS. Pedidos já pagos/abertos não mudam.
-- Ligar/desligar exige papel com 'billing_providers_manage' (owner, finance), MFA quando cadastrado e motivo.
create table public.billing_provider_settings (
  provider text primary key check (provider in ('asaas', 'infinitepay')),
  enabled boolean not null,
  is_default boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create unique index billing_provider_settings_one_default on public.billing_provider_settings (is_default) where is_default;
alter table public.billing_provider_settings enable row level security;
revoke all on public.billing_provider_settings from public, anon, authenticated;
insert into public.billing_provider_settings (provider, enabled, is_default) values ('asaas', true, true), ('infinitepay', false, false);

-- Leitura para o servidor (checkout) e para a tela do síndico: só nomes e padrão, nada sensível.
create function public.billing_provider_config() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'enabled', coalesce((select jsonb_agg(provider order by provider) from public.billing_provider_settings where enabled), '[]'::jsonb),
    'default', (select provider from public.billing_provider_settings where is_default and enabled))
$$;
revoke all on function public.billing_provider_config() from public, anon;
grant execute on function public.billing_provider_config() to authenticated, service_role;

-- Administração global: ligar/desligar e escolher o padrão. Sempre sobra pelo menos um meio ligado.
create function public.platform_set_billing_provider(p_provider text, p_enabled boolean, p_default boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare before jsonb; after jsonb;
begin
  perform app.platform_require('billing_providers_manage');
  if p_provider not in ('asaas', 'infinitepay') then raise exception 'Meio de pagamento inválido.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then raise exception 'Informe o motivo (mínimo 10 caracteres).' using errcode = '22023'; end if;
  if p_default and not p_enabled then raise exception 'Um meio desligado não pode ser o padrão.' using errcode = '22023'; end if;
  if p_provider is null or p_enabled is null or p_default is null then raise exception 'Configuração incompleta.' using errcode='22023'; end if;
  perform 1 from public.billing_provider_settings order by provider for update;
  before := public.billing_provider_config();
  -- Desmarca o padrão anterior ANTES de marcar o novo (índice de padrão único).
  if p_default then
    update public.billing_provider_settings set is_default = false where provider <> p_provider and is_default;
  end if;
  update public.billing_provider_settings set enabled = p_enabled,
    is_default = case when p_default then true when not p_enabled then false else is_default end,
    updated_at = now(), updated_by = auth.uid() where provider = p_provider;
  if not exists (select 1 from public.billing_provider_settings where enabled) then
    raise exception 'Pelo menos um meio de pagamento precisa ficar ligado.' using errcode = 'P0001';
  end if;
  -- Sem padrão válido (o padrão foi desligado): o primeiro ligado assume, Asaas antes.
  if not exists (select 1 from public.billing_provider_settings where is_default and enabled) then
    update public.billing_provider_settings set is_default = false where is_default;
    update public.billing_provider_settings set is_default = true
     where provider = (select provider from public.billing_provider_settings where enabled order by provider = 'asaas' desc limit 1);
  end if;
  after := public.billing_provider_config();
  perform app.audit(null, 'platform.billing_provider', 'billing_provider', p_provider,
    jsonb_build_object('reason', btrim(p_reason), 'before', before, 'after', after));
  return after;
end $$;
revoke all on function public.platform_set_billing_provider(text, boolean, boolean, text) from public, anon;
grant execute on function public.platform_set_billing_provider(text, boolean, boolean, text) to authenticated, service_role;

-- Nova capacidade: owner e finance gerenciam; auditor só vê (leitura pela mesma config).
do $$ declare src text; begin
  src := pg_get_functiondef('public.platform_context()'::regprocedure);
  if position('billing_providers_manage' in src) = 0 then
    src := replace(src, $x$'modules_manage','devices','devices_release']$x$, $x$'modules_manage','devices','devices_release','billing_providers_manage']$x$);
    src := replace(src, $x$'costs','costs_manage','legal','organizations']$x$, $x$'costs','costs_manage','legal','organizations','billing_providers_manage']$x$);
    if (length(src) - length(replace(src, 'billing_providers_manage', ''))) / length('billing_providers_manage') <> 2 then
      raise exception 'platform_context mudou: revise a migração';
    end if;
    execute src;
  end if;
end $$;

-- Link já emitido continua conciliável no provedor original. Não criar segunda cobrança para o mesmo pedido.
create or replace function public.claim_checkout_provider(p_order uuid, p_attempt uuid, p_provider text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.billing_orders; r jsonb; current_provider text;
begin
  if p_provider not in ('infinitepay', 'asaas') then raise exception 'Provedor inválido.' using errcode = '22023'; end if;
  perform 1 from public.billing_provider_settings where provider=p_provider and enabled for share;
  if not found then return jsonb_build_object('claimed',false,'reason','provider_disabled'); end if;
  select * into o from public.billing_orders where id = p_order for update;
  if not found or o.status not in ('pending', 'link_failed') then
    return jsonb_build_object('claimed', false, 'reason', 'not_open');
  end if;
  current_provider := coalesce(o.payment_provider, 'infinitepay');
  if o.link_state = 'ready' and o.checkout_url is not null then
    if not exists(select 1 from public.billing_provider_settings where provider=current_provider and enabled) then
      return jsonb_build_object('claimed',false,'reason','provider_locked');
    end if;
    return jsonb_build_object('claimed',false,'reason','ready','checkout_url',o.checkout_url,'provider',current_provider);
  elsif o.payment_provider is not null and o.payment_provider <> p_provider and o.link_state in ('creating', 'ambiguous') then
    return jsonb_build_object('claimed', false, 'reason', 'provider_locked', 'provider', o.payment_provider);
  end if;
  r := public.claim_checkout_link(p_order, p_attempt);
  if (r ->> 'claimed')::boolean then
    update public.billing_orders set payment_provider = p_provider where id = p_order;
  end if;
  return r || jsonb_build_object('provider', p_provider);
end $$;
revoke all on function public.claim_checkout_provider(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_checkout_provider(uuid, uuid, text) to service_role;

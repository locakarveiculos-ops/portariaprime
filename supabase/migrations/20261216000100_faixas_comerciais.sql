-- Tabela comercial por faixa de unidades (PLANO 100 … PLANO 1000), serviços adicionais e reenquadramento.
-- Regra de ouro: nada retroativo. Assinaturas, preços negociados, contratos e pedidos existentes não mudam.
-- Planos antigos continuam publicados (o pagamento de quem já assina segue funcionando), mas saem da venda
-- (sellable = false). Migration aditiva; funções existentes recebem só trechos pontuais com guarda de unicidade.

-- 1. Venda nova x catálogo publicado ---------------------------------------------------------------
alter table public.plans add column if not exists sellable boolean not null default true;

-- Venda nova só de plano vendável. Flag de teste (igual a test_clock, nunca criada em produção) mantém
-- os cenários antigos da suíte, que provisionam condomínios nos planos legados.
create or replace function app.plan_sellable(p_plan uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.sellable from public.plans p where p.id = p_plan), false)
      or exists (select 1 from app.config where key = 'test_legacy_plans' and value = 'on')
$$;
revoke all on function app.plan_sellable(uuid) from public, anon, authenticated;

-- 2. Faixas ---------------------------------------------------------------------------------------
insert into public.plans (code, name, description, sort_order, is_custom, published, sellable)
select 'plano_' || n, 'PLANO ' || n,
       'De ' || case when n = 100 then 1 else n - 99 end || ' a ' || n || ' unidades. Sistema completo.',
       100 + n / 100, false, true, true
from generate_series(100, 1000, 100) n
on conflict (code) do nothing;

with t(n, m) as (values (100, 14990), (200, 19990), (300, 24990), (400, 29990), (500, 34990),
                        (600, 39990), (700, 44990), (800, 49990), (900, 54990), (1000, 59990)),
     p as (select pl.id, t.m from t join public.plans pl on pl.code = 'plano_' || t.n)
insert into public.plan_prices (plan_id, cycle, amount_cents, currency, version, active)
select p.id, c.cycle,
       case c.cycle when 'monthly' then p.m
                    when 'quarterly' then (floor(p.m * 3 * 0.95 / 100) * 100)::int
                    else (floor(p.m * 12 * 0.85 / 100) * 100)::int end,
       'BRL', 1, true
from p cross join (values ('monthly'), ('quarterly'), ('yearly')) c(cycle)
where not exists (select 1 from public.plan_prices x where x.plan_id = p.id and x.cycle = c.cycle);

-- Franquias proporcionais: OCR e WhatsApp = 10 × unidades da faixa; 1 portaria a cada 200 unidades (mínimo 1).
insert into public.plan_entitlements (plan_id, max_units, max_concierges, ocr_monthly, whatsapp_monthly, storage_mb,
  feature_ocr, feature_whatsapp, feature_totem, feature_reports_plus)
select pl.id, n, greatest(1, n / 200), n * 10, n * 10, greatest(5120, n * 25), true, true, true, true
from generate_series(100, 1000, 100) n join public.plans pl on pl.code = 'plano_' || n
on conflict (plan_id) do nothing;

update public.plans set sellable = false where code in ('essencial', 'profissional', 'prime') and sellable;

-- 3. Venda nova exige plano vendável (exceto manter o plano atual da própria assinatura) --------------
do $$
declare f regprocedure; n text; r text; d text; c int;
begin
  for f, n, r in select x.f::regprocedure, x.n, x.r from (values
    ('public.provision_tenant(uuid,text,text,text,text,text,text,text)',
     'where code = p_plan_code and published and not is_custom;',
     'where code = p_plan_code and published and not is_custom and app.plan_sellable(id);'),
    ('app.contract_terms(uuid,text,text,text)',
     'where code = p_plan_code and published and not is_custom;',
     'where code = p_plan_code and published and not is_custom and (app.plan_sellable(id) or id is not distinct from s.plan_id);'),
    ('app.contract_terms(uuid,text,text,text)',
     '''price_kept'', v_kept, ''limits''',
     '''price_kept'', v_kept, ''addons'', app.tenant_addon_terms(p_tenant), ''limits'''),
    ('app.contract_terms(uuid,text,text,text)',
     '''source'', ''proposal'', ''proposal_token_sha256''',
     '''source'', ''proposal'', ''addons'', app.tenant_addon_terms(p_tenant), ''proposal_token_sha256'''),
    ('public.change_plan(uuid,text,text)',
     'where code = p_plan_code and published and not is_custom;',
     'where code = p_plan_code and published and not is_custom and (app.plan_sellable(id) or id is not distinct from s.plan_id);'),
    ('public.platform_change_plan(uuid,text,text,text,uuid)',
     'where code=p_plan_code and published and not is_custom for share;',
     'where code=p_plan_code and published and not is_custom and (app.plan_sellable(id) or id is not distinct from s.plan_id) for share;'),
    ('public.onboarding_save(integer,jsonb)',
     'array[''name'', ''slug'', ''document'', ''phone'', ''timezone'', ''plan'', ''cycle'']',
     'array[''name'', ''slug'', ''document'', ''phone'', ''timezone'', ''plan'', ''cycle'', ''units'', ''addons'']'),
    ('app.notification_allowed_before_redirect(public.notification_jobs)',
     'if j.event in (''trial_reminder'',''billing_order'',''billing_paid'') then',
     'if j.event in (''trial_reminder'',''billing_order'',''billing_paid'',''plan_reclassified'',''addon_paid'') then')
  ) x(f, n, r) loop
    d := pg_get_functiondef(f);
    if position(r in d) > 0 then continue; end if;
    c := (length(d) - length(replace(d, n, ''))) / length(n);
    if c <> 1 then raise exception 'Trecho esperado não encontrado uma única vez em % (%): %', f, c, n; end if;
    execute replace(d, n, r);
  end loop;
end $$;

-- 4. Serviços adicionais -----------------------------------------------------------------------------
create table if not exists public.addon_services (
  code text primary key check (code ~ '^[a-z0-9_]{3,40}$'),
  name text not null check (length(name) between 3 and 80),
  description text check (description is null or length(description) <= 300),
  pricing text not null check (pricing in ('fixed', 'quote')),
  amount_cents int check (amount_cents is null or amount_cents > 0),
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint addon_services_price_ck check ((pricing = 'fixed') = (amount_cents is not null))
);
alter table public.addon_services enable row level security;
drop policy if exists addon_services_select on public.addon_services;
create policy addon_services_select on public.addon_services for select using (active or app.is_platform_admin());
revoke all on public.addon_services from public, anon, authenticated;
grant select on public.addon_services to anon, authenticated;
grant select, insert, update on public.addon_services to service_role;

insert into public.addon_services (code, name, description, pricing, amount_cents, sort_order) values
  ('implantacao_inicial', 'Implantação inicial', 'Configuração assistida do condomínio: unidades, moradores, equipe e portaria. Pagamento único.', 'fixed', 25000, 1),
  ('treinamento_presencial', 'Treinamento presencial', 'Treinamento da equipe da portaria e da administração no condomínio. Pagamento único.', 'fixed', 25000, 2),
  ('personalizacao_sistema', 'Personalização do sistema', 'Ajustes específicos de fluxo, campos ou identidade além do padrão.', 'quote', null, 3),
  ('integracoes_externas', 'Integrações externas', 'Integração com sistemas de terceiros (controle de acesso, ERP, administradora).', 'quote', null, 4),
  ('migracao_dados', 'Migração de dados', 'Importação assistida de dados de outro sistema ou de planilhas fora do padrão.', 'quote', null, 5)
on conflict (code) do nothing;

create table if not exists public.addon_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  order_nsu text not null unique,
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 10),
  amount_cents int not null check (amount_cents > 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'canceled', 'review')),
  payment_provider text check (payment_provider = 'asaas'),
  link_state text not null default 'none' check (link_state in ('none', 'creating', 'ready', 'failed', 'ambiguous')),
  link_attempt_id uuid,
  link_attempt_at timestamptz,
  checkout_url text,
  asaas_checkout_id text unique,
  payment_id text unique,
  paid_amount_cents int,
  billing_type text,
  paid_at timestamptz,
  review_reason text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists addon_orders_open_uq on public.addon_orders (tenant_id) where status = 'pending';
create index if not exists addon_orders_tenant_idx on public.addon_orders (tenant_id, created_at desc);
alter table public.addon_orders enable row level security;
drop policy if exists addon_orders_select on public.addon_orders;
create policy addon_orders_select on public.addon_orders for select using (app.has_perm(tenant_id, 'billing') or app.is_platform_admin());
revoke all on public.addon_orders from public, anon, authenticated;
grant select on public.addon_orders to authenticated;
grant select, insert, update on public.addon_orders to service_role;

create table if not exists public.addon_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  codes text[] not null check (cardinality(codes) between 1 and 10),
  note text check (note is null or length(note) <= 500),
  status text not null default 'novo' check (status in ('novo', 'em_atendimento', 'resolvido')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.addon_requests enable row level security;
drop policy if exists addon_requests_select on public.addon_requests;
create policy addon_requests_select on public.addon_requests for select using (app.has_perm(tenant_id, 'billing') or app.is_platform_admin());
revoke all on public.addon_requests from public, anon, authenticated;
grant select on public.addon_requests to authenticated;
grant select, insert, update on public.addon_requests to service_role;

-- Situação dos adicionais de valor fixo para o contrato (evidência imutável no aceite).
create or replace function app.tenant_addon_terms(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'amount_cents', a.amount_cents,
    'status', case
      when exists (select 1 from public.addon_orders o cross join lateral jsonb_array_elements(o.items) i
                   where o.tenant_id = p_tenant and o.status = 'paid' and i ->> 'code' = a.code) then 'contratado'
      when exists (select 1 from public.addon_orders o cross join lateral jsonb_array_elements(o.items) i
                   where o.tenant_id = p_tenant and o.status = 'pending' and i ->> 'code' = a.code) then 'pedido_pendente'
      else 'nao_contratado' end) order by a.sort_order, a.code), '[]'::jsonb)
  from public.addon_services a where a.pricing = 'fixed' and a.active
$$;
revoke all on function app.tenant_addon_terms(uuid) from public, anon, authenticated;

-- Pedido avulso imediato (independe da mensalidade e do mês grátis). Valor sempre do catálogo.
create or replace function public.addon_order_prepare(p_tenant uuid, p_codes text[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_codes text[]; v_items jsonb; v_amount int; v_n int; v_names text; o public.addon_orders; v_slug text;
begin
  perform app.require(app.has_perm(p_tenant, 'billing'), 'Somente quem gerencia o faturamento pode contratar serviços adicionais.');
  select array_agg(distinct c order by c) into v_codes from unnest(coalesce(p_codes, '{}'::text[])) c where c is not null;
  if coalesce(cardinality(v_codes), 0) = 0 or cardinality(v_codes) > 10 then
    raise exception 'Escolha ao menos um serviço adicional.' using errcode = '22023';
  end if;
  select jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'amount_cents', a.amount_cents) order by a.sort_order, a.code),
         sum(a.amount_cents)::int, count(*), string_agg(a.name, ', ' order by a.sort_order, a.code)
    into v_items, v_amount, v_n, v_names
  from public.addon_services a where a.code = any (v_codes) and a.active and a.pricing = 'fixed';
  if v_n is distinct from cardinality(v_codes) then
    raise exception 'Serviço adicional indisponível para pagamento imediato. Serviços sob orçamento são solicitados à equipe comercial.' using errcode = '22023';
  end if;
  perform 1 from public.tenants where id = p_tenant for update;
  if exists (select 1 from public.addon_orders x cross join lateral jsonb_array_elements(x.items) i
             where x.tenant_id = p_tenant and x.status in ('paid', 'review') and i ->> 'code' = any (v_codes)) then
    raise exception 'Este serviço adicional já foi contratado (ou está em conferência) para o condomínio.' using errcode = 'P0001';
  end if;
  select slug into v_slug from public.tenants where id = p_tenant;
  select * into o from public.addon_orders where tenant_id = p_tenant and status = 'pending' for update;
  if found then
    if o.items = v_items and o.amount_cents = v_amount then
      return jsonb_build_object('order_id', o.id, 'order_nsu', o.order_nsu, 'amount_cents', o.amount_cents, 'items', o.items,
        'description', 'Serviços adicionais: ' || v_names, 'slug', v_slug, 'reused', true);
    end if;
    if o.link_state in ('creating', 'ambiguous') or o.checkout_url is not null then
      raise exception 'Já existe um pedido de serviços adicionais com link de pagamento gerado. Pague-o ou cancele-o antes de escolher outros serviços.' using errcode = 'P0001';
    end if;
    update public.addon_orders set status = 'canceled', updated_at = now() where id = o.id;
  end if;
  insert into public.addon_orders (tenant_id, order_nsu, items, amount_cents, created_by)
  values (p_tenant, 'ad-' || replace(gen_random_uuid()::text, '-', ''), v_items, v_amount, auth.uid()) returning * into o;
  perform app.audit(p_tenant, 'billing.addon_order_created', 'addon_order', o.id::text, jsonb_build_object('items', v_items, 'amount_cents', v_amount));
  return jsonb_build_object('order_id', o.id, 'order_nsu', o.order_nsu, 'amount_cents', o.amount_cents, 'items', o.items,
    'description', 'Serviços adicionais: ' || v_names, 'slug', v_slug, 'reused', false);
end $$;

create or replace function public.addon_order_cancel(p_order uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.addon_orders;
begin
  select * into o from public.addon_orders where id = p_order for update;
  perform app.require(found and app.has_perm(o.tenant_id, 'billing'));
  if o.status <> 'pending' then raise exception 'Este pedido não está mais aberto.' using errcode = 'P0001'; end if;
  if o.link_state in ('creating', 'ambiguous') then
    raise exception 'O link de pagamento está sendo conferido. Tente novamente em alguns minutos ou fale com o suporte.' using errcode = 'P0001';
  end if;
  update public.addon_orders set status = 'canceled', updated_at = now() where id = o.id;
  perform app.audit(o.tenant_id, 'billing.addon_order_canceled', 'addon_order', o.id::text, jsonb_build_object('had_link', o.checkout_url is not null));
  return jsonb_build_object('ok', true);
end $$;

-- Reserva do link (servidor): mesmo protocolo de billing_orders (creating → ready | failed | ambiguous).
create or replace function public.addon_checkout_claim(p_order uuid, p_attempt uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.addon_orders;
begin
  select * into o from public.addon_orders where id = p_order for update;
  if not found or o.status <> 'pending' then return jsonb_build_object('claimed', false, 'reason', 'not_open'); end if;
  if o.link_state = 'ready' and o.checkout_url is not null then
    return jsonb_build_object('claimed', false, 'reason', 'ready', 'checkout_url', o.checkout_url);
  end if;
  if o.link_state = 'ambiguous' then return jsonb_build_object('claimed', false, 'reason', 'ambiguous'); end if;
  if o.link_state = 'creating' and o.link_attempt_at > now() - interval '2 minutes' then
    return jsonb_build_object('claimed', false, 'reason', 'in_progress');
  end if;
  if o.link_state = 'creating' then
    update public.addon_orders set link_state = 'ambiguous', updated_at = now() where id = o.id;
    return jsonb_build_object('claimed', false, 'reason', 'ambiguous');
  end if;
  update public.addon_orders set link_state = 'creating', link_attempt_id = p_attempt, link_attempt_at = now(),
    payment_provider = 'asaas', updated_at = now() where id = o.id;
  return jsonb_build_object('claimed', true);
end $$;

create or replace function public.addon_checkout_finish(p_order uuid, p_attempt uuid, p_state text, p_url text, p_asaas_checkout text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_state not in ('ready', 'failed', 'ambiguous') then raise exception 'Estado inválido.' using errcode = '22023'; end if;
  update public.addon_orders set link_state = p_state,
    checkout_url = case when p_state = 'ready' then p_url end,
    asaas_checkout_id = case when p_state = 'ready' then p_asaas_checkout end,
    updated_at = now()
  where id = p_order and link_attempt_id = p_attempt and link_state = 'creating';
  return found;
end $$;

-- Pagamento conferido no Asaas pelo servidor. Nunca toca assinatura, período nem mensalidade.
create or replace function public.apply_verified_addon_payment(p_checkout_id text, p_order_nsu text, p_payment_id text,
  p_amount_cents integer, p_billing_type text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.addon_orders;
begin
  if coalesce(p_payment_id, '') !~ '^pay_[A-Za-z0-9_-]{1,90}$' then raise exception 'Cobrança Asaas inválida.' using errcode = '22023'; end if;
  if exists (select 1 from public.addon_orders where payment_id = p_payment_id) then
    return jsonb_build_object('result', 'duplicate_ignored');
  end if;
  if nullif(p_checkout_id, '') is not null then
    select * into o from public.addon_orders where asaas_checkout_id = p_checkout_id for update;
  end if;
  if not found and nullif(p_order_nsu, '') is not null then
    select * into o from public.addon_orders where order_nsu = p_order_nsu for update;
  end if;
  if not found then
    insert into public.billing_incidents (kind, detail) values ('unknown_order',
      jsonb_build_object('provider', 'asaas', 'addon', true, 'checkout_id', p_checkout_id, 'order_nsu', p_order_nsu, 'payment_id', p_payment_id));
    return jsonb_build_object('result', 'review', 'reason', 'unknown_order');
  end if;
  if o.asaas_checkout_id is null or o.asaas_checkout_id is distinct from p_checkout_id
     or (nullif(p_order_nsu, '') is not null and o.order_nsu is distinct from p_order_nsu) then
    update public.addon_orders set status = 'review', review_reason = 'Pagamento sem vínculo íntegro com o checkout', updated_at = now()
      where id = o.id and status = 'pending';
    insert into public.billing_incidents (tenant_id, kind, detail) values (o.tenant_id, 'provider_mismatch',
      jsonb_build_object('addon_order_id', o.id, 'checkout_id', p_checkout_id, 'payment_id', p_payment_id));
    return jsonb_build_object('result', 'review', 'reason', 'provider_mismatch');
  end if;
  if o.status <> 'pending' or p_amount_cents is distinct from o.amount_cents then
    update public.addon_orders set status = 'review',
      review_reason = case when o.status = 'pending' then 'Valor divergente do pedido' else 'Pagamento de pedido ' || o.status end,
      updated_at = now() where id = o.id and status in ('pending', 'canceled');
    insert into public.billing_incidents (tenant_id, kind, detail) values (o.tenant_id,
      case when o.status = 'pending' then 'amount_mismatch' when o.status = 'canceled' then 'paid_canceled_order' else 'second_payment_same_order' end,
      jsonb_build_object('addon_order_id', o.id, 'expected', o.amount_cents, 'amount', p_amount_cents, 'payment_id', p_payment_id));
    return jsonb_build_object('result', 'review', 'reason', case when o.status = 'pending' then 'amount_mismatch' else 'order_not_payable' end);
  end if;
  update public.addon_orders set status = 'paid', payment_id = p_payment_id, paid_amount_cents = p_amount_cents,
    billing_type = lower(coalesce(p_billing_type, 'pix')), paid_at = app.now(), updated_at = now() where id = o.id;
  perform app.audit(o.tenant_id, 'billing.addon_paid', 'addon_order', o.id::text, jsonb_build_object('amount_cents', o.amount_cents, 'items', o.items));
  perform app.enqueue_billing_email(o.tenant_id, 'addon_paid', o.id::text, jsonb_build_object('amount_cents', o.amount_cents,
    'items', (select string_agg(i ->> 'name', ', ') from jsonb_array_elements(o.items) i)));
  return jsonb_build_object('result', 'paid', 'tenant_id', o.tenant_id);
end $$;

-- Interesse em serviço sob orçamento: registro + pedido de contato visível para a equipe comercial.
create or replace function public.addon_interest_register(p_tenant uuid, p_codes text[], p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_codes text[]; v_n int; v_names text; r public.addon_requests; t public.tenants;
begin
  perform app.require(app.has_perm(p_tenant, 'billing'), 'Somente quem gerencia o faturamento pode solicitar orçamento.');
  select array_agg(distinct c order by c) into v_codes from unnest(coalesce(p_codes, '{}'::text[])) c where c is not null;
  if coalesce(cardinality(v_codes), 0) = 0 or cardinality(v_codes) > 10 then
    raise exception 'Escolha ao menos um serviço.' using errcode = '22023';
  end if;
  select count(*), string_agg(a.name, ', ' order by a.sort_order) into v_n, v_names
  from public.addon_services a where a.code = any (v_codes) and a.active and a.pricing = 'quote';
  if v_n <> cardinality(v_codes) then raise exception 'Serviço indisponível para orçamento.' using errcode = '22023'; end if;
  select * into r from public.addon_requests where tenant_id = p_tenant and status = 'novo' and codes = v_codes
    and created_at > now() - interval '1 day';
  if found then return jsonb_build_object('id', r.id, 'replayed', true); end if;
  select * into t from public.tenants where id = p_tenant;
  insert into public.addon_requests (tenant_id, codes, note, created_by)
  values (p_tenant, v_codes, nullif(left(btrim(coalesce(p_note, '')), 500), ''), auth.uid()) returning * into r;
  insert into public.contact_requests (name, email, phone, message, source)
  values (left(t.name, 120), coalesce(app.current_email(), t.contact_email), left(t.contact_phone, 30),
    left('Orçamento de serviços adicionais (' || t.slug || '): ' || v_names || coalesce('. Observação: ' || r.note, '') || '.', 2000),
    'adicionais:orcamento');
  perform app.audit(p_tenant, 'billing.addon_quote_requested', 'addon_request', r.id::text, jsonb_build_object('codes', v_codes));
  return jsonb_build_object('id', r.id, 'replayed', false);
end $$;

revoke all on function public.addon_order_prepare(uuid, text[]), public.addon_order_cancel(uuid),
  public.addon_interest_register(uuid, text[], text), public.addon_checkout_claim(uuid, uuid),
  public.addon_checkout_finish(uuid, uuid, text, text, text),
  public.apply_verified_addon_payment(text, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.addon_order_prepare(uuid, text[]), public.addon_order_cancel(uuid),
  public.addon_interest_register(uuid, text[], text) to authenticated, service_role;
grant execute on function public.addon_checkout_claim(uuid, uuid), public.addon_checkout_finish(uuid, uuid, text, text, text),
  public.apply_verified_addon_payment(text, text, text, integer, text) to service_role;

-- 5. Reenquadramento por faixa --------------------------------------------------------------------
create or replace function app.tier_plan(p_plan uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.plans where id = p_plan and code ~ '^plano_[0-9]+$' and not is_custom)
$$;

-- Menor faixa vendável que comporta as unidades; nula acima da maior faixa (sob orçamento).
create or replace function app.tier_target(p_units int) returns uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.plans p join public.plan_entitlements e on e.plan_id = p.id
  where p.code ~ '^plano_[0-9]+$' and p.published and p.sellable and not p.is_custom and e.max_units >= greatest(coalesce(p_units, 1), 1)
  order by e.max_units limit 1
$$;
revoke all on function app.tier_plan(uuid), app.tier_target(int) from public, anon, authenticated;

-- Planos por faixa permitem cadastrar além do limite (o reenquadramento vale no próximo ciclo).
-- Planos antigos e propostas negociadas mantêm o bloqueio de sempre.
create or replace function app.enforce_unit_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_max int; v_count int; s public.subscriptions;
begin
  if tg_op = 'UPDATE' and (old.active or not new.active) then return new; end if;
  perform 1 from public.tenants where id = new.tenant_id for update;
  v_max := (app.entitlements(new.tenant_id)).max_units;
  select count(*) into v_count from public.units where tenant_id = new.tenant_id and active and id <> new.id;
  if v_max is not null and v_count >= v_max then
    s := app.effective_subscription(new.tenant_id);
    if app.tier_plan(s.plan_id)
       and not exists (select 1 from app.proposal_billing_terms b where b.tenant_id = new.tenant_id and b.price_id = s.price_id) then
      if app.tier_target(v_count + 1) is not null then return new; end if;
      raise exception 'Acima de % unidades o plano é sob orçamento. Fale com a equipe comercial para ampliar.', v_count using errcode = 'P0001';
    end if;
    raise exception 'Limite de % unidades do plano atingido. Altere o plano para cadastrar mais.', v_max using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Rodado pelo cron (servidor). Idempotente: só age quando as unidades ativas passam do teto da faixa vigente
-- (ou da já agendada). Mês grátis: troca na hora, sem cobrança. Com período pago: agenda para o próximo ciclo.
-- Não cancela nem altera pedidos já emitidos.
create or replace function public.tier_reclassify_tick() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; s public.subscriptions; v_units int; v_max int; v_target uuid; pr public.plan_prices; pl public.plans;
  cur public.plans; v_eff text; v_n int := 0;
begin
  for r in select sub.id from public.subscriptions sub join public.tenants tn on tn.id = sub.tenant_id
            where tn.status = 'active' and sub.status in ('trialing', 'active', 'past_due', 'pending_payment')
              and app.tier_plan(coalesce(sub.next_plan_id, sub.plan_id)) loop
    select * into s from public.subscriptions where id = r.id for update skip locked;
    if not found then continue; end if;
    if exists (select 1 from app.proposal_billing_terms b where b.tenant_id = s.tenant_id and b.price_id = coalesce(s.next_price_id, s.price_id)) then continue; end if;
    select count(*) into v_units from public.units where tenant_id = s.tenant_id and active;
    select coalesce((select (l.limits ->> 'max_units')::int from app.tenant_plan_limits l
                      where l.tenant_id = s.tenant_id and l.plan_id = coalesce(s.next_plan_id, s.plan_id)), e.max_units)
      into v_max from public.plan_entitlements e where e.plan_id = coalesce(s.next_plan_id, s.plan_id);
    if v_max is null or v_units <= v_max then continue; end if;
    v_target := app.tier_target(v_units);
    if v_target is null then continue; end if;
    select * into pr from public.plan_prices where plan_id = v_target and cycle = coalesce(s.next_cycle, s.cycle) and active;
    if not found then continue; end if;
    select * into pl from public.plans where id = v_target;
    select * into cur from public.plans where id = s.plan_id;
    if s.status = 'trialing' and s.current_period_end is null then
      update public.subscriptions set plan_id = pl.id, price_id = pr.id, cycle = pr.cycle, price_cents_snapshot = pr.amount_cents,
        next_plan_id = null, next_price_id = null, next_cycle = null, updated_at = now() where id = s.id;
      v_eff := 'now';
    else
      update public.subscriptions set next_plan_id = pl.id, next_price_id = pr.id, next_cycle = pr.cycle, updated_at = now() where id = s.id;
      v_eff := 'next_cycle';
    end if;
    perform app.audit(s.tenant_id, 'subscription.tier_reclassified', 'subscription', s.id::text,
      jsonb_build_object('from', cur.code, 'to', pl.code, 'units', v_units, 'effective', v_eff, 'amount_cents', pr.amount_cents, 'cycle', pr.cycle));
    perform app.enqueue_billing_email(s.tenant_id, 'plan_reclassified', s.id::text || ':' || pl.code,
      jsonb_build_object('from_name', cur.name, 'to_name', pl.name, 'units', v_units, 'effective', v_eff,
        'effective_at', case when v_eff = 'now' then app.now() else s.current_period_end end, 'amount_cents', pr.amount_cents, 'cycle', pr.cycle));
    insert into public.notifications (tenant_id, user_id, kind, title, body)
    select s.tenant_id, m.user_id, 'plan_reclassified', 'Plano reenquadrado: ' || pl.name,
      'O condomínio tem ' || v_units || ' unidades ativas. ' || case when v_eff = 'now'
        then 'Durante o mês grátis, o plano passou para ' || pl.name || ' sem cobrança.'
        else pl.name || ' vale a partir do próximo ciclo. Nenhuma cobrança já emitida foi alterada.' end
    from public.tenant_memberships m
    where m.tenant_id = s.tenant_id and m.status = 'active' and m.role = 'admin' and 'billing' = any (m.permissions);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('reclassified', v_n);
end $$;
revoke all on function public.tier_reclassify_tick() from public, anon, authenticated;
grant execute on function public.tier_reclassify_tick() to service_role;

-- 6. Novos eventos de e-mail de cobrança ------------------------------------------------------------
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
   where conrelid = 'public.notification_jobs'::regclass and conname = 'notification_jobs_event_check';
  if def is null then raise exception 'notification_jobs_event_check ausente'; end if;
  if position('plan_reclassified' in def) = 0 then
    execute 'alter table public.notification_jobs drop constraint notification_jobs_event_check';
    execute 'alter table public.notification_jobs add constraint notification_jobs_event_check check (event = ''plan_reclassified'' or event = ''addon_paid'' or (' || substr(def, 7) || '))';
  end if;
end $$;

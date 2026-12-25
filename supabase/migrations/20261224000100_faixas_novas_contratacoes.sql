-- Nova nomenclatura das faixas SÓ para novas contratações: PLANO 99 (1 a 99), PLANO 100 (100 a 199) … PLANO 900 (900 a 999)
-- e PLANO 1000 (1.000). Mesma tabela de api/_lib/commercial-tiers.ts.
-- Não muda: códigos (plano_100 … plano_1000), nomes no catálogo, preços, franquias, limites, regras de reenquadramento,
-- assinaturas, pedidos, faturas e contratos existentes. O que separa o novo do antigo é subscriptions.offer_units:
-- nulo = contratação anterior (plano_N continua sendo "PLANO N, de N-99 a N unidades"). Proposta comercial segue a mesma ideia:
-- a criada pela tabela nova guarda min_units nos limites; sem ele, continua com o nome e a faixa em que foi feita.
-- Publicar junto com o site: a página mostra a tabela nova e o cadastro grava a quantidade contratada.
alter table public.subscriptions add column if not exists offer_units int check (offer_units between 1 and 1000);
comment on column public.subscriptions.offer_units is 'Unidades informadas na contratação pela tabela PLANO 99 a PLANO 1000; nulo = contratação anterior.';

-- Nome e limites comerciais do plano interno. Nulo para contratação anterior ou plano fora das faixas.
create or replace function app.tier_offer(p_code text, p_units int) returns jsonb
language sql immutable set search_path = '' as $$
  select case
      when n is null or p_units is null then null
      when n = 100 then jsonb_build_object('name', 'PLANO 99', 'min', 1, 'max', 99)
      when n = 1000 and p_units >= 1000 then jsonb_build_object('name', 'PLANO 1000', 'min', 1000, 'max', 1000)
      else jsonb_build_object('name', 'PLANO ' || (n - 100), 'min', n - 100, 'max', n - 1) end
  from (select substring(p_code from '^plano_(100|200|300|400|500|600|700|800|900|1000)$')::int n) c
$$;

-- Identificador interno que atende a quantidade na tabela nova; nulo fora de 1 a 1.000.
create or replace function app.offer_code(p_units int) returns text
language sql immutable set search_path = '' as $$
  select case when p_units between 1 and 1000 then 'plano_' || least((p_units / 100 + 1) * 100, 1000) end
$$;

-- Oferta de um preço da assinatura: preço negociado segue a tabela da proposta; os demais, a da contratação.
create or replace function app.price_offer(p_price uuid, p_code text, p_units int) returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when b.price_id is null then app.tier_offer(p_code, p_units)
              when b.limits ? 'min_units' then app.tier_offer(p_code, (b.limits ->> 'max_units')::int) end
  from (select 1) x left join app.proposal_billing_terms b on b.price_id = p_price
$$;

-- Modelo de contrato do condomínio: contratação e proposta anteriores seguem no modelo cuja tabela usa os mesmos nomes do
-- plano delas (1.2); novas contratações e propostas usam o publicado.
create or replace function app.contract_document(p_tenant uuid, p_proposal text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('id', o.id, 'kind', o.kind, 'version', o.version, 'content_md', o.content_md, 'sha256', o.content_sha256,
        'summary', o.summary, 'effective_from', o.effective_from, 'published_at', o.published_at)
     from public.legal_documents o join public.legal_documents d on d.kind = o.kind and d.status = 'published' and d.version = '1.3'
     where o.kind = 'contrato_saas' and o.version = '1.2' and o.status = 'archived'
       and case when nullif(btrim(coalesce(p_proposal, '')), '') is null
             then not exists (select 1 from public.subscriptions s where s.tenant_id = p_tenant and s.offer_units is not null)
             else not exists (select 1 from public.quote_proposals p join public.plans pl on pl.id = p.plan_id
                              where p.token_hash = app.sha256_hex(btrim(p_proposal))
                                and (p.limits ? 'min_units' or (pl.is_custom and p.created_at >= d.published_at))) end
     order by o.published_at desc limit 1),
    public.legal_document_current('contrato_saas'))
$$;
revoke all on function app.tier_offer(text, int), app.offer_code(int), app.price_offer(uuid, text, int), app.contract_document(uuid, text) from public, anon, authenticated;

-- Trechos pontuais nas funções vigentes (mesmo OID e permissões); cada trecho precisa existir a quantidade exata de vezes.
do $$
declare f regprocedure; n text; r text; times int; d text; c int;
begin
  for f, n, r, times in select x.f::regprocedure, x.n, x.r, case when x.f like 'public.platform_list%' then 2 else 1 end from (values
    -- Cadastro: grava a quantidade do rascunho somente quando ela corresponde ao plano enviado.
    ('public.provision_tenant(uuid,text,text,text,text,text,text,text)',
     'v_price.id, v_price.amount_cents, v_now, v_end);',
     'v_price.id, v_price.amount_cents, v_now, v_end);
  update public.subscriptions set offer_units = o.units
    from (select (d.data ->> ''units'')::int units from public.onboarding_drafts d
           where d.user_id = v_uid and d.request_id = p_request_id and d.data ->> ''units'' ~ ''^[1-9][0-9]{0,3}$'') o
   where tenant_id = v_tenant.id and app.offer_code(o.units) = v_plan.code;'),
    ('app.onboarding_tenant(uuid,uuid)', '''plan'', p.name,', '''plan'', coalesce(app.tier_offer(p.code, s.offer_units) ->> ''name'', p.name),'),
    ('app.contract_terms(uuid,text,text,text)',
     'select * into e from public.plan_entitlements where plan_id = pl.id;',
     'select * into e from public.plan_entitlements where plan_id = pl.id;
  if app.tier_offer(pl.code, s.offer_units) is not null then
    pl.name := app.tier_offer(pl.code, s.offer_units) ->> ''name'';
    e.max_units := (app.tier_offer(pl.code, s.offer_units) ->> ''max'')::int;
  end if;'),
    ('app.contract_terms(uuid,text,text,text)',
     '''limits'', to_jsonb(e) - ''plan_id''',
     '''limits'', (to_jsonb(e) - ''plan_id'') || jsonb_strip_nulls(jsonb_build_object(''min_units'', app.tier_offer(pl.code, s.offer_units) -> ''min''))'),
    ('public.contract_quote(uuid,text,text,text)',
     'd := public.legal_document_current(''contrato_saas'');', 'd := app.contract_document(p_tenant, p_proposal);'),
    ('public.contract_accept(uuid,uuid,text,boolean,text,text,text,text,text,text,text,text,text,text,text,text,text)',
     'from public.legal_documents where kind = ''contrato_saas'' and status = ''published'';',
     'from public.legal_documents where id = (app.contract_document(p_tenant, p_proposal) ->> ''id'')::uuid;'),
    ('public.subscription_overview(uuid)',
     '''plan'', (select jsonb_build_object(''code'', code, ''name'', name)',
     '''offer_units'', (select (app.price_offer(s.price_id, code, s.offer_units) -> ''max'')::int from public.plans where id = s.plan_id), ''plan'', (select jsonb_build_object(''code'', code, ''name'', coalesce(app.price_offer(s.price_id, code, s.offer_units) ->> ''name'', name))'),
    ('public.subscription_overview(uuid)',
     '''next_plan'', (select jsonb_build_object(''code'', code, ''name'', name,',
     '''next_plan'', (select jsonb_build_object(''code'', code, ''name'', coalesce(app.price_offer(s.next_price_id, code, s.offer_units) ->> ''name'', name),'),
    -- Nome no pedido e no aviso de cobrança; valor, preço e código continuam os mesmos.
    ('app.ensure_open_order_before_proposal(uuid,text,uuid)',
     'select * into pl from public.plans where id = pr.plan_id;',
     'select * into pl from public.plans where id = pr.plan_id;
  pl.name := coalesce(app.tier_offer(pl.code, s.offer_units) ->> ''name'', pl.name);'),
    -- Nome no aviso de reenquadramento; a regra (quando e para qual plano) não muda.
    ('public.tier_reclassify_tick()',
     'select * into cur from public.plans where id = s.plan_id;',
     'select * into cur from public.plans where id = s.plan_id;
    pl.name := coalesce(app.tier_offer(pl.code, case when s.offer_units is not null then v_units end) ->> ''name'', pl.name);
    cur.name := coalesce(app.tier_offer(cur.code, s.offer_units) ->> ''name'', cur.name);'),
    -- Propostas: a sugestão escolhe a faixa pela tabela nova; o rascunho grava mínimo e máximo contratados.
    ('app.quote_suggestion(quote_requests)',
     'and pe.max_units >= q.units and', 'and coalesce((app.tier_offer(p.code, q.units) ->> ''max'')::int, pe.max_units) >= q.units and'),
    ('app.quote_suggestion(quote_requests)',
     'select * into e from public.plan_entitlements where plan_id = pl.id;',
     'select * into e from public.plan_entitlements where plan_id = pl.id;
  pl.name := coalesce(app.tier_offer(pl.code, q.units) ->> ''name'', pl.name);'),
    ('public.quote_action(text,uuid,jsonb,text)',
     'lim := to_jsonb(e) - ''plan_id'';',
     'lim := (to_jsonb(e) - ''plan_id'') || coalesce((select jsonb_build_object(''min_units'', o -> ''min'', ''max_units'', o -> ''max'')
      from app.tier_offer(pl.code, coalesce((p_data ->> ''offer_units'')::int, q.units)) o where o is not null), ''{}''::jsonb);'),
    ('app.proposal_json(quote_proposals)',
     '''plan_name'', pl.name,', '''plan_name'', coalesce(case when p.limits ? ''min_units'' then app.tier_offer(pl.code, (p.limits ->> ''max_units'')::int) ->> ''name'' end, pl.name),'),
    ('public.proposal_terms(text)',
     '''plan_name'', pl.name,', '''plan_name'', coalesce(p.content ->> ''plan_name'', pl.name),'),
    ('public.quote_proposal_send(uuid,text)',
     'select * into pl from public.plans where id = p.plan_id;',
     'select * into pl from public.plans where id = p.plan_id;
  if p.limits ? ''min_units'' then pl.name := coalesce(app.tier_offer(pl.code, (p.limits ->> ''max_units'')::int) ->> ''name'', pl.name); end if;'),
    ('app.contract_terms(uuid,text,text,text)',
     '''plan_name'', coalesce(pl.name, p ->> ''plan_code'')', '''plan_name'', coalesce(p ->> ''plan_name'', pl.name, p ->> ''plan_code'')'),
    -- Super Admin: nome do plano pela tabela em que o condomínio contratou.
    ('public.platform_list(text,text,text,uuid,integer,date,date)',
     'p.code plan_code,s.trial_ends_at,',
     'p.code plan_code,coalesce(app.price_offer(s.price_id,p.code,s.offer_units)->>''name'',p.name) plan_name,(app.price_offer(s.price_id,p.code,s.offer_units)->''max'')::int offer_units,s.trial_ends_at,'),
    ('public.platform_tenant_detail(uuid)',
     '''plan_id'',s.plan_id,',
     '''plan_id'',s.plan_id,''plan_code'',(select code from public.plans where id=s.plan_id),''offer_units'',(select (app.price_offer(s.price_id,code,s.offer_units)->''max'')::int from public.plans where id=s.plan_id),')
  ) x(f, n, r) loop
    d := pg_get_functiondef(f);
    if position(r in d) > 0 then continue; end if;
    c := (length(d) - length(replace(d, n, ''))) / length(n);
    if c <> times then raise exception 'Trecho esperado em % apareceu % vez(es), não %: %', f, c, times, n; end if;
    execute replace(d, n, r);
  end loop;
end $$;

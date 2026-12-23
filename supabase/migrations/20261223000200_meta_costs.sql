-- Custo oficial da Meta por condomínio: o servidor consulta pricing_analytics de hora em hora e guarda por dia.
-- Valores são os informados pela Meta, na moeda da conta; sem valor informado fica nulo (nunca vira zero).
create table app.meta_cost_daily (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  day date not null,
  category text not null check (category ~ '^[A-Z_]{1,40}$'),
  pricing_type text not null check (pricing_type ~ '^[A-Z_]{1,40}$'),
  volume int not null check (volume >= 0),
  cost numeric(14,6) check (cost >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  primary key (tenant_id, day, category, pricing_type)
);
create table app.meta_cost_sync (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  tried_at timestamptz not null, ok_at timestamptz, error text check (length(error) <= 200)
);
revoke all on app.meta_cost_daily, app.meta_cost_sync from public, anon, authenticated;
alter table app.meta_cost_daily enable row level security;
alter table app.meta_cost_sync enable row level security;
create index if not exists meta_package_dispatch_tenant_at on app.meta_package_dispatch (tenant_id, created_at);

-- Servidor: contas a consultar (no máximo uma vez por hora cada).
create function public.meta_costs_due() returns table(tenant_id uuid, waba_id text, display_phone text)
language sql stable security definer set search_path = '' as $$
  select c.tenant_id, c.waba_id, c.display_phone from app.meta_package_channels c
    left join app.meta_cost_sync s on s.tenant_id = c.tenant_id
   where c.waba_id is not null and (s.tried_at is null or s.tried_at <= now() - interval '55 minutes')
   order by s.tried_at nulls first limit 20
$$;

-- Servidor: troca o período inteiro de uma vez; com erro, mantém os valores anteriores e só registra o motivo.
create function public.meta_costs_save(p_tenant uuid, p_from date, p_rows jsonb, p_error text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into app.meta_cost_sync as s (tenant_id, tried_at, ok_at, error)
  values (p_tenant, now(), case when p_error is null then now() end, left(p_error, 200))
  on conflict (tenant_id) do update set tried_at = excluded.tried_at, ok_at = coalesce(excluded.ok_at, s.ok_at), error = excluded.error;
  if p_error is not null then return; end if;
  if p_from is null or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Dados de custo inválidos.' using errcode = '22023'; end if;
  delete from app.meta_cost_daily where tenant_id = p_tenant and day >= p_from;
  insert into app.meta_cost_daily (tenant_id, day, category, pricing_type, volume, cost, currency)
  select p_tenant, r.day, r.category, r.pricing_type, r.volume, r.cost, r.currency
    from jsonb_to_recordset(p_rows) as r(day date, category text, pricing_type text, volume int, cost numeric, currency text)
   where r.day >= p_from;
end $$;

-- Plataforma (permissão de custos): um mês, todos os condomínios com canal oficial ou custo no mês.
create function public.platform_meta_costs(p_month date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  tz constant text := 'America/Sao_Paulo';
  m date := date_trunc('month', coalesce(p_month, (now() at time zone tz)::date))::date;
  n date := (m + interval '1 month')::date;
begin
  perform app.platform_require('costs');
  return jsonb_build_object('month', m, 'today', (now() at time zone tz)::date,
    'without_channel', (select count(*) from public.tenants t where t.status = 'active'
      and not exists (select 1 from app.meta_package_channels c where c.tenant_id = t.id)),
    'tenants', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'slug', t.slug, 'channel_active', c.tenant_id is not null, 'phone', c.display_phone,
        'synced_at', s.ok_at, 'error', s.error,
        'quota_limit', (app.entitlements(t.id)).whatsapp_monthly,
        'quota_used', coalesce((select u.used from public.usage_counters u where u.tenant_id = t.id and u.metric = 'whatsapp' and u.period = to_char(m, 'YYYY-MM')), 0),
        'previous', (select jsonb_object_agg(x.currency, x.cost) from (select d.currency, sum(d.cost) cost from app.meta_cost_daily d
            where d.tenant_id = t.id and d.day >= (m - interval '1 month')::date and d.day < m group by 1) x),
        'rows', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'category', d.category, 'type', d.pricing_type, 'volume', d.volume,
            'cost', d.cost, 'currency', d.currency) order by d.day, d.category, d.pricing_type)
            from app.meta_cost_daily d where d.tenant_id = t.id and d.day >= m and d.day < n), '[]'::jsonb),
        'events', coalesce((select jsonb_object_agg(e.event, jsonb_build_object('sent', e.sent, 'delivered', e.delivered, 'failed', e.failed))
            from (select j.event, count(k.wamid) sent, count(*) filter (where k.receipt in ('delivered', 'read')) delivered,
                    count(*) filter (where k.receipt = 'failed') failed
                    from app.meta_package_dispatch k join public.notification_jobs j on j.id = k.job_id
                   where k.tenant_id = t.id and k.wamid is not null
                     and k.created_at >= m::timestamp at time zone tz and k.created_at < n::timestamp at time zone tz group by 1) e), '{}'::jsonb)
      ) order by t.name)
      from public.tenants t
      left join app.meta_package_channels c on c.tenant_id = t.id
      left join app.meta_cost_sync s on s.tenant_id = t.id
     where c.tenant_id is not null or exists (select 1 from app.meta_cost_daily d where d.tenant_id = t.id and d.day >= m and d.day < n)), '[]'::jsonb));
end $$;

revoke all on function public.meta_costs_due(), public.meta_costs_save(uuid, date, jsonb, text), public.platform_meta_costs(date) from public, anon, authenticated;
grant execute on function public.meta_costs_due(), public.meta_costs_save(uuid, date, jsonb, text) to service_role;
grant execute on function public.platform_meta_costs(date) to authenticated, service_role;

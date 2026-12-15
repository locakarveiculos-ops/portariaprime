-- Conversas do canal oficial (Meta) no painel do síndico: mensagens recebidas, respostas do autoatendimento,
-- avisos automáticos e respostas do painel. Guardadas aqui (a Cloud API não tem histórico consultável).
-- Sem acesso direto de usuários; leitura só pelas RPCs com a mesma permissão das Conversas da Evolution.

create table public.meta_chat_messages (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  id text not null check (id ~ '^wamid\.[A-Za-z0-9+/=_-]+$' and length(id) between 14 and 512),
  phone text not null check (phone ~ '^55[0-9]{10,11}$'),
  from_me boolean not null,
  at timestamptz not null,
  text text not null default '' check (length(text) <= 4096),
  kind text not null default 'text' check (kind in ('text', 'notice', 'bot', 'panel', 'image', 'video', 'audio', 'document', 'other')),
  status text check (status is null or status in ('sent', 'delivered', 'read', 'failed')),
  push_name text check (push_name is null or length(push_name) <= 120),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id)
);
create index meta_chat_messages_phone_idx on public.meta_chat_messages (tenant_id, phone, at desc);
create index meta_chat_messages_at_idx on public.meta_chat_messages (tenant_id, at desc);
alter table public.meta_chat_messages enable row level security;
revoke all on public.meta_chat_messages from public, anon, authenticated;
grant select, insert, update, delete on public.meta_chat_messages to service_role;

-- Servidor: registra uma mensagem do número oficial (o condomínio sai do número comercial, nunca do chamador).
create function public.meta_chat_log(p_phone_id text, p_id text, p_phone text, p_from_me boolean, p_at timestamptz,
  p_text text, p_kind text, p_name text) returns void
language sql security definer set search_path = '' as $$
  insert into public.meta_chat_messages (tenant_id, id, phone, from_me, at, text, kind, status, push_name)
  select c.tenant_id, p_id, app.bot_phone(p_phone), p_from_me, coalesce(p_at, now()), left(coalesce(p_text, ''), 4096),
         p_kind, case when p_from_me then 'sent' end, nullif(left(btrim(coalesce(p_name, '')), 120), '')
    from app.meta_package_channels c
   where c.phone_id = p_phone_id and app.bot_phone(p_phone) is not null
  on conflict (tenant_id, id) do nothing
$$;

-- Servidor: recibo da Meta (só avança: enviada < entregue < lida; falha é final).
create function public.meta_chat_status(p_phone_id text, p_wamid text, p_status text) returns void
language sql security definer set search_path = '' as $$
  update public.meta_chat_messages m set status = p_status
    from app.meta_package_channels c
   where c.phone_id = p_phone_id and m.tenant_id = c.tenant_id and m.id = p_wamid and m.from_me
     and p_status in ('sent', 'delivered', 'read', 'failed') and coalesce(m.status, '') <> 'failed'
     and (p_status = 'failed' or array_position(array['sent','delivered','read'], p_status) > coalesce(array_position(array['sent','delivered','read'], m.status), 0))
$$;

-- Síndico: conversas (última mensagem por número), com nome e unidade do cadastro.
create function public.meta_chat_list(p_tenant uuid) returns table (phone text, full_name text, unit text, push_name text,
  at timestamptz, text text, kind text, from_me boolean, last_in timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.can_whatsapp_chat(p_tenant), 'Requer permissão de configurações e plano com WhatsApp.');
  return query
  select l.phone, rc.name, app.unit_display(p_tenant, u.block, u.label), pn.push_name, l.at, l.text, l.kind, l.from_me,
         (select max(i.at) from public.meta_chat_messages i where i.tenant_id = p_tenant and i.phone = l.phone and not i.from_me)
    from (select distinct on (m.phone) m.phone, m.at, m.text, m.kind, m.from_me from public.meta_chat_messages m
           where m.tenant_id = p_tenant order by m.phone, m.at desc) l
    left join lateral (select c.name, c.unit_id from public.resident_contacts c
       where c.tenant_id = p_tenant and c.active and app.bot_phone(c.phone) = l.phone order by c.created_at desc limit 1) rc on true
    left join public.units u on u.tenant_id = p_tenant and u.id = rc.unit_id
    left join lateral (select m2.push_name from public.meta_chat_messages m2 where m2.tenant_id = p_tenant and m2.phone = l.phone
       and m2.push_name is not null order by m2.at desc limit 1) pn on true
   order by l.at desc
   limit 500;
end $$;

-- Síndico: mensagens de uma conversa (mais recentes primeiro, paginado).
create function public.meta_chat_messages_page(p_tenant uuid, p_phone text, p_page int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_phone text := app.bot_phone(p_phone); v_page int := least(greatest(coalesce(p_page, 1), 1), 50);
begin
  perform app.require(app.can_whatsapp_chat(p_tenant), 'Requer permissão de configurações e plano com WhatsApp.');
  if v_phone is null then raise exception 'Conversa inválida.' using errcode = '22023'; end if;
  return jsonb_build_object(
    'total', (select count(*) from public.meta_chat_messages where tenant_id = p_tenant and phone = v_phone),
    'last_in', (select max(at) from public.meta_chat_messages where tenant_id = p_tenant and phone = v_phone and not from_me),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'from_me', m.from_me, 'at', m.at, 'text', m.text,
        'kind', m.kind, 'status', m.status) order by m.at desc)
      from (select * from public.meta_chat_messages where tenant_id = p_tenant and phone = v_phone
             order by at desc offset (v_page - 1) * 50 limit 50) m), '[]'::jsonb));
end $$;

-- Servidor: número comercial ativo do condomínio (para responder pelo painel).
create function public.meta_channel_phone(p_tenant uuid) returns text
language sql stable security definer set search_path = '' as $$
  select c.phone_id from app.meta_package_channels c join public.tenants t on t.id = c.tenant_id
   where c.tenant_id = p_tenant and t.status = 'active'
$$;
revoke all on function public.meta_channel_phone(uuid) from public, anon, authenticated;
grant execute on function public.meta_channel_phone(uuid) to service_role;

-- Retenção: 90 dias, como as conversas da Evolution.
create function public.meta_chat_retention(p_limit int default 5000) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.meta_chat_messages where ctid in (
    select ctid from public.meta_chat_messages where at < now() - interval '90 days'
     limit least(greatest(coalesce(p_limit, 5000), 1), 20000));
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.meta_chat_log(text, text, text, boolean, timestamptz, text, text, text), public.meta_chat_status(text, text, text),
  public.meta_chat_retention(int), public.meta_chat_list(uuid), public.meta_chat_messages_page(uuid, text, int) from public, anon, authenticated;
grant execute on function public.meta_chat_log(text, text, text, boolean, timestamptz, text, text, text), public.meta_chat_status(text, text, text),
  public.meta_chat_retention(int) to service_role;
grant execute on function public.meta_chat_list(uuid), public.meta_chat_messages_page(uuid, text, int) to authenticated, service_role;

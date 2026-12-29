-- =============================================================================
-- Entrega 75 · detalhe de cada cartão do painel do síndico (pedido de 29/12/2026). Só leitura, só administração do condomínio.
-- O total sai da mesma condição do cartão. Causa é uma só por encomenda, na ordem em que a decisão muda. Nada é enviado nem alterado.
-- =============================================================================

-- Causa raiz de uma encomenda parada: a primeira que se aplica explica por que ela continua na portaria.
create function app.waiting_cause(p public.packages) returns text language sql stable security definer set search_path = '' as $$
  select case when p.rejected_at is not null then 'recusada' when p.unidentified_reason is not null then 'nao_identificada'
    when p.resident_release_at > app.now() then 'em_espera' when not app.package_reminder_has_target(p.tenant_id, p.unit_id) then 'sem_contato'
    when not exists (select 1 from public.notification_jobs j where j.tenant_id = p.tenant_id and j.event in ('package_received', 'package_reminder') and (j.ref_id = p.id::text or j.ref_id like p.id::text || ':%') and app.notice_stage(j) in ('enviado', 'entregue', 'lido'))
      then 'sem_aviso' else 'avisada' end
$$;
revoke all on function app.waiting_cause(public.packages) from public, anon, authenticated;

create function app.painel_groups(p_rows jsonb, p_keys text[]) returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('key', k, 'rows', (select coalesce(jsonb_agg(jsonb_build_object('k', v, 'n', n) order by n desc, v), '[]'::jsonb)
      from (select r->>k v, count(*) n from jsonb_array_elements(p_rows) r where r->>k is not null group by 1 order by 2 desc, 1 limit 6) x)) order by o), '[]'::jsonb)
    from unnest(p_keys) with ordinality t(k, o)
$$;
create function app.painel_age(p_at timestamptz) returns text language sql stable set search_path = '' as $$
  select case when p_at > app.now() - interval '24 hours' then 'h24' when p_at > app.now() - interval '48 hours' then 'h48' when p_at > app.now() - interval '72 hours' then 'h72' when p_at > app.now() - interval '7 days' then 'd7' else 'd7mais' end
$$;
revoke all on function app.painel_groups(jsonb, text[]), app.painel_age(timestamptz) from public, anon, authenticated;

-- Mesmo recorte da aba Análise (app.dash_packages), com o registro inteiro: os casos do detalhe saem do conjunto do próprio cartão.
create function app.painel_period(p_tenant uuid, f jsonb) returns setof public.packages language sql stable security definer set search_path = '' as $$
  select p from public.packages p join public.units u on u.tenant_id = p.tenant_id and u.id = p.unit_id
   where p.tenant_id = p_tenant and p.status <> 'PRE_REGISTRADA' and (nullif(f->>'unit', '') is null or p.unit_id = (f->>'unit')::uuid) and (nullif(btrim(f->>'block'), '') is null or upper(btrim(u.block)) = upper(btrim(f->>'block')))
     and (nullif(f->>'carrier', '') is null or p.carrier = f->>'carrier') and (nullif(f->>'status', '') is null or (f->>'status' = 'PENDENTES' and app.occupies_space(p.status)) or p.status = f->>'status')
$$;
create function app.painel_dwell(p_from timestamptz, p_to timestamptz) returns text language sql immutable set search_path = '' as $$ select case when p_to - p_from <= interval '24 hours' then 'ate_24h' when p_to - p_from <= interval '48 hours' then 'ate_48h' else 'mais_de_48h' end $$;
revoke all on function app.painel_period(uuid, jsonb), app.painel_dwell(timestamptz, timestamptz) from public, anon, authenticated;

create function public.painel_detalhe(p_tenant uuid, p_card text, p_args jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_now timestamptz := app.now(); v_tz text; v_day timestamptz; v_from timestamptz; rows jsonb := '[]'; keys text[] := '{}'; n int; items jsonb; trend jsonb; facts jsonb := '{}'; d jsonb := coalesce(p_args, '{}'); v_id uuid; v_hours int;
  k_max constant int := 5000;
begin
  perform app.require(app.is_admin(p_tenant), 'Somente a administração do condomínio vê o detalhe do painel.');
  if jsonb_typeof(d) <> 'object' or length(d::text) > 800 then raise exception 'Consulta inválida.' using errcode = '22023'; end if;
  select timezone into v_tz from public.tenants where id = p_tenant;
  v_day := date_trunc('day', v_now at time zone v_tz) at time zone v_tz; v_from := v_now - interval '30 days';

  if p_card in ('waiting', 'stale', 'rejected', 'unidentified', 'preregistered', 'location') then
    v_hours := app.ops_n(d, 'hours', 1, 720, 72)::int; v_id := app.ops_id(d, 'id');
    if p_card = 'location' and not exists (select 1 from public.storage_locations where tenant_id = p_tenant and id = v_id) then raise exception 'Local não encontrado.' using errcode = 'P0002'; end if;
    select count(*), coalesce(jsonb_agg(x.j order by x.at) filter (where x.o <= k_max), '[]') into n, rows from (
      select p.received_at at, row_number() over (order by p.received_at) o, jsonb_build_object('id', p.id, 'unit', app.unit_name(p_tenant, p.unit_id), 'block', u.block, 'carrier', p.carrier, 'who', p.recipient_name, 'at', p.received_at,
          'age', app.painel_age(p.received_at), 'cause', case when p.status = 'PRE_REGISTRADA' then 'conferir' else app.waiting_cause(p) end, 'place', coalesce(sl.code, case when p.status <> 'PRE_REGISTRADA' then 'Sem local' end),
          'reason', coalesce(p.rejection_reason, p.unidentified_reason), 'note', p.rejection_note, 'last', (select greatest(r.last_at, r.last_auto_at) from public.package_reminders r where r.package_id = p.id)) j
        from public.packages p left join public.units u on u.id = p.unit_id left join public.storage_locations sl on sl.id = p.storage_location_id
       where p.tenant_id = p_tenant and case p_card when 'preregistered' then p.status = 'PRE_REGISTRADA' else app.occupies_space(p.status) end
         and (p_card <> 'stale' or p.received_at <= v_now - make_interval(hours => v_hours)) and (p_card <> 'rejected' or p.rejected_at is not null)
         and (p_card <> 'unidentified' or (p.unidentified_reason is not null and p.rejected_at is null)) and (p_card <> 'location' or p.storage_location_id = v_id)) x;
    keys := case p_card when 'rejected' then array['reason', 'age', 'carrier'] when 'unidentified' then array['reason', 'age', 'carrier'] when 'preregistered' then array['age', 'carrier'] else array['cause', 'age', 'block', 'carrier'] end;
    if p_card = 'location' then select jsonb_build_object('capacity', capacity, 'code', code, 'contingency', is_contingency) into facts from public.storage_locations where id = v_id; end if;
    if p_card in ('waiting', 'stale') then facts := jsonb_build_object('hours', v_hours, 'unstored', (select count(*) from jsonb_array_elements(rows) r where r->>'place' = 'Sem local')); end if;
  elsif p_card = 'occupancy' then
    select coalesce(sum(o.used), 0)::int, coalesce(jsonb_agg(jsonb_build_object('id', sl.id, 'place', sl.code, 'used', o.used, 'capacity', sl.capacity, 'cause', case when o.used >= sl.capacity then 'cheio' when o.used >= sl.capacity * 0.85 then 'quase_cheio' when o.used = 0 then 'vazio' else 'com_folga' end,
        'old', o.old, 'contingency', sl.is_contingency) order by o.used::numeric / sl.capacity desc, sl.code), '[]') into n, rows
      from public.storage_locations sl cross join lateral (select count(*) used, count(*) filter (where p.received_at <= v_now - interval '72 hours') old from public.packages p where p.tenant_id = p_tenant and p.storage_location_id = sl.id and app.occupies_space(p.status)) o where sl.tenant_id = p_tenant and sl.active;
    facts := jsonb_build_object('capacity', (select sum(capacity) from public.storage_locations where tenant_id = p_tenant and active), 'unstored', (select count(*) from public.packages where tenant_id = p_tenant and app.occupies_space(status) and storage_location_id is null)); keys := array['cause'];
  elsif p_card = 'access_requests' then
    perform app.require(app.has_perm(p_tenant, 'approve'), 'Requer permissão para aprovar cadastros.');
    select count(*), coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'who', a.full_name, 'unit', coalesce(app.unit_name(p_tenant, a.unit_id), nullif(concat_ws(' ', a.block_text, a.unit_text), '')), 'at', a.created_at, 'age', app.painel_age(a.created_at), 'reason', a.relation,
        'cause', case when a.unit_id is null then 'unidade_desconhecida' when exists (select 1 from public.unit_memberships m where m.tenant_id = p_tenant and m.unit_id = a.unit_id and m.status = 'active') then 'unidade_com_morador' else 'unidade_vazia' end) order by a.created_at), '[]') into n, rows
      from public.access_requests a where a.tenant_id = p_tenant and a.status = 'pending'; keys := array['cause', 'age', 'reason'];
  elsif p_card = 'notification_failures' then
    -- Destinatário mascarado: o bastante para achar o cadastro, sem expor o contato.
    select count(*), coalesce(jsonb_agg(x.j order by x.at desc) filter (where x.o <= k_max), '[]') into n, rows from (select j.updated_at at, row_number() over (order by j.updated_at desc) o, jsonb_build_object('id', j.id, 'who', app.mask_recipient(j.channel, j.recipient),
        'unit', (select app.unit_name(p_tenant, p.unit_id) from public.packages p where p.tenant_id = p_tenant and p.id::text = j.payload->>'package_id'), 'at', j.updated_at, 'channel', j.channel, 'event', j.event,
        'cause', case when j.last_error ~* 'ambiguous|timeout|tempo' then 'sem_retorno' when j.last_error ~* '131026|not.*whatsapp|sem whatsapp' then 'numero_sem_whatsapp' when j.last_error ~* 'franquia|quota|limite|reserva' then 'franquia' when j.last_error ~* 'invalid|inv[aá]lid|bounce|not found|unregistered|410|404' then 'contato_invalido' when j.last_error ~* 'desconect|disconnect|close' then 'canal_desconectado' else 'outro' end) j
      from public.notification_jobs j where j.tenant_id = p_tenant and j.status = 'failed' and j.attempts >= 5) x; keys := array['cause', 'channel', 'event'];
  elsif p_card = 'receipt_failures' then
    select count(*), coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'who', r.protocol, 'unit', app.unit_name(p_tenant, p.unit_id), 'at', r.issued_at, 'age', app.painel_age(r.issued_at), 'cause', 'pdf') order by r.issued_at desc), '[]') into n, rows
      from public.receipts r join public.packages p on p.id = r.package_id where r.tenant_id = p_tenant and r.pdf_status = 'failed'; keys := array['age'];
  elsif p_card in ('visits', 'denied', 'inside', 'passes', 'expected', 'incidents') then
    perform app.require_module(p_tenant, case when p_card = 'incidents' then 'incident' else 'visitors' end);
    if p_card = 'passes' then
      select count(*), coalesce(jsonb_agg(x.j order by x.at desc) filter (where x.o <= k_max), '[]') into n, rows from (select v.created_at at, row_number() over (order by v.created_at desc) o, jsonb_build_object('id', v.id, 'who', v.visitor_name, 'unit', app.unit_name(p_tenant, v.unit_id), 'at', v.created_at, 'kind', v.kind,
          'cause', case when v.status = 'revoked' then 'revogado' when v.uses >= v.max_uses then 'usado' when v.valid_until <= v_now then 'vencido_sem_uso' when v.uses > 0 then 'em_uso' else 'aguardando' end) j from public.visitor_passes v where v.tenant_id = p_tenant and v.created_at >= v_from) x; keys := array['cause', 'kind'];
    elsif p_card = 'expected' then      -- mesma condição do cartão da Central
      select count(*), coalesce(jsonb_agg(x.j order by x.at) filter (where x.o <= k_max), '[]') into n, rows from (select v.valid_from at, row_number() over (order by v.valid_from) o, jsonb_build_object('id', v.id, 'who', v.visitor_name, 'unit', app.unit_name(p_tenant, v.unit_id), 'at', v.created_at, 'kind', v.kind,
          'cause', case when v.uses > 0 then 'em_uso' when v.valid_from <= v_now then 'valido_agora' else 'proximas_horas' end) j from public.visitor_passes v where v.tenant_id = p_tenant and v.status = 'active' and v.valid_from <= v_now + interval '12 hours' and v.valid_until > v_now and v.uses < v.max_uses) x; keys := array['cause', 'kind'];
    elsif p_card = 'incidents' then
      select count(*), coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'who', i.title, 'unit', app.unit_name(p_tenant, i.unit_id), 'at', i.created_at, 'age', app.painel_age(i.created_at), 'cause', i.severity, 'kind', i.category) order by array_position(array['alta', 'media', 'baixa'], i.severity), i.created_at), '[]') into n, rows
        from public.incidents i where i.tenant_id = p_tenant and i.status = 'aberta'; keys := array['cause', 'kind', 'age'];
    else
      select count(*), coalesce(jsonb_agg(x.j order by x.at desc) filter (where x.o <= k_max), '[]') into n, rows from (select v.checked_in_at at, row_number() over (order by v.checked_in_at desc) o, jsonb_build_object('id', v.id, 'who', v.visitor_name, 'unit', app.unit_name(p_tenant, v.unit_id), 'at', v.checked_in_at, 'age', app.painel_age(v.checked_in_at), 'kind', v.kind,
          'method', v.method, 'note', case when p_card = 'denied' then v.reason end, 'hour', to_char(v.checked_in_at at time zone v_tz, 'HH24') || 'h', 'cause', case when p_card = 'inside' then case when v.checked_in_at < v_now - interval '12 hours' then 'mais_de_12h' else 'recente' end end) j
        from public.visitor_visits v where v.tenant_id = p_tenant and case p_card when 'inside' then not v.denied and v.checked_out_at is null when 'denied' then v.denied and v.checked_in_at >= v_from else not v.denied and v.checked_in_at >= v_from end) x;
      keys := case p_card when 'inside' then array['cause', 'kind'] when 'denied' then array['kind', 'hour'] else array['method', 'kind', 'hour'] end;
    end if;
  elsif p_card = 'today' then
    select count(*), coalesce(jsonb_agg(x.j order by x.at desc) filter (where x.o <= k_max), '[]') into n, rows from (select e.at, row_number() over (order by e.at desc) o, jsonb_build_object('id', p.id, 'unit', app.unit_name(p_tenant, p.unit_id), 'carrier', p.carrier, 'who', p.recipient_name, 'at', e.at, 'cause', e.what, 'hour', to_char(e.at at time zone v_tz, 'HH24') || 'h') j
      from public.packages p cross join lateral (values ('recebida', case when p.status <> 'PRE_REGISTRADA' then p.received_at end), ('retirada', p.picked_up_at)) e(what, at) where p.tenant_id = p_tenant and e.at >= v_day and e.at < v_day + interval '1 day') x; keys := array['cause', 'hour', 'carrier'];
  elsif p_card in ('a_received', 'a_rate', 'a_delivered', 'a_time', 'a_48h', 'a_units') then
    if coalesce(d->>'from', '') !~ '^\d{4}-\d\d-\d\d$' or coalesce(d->>'to', '') !~ '^\d{4}-\d\d-\d\d$' or jsonb_typeof(coalesce(d->'filters', '{}')) <> 'object' then raise exception 'Período inválido.' using errcode = '22023'; end if;
    perform app.dash_check_period((d->>'from')::date, (d->>'to')::date), app.ops_id(coalesce(d->'filters', '{}'), 'unit'); v_from := (d->>'from')::timestamp at time zone v_tz; v_day := ((d->>'to')::date + 1)::timestamp at time zone v_tz; d := coalesce(d->'filters', '{}');
    if p_card in ('a_received', 'a_rate') then
      select count(*), coalesce(jsonb_agg(x.j order by x.o) filter (where x.o <= k_max), '[]') into n, rows from (select jsonb_build_object('id', p.id, 'unit', app.unit_name(p_tenant, p.unit_id), 'block', u.block, 'carrier', p.carrier, 'who', p.recipient_name, 'at', p.received_at, 'hour', to_char(p.received_at at time zone v_tz, 'HH24') || 'h',
          'cause', case when p.picked_up_at is not null then 'retirada' when app.occupies_space(p.status) then app.waiting_cause(p) else 'excecao' end) j, row_number() over (order by case when p_card = 'a_rate' then p.picked_up_at is not null end, case when p_card = 'a_rate' then p.received_at end, p.received_at desc) o
        from app.painel_period(p_tenant, d) p left join public.units u on u.id = p.unit_id where p.received_at >= v_from and p.received_at < v_day) x;
      keys := case p_card when 'a_rate' then array['cause', 'block', 'carrier'] else array['cause', 'carrier', 'block', 'hour'] end;
    elsif p_card = 'a_units' then
      select count(*), coalesce(jsonb_agg(jsonb_build_object('id', x.unit_id, 'unit', app.unit_name(p_tenant, x.unit_id), 'block', x.block, 'note', format('%s %s, %s %s', x.r, case x.r when 1 then 'recebida' else 'recebidas' end, x.e, case x.e when 1 then 'entregue' else 'entregues' end)) order by x.r + x.e desc, x.unit_id), '[]') into n, rows
        from (select p.unit_id, max(u.block) block, count(*) filter (where p.received_at >= v_from and p.received_at < v_day) r, count(*) filter (where p.picked_up_at >= v_from and p.picked_up_at < v_day) e from app.painel_period(p_tenant, d) p left join public.units u on u.id = p.unit_id group by p.unit_id) x where x.r + x.e > 0; keys := array['block'];
    else
      select count(*), coalesce(jsonb_agg(x.j order by x.o) filter (where x.o <= k_max), '[]') into n, rows from (select jsonb_build_object('id', p.id, 'unit', app.unit_name(p_tenant, p.unit_id), 'block', u.block, 'carrier', p.carrier, 'who', p.recipient_name, 'at', p.picked_up_at, 'hour', to_char(p.picked_up_at at time zone v_tz, 'HH24') || 'h',
          'cause', app.painel_dwell(p.received_at, p.picked_up_at), 'note', 'guardada por ' || case when p.picked_up_at - p.received_at < interval '1 hour' then 'menos de 1 h' when p.picked_up_at - p.received_at < interval '48 hours' then floor(extract(epoch from p.picked_up_at - p.received_at) / 3600) || ' h' else floor(extract(epoch from p.picked_up_at - p.received_at) / 86400) || ' dias' end) j,
          row_number() over (order by case when p_card <> 'a_delivered' then p.picked_up_at - p.received_at end desc, p.picked_up_at desc) o
        from app.painel_period(p_tenant, d) p left join public.units u on u.id = p.unit_id where p.picked_up_at >= v_from and p.picked_up_at < v_day) x;
      keys := case p_card when 'a_delivered' then array['cause', 'block', 'carrier', 'hour'] else array['cause', 'block', 'carrier'] end;
    end if;
  elsif p_card = 'package' then
    v_id := app.ops_id(d, 'id');
    select jsonb_build_object('unit', app.unit_name(p_tenant, p.unit_id), 'carrier', p.carrier, 'who', p.recipient_name, 'tracking', p.tracking_code, 'status', p.status, 'received_at', p.received_at, 'received_by', coalesce(p.received_by_name, app.who(p.received_by)), 'courier', p.courier_name, 'picked_at', p.picked_up_at,
        'picked_by', p.picked_up_by_name, 'place', (select code from public.storage_locations where id = p.storage_location_id), 'cause', case when app.occupies_space(p.status) then app.waiting_cause(p) end, 'reason', coalesce(p.rejection_reason, p.unidentified_reason, p.resolution_reason),
        'notice', case when app.occupies_space(p.status) then app.package_reminder_next(p, 'painel') end) into facts from public.packages p where p.tenant_id = p_tenant and p.id = v_id;
    if facts is null then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;
    return jsonb_build_object('card', p_card, 'as_of', v_now, 'facts', facts, 'history', (select coalesce(jsonb_agg(jsonb_build_object('at', h.at, 'what', h.what, 'who', h.who, 'n', h.n) order by h.at desc), '[]') from (
        select e.created_at at, e.type what, app.who(e.actor_id) who, null::int n from public.package_events e where e.tenant_id = p_tenant and e.package_id = v_id
        union all select max(j.updated_at), 'aviso:' || j.event || ':' || j.channel || ':' || app.notice_stage(j), null, count(*)::int from public.notification_jobs j where j.tenant_id = p_tenant and j.event like 'package\_%' and (j.ref_id = v_id::text or j.ref_id like v_id::text || ':%') group by j.event, j.channel, app.notice_stage(j), j.ref_id
        order by 1 desc limit 40) h));
  else raise exception 'Cartão desconhecido.' using errcode = '22023'; end if;

  -- Movimento dos últimos 14 dias: mostra se o número cresce por entrada maior ou por retirada menor.
  if p_card in ('waiting', 'stale', 'occupancy', 'today', 'location') then
    select jsonb_agg(jsonb_build_object('d', x.dia, 'a', (select count(*) from public.packages p where p.tenant_id = p_tenant and p.status <> 'PRE_REGISTRADA' and p.received_at >= (x.dia::timestamp at time zone v_tz) and p.received_at < ((x.dia + 1)::timestamp at time zone v_tz) and (p_card <> 'location' or p.storage_location_id = v_id)),
        'b', (select count(*) from public.packages p where p.tenant_id = p_tenant and p.picked_up_at >= (x.dia::timestamp at time zone v_tz) and p.picked_up_at < ((x.dia + 1)::timestamp at time zone v_tz) and (p_card <> 'location' or p.storage_location_id = v_id))) order by x.dia) into trend
      from (select (v_now at time zone v_tz)::date - g dia from generate_series(0, 13) g) x;
  elsif p_card in ('visits', 'denied') then
    select jsonb_agg(jsonb_build_object('d', x.dia, 'a', (select count(*) from public.visitor_visits v where v.tenant_id = p_tenant and v.denied = (p_card = 'denied') and v.checked_in_at >= (x.dia::timestamp at time zone v_tz) and v.checked_in_at < ((x.dia + 1)::timestamp at time zone v_tz))) order by x.dia) into trend
      from (select (v_now at time zone v_tz)::date - g dia from generate_series(0, 13) g) x;
  end if;
  select coalesce(jsonb_agg(r order by o), '[]') into items from (select r, o from jsonb_array_elements(rows) with ordinality t(r, o) order by o limit 12) x;
  return jsonb_build_object('card', p_card, 'as_of', v_now, 'timezone', v_tz, 'total', n, 'groups', app.painel_groups(rows, keys), 'items', items, 'trend', trend, 'facts', facts, 'partial', n > k_max and p_card <> 'occupancy');
end $$;

-- A auditoria das áreas passa a guardar também o registro de origem: emprestar uma chave cria um empréstimo, mas a trilha é da chave.
do $migration$
declare src text := replace(pg_get_functiondef('public.ops_do(uuid,text,text,uuid,jsonb)'::regprocedure), E'\r\n', E'\n');
  needle text := 'jsonb_strip_nulls(jsonb_build_object(''state'', r->>''state''))'; repl text := 'jsonb_strip_nulls(jsonb_build_object(''state'', r->>''state'', ''ref'', case when app.is_staff(p_tenant) and p_data->>''id'' ~ ''^[0-9a-f-]{36}$'' then p_data->>''id'' end))';
begin
  if position(repl in src) > 0 then return; end if;
  if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de ops_do'; end if;
  execute replace(src, needle, repl);
end $migration$;

-- Trilha de um registro das áreas: quem fez o quê e quando. Relato protegido não tem identificador na auditoria, então nunca aparece aqui.
create function public.painel_registro(p_tenant uuid, p_area text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform app.require(app.is_admin(p_tenant), 'Somente a administração do condomínio vê a trilha do registro.');
  perform app.ops_gate(p_tenant, p_area);
  return jsonb_build_object('as_of', app.now(), 'history', (select coalesce(jsonb_agg(jsonb_build_object('at', x.created_at, 'what', x.action, 'who', app.who(x.actor_id), 'state', x.data->>'state') order by x.created_at desc), '[]')
    from (select * from public.audit_logs where tenant_id = p_tenant and target_type = p_area and (target_id = p_id::text or (data ? 'ref' and data->>'ref' = p_id::text)) and action like 'ops.%' order by created_at desc limit 40) x));
end $$;
create index if not exists audit_logs_target_idx on public.audit_logs (tenant_id, target_type, target_id) where target_id is not null;
create index if not exists audit_logs_ref_idx on public.audit_logs (tenant_id, target_type, (data->>'ref')) where data ? 'ref';
revoke all on function public.painel_detalhe(uuid, text, jsonb), public.painel_registro(uuid, text, uuid) from public, anon;
grant execute on function public.painel_detalhe(uuid, text, jsonb), public.painel_registro(uuid, text, uuid) to authenticated;

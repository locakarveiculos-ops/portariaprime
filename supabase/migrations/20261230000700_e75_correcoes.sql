-- =============================================================================
-- Entrega 75 · correções que valem com todos os módulos novos desligados. Aditiva; não muda envio, intervalo nem política.
-- E1: atraso por tempo decorrido (72 h exatas entram) com o mesmo instante de corte no cartão, na lista, no total e na exportação.
-- E3: situação comprovada do aviso logo após receber ou entregar. Só leitura: não cria, não reenvia e não promete entrega.
-- =============================================================================

-- Instante de corte: o que a tela informou, nunca no futuro. Sem instante informado, o relógio do servidor.
create function app.report_cut(f jsonb) returns timestamptz language sql stable set search_path = '' as $$
  select least(coalesce(nullif(f->>'as_of', '')::timestamptz, app.now()), app.now()) - make_interval(hours => nullif(f->>'waiting_hours', '')::int)
$$;
-- Atrasada é uma coisa; poder receber novo aviso é outra. A segunda usa a mesma regra do botão "Enviar aviso".
create function app.report_notice(p public.packages) returns text language sql stable security definer set search_path = '' as $$
  select case when p.rejected_at is not null then 'recusada'
    when (app.package_reminder_next(p, 'painel')->>'next_at')::timestamptz <= app.now() then 'agora' else 'depois' end
$$;
revoke all on function app.report_cut(jsonb), app.report_notice(public.packages) from public, anon, authenticated;

create or replace function app.report_package_filters(f jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare k text; allowed text[] := array['block', 'unit', 'carrier', 'status', 'received_from', 'received_to', 'picked_from', 'picked_to',
  'operator', 'recipient', 'search', 'registered_via', 'pickup_method', 'waiting_hours', 'as_of', 'notice'];
begin
  if f is null then return '{}'::jsonb; end if;
  if jsonb_typeof(f) <> 'object' then raise exception 'Filtros inválidos.' using errcode = '22023'; end if;
  for k in select jsonb_object_keys(f) loop
    if not k = any (allowed) then raise exception 'Filtro desconhecido: %.', k using errcode = '22023'; end if;
    if jsonb_typeof(f->k) not in ('string', 'null') or length(coalesce(f->>k, '')) > 80 then
      raise exception 'Filtro inválido: %.', k using errcode = '22023';
    end if;
  end loop;
  perform (f->>'unit')::uuid, (f->>'operator')::uuid,
    (f->>'received_from')::date, (f->>'received_to')::date, (f->>'picked_from')::date, (f->>'picked_to')::date;
  if nullif(f->>'status', '') is not null and f->>'status' not in ('PENDENTES', 'PRE_REGISTRADA', 'RECEBIDA', 'ARMAZENADA', 'RETIRADA', 'CANCELADA', 'DEVOLVIDA', 'EXTRAVIADA') then
    raise exception 'Situação inválida.' using errcode = '22023';
  end if;
  if nullif(f->>'waiting_hours', '') is not null and (f->>'waiting_hours' !~ '^[0-9]{1,3}$' or (f->>'waiting_hours')::int not between 1 and 720) then
    raise exception 'Prazo inválido: informe de 1 a 720 horas.' using errcode = '22023';
  end if;
  if nullif(f->>'as_of', '') is not null and f->>'as_of' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:?[0-9]{2})$' then
    raise exception 'Instante de referência inválido.' using errcode = '22023';
  end if;
  if nullif(f->>'notice', '') is not null and (f->>'notice' not in ('agora', 'depois', 'recusada') or nullif(f->>'waiting_hours', '') is null) then
    raise exception 'Filtro de aviso inválido.' using errcode = '22023';
  end if;
  return f;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise exception 'Filtro com valor inválido (data ou identificador).' using errcode = '22023';
end $$;

-- As duas consultas ganham a mesma condição, no mesmo ponto. Se o texto vigente for outro, a migration para.
do $migration$
declare src text; needle text; repl text; cond text := E'\n       and (nullif(f->>''waiting_hours'', '''') is null or (app.occupies_space(p.status) and p.received_at <= (select app.report_cut(f))
            and (nullif(f->>''notice'', '''') is null or app.report_notice(p) = f->>''notice'')))';
begin
  src := replace(pg_get_functiondef('public.report_packages(uuid,jsonb,int,timestamptz,uuid)'::regprocedure), E'\r\n', E'\n');
  if position('app.report_cut' in src) = 0 then
    needle := E'\n       and (p_cursor_at is null or (p.received_at, p.id) < (p_cursor_at, p_cursor_id))';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de report_packages (filtro)'; end if;
    src := replace(src, needle, cond || needle);
    needle := 'p.courier_name,'; repl := 'p.courier_name, p.rejected_at, (app.occupies_space(p.status) and p.received_at <= app.now() - interval ''72 hours'') late,';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de report_packages (colunas)'; end if;
    execute replace(src, needle, repl);
  end if;
  src := replace(pg_get_functiondef('public.report_packages_summary(uuid,jsonb)'::regprocedure), E'\r\n', E'\n');
  if position('app.report_cut' in src) = 0 then
    needle := E'\n       and (nullif(f->>''search'', '''') is null or p.tracking_code';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de report_packages_summary (filtro)'; end if;
    src := replace(src, needle, cond || needle);
    needle := E'\n    ''total'', (select count(*) from base),';
    repl := E'\n    ''as_of'', least(coalesce(nullif(f->>''as_of'', '''')::timestamptz, app.now()), app.now()),'
      || E'\n    ''late'', case when nullif(f->>''waiting_hours'', '''') is not null then (select jsonb_build_object(''hours'', (f->>''waiting_hours'')::int, ''agora'', count(*) filter (where s = ''agora''), ''depois'', count(*) filter (where s = ''depois''), ''recusada'', count(*) filter (where s = ''recusada''))'
      || E'\n      from (select app.report_notice(p) s from public.packages p where p.tenant_id = p_tenant and p.id in (select id from base)) z) end,' || needle;
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de report_packages_summary (total)'; end if;
    execute replace(src, needle, repl);
  end if;
end $migration$;

-- E3. Por encomenda e canal: quantos estão na fila, aceitos pelo provedor, confirmados, com falha ou sem retorno.
-- Usa a mesma leitura de estágio de PP-10. Não devolve telefone, e-mail nem nome.
create function public.package_notice_status(p_tenant uuid, p_packages uuid[], p_event text default 'package_received') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_now timestamptz := app.now();
begin
  perform app.require(app.is_staff(p_tenant));
  if p_event not in ('package_received', 'package_picked_up') or coalesce(cardinality(p_packages), 0) not between 1 and 100 then
    raise exception 'Consulta inválida.' using errcode = '22023'; end if;
  return jsonb_build_object('as_of', v_now, 'items', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'registered_at', case when p_event = 'package_picked_up' then p.picked_up_at else p.received_at end,
      'release_at', case when p_event = 'package_received' and p.resident_release_at > v_now then p.resident_release_at end,
      'app', (select count(distinct n.user_id) from public.notifications n where n.tenant_id = p_tenant and n.package_id = p.id and n.kind = p_event),
      'channels', coalesce((select jsonb_agg(c.j order by c.o) from (
         select array_position(array['whatsapp', 'email', 'push'], x.channel) o, jsonb_build_object('channel', x.channel,
             'fila', count(*) filter (where x.stage in ('criado', 'tentando_de_novo')), 'enviado', count(*) filter (where x.stage = 'enviado'),
             'confirmado', count(*) filter (where x.stage in ('entregue', 'lido')), 'falha', count(*) filter (where x.stage = 'falha_final'),
             'sem_retorno', count(*) filter (where x.stage = 'sem_confirmacao'), 'desligado', count(*) filter (where x.stage = 'nao_enviado'),
             'next_at', min(x.next_attempt_at) filter (where x.stage in ('criado', 'tentando_de_novo') and x.next_attempt_at > v_now and x.next_attempt_at <> 'infinity')) j
           from (select j.channel, j.next_attempt_at, app.notice_stage(j) stage from public.notification_jobs j
                  where j.tenant_id = p_tenant and j.event = p_event and (j.ref_id = p.id::text or j.ref_id like p.id::text || ':%')) x
          group by x.channel) c), '[]'::jsonb)) order by p.received_at desc)
    from public.packages p where p.tenant_id = p_tenant and p.id = any (p_packages)), '[]'::jsonb));
end $$;
-- Consulta por encomenda sem varrer a fila inteira.
create index if not exists notification_jobs_ref_idx on public.notification_jobs (tenant_id, event, ref_id text_pattern_ops);
revoke all on function public.package_notice_status(uuid, uuid[], text) from public, anon;
grant execute on function public.package_notice_status(uuid, uuid[], text) to authenticated;

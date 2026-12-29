-- =============================================================================
-- Entrega 75 · ajustes achados nos 24 cenários e nas revisões independentes. Aditiva.
-- * Operação remota só é aceita com operador ativo e supervisão: antes, o aceite passava sem ninguém para atender.
-- =============================================================================
do $migration$
declare src text; needle text; repl text;
begin
  src := replace(pg_get_functiondef('app.setup_checks(uuid)'::regprocedure), E'\r\n', E'\n');
  if position('''central''' in src) = 0 then
    needle := ', ''sem-porteiro'')) t(n, k, l, o, w, p)';
    repl := ', ''sem-porteiro''), (9, ''central'', ''Central remota com operador e supervisão'', (select operation from public.setup_guides where tenant_id = p_tenant) is distinct from ''remota'' or (app.module_enabled(p_tenant, ''remote_operations'') and exists (select 1 from public.prime_operators o join public.tenant_memberships m on m.id = o.membership_id where o.tenant_id = p_tenant and m.status = ''active'')'
      || ' and exists (select 1 from public.remote_settings r join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = r.supervisor and m.status = ''active'' and m.role in (''admin'', ''porteiro'') where r.tenant_id = p_tenant)), ''Autorize ao menos um operador e escolha quem supervisiona a central.'', ''central-atendimento'')) t(n, k, l, o, w, p)';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de setup_checks'; end if;
    execute replace(src, needle, repl);
  end if;
  src := replace(pg_get_functiondef('app.setup_do(uuid,text,jsonb,uuid)'::regprocedure), E'\r\n', E'\n');
  if position('x->>''key'' = ''central''' in src) = 0 then
    needle := 'text(miss) x) || ''.''); end if;';
    repl := needle || ' if exists (select 1 from jsonb_array_elements(app.setup_checks(p_tenant)) x where x->>''key'' = ''central'' and not (x->>''ok'')::boolean) then perform app.ops_fail(''Operação remota exige operador autorizado e supervisão definidos antes do aceite.''); end if;';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de setup_do'; end if;
    execute replace(src, needle, repl);
  end if;
end $migration$;

-- * Reserva pela empresa em nome de unidade alheia; vaga de evento tomada por reserva comum; limite de setor só no planejador.
do $migration$
declare src text; needle text; repl text;
begin
  src := replace(pg_get_functiondef('app.booking_do(uuid,text,jsonb,uuid)'::regprocedure), E'\r\n', E'\n');
  if position('app.book_unit_ok' in src) = 0 then
    needle := '''Reserve pela sua unidade ou empresa.'');';
    repl := needle || ' perform app.require(app.book_unit_ok(p_tenant, u, co), ''Esta unidade não é sua nem da empresa.'');';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de booking_do (unidade)'; end if;
    src := replace(src, needle, repl);
    needle := 'n := coalesce(n, 0) + 1; why := app.booking_window(r, f, t);';
    repl := 'if r.kind = ''vaga'' and not st then perform app.ops_fail(''Vaga de visitante é reservada junto com o evento ou pela portaria.''); end if; ' || needle || ' if why is null and ex is null then why := app.sector_limit(p_tenant, r.sector_id, app.ops_n(d, ''people'', 0, 5000, 0)::int, f, t); end if;';
    if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de booking_do (vaga)'; end if;
    execute replace(src, needle, repl);
  end if;
end $migration$;
create function app.sector_limit(p_tenant uuid, p_sector uuid, p_people int, f timestamptz, t timestamptz) returns text language plpgsql stable security definer set search_path = '' as $$
declare l public.e75_sector_limits; n int; m int;
begin
  select * into l from public.e75_sector_limits where tenant_id = p_tenant and sector_id = p_sector; if not found or not app.module_enabled(p_tenant, 'event_planner') then return null; end if;
  select count(*), coalesce(sum(b.people), 0) into n, m from public.bookings b where b.id in (select coalesce(y.parent_id, y.id) from public.bookings y join public.booking_resources x on x.id = y.resource_id and x.sector_id = p_sector where y.tenant_id = p_tenant and y.state in ('pendente', 'confirmada') and y.starts_at < t and y.ends_at > f);
  return case when n + 1 > l.max_events then 'Limite de atividades do setor atingido neste período.' when l.max_people is not null and m + coalesce(p_people, 0) > l.max_people then 'Limite de pessoas do setor atingido neste período.' end;
end $$;
revoke all on function app.sector_limit(uuid, uuid, int, timestamptz, timestamptz) from public, anon, authenticated;

-- * Convite da empresa cai também quando quem aprovou deixa o condomínio, não só a empresa.
create or replace function app.pass_sponsored(p_pass uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pass_origins o join public.visitor_passes p on p.id = o.pass_id join public.companies c on c.id = o.origin_id and c.tenant_id = p.tenant_id and c.state = 'ativa'
    join public.company_people x on x.company_id = c.id and x.user_id = p.created_by and x.active join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = p.created_by and m.status = 'active'
    where o.pass_id = p_pass and o.origin_type = 'company' and o.ended_at is null)
$$;

-- * Módulo pausado ou vencido: cancelar, revogar, devolver e dar saída continuam (lista "always" da área). O papel é conferido igual e
--   a restrição por funcionário também. Módulo que o condomínio nunca contratou segue negado por inteiro.
create function app.ops_gate_do(p_tenant uuid, p_area text, p_action text) returns app.ops_areas language plpgsql stable security definer set search_path = '' as $$
declare a app.ops_areas;
begin
  select * into a from app.ops_areas where area = p_area;
  if found and p_action = any (a.always) and not app.module_enabled(p_tenant, a.module_key) and exists (select 1 from public.tenant_module_entitlements where tenant_id = p_tenant and module_key = a.module_key)
     and exists (select 1 from public.tenants where id = p_tenant and status = 'active')
     and not exists (select 1 from public.tenant_module_denials x join public.tenant_memberships m on m.id = x.membership_id where x.tenant_id = p_tenant and x.module_key = a.module_key and m.user_id = auth.uid() and m.status = 'active') then
    perform app.require(case a.audience when 'admin' then app.is_admin(p_tenant) when 'staff' then app.is_staff(p_tenant) else app.is_staff(p_tenant) or app.has_role(p_tenant, array['morador']) end);
    return a;
  end if;
  return app.ops_gate(p_tenant, p_area);
end $$;
revoke all on function app.ops_gate_do(uuid, text, text) from public, anon, authenticated;
do $migration$
declare src text := replace(pg_get_functiondef('public.ops_do(uuid,text,text,uuid,jsonb)'::regprocedure), E'\r\n', E'\n'); needle text := 'a app.ops_areas := app.ops_gate(p_tenant, p_area);';
begin
  if position('app.ops_gate_do(' in src) > 0 then return; end if;
  if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de ops_do'; end if;
  execute replace(src, needle, 'a app.ops_areas := app.ops_gate_do(p_tenant, p_area, p_action);');
end $migration$;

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

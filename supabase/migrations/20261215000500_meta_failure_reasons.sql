-- Motivo da falha informado pela Meta (código + título, sem a mensagem bruta) e lista para o síndico corrigir cadastros.
alter table app.meta_package_dispatch
  add column error_code int check (error_code is null or error_code between 0 and 999999),
  add column error_title text check (error_title is null or length(error_title) <= 200);

-- Servidor (webhook assinado): grava o motivo só para o aviso deste número comercial.
create function public.meta_package_fail_reason(p_phone_id text, p_wamid text, p_code int, p_title text) returns void
language sql security definer set search_path = '' as $$
  update app.meta_package_dispatch set error_code = p_code, error_title = nullif(left(btrim(coalesce(p_title, '')), 200), '')
   where wamid = p_wamid and phone_id = p_phone_id and receipt = 'failed'
$$;
revoke all on function public.meta_package_fail_reason(text, text, int, text) from public, anon, authenticated;
grant execute on function public.meta_package_fail_reason(text, text, int, text) to service_role;

-- Síndico: falhas dos últimos 7 dias por motivo e as mais recentes (unidade + final do celular) para conferir o cadastro.
do $$
declare src text; needle text := '''failed'', count(*) filter (where d.receipt = ''failed'')';
begin
  src := pg_get_functiondef('public.meta_channel_status(uuid)'::regprocedure);
  if (length(src) - length(replace(src, needle, ''))) / length(needle) <> 1 then
    raise exception 'Definição inesperada: meta_channel_status';
  end if;
  execute replace(src, needle, needle || ',
      ''failures'', (select coalesce(jsonb_agg(f order by f.at desc), ''[]''::jsonb) from (
          select distinct on (j.recipient) coalesce(nullif(concat_ws('' '', u.block, u.label), ''''), ''Unidade'') unit,
            right(regexp_replace(j.recipient, ''\D'', '''', ''g''), 4) phone_end, f2.error_code code, f2.error_title title, f2.created_at at
            from app.meta_package_dispatch f2
            join public.notification_jobs j on j.id = f2.job_id
            left join public.resident_contacts rc on rc.tenant_id = j.tenant_id and rc.phone = j.recipient and rc.active
            left join public.units u on u.id = rc.unit_id
           where f2.tenant_id = p_tenant and f2.receipt = ''failed'' and f2.created_at > now() - interval ''7 days''
           order by j.recipient, f2.created_at desc limit 20) f)');
end $$;

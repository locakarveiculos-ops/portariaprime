-- Canal oficial pode ser ativado antes da aprovação dos modelos: o autoatendimento (respostas ao morador, sem modelo)
-- já funciona; cada aviso só sai quando o modelo dele estiver APROVADO. O servidor confere os modelos na Meta
-- periodicamente (meta_channel_sync_templates) e liga/desliga cada aviso conforme a aprovação.
-- Sem modelo, o aviso é encerrado como "disabled" (não fica guardado para sair depois).

alter table app.meta_package_channels alter column arrival_template drop not null, alter column reminder_template drop not null;

do $$
declare r record; src text;
begin
  for r in select * from (values
    ('public.platform_meta_channel_set(uuid,text,text,text,jsonb,text,text)',
     'if coalesce(t ->> ''package_received'', '''') = '''' or coalesce(t ->> ''package_reminder'', '''') = '''' then
    raise exception ''Os modelos de chegada e de lembrete precisam estar aprovados pela Meta.'' using errcode = ''P0001'';
  end if;',
     ''),
    ('public.platform_meta_channel_set(uuid,text,text,text,jsonb,text,text)',
     'values (p_tenant, p_phone_id, t ->> ''package_received'', t ->> ''package_reminder'',',
     'values (p_tenant, p_phone_id, nullif(t ->> ''package_received'', ''''), nullif(t ->> ''package_reminder'', ''''),'),
    ('public.meta_channel_status(uuid)',
     'jsonb_build_object(''active'', true, ''display_phone'', c.display_phone,',
     'jsonb_build_object(''active'', true, ''consent_mode'', c.consent_mode, ''display_phone'', c.display_phone,')
  ) as rules(fn, needle, replacement) loop
    src := pg_get_functiondef(r.fn::regprocedure);
    if (length(src) - length(replace(src, r.needle, ''))) / length(r.needle) <> 1 then
      raise exception 'Definição inesperada: %', r.fn;
    end if;
    execute replace(src, r.needle, r.replacement);
  end loop;
end $$;

-- Servidor: canais a conferir (conta, nome e endereço do condomínio para montar os textos esperados).
create function public.meta_channels_for_sync() returns table(tenant_id uuid, waba_id text, name text, slug text)
language sql stable security definer set search_path = '' as $$
  select c.tenant_id, c.waba_id, t.name, t.slug from app.meta_package_channels c join public.tenants t on t.id = c.tenant_id
   where c.waba_id is not null and t.status = 'active'
$$;

-- Servidor: grava exatamente os modelos APROVADOS (null = aviso desligado). Audita só quando muda.
create function public.meta_channel_sync_templates(p_tenant uuid, p_templates jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare old app.meta_package_channels; v app.meta_package_channels; t jsonb := coalesce(p_templates, '{}'::jsonb); k text;
begin
  foreach k in array array['package_received','package_reminder','package_picked_up','access_received','access_approved','access_rejected'] loop
    if t ->> k is not null and t ->> k !~ '^[a-z0-9_]{1,128}$' then raise exception 'Modelo inválido.' using errcode = '22023'; end if;
  end loop;
  select * into old from app.meta_package_channels where tenant_id = p_tenant for update;
  if not found then return false; end if;
  update app.meta_package_channels set arrival_template = t ->> 'package_received', reminder_template = t ->> 'package_reminder',
    picked_up_template = t ->> 'package_picked_up', access_received_template = t ->> 'access_received',
    access_approved_template = t ->> 'access_approved', access_rejected_template = t ->> 'access_rejected'
   where tenant_id = p_tenant returning * into v;
  if to_jsonb(v) = to_jsonb(old) then return false; end if;
  perform app.audit(p_tenant, 'platform.meta_templates_synced', 'tenant', p_tenant::text,
    jsonb_build_object('before', to_jsonb(old), 'after', to_jsonb(v)));
  return true;
end $$;

revoke all on function public.meta_channels_for_sync(), public.meta_channel_sync_templates(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.meta_channels_for_sync(), public.meta_channel_sync_templates(uuid, jsonb) to service_role;

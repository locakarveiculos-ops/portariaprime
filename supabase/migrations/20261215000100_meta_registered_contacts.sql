-- Canal oficial (Meta): modo "registered" decidido pela administração da plataforma.
-- Avisa todo contato do condomínio com WhatsApp ligado, sem exigir mensagem de autorização.
-- Continua valendo: preferência do contato (notification_allowed), corte de ativação, 1 hora, e SAIR/STOP.
-- Nenhum registro de consentimento é criado ou alterado aqui.

alter table app.meta_package_channels drop constraint if exists meta_package_channels_consent_mode_check;
alter table app.meta_package_channels add constraint meta_package_channels_consent_mode_check
  check (consent_mode in ('explicit', 'registered'));

do $$
declare r record; src text;
begin
  for r in select * from (values
    ('public.meta_package_route(uuid)',
     'or not exists (select 1 from app.meta_package_consents where tenant_id = j.tenant_id and phone = v_phone
                    and revoked_at is null and granted_at <= j.created_at) then',
     'or (c.consent_mode = ''explicit'' and not exists (select 1 from app.meta_package_consents where tenant_id = j.tenant_id and phone = v_phone
                    and revoked_at is null and granted_at <= j.created_at))
     -- SAIR/STOP vale em qualquer modo.
     or exists (select 1 from app.meta_package_consents where tenant_id = j.tenant_id and phone = v_phone and revoked_at is not null) then'),
    ('public.platform_meta_channel_set(uuid,text,text,text,jsonb,text,text)',
     'if p_consent_mode is distinct from ''explicit'' then raise exception ''Exigido aceite explícito.'' using errcode = ''22023''; end if;',
     'if p_consent_mode is null or p_consent_mode not in (''explicit'', ''registered'') then raise exception ''Modo de envio inválido.'' using errcode = ''22023''; end if;'),
    -- O link "Autorizar avisos" só aparece quando o condomínio exige a autorização.
    ('public.meta_notice_number(text)',
     'where t.slug=p_slug and t.status=''active''',
     'where t.slug=p_slug and t.status=''active'' and c.consent_mode=''explicit''')
  ) as rules(fn, needle, replacement) loop
    src := pg_get_functiondef(r.fn::regprocedure);
    if (length(src) - length(replace(src, r.needle, ''))) / length(r.needle) <> 1 then
      raise exception 'Definição inesperada: %', r.fn;
    end if;
    execute replace(src, r.needle, r.replacement);
  end loop;
end $$;

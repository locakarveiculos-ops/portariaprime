-- Confirmação de retirada por WhatsApp opcional por condomínio (cada aviso oficial é cobrado pela Meta).
-- Padrão ligado: nada muda para quem não alterar. E-mail, notificação no app e central seguem iguais.
alter table public.tenant_settings add column if not exists notify_whatsapp_pickup boolean not null default true;
comment on column public.tenant_settings.notify_whatsapp_pickup is 'Envia também por WhatsApp a confirmação de retirada (package_picked_up).';

do $$
declare
  f constant regprocedure := 'app.enqueue_package_notifications_ref(public.packages,text,text)'::regprocedure;
  needle constant text := 'if coalesce(s.notify_whatsapp, true) and app.has_feature(p_pkg.tenant_id, ''whatsapp'') then';
  src text := pg_get_functiondef(f);
begin
  if position('notify_whatsapp_pickup' in src) > 0 then return; end if;
  if (length(src) - length(replace(src, needle, ''))) / length(needle) <> 1 then
    raise exception 'definição inesperada: %', f;
  end if;
  execute replace(src, needle, 'if coalesce(s.notify_whatsapp, true) and (p_event <> ''package_picked_up'' or coalesce(s.notify_whatsapp_pickup, true))
     and app.has_feature(p_pkg.tenant_id, ''whatsapp'') then');
end $$;

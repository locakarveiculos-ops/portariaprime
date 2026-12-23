-- Ritmo do WhatsApp por canal: o oficial da Meta (instância "meta-...") envia até 10 avisos a cada 60 segundos por número;
-- o não oficial continua em 1 por minuto. O limite de 1 foi criado para o canal não oficial (risco de bloqueio).
-- A vaga continua atômica no banco e um envio por vez; mudam só a abertura e o encerramento dela. Com menos de 10 no minuto,
-- a próxima vaga abre na hora; no 10º, abre 60 s depois do primeiro. whatsapp_pace_claim, a fila e a passada leve não mudam.
alter table public.whatsapp_pacing add column if not exists window_started_at timestamptz;
alter table public.whatsapp_pacing add column if not exists window_count int not null default 0;

create or replace function public.package_whatsapp_slot_begin(p_instance text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare token uuid := gen_random_uuid();
begin
  if not public.whatsapp_pace_claim(p_instance) then return null; end if;
  update public.whatsapp_pacing set slot_token = token, slot_started_at = clock_timestamp(),
    last_at = clock_timestamp() + interval '45 seconds',
    window_count = case when window_started_at > clock_timestamp() - interval '60 seconds' then window_count + 1 else 1 end,
    window_started_at = case when window_started_at > clock_timestamp() - interval '60 seconds' then window_started_at else clock_timestamp() end
   where instance = p_instance;
  return token;
end $$;

create or replace function public.package_whatsapp_slot_finish(p_instance text, p_token uuid) returns void
language sql security definer set search_path = '' as $$
  update public.whatsapp_pacing set slot_token = null,
    last_at = case
      when p_instance like 'meta-%' and window_count < 10 then clock_timestamp() - interval '61 seconds'
      when p_instance like 'meta-%' then window_started_at
      else greatest(coalesce(slot_started_at, clock_timestamp()), clock_timestamp() - interval '50 seconds') end
   where instance = p_instance and slot_token = p_token
$$;
revoke all on function public.package_whatsapp_slot_begin(text), public.package_whatsapp_slot_finish(text, uuid) from public, anon, authenticated;
grant execute on function public.package_whatsapp_slot_begin(text), public.package_whatsapp_slot_finish(text, uuid) to service_role;

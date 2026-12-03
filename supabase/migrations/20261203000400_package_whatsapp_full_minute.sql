-- Mesmo relógio para todos os workers, uma linha por instância Evolution.
-- Preserva as reservas existentes e a assinatura usada por workers da versão anterior.
alter table public.whatsapp_pacing add column slot_token uuid;
create or replace function public.whatsapp_pace_claim(p_instance text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  insert into public.whatsapp_pacing(instance,last_at) values(p_instance,now())
  on conflict(instance) do update set last_at=excluded.last_at, slot_token=null
    where public.whatsapp_pacing.last_at <= excluded.last_at - interval '60 seconds';
  return found;
end $$;

-- A reserva cobre também o tempo entre a RPC e o POST ao provedor. Se o worker morrer,
-- só libera outra tentativa 60 s após o fim da janela de despacho (45 s).
create function public.package_whatsapp_slot_begin(p_instance text) returns uuid
language plpgsql security definer set search_path='' as $$
declare token uuid := gen_random_uuid();
begin
  if not public.whatsapp_pace_claim(p_instance) then return null; end if;
  update public.whatsapp_pacing set slot_token=token, last_at=clock_timestamp()+interval '45 seconds' where instance=p_instance;
  return token;
end $$;

-- Na operação normal, o minuto começa após a resposta do provedor, inclusive falha ou timeout.
-- Um worker atrasado nunca encurta a reserva de outro.
create function public.package_whatsapp_slot_finish(p_instance text, p_token uuid) returns void
language sql security definer set search_path='' as $$
  update public.whatsapp_pacing set slot_token=null,last_at=clock_timestamp() where instance=p_instance and slot_token=p_token
$$;
revoke all on function public.package_whatsapp_slot_begin(text), public.package_whatsapp_slot_finish(text,uuid) from public,anon,authenticated;
grant execute on function public.package_whatsapp_slot_begin(text), public.package_whatsapp_slot_finish(text,uuid) to service_role;

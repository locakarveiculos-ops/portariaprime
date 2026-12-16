-- Recuperação de senha pelo servidor (link gerado no Auth + e-mail pelo mesmo envio dos avisos: Resend com Brevo
-- de reserva). Antes dependia só do SMTP do Supabase Auth (Resend), que parava ao atingir a cota diária.
-- Limite por e-mail e por IP (hash, sem guardar o endereço) para evitar abuso e enumeração. Só o servidor usa.
create table if not exists app.password_recovery_requests (
  id bigint generated always as identity primary key,
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  source text not null check (source in ('self', 'tenant_admin', 'platform')),
  created_at timestamptz not null default now()
);
create index if not exists password_recovery_requests_email_idx on app.password_recovery_requests (email_hash, created_at desc);
create index if not exists password_recovery_requests_ip_idx on app.password_recovery_requests (ip_hash, created_at desc);
revoke all on app.password_recovery_requests from public, anon, authenticated;

-- true = pode enviar (registra a tentativa). Morador: 3 por e-mail e 10 por IP por hora; envio pela administração:
-- 5 por e-mail por hora. Registros com mais de 7 dias são apagados aqui mesmo.
create or replace function public.password_recovery_allow(p_email_hash text, p_ip_hash text, p_source text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_email int; v_ip int; v_max int := 3;
begin
  if p_source not in ('self', 'tenant_admin', 'platform') then raise exception 'Origem inválida.' using errcode = '22023'; end if;
  delete from app.password_recovery_requests where created_at < now() - interval '7 days';
  select count(*) into v_email from app.password_recovery_requests where email_hash = p_email_hash and created_at > now() - interval '1 hour';
  select count(*) into v_ip from app.password_recovery_requests where ip_hash = p_ip_hash and source = 'self' and created_at > now() - interval '1 hour';
  -- (CASE dentro do IF confunde o parser do plpgsql com o THEN; o limite vai numa variável.)
  if p_source <> 'self' then v_max := 5; end if;
  if v_email >= v_max or (p_source = 'self' and v_ip >= 10) then return false; end if;
  insert into app.password_recovery_requests (email_hash, ip_hash, source) values (p_email_hash, p_ip_hash, p_source);
  return true;
end $$;
revoke all on function public.password_recovery_allow(text, text, text) from public, anon, authenticated;
grant execute on function public.password_recovery_allow(text, text, text) to service_role;

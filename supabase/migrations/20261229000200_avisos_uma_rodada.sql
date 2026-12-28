-- Lembrete de encomenda: uma rodada por decisão, seja do agendador, do painel do síndico ou do assistente de WhatsApp.
-- Antes, cada caminho olhava um registro diferente: o automático saía e o síndico (ou o assistente) repetia segundos depois.
-- * Regra única em app.package_reminder_next, lida depois de travar a encomenda. Os três caminhos travam a mesma linha.
-- * Painel: 24 horas desde o último lembrete, automático ou manual. A primeira vez continua em 72 horas de portaria.
-- * Assistente: 30 minutos desde qualquer lembrete e 24 horas depois de um automático (proposta a validar no piloto).
-- * Automático: intervalo, janela e limite do condomínio, sem mudança. Aviso manual reinicia a espera e não gasta rodada.
-- * Sem destinatário válido não há rodada: nada é contado e a espera não começa.
-- Aditiva. Assinaturas, permissões, referências ('<pacote>:1..10' automático, '<pacote>:50..99' manual) e teto de 50 mantidos.

-- last_at continua sendo a base da espera (qualquer origem). last_auto_at guarda só o último automático comprovado.
alter table public.package_reminders add column if not exists last_auto_at timestamptz;
comment on column public.package_reminders.last_auto_at is 'Último lembrete automático comprovado. Nulo = nenhum, ou origem desconhecida em registro anterior a 29/12/2026.';

-- Histórico: só o que a fila comprova (referência 1 a 49 = agendador). Registro sem prova fica nulo; para ele vale a espera
-- comum de 30 minutos no assistente e de 24 horas no painel, que não dependem da origem.
update public.package_reminders pr set last_auto_at = j.at
  from (select tenant_id, split_part(ref_id, ':', 1)::uuid package_id, max(created_at) at from public.notification_jobs
         where event = 'package_reminder' and ref_id ~ '^[0-9a-f-]{36}:[0-9]{1,2}$' and split_part(ref_id, ':', 2)::int < 50 group by 1, 2) j
 where pr.last_auto_at is null and pr.sent > 0 and j.tenant_id = pr.tenant_id and j.package_id = pr.package_id and j.at <= pr.last_at;
-- Reenvio do assistente anterior a esta versão não contava para o automático: passa a contar.
insert into public.package_reminders as pr (tenant_id, package_id, sent, last_at)
select a.tenant_id, a.package_id, 0, a.last_at from public.assistant_resends a
on conflict (package_id) do update set last_at = greatest(pr.last_at, excluded.last_at) where pr.last_at < excluded.last_at;

-- Quem receberia: mesma regra da fila (contato ativo e autorizado, ou morador ativo com aplicativo).
create or replace function app.package_reminder_app_count(p_tenant uuid, p_unit uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(distinct um.user_id)::int from public.unit_memberships um
    join public.tenant_memberships m on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
   where um.tenant_id = p_tenant and um.unit_id = p_unit and um.status = 'active'
$$;
create or replace function app.package_reminder_has_target(p_tenant uuid, p_unit uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.package_reminder_app_count(p_tenant, p_unit) > 0 or exists (
    select 1 from public.resident_contacts c left join public.tenant_settings s on s.tenant_id = c.tenant_id
     where c.tenant_id = p_tenant and c.unit_id = p_unit and c.active
       and ((c.notify_email and c.email is not null and coalesce(s.notify_email, true))
         or (c.notify_whatsapp and c.phone is not null and coalesce(s.notify_whatsapp, true) and app.has_feature(p_tenant, 'whatsapp')))
       and (c.user_id is null or exists (select 1 from public.unit_memberships um join public.tenant_memberships m
             on m.tenant_id = um.tenant_id and m.user_id = um.user_id and m.role = 'morador' and m.status = 'active'
           where um.tenant_id = c.tenant_id and um.unit_id = c.unit_id and um.user_id = c.user_id and um.status = 'active')))
$$;

-- Regra única das ações humanas: último lembrete, origem dele e quando a ação volta a valer.
create or replace function app.package_reminder_next(p public.packages, p_origin text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_human timestamptz; v_any timestamptz; v_auto timestamptz; v_next timestamptz;
begin
  select last_at into v_human from public.assistant_resends where tenant_id = p.tenant_id and package_id = p.id;
  select last_at, last_auto_at into v_any, v_auto from public.package_reminders where tenant_id = p.tenant_id and package_id = p.id;
  v_any := greatest(v_any, v_human, v_auto);
  v_next := case p_origin
    when 'painel' then greatest(p.received_at + interval '72 hours', p.resident_release_at, v_any + interval '24 hours')
    when 'assistente' then greatest(p.received_at, v_any + interval '30 minutes', v_auto + interval '24 hours') end;
  if v_next is null then raise exception 'Origem de lembrete inválida.' using errcode = '22023'; end if;
  return jsonb_build_object('last_at', v_any, 'next_at', v_next, 'origin',
    case when v_any is null then null when v_any = v_auto then 'automatico' when v_any = v_human then 'manual' else 'desconhecida' end);
end $$;

-- Envio humano: trava a encomenda, relê o estado, decide e cria uma rodada. Nada externo acontece aqui.
create or replace function app.package_human_reminder(p_tenant uuid, p_package uuid, p_origin text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v public.packages; v_now timestamptz := app.now(); s jsonb; v_next timestamptz; v_last timestamptz; v_tz text; v_n int; v_ref text; v_jobs int; v_app int; r jsonb;
begin
  select * into v from public.packages where tenant_id = p_tenant and id = p_package for update;
  if not found then raise exception 'Encomenda não encontrada.' using errcode = 'P0002'; end if;
  if not app.occupies_space(v.status) then raise exception 'Esta encomenda não aguarda mais retirada.' using errcode = 'P0001'; end if;
  if v.rejected_at is not null then raise exception 'O morador recusou esta encomenda. Resolva a recusa antes de avisar.' using errcode = 'P0001'; end if;
  s := app.package_reminder_next(v, p_origin); v_next := (s->>'next_at')::timestamptz; v_last := (s->>'last_at')::timestamptz;
  if v_next > v_now then
    select timezone into v_tz from public.tenants where id = p_tenant;
    if p_origin = 'painel' and v.received_at > v_now - interval '72 hours' then
      raise exception 'O aviso fica disponível quando a encomenda completa 72 horas na portaria.' using errcode = 'P0001'; end if;
    if p_origin = 'painel' and v.resident_release_at > v_now then
      raise exception 'A encomenda mudou de unidade há pouco. Aguarde a liberação ao morador.' using errcode = 'P0001'; end if;
    if p_origin = 'assistente' and s->>'origin' <> 'automatico' and v_last > v_now - interval '30 minutes' then
      raise exception 'Aviso desta encomenda já reenviado há menos de 30 minutos.' using errcode = 'P0001'; end if;
    raise exception 'Esta encomenda já foi avisada em %. Um novo aviso pode sair a partir de %.',
      to_char(v_last at time zone v_tz, 'DD/MM "às" HH24:MI'), to_char(v_next at time zone v_tz, 'DD/MM "às" HH24:MI') using errcode = 'P0001';
  end if;
  insert into public.assistant_resends as a (tenant_id, package_id, n, last_at) values (p_tenant, v.id, 1, v_now)
  on conflict (package_id) do update set n = a.n + 1, last_at = v_now returning n into v_n;
  if v_n > 50 then raise exception 'Limite de avisos manuais desta encomenda atingido.' using errcode = 'P0001'; end if;
  insert into public.package_reminders as pr (tenant_id, package_id, sent, last_at) values (p_tenant, v.id, 0, v_now)
  on conflict (package_id) do update set last_at = v_now; -- reinicia a espera do automático sem gastar rodada
  v_ref := v.id::text || ':' || (49 + v_n)::text;
  v_app := app.package_reminder_app_count(p_tenant, v.unit_id);
  v_jobs := app.enqueue_package_notifications_ref(v, 'package_reminder', v_ref);
  if v_jobs = 0 and v_app = 0 then -- desfaz tudo: sem destinatário não houve rodada
    raise exception 'Nenhum morador desta unidade tem contato ou aplicativo para receber o aviso.' using errcode = 'P0001'; end if;
  select jsonb_build_object('app', v_app, 'at', v_now, 'jobs', v_jobs, 'whatsapp', count(*) filter (where channel = 'whatsapp'),
      'email', count(*) filter (where channel = 'email'), 'push', count(*) filter (where channel = 'push')) into r
    from public.notification_jobs where tenant_id = p_tenant and event = 'package_reminder' and ref_id = v_ref;
  return r;
end $$;

create or replace function public.package_notice_send(p_tenant uuid, p_package uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  perform app.require(app.is_admin(p_tenant), 'Somente a administração do condomínio pode enviar este aviso.');
  r := app.package_human_reminder(p_tenant, p_package, 'painel');
  perform app.audit(p_tenant, 'package.notice_sent', 'package', p_package::text, r - 'at' - 'jobs');
  return r - 'jobs';
end $$;

create or replace function app.assistant_resend(p_tenant uuid, p_package uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform app.require(app.is_staff(p_tenant));
  return jsonb_build_object('jobs', app.package_human_reminder(p_tenant, p_package, 'assistente')->'jobs');
end $$;

-- Elegibilidade calculada aqui, para a tela não refazer a regra. manual_at repete last_at para abas abertas com a versão anterior.
create or replace function public.package_notice_state(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_now timestamptz := app.now();
begin
  perform app.require(app.is_admin(p_tenant));
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'last_at', x.s->'last_at', 'manual_at', x.s->'last_at', 'origin', x.s->'origin',
      'next_at', x.s->'next_at', 'can_send', (x.s->>'next_at')::timestamptz <= v_now))
    from (select p.id, app.package_reminder_next(p, 'painel') s from public.packages p
           where p.tenant_id = p_tenant and app.occupies_space(p.status) and p.rejected_at is null and p.received_at <= v_now - interval '72 hours') x), '[]'::jsonb);
end $$;

-- Agendador: mesma seleção, intervalo, janela e limite. Muda só: ignora quem não tem destinatário, marca a origem e desfaz a
-- rodada que não criou aviso nenhum. "skip locked" deixa para a próxima passada a encomenda que alguém está avisando agora.
create or replace function public.enqueue_package_reminders(p_limit int default 200) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r record; v public.packages; v_now timestamptz := app.now(); v_n int; v_round int; v_jobs int := 0; v_pk int := 0;
begin
  for r in
    select p.id, p.tenant_id, s.reminder_interval_hours iv, s.reminder_max mx
      from public.tenant_settings s
      join public.tenants t on t.id = s.tenant_id and t.status = 'active'
      join public.packages p on p.tenant_id = s.tenant_id and app.occupies_space(p.status)
      left join public.package_reminders pr on pr.package_id = p.id
     where s.reminder_enabled and p.rejected_at is null and (p.resident_release_at is null or p.resident_release_at <= v_now)
       and extract(hour from v_now at time zone t.timezone) >= s.reminder_start_hour
       and extract(hour from v_now at time zone t.timezone) < s.reminder_end_hour
       and p.received_at <= v_now - make_interval(hours => s.reminder_after_hours)
       and (pr.package_id is null or (pr.sent < s.reminder_max and pr.last_at <= v_now - make_interval(hours => s.reminder_interval_hours)))
       and app.package_reminder_has_target(p.tenant_id, p.unit_id)
     order by p.received_at
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)
     for update of p skip locked
  loop
    begin
      v_n := null;
      insert into public.package_reminders as pr (tenant_id, package_id, sent, last_at, last_auto_at) values (r.tenant_id, r.id, 1, v_now, v_now)
      on conflict (package_id) do update set sent = pr.sent + 1, last_at = v_now, last_auto_at = v_now
        where pr.sent < r.mx and pr.last_at <= v_now - make_interval(hours => r.iv)
      returning sent into v_n;
      if v_n is null then continue; end if;
      select * into v from public.packages where id = r.id;
      v_round := app.enqueue_package_notifications_ref(v, 'package_reminder', r.id::text || ':' || v_n);
      if v_round = 0 and app.package_reminder_app_count(r.tenant_id, v.unit_id) = 0 then raise exception using errcode = 'PP001'; end if;
      v_pk := v_pk + 1; v_jobs := v_jobs + v_round;
    exception when sqlstate 'PP001' then null; -- rodada vazia: contador e espera voltam ao que eram
    end;
  end loop;
  return jsonb_build_object('packages', v_pk, 'jobs', v_jobs);
end $$;

-- Lote do assistente: itens sempre na mesma ordem, para dois lotes simultâneos não se travarem. Resultado continua por item.
do $migration$
declare src text := replace(pg_get_functiondef('public.assistant_confirm(uuid,uuid)'::regprocedure), E'\r\n', E'\n');
  needle text := 'for v_id in select jsonb_array_elements_text(a->''package_ids'') limit 20 loop'; repl text := 'for v_id in select x from jsonb_array_elements_text(a->''package_ids'') x order by x limit 20 loop';
begin
  if position(repl in src) > 0 then return; end if;
  if (length(src) - length(replace(src, needle, ''))) <> length(needle) then raise exception 'Versão inesperada de assistant_confirm'; end if;
  execute replace(src, needle, repl);
end $migration$;

revoke all on function app.package_reminder_app_count(uuid, uuid), app.package_reminder_has_target(uuid, uuid), app.package_reminder_next(public.packages, text),
  app.package_human_reminder(uuid, uuid, text), app.assistant_resend(uuid, uuid), public.enqueue_package_reminders(int) from public, anon, authenticated;
grant execute on function public.enqueue_package_reminders(int) to service_role;
revoke all on function public.package_notice_send(uuid, uuid), public.package_notice_state(uuid) from public, anon;
grant execute on function public.package_notice_send(uuid, uuid), public.package_notice_state(uuid) to authenticated;

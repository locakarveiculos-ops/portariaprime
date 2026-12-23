-- Espera do morador (tenant_settings.resident_release_minutes, padrão 60 min) também quando a encomenda muda de unidade.
-- Antes, o prazo contava só do recebimento: redirecionar, destinar ou corrigir uma encomenda registrada há mais de uma hora
-- avisava a unidade nova e liberava o QR na mesma hora. Agora o prazo recomeça para a unidade nova, em todos os canais, no app
-- e no QR, porque todos já consultam packages.resident_release_at. Nada muda no recebimento nem em encomendas já finalizadas.
create or replace function app.restamp_package_release() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.unit_id is not null and new.unit_id is distinct from old.unit_id and app.occupies_space(new.status) then
    new.resident_release_at := app.now() + make_interval(mins => coalesce((select resident_release_minutes from public.tenant_settings where tenant_id = new.tenant_id), 60));
  end if;
  return new;
end $$;
revoke all on function app.restamp_package_release() from public, anon, authenticated;
drop trigger if exists packages_restamp_release on public.packages;
create trigger packages_restamp_release before update of unit_id on public.packages for each row execute function app.restamp_package_release();

-- Fila de WhatsApp em ordem de chegada. Os avisos sem vaga no minuto voltavam todos com o mesmo horário e o próximo era
-- escolhido pelo id (aleatório): uma encomenda das 13:04 saiu às 15:48, depois de outras mais novas. O desempate agora é a
-- hora em que o aviso foi criado (5 microssegundos por segundo de idade: no máximo 0,5 s; não altera o ritmo por minuto).
do $$
declare d text := pg_get_functiondef('public.package_whatsapp_requeue(uuid,text)'::regprocedure);
  n text := '+ interval ''60 seconds'')';
  r text := '+ interval ''60 seconds'')
      + interval ''5 microseconds'' * (86400 - least(greatest(extract(epoch from now() - j.created_at), 0), 86400))';
begin
  if position('microseconds' in d) > 0 then return; end if;
  if (length(d) - length(replace(d, n, ''))) / length(n) <> 1 then raise exception 'Definição inesperada: package_whatsapp_requeue'; end if;
  execute replace(d, n, r);
end $$;

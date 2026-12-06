-- Exceção temporária por condomínio. Sem linha vigente, permanece a regra de 12h.
create table app.porter_shift_windows (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at)
);
revoke all on app.porter_shift_windows from public,anon,authenticated;

alter table public.porter_shifts drop constraint porter_shifts_check,
  add constraint porter_shifts_check check (expires_at > started_at and expires_at <= started_at + interval '168 hours');

create function app.stamp_porter_shift_expiry() returns trigger
language plpgsql security definer set search_path='' as $$
declare cutoff timestamptz;
begin
  select ends_at into cutoff from app.porter_shift_windows
   where tenant_id=new.tenant_id and starts_at<=new.started_at and ends_at>new.started_at;
  new.expires_at := case when cutoff is null then new.started_at + interval '12 hours'
    else least(new.started_at + interval '168 hours',cutoff) end;
  return new;
end $$;
revoke all on function app.stamp_porter_shift_expiry() from public,anon,authenticated;
create trigger porter_shift_expiry before insert on public.porter_shifts
for each row execute function app.stamp_porter_shift_expiry();

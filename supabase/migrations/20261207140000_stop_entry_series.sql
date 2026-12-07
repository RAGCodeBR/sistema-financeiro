-- A permanent cutoff also protects against projections sent by an older tab.
create table public.entry_series_stops (
  series_id uuid primary key,
  stop_date date not null
);
alter table public.entry_series_stops enable row level security;
revoke all on public.entry_series_stops from public, anon, authenticated;
grant select on public.entry_series_stops to authenticated;
create policy "visible series stops" on public.entry_series_stops for select to authenticated
  using (exists (select 1 from public.entries e where e.series_id = entry_series_stops.series_id));

create function public.guard_stopped_entry_series() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.series_id is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.series_id::text, 0));
  if exists (select 1 from public.entry_series_stops s
             where s.series_id = new.series_id and new.date >= s.stop_date) then
    if tg_op = 'INSERT' or new.status <> 'realizado' then
      raise exception 'Esta série foi encerrada para esse vencimento.';
    end if;
  end if;
  return new;
end $$;
-- AFTER distinguishes an actual insertion from an upsert of a retained paid row.
create trigger guard_stopped_entry_series after insert or update on public.entries
for each row execute function public.guard_stopped_entry_series();

create function public.stop_entry_series(p_entry_id uuid, p_expected_date date)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  target public.entries%rowtype;
  cutoff date;
  removed uuid[];
begin
  select * into target from public.entries where id = p_entry_id;
  if target.series_id is null or auth.uid() is null then
    raise exception 'Lançamento indisponível.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(target.series_id::text, 0));
  if not exists (select 1 from public.entries where id = target.id and series_id = target.series_id
                 and date = p_expected_date) then
    raise exception 'O lançamento mudou. Atualize a página.';
  end if;
  -- A series can span centres after individual edits. Never partially stop a series.
  if exists (select 1 from public.entries e where e.series_id = target.series_id
             and (public.can_access_unit(e.unit) and
                  (e.kind = 'despesa' or public.can_manage_income())) is not true) then
    raise exception 'Sem permissão para encerrar esta série.';
  end if;
  insert into public.entry_series_stops as s values (target.series_id, p_expected_date)
    on conflict (series_id) do update set stop_date = least(s.stop_date, excluded.stop_date)
    returning stop_date into cutoff;
  with deleted as (
    delete from public.entries where series_id = target.series_id and date >= cutoff
      and status = 'previsto' returning id
  ) select coalesce(array_agg(id), '{}'::uuid[]) into removed from deleted;
  return removed;
end $$;
revoke all on function public.stop_entry_series(uuid,date) from public, anon;
grant execute on function public.stop_entry_series(uuid,date) to authenticated;

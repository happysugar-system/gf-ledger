alter table public.gf_reception_staff_state
  add column if not exists completed_at timestamptz;

create or replace function public.gf_reception_staff_set_completed_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status <> '完了' then
    new.completed_at := null;
  elsif old.status <> '完了' then
    new.completed_at := statement_timestamp();
  else
    new.completed_at := old.completed_at;
  end if;
  return new;
end;
$$;

drop trigger if exists gf_reception_staff_completion on public.gf_reception_staff_state;
create trigger gf_reception_staff_completion
  before update on public.gf_reception_staff_state
  for each row execute function public.gf_reception_staff_set_completed_at();

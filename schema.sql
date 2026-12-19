create table if not exists public.class_managers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.class_data (
  class_id text primary key check (class_id = '7A'),
  payload jsonb not null,
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now()
);

alter table public.class_managers enable row level security;
alter table public.class_data enable row level security;

grant usage on schema public to anon, authenticated;
revoke all on public.class_managers from anon, authenticated;
grant select on public.class_managers to authenticated;
revoke all on public.class_data from anon, authenticated;
grant select on public.class_data to anon, authenticated;
grant update on public.class_data to authenticated;

drop policy if exists "Managers can read their own membership" on public.class_managers;
create policy "Managers can read their own membership"
  on public.class_managers
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Anyone can read class data" on public.class_data;
create policy "Anyone can read class data"
  on public.class_data
  for select
  to anon, authenticated
  using (true);

drop policy if exists "Managers can update class data" on public.class_data;
create policy "Managers can update class data"
  on public.class_data
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.class_managers
      where user_id = (select auth.uid())
    )
  )
  with check (
    exists (
      select 1
      from public.class_managers
      where user_id = (select auth.uid())
    )
  );

insert into public.class_data (class_id, payload)
values (
  '7A',
  '{"students":[],"payments":[],"transactions":[],"weeklyDues":[]}'::jsonb
)
on conflict (class_id) do nothing;

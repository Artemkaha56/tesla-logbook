-- Owner panel: totals for the site owner only (users, cars, entries, AI use).
-- Make yourself the owner once, after you have registered in the app (SQL Editor):
--   insert into public.app_admins (user_id) select id from auth.users where email = 'YOUR@EMAIL';

create table if not exists public.app_admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.app_admins enable row level security;   -- no policies: only the function below reads it
revoke all on public.app_admins from anon, authenticated;

-- Returns null for everyone who is not in app_admins.
create or replace function public.admin_stats()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.app_admins where user_id = auth.uid()) then
    return null;
  end if;
  return jsonb_build_object(
    'users',            (select count(*) from auth.users),
    'users_7d',         (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'cars',             (select count(*) from public.docs where path ~ '^data/users/[^/]+/car$'),
    'cars_shared',      (select count(*) from public.docs where parent = 'cars'),
    'entries',          (select count(*) from public.docs where path ~ '^data/users/[^/]+/car/items/'),
    'posts',            (select coalesce(sum(jsonb_array_length(coalesce(data -> 'list', '[]'::jsonb))), 0) from public.docs where parent in ('posts', 'chargers')),
    'ai_today',         (select coalesce(sum(count), 0) from public.ai_usage where day = current_date),
    'ai_7d',            (select coalesce(sum(count), 0) from public.ai_usage where day > current_date - 7),
    'ai_30d',           (select coalesce(sum(count), 0) from public.ai_usage where day > current_date - 30),
    'ai_users_today',   (select count(*) from public.ai_usage where day = current_date and count > 0),
    'ai_max_user_today',(select coalesce(max(count), 0) from public.ai_usage where day = current_date)
  );
end
$$;
revoke all on function public.admin_stats() from public, anon;
grant execute on function public.admin_stats() to authenticated;

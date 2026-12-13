-- Two-step sign-in (code from an authenticator app, TOTP).
-- Once a user has turned it on, their data, photos and AI open only in a session that passed the code step (aal2).
-- The owner panel always needs the code step.

create or replace function public.mfa_ok()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified');
$$;
revoke all on function public.mfa_ok() from public, anon;
grant execute on function public.mfa_ok() to authenticated;

drop policy if exists docs_mfa on public.docs;
create policy docs_mfa on public.docs as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());

drop policy if exists media_mfa on storage.objects;
create policy media_mfa on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'media' or public.mfa_ok())
  with check (bucket_id <> 'media' or public.mfa_ok());

-- AI allowance: same rule.
create or replace function public.ai_quota_take(max_per_day integer)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  n integer;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if not public.mfa_ok() then
    raise exception 'code step required' using errcode = '42501';
  end if;
  insert into public.ai_usage as u (user_id, day, count) values (uid, current_date, 1)
  on conflict (user_id, day) do update set count = u.count + 1
  returning u.count into n;
  if n > max_per_day then
    update public.ai_usage set count = max_per_day where user_id = uid and day = current_date;
    return -1;
  end if;
  return max_per_day - n;
end
$$;

create or replace function public.delete_my_data()
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare n integer;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if not public.mfa_ok() then
    raise exception 'code step required' using errcode = '42501';
  end if;
  delete from public.docs where owner = auth.uid();
  get diagnostics n = row_count;
  delete from public.ai_usage where user_id = auth.uid();
  return n;
end
$$;

-- Owner panel: owners without the code step get {"need_mfa": true} instead of numbers.
create or replace function public.admin_stats()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from public.app_admins where user_id = auth.uid()) then
    return null;
  end if;
  if coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' then
    return jsonb_build_object('need_mfa', true);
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
    'ai_max_user_today',(select coalesce(max(count), 0) from public.ai_usage where day = current_date),
    'mfa_users',        (select count(distinct user_id) from auth.mfa_factors where status = 'verified')
  );
end
$$;
revoke all on function public.admin_stats() from public, anon;
grant execute on function public.admin_stats() to authenticated;

-- Tesla owners logbook — database schema.
-- One generic document table that mirrors the original artifact storage:
--   data/users/<uid>/car             private car profile (owner only)
--   data/users/<uid>/car/items/<id>  private log entries (owner only)
--   cars/<uid>                       shared car + stats (only when the owner opts in)
--   posts/<uid>                      owner's care tips (readable by all signed-in users)
--   chargers/<uid>                   owner's charger tips (readable by all signed-in users)

create table if not exists public.docs (
  path       text primary key
             check (path ~ '^[A-Za-z0-9_-]+(/[A-Za-z0-9_.-]+)+$' and length(path) <= 200),
  parent     text generated always as (regexp_replace(path, '/[^/]+$', '')) stored,
  id         text generated always as (regexp_replace(path, '^.*/', '')) stored,
  owner      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb check (pg_column_size(data) <= 262144),
  updated_at timestamptz not null default now()
);
create index if not exists docs_parent_idx on public.docs (parent);
create index if not exists docs_owner_idx on public.docs (owner);

-- Which paths may the signed-in user write?
create or replace function public.docs_writable(p text)
returns boolean
language sql stable
set search_path = ''
as $$
  select auth.uid() is not null and (
       p = 'cars/' || auth.uid()::text
    or p = 'posts/' || auth.uid()::text
    or p = 'chargers/' || auth.uid()::text
    or p = 'data/users/' || auth.uid()::text || '/car'
    or p ~ ('^data/users/' || auth.uid()::text || '/car/items/[A-Za-z0-9_-]{1,64}$')
  )
$$;

create or replace function public.docs_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;
drop trigger if exists docs_touch on public.docs;
create trigger docs_touch before update on public.docs
  for each row execute function public.docs_touch();

alter table public.docs enable row level security;

drop policy if exists docs_select on public.docs;
create policy docs_select on public.docs for select to authenticated
  using (parent in ('cars', 'posts', 'chargers') or owner = (select auth.uid()));

drop policy if exists docs_insert on public.docs;
create policy docs_insert on public.docs for insert to authenticated
  with check (owner = (select auth.uid()) and public.docs_writable(path));

drop policy if exists docs_update on public.docs;
create policy docs_update on public.docs for update to authenticated
  using (owner = (select auth.uid()))
  with check (owner = (select auth.uid()) and public.docs_writable(path));

drop policy if exists docs_delete on public.docs;
create policy docs_delete on public.docs for delete to authenticated
  using (owner = (select auth.uid()));

revoke all on public.docs from anon;
grant select, insert, update, delete on public.docs to authenticated;

-- ---------- AI usage: daily limit per user (used by the ai-read Edge Function) ----------
create table if not exists public.ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day     date not null default current_date,
  count   integer not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;   -- no policies: only the functions below touch it
revoke all on public.ai_usage from anon, authenticated;

-- Takes one AI request from today's allowance. Returns requests left, or -1 if the limit is reached.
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

-- Gives one request back when every AI provider failed.
create or replace function public.ai_quota_refund()
returns void
language sql security definer
set search_path = ''
as $$
  update public.ai_usage set count = greatest(count - 1, 0)
  where user_id = auth.uid() and day = current_date;
$$;

revoke all on function public.ai_quota_take(integer) from public, anon;
revoke all on function public.ai_quota_refund() from public, anon;
grant execute on function public.ai_quota_take(integer) to authenticated;
grant execute on function public.ai_quota_refund() to authenticated;

-- ---------- "Delete my data" button ----------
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
  delete from public.docs where owner = auth.uid();
  get diagnostics n = row_count;
  delete from public.ai_usage where user_id = auth.uid();
  return n;
end
$$;
revoke all on function public.delete_my_data() from public, anon;
grant execute on function public.delete_my_data() to authenticated;

-- ---------- Photos: private bucket, files under <uid>/... ----------
-- Owners see their own files. Others may see a file only while it is shown in a shared
-- document (car photos in cars/<uid>, a photo in a post or a charger tip).
create or replace function public.is_shared_asset(n text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from public.docs d where d.parent = 'cars' and d.data -> 'photos' ? n)
      or exists (select 1 from public.docs d
                 where d.parent in ('posts', 'chargers')
                   and jsonb_path_exists(d.data, '$.list[*].photo ? (@ == $n)', jsonb_build_object('n', n)));
$$;
revoke all on function public.is_shared_asset(text) from public, anon;
grant execute on function public.is_shared_asset(text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists media_insert on storage.objects;
create policy media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid()::text));

drop policy if exists media_select on storage.objects;
create policy media_select on storage.objects for select to authenticated
  using (bucket_id = 'media' and (
         (storage.foldername(name))[1] = (select auth.uid()::text)
      or public.is_shared_asset(name)));

drop policy if exists media_delete on storage.objects;
create policy media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid()::text));

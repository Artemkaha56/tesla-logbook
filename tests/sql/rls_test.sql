-- Access-rule test for the migration (run against a scratch Postgres with stub.sql).
-- Every "check" line prints PASS or FAIL.
\set ON_ERROR_STOP 0
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
set role authenticated;

-- ---- user A writes their own documents ----
set request.jwt.claim.sub = :'A';
insert into docs (path, data) values ('data/users/' || :'A' || '/car', '{"model":"Model Y"}');
insert into docs (path, data) values ('data/users/' || :'A' || '/car/items/m-1', '{"type":"meter"}');
insert into docs (path, data) values ('cars/' || :'A', jsonb_build_object('photos', jsonb_build_array(:'A' || '/p1.jpg')));
insert into docs (path, data) values ('posts/' || :'A', jsonb_build_object('list', jsonb_build_array(jsonb_build_object('title', 'wash', 'photo', :'A' || '/p2.jpg'))));
select case when count(*) = 4 then 'PASS' else 'FAIL' end as "A wrote 4 own docs" from docs;

-- ---- forbidden writes (each must error) ----
insert into docs (path, data) values ('cars/' || :'B', '{}');
insert into docs (path, data) values ('data/users/' || :'B' || '/car', '{}');
insert into docs (path, data) values ('data/users/' || :'A' || '/car/items/a.b', '{}');
insert into docs (path, owner, data) values ('posts/x' || :'A', :'B', '{}');
select case when count(*) = 4 then 'PASS' else 'FAIL' end as "forbidden writes rejected" from docs;

-- ---- photos ----
insert into storage.objects (bucket_id, name) values ('media', :'A' || '/p1.jpg'), ('media', :'A' || '/p2.jpg'), ('media', :'A' || '/secret.jpg');
insert into storage.objects (bucket_id, name) values ('media', :'B' || '/x.jpg');   -- must error: A uploads into B's folder

-- ---- AI quota ----
select case when ai_quota_take(2) = 1 and ai_quota_take(2) = 0 and ai_quota_take(2) = -1 then 'PASS' else 'FAIL' end as "quota 2/day";
select ai_quota_refund();
select case when ai_quota_take(2) = 0 then 'PASS' else 'FAIL' end as "refund gives one back";
select count(*) from ai_usage;   -- must error: no direct access

-- ---- user B ----
set request.jwt.claim.sub = :'B';
select case when string_agg(path, ',' order by path) = 'cars/' || :'A' || ',posts/' || :'A' then 'PASS' else 'FAIL: ' || coalesce(string_agg(path, ','), 'none') end as "B sees only shared docs" from docs;
select case when string_agg(name, ',' order by name) = :'A' || '/p1.jpg,' || :'A' || '/p2.jpg' then 'PASS' else 'FAIL: ' || coalesce(string_agg(name, ','), 'none') end as "B sees only shared photos" from storage.objects;
update docs set data = '{}' where path = 'cars/' || :'A';
delete from docs where path like 'cars/%';
delete from storage.objects;

-- ---- A stops sharing car photos; B must lose access to p1 ----
set request.jwt.claim.sub = :'A';
select case when count(*) = 3 then 'PASS' else 'FAIL' end as "B could not change or delete A's data" from storage.objects;
select case when (select data from docs where path = 'cars/' || :'A') ? 'photos' then 'PASS' else 'FAIL' end as "B could not overwrite A's car";
insert into docs (path, data) values ('cars/' || :'A', '{"photos":[]}') on conflict (path) do update set data = excluded.data;
set request.jwt.claim.sub = :'B';
select case when string_agg(name, ',') = :'A' || '/p2.jpg' then 'PASS' else 'FAIL: ' || coalesce(string_agg(name, ','), 'none') end as "unshared photo hidden" from storage.objects;

-- ---- A deletes everything ----
set request.jwt.claim.sub = :'A';
select case when delete_my_data() = 4 then 'PASS' else 'FAIL' end as "delete_my_data removed 4";
select case when count(*) = 0 then 'PASS' else 'FAIL' end as "nothing left" from docs;
reset role;

-- ---- owner panel ----
set role authenticated;
set request.jwt.claim.sub = :'B';
insert into docs (path, data) values ('data/users/' || :'B' || '/car', '{"model":"Model 3"}');
insert into docs (path, data) values ('data/users/' || :'B' || '/car/items/c1', '{"type":"charge"}');
select ai_quota_take(50);
select case when admin_stats() is null then 'PASS' else 'FAIL' end as "non-owner gets nothing";
select count(*) from app_admins;   -- must error: no direct access
reset role;
insert into public.app_admins (user_id) values (:'B');
set role authenticated;
set request.jwt.claim.sub = :'B';
set request.jwt.claims = '{"aal":"aal2"}';
select case when (admin_stats() ->> 'users')::int = 2 and (admin_stats() ->> 'cars')::int = 1 and (admin_stats() ->> 'entries')::int = 1 and (admin_stats() ->> 'ai_today')::int = 1 then 'PASS' else 'FAIL: ' || admin_stats()::text end as "owner sees totals";
set request.jwt.claim.sub = :'A';
select case when admin_stats() is null then 'PASS' else 'FAIL' end as "other user still gets nothing";
reset role;

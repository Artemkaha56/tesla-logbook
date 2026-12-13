-- Two-step sign-in test: runs after rls_test.sql (A has data, B is owner).
\set ON_ERROR_STOP 0
\set A '11111111-1111-1111-1111-111111111111'
\set B '22222222-2222-2222-2222-222222222222'
set role authenticated;
set request.jwt.claim.sub = :'A';
set request.jwt.claims = '{"aal":"aal1"}';
insert into docs (path, data) values ('data/users/' || :'A' || '/car', '{"model":"Model Y"}') on conflict (path) do nothing;
insert into docs (path, data) values ('cars/' || :'A', '{"model":"Model Y"}') on conflict (path) do nothing;
select case when count(*) > 0 then 'PASS' else 'FAIL' end as "no 2FA: data opens at aal1" from docs where owner = :'A';
reset role;
insert into auth.mfa_factors (user_id, status) values (:'A', 'unverified');
set role authenticated;
set request.jwt.claim.sub = :'A';
select case when count(*) > 0 then 'PASS' else 'FAIL' end as "unfinished 2FA setup does not lock" from docs where owner = :'A';
reset role;
update auth.mfa_factors set status = 'verified' where user_id = :'A';
set role authenticated;
set request.jwt.claim.sub = :'A';
set request.jwt.claims = '{"aal":"aal1"}';
select case when count(*) = 0 then 'PASS' else 'FAIL' end as "2FA on: aal1 sees none of own data" from docs where owner = :'A';
insert into docs (path, data) values ('data/users/' || :'A' || '/car/items/x9', '{}');   -- must error
select ai_quota_take(50);                                                               -- must error
select delete_my_data();                                                                -- must error
set request.jwt.claims = '{"aal":"aal2"}';
select case when count(*) > 0 then 'PASS' else 'FAIL' end as "2FA on: aal2 sees own data" from docs where owner = :'A';
select case when ai_quota_take(50) >= 0 then 'PASS' else 'FAIL' end as "2FA on: aal2 can use AI";
-- B (no 2FA) still reads A's shared car at aal1
set request.jwt.claim.sub = :'B';
set request.jwt.claims = '{"aal":"aal1"}';
select case when count(*) = 1 then 'PASS' else 'FAIL' end as "other users unaffected" from docs where path = 'cars/' || :'A';
select case when admin_stats() = '{"need_mfa": true}'::jsonb then 'PASS' else 'FAIL: ' || coalesce(admin_stats()::text, 'null') end as "owner at aal1 must do code step";
set request.jwt.claims = '{"aal":"aal2"}';
select case when (admin_stats() ->> 'users')::int = 2 and (admin_stats() ->> 'mfa_users')::int = 1 then 'PASS' else 'FAIL: ' || admin_stats()::text end as "owner at aal2 sees totals";
set request.jwt.claim.sub = :'A';
select case when admin_stats() is null then 'PASS' else 'FAIL' end as "non-owner at aal2 gets nothing";
reset role;

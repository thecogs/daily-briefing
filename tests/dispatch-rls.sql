-- Run only on a fresh, disposable local Supabase database AFTER applying the
-- migration. Requires the local postgres admin role and stock auth.users.
-- psql --no-psqlrc --set=ON_ERROR_STOP=1 --host=127.0.0.1 --port=54322 --username=postgres --dbname=postgres --file=tests/dispatch-rls.sql
-- Every row and JWT setting is transaction-local. On any exception, psql
-- exits and the database rolls back. A passing run ends with ROLLBACK.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
set local time zone 'UTC';

do $setup$
begin
  if exists (select from public.dispatch_editions) or exists (select from auth.users) then
    raise exception 'Use a fresh local test database without users or editions';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.dispatch_editions'::regclass) then
    raise exception 'Row level security is disabled';
  end if;
  if (select prosecdef from pg_proc where oid = 'public.save_dispatch_edition(uuid,jsonb)'::regprocedure) then
    raise exception 'Write RPC must run as its caller';
  end if;
  perform set_config('dispatch_test.owner_a', gen_random_uuid()::text, true);
  perform set_config('dispatch_test.owner_b', gen_random_uuid()::text, true);
  insert into auth.users (id) values
    (current_setting('dispatch_test.owner_a')::uuid),
    (current_setting('dispatch_test.owner_b')::uuid);
end;
$setup$;

set local role service_role;
do $writer$
declare
  a uuid := current_setting('dispatch_test.owner_a')::uuid;
  b uuid := current_setting('dispatch_test.owner_b')::uuid;
  original jsonb := '{
    "issue_date":"2024-06-11","edition":47,"published_at":"2024-06-11T11:00:00Z",
    "page_url":"","headline":"Archive A","summary":"Synthetic test","weather":"","run":"",
    "sections":[{"id":"local","title":"Local","items":[{"id":"sample","title":"Example","body":"Example","sources":[]}]}],
    "quiz":[],"drive_file_id":"Example_A_12345",
    "attachments":[{"label":"Reference","drive_file_id":"Reference_A_12345"}]
  }'::jsonb;
  revised jsonb := original || '{"published_at":"2024-06-12T03:59:59.999999Z","headline":"Archive A corrected"}';
  other_issue jsonb := (original - 'drive_file_id' - 'attachments')
    || '{"issue_date":"2024-06-12","published_at":"2024-06-12T04:00:00Z","edition":48}';
  alternate jsonb := (original - 'attachments') || '{"headline":"Archive B","drive_file_id":"Example_B_12345"}';
begin
  if public.save_dispatch_edition(a, original) is distinct from 'saved' then raise exception 'Insert failed'; end if;
  if public.save_dispatch_edition(a, original) is distinct from 'duplicate' then raise exception 'Replay failed'; end if;
  if public.save_dispatch_edition(a, alternate) is distinct from 'conflict' then raise exception 'Conflict failed'; end if;
  if public.save_dispatch_edition(b, alternate) is distinct from 'saved' then raise exception 'Separate owner key failed'; end if;
  if public.save_dispatch_edition(a, revised) is distinct from 'saved' then raise exception 'Correction failed'; end if;
  if public.save_dispatch_edition(a, original) is distinct from 'stale' then raise exception 'Stale write failed'; end if;
  if public.save_dispatch_edition(a, other_issue) is distinct from 'saved' then raise exception 'Eastern midnight failed'; end if;
  if (select count(*) from public.dispatch_editions) <> 3 or
    (select payload from public.dispatch_editions where user_id = a and issue_date = '2024-06-11') is distinct from revised or
    (select payload from public.dispatch_editions where user_id = b) is distinct from alternate then
    raise exception 'Wrong final database state';
  end if;

  begin
    perform public.save_dispatch_edition(a, original || '{"published_at":"2024-06-12T04:00:00Z"}');
    raise exception 'Mismatched Eastern date accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.save_dispatch_edition(a, other_issue || jsonb_build_object('user_id', b));
    raise exception 'Enclosed owner override accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.save_dispatch_edition(gen_random_uuid(), original);
    raise exception 'Unknown owner accepted';
  exception when foreign_key_violation then null;
  end;
end;
$writer$;
reset role;

set local role authenticated;
do $owners$
declare
  a uuid := current_setting('dispatch_test.owner_a')::uuid;
  b uuid := current_setting('dispatch_test.owner_b')::uuid;
  sample jsonb;
begin
  if has_table_privilege(current_user, 'public.dispatch_editions', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_function_privilege(current_user, 'public.save_dispatch_edition(uuid,jsonb)', 'EXECUTE') then
    raise exception 'An authenticated user has a forbidden privilege';
  end if;

  perform set_config('request.jwt.claim.sub', a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', a, 'role','authenticated')::text, true);
  if auth.uid() is distinct from a or (select count(*) from public.dispatch_editions) <> 2
    or exists(select from public.dispatch_editions where user_id <> a) then
    raise exception 'Owner A isolation failed';
  end if;
  select payload into strict sample from public.dispatch_editions where issue_date = '2024-06-11';
  if sample->>'drive_file_id' is distinct from 'Example_A_12345'
    or sample #>> '{attachments,0,drive_file_id}' is distinct from 'Reference_A_12345' then
    raise exception 'Missing owner A archive references';
  end if;
  begin
    perform public.save_dispatch_edition(b, sample);
    raise exception 'Browser called the write RPC';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.dispatch_editions (user_id, issue_date, published_at, payload)
      values (a, '2024-06-11', (sample->>'published_at')::timestamptz, sample);
    raise exception 'Browser inserted an edition';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.dispatch_editions set payload = sample where user_id = a;
    raise exception 'Browser updated an edition';
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.dispatch_editions where user_id = a;
    raise exception 'Browser deleted an edition';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', b, 'role','authenticated')::text, true);
  if auth.uid() is distinct from b or (select count(*) from public.dispatch_editions) <> 1
    or exists(select from public.dispatch_editions where user_id <> b)
    or (select payload->>'drive_file_id' from public.dispatch_editions) is distinct from 'Example_B_12345' then
    raise exception 'Owner B isolation failed';
  end if;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{}', true);
  if auth.uid() is not null or exists(select from public.dispatch_editions) then
    raise exception 'Missing user identity was not denied';
  end if;
end;
$owners$;
reset role;

set local role anon;
do $anonymous$
begin
  if has_table_privilege(current_user, 'public.dispatch_editions', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_function_privilege(current_user, 'public.save_dispatch_edition(uuid,jsonb)', 'EXECUTE') then
    raise exception 'Anonymous role has a forbidden privilege';
  end if;
  begin
    perform 1 from public.dispatch_editions;
    raise exception 'Unsigned reader reached private editions';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_dispatch_edition(current_setting('dispatch_test.owner_a')::uuid, '{}'::jsonb);
    raise exception 'Anonymous caller reached the write RPC';
  exception when insufficient_privilege then null;
  end;
end;
$anonymous$;
reset role;
rollback;
\echo 'Dispatch SQL and owner isolation checks passed. All test changes rolled back.'

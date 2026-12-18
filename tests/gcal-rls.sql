-- Run only on a fresh, disposable local Supabase database AFTER applying
-- supabase/migrations/20261217000000_google_calendar.sql.
-- psql --no-psqlrc --set=ON_ERROR_STOP=1 --host=127.0.0.1 --port=54322 --username=postgres --dbname=postgres --file=tests/gcal-rls.sql
-- Every change is transaction-local and rolled back. A passing run ends with ROLLBACK.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

do $setup$
begin
  if exists (select from public.gcal_links) or exists (select from public.gcal_oauth_states) then
    raise exception 'Use a fresh local test database without calendar links';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.gcal_links'::regclass)
    or not (select relrowsecurity from pg_class where oid = 'public.gcal_oauth_states'::regclass) then
    raise exception 'Row level security is disabled';
  end if;
  if exists (select from pg_policies where tablename in ('gcal_links', 'gcal_oauth_states')) then
    raise exception 'Calendar tables must have no policies';
  end if;
  if exists (select from pg_proc p where p.oid in ('public.gcal_connect(uuid,text,text,text)'::regprocedure,
      'public.gcal_reconcile(uuid,text,text[],text[])'::regprocedure,
      'public.gcal_read_token(uuid)'::regprocedure, 'public.gcal_forget(uuid,text)'::regprocedure,
      'public.gcal_links_drop_secret()'::regprocedure)
      and (not p.prosecdef or not ('search_path=""' = any(p.proconfig)))) then
    raise exception 'Token functions must be security definer with an empty search_path';
  end if;
  if to_regprocedure('public.gcal_forget(uuid)') is not null then
    raise exception 'The old one-argument gcal_forget is still installed';
  end if;
  if to_regprocedure('public.gcal_save_token(uuid,text)') is not null then
    raise exception 'The old two-step gcal_save_token is still installed';
  end if;
  if has_table_privilege('service_role', 'public.gcal_links', 'TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege('service_role', 'public.gcal_oauth_states', 'TRUNCATE,REFERENCES,TRIGGER')
    or not has_table_privilege('service_role', 'public.gcal_links', 'SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege('service_role', 'public.gcal_links_drop_secret()', 'EXECUTE') then
    raise exception 'The service role must hold exactly select, insert, update and delete';
  end if;
  perform set_config('gcal_test.a', gen_random_uuid()::text, true);
  perform set_config('gcal_test.b', gen_random_uuid()::text, true);
  insert into auth.users (id) values (current_setting('gcal_test.a')::uuid), (current_setting('gcal_test.b')::uuid);
end;
$setup$;

set local role service_role;
do $service$
declare
  a uuid := current_setting('gcal_test.a')::uuid;
  b uuid := current_setting('gcal_test.b')::uuid;
  first_id uuid;
  n bigint;
  prev text;
  got text[];
  link public.gcal_links;
begin
  if public.gcal_read_token(a) is not null then raise exception 'Token before connect'; end if;
  if public.gcal_connect(a, 'refresh-token-one', 'openid email cal', 'a@example.com') is not null then
    raise exception 'A first connect returned a previous token';
  end if;
  perform public.gcal_connect(b, 'refresh-token-bee', 'openid email cal', 'b@example.com');
  select * into strict link from public.gcal_links where user_id = a;
  first_id := link.secret_id;
  if public.gcal_read_token(a) is distinct from 'refresh-token-one' then raise exception 'Read failed'; end if;
  if link.scope is distinct from 'openid email cal' or link.account is distinct from 'a@example.com'
    or link.connected_at is null or link.calendars is distinct from '{primary}'::text[] then
    raise exception 'Connect did not save scope, account, time and the default selection together';
  end if;
  -- Same account again: the token is replaced in place, the choice kept, nothing handed back to revoke.
  update public.gcal_links set calendars = '{x@example.com}' where user_id = a;
  if public.gcal_connect(a, 'refresh-token-two', 'openid email cal', 'a@example.com') is not null then
    raise exception 'A same-account reconnect returned its token for revoking';
  end if;
  if public.gcal_read_token(a) is distinct from 'refresh-token-two'
    or (select secret_id from public.gcal_links where user_id = a) is distinct from first_id then
    raise exception 'Replace failed or made a second secret';
  end if;
  if (select calendars from public.gcal_links where user_id = a) is distinct from '{x@example.com}'::text[] then
    raise exception 'A same-account reconnect lost the calendar choice';
  end if;
  -- A refused connect changes nothing.
  begin
    perform public.gcal_connect(a, 'short', 'openid', 'other@example.com');
    raise exception 'Short token accepted';
  exception when invalid_parameter_value then null;
  end;
  if public.gcal_read_token(a) is distinct from 'refresh-token-two'
    or (select account from public.gcal_links where user_id = a) is distinct from 'a@example.com'
    or (select calendars from public.gcal_links where user_id = a) is distinct from '{x@example.com}'::text[] then
    raise exception 'A refused connect changed the link';
  end if;
  -- Another account: the old token comes back once, the choice restarts from primary.
  prev := public.gcal_connect(a, 'refresh-token-new-account', 'openid email cal2', 'c@example.com');
  if prev is distinct from 'refresh-token-two' then raise exception 'Account change did not return the previous token'; end if;
  select * into strict link from public.gcal_links where user_id = a;
  if link.account is distinct from 'c@example.com' or link.scope is distinct from 'openid email cal2'
    or link.calendars is distinct from '{primary}'::text[] or public.gcal_read_token(a) is distinct from 'refresh-token-new-account' then
    raise exception 'Account change was not saved as one';
  end if;
  if public.gcal_read_token(b) is distinct from 'refresh-token-bee' then raise exception 'Connect touched another user'; end if;

  -- Reconcile is compare-and-set on the choice and the account. (Each call is its own statement, so the
  -- read-back after it sees its change.)
  update public.gcal_links set calendars = '{gone@example.com,y@example.com}' where user_id = a;
  got := public.gcal_reconcile(a, 'c@example.com', '{gone@example.com}', '{primary}');
  if got is distinct from '{gone@example.com,y@example.com}'::text[]
    or (select calendars from public.gcal_links where user_id = a) is distinct from '{gone@example.com,y@example.com}'::text[] then
    raise exception 'A stale reconcile overwrote a newer choice';
  end if;
  got := public.gcal_reconcile(a, 'someone@example.com', '{gone@example.com,y@example.com}', '{y@example.com}');
  if got is distinct from '{gone@example.com,y@example.com}'::text[]
    or (select calendars from public.gcal_links where user_id = a) is distinct from '{gone@example.com,y@example.com}'::text[] then
    raise exception 'A reconcile for another account was saved';
  end if;
  got := public.gcal_reconcile(a, 'c@example.com', '{gone@example.com,y@example.com}', '{y@example.com}');
  if got is distinct from '{y@example.com}'::text[]
    or (select calendars from public.gcal_links where user_id = a) is distinct from '{y@example.com}'::text[] then
    raise exception 'A current reconcile was not saved';
  end if;
  if public.gcal_reconcile(gen_random_uuid(), null, '{primary}', '{primary}') is not null then
    raise exception 'Reconcile without a link returned a choice';
  end if;
  if (select calendars from public.gcal_links where user_id = b) is distinct from '{primary}'::text[] then
    raise exception 'Reconcile touched another user';
  end if;
  -- Back to the fixture the checks below expect.
  perform public.gcal_connect(a, 'refresh-token-two', 'openid', 'a@example.com');
  update public.gcal_links set calendars = '{x@example.com}' where user_id = a;
  insert into public.gcal_oauth_states (state_hash, user_id, expires_at)
    values (repeat('a', 64), a, now() + interval '10 minutes');
  delete from public.gcal_oauth_states where state_hash = repeat('a', 64);
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'State delete failed'; end if;
  begin
    insert into public.gcal_oauth_states (state_hash, user_id, expires_at) values ('not-a-hash', a, now());
    raise exception 'Unhashed state accepted';
  exception when check_violation then null;
  end;
  begin
    update public.gcal_links set calendars = '{}' where user_id = a;
    raise exception 'Empty selection accepted';
  exception when check_violation then null;
  end;

  if public.gcal_forget(a, 'refresh-token-one') then raise exception 'Forgot a newer token'; end if;
  if public.gcal_read_token(a) is distinct from 'refresh-token-two' then raise exception 'A stale forget removed the token'; end if;
  if not public.gcal_forget(a, 'refresh-token-two') then raise exception 'Matching forget refused'; end if;
  if public.gcal_read_token(a) is not null
    or (select secret_id from public.gcal_links where user_id = a) is not null
    or (select calendars from public.gcal_links where user_id = a) is distinct from '{x@example.com}'::text[] then
    raise exception 'Forget failed';
  end if;
  if public.gcal_read_token(b) is distinct from 'refresh-token-bee' then raise exception 'Forget touched another user'; end if;
  if not public.gcal_forget(a) then raise exception 'Unconditional forget refused'; end if;
  perform public.gcal_connect(a, 'refresh-token-three', 'openid', 'a@example.com');
  if public.gcal_read_token(a) is distinct from 'refresh-token-three' then raise exception 'Reconnect failed'; end if;
end;
$service$;
reset role;

do $vault$
begin
  if (select count(*) from vault.secrets where name like 'gcal_refresh_%') <> 2 then
    raise exception 'Expected exactly one Vault secret per connected user';
  end if;
  -- Deleting the auth user cascades to the link, and the link takes its secret with it.
  delete from auth.users where id = current_setting('gcal_test.b')::uuid;
  if exists (select from public.gcal_links where user_id = current_setting('gcal_test.b')::uuid)
    or exists (select from vault.secrets where name = 'gcal_refresh_' || current_setting('gcal_test.b')) then
    raise exception 'Deleting the user left a link or a Vault secret';
  end if;
end;
$vault$;

set local role service_role;
do $disconnect$
begin
  delete from public.gcal_links where user_id = current_setting('gcal_test.a')::uuid;
end;
$disconnect$;
reset role;
do $orphans$
begin
  if exists (select from vault.secrets where name like 'gcal_refresh_%') then
    raise exception 'Deleting a link left its Vault secret';
  end if;
end;
$orphans$;

set local role authenticated;
do $browser$
declare
  a uuid := current_setting('gcal_test.a')::uuid;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', a, 'role', 'authenticated')::text, true);
  if has_table_privilege(current_user, 'public.gcal_links', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_table_privilege(current_user, 'public.gcal_oauth_states', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    or has_function_privilege(current_user, 'public.gcal_connect(uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege(current_user, 'public.gcal_reconcile(uuid,text,text[],text[])', 'EXECUTE')
    or has_function_privilege(current_user, 'public.gcal_read_token(uuid)', 'EXECUTE')
    or has_function_privilege(current_user, 'public.gcal_forget(uuid,text)', 'EXECUTE') then
    raise exception 'A signed-in browser has a calendar privilege';
  end if;
  begin
    perform 1 from public.gcal_links;
    raise exception 'Browser read calendar links';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.gcal_read_token(a);
    raise exception 'Browser read its refresh token';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.gcal_connect(a, 'refresh-token-evil', 'openid', 'evil@example.com');
    raise exception 'Browser saved a token';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.gcal_reconcile(a, null, '{primary}', '{primary}');
    raise exception 'Browser changed the calendar choice';
  exception when insufficient_privilege then null;
  end;
end;
$browser$;
reset role;

set local role anon;
do $anonymous$
begin
  if has_table_privilege(current_user, 'public.gcal_links', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege(current_user, 'public.gcal_oauth_states', 'SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege(current_user, 'public.gcal_read_token(uuid)', 'EXECUTE')
    or has_function_privilege(current_user, 'public.gcal_connect(uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege(current_user, 'public.gcal_reconcile(uuid,text,text[],text[])', 'EXECUTE') then
    raise exception 'Anonymous role has a calendar privilege';
  end if;
  begin
    perform public.gcal_forget(gen_random_uuid(), null);
    raise exception 'Anonymous caller reached gcal_forget';
  exception when insufficient_privilege then null;
  end;
end;
$anonymous$;
reset role;
rollback;
\echo 'Google Calendar SQL privilege checks passed. All test changes rolled back.'

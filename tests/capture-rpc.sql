-- capture_item RPC checks. Run from the repo root, only on a fresh, disposable LOCAL database:
--   psql --no-psqlrc --set=ON_ERROR_STOP=1 --dbname=<local test db> --file=tests/capture-rpc.sql
-- Works on a local Supabase database (after or before applying the migration) and on plain Postgres 14+:
-- it creates the roles, auth.users and public.daily_logs it needs when they are absent, and applies
-- supabase/migrations/20261218000000_capture_item.sql when the function is missing. Everything happens in one
-- transaction; on any exception psql stops and nothing is kept. A passing run ends with ROLLBACK.
-- The tag-order check only bites where the default collation ignores punctuation (glibc en_US.UTF-8, or a test
-- database made with LOCALE_PROVIDER icu ICU_LOCALE 'en-US-u-ka-shifted'); under C or ICU root it passes either way.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local time zone 'UTC';

-- Minimal Supabase scaffolding, only where missing (all of it is rolled back).
do $scaffold$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  create schema if not exists auth;
  if to_regclass('auth.users') is null then create table auth.users (id uuid primary key); end if;
  if to_regclass('public.daily_logs') is null then
    -- As supabase/schema.sql.
    create table public.daily_logs (
      user_id uuid references auth.users(id) on delete cascade not null,
      log_date date not null,
      tasks jsonb not null default '{}'::jsonb,
      cardio jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now(),
      primary key (user_id, log_date)
    );
    alter table public.daily_logs enable row level security;
    grant select, insert, update on table public.daily_logs to service_role;
  end if;
end;
$scaffold$;

select to_regprocedure('public.capture_item(uuid,jsonb)') is null as need_migration \gset
\if :need_migration
\set migration `sed -e '/^begin;$/d' -e '/^commit;$/d' supabase/migrations/20261218000000_capture_item.sql`
:migration
\endif

do $setup$
begin
  if exists (select from auth.users) or exists (select from public.capture_keys) or exists (select from public.daily_logs) then
    raise exception 'Use a fresh local test database without users, logs or capture keys';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.capture_keys'::regclass)
      or exists (select from pg_policies where schemaname = 'public' and tablename = 'capture_keys') then
    raise exception 'capture_keys must have row level security and no policy';
  end if;
  if (select prosecdef from pg_proc where oid = 'public.capture_item(uuid,jsonb)'::regprocedure) then
    raise exception 'capture_item must run as its caller';
  end if;
  if not (select proconfig @> array['search_path=""'] from pg_proc where oid = 'public.capture_item(uuid,jsonb)'::regprocedure) then
    raise exception 'capture_item must pin an empty search_path';
  end if;
  perform set_config('capture_test.a', gen_random_uuid()::text, true);
  perform set_config('capture_test.b', gen_random_uuid()::text, true);
  perform set_config('capture_test.c', gen_random_uuid()::text, true);
  insert into auth.users (id) values
    (current_setting('capture_test.a')::uuid), (current_setting('capture_test.b')::uuid), (current_setting('capture_test.c')::uuid);
end;
$setup$;

-- Expected ids, computed the way the function documents them.
create function pg_temp.item(owner uuid, kind text, key text) returns text language sql immutable as $$
  select case kind when 'task' then 'p-' else 'n-' end
    || substr(encode(sha256(convert_to(owner::text || ':' || kind || ':' || key, 'UTF8')), 'hex'), 1, 24)
$$;
grant execute on function pg_temp.item(uuid, text, text) to service_role;

set local role service_role;
do $writer$
declare
  a uuid := current_setting('capture_test.a')::uuid;
  b uuid := current_setting('capture_test.b')::uuid;
  now_ms bigint := floor(extract(epoch from now()) * 1000)::bigint;
  today text := to_char((now() at time zone 'America/New_York')::date, 'YYYY-MM-DD');
  minimal jsonb := '{"kind":"task","idempotency_key":"task-minimal-1","title":"  Call the bank  "}';
  full_task jsonb := '{"kind":"task","idempotency_key":"task-full-0001","title":"Draft <div> plan","day":"2026-12-20",
    "deadline":"2026-12-24","period":"evening","time":"18:30","end_time":"19:15",
    "tags":["zz","a-c","ab","a1","a","zz"],"note":"Line one\nhttps://example.org/a"}';
  full_note jsonb := '{"kind":"note","idempotency_key":"note-full-0001","text":"A <b>quoted</b> line\nand more",
    "subject":"Reading","labels":["Ideas","to read"],"source":"A book","url":"https://example.org/x?y=1",
    "prompt":"What did it say?"}';
  r record;
  before jsonb;
  before_at timestamptz;
  after jsonb;
  after_at timestamptz;
  id text;
  stamp bigint;
  n int;
  payload jsonb;
begin
  -- Saved: a minimal task creates the state row and the exact agenda row.
  if public.capture_item(a, minimal) is distinct from 'saved' then raise exception 'minimal task not saved'; end if;
  select tasks, updated_at into after, after_at from public.daily_logs where user_id = a and log_date = '1970-01-01';
  id := pg_temp.item(a, 'task', 'task-minimal-1');
  if id !~ '^p-[a-f0-9]{24}$' then raise exception 'task id shape %', id; end if;
  if after #> array['_state', 'agenda', 'v', id] is distinct from jsonb_build_object(
      'title', 'Call the bank', 'day', today, 'done', '', 'star', false, 'issue', '', 't', now_ms)
    or after #> '{_state,agenda,t}' is distinct from to_jsonb(now_ms) then
    raise exception 'minimal task row wrong: %', after;
  end if;
  if after_at <> date_trunc('milliseconds', now()) + interval '1 millisecond' then
    -- The row was inserted at now() (ms) and then moved on by at least one millisecond.
    raise exception 'updated_at not strictly later: %', after_at;
  end if;

  -- Duplicate: the same payload again (any key order) writes nothing.
  before := after; before_at := after_at;
  if public.capture_item(a, '{"title":"  Call the bank  ","idempotency_key":"task-minimal-1","kind":"task"}') is distinct from 'duplicate' then
    raise exception 'replay not duplicate';
  end if;
  -- Conflict: the same key with different content writes nothing.
  if public.capture_item(a, minimal || '{"title":"Something else"}') is distinct from 'conflict' then raise exception 'conflict missed'; end if;
  if public.capture_item(a, (minimal || '{"kind":"note","text":"x"}'::jsonb) - 'title') is distinct from 'conflict' then raise exception 'kind conflict missed'; end if;
  select tasks, updated_at into after, after_at from public.daily_logs where user_id = a and log_date = '1970-01-01';
  if after is distinct from before or after_at <> before_at then raise exception 'duplicate or conflict wrote'; end if;
  if (select count(*) from public.capture_keys where user_id = a) <> 1 then raise exception 'ledger count wrong'; end if;

  -- Other state stays byte for byte; stamps and updated_at move on even when the stored ones are ahead.
  update public.daily_logs set
    tasks = jsonb_build_object('_learn', jsonb_build_object('x', 1), '_state', jsonb_build_object(
      'agenda', jsonb_build_object('v', tasks #> '{_state,agenda,v}', 't', now_ms + 1000000000),
      'habits', jsonb_build_object('v', jsonb_build_object('items', '{}'::jsonb), 't', 5),
      'vault', jsonb_build_object('v', jsonb_build_object('notes', '{}'::jsonb,
        'reviews', jsonb_build_object('n-000000000000000000000000', jsonb_build_object('t', 1)),
        'activity', jsonb_build_array('2026-12-01')), 't', 7))),
    updated_at = now() + interval '1 day'
    where user_id = a and log_date = '1970-01-01';
  select tasks, updated_at into before, before_at from public.daily_logs where user_id = a and log_date = '1970-01-01';

  if public.capture_item(a, full_task) is distinct from 'saved' then raise exception 'full task not saved'; end if;
  select tasks, updated_at into after, after_at from public.daily_logs where user_id = a and log_date = '1970-01-01';
  stamp := now_ms + 1000000000 + 1;
  id := pg_temp.item(a, 'task', 'task-full-0001');
  if after #> array['_state', 'agenda', 'v', id] is distinct from jsonb_build_object(
      'title', 'Draft <div> plan', 'day', '2026-12-20', 'done', '', 'star', false, 'issue', '', 't', stamp,
      'period', 'evening', 'periodAt', stamp, 'time', '18:30', 'timeAt', stamp, 'endTime', '19:15', 'endTimeAt', stamp,
      'tags', jsonb_build_array('a', 'a-c', 'a1', 'ab', 'zz'), 'tagsAt', stamp,
      'note', E'Line one\nhttps://example.org/a', 'noteAt', stamp, 'deadline', '2026-12-24', 'deadlineAt', stamp) then
    raise exception 'full task row wrong: %', after #> array['_state', 'agenda', 'v', id];
  end if;
  if after #> '{_state,agenda,t}' is distinct from to_jsonb(stamp)
    or after #> array['_state', 'agenda', 'v', pg_temp.item(a, 'task', 'task-minimal-1')]
       is distinct from before #> array['_state', 'agenda', 'v', pg_temp.item(a, 'task', 'task-minimal-1')]
    or after - '_state' is distinct from before - '_state'
    or after #> '{_state,habits}' is distinct from before #> '{_state,habits}'
    or after #> '{_state,vault}' is distinct from before #> '{_state,vault}' then
    raise exception 'other state changed';
  end if;
  if after_at <= before_at or after_at <> date_trunc('milliseconds', before_at) + interval '1 millisecond' then raise exception 'updated_at not past a future version: %', after_at; end if;

  -- The app's conditional write against the version it read now loses.
  update public.daily_logs set tasks = '{}' where user_id = a and log_date = '1970-01-01' and updated_at = before_at;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'a stale conditional write still matched'; end if;

  -- A note: exact shape; reviews and activity untouched.
  before := after;
  if public.capture_item(a, full_note) is distinct from 'saved' then raise exception 'note not saved'; end if;
  select tasks into after from public.daily_logs where user_id = a and log_date = '1970-01-01';
  id := pg_temp.item(a, 'note', 'note-full-0001');
  if id !~ '^n-[a-f0-9]{24}$' then raise exception 'note id shape %', id; end if;
  if after #> array['_state', 'vault', 'v', 'notes', id] is distinct from jsonb_build_object(
      'day', today, 't', now_ms,
      'text', E'A <b>quoted</b> line\nand more', 'subject', 'Reading', 'tags', jsonb_build_array('Ideas', 'to read'),
      'source', 'A book', 'href', 'https://example.org/x?y=1', 'prompt', 'What did it say?',
      'at', jsonb_build_object('text', now_ms, 'subject', now_ms, 'tags', now_ms, 'source', now_ms, 'href', now_ms, 'prompt', now_ms)) then
    raise exception 'note row wrong: %', after #> array['_state', 'vault', 'v', 'notes', id];
  end if;
  if after #> '{_state,vault,v,reviews}' is distinct from before #> '{_state,vault,v,reviews}'
    or after #> '{_state,vault,v,activity}' is distinct from before #> '{_state,vault,v,activity}'
    or after #> '{_state,vault,t}' is distinct from to_jsonb(now_ms)
    or after #> '{_state,agenda}' is distinct from before #> '{_state,agenda}'
    or after #> '{_state,habits}' is distinct from before #> '{_state,habits}' then
    raise exception 'note changed other state';
  end if;

  -- A minimal note takes the defaults; a Someday task files under the sentinel day.
  if public.capture_item(a, '{"kind":"note","idempotency_key":"note-min-0001","text":"Just this"}') is distinct from 'saved'
    or public.capture_item(a, '{"kind":"task","idempotency_key":"someday-0001","title":"Learn the cello","someday":true,"deadline":"2027-01-02"}') is distinct from 'saved'
    or public.capture_item(a, '{"kind":"task","idempotency_key":"not-someday1","title":"Plain","someday":false,"tags":[],"note":""}') is distinct from 'saved' then
    raise exception 'defaults not saved';
  end if;
  select tasks into after from public.daily_logs where user_id = a and log_date = '1970-01-01';
  if (after #> array['_state', 'vault', 'v', 'notes', pg_temp.item(a, 'note', 'note-min-0001')]) - 't' - 'at' is distinct from
      jsonb_build_object('day', today, 'text', 'Just this', 'subject', 'Inbox', 'tags', '[]'::jsonb, 'source', '', 'href', '', 'prompt', '')
    or after #>> array['_state', 'agenda', 'v', pg_temp.item(a, 'task', 'someday-0001'), 'day'] is distinct from '9999-12-31'
    or (after #> array['_state', 'agenda', 'v', pg_temp.item(a, 'task', 'not-someday1')]) - 't' is distinct from
      jsonb_build_object('title', 'Plain', 'day', today, 'done', '', 'star', false, 'issue', '') then
    raise exception 'defaults wrong: %', after #> '{_state}';
  end if;

  -- An id already in the map (here a tombstone the owner left): the key is recorded, nothing is written.
  id := pg_temp.item(a, 'task', 'deleted-0001');
  update public.daily_logs set tasks = jsonb_set(tasks, array['_state', 'agenda', 'v', id], '{"removed":true,"t":3}')
    where user_id = a and log_date = '1970-01-01';
  select tasks, updated_at into before, before_at from public.daily_logs where user_id = a and log_date = '1970-01-01';
  if public.capture_item(a, '{"kind":"task","idempotency_key":"deleted-0001","title":"Back again"}') is distinct from 'duplicate'
    or public.capture_item(a, '{"kind":"task","idempotency_key":"deleted-0001","title":"Back again"}') is distinct from 'duplicate'
    or public.capture_item(a, '{"kind":"task","idempotency_key":"deleted-0001","title":"Other"}') is distinct from 'conflict' then
    raise exception 'existing id not treated as duplicate';
  end if;
  select tasks, updated_at into after, after_at from public.daily_logs where user_id = a and log_date = '1970-01-01';
  if after is distinct from before or after_at <> before_at
    or not exists (select from public.capture_keys where user_id = a and key = 'deleted-0001' and item_id = id) then
    raise exception 'existing id was written';
  end if;

  -- Full: 5000 notes already.
  insert into public.daily_logs (user_id, log_date, tasks, updated_at) values (b, '1970-01-01',
    jsonb_build_object('_state', jsonb_build_object('vault', jsonb_build_object('t', 1, 'v', jsonb_build_object(
      'notes', (select jsonb_object_agg('n-' || lpad(to_hex(i), 24, '0'), jsonb_build_object('removed', true, 't', 1))
                from generate_series(1, 5000) as i))))), now());
  if public.capture_item(b, '{"kind":"note","idempotency_key":"too-many-01","text":"x"}') is distinct from 'full' then
    raise exception 'full missed';
  end if;
  if exists (select from public.capture_keys where user_id = b) then raise exception 'full recorded a key'; end if;
  if public.capture_item(b, '{"kind":"task","idempotency_key":"too-many-01","title":"Other map"}') is distinct from 'saved' then
    raise exception 'agenda should not be bounded by the vault';
  end if;

  -- Invalid payloads: nothing written anywhere.
  select tasks, updated_at into before, before_at from public.daily_logs where user_id = a and log_date = '1970-01-01';
  n := (select count(*) from public.capture_keys);
  foreach payload in array array[
    'null', '[]', '"task"', '{}',
    '{"kind":"task","title":"x"}', '{"kind":"thing","idempotency_key":"bad-kind-01","title":"x"}',
    '{"kind":"task","idempotency_key":"short","title":"x"}', '{"kind":"task","idempotency_key":"has space 01","title":"x"}',
    '{"kind":"task","idempotency_key":"invalid-0001"}', '{"kind":"note","idempotency_key":"invalid-0001"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"   "}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"a\nb"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","text":"y"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"y","title":"x"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","owner":"x"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","day":"2026-02-30"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","day":"1899-12-31"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","deadline":"2201-01-01"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","day":"26-12-01"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","someday":true,"day":"2026-12-20"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","someday":true,"time":"09:00"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","someday":"yes"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","end_time":"09:00"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","time":"09:00","end_time":"09:00"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","time":"24:00"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","period":"anytime"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","tags":["Calls"]}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","tags":"calls"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","tags":[1]}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","tags":["a","b","c","d","e","f","g","h","i"]}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","note":"a\rb"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x","note":"a\u0007b"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":"x\u202e"}',
    '{"kind":"task","idempotency_key":"invalid-0001","title":1}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","subject":" "}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","subject":"a\nb"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","labels":[" "]}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","labels":["a","b","c","d","e","f","g","h","i","j","k","l","m"]}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"http://example.org/"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"HTTPS://example.org/"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://user@example.org/"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://exa mple.org/"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://bad:ABCD"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://:80/x"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://e.com:80a/"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://example.com:8080/x"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://example.localhost/x"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","url":"https://127.0.0.1/x"}',
    '{"kind":"note","idempotency_key":"invalid-0001","text":"x","someday":true}'
  ]::jsonb[] || array[
    jsonb_build_object('kind', 'task', 'idempotency_key', 'invalid-0001', 'title', repeat('a', 181)),
    jsonb_build_object('kind', 'task', 'idempotency_key', 'invalid-0001', 'title', repeat(U&'\+01F600', 91)),
    jsonb_build_object('kind', 'task', 'idempotency_key', 'invalid-0001', 'title', 'x', 'note', repeat('n', 2001)),
    jsonb_build_object('kind', 'note', 'idempotency_key', 'invalid-0001', 'text', repeat('t', 4001)),
    jsonb_build_object('kind', 'note', 'idempotency_key', 'invalid-0001', 'text', 'x', 'url', 'https://e.org/' || repeat('u', 1011)),
    jsonb_build_object('kind', 'note', 'idempotency_key', 'invalid-0001', 'text', repeat('t', 4000), 'pad', repeat('p', 30000))
  ] loop
    if public.capture_item(a, payload) is distinct from 'invalid' then raise exception 'accepted %', left(payload::text, 200); end if;
  end loop;
  -- Boundaries that must still be accepted (and are then rolled back with everything else).
  if public.capture_item(a, jsonb_build_object('kind', 'task', 'idempotency_key', 'edge-title-1', 'title', repeat(U&'\+01F600', 90))) is distinct from 'saved'
    or public.capture_item(a, jsonb_build_object('kind', 'task', 'idempotency_key', 'edge-title-2', 'title', 'x', 'day', '2200-12-31', 'deadline', '1900-01-01')) is distinct from 'saved' then
    raise exception 'boundary refused';
  end if;
  if (select count(*) from public.capture_keys) <> n + 2 then raise exception 'invalid payload recorded a key'; end if;
  if (select count(*) from jsonb_object_keys((select tasks #> '{_state,agenda,v}' from public.daily_logs where user_id = a and log_date = '1970-01-01')))
     <> (select count(*) from jsonb_object_keys(before #> '{_state,agenda,v}')) + 2 then
    raise exception 'invalid payload wrote a row';
  end if;

  -- Stored values of an unexpected type are never overwritten.
  payload := '{"kind":"task","idempotency_key":"bad-state-01","title":"x"}';
  foreach before in array array[
    '[]', '{"_state":[]}', '{"_state":{"agenda":"x"}}', '{"_state":{"agenda":{"v":[],"t":1}}}',
    '{"_state":{"agenda":{"v":{}}}}', '{"_state":{"agenda":{"v":{},"t":"1"}}}', '{"_state":{"agenda":{"v":{},"t":-1}}}',
    '{"_state":{"agenda":{"v":{},"t":2251799813685248}}}', '{"_state":{"agenda":{"v":{},"t":1e300}}}'
  ]::jsonb[] loop
    update public.daily_logs set tasks = before where user_id = b and log_date = '1970-01-01';
    if public.capture_item(b, payload) is distinct from 'invalid' then raise exception 'overwrote %', before; end if;
    if (select tasks from public.daily_logs where user_id = b and log_date = '1970-01-01') is distinct from before then
      raise exception 'changed %', before;
    end if;
  end loop;
  update public.daily_logs set tasks = '{"_state":{"vault":{"v":{"notes":[]},"t":1}}}' where user_id = b and log_date = '1970-01-01';
  if public.capture_item(b, '{"kind":"note","idempotency_key":"bad-state-02","text":"x"}') is distinct from 'invalid' then
    raise exception 'overwrote a vault notes array';
  end if;
  if exists (select from public.capture_keys where user_id = b and key like 'bad-state-%') then raise exception 'bad state recorded a key'; end if;

  -- An owner with no account cannot be written for.
  begin
    perform public.capture_item(gen_random_uuid(), minimal);
    raise exception 'unknown owner accepted';
  exception when foreign_key_violation then null;
  end;
end;
$writer$;

-- The server role can read and add ledger rows, never change or delete them.
do $service$
begin
  if not has_table_privilege('service_role', 'public.capture_keys', 'SELECT')
      or not has_table_privilege('service_role', 'public.capture_keys', 'INSERT')
      or has_table_privilege('service_role', 'public.capture_keys', 'UPDATE')
      or has_table_privilege('service_role', 'public.capture_keys', 'DELETE')
      or has_table_privilege('service_role', 'public.capture_keys', 'TRUNCATE') then
    raise exception 'service_role privileges on capture_keys are wrong';
  end if;
end;
$service$;
reset role;

-- Browsers (signed in or not) can neither call the function nor see the ledger.
set local role authenticated;
do $owner$
declare
  a uuid := current_setting('capture_test.a')::uuid;
begin
  if has_table_privilege(current_user, 'public.capture_keys', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_function_privilege(current_user, 'public.capture_item(uuid,jsonb)', 'EXECUTE') then
    raise exception 'authenticated has a forbidden privilege';
  end if;
  begin
    perform public.capture_item(a, '{"kind":"task","idempotency_key":"browser-0001","title":"x"}');
    raise exception 'a browser called capture_item';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.capture_keys;
    raise exception 'a browser read the ledger';
  exception when insufficient_privilege then null;
  end;
end;
$owner$;
reset role;

set local role anon;
do $anonymous$
begin
  if has_table_privilege(current_user, 'public.capture_keys', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_function_privilege(current_user, 'public.capture_item(uuid,jsonb)', 'EXECUTE') then
    raise exception 'anon has a forbidden privilege';
  end if;
  begin
    perform public.capture_item(current_setting('capture_test.a')::uuid, '{}'::jsonb);
    raise exception 'anon called capture_item';
  exception when insufficient_privilege then null;
  end;
end;
$anonymous$;
reset role;

-- PUBLIC holds no execute right either.
do $public$
begin
  if exists (select from information_schema.routine_privileges
             where routine_schema = 'public' and routine_name = 'capture_item' and grantee = 'PUBLIC') then
    raise exception 'PUBLIC can execute capture_item';
  end if;
end;
$public$;
rollback;
\echo 'capture_item SQL checks passed. All test changes rolled back.'

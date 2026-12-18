begin;

-- One row per captured item: the key an agent used, a digest of what it sent and the id it became.
-- Only the server writes it; the owner never reads it (row level security with no policy).
create table public.capture_keys (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null check (key ~ '^[A-Za-z0-9_-]{8,64}$'),
  digest text not null check (digest ~ '^[a-f0-9]{64}$'),
  item_id text not null,
  kind text not null check (kind in ('task', 'note')),
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.capture_keys enable row level security;
revoke all on table public.capture_keys from public, anon, authenticated, service_role;
grant select, insert on table public.capture_keys to service_role;   -- no policy: the owner never reads it

-- Adds one task (AppState key "agenda") or one note (AppState key "vault") to the owner's synced state, which
-- lives in tasks._state of the daily_logs row dated 1970-01-01 as { <key>: { v, t } }. The rows written are
-- exactly the shapes the app's own validators accept (agenda valid(), vault note()), so a merge keeps them.
-- Returns 'saved', 'duplicate', 'conflict', 'full' or 'invalid'. It never overwrites a value of an unexpected
-- type and changes nothing but the one map it adds to, that map's stamp and the row's updated_at.
create function public.capture_item(p_owner uuid, p_payload jsonb)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  c_upper constant bigint := 2251799813685248;                          -- 2^51, the app's stamp ceiling
  -- Characters the handler and the app refuse. Multi-line fields allow only \n.
  c_bad_multi constant text := '[\u0001-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]';
  c_bad_line constant text := '[\u0001-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]';
  -- What JavaScript's String.prototype.trim() removes, less the control characters refused above.
  c_edge constant text := '^[ \n\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[ \n\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$';
  c_bmp constant text := '[^\U00010000-\U0010FFFF]';                    -- removing these leaves the astral characters
  c_task_keys constant text[] := array['kind', 'idempotency_key', 'title', 'day', 'someday', 'deadline', 'period', 'time', 'end_time', 'tags', 'note'];
  c_note_keys constant text[] := array['kind', 'idempotency_key', 'text', 'subject', 'labels', 'source', 'url', 'prompt'];
  v_kind text;
  v_key text;
  v_digest text;
  v_item text;
  v_field text;
  v_value jsonb;
  v_text text;
  v_date date;
  v_tasks jsonb;
  v_state jsonb;
  v_target text;
  v_entry jsonb;
  v_val jsonb;
  v_map jsonb;
  v_entry_t bigint := 0;
  v_stamp bigint;
  v_read_at timestamptz;
  v_today text := to_char((now() at time zone 'America/New_York')::date, 'YYYY-MM-DD');
  v_row jsonb;
  v_tags jsonb;
  v_ledger text;
begin
  -- 1. Shape. The handler validates first; this repeats the checks so the function is safe on its own.
  if p_owner is null or jsonb_typeof(p_payload) is distinct from 'object'
      or octet_length(p_payload::text) > 32768 then             -- a bound for hostile data; the handler limits 16 KiB
    return 'invalid';
  end if;
  v_kind := case when jsonb_typeof(p_payload->'kind') = 'string' then p_payload->>'kind' end;
  v_key := case when jsonb_typeof(p_payload->'idempotency_key') = 'string' then p_payload->>'idempotency_key' end;
  if v_kind is null or v_kind not in ('task', 'note') or v_key is null or v_key !~ '^[A-Za-z0-9_-]{8,64}$'
      or exists (select from jsonb_object_keys(p_payload) as k(name)
                 where k.name <> all ((case when v_kind = 'task' then c_task_keys else c_note_keys end))) then
    return 'invalid';
  end if;
  for v_field, v_value in select e.key, e.value from jsonb_each(p_payload) as e loop
    continue when v_field in ('kind', 'idempotency_key');
    if v_field = 'someday' then
      if jsonb_typeof(v_value) <> 'boolean' then return 'invalid'; end if;
      continue;
    end if;
    if v_field in ('tags', 'labels') then
      if jsonb_typeof(v_value) <> 'array'
          or jsonb_array_length(v_value) > (case when v_field = 'tags' then 8 else 12 end)
          or exists (select from jsonb_array_elements(v_value) as x(item)
                     where jsonb_typeof(x.item) <> 'string'
                        or (v_field = 'tags' and x.item #>> '{}' !~ '^[a-z0-9][a-z0-9-]{0,23}$')
                        or (v_field = 'labels' and (x.item #>> '{}' ~ c_bad_line
                            or regexp_replace(x.item #>> '{}', c_edge, '', 'g') = ''
                            or char_length(x.item #>> '{}') + char_length(regexp_replace(x.item #>> '{}', c_bmp, '', 'g')) > 48))) then
        return 'invalid';
      end if;
      continue;
    end if;
    if jsonb_typeof(v_value) <> 'string' then return 'invalid'; end if;
    v_text := v_value #>> '{}';
    -- Lengths count UTF-16 code units, as the app does.
    if char_length(v_text) + char_length(regexp_replace(v_text, c_bmp, '', 'g')) > (case v_field
          when 'title' then 180 when 'note' then 2000 when 'text' then 4000 when 'subject' then 80
          when 'source' then 240 when 'url' then 1024 when 'prompt' then 300 else 10 end)
        or v_text ~ (case when v_field in ('note', 'text') then c_bad_multi else c_bad_line end)
        or (v_field in ('title', 'text', 'subject') and regexp_replace(v_text, c_edge, '', 'g') = '') then
      return 'invalid';
    end if;
    if v_field in ('day', 'deadline') then
      if v_text !~ '^\d{4}-\d{2}-\d{2}$' then return 'invalid'; end if;
      begin
        v_date := v_text::date;
      exception when others then
        return 'invalid';
      end;
      if to_char(v_date, 'YYYY-MM-DD') <> v_text or v_date < date '1900-01-01' or v_date > date '2200-12-31' then
        return 'invalid';
      end if;
    elsif v_field in ('time', 'end_time') and v_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      return 'invalid';
    elsif v_field = 'period' and v_text not in ('morning', 'daytime', 'evening') then
      return 'invalid';
    elsif v_field = 'url' and (
      v_text !~ '^https://'
      or v_text !~* '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*([/?#][^\s\\<>"`]*)?$'
      or v_text ~* '^https://[^/?#]*\.(localhost|local|internal|lan|home|test|invalid)([/?#]|$)'
    ) then
      return 'invalid';
    end if;
  end loop;
  if v_kind = 'task' then
    if not (p_payload ? 'title')
        or (p_payload->'someday' = 'true'::jsonb and p_payload ?| array['day', 'time', 'end_time'])
        or (p_payload ? 'end_time' and (not (p_payload ? 'time')
            or (p_payload->>'end_time') collate "C" <= (p_payload->>'time') collate "C")) then
      return 'invalid';
    end if;
  elsif not (p_payload ? 'text') then
    return 'invalid';
  end if;
  v_digest := encode(sha256(convert_to(p_payload::text, 'UTF8')), 'hex');   -- jsonb text is canonical

  -- 2. The item id follows from the owner, kind and key, so a retry can never make a second item.
  v_item := case v_kind when 'task' then 'p-' else 'n-' end
    || substr(encode(sha256(convert_to(p_owner::text || ':' || v_kind || ':' || v_key, 'UTF8')), 'hex'), 1, 24);

  -- 3. Lock the owner's state row. This is the only lock taken: it serialises every capture for the owner,
  -- and moving updated_at below makes the app's conditional write lose, read again and merge.
  insert into public.daily_logs (user_id, log_date, tasks, cardio, updated_at)
    values (p_owner, date '1970-01-01', '{}', '{}', date_trunc('milliseconds', now()))
    on conflict (user_id, log_date) do nothing;
  select l.tasks, l.updated_at into v_tasks, v_read_at
    from public.daily_logs as l
    where l.user_id = p_owner and l.log_date = date '1970-01-01'
    for update;

  -- 4. A key seen before: write nothing.
  select c.digest into v_ledger from public.capture_keys as c where c.user_id = p_owner and c.key = v_key;
  if found then
    return case when v_ledger = v_digest then 'duplicate' else 'conflict' end;
  end if;

  -- 5. Every container on the path must be what the app writes. Never overwrite a value of another type.
  v_target := case v_kind when 'task' then 'agenda' else 'vault' end;
  if jsonb_typeof(v_tasks) is distinct from 'object' then return 'invalid'; end if;
  v_state := coalesce(v_tasks->'_state', '{}'::jsonb);
  if jsonb_typeof(v_state) <> 'object' then return 'invalid'; end if;
  v_entry := v_state->v_target;
  if v_entry is not null then
    if jsonb_typeof(v_entry) <> 'object' or jsonb_typeof(v_entry->'t') is distinct from 'number'
        or (v_entry->>'t')::numeric < 0 or (v_entry->>'t')::numeric > c_upper
        or (v_entry ? 'v' and jsonb_typeof(v_entry->'v') <> 'object') then
      return 'invalid';
    end if;
    v_entry_t := floor((v_entry->>'t')::numeric)::bigint;
  end if;
  v_val := coalesce(v_entry->'v', case v_kind when 'task' then '{}'::jsonb
    else '{"notes": {}, "reviews": {}, "activity": []}'::jsonb end);
  if v_kind = 'note' and v_val ? 'notes' and jsonb_typeof(v_val->'notes') <> 'object' then return 'invalid'; end if;
  v_map := case v_kind when 'task' then v_val else coalesce(v_val->'notes', '{}'::jsonb) end;

  -- 6. The stamp: this millisecond, and always past the entry's own stamp.
  v_stamp := greatest(floor(extract(epoch from now()) * 1000)::bigint, v_entry_t + 1);
  if v_stamp > c_upper then return 'invalid'; end if;

  -- 7. The id is already there (live, edited, completed or deleted): record the key and write nothing.
  if v_map ? v_item then
    insert into public.capture_keys (user_id, key, digest, item_id, kind) values (p_owner, v_key, v_digest, v_item, v_kind);
    return 'duplicate';
  end if;

  -- 8. Bound the map.
  if (select count(*) from jsonb_object_keys(v_map)) >= 5000 then return 'full'; end if;

  -- 9. The row, in the app's own shape, added to its map.
  if v_kind = 'task' then
    v_row := jsonb_build_object(
      'title', regexp_replace(p_payload->>'title', c_edge, '', 'g'),
      'day', case when p_payload->'someday' = 'true'::jsonb then '9999-12-31' else coalesce(p_payload->>'day', v_today) end,
      'done', '', 'star', false, 'issue', '', 't', v_stamp);
    if p_payload ? 'period' then v_row := v_row || jsonb_build_object('period', p_payload->'period', 'periodAt', v_stamp); end if;
    if p_payload ? 'time' then v_row := v_row || jsonb_build_object('time', p_payload->'time', 'timeAt', v_stamp); end if;
    if p_payload ? 'end_time' then v_row := v_row || jsonb_build_object('endTime', p_payload->'end_time', 'endTimeAt', v_stamp); end if;
    select coalesce(jsonb_agg(u.tag order by u.tag collate "C"), '[]'::jsonb) into v_tags
      from (select distinct t.tag from jsonb_array_elements_text(coalesce(p_payload->'tags', '[]'::jsonb)) as t(tag)) as u;
    if jsonb_array_length(v_tags) > 0 then v_row := v_row || jsonb_build_object('tags', v_tags, 'tagsAt', v_stamp); end if;
    if coalesce(p_payload->>'note', '') <> '' then v_row := v_row || jsonb_build_object('note', p_payload->'note', 'noteAt', v_stamp); end if;
    if p_payload ? 'deadline' then v_row := v_row || jsonb_build_object('deadline', p_payload->'deadline', 'deadlineAt', v_stamp); end if;
    v_val := v_val || jsonb_build_object(v_item, v_row);
  else
    v_row := jsonb_build_object(
      'day', v_today, 't', v_stamp,
      'text', p_payload->'text',
      'subject', coalesce(p_payload->'subject', '"Inbox"'::jsonb),
      'tags', coalesce(p_payload->'labels', '[]'::jsonb),
      'source', coalesce(p_payload->'source', '""'::jsonb),
      'href', coalesce(p_payload->'url', '""'::jsonb),
      'prompt', coalesce(p_payload->'prompt', '""'::jsonb),
      'at', jsonb_build_object('text', v_stamp, 'subject', v_stamp, 'tags', v_stamp,
                               'source', v_stamp, 'href', v_stamp, 'prompt', v_stamp));
    v_val := v_val || jsonb_build_object('notes', v_map || jsonb_build_object(v_item, v_row));
  end if;
  v_state := v_state || jsonb_build_object(v_target, jsonb_build_object('v', v_val, 't', v_stamp));
  v_tasks := v_tasks || jsonb_build_object('_state', v_state);

  -- 10. The row version always moves on by at least a millisecond, as nextStamp() in state.js does.
  update public.daily_logs as l
    set tasks = v_tasks,
        updated_at = greatest(date_trunc('milliseconds', now()),
                              date_trunc('milliseconds', coalesce(v_read_at, '-infinity'::timestamptz)) + interval '1 millisecond')
    where l.user_id = p_owner and l.log_date = date '1970-01-01';

  -- 11. Record the key.
  insert into public.capture_keys (user_id, key, digest, item_id, kind) values (p_owner, v_key, v_digest, v_item, v_kind);
  return 'saved';
end;
$$;
revoke all on function public.capture_item(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.capture_item(uuid, jsonb) to service_role;

commit;

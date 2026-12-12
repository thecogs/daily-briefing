begin;

create table public.dispatch_editions (
  user_id uuid not null references auth.users(id) on delete cascade,
  issue_date date not null,
  published_at timestamptz not null,
  payload jsonb not null,
  primary key (user_id, issue_date),
  check (isfinite(issue_date) and isfinite(published_at)),
  check (jsonb_typeof(payload) = 'object' and payload ?& array['issue_date', 'published_at']),
  check (not (payload ?| array['owner', 'owner_id', 'p_owner', 'user_id'])),
  check (payload->>'issue_date' is not null and issue_date = (payload->>'issue_date')::date),
  check (payload->>'published_at' is not null and published_at = (payload->>'published_at')::timestamptz),
  check (issue_date = (published_at at time zone 'America/New_York')::date)
);

alter table public.dispatch_editions enable row level security;
revoke all on table public.dispatch_editions from public, anon, authenticated, service_role;
grant select on table public.dispatch_editions to authenticated;
grant select, insert, update on table public.dispatch_editions to service_role;
create policy "Owner reads personal dispatches"
  on public.dispatch_editions for select to authenticated
  using ((select auth.uid()) = user_id);

-- One transaction arbitrates races. ON CONFLICT locks the matching row even
-- when its WHERE condition skips an older or equal publication timestamp.
create function public.save_dispatch_edition(p_owner uuid, p_payload jsonb)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  issue date := (p_payload->>'issue_date')::date;
  stamp timestamptz := (p_payload->>'published_at')::timestamptz;
  status text;
begin
  insert into public.dispatch_editions as current_issue (user_id, issue_date, published_at, payload)
  values (p_owner, issue, stamp, p_payload)
  on conflict (user_id, issue_date) do update
    set published_at = excluded.published_at, payload = excluded.payload
    where excluded.published_at > current_issue.published_at;
  if found then
    return 'saved';
  end if;
  select case
    when published_at > stamp then 'stale'
    when payload = p_payload then 'duplicate'
    else 'conflict'
  end into strict status
  from public.dispatch_editions where user_id = p_owner and issue_date = issue;
  return status;
end;
$$;
revoke all on function public.save_dispatch_edition(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_dispatch_edition(uuid, jsonb) to service_role;

commit;

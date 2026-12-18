-- Read-only Google Calendar connection (supabase/functions/google-calendar).
-- The refresh token lives only in Supabase Vault; these tables hold its id,
-- the granted scope, the account label, the chosen calendars and pending
-- OAuth states (stored as SHA-256 hashes). Only the service role (the Edge
-- Function) can reach any of it. Safe to run more than once.
begin;

create extension if not exists supabase_vault with schema vault;

create table if not exists public.gcal_links (
  user_id uuid primary key references auth.users(id) on delete cascade,
  secret_id uuid,
  scope text,
  account text,
  calendars text[] not null default '{primary}',
  connected_at timestamptz,
  check (cardinality(calendars) between 1 and 20)
);

create table if not exists public.gcal_oauth_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid references auth.users(id) on delete cascade,
  expires_at timestamptz
);
create index if not exists gcal_oauth_states_expires_at on public.gcal_oauth_states (expires_at);

alter table public.gcal_links enable row level security;
alter table public.gcal_oauth_states enable row level security;
revoke all on table public.gcal_links, public.gcal_oauth_states from public, anon, authenticated;
grant select, insert, update, delete on table public.gcal_links, public.gcal_oauth_states to service_role;

-- Store or replace the owner's refresh token in Vault and point the link at it.
create or replace function public.gcal_save_token(p_user uuid, p_token text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  label text := 'gcal_refresh_' || p_user::text;
  sid uuid;
begin
  if p_user is null or p_token is null or length(p_token) not between 10 and 4096 then
    raise exception 'invalid token' using errcode = '22023';
  end if;
  select id into sid from vault.secrets where name = label;
  if sid is null then
    sid := vault.create_secret(p_token, label, 'Google Calendar read-only refresh token');
  else
    perform vault.update_secret(sid, p_token);
  end if;
  insert into public.gcal_links (user_id, secret_id) values (p_user, sid)
  on conflict (user_id) do update set secret_id = excluded.secret_id;
end;
$$;

-- The decrypted refresh token, or null when not connected.
create or replace function public.gcal_read_token(p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select d.decrypted_secret
  from public.gcal_links l
  join vault.decrypted_secrets d on d.id = l.secret_id
  where l.user_id = p_user;
$$;

-- Delete the token from Vault. The link row (and calendar choice) stays
-- until the function deletes it on disconnect.
create or replace function public.gcal_forget(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.gcal_links set secret_id = null where user_id = p_user;
  delete from vault.secrets where name = 'gcal_refresh_' || p_user::text;
end;
$$;

revoke all on function public.gcal_save_token(uuid, text), public.gcal_read_token(uuid), public.gcal_forget(uuid)
  from public, anon, authenticated;
grant execute on function public.gcal_save_token(uuid, text), public.gcal_read_token(uuid), public.gcal_forget(uuid)
  to service_role;

commit;

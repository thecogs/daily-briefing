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
revoke all on table public.gcal_links, public.gcal_oauth_states from public, anon, authenticated, service_role;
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
  -- Lock the link row first, so a save and a conditional forget never interleave.
  insert into public.gcal_links (user_id) values (p_user) on conflict (user_id) do nothing;
  perform 1 from public.gcal_links where user_id = p_user for update;
  select id into sid from vault.secrets where name = label;
  if sid is null then
    sid := vault.create_secret(p_token, label, 'Google Calendar read-only refresh token');
  else
    perform vault.update_secret(sid, p_token);
  end if;
  update public.gcal_links set secret_id = sid where user_id = p_user;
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
-- until the function deletes it on disconnect. With p_token, only while that
-- exact token is still the stored one (a refresh Google refused must not
-- forget a newer token a callback saved meanwhile). Returns whether it forgot.
drop function if exists public.gcal_forget(uuid);
drop function if exists public.gcal_forget(uuid, text);
create function public.gcal_forget(p_user uuid, p_token text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  sid uuid;
begin
  select secret_id into sid from public.gcal_links where user_id = p_user for update;
  if p_token is not null and not exists (
    select from vault.decrypted_secrets d where d.id = sid and d.decrypted_secret = p_token
  ) then
    return false;
  end if;
  update public.gcal_links set secret_id = null where user_id = p_user;
  delete from vault.secrets where id = sid or name = 'gcal_refresh_' || p_user::text;
  return true;
end;
$$;

-- Removing a link (disconnect, or the auth user being deleted, which cascades)
-- also removes its Vault secret, so no token is ever left behind.
create or replace function public.gcal_links_drop_secret()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.secret_id or name = 'gcal_refresh_' || old.user_id::text;
  return old;
end;
$$;
drop trigger if exists gcal_links_drop_secret on public.gcal_links;
create trigger gcal_links_drop_secret before delete on public.gcal_links
  for each row execute function public.gcal_links_drop_secret();

revoke all on function public.gcal_save_token(uuid, text), public.gcal_read_token(uuid), public.gcal_forget(uuid, text),
  public.gcal_links_drop_secret() from public, anon, authenticated, service_role;
grant execute on function public.gcal_save_token(uuid, text), public.gcal_read_token(uuid), public.gcal_forget(uuid, text)
  to service_role;

commit;

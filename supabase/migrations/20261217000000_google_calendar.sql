-- Read-only Google Calendar connection (supabase/functions/google-calendar).
-- The refresh token lives only in Supabase Vault; these tables hold its id,
-- the granted scope, the account label and Google subject, the chosen
-- calendars, pending OAuth states (stored as SHA-256 hashes) and a per-user
-- disconnect counter. Only the service role (the Edge Function) can reach any
-- of it. Safe to run more than once.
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
-- Google's stable subject for the account (the label can change); null when never read.
alter table public.gcal_links add column if not exists account_sub text;

create table if not exists public.gcal_oauth_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid references auth.users(id) on delete cascade,
  expires_at timestamptz
);
create index if not exists gcal_oauth_states_expires_at on public.gcal_oauth_states (expires_at);
-- The disconnect generation the state was issued under (see gcal_epochs).
alter table public.gcal_oauth_states add column if not exists epoch bigint not null default 0;

-- Per-user disconnect generation, kept apart from gcal_links (which a disconnect deletes). Every
-- disconnect moves it on, so a callback started before it can no longer save a connection.
create table if not exists public.gcal_epochs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  epoch bigint not null default 0
);

alter table public.gcal_links enable row level security;
alter table public.gcal_oauth_states enable row level security;
alter table public.gcal_epochs enable row level security;
revoke all on table public.gcal_links, public.gcal_oauth_states, public.gcal_epochs from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.gcal_links, public.gcal_oauth_states to service_role;
-- The function reads the epoch; only gcal_disconnect and gcal_connect (security definer) change it.
grant select on table public.gcal_epochs to service_role;

-- Save a new connection in one transaction: refuse it if a disconnect moved the user's epoch on
-- since p_epoch (the state's), else lock the link row, store or replace the refresh token in Vault,
-- and set the granted scope, the account label and subject, and the time. The same account is
-- decided by Google's subject; by the label only when no subject was ever stored. Another
-- account's calendar ids mean nothing here, so a changed account starts again from {primary}.
-- Returns {"stale": true} (nothing written) or {"previous": token-or-null}: the previous token
-- only when the account changed and p_sub was read (for the function to revoke at Google after
-- this commits); on the same account it may be the same grant.
drop function if exists public.gcal_save_token(uuid, text);
drop function if exists public.gcal_connect(uuid, text, text, text);
create or replace function public.gcal_connect(p_user uuid, p_token text, p_scope text, p_account text,
  p_sub text, p_epoch bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  label text := 'gcal_refresh_' || p_user::text;
  sid uuid;
  prev_sid uuid;
  prev_account text;
  prev_sub text;
  prev_token text;
  now_epoch bigint;
  changed boolean;
begin
  if p_user is null or p_token is null or length(p_token) not between 10 and 4096 or p_epoch is null then
    raise exception 'invalid token' using errcode = '22023';
  end if;
  -- The epoch row first, in the same order as gcal_disconnect, so the two never interleave.
  insert into public.gcal_epochs (user_id) values (p_user) on conflict (user_id) do nothing;
  select epoch into now_epoch from public.gcal_epochs where user_id = p_user for update;
  if now_epoch <> p_epoch then
    return jsonb_build_object('stale', true);
  end if;
  insert into public.gcal_links (user_id) values (p_user) on conflict (user_id) do nothing;
  -- Lock the link row first, so a connect, a forget and a reconcile never interleave.
  select secret_id, account, account_sub into prev_sid, prev_account, prev_sub
    from public.gcal_links where user_id = p_user for update;
  changed := case when p_sub is not null and prev_sub is not null then prev_sub <> p_sub
    else coalesce(prev_account, '') <> coalesce(p_account, '') end;
  if prev_sid is not null then
    select decrypted_secret into prev_token from vault.decrypted_secrets where id = prev_sid;
  end if;
  select id into sid from vault.secrets where name = label;
  if sid is null then
    sid := vault.create_secret(p_token, label, 'Google Calendar read-only refresh token');
  else
    perform vault.update_secret(sid, p_token);
  end if;
  update public.gcal_links
    set secret_id = sid, scope = p_scope, account = p_account, connected_at = now(),
        account_sub = coalesce(p_sub, case when changed then null else account_sub end),
        calendars = case when changed then '{primary}'::text[] else calendars end
    where user_id = p_user;
  if changed and p_sub is not null and prev_token is distinct from p_token then
    return jsonb_build_object('previous', prev_token);
  end if;
  return jsonb_build_object('previous', null);
end;
$$;

-- Save the owner's calendar choice only while the link still holds the account (label and subject)
-- the caller read, so a selection left hanging never lands on another account connected since, or
-- on a link a disconnect removed. Returns whether it saved.
create or replace function public.gcal_select(p_user uuid, p_account text, p_sub text, p_to text[])
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.gcal_links set calendars = p_to
    where user_id = p_user and account is not distinct from p_account and account_sub is not distinct from p_sub;
  return found;
end;
$$;

-- Disconnect in one transaction: move the user's epoch on and delete the link (its trigger removes
-- the Vault secret). Returns the token it held, or null, for revoking at Google afterwards.
create or replace function public.gcal_disconnect(p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  prev_token text;
begin
  insert into public.gcal_epochs (user_id, epoch) values (p_user, 1)
    on conflict (user_id) do update set epoch = public.gcal_epochs.epoch + 1;
  select d.decrypted_secret into prev_token
    from public.gcal_links l join vault.decrypted_secrets d on d.id = l.secret_id
    where l.user_id = p_user;
  delete from public.gcal_links where user_id = p_user;
  return prev_token;
end;
$$;

-- Compare-and-set for the cleaned calendar choice: save p_to only while the stored choice is
-- still p_from and the account is still p_account (what the caller read), so a slow request
-- never overwrites a newer selection. Returns the stored choice afterwards (null: no link).
create or replace function public.gcal_reconcile(p_user uuid, p_account text, p_from text[], p_to text[])
returns text[] language plpgsql security definer set search_path = '' as $$
declare
  result text[];
begin
  update public.gcal_links set calendars = p_to
    where user_id = p_user and calendars = p_from and account is not distinct from p_account
    returning calendars into result;
  if not found then
    select calendars into result from public.gcal_links where user_id = p_user;
  end if;
  return result;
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

revoke all on function public.gcal_connect(uuid, text, text, text, text, bigint), public.gcal_reconcile(uuid, text, text[], text[]),
  public.gcal_select(uuid, text, text, text[]), public.gcal_disconnect(uuid),
  public.gcal_read_token(uuid), public.gcal_forget(uuid, text), public.gcal_links_drop_secret()
  from public, anon, authenticated, service_role;
grant execute on function public.gcal_connect(uuid, text, text, text, text, bigint), public.gcal_reconcile(uuid, text, text[], text[]),
  public.gcal_select(uuid, text, text, text[]), public.gcal_disconnect(uuid),
  public.gcal_read_token(uuid), public.gcal_forget(uuid, text) to service_role;

commit;

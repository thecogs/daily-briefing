# Google Calendar (read-only)

The app can show your Google Calendar events next to your own tasks. It only reads: it never creates, changes or deletes anything in Google Calendar.

How it works:

- Signing in to the app is unchanged. Calendar access is a separate, second Google permission that you grant once from the app.
- A Supabase Edge Function, `google-calendar`, runs that permission flow with its own Google OAuth client and asks only for `calendar.readonly`, `openid` and `email`.
- Google's long-lived refresh token is kept in Supabase Vault (encrypted). The browser never sees it, and it never appears in a URL, a response or a log.
- Only one account can use it: the Supabase user whose id is in `GCAL_OWNER_ID`. Anyone else gets `forbidden`.
- The function fetches events when the app asks for them. Nothing is copied into `daily_logs`.

## One-time setup

### 1. Google (signed in as the account whose calendar you want)

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project (or pick an existing personal one).
2. **APIs & Services → Library**: enable **Google Calendar API**.
3. **Google Auth Platform** (older consoles call it **OAuth consent screen**):
   - If it offers **Personal** mode for your account, use it. *Unverified: whether Personal mode is offered depends on the account; we have not confirmed it for yours.*
   - Otherwise choose **External**, fill in the app name and your email, and then under **Audience** press **Publish app** so the status is **In production**. Do not leave it in **Testing**: Google expires refresh tokens from Testing apps after 7 days, so the connection would silently break every week.
   - Because the app is not verified by Google, the consent screen will warn "Google hasn't verified this app". As the owner, choose **Advanced → Go to … (unsafe)** to continue. That is expected for a private app.
4. **Data access** (or **Scopes**): add `.../auth/calendar.readonly`, `openid` and `.../auth/userinfo.email`.
5. **Clients → Create client**: type **Web application**. Under **Authorised redirect URIs** add exactly:

   ```
   https://hppgdbhadeqzmocqlybw.supabase.co/functions/v1/google-calendar/callback
   ```

   No JavaScript origins are needed.
6. Copy the **Client ID** and **Client secret**. Keep the secret out of every file and chat.

### 2. Supabase

1. **Database → Extensions**: check that `supabase_vault` is enabled (it is on new projects; the migration also enables it).
2. Apply the migration from this repo:

   ```sh
   supabase db push
   ```

   It creates `gcal_links`, `gcal_oauth_states` and the token functions, all reachable only by the service role.
3. Set the five secrets (replace each `<...>`; paste real values only into your terminal):

   ```sh
   supabase secrets set \
     GCAL_CLIENT_ID='<client id from step 1.6>' \
     GCAL_CLIENT_SECRET='<client secret from step 1.6>' \
     GCAL_REDIRECT_URI='https://hppgdbhadeqzmocqlybw.supabase.co/functions/v1/google-calendar/callback' \
     GCAL_APP_URL='https://thecogs.github.io/daily-briefing/' \
     GCAL_OWNER_ID='<your Supabase user id>'
   ```

   Your user id is in the Supabase dashboard under **Authentication → Users** (the **UID** column on your row). It is the same value as `DISPATCH_OWNER_ID`.
4. Deploy the function (the `--no-verify-jwt` flag matches `supabase/config.toml`; Google's callback carries no Supabase token, so the function checks your session itself):

   ```sh
   supabase functions deploy google-calendar --no-verify-jwt
   ```

### 3. In the app

Press **Connect Google Calendar**, choose the calendar's Google account, allow read access, and you land back in the app on `#calendar/connected`. Then pick which calendars to show (up to 20; your main calendar is chosen to start with).

## Disconnecting

Press **Disconnect** in the app. The function asks Google to revoke the token, deletes it from Vault and removes the link. If Google can't be reached, it is still removed on our side; you can also remove access yourself at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## Troubleshooting

After the Google screen you come back to `#calendar/connected` or `#calendar/failed/<code>`:

| Code | Meaning | Fix |
|---|---|---|
| `denied` | You pressed Cancel or didn't allow access. | Connect again and allow it. |
| `state` | The sign-in link was used twice, took more than 10 minutes, or was tampered with. | Press Connect again. |
| `scope` | You unticked the calendar permission. | Connect again and leave the calendar permission ticked. |
| `exchange` | Google refused the code. Usually a wrong client secret or a redirect URI that doesn't match exactly. | Check `GCAL_CLIENT_SECRET` and that the redirect URI in Google and in `GCAL_REDIRECT_URI` are identical. |
| `server` | The database couldn't save the token. | Check the migration is applied and `supabase_vault` is enabled. |

From the app's calls (`{error: "<code>"}`):

| Code | Meaning | Fix |
|---|---|---|
| `unauthenticated` (401) | Not signed in, or the session expired. | Sign in again. |
| `forbidden` (403) | Signed in as someone other than `GCAL_OWNER_ID`. | Use the owner account, or fix `GCAL_OWNER_ID`. |
| `not_connected` (409) | No calendar connected yet. | Press Connect. |
| `reconnect_required` (409) | Google no longer accepts the token (revoked, password changed, or the app was in Testing for over 7 days). The stored token has been deleted. | Press Connect again; if it keeps happening weekly, publish the Google app to In production. |
| `scope_missing` (403) | The token doesn't include calendar read access. | Disconnect, then connect again. |
| `rate_limited` (429) | Google asked us to slow down. `retry_after` says how many seconds to wait. | Wait and retry. |
| `bad_request` (400) | Bad action, dates or calendar ids (ranges are at most 460 days). | A bug in the caller. |
| `upstream` (502) | Google or the database didn't answer properly. | Retry; check the function's logs in Supabase (they never contain tokens). |

If only some calendars fail, `events` still returns the rest and lists the failed calendar ids in `partial`.

## Checks

- `node --test tests/google-calendar-fn.test.mjs` tests the function with fake Google and Supabase responses (no network).
- `tests/gcal-rls.sql` checks the database privileges on a disposable local Supabase database (instructions at the top of the file).

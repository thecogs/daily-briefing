# Google Calendar (read-only)

The app can show your Google Calendar events next to your own tasks. It only reads: it never creates, changes or deletes anything in Google Calendar.

How it works:

- Signing in to the app is unchanged. Calendar access is a separate, second Google permission that you grant once from the app.
- A Supabase Edge Function, `google-calendar`, runs that permission flow with its own Google OAuth client and requests exactly three scopes: `openid`, `email` and `https://www.googleapis.com/auth/calendar.readonly`. It does not ask Google to fold in other permissions you have given the same project, so the stored token can only read calendars.
- Google's long-lived refresh token is kept in Supabase Vault (encrypted). The browser never sees it, and it never appears in a URL, a response or a log.
- Only one account can use it: the Supabase user whose id is in `GCAL_OWNER_ID`. Anyone else gets `forbidden`.
- The function fetches events when the app asks for them. Nothing is copied into `daily_logs`.

## One-time setup

### 1. Google (signed in as the account whose calendar you want)

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a **new project used only for this**. Don't reuse an existing project: its other permissions and settings would sit alongside this one, and the audience mode (Personal, Internal or External) is chosen once, when the consent screen is first set up.
2. **APIs & Services → Library**: enable **Google Calendar API**.
3. **Google Auth Platform** (older consoles call it **OAuth consent screen**):
   - If it offers **Personal** mode for your account, choose it now: it is a one-time choice made when the project's consent screen is created. *Unverified: whether Personal mode is offered depends on the account; we have not confirmed it for yours.*
   - Otherwise choose **External**, fill in the app name and your email, and then under **Audience** press **Publish app** so the status is **In production**. Do not leave it in **Testing**: Google expires refresh tokens from Testing apps after 7 days, so the connection would silently break every week.
   - Because the app is not verified by Google, the consent screen will warn "Google hasn't verified this app". As the owner, choose **Advanced → Go to … (unsafe)** to continue. That is expected for a private app.
4. **Data access** (or **Scopes**): add `.../auth/calendar.readonly`, `openid` and `.../auth/userinfo.email` (the `email` scope). These are the only three the function requests.
5. **Clients → Create client**: type **Web application**. Under **Authorised redirect URIs** add exactly:

   ```
   https://hppgdbhadeqzmocqlybw.supabase.co/functions/v1/google-calendar/callback
   ```

   No JavaScript origins are needed.
6. Copy the **Client ID** and **Client secret**. Keep the secret out of every file and chat.

### 2. Supabase

1. **Database → Extensions**: search for `supabase_vault` and check that it is enabled. If it isn't, enable it there. (The migration also runs `create extension if not exists supabase_vault`, but checking first tells you whether Vault is available on your project.)
2. Apply the migration by hand. Don't use `supabase db push`: this repo applies its SQL by hand (see `supabase/schema.sql` and `docs/DISPATCH.md`), and `db push` would also try to run the Dispatch migration, which is not safe to run twice.
   - Open **SQL Editor → New query**, paste the whole of `supabase/migrations/20261217000000_google_calendar.sql`, and press **Run** once.
   - It creates `gcal_links`, `gcal_oauth_states`, `gcal_epochs` (a per-user counter that every Disconnect moves on), the token functions and a trigger that removes the Vault secret whenever a link is deleted, all reachable only by the service role. Running it again is harmless, and so is running it over an earlier version of the same file.
3. Link the CLI to the project (once per computer), so the next two commands reach the right project:

   ```sh
   supabase link --project-ref hppgdbhadeqzmocqlybw
   ```

4. Set the five secrets (replace each `<...>`; paste real values only into your terminal):

   ```sh
   supabase secrets set \
     GCAL_CLIENT_ID='<client id from step 1.6>' \
     GCAL_CLIENT_SECRET='<client secret from step 1.6>' \
     GCAL_REDIRECT_URI='https://hppgdbhadeqzmocqlybw.supabase.co/functions/v1/google-calendar/callback' \
     GCAL_APP_URL='https://thecogs.github.io/daily-briefing/' \
     GCAL_OWNER_ID='<your Supabase user id>'
   ```

   Your user id is in the Supabase dashboard under **Authentication → Users** (the **UID** column on your row). It is the same value as `DISPATCH_OWNER_ID`.
5. Deploy the function (the `--no-verify-jwt` flag matches `supabase/config.toml`; Google's callback carries no Supabase token, so the function checks your session itself). The site may ship first:

   ```sh
   supabase functions deploy google-calendar --no-verify-jwt
   ```

   Until it is deployed, the browser can't reach the function: Supabase's 404 for a missing function fails the browser's cross-origin check, so the request fails without a readable reply. On a device that has never had a reply from the function, the app treats that (after one retry a few seconds later) or a readable 404 as not set up: one quiet line in Account, "Google Calendar isn’t set up yet.", with no Focus prompt and no error. It checks again every time the app is opened or reloaded, at most once an hour while the page stays open, and whenever you press **Refresh**. Once the device has had a reply, a failed request is reported as "Couldn’t reach Google Calendar." as usual.

   After deploying, open Account: you should see **Connect Google Calendar** (and the same button at the top of Focus). If Account still says "Google Calendar isn’t set up yet." and shows no Connect, reload the app or press **Refresh** in Account.

### 3. In the app

Press **Connect Google Calendar**, choose the calendar's Google account, allow read access, and you land back in the app on `#calendar/connected`. Then pick which calendars to show (up to 20; your main calendar is chosen to start with). Connecting as a different Google account starts again from that account's main calendar, and the function asks Google to revoke the previous account's token once the new one is saved. "The same account" means the same Google account id (its stable subject), not the same email; for a connection saved before that id was stored, the email decides. Reconnecting the same account never revokes anything, and neither does a connection whose Google account id couldn't be read.

The app fetches 60 days back through 400 days ahead, at most 5,000 events. Month says so on a month outside that window. A calendar you unsubscribe from in Google drops out of your choice by itself. Working-location entries ("Home", "Office") are not shown. A timed event that would end before it starts on the same day (across the autumn clock change) shows its start time only.

**Dismiss** on the Focus prompt hides it on that device; Connect stays in Account.

## Disconnecting

Press **Disconnect** in the app. The function cancels any Connect still waiting on Google's consent screen (and refuses one already on its way back from Google), deletes the token from Vault, removes the link and asks Google to revoke the token. Deleting your Supabase user also deletes the link and its Vault secret. If Google can't be reached, it is still removed on our side; you can also remove access yourself at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## Troubleshooting

After the Google screen you come back to `#calendar/connected` or `#calendar/failed/<code>`:

| Code | Meaning | Fix |
|---|---|---|
| `denied` | You pressed Cancel or didn't allow access. | Connect again and allow it. |
| `state` | The sign-in link was used twice, took more than 10 minutes, was tampered with, or you disconnected while it was finishing. | Press Connect again. |
| `scope` | You unticked the calendar permission. | Connect again and leave the calendar permission ticked. |
| `exchange` | Google refused the code. Usually a wrong client secret or a redirect URI that doesn't match exactly. | Check `GCAL_CLIENT_SECRET` and that the redirect URI in Google and in `GCAL_REDIRECT_URI` are identical. |
| `server` | The database couldn't save the token. The function gives the new token back to Google, unless it may be the token already stored for the same account. | Check the migration is applied and `supabase_vault` is enabled. |

From the app's calls (`{error: "<code>"}`):

| Code | Meaning | Fix |
|---|---|---|
| `unauthenticated` (401) | Not signed in, or the session expired. | Sign in again. |
| `forbidden` (403) | Signed in as someone other than `GCAL_OWNER_ID`. | Use the owner account, or fix `GCAL_OWNER_ID`. |
| `not_connected` (409) | No calendar connected yet, or you disconnected. | Press Connect. |
| `reconnect_required` (409) | Google no longer accepts the token (revoked, unused for six months, or the app was in Testing for over 7 days). The stored token has been deleted, but the connection and your calendar choice are kept, and the app keeps showing the last events it had, marked out of date. | Press Connect again; if it keeps happening weekly, publish the Google app to In production. |
| `scope_missing` (403) | The token doesn't include calendar read access. | Disconnect, then connect again. |
| `conflict` (409) | A calendar choice was refused because the connection changed after the request read it (another Google account was connected, or you disconnected). Nothing was saved. The app reads the connection again and shows what is there now. | Choose the calendars again. |
| `rate_limited` (429) | Google asked us to slow down. `retry_after` says how many seconds to wait. Refresh waits; Connect and Disconnect don't. | Wait and retry. |
| `bad_request` (400) | Bad action, dates or calendar ids (ranges are at most 460 days). | A bug in the caller. |
| `upstream` (502) | Google or the database didn't answer properly, including a Google reply without its list of calendars or events, a calendar list with an unusable entry, or one with no calendars at all. Your calendar choice is never changed from such a reply. | Retry; check the function's logs in Supabase (they never contain tokens). |

If only some calendars fail (an error, a malformed reply, too many pages, or events cut by the 5,000 cap), `events` still returns the rest and lists those calendar ids in `partial`. The app keeps the last events it had for them and marks the calendar out of date.

In the app:

| Message | Meaning |
|---|---|
| Google Calendar isn’t set up yet. | The `google-calendar` function isn't deployed. Shown when this device has never had a reply from it and the browser can't reach it while online (or it answers 404). The app checks again at most once an hour, or when you press Refresh. |
| Your Google Calendar connection changed. | A calendar choice was refused (`conflict`). The app has read the connection again; choose the calendars again if needed. |
| Google Calendar is out of date. | The last refresh failed or is over 15 minutes old. The events shown are the last ones fetched. A failure is kept with the saved events, so after a reload the warning stays and the app checks again straight away (after a rate limit, once Google's wait is over). |
| Only events nearest today are kept on this device. | The events didn't fit in this device's 1.5 MB calendar budget, or didn't leave 256 KB of browser storage free for the app's own saves, so the farthest ones were left out. |
| Couldn’t save the calendar on this device. | Browser storage is full or blocked, so not even an empty calendar copy leaves 256 KB free. No calendar copy is kept on the device; the open tab still shows its events. Nothing else was changed. |
| Finish your draft or activity before connecting. | A dialog with a draft, a typed answer or an activity is open. Connecting leaves the page, so finish or close it first. |

## Checks

- `node --test tests/google-calendar-fn.test.mjs` tests the function with fake Google and Supabase responses (no network).
- `tests/gcal-rls.sql` checks the database privileges, the one-transaction connect (including the account subject and the disconnect epoch), the compare-and-set calendar clean-up and selection, the one-transaction disconnect, the conditional forget and the secret clean-up on a disposable local Supabase database (instructions at the top of the file).

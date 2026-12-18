# Private Dispatch delivery

Grok Bot archives each edition in Google Drive and sends the same structured edition to Supabase. The app reads signed-in users’ own editions. Drive enforces access when they open a file. The app does not scan Drive. Publishing the static site alone does not connect either service.

## Preview without a receiver

Open **Today → Archive → Preview JSON** and choose [example.json](example.json). The preview stays in this tab until reload. Its file references are fictional. Remove both optional Drive fields or replace them with private test files before testing real links. Archive search covers loaded editions. Load older editions or choose a date to go further back.

## Set up one owner

1. Start with an isolated Supabase project and the app’s existing Google sign-in setup. Apply the [migration](../supabase/migrations/20261212000000_dispatch_editions.sql) once. The Data API must expose the public schema. Signed-in clients may read only their own rows. Only the server role may call the write function.
2. In Edge Function secrets, set `DISPATCH_OWNER_ID` to the intended Supabase Auth user’s UUID and `DISPATCH_WRITE_TOKEN` to an independent random 32-byte value encoded as hex. The [function](../supabase/functions/dispatch-inbox/index.ts) uses the hosted project’s built-in service secret. Keep secrets and real editions out of the repo, client, prompts and logs.
3. Deploy only `dispatch-inbox` to the intended project. Preserve its [function-specific settings](../supabase/config.toml). The handler checks its own bearer token and rejects browser origins. Leave JWT checks on for other protected functions.
4. In the personal Grok Bot, add the deployed function endpoint as a remote Streamable HTTP MCP server. Put only the independent write token in the connector’s secure bearer field. Verify it exposes `save_dispatch` and, once the capture migration is applied, `capture_item`. The token can write or correct the configured owner’s editions. Revoke it if exposed.
5. Connect Google Drive to that Bot. Verify **My Drive → Daily Briefing → Dispatch** is restricted to the intended account, including inherited permissions. On the Bot’s **Details** tab, select the existing routine, choose **Edit**, append [routine.txt](routine.txt) and verify the saved schedule. Never grant public access to make a link work.

## Capture tool (`capture_item`)

The same function also exposes `capture_item`, which adds one task to the planner or one note to Notes for the configured owner. It uses the same endpoint, bearer token, origin refusal, size limit and timeout as `save_dispatch`. The [input schema](../supabase/functions/dispatch-inbox/schema.mjs) is closed. Each call needs an `idempotency_key`. Resend the same key with the same payload after an unconfirmed result: it returns `duplicate`. The same key with a different payload returns `conflict`. The [migration](../supabase/migrations/20261218000000_capture_item.sql) adds the `capture_item` function and a ledger table that only the server role can use.

Rollout order: ship the client release first and let every device load it, then apply the migration and deploy the function. A tab still on the old release drops the new task fields (`note`, `deadline`) from a captured task that no current device has seen yet. After deploying, verify the connector lists both tools.

## Verify before relying on it

- Run `node --test tools/test-dispatch.mjs tests/dispatch-inbox.test.mjs tests/capture-shapes.test.mjs` from the repo root. These tests simulate services. Run [the SQL checks](../tests/dispatch-rls.sql) only on a fresh, empty local Supabase database after applying the migration. The script requires psql and rolls back its fixtures. [The capture checks](../tests/capture-rpc.sql) follow the same rules.
- Use synthetic content on staging. **Test** runs real actions. Check owner access, rejection of other accounts and anonymous reads, blocked browser writes, and [payload validation](../supabase/functions/dispatch-inbox/schema.mjs). An identical resend returns `duplicate`. A newer timestamp replaces that day’s edition. Earlier or conflicting deliveries leave the stored row intact.
- Check one scheduled run with the computer closed. Verify one original, one JSON file, one readable edition and correct private links. Drive allows identical filenames. An approval may block delivery. Check run history before retrying. If the receiver is disconnected, preview the archived JSON manually.

Repeat setup with fresh credentials for production only after staging passes. To stop delivery, remove the routine amendment and revoke the connector token. Preserve the archive.

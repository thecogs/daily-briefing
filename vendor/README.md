# Vendored libraries

Third-party code served from this repo instead of a CDN, so the app starts offline and a CDN outage or an unpinned tag can't break it.

| File | Library | Version | Source | SHA-384 |
|---|---|---|---|---|
| `supabase-js-2.117.2.js` | `@supabase/supabase-js`, UMD build (`dist/umd/supabase.js`), defines `window.supabase` | 2.117.2 | https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js | `sha384-Rj26LVGvoeRVR6+mwQmFfcR3QOBEwT+ZmuCWpuiqeTzJpCs0ER4ITAWGb4Hiy3Ok` |

- Downloaded 2026-12-03. Byte-identical to `package/dist/umd/supabase.js` in the npm tarball `supabase-js-2.117.2.tgz`, whose integrity matched the registry (`sha512-eSG2VKnHR+Clp1PmidZ1/weJ8PJwoybjva3L2GgKqFG4YDS1Iqmc61psKGZP5xw6OMT2O7ZorPR42PY6q1BOXg==`).
- License: MIT, copied as `supabase-js-LICENSE.txt`.
- `index.html` loads it with the matching `integrity` attribute. To upgrade: download the new UMD file, rename it with its version, compute `openssl dgst -sha384 -binary FILE | base64`, update the `<script>` tag, `sw.js` (`SHELL` list, and bump `VERSION`) and this table.

The extra navigation glyphs use SVG paths from [Lucide](https://lucide.dev/),
pinned to lucide-static 1.91.0. The paths are inline, with local stroke sizing.
The app loads no icon library or font. See [the license](lucide-LICENSE.txt).

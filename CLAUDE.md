# Secure client file requests

Full plan: `docs/plan.md`. Follow its "Rules for the coding agent" section exactly.

## Status
- **Step 1 is closed** (2026-12-24). Its throwaway code stays in `spike/`, which Git ignores; the product code goes elsewhere.
- **Step 2 is done** (2026-12-24): `src/shared/crypto/`, exact format in `docs/encryption-format.md`. Checked in Node, Chrome, Edge and Firefox; Safari is untested.
- **Step 3 is done** (2026-12-24): both Workers, the database and all routes, exact rules in `docs/api.md`. Local only: nothing is deployed, the migration isn't applied to the real database, and no Worker secret is set.
- **Step 4 is done** (2026-12-24): the owner and client pages, exact rules in `docs/pages.md`. Local only. Checked in Chrome, Edge and Firefox; Safari, a real phone and a screen reader are untested. Start step 5 only when the user asks.
- For step 6: the browser and header tests must also cover the demo page.
- To deploy, `CLIENT_ORIGIN` (the client Worker's address) and `RECIPIENT_NAME` (who receives the files) must be set, or the build stops. The user still has to choose the name. Also turn on the 401 answer for background requests in Access.
- For step 5: add the privacy notice and its link on the client page.
- For step 5: the hourly job removes expired requests (reuse `deleteRequest`), abandoned uploads, R2 objects without a row, and events older than 90 days.
- Before launch, check on real Cloudflare: CPU time, 20 uploads at once, a real sign-in, and an upload without `Content-Length`.
- Done (2026-12-24): EU R2 bucket and EU D1 database, both named `secure-file-share`. 25 MB through a Worker: at most 1 ms CPU. CSP page passes on `workers.dev` in Chrome and Edge.
- Decided (2026-12-24): two Workers on `workers.dev`, one for the owner (all behind Access) and one public for clients. Own domain comes later.
- Done: Access protects the whole owner test Worker, and the owner's real sign-in was accepted (1 ms CPU).
- Decided: the limit stays at 25 MB. It worked on the user's own phone; an older phone is untested.
- All test Workers are deleted.

## Hard rules
- Cloudflare free tier only. No paid service without asking.
- Vue 3 SFCs + TypeScript + Vite, no SSR. Worker in plain TypeScript.
- All encryption through `@hpke/core` (exact pinned version) and Web Crypto. Never a custom scheme.
- Never send a private key, recovery code, file name or plaintext to the server.
- Never use `unsafe-inline`, `unsafe-eval` or an extra domain in the CSP. Never weaken a security check to fit a limit. No `v-html`, `style` attribute, browser storage or `console` call in the pages.
- Made-up sample data only.
- Never commit secrets or test private keys, and never print them.

## Code layout
- Encryption: `src/shared/crypto/`, tests in `test/crypto/`. No barrel file, so the client Worker can import the token code without `@hpke/core`.
- Workers: `src/owner-worker/` and `src/client-worker/`, shared limits and input checks in `src/shared/`, database in `migrations/`, tests in `test/api/`. Workers must not import `src/shared/crypto/file.ts`.
- Pages: `src/pages/`, tests in `test/browser/` (installed Chrome and Firefox, no browser download). Pages must not import Zod or Worker code.
- Check everything with `npm run check` (type check, dry-run build and tests).
- Run the tests through npm, not `npx vitest`: `scripts/vitest.mjs` works around a failure when the folder is opened as `c:\` instead of `C:\`.

## Environment
- Windows 11. Use the project-local Wrangler 4 (`npx wrangler`); the global one is outdated.
- Two Cloudflare accounts are visible to Wrangler: always set `account_id` in the Wrangler config.
- `gkdevservices.com` DNS is on IONOS, not Cloudflare; `www` is a CNAME to Cloudflare Pages.

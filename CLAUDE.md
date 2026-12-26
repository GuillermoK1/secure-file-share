# Secure client file requests

Full plan: `docs/plan.md`. Follow its "Rules for the coding agent" section exactly.

## Status
- **Step 1 is closed** (2026-12-24). Its throwaway code stays in `spike/`, which Git ignores; the product code goes elsewhere.
- **Step 2 is done** (2026-12-24): `src/shared/crypto/`, exact format in `docs/encryption-format.md`. Checked in Node, Chrome, Edge and Firefox; Safari is untested.
- **Step 3 is done** (2026-12-24): both Workers, the database and all routes, exact rules in `docs/api.md`. The migration was applied to the real database on 2026-12-25.
- **Step 4 is done** (2026-12-24): the owner and client pages, exact rules in `docs/pages.md`. Local only. Checked in Chrome, Edge and Firefox; Safari, a real phone and a screen reader are untested.
- **Step 5 is done** (2026-12-24): the cleanup job (`docs/api.md`) and the privacy notice (`docs/pages.md`). The user approved the text in `docs/privacy-notice.md`; ask before changing it. Local only. The R2 lifecycle rule (30 days) is on since 2026-12-25.
- **Step 6 is done** (2026-12-24): the demo page at `/demo` of the client Worker, exact rules in `docs/pages.md`. The user approved the text in `docs/demo-page.md`; ask before changing it. Local only. Checked in Chrome and Firefox.
- **Step 7, part 1 is done** (2026-12-25), on the PC only: the security review (`docs/security-review.md`), the README, a draft breach plan (`docs/breach-plan.md`, the user has to fill in its table) and the launch list (`docs/launch.md`).
- **Step 7, part 2 (the launch) is done** (2026-12-26), tag `v1.0.0`. Both Workers are online since 2026-12-25. Since 2026-12-26 their only addresses are `owner.gkdevservices.com` (`file-requests-owner`, all behind Access) and `files.gkdevservices.com` (`file-requests`); `workers.dev` is off. The settings of the domain are in `docs/launch.md`. Never write the account name or the Access team address in this public repository: they hold part of a private email address. Still open: `docs/launch.md`, "Before a real client uses it". Decided by the user (2026-12-25): of the cleanup job's six runs an hour, five delete at most 1 request each and do nothing else, and one does the other tasks. Measured on Cloudflare: 4 and 5 ms, with a limit of 10 ms. Don't put more work into a run without measuring it there. Every change on Cloudflare needs the user's approval first.
- The code is public since 2026-12-25: https://github.com/GuillermoK1/secure-file-share, with dependency alerts, secret scanning and push protection on. Never commit anything private, such as a filled-in breach plan. Commits use `info@gkdevservices.com` as author (local Git setting); check `git log` for a private address before each push. Push only when the user approved it.
- To deploy, `CLIENT_ORIGIN` (`https://files.gkdevservices.com`), `RECIPIENT_NAME` (who receives the files) and `PRIVACY_CONTACT` (email address in the privacy notice) must be set, or the build stops. Chosen by the user: `RECIPIENT_NAME` is `GK Dev Services` (2026-12-25, `Alpha` before) and `PRIVACY_CONTACT` is `info@gkdevservices.com`. The tests keep their own sample values.
- Decided (2026-12-24): the list of document types stays as it is. The tool has no field for a client's name, only the neutral reference.
- Done (2026-12-24): EU R2 bucket and EU D1 database, both named `secure-file-share`. 25 MB through a Worker: at most 1 ms CPU. CSP page passes on `workers.dev` in Chrome and Edge.
- Decided (2026-12-24): two Workers, one for the owner (all behind Access) and one public for clients. The user chose the two addresses on 2026-12-26.
- API tests against the live address must stay under 40 calls in 10 seconds, or the rate limit answers 429.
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
- Pages: `src/pages/`, tests in `test/browser/` (installed Chrome and Firefox, no browser download). Pages must not import Zod or Worker code. The demo page (`src/pages/client/demo/`) must never send anything.
- Check everything with `npm run check` (type check, dry-run build and tests).
- Run the tests through npm, not `npx vitest`: `scripts/vitest.mjs` works around a failure when the folder is opened as `c:\` instead of `C:\`.

## Environment
- Windows 11. Use the project-local Wrangler 4 (`npx wrangler`); the global one is outdated.
- Two Cloudflare accounts are visible to Wrangler: always set `account_id` in the Wrangler config.
- `gkdevservices.com` DNS is on Cloudflare since 2026-12-26 (Free plan, same account as the Workers); the domain registration and the email stay at IONOS. `www` is a CNAME to Cloudflare Pages. Never change the MX, SPF, DKIM or DMARC records.

# Launch list

Every change that puts the tool online, in order. Done so far (2026-12-25): section 1, sections 3 and 4 (both Workers are online), in section 2 the bucket check, the 30-day rule and the tables, and in section 5 everything except deleting the test requests. **The cleanup job failed its check twice** and needs another change: see the table. Each change on Cloudflare needs the owner's approval first. Use made-up files only.

`<account>` is the name in the account's `workers.dev` address. Commands are for PowerShell, in the project folder. **You** means the owner, at the computer.

## 1. Before anything goes online

| Step | Who |
| --- | --- |
| Turn on two-factor authentication for Cloudflare and for the email account that receives the sign-in codes | You |
| Send a test email to `info@gkdevservices.com` and check that it arrives | You |
| Check that `git status` is clean. Run `npm ci`, `npm audit` and `npm run check` | Claude |
| In the Cloudflare dashboard, check how much R2 storage the other buckets use. This tool can add 5 GB, and the free amount is 10 GB | You |

## 2. Storage

| Change | How | Undo |
| --- | --- | --- |
| Check that the bucket is private (no change) | `npx wrangler r2 bucket dev-url get secure-file-share --jurisdiction eu` and `npx wrangler r2 bucket domain list secure-file-share --jurisdiction eu` | |
| Delete anything older than 30 days, in case the cleanup job fails | `npx wrangler r2 bucket lifecycle add secure-file-share delete-after-30-days --expire-days 30 --jurisdiction eu`, then `lifecycle list` | `lifecycle remove` |
| Create the tables | `npx wrangler d1 migrations list secure-file-share --remote --config src/owner-worker/wrangler.jsonc`, then the same with `apply` | Delete the tables. They are empty until the first use |
| Budget alert at the lowest amount accepted | Manage Account > Billing > Billable Usage > Create budget alert. It only warns, it doesn't stop anything | Delete the alert |
| Read and accept the data processing agreement | [Cloudflare's agreement](https://www.cloudflare.com/cloudflare-customer-dpa/) is part of its self-serve terms. Look for it in the account settings too, and save a copy | |

## 3. Owner Worker

Access should be on before the page is online. If Cloudflare doesn't allow that for a draft Worker, deploy first and turn Access on right after. Nothing can leak in between: the page holds no secret, and the API refuses every call without a valid sign-in.

1. **You:** run `npx wrangler secret put OWNER_EMAIL --config src/owner-worker/wrangler.jsonc` and type your address. This creates the Worker as a draft. Do the same for `TEAM_DOMAIN` (`<team>.cloudflareaccess.com`).
2. **You:** Workers & Pages > `file-requests-owner` > Access > Protect this Worker behind Access. Choose **All traffic**, and allow your email address only.
3. **You:** in Zero Trust > Access controls > Applications, open the new application:
   - Copy the audience tag (AUD), and save it with `npx wrangler secret put ACCESS_AUD --config src/owner-worker/wrangler.jsonc`.
   - Under Cookie settings, turn **HttpOnly** on and set **SameSite** to **Lax**. Both are weaker by default. Strict can cause endless redirects.
   - Set the session to 8 hours. The default is 24. Also set Access controls > Access settings > **Set your global session duration** to 15 minutes, the shortest. That account-wide session lasts 24 hours by default, and renews the first one without asking for a code. It applies to every application behind Access.
   - Turn on the 401 answer for background requests, if the application offers it. The page also handles a redirect.
   - Optional, still open: ask for an authenticator app too. Register it at `<team>.cloudflareaccess.com/AddMfaDevice` (this is separate from the one for the Cloudflare dashboard), then choose Custom MFA settings and **Require every login** in the application's MFA tab.
4. **Claude:** deploy it.

   ```powershell
   $env:CLIENT_ORIGIN = 'https://file-requests.<account>.workers.dev'
   npx wrangler deploy --config src/owner-worker/wrangler.jsonc
   ```

If `secret put` fails on the draft, put the three values in a JSON file outside the project, deploy with `--secrets-file <path>`, and delete the file. Use any text as `ACCESS_AUD` until Access is on: every call is refused until the real one is set.

## 4. Client Worker

**Claude:**

```powershell
$env:RECIPIENT_NAME = 'GK Dev Services'
$env:PRIVACY_CONTACT = 'info@gkdevservices.com'
npx wrangler deploy --config src/client-worker/wrangler.jsonc
```

## 5. Checks on the live addresses

If a check fails, take the Worker offline (see `breach-plan.md`) and fix it first.

| Check | Expected | Who |
| --- | --- | --- |
| Owner page, one of its scripts and an API route, in a private window | Each asks for a sign-in or refuses | Claude |
| Preview addresses of both Workers | Off | Claude |
| Every owner route on the client Worker | 404 | Claude |
| Headers of every page and script on both Workers | Exactly those in `_headers` | Claude |
| `/demo`, `/demo.html` and `/demo/` | `/demo` has both policies. The other two redirect to it | Claude |
| Client pages in a clean browser | No cookie and no added script. Cloudflare adds `NEL` and `Report-To`, which let a browser report failed connections to Cloudflare | Claude |
| Upload without `Content-Length`, and one with a changed byte | Cloudflare adds the missing length, so an unchanged file arrives (200). A wrong size gets 400 and a changed byte 422, and nothing stays in storage | Claude |
| 20 uploads at once on one link | Exactly 10 arrive | Claude |
| Sign in, set up the key, save the recovery code in a password manager, create a link | Works, and only you see the code | You |
| Open the link on your phone, send a 25 MB file and a small one, then download and open both | Both are unchanged. Try Safari too if you can | You |
| Revoke the application's tokens in Zero Trust while the owner page is open, wait 30 seconds, then press the Refresh button in the page (not the browser's) | "Your sign-in has expired". Reloading signs you in again without a code while the account-wide session lasts. With 15 minutes, a later reload asks for a new login (checked) | You |
| CPU time of each kind of request, with `npx wrangler tail --format json` | Under 10 ms | Claude |
| Cleanup runs with 10 requests that are due, 10 files each | Under 10 ms a run, and the requests and files are gone. **Result (2026-12-25): all gone, but over the limit.** All 10 in one run: 21 ms. 2 a run: 13, 13, 10, 13 and 7 ms. Nothing to delete: 2 ms. Another change is needed, then measure again | Claude |
| Delete all test requests | No request and no file is left | You |

For the upload checks, Claude needs two test links from you. The check of the cleanup job needs 10 made-up requests whose dates are changed directly in the database. Do it before any real request exists.

## 6. After the checks

- **You:** link the demo (`/demo`) from your portfolio.
- **Claude:** tick the open items in `plan.md`, update `CLAUDE.md` and the status in `README.md`, commit, and tag the commit as the live version.
- **You:** run `npx wrangler logout`. Until then, anyone who uses this computer can change the live pages.

**To go back to an earlier version:** `npx wrangler rollback --config <the Worker's file>`. It doesn't change the database or the stored files.

## Every month

Read the dependency alerts on GitHub, and run `npm audit` and `npm outdated`. A security fix in `@hpke/core`, Vue or Zod needs an update, `npm run check` and a new deployment.

## Before a real client uses it

- `RECIPIENT_NAME` is `GK Dev Services` since 2026-12-25. If the registered name is different, or another business uses the tool, put that name there and check the privacy notice again.
- Fill in a private copy of `breach-plan.md`. The one in the repository is public.
- Move to your own domain, as described in `plan.md`. Also turn on **Always Use HTTPS** for the zone and add a rate limiting rule for `/api/*`. Neither exists on `workers.dev`: browsers force HTTPS there, but nothing limits the number of calls.
- If another business uses the tool, sign a contract that covers Article 28 of the GDPR first.

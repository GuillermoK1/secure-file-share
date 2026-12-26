# Launch list

Every change that puts the tool online, in order. **All of it was done by 2026-12-26**, except the authenticator app (optional) and signing out of Wrangler. The first live version has the tag `v1.0.0`. After the move to the own domain on 2026-12-26, these checks of section 5 were repeated: sign-in, owner routes, headers, client pages, a changed byte, more uploads at once than places, and a photo sent from a phone. The others were not, because that code didn't change. Each change on Cloudflare needs the owner's approval first. Use made-up files only.

Commands are for PowerShell, in the project folder. **You** means the owner, at the computer.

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
   $env:CLIENT_ORIGIN = 'https://files.gkdevservices.com'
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
| Cleanup runs with several requests that are due, 10 files each, and 10 unfinished uploads | Under 10 ms a run, and all of it is gone. **Result (2026-12-25): passed at the third try.** 10 requests in one run took 21 ms, and 2 a run took 7 to 13 ms. Now 1 a run takes 4 ms (three runs measured), and the hourly tidying run 5 ms | Claude |
| Delete all test requests | No request and no file is left | You |

For the upload checks, Claude needs two test links from you. The check of the cleanup job needs made-up requests whose dates are changed directly in the database. Do it before any real request exists.

## 6. After the checks

- **Claude:** tick the open items in `plan.md`, update `CLAUDE.md` and the status in `README.md`, commit, and tag the commit as the live version.
- **You:** run `npx wrangler logout` when no more changes are planned. Until then, anyone who uses this computer can change the live pages.

**To go back to an earlier version:** `npx wrangler rollback --config <the Worker's file>`. It doesn't change the database or the stored files.

## The domain

Clients use `files.gkdevservices.com` and the owner `owner.gkdevservices.com`. Each address is in its Worker's Wrangler config, so a deployment creates its DNS record and certificate. `workers_dev` and `preview_urls` are off, so there is no other way in. Access protects the whole owner Worker and therefore [every address of it](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

These settings are in the Cloudflare dashboard, under the domain, and not in this repository:

| Setting | Value | Why |
| --- | --- | --- |
| SSL/TLS > Edge Certificates > Always Use HTTPS | On | A first visit without HTTPS is redirected |
| Configuration Rule for the two addresses | Rocket Loader, Email Obfuscation, Real User Monitoring and Zaraz off | They can add or change scripts |
| Security > Settings > Bot Fight Mode | Off for the whole domain | It adds its own script |
| Rate limiting rule (the free plan has one) | Path starts with `/api/`: more than 40 requests in 10 seconds from one IP address are blocked for 10 seconds | Slows down someone who wants to use up the daily limits. A client who sends 10 files needs 21 requests. Checked: it blocks, and ends after about 10 seconds. Cloudflare counts roughly, so the block started after about 60 quick requests. Other paths have no limit |
| Redirect Rule | `gkdevservices.com` leads to `www.gkdevservices.com` | For the website, not for this tool |

## Every month

Read the dependency alerts on GitHub, and run `npm audit` and `npm outdated`. A security fix in `@hpke/core`, Vue or Zod needs an update, `npm run check` and a new deployment.

## Before a real client uses it

- `RECIPIENT_NAME` is `GK Dev Services` since 2026-12-25. If the registered name is different, or another business uses the tool, put that name there and check the privacy notice again.
- Fill in a private copy of `breach-plan.md`. The one in the repository is public.
- If another business uses the tool, sign a contract that covers Article 28 of the GDPR first.

# Secure client file requests: first-version plan

Dec 24, 2026 · @Guillermo

An accountant or lawyer sends a client a link, the client uploads documents, and only the person who asked can open them. The first version takes about 62 hours and is designed to cost $0 on Cloudflare’s free tier. Cloudflare still asks for payment details before it turns on two of the services used here. It runs on free `workers.dev` addresses, and should move to your own domain before a real client uses it.

It replaces collecting IDs and payslips by email, where copies stay in inboxes for years. For your portfolio, it shows encryption, access control and automatic deletion in one small product.

Three choices shape the design:

- **Files are encrypted before they leave the client’s browser.** Cloudflare only ever stores a version that nobody but the owner can read.
- **The link can add files but never open them.** Someone who intercepts it can’t read what the client sent.
- **Everything has a deletion date.** Files disappear without anyone remembering to delete them.

## First-version scope

The first version has one owner, who signs in, and clients who never create an account.

| Person | What they can do |
| --- | --- |
| Owner | Create a request, copy its link, download and decrypt files, close a request, delete it early, read the access log |
| Client | Open the link, see what is being asked for, upload files, see that each one arrived |

| Limit | Value |
| --- | --- |
| Link lifetime | 7 days by default, 14 at most |
| Files per request | 10, up to 25 MB each |
| File deletion | 7 days after the link expires or is closed |
| Total storage | 5 GB across all requests, then new uploads are refused |

**Left for later:** your own domain, several users, email notifications, passkeys, resumable uploads, a Spanish version, and a log that can prove it wasn’t altered.

**Keep the real tool private.** A public upload tool would let strangers use your account to share files you can’t inspect. On your portfolio, publish a demo page that runs the same encryption code on sample files inside the visitor’s browser and uploads nothing. Its own security policy tells the browser to block every upload.

## Free tier fit

The design fits the free limits, with one catch: file storage (R2) and sign-in (Zero Trust) both need payment details on your Cloudflare account.

- **R2** requires you to [complete a checkout](https://developers.cloudflare.com/r2/get-started/), even for free use. If you go over the free amount, Cloudflare charges you instead of stopping the service.
- **Zero Trust Free** also [asks for payment details](https://developers.cloudflare.com/cloudflare-one/setup/), and says you will not be charged.

| Service | Free limit | Effect on this tool |
| --- | --- | --- |
| [R2 storage](https://developers.cloudflare.com/r2/pricing/) | 10 GB a month, 1 million writes, 10 million reads | The app stops at 5 GB and 500 uploads a day, which is at most 15,500 file writes a month |
| [Workers](https://developers.cloudflare.com/workers/platform/limits/) | 100,000 requests a day, 10 ms of CPU per request | Encryption runs in the browser. The Workers only check and pass files through |
| Request size | 100 MB | A 25 MB file fits in one upload |
| Scheduled jobs | 5 per account | This tool uses 1 |
| [D1 database](https://developers.cloudflare.com/d1/platform/pricing/) | 100,000 rows written a day, [500 MB per database](https://developers.cloudflare.com/d1/platform/limits/) | Far more than needed |
| [Zero Trust](https://www.cloudflare.com/plans/sase-zero-trust.md) | 50 users | You need 1 |

The Workers and D1 daily limits are shared with your privacy checker if both run in the same account. R2’s free amount is shared with the other buckets already in this account.

**CPU has been tested.** Passing a 25 MB file through a deployed Worker took at most 1 ms per request, including a sign-in check with a test key. The real Access check, measured once on its own, also took 1 ms. If a request ever goes over 10 ms, the fallback is Workers Paid at $5 a month.

**If you don’t want to add payment details,** store the encrypted files in D1 in pieces of under 2 MB, and build your own sign-in. That adds work, limits you to about 400 MB of files, and leaves deleted files recoverable for 7 days. I recommend R2 and Zero Trust.

## Architecture

Two Workers share the same storage, each with its own `workers.dev` address. Neither holds anything that can open a file.

*Diagram: Files are readable only in the two browsers (architecture · who can read the files)*

+ Client browser (highlighted) · Opens the link, with no account · Encrypts each file for the owner
+ Owner browser (highlighted) · Creates requests and copies links · Unlocks the private key and decrypts files
+ Cloudflare Access · Lets in one email address only
+ Client Worker, public · Serves the client and demo pages, checks every link, enforces limits · Has no route that lists, downloads or deletes files
+ Owner Worker, behind Access · Serves the owner page, checks every sign-in · Every 10 minutes, deletes whatever has expired
+ R2 storage, EU · Encrypted files only
+ D1 database, EU · Requests, encrypted file names, access log
+ Client browser → Client Worker: Encrypted files + link token
+ Owner browser ↔ Cloudflare Access
+ Cloudflare Access ↔ Owner Worker
+ Client Worker ↔ R2 storage, EU
+ Client Worker ↔ D1 database, EU
+ Owner Worker ↔ R2 storage, EU
+ Owner Worker ↔ D1 database, EU

| Part | Choice | Reason |
| --- | --- | --- |
| Addresses | `file-requests-owner.<account>.workers.dev` for the owner, `file-requests.<account>.workers.dev` for clients | Free, and your current domain stays as it is |
| Code | One repository. Both Workers share the same limits, input checks and types | A rule can’t end up different in each Worker |
| Pages | Vue 3 + Vite, built as three static pages. The owner page goes in the owner Worker, the client and demo pages in the client Worker | The build puts scripts in separate files, so a strict security policy needs no exceptions. Static pages also use no Worker CPU |
| API | Plain TypeScript Workers, with Zod checks on every input | Small, fast and easy to test |
| Owner sign-in | Cloudflare Access on the whole owner Worker, for all traffic | You don’t write or store passwords, and Access [covers every address of that Worker](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) |
| Files | R2 bucket with EU jurisdiction | It [can’t be changed later](https://developers.cloudflare.com/r2/reference/data-location/) |
| Records | D1 with EU jurisdiction | It [can’t be added later](https://developers.cloudflare.com/d1/configuration/data-location/) |

**What the split does and doesn’t protect.** A routing mistake can’t expose the owner page, because the client Worker doesn’t contain it. Both Workers can still reach the same bucket and database, so the client Worker must check every call.

### Moving to your own domain

Cloudflare [recommends `workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) only for personal or hobby projects, and clients may not trust a link without your brand. Move before a real client uses the tool:

1. Move the domain’s DNS to Cloudflare, or use a separate domain. The DNS for `gkdevservices.com` is at IONOS, so copy every record first, including email (MX) and `www`.
2. Close the open requests, because their links use the old address.
3. Give each Worker a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), update the client address in the owner page, and turn off `workers.dev` on both.
4. Add one [Configuration Rule](https://developers.cloudflare.com/rules/configuration-rules/settings/) for these addresses that turns off Rocket Loader, Email Obfuscation, Web Analytics and Zaraz. They can add or change scripts on your pages.
5. Keep Bot Fight Mode off. It [adds its own script](https://developers.cloudflare.com/bots/reference/javascript-detections/), which can’t be turned off separately. It isn’t among the Configuration Rule settings, so check whether your main site depends on it.
6. Repeat the sign-in and security policy tests on the new addresses.
7. Link the demo from the portfolio. The `workers.dev` address isn’t suitable for that, because it shows the account name.

## Encryption and keys

Each file is locked with the owner’s public key, and only the owner’s private key can unlock it. Use HPKE, a published standard (RFC 9180), through the [`@hpke/core`](https://raw.githubusercontent.com/dajiaji/hpke-js/main/README.md) library. Don’t design your own scheme.

### First-time setup

1. The owner’s browser creates a P-256 key pair and a random 128-bit recovery code.
2. A key derived from the code with HKDF-SHA256 encrypts the key pair with AES-256-GCM. D1 stores only that encrypted copy.
3. The owner saves the code in a password manager and types it back once to confirm.

### Creating a request

1. The owner enters the recovery code to unlock the key pair. It stays in memory and is gone after a page reload.
2. The browser creates a random 256-bit link token and sends the server only its SHA-256 hash.
3. The link is `/u#<token>.<public key>` on the client Worker’s address, which is set when the owner page is built. Browsers don’t send the part after `#` when they load a page. Because the key is in the link, the database can’t swap it for another one.

### Sending and opening a file

1. The client’s browser creates a new HPKE context for each file, with AES-256-GCM. It seals the file name and type first, then the contents.
2. The request id, file id and format version go in as authenticated data, so encrypted files can’t be swapped between requests.
3. The owner’s browser opens both parts in the same order and saves the file. It never displays it.

### What this doesn’t protect against

- **A lost recovery code.** Nobody can recover the files, including you. Say this clearly during setup. Starting again means deleting the old key and its files by hand.
- **Changed website code.** Someone who takes over your Cloudflare or GitHub account could publish a page that leaks files. Protect both accounts with strong two-factor authentication.
- **Harmful files.** The server can’t scan what it can’t read. Warn the owner before each download.
- **An unaudited library.** `@hpke/core` passes the standard’s official test vectors, but its authors say it has not been formally audited. Say so in your README.

## Data and API

Five small tables and ten routes cover the first version. Owner routes exist only in the owner Worker, and client routes only in the client Worker.

| Table | Main columns |
| --- | --- |
| `owner_key` | Encrypted key pair, format version |
| `requests` | Id, reference, document types, token hash, link expiry, deletion date, status, file count, total bytes |
| `files` | Id, request id, status, size, SHA-256 of the encrypted file, HPKE public value, sealed name and type |
| `events` | Time, request id, file id, event type, actor (owner, client or system) |
| `usage` | Total bytes reserved, uploads today |

| Route | Who | What it does |
| --- | --- | --- |
| `GET /api/owner/key`, `POST /api/owner/key` | Owner | Read the encrypted key pair, or save it once |
| `GET /api/owner/requests`, `POST /api/owner/requests` | Owner | List with log, or create |
| `POST /api/owner/requests/:id/close` | Owner | Stop uploads now |
| `DELETE /api/owner/requests/:id` | Owner | Delete the files now |
| `GET /api/owner/files/:id` | Owner | Download the encrypted file and log it |
| `POST /api/u/files` | Client | Reserve a place for one file |
| `PUT /api/u/files/:id` | Client | Send the encrypted file |

The tenth route, `GET /api/u/request`, gives the client page the reference, document types and limits. Client routes read the token from the `Authorization` header, never from the address.

### How an upload works

1. **Reserve.** One D1 statement checks the expiry and every limit, then adds to the counters. Two uploads at the same moment can’t both take the last place.
2. **Send.** The Worker requires a `Content-Length` that matches the reserved size, then streams the file to R2. R2 [checks the SHA-256 hash](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) itself, which saves Worker CPU. Each reservation allows one attempt, so a file can’t be overwritten and a failed upload needs a new reservation.
3. **Confirm.** The file is marked as received only if the request is still open. If not, the client Worker deletes it from R2.
4. **Clean up.** The owner Worker’s cleanup job removes reservations that are more than an hour old and returns their space.

## Security checklist

The main risks are someone else reaching the owner’s side, and changed page code. Finish every item before launch.

### Access

- [x] Check the Access token (`Cf-Access-Jwt-Assertion`) in the owner Worker on every API route: signature, issuer, audience, expiry and your email address. Cloudflare’s simpler `ctx.access` [isn’t available with static files](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).
- [x] Protect the owner Worker with Access for all traffic, not only previews. Turn off preview addresses on both Workers.
- [x] On owner routes that change something, require the owner Worker’s exact `Origin` and the header `X-Requested-With: XMLHttpRequest`. This blocks requests triggered by other sites, and by your other Workers: browsers treat all addresses under `<account>.workers.dev` as one site.
- [x] Send no CORS headers from either Worker, so pages on other addresses can’t read the answers.
- [x] Handle an expired sign-in. Turn on the `401` response for background requests in Access, and send `X-Requested-With` on [every owner request](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/). On a `401`, ask the owner to reload the page, sign in and enter the recovery code again.
- [x] Give the same answer for a wrong, expired or closed link, so nobody learns which ones existed.
- [x] Check that a file belongs to the request behind the token on every client call.

### Pages

- [x] Send the Content Security Policy described below on every page, with `Referrer-Policy: no-referrer`.
- [x] Keep the token and keys out of logs, error messages, `localStorage` and analytics.
- [x] Treat file names as hostile text. Remove path characters before saving, and never use `v-html`.
- [x] Use a lockfile, dependency alerts and secret scanning. Pin the exact `@hpke/core` version.

### Content Security Policy (CSP)

The CSP tells the browser to run only your own files, so injected code can’t read a document before it’s encrypted. Start with this policy:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

- [x] Put the policy in the `_headers` file. Cloudflare [doesn’t apply that file](https://developers.cloudflare.com/workers/static-assets/headers/index.md) to responses from Worker code, so the API must set its own security headers.
- [x] Give the demo page a second policy, `connect-src 'none'`. Browsers enforce both, so the demo can’t send files with background requests.
- [x] Set Vite’s [`build.assetsInlineLimit`](https://vite.dev/config/build-options.html) to `0`. By default, Vite turns files under 4 KB into `data:` addresses, which this policy blocks.
- [x] Use Vue single-file components only. Their templates are [compiled during the build](https://vuejs.org/guide/scaling-up/tooling.html), so the page doesn’t need `unsafe-eval`.
- [x] Style with classes, not `style=""` attributes in templates, because the browser may block them.

On your own domain, Cloudflare can also add scripts to your pages. “Moving to your own domain” explains how to turn that off.

### Limits and cost

- [x] Enforce 10 files and 25 MB per file, 5 GB in total and 500 uploads a day in D1, not only in the page.
- [x] Set a [budget alert](https://developers.cloudflare.com/billing/understand/usage-based-billing/) at the lowest amount Cloudflare accepts. It only warns you, so the app’s own limits do the real work.
- [x] When a daily limit is reached, refuse the request with a clear message. Never skip a check.

### Tests that must exist

- [x] A changed byte, a swapped file or the wrong key makes decryption fail with a clear error.
- [x] A client link can’t list, download or delete anything.
- [x] The client Worker answers 404 on every owner route, even with a valid sign-in.
- [x] Twenty uploads at once never exceed the 10-file limit.
- [x] A real browser opens every page of the production build, uploads, downloads and decrypts a file, and reports no CSP violations. Don’t test this on Vite’s development server, because it loads scripts and styles differently.
- [x] The same test runs once on both live `workers.dev` addresses. **Result:** done by hand on a phone and a computer, with a 25 MB file and a photo. The client pages also showed no messages in Chrome and Firefox. The browser console of the live owner page wasn’t checked.
- [x] An expired sign-in shows the reload message instead of failing silently.

## GDPR checklist

Encryption lowers the risk, but the files are still personal data, so the usual duties apply. This is a working checklist, not legal advice.

| Data | Why it is needed | Kept for |
| --- | --- | --- |
| Encrypted files | To deliver them to the owner | 7 days after the link expires or is closed |
| Sealed file names and types | To label downloads | Same as the files |
| Reference and document types | To tell the client what to send | Same as the files |
| Access log, with no names or IP addresses | To show who did what, and when | 90 days |
| Owner’s email, held by Cloudflare Access | To sign in | While the account exists. Free-plan logs last [up to 24 hours](https://www.cloudflare.com/plans/sase-zero-trust.md) |

- [x] Ask the owner for a neutral reference such as `2026-014`, not a client’s name. The server can read this field.
- [x] Let the owner pick document types from a list, and ask them to request only what they need.
- [x] Before the upload button, show who receives the files, why, when they are deleted, and a link to the privacy notice.
- [x] Delete from R2 first, then from D1, and log the result. Add an R2 [lifecycle rule](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) that removes anything older than 30 days, in case the cleanup job fails.
- [x] State in the notice that deleted database records stay recoverable for [7 more days](https://developers.cloudflare.com/d1/platform/limits/). The files themselves are not in that database.
- [x] Accept Cloudflare’s data processing agreement and name Cloudflare in the notice. EU jurisdiction covers where data is stored, not where every request is handled.
- [x] Use no analytics or advertising cookies. Mention the Access sign-in cookie in the notice.
- [ ] Write down what you would do after a breach, including who to notify and the 72-hour deadline for telling the authority. The draft is in `breach-plan.md`. It stays open until the owner has filled in a private copy.

**If another business uses it,** that business decides why the data is collected, and you process it for them. You then need a contract that covers the points in [Article 28](https://gdpr-info.eu/art-28-gdpr/), including deletion, security and Cloudflare’s role. Until you have one, use sample files only.

For your portfolio text, [Article 32](https://www.legislation.gov.uk/eur/2016/679/article/32/adopted) names encryption as an example of a suitable security measure. Say the tool “supports” GDPR duties, not that it “is GDPR compliant”.

## Build schedule

The 62 hours take just over a week and a half at 40 hours a week, or just over three weeks at 20. These are estimates for you coding alone.

| Step | Hours | Done when |
| --- | --- | --- |
| 1. Test the risky parts | 8 | The five checks below have answers |
| 2. Encryption and keys | 12 | Files survive a round trip, and every tampering test fails safely |
| 3. Requests, uploads and log | 14 | Limits hold when many uploads arrive at once |
| 4. Owner and client pages | 10 | They work on a phone and with a keyboard only, and the CSP browser test passes |
| 5. Deletion and privacy notice | 6 | An expired request disappears without manual work |
| 6. Portfolio demo page | 4 | It runs on sample files and makes no upload |
| 7. Security review and launch | 8 | Every checklist item is ticked, and the demo is linked from your portfolio |

If time runs short, move step 6 to later and show a short screen recording instead. Don’t cut steps 2, 5 or 7.

### Start here

Finish these checks before building anything else, because each one could change the plan:

- [x] Turn on R2 and Zero Trust Free. Create the R2 bucket and the D1 database with EU jurisdiction. **Result:** done, both named `secure-file-share`.
- [x] Send a 25 MB file through a deployed Worker to R2 and back, 10 times. Record the CPU time of each request, including the Access token check. If any goes over 10 ms, stop and decide between a smaller file limit and the $5 plan. **Result:** 1 ms at most, using a test sign-in key.
- [x] Encrypt a 25 MB file on the oldest phone you can borrow. If the page crashes, lower the limit to 10 MB. **Result:** 25 MB worked 3 times in a row on your own phone, so the limit stays at 25 MB. No older phone was tested.
- [x] Open the owner page, one of its script files and an owner API route in a private window. Each must ask for sign-in or refuse. The same API route on the client Worker must answer 404. **Result:** passed, and the owner’s real sign-in was accepted.
- [x] Deploy a small Vue page with the full security policy to a `workers.dev` address. It must load, encrypt a file and save it with no policy errors in the browser console. **Result:** passed in Chrome and Edge.

### Rules for the coding agent

- Target Cloudflare’s free tier, and don’t add a paid service without asking.
- Build the pages with Vue 3 single-file components, TypeScript and Vite. Don’t add server rendering.
- Keep the two Workers separate. Never add an owner page or owner route to the client Worker.
- Work through the schedule in order, and stop after step 1 to report the measurements.
- Use `@hpke/core` and the browser’s Web Crypto for all encryption. Never write your own algorithm or change the scheme without asking.
- Never send a private key, recovery code, file name or unencrypted file to the server.
- Never weaken or skip a security check to fit a limit. Refuse the request instead.
- Never fix a blocked script or style with `unsafe-inline`, `unsafe-eval` or an extra domain. Change the code, or stop and ask.
- Write a test for every item in the security checklist that code can check.
- Use made-up sample files only, never real documents.

### Portfolio page

Show the demo, the architecture drawing, and a short text on why the link can’t open files. Include the section on what the design doesn’t protect against, because clients who care about security will look for it. Once you move to your own domain, a subdomain such as `files.gkdevservices.com` keeps it under your brand.

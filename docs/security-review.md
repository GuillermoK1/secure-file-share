# Security review before launch

25 December 2026, by Claude, of the whole code after step 6. This is the project's own review, not an independent audit.

**Result:** no way was found to read a file, a file name, the private key or the recovery code without being the owner. One missing header and one unreliable test were fixed. The points under "Still open" must be done before launch.

## What was checked

- All code in `src/`, `scripts/` and `migrations/`, read line by line against the checklists in `plan.md`
- The whole Git history, for secrets and private details
- All 223 packages in the lockfile: known vulnerabilities, registry signatures, download addresses and install scripts
- Extra attempts on the built Workers: 64 odd addresses that could redirect to another site or skip a header, doubled and malformed `Authorization` headers, unusual methods, and replacing the owner's key
- All tests, in the local simulator, Chrome and Firefox

Nothing on Cloudflare was checked or changed. That is part of `launch.md`.

## Findings

| # | Finding | Severity | State |
| --- | --- | --- | --- |
| 1 | No `Strict-Transport-Security` header. It makes no difference on `workers.dev`, where browsers always use HTTPS. On your own domain, someone on the same network could have changed the first page over plain HTTP | Low | Fixed in both Workers |
| 2 | Every commit carried a private email address as its author. It would have become public with the code | Medium for privacy | Fixed: the history now has the business address |
| 3 | Access creates its sign-in cookie without `HttpOnly` and with `SameSite=None`. The owner Worker checks `Origin` itself, so this isn't a hole, only a missing second barrier | Low | Step in `launch.md` |
| 4 | Without care, the owner page would be public for a few minutes, until Access is on. It holds no secret, and the API refuses every call | Low | The order in `launch.md` avoids it |
| 5 | There was no procedure for replacing a leaked or lost key. Links that are still open would keep using the old one | Low | Written in `breach-plan.md`, and tried in the simulator |
| 6 | One test of the hourly job failed at 9 of 16 hours, because its clock was wrong. The job itself was right | None for users | Fixed |
| 7 | The breach plan said that revoking the application's tokens ends every sign-in. The live test showed that an account-wide session signs the same browser in again without a code | Low | Corrected in `breach-plan.md`. The account-wide session is now 15 minutes, and the test passed |
| 8 | A cleanup run that deleted 10 requests used 21 ms of CPU time, and one with 2 requests 7 to 13 ms. The free plan allows 10 ms. Every run finished, but Cloudflare may stop such a run, so files could have stayed longer than promised | Medium | Fixed: a run deletes 1 request and does nothing else, and one run an hour does the other tasks. Measured on Cloudflare: 4 and 5 ms |

## Checklist and evidence

Tests are in `test/`. "Live" means that it can only be checked on Cloudflare.

| Item in `plan.md` | Evidence |
| --- | --- |
| Sign-in token checked on every owner route | `api/access`, `api/security` |
| Access for all traffic, preview addresses off | Off in both Wrangler files. Live |
| Exact `Origin` and `X-Requested-With` | `api/security` |
| No CORS headers | Checked on every answer in `api/`, and in `pages/headers` |
| Expired sign-in asks for a reload | `browser/failures`. Live |
| Same answer for a wrong, expired or closed link | `api/lifecycle` |
| A file must belong to the request of the link | `api/upload` |
| Exact security policy on every file, two on the demo | `pages/headers`, `browser/flow`, `browser/demo`. Live |
| No token or key in logs, errors or storage | `crypto/leaks`, `api/cleanup-job`, `browser/flow` |
| File names treated as hostile | `pages/names`, `browser/failures` |
| No inline code, `v-html` or `style` attribute | `pages/build` |
| Lockfile and exact versions | `package-lock.json`, `package.json` |
| Dependency alerts and secret scanning | On since 2026-12-25, when the code went on GitHub |
| All limits enforced in the database | `api/concurrency`, `api/input`, `api/upload` |
| Tampering, a swapped file or a wrong key fails safely | `crypto/file`, `browser/failures`, `browser/demo` |
| The link can't list, download or delete. No owner route in the client Worker | `api/security`, `pages/build` |
| Automatic deletion, storage first | `api/cleanup-job`, `api/lifecycle`. The 30-day storage rule is on since 2026-12-25 |

## Accepted limits

- **`@hpke/core` hasn't been formally audited.** Version 1.10.1 has no known vulnerability. The code never encrypts two messages at once with the same context, which was a weak point before version 1.7.5 ([CVE-2025-64767](https://nvd.nist.gov/vuln/detail/CVE-2025-64767)).
- **Both Workers can reach all stored data.** Cloudflare has no finer permission for these bindings, so the client Worker's own checks matter. It has no code that lists or reads files.
- **Anyone with the link can send files.** Nothing proves that they come from the client.
- **The service can be blocked for a day.** A valid link can use up the 500 uploads a day. Anyone can use up the account's 100,000 free calls a day, which other Workers in the account share. Neither costs money or exposes a file. On your own domain, a rate limiting rule helps.
- **Copied text stays in the clipboard.** Windows can keep a history of it. This affects the recovery code and the links.

## Still open

1. Everything in `launch.md`.
2. The empty table in `breach-plan.md`.
3. Safari and a screen reader, which haven't been tested.

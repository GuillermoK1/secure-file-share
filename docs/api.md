# Data and API, first version

This is the exact form of what steps 3 and 5 of `plan.md` describe. If the two disagree, the plan wins.

Times are integers, in milliseconds since 1970. Ids are lowercase UUIDs. "base64url" means the strict form from `encryption-format.md`.

## Limits

One file, `src/shared/limits.ts`, holds every number.

| Limit | Value |
| --- | --- |
| Link lifetime | 1 to 14 days, 7 by default |
| Files per request | 10, counting reserved, uploading and received ones |
| File size | 26,214,400 bytes before encryption, 16 more after |
| Deletion date | 7 days after the link expires or is closed. Closing never moves it later. The cleanup job deletes up to 2 hours before it |
| Total storage | 5,000,000,000 encrypted bytes, counting reserved space |
| Uploads a day | 500 reservations per UTC day. A failed or deleted one still counts |
| Unfinished upload | Removed by the first hourly tidying run after its reservation is an hour old, so within about 2 hours |
| Log entry | Kept for 90 days |
| Requests deleted per run of the cleanup job | 1 |
| JSON body | 8 KB, with a required `Content-Length` |
| Sealed name and type | 17 to 2,048 bytes |

## Tables

- `owner_key`: one row at most, with `version` and the locked key's fields.
- `requests`: `id`, `reference`, `document_types` (JSON), `token_hash` (unique), `created_at`, `expires_at`, `delete_at`, `status`, `file_count`, `total_bytes`.
  - Status is `open`, `closed` or `deleting`. "Expired" is worked out from `expires_at` and never stored.
- `files`: `id`, `request_id`, `status`, `size` (encrypted), `sha256`, `enc`, `sealed_info`, `reserved_at`, `received_at`.
  - Status is `reserved`, `uploading` or `received`. A failed file's row is deleted.
- `events`: `at`, `request_id`, `file_id`, `type`, `actor` (`owner`, `client` or `system`). It has no foreign keys, because it outlives the request.
  - Types: `key-saved`, `request-created`, `request-closed`, `request-deleted`, `request-delete-failed`, `file-received`, `file-failed`, `file-downloaded`.
  - Never a name, email address, IP address, token or token hash.
- `usage`: exactly one row, with `total_bytes`, `day` and `uploads_today`.

**Counters change only in database triggers on `files`.** Adding a row adds to the counters in `requests` and `usage`. Deleting a row gives the count and the bytes back, but not the daily upload. This way each change is counted exactly once, whichever code path made it.

**Rules for the SQL**

- A check and the change that depends on it are one statement, or one D1 `batch`, which is a transaction. Never read first and write later.
- Decide whether something changed from `RETURNING`, never from `meta.changes`, which can include rows changed by triggers.
- An event is written in the same batch as its change, under the same condition.
- Every value is a bound parameter.

A link is **usable** when the token hash matches, the status is `open` and `expires_at` is in the future. Every client route uses this one definition.

## Every answer

- Errors are `{"error": code, "message": text}`. They never repeat the input or show an internal error.
- Headers: `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Strict-Transport-Security: max-age=31536000`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `Cross-Origin-Resource-Policy: same-origin`. Never a CORS header.
- An unknown path or method, or a malformed id in the path, answers 404 `not-found`.
- Bad JSON input answers 400 `invalid-input`, 411 `length-required`, 413 `body-too-large` or 415 `unsupported-type`.
- Any unexpected failure, including a D1 or R2 daily limit, answers 503 `unavailable`. Only a fixed label and the error's name are logged.

## Owner Worker

Checks run in this order, before any routing:

1. The Access token (`Cf-Access-Jwt-Assertion`): signature, issuer, audience, expiry and email address. Any problem, including missing settings, answers 401 `sign-in-required`.
2. `X-Requested-With: XMLHttpRequest` on every request, and the Worker's exact `Origin` on everything except `GET`. Otherwise 403 `request-blocked`.

`TEAM_DOMAIN`, `ACCESS_AUD` and `OWNER_EMAIL` are Worker secrets, so none of them is in the repository.

| Route | Behaviour |
| --- | --- |
| `GET /api/owner/key` | `{"lockedKey": {…}}`, or `null` as its value before setup |
| `POST /api/owner/key` | Takes `lockedKey` and saves it once: 201. Later calls answer 409 `key-exists` and change nothing |
| `GET /api/owner/requests` | All requests, each with its received files (id, size, `enc`, `sealedInfo`, `receivedAt`), and the newest 1,000 events. Never the token hash |
| `POST /api/owner/requests` | Takes `reference`, `documentTypes`, `lifetimeDays` and `tokenHash`. The server makes the id. 201 with `id`, `expiresAt` and `deleteAt`. A repeated token hash answers 409 `token-used` |
| `POST /api/owner/requests/:id/close` | Stops uploads: 200 with `deleteAt`. Closing again changes nothing and also answers 200. 404 `not-found` for an unknown or `deleting` request |
| `DELETE /api/owner/requests/:id` | See below. 204, or 404 `not-found` |
| `GET /api/owner/files/:id` | The encrypted file as an `application/octet-stream` attachment, for received files only. The download is logged first, and if that fails nothing is sent. 404 if the request is being deleted |

- `reference`: 1 to 40 characters, starting with a letter or digit, then letters, digits, spaces and `. _ / -`. ASCII only.
- `documentTypes`: 1 or more different values from the fixed list in `src/shared/schemas.ts`.

**Deleting a request** is one function, used by this route and by the cleanup job, with the actor as a parameter:

1. Set the status to `deleting`, which makes the link unusable and stops uploads from being confirmed.
2. Delete every R2 object under `<request id>/`, listed from R2 itself.
3. In one batch, delete the file rows and the request, and log `request-deleted`.

If step 2 fails, log `request-delete-failed` and answer 503. The request stays `deleting`, and deleting it again finishes the job.

## Client Worker

The token comes from `Authorization: Bearer <token>`. A missing, malformed, unknown, expired or closed one gets exactly the same answer: 404 `link-unavailable`, with the same body and headers.

This Worker contains no owner route, and no code that lists or reads files or their names.

| Route | Behaviour |
| --- | --- |
| `GET /api/u/request` | `requestId`, `reference`, `documentTypes`, `expiresAt`, `deleteAt`, `filesLeft`, `maxFileBytes` |
| `POST /api/u/files` | Reserves a place: 201 with `id` |
| `PUT /api/u/files/:id` | Sends the encrypted file: 200 with `id` and `receivedAt` |

**Reserve.** The page makes the file id, because the encryption needs it first. It sends `id`, `size`, `sha256`, `enc` and `sealedInfo`. One `INSERT … SELECT` checks that the link is usable and all three limits, and the triggers add to the counters. If nothing was inserted, a second read only picks the message, in this order: 404 `link-unavailable`, 409 `id-used` (the id already exists anywhere), 409 `file-limit`, 507 `storage-full` or 429 `daily-limit`.

**Send.**

1. Require a `Content-Length`, or answer 411 `length-required`.
2. In one statement, move the file from `reserved` to `uploading`, if the link is usable, the file belongs to this request and the length equals the reserved size. This uses up the only attempt.
   - A different length answers 400 `size-mismatch` and doesn't use the attempt.
   - A file that is unknown, belongs to another request or was already tried answers 409 `reservation-unavailable`, the same in all three cases.
3. Stream the body to R2 as `<request id>/<file id>`, with the reserved SHA-256 for R2 to check. Never hold the file in memory.
4. Mark the file as received only if it is still `uploading` and the link is still usable, and log `file-received`.
5. If step 3 fails, delete the object and the row, log `file-failed`, and answer 422 `upload-failed`. If step 4 finds the link unusable, do the same but answer 404 `link-unavailable`.

A Worker that dies halfway leaves an `uploading` row and maybe an object. The cleanup job removes both. An object can also be left without a row, if a client disconnects just as the owner deletes the request.

## The cleanup job

One Cron Trigger on the owner Worker, every 10 minutes: `7,17,27,37,47,57 * * * *`. It is not a route, so nobody can start it from outside. "Now" is the scheduled time of the run. The job is safe to run twice, late, or at the same moment as an upload or an owner action.

A run is one of two kinds, chosen by its scheduled time only. It never does the work of the other kind, even if it has nothing to do.

**Deleting run** (minutes 17, 27, 37, 47 and 57). Take at most 1 request whose deletion date is at most 2 hours away, or whose status is `deleting`. The first kind goes first, oldest date first. Delete it with the shared function, as `system`. That allows 5 an hour and 120 a day. The owner can also delete any request by hand at any time.

- The 2 hours keep the promise that files are gone by the date shown, even if several runs are missed or up to 10 requests are due at the same moment.
- A deletion that keeps failing leaves its request `deleting`, so it can't hold up the ones that are due. It can only hold up other half-finished deletions.

**Tidying run** (minute 7, the first 10-minute period of each hour). Three tasks run one after the other:

1. **Unfinished uploads.** Take up to 500 files that are `reserved` or `uploading` and were reserved an hour ago or more, oldest first. In one batch, log `file-failed` as `system` for each and delete the rows, which gives the place and the space back. Then delete their objects.
   - The rows go first here. Otherwise an upload that is still running could be confirmed after its object was deleted, and the client would see "received" for a file that is gone. Without a row it can't be confirmed, and the client Worker removes its own object.
   - If deleting the objects fails, task 2 finds them later.
2. **Objects without a row.** List up to 1,000 objects whose key starts with one hexadecimal digit, and delete those with no row in `files` for exactly that request and file. The digit is the number of hours since 1970, modulo 16, so 16 tidying runs in a row (16 hours) check all objects.
   - The list comes first and the check second. A row always exists before its object, so an object without a row at that point is never one that is still arriving.
3. **Log.** Delete up to 1,000 entries that are 90 days old or more, oldest first.

If something fails, a fixed label is logged and the next task still runs. If any failed, the run ends with an error, so Cloudflare lists it as failed. Whatever is left is done in a later run.

**CPU time.** The limit is 10 ms a run, and local tests can't measure it. Measured on Cloudflare on 2026-12-25, with 10 small files in each request: 10 requests in one run took 21 ms. With 2 a run, five runs took 13, 13, 10, 13 and 7 ms, and a run with nothing to delete 2 ms. All four tasks were in every run then. The start of a deletion seems to cost more than each further request. That is why a run now deletes at most 1 request and does nothing else. **Measured again the same day: 4 ms in each of three deleting runs** with 10 files, and 5 ms in a tidying run that removed 10 unfinished uploads and compared 10 objects. Three more deleting runs did their work, but their times were not recorded, because the connection to the live log had dropped.

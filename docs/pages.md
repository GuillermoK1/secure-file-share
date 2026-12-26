# Owner, client and demo pages, first version

This is the exact form of what steps 4 to 6 of `plan.md` describe. If the two disagree, the plan wins.

## Build

- `src/pages/owner/` becomes `/` of the owner Worker. `src/pages/client/` becomes `/u`, `/privacy` and `/demo` of the client Worker, with the demo's own files in `src/pages/client/demo/`. `src/pages/shared/` holds what both use, and `src/pages/public/` the `_headers` file and the icon.
- Each Worker has its own Vite build, into `dist/pages/owner/` and `dist/pages/client/`, so no owner code can end up in the client Worker.
- `assetsInlineLimit` is 0, and there are no source maps.
- Three values are set when the pages are built. None has a default, and the build fails without them or with a bad one:
  - `CLIENT_ORIGIN` (owner page): the exact address that links point to. A wrong one would send clients to somebody else's page.
  - `RECIPIENT_NAME` (client page and privacy notice): who receives the files, 1 to 80 characters.
  - `PRIVACY_CONTACT` (privacy notice): the email address for questions about personal data. One plain address, at most 254 characters: letters, digits and `. _ + -`, then `@` and a domain with at least one dot.
- Each Wrangler config builds its own page through `build.command`, so a deployment can't use an old build. Only the scripts for tests fill in sample values, and a value that is already set wins.
- Static files are served directly. `run_worker_first` is `["/api/*"]`, and any path without a file reaches the Worker, which refuses it.

## Headers

`_headers` applies to every page and static file:

- `Content-Security-Policy`: exactly the policy in `plan.md`
- `Referrer-Policy: no-referrer`
- `Strict-Transport-Security: max-age=31536000`, for your own domain later. Browsers already use only HTTPS for `workers.dev`
- `X-Content-Type-Options: nosniff`
- `X-Robots-Tag: noindex`
- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Resource-Policy: same-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`

A second rule, for `/demo`, adds the policy `connect-src 'none'`. Cloudflare joins the two values with a comma, and browsers then enforce both policies. Every other spelling of the address, such as `/demo.html`, must redirect to `/demo` or answer 404, so the page is never served without the second policy.

## Rules for all pages

- Vue single-file components only. No `v-html`, no `style` attribute or `:style`, no inline script or handler, and nothing loaded from another address.
- Nothing is written to `localStorage`, `sessionStorage`, IndexedDB, cookies, the address bar or the console. The pages have no `console` call, and Vue's error handler shows a general message only.
- The recovery code and the client link are shown as plain text, never inside a form field. Firefox writes the contents of text fields to its crash-recovery file on disk (tested), but not page text, password fields or fields with `autocomplete="off"`.
- Every request uses `cache: 'no-store'` and `credentials: 'same-origin'`, and never follows a redirect. The one exception is the upload: only `XMLHttpRequest` reports progress, and it can't refuse a redirect. The policy blocks other sites, and an answer from any other address doesn't count.
- Errors shown come from `CryptoError` messages, the API's fixed `message`, or fixed text in the page. An answer that isn't the expected JSON, or no answer, gets fixed text.
- A name from a file is always cleaned before it is shown or saved:
  1. Normalise to NFC. Remove control characters, invisible characters and those that change the text direction.
  2. Replace `/ \ : * ? " < > |` with `_`. Remove spaces and dots at both ends.
  3. Put `_` before a name that Windows reserves, such as `CON` or `nul.txt`.
  4. Keep at most 120 characters, without cutting a character in half and keeping an ending of up to 10 characters.
  5. If nothing is left, use `file`.

**Phone and keyboard**

- No sideways scrolling at 320 pixels wide. Buttons and fields are at least 44 pixels high, with text of at least 16 pixels.
- Everything works with Tab, Shift+Tab, Enter, Space and Escape, and the focus is always visible.
- Real buttons, labels, field groups and headings. Dialogs are `<dialog>` with `showModal()`, start on the safe choice, and give the focus back when they close.
- When a view changes, its heading gets the focus, but not when the page first opens. The outline follows `:focus-visible`, so it doesn't appear after a mouse click. Progress is announced in a polite live region, and errors in an alert.
- A state is never shown by colour alone. Animations stop when the system asks for less motion.

The look is plain: system fonts, one accent colour, light background. Colours are CSS variables in one file, so a brand can be added later.

## Owner page

Every request sends `X-Requested-With: XMLHttpRequest`. A 401, or a redirect, means that the sign-in expired: the page drops the key, hides everything else, and asks the owner to reload, sign in and enter the recovery code again.

**First-time setup**, when the server has no key:

1. Explain what the recovery code is. Say clearly that a lost code can't be replaced, and that nobody can then open the files.
2. Create the key and show the code, with a copy button.
3. Hide the code and ask for it to be typed. The owner can go back and see it again.
4. Unlock the new key with the typed code. Only if that works, save the locked key. The page is then unlocked.

If the server answers `key-exists`, read the saved key and compare. If it is this one, an earlier answer got lost, and setup is complete. If it is another one, drop the new key and ask for a reload. If it can't be read, say that the code may already be in use, so the owner must keep it. Never say that a code is useless without having compared.

**Recovery code field:** a password field with a button to show it, so browsers don't store it with the form or send it to a spelling service. It is emptied after every successful use.

**The unlocked key** stays in one variable in memory. It is dropped on reload, on an expired sign-in and on `pagehide`. While it is locked, the owner can still see the list and the log, close and delete, because a lost code must not stop anyone from deleting files.

**New request** (needs the key):

- Reference, with the hint to use a neutral one such as `2026-014` and never a client's name, because the server can read it.
- Document types from the fixed list, with the hint to ask only for what is needed.
- Link lifetime from 1 to 14 days, 7 by default.
- After the server accepts it, show the link once with a copy button. Say that it can't be shown again, and what to do if it's lost. A retry after an error uses a new token.

**Requests:** newest first, each with its reference, state (Open, Expired, Closed, Deletion not finished or Deletion overdue), document types, link expiry, "Deleted automatically by" with the deletion date, and files. A refresh button loads them again, and the time of the last update is shown next to it.

- A file shows its cleaned name, or that it is locked, or that its name can't be opened, plus its size and arrival time.
- **Download** needs the key. A dialog comes first every time: the server can't check files for harmful content, so open only what you expected. It adds a stronger warning when the ending isn't a usual document or picture type.
- The file is decrypted in the page and saved as `application/octet-stream` through a temporary address, under its cleaned name. It is never displayed. Nothing is saved if decryption fails.
- **Close** and **Delete** each ask first, and say what will happen. Delete is offered in every state.
- A request that is still there after its deletion date means that the cleanup job isn't working. Its state is "Deletion overdue", unless it is "Deletion not finished", and a warning above the list says: "Automatic deletion is late. Delete the overdue requests yourself, then check the cleanup job in Cloudflare."

**Log:** time, what happened, who did it and the request's reference, or "Deleted request". The newest 50 first, with a button for the rest. An unfinished upload that the cleanup job removed reads "Unfinished upload removed automatically".

## Client page

1. Read the link from the part after `#`. A damaged link shows the `link-invalid` message. If the part after `#` changes, the page loads again.
2. Ask the server for the request. Unknown, expired and closed links all show the same message, with the advice to ask for a new one.
3. Before the button that sends, show:
   - who receives the files and for which reference
   - why, with the document types: "`RECIPIENT_NAME` asks for these documents to do its work for you:"
   - that files are encrypted on this device and only the recipient can open them
   - when the link stops working and when the files are deleted
   - the limits
   - a link to the privacy notice
4. The client chooses files. One that is empty, over 25 MB or beyond the places left is refused by name, with the reason. Files can be removed before sending.
5. Files are sent one at a time, to save memory on a phone. For each one: read, encrypt with a new file id, reserve, send. The state is Waiting, Encrypting, Sending with a progress bar, Received with the time, or Not sent with the reason.
6. Only the server's 200 answer counts as received. A file that failed can be sent again, with a new id and a new encryption.
7. A failure that affects every file, such as an unusable link, a full request, full storage or the daily limit, stops the rest and says so once.
   - A 429 that isn't the API's own JSON comes from Cloudflare: either the rate limit, which ends after seconds, or the daily number of calls, which ends at midnight UTC. The page can't tell them apart, so it stops the rest too and says: "The service is getting too many requests. Wait a minute and try again. If that doesn't help, try again tomorrow."
8. Closing the page while files are being sent asks first.
9. At the end, say how many files arrived and that the page can be closed. More can be added while there is room.

The key and the token are read again from the address after a reload, so nothing has to be stored. A browser without Web Crypto gets a clear message instead of a form.

## Privacy notice

A page of its own at `/privacy` of the client Worker. The exact text is in `privacy-notice.md`, where `{recipient}` and `{contact}` stand for the two values set at build time. The numbers come from `src/shared/limits.ts`, and a test compares the whole page with that file.

- The contact address is a `mailto:` link.
- The client page links to it as "Privacy notice (opens in a new tab)", before the button that sends, and also when a link can't be used. It opens in a new tab with `rel="noopener"`, so chosen files are not lost and the notice never gets the part after `#`.
- The page sends no request to the API and needs no link.

## Demo page

A page of its own at `/demo` of the client Worker, for the portfolio. The exact fixed text is in `demo-page.md`. The page needs no link and no build value, and it never shows `RECIPIENT_NAME`. No other page links to it.

- It uses the functions in `src/shared/crypto/` as they are, with no copy and no simplified version. The key is made with `createOwnerKey` and unlocked with `unlockOwnerKey`, as in the real tool.
- It sends nothing. The code has no `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` or `EventSource`, doesn't import `http.ts` or `api.ts`, and loads nothing after it has opened. There is no link, form or file field: visitors can't use their own files.
- Keys, token and results stay in memory and are gone after a reload.
- Three made-up samples in `src/pages/client/demo/samples.ts`, each under 300 bytes, in ASCII, with "SAMPLE - MADE-UP DATA" as the first line: `sample-payslip.txt`, `sample-proof-of-address.txt` and `sample-invoice.csv`.

**The interactive part**, under the heading "Try it". Each step appears when the one before it is done:

1. **"1. The owner creates a link".** Text: "The owner's browser creates a key pair and a link. The private key never leaves that browser unlocked." The button "Create a sample link" makes a real key and a real token. The link is shown as plain text under "Sample link", never as something to click, with the origin `https://files.example.com`. Below it:
   - "This link is only an example. It has two pieces after the #, and browsers don't send that part when they load a page."
   - "The first piece is a token. It lets the client add files. The server stores only its SHA-256 hash."
   - "The second piece is the owner's public key. It can lock files, but not open them."
2. **"2. The client encrypts a file".** A list "Sample file", the contents under "Contents of the sample file", and the button "Encrypt this file". Each press uses a new file id.
3. **"3. What the server would store".** Text: "In this demo, none of this leaves the page. The real tool also stores random ids, dates and a log of what happened."
   - Under "The server can read": Reference (`2026-014`), Document type, Size of the encrypted file (in bytes), Hash of the link's token, Hash of the encrypted file, Public value for this file.
   - Under "The server can't read": Encrypted name and type, Encrypted contents. Both are shown in full.
   - Hashes are hexadecimal and the other binary values are base64url. All come from the real result.
4. **"4. Who can open it".** Text: "Each button really tries to open the encrypted file, with the same code as the owner's page." One result is shown at a time:
   - "Open with a different key" makes a new key pair and tries it: "A new key was made and tried. Refused: " and the `CryptoError` message.
   - "Open with one byte changed" changes one byte in a copy of the encrypted contents and tries the owner's key: "One byte of the encrypted contents was changed. Refused: " and the message.
   - "Open with the owner's key" shows "Opened: " with the cleaned name, "Every byte matches the original.", and the decrypted contents.

- A result is shown only if it really happened. "Refused" needs a `CryptoError` with the code `file-open`, and "Every byte matches" needs a comparison of every byte. Anything else is an unexpected error, and the interactive part shows the general message with a "Reload" button.
- A new link clears steps 2 to 4, and another sample clears steps 3 and 4, so nothing old is ever shown next to something new. A second press while a step is running does nothing.
- The focus stays on the button, because the view doesn't change. A polite live region says what happened: "The sample link is ready.", "The file is encrypted." or the result of step 4.
- A browser without Web Crypto gets "This browser cannot encrypt files" and "Open this page in a current version of Chrome, Edge, Firefox or Safari." in place of the interactive part. The fixed text stays.
- The drawing is an ordered list of boxes, one below the other, so it also fits a phone and a screen reader reads it in order. The words say who can read the files, not only the colour. The arrows are decoration.

## Tests

They run the production build, never Vite's development server, on both Workers in the local simulator.

- **Whole flow** in Chrome and Firefox: set up, unlock, create a request, open the link exactly as shown, send a file of exactly 25 MB and a small one, download both and compare every byte.
- **Policy:** no violation in the whole flow, the exact headers on every built file, and a control test that proves a real violation is noticed.
- **Secrets:** every request either page makes is recorded. None has the recovery code, private key, file name or contents. The token goes only to the client Worker, only in `Authorization`. Storage, cookies and the console stay empty.
- **Phone:** the flow at 320 and 390 pixels wide, with touch and no sideways scrolling.
- **Keyboard:** the flow with keys only.
- **Accessibility:** `axe-core` finds nothing in any main view, including the privacy notice and the demo page before, during and after its steps.
- **Failures:** expired sign-in by 401 and by redirect, wrong code, damaged link, unusable link, changed file, lost connection, full request, daily limit and a hostile file name.
- **Demo page:** every step with every sample, in Chrome and Firefox. After the page has opened, neither the browser nor the server sees another request. From the page, `fetch`, `XMLHttpRequest`, `sendBeacon`, `EventSource` and `WebSocket` to its own address are all blocked by the policy, and a control on `/privacy` proves that the same `fetch` gets through there. The shown values are checked outside the page: the link can be read, both hashes are right, and no stored value holds the name or the contents.
- The client build contains no owner route, and the pages follow the code rules above.

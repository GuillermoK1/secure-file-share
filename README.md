# Secure client file requests

An accountant or lawyer sends a client a link. The client uploads documents, and only the person who asked can open them.

It replaces collecting IDs and payslips by email, where copies stay in inboxes for years.

- **Files are encrypted in the client's browser.** The server stores only what it can't read.
- **The link can add files, but never open them.**
- **Everything has a deletion date.** Files are gone at the latest 7 days after the link expires or is closed.

**Try the demo:** [files.gkdevservices.com/demo](https://files.gkdevservices.com/demo). It runs in your browser on made-up sample files, and uploads nothing.

**Status:** first version, tested with made-up files only. It has been online for testing since December 2026, and no real client has used it.

## How it works

1. The owner signs in and unlocks their private key with a recovery code. The server has only a locked copy of the key, and never sees the code.
2. The owner creates a request. The link holds a random token and the owner's public key, both after the `#`, a part that browsers don't send when they load a page. The server stores only a hash of the token.
3. The client opens the link and chooses files. The browser encrypts each one for the owner's key, then uploads it.
4. The owner downloads the encrypted file, and the browser decrypts it and saves it.
5. Every 10 minutes, a cleanup job deletes what has expired.

It runs on Cloudflare's free tier, as two separate Workers that share storage in the European Union:

| Part | What it does |
| --- | --- |
| Client Worker, public | Serves the client page, the privacy notice and the demo. Checks every link and limit. Has no route that lists, downloads or deletes files |
| Owner Worker, behind Cloudflare Access | Serves the owner page to one email address, checks every sign-in itself, and runs the cleanup job |
| R2 and D1 | Encrypted files, and a database with requests, encrypted file names and a log |

## Encryption

HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)) with P-256, HKDF-SHA256 and AES-256-GCM, through [`@hpke/core`](https://github.com/dajiaji/hpke-js) and the browser's Web Crypto. There is no scheme of our own. Every file is tied to its request and its id, so a changed or swapped file gives an error. The exact format is in [docs/encryption-format.md](docs/encryption-format.md).

## What it doesn't protect against

- **An unaudited library.** `@hpke/core` passes the standard's official test vectors, but it has not been formally audited. Neither has this project.
- **A lost recovery code.** Nobody can recover the files, not even the owner.
- **Changed website code.** Someone who takes over the Cloudflare account, or the account that holds this code, could publish a page that leaks files.
- **An unsafe device.** Files are readable on the client's and the owner's computers. A downloaded file is an ordinary file.
- **Harmful files.** The server can't scan what it can't read. The owner gets a warning before each download.
- **A link in the wrong hands.** It can't open files, but anyone who has it can send some. The tool doesn't prove who sent a file.
- **Readable details.** The server can read the reference, the types of documents asked for, the file sizes and the times.
- **Someone who wants to block the service.** A valid link can use up the 500 uploads a day that all requests share. Too many calls can use up the free daily limit of the Cloudflare account.

## Data protection

The tool supports GDPR duties: encryption before upload, storage in the European Union, automatic deletion, and a log without names or IP addresses. A business that uses it still has its own duties, such as a privacy notice with its real name and a contract with whoever runs the tool.

## Run the checks

You need Node.js, Chrome and Firefox. It was developed on Windows 11 with Node 26.

```
npm ci
npm run check
```

This checks the types, builds both Workers, and runs all tests in a local simulator and in real browsers. The tests use the production build, so there is no development server. Nothing is sent to Cloudflare.

Safari and screen readers haven't been tested.

## The code

| Folder | Contents |
| --- | --- |
| `src/shared/crypto/` | Encryption, keys and links |
| `src/client-worker/`, `src/owner-worker/` | The two Workers, in plain TypeScript |
| `src/pages/` | The pages, in Vue 3 |
| `migrations/` | The database |
| `test/` | Tests of the encryption, the API, the built pages and whole flows in browsers |

| Document | Contents |
| --- | --- |
| [docs/plan.md](docs/plan.md) | Goals, decisions and checklists |
| [docs/api.md](docs/api.md), [docs/pages.md](docs/pages.md) | Exact rules for the API and the pages |
| [docs/security-review.md](docs/security-review.md) | What was reviewed, what was found, and what is still open |
| [docs/launch.md](docs/launch.md) | How to put it online |
| [docs/breach-plan.md](docs/breach-plan.md) | What to do after a data breach |

# Demo page: exact text

The fixed text of `/demo`. A test compares the page with the part below the line. How the page works is in `pages.md`.

- `# `, `## ` and `- ` stand for a main heading, a heading and a list item. Any other line is a paragraph.
- `{try it}` is the place of the interactive part.
- In the drawing, a numbered line is a box: its name, what it does, and whether it can read the files. A line with `->` is the arrow to the next box.
- `{days}` is `DELETE_AFTER_DAYS` and `{log days}` is `EVENT_KEEP_DAYS`, both from `src/shared/limits.ts`.

---

# Secure file requests: demo

An accountant or lawyer sends a client a link. The client uploads documents, and only the person who asked can open them.

This page runs the tool's own encryption code in your browser, on made-up sample files. Nothing is uploaded, and the page's security policy blocks the usual ways to send data in the background. To check, open the network tab in your browser's developer tools before you start.

{try it}

## Why the link can't open files

The client's browser locks each file with the owner's public key. Only the owner's private key can unlock it, and that key is never in the link. Someone who intercepts the link can't read what the client sent.

The server can't open the files either. It stores the owner's private key only in locked form, and the recovery code that unlocks it is never sent to the server.

The encryption is HPKE, a published standard (RFC 9180), with P-256 keys and AES-256-GCM. A changed byte, a swapped file or a wrong key gives an error, never a damaged file.

## How the parts fit together

Files can be read only in the two browsers. A Worker is a small program on Cloudflare's servers.

1. Client browser | Opens the link, with no account. Encrypts each file for the owner. | Can read the files
-> Encrypted files and the link's token
2. Client Worker, public | Checks every link and enforces the limits. Has no way to list, download or delete files for a client. | Can't read the files
-> Encrypted files
3. Storage in the European Union | R2 keeps the encrypted files. The D1 database keeps the requests, the encrypted file names and the log. | Can't read the files
-> Encrypted files
4. Owner Worker, behind Cloudflare Access | Lets in one email address only, and checks every sign-in itself. Deletes expired requests every 10 minutes. | Can't read the files
-> Encrypted files
5. Owner browser | Creates requests and links. Unlocks the private key and decrypts the files. | Can read the files

The pages are built with Vue 3 and TypeScript.

## What this design doesn't protect against

- A lost recovery code. Nobody can recover the files, not even the owner.
- Changed website code. Someone who takes over the Cloudflare account, or the account that holds the code, could publish a page that leaks files.
- Harmful files. The server can't scan what it can't read, so the owner gets a warning before each download.
- A link in the wrong hands. It can't open files, but it can be used to send unwanted ones until it expires or the owner closes it.
- Details that stay readable. The server can read the reference, the types of documents asked for, the file sizes and the times.
- An unaudited library. The encryption library, @hpke/core, passes the standard's official test vectors, but it has not been formally audited.

## Data protection

The tool supports GDPR duties. It encrypts files before they are sent, stores them in the European Union and deletes them at the latest {days} days after the link expires or is closed. It keeps a log without names or IP addresses for {log days} days. A business that uses it still has its own duties under the GDPR.

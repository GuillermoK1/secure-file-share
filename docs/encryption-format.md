# Encryption format, version 1

This is the exact form of what step 2 of `plan.md` describes. If the two disagree, the plan wins. Changing anything here makes stored files unreadable, so a change needs a new format version.

"base64url" always means no padding, and decoding rejects anything that isn't the canonical spelling.

## Recovery code

- 16 random bytes from `crypto.getRandomValues`.
- Shown as 26 Crockford base32 characters (`0-9 A-Z` without `I L O U`), most significant bit first, followed by 2 zero bits. Grouped as `XXXXX-XXXXX-XXXXX-XXXXX-XXXXXX`.
- Reading a typed code: ignore case, spaces and dashes, read `O` as `0`, and `I` or `L` as `1`. Then require 26 valid characters and zero in the last 2 bits.

## Locked owner key

The owner's key is an ECDH P-256 key pair. Its private JWK, which contains both halves, is the plaintext: UTF-8 JSON with exactly `kty`, `crv`, `x`, `y`, `d`.

| Field | Value |
| --- | --- |
| `version` | `1` |
| `salt` | 32 random bytes, base64url |
| `nonce` | 12 random bytes, base64url |
| `ciphertext` | AES-256-GCM output with its 16-byte tag, base64url |

- AES key: HKDF-SHA256 with the 16 code bytes as input, `salt`, and info `secure-file-share owner key v1`.
- Authenticated data: the same string as info, in UTF-8.
- Creating a key returns only the recovery code and the locked key. The usable key comes only from unlocking with a typed code, so the page can't skip the "type it back" step.
- After unlocking, the private key is imported as non-extractable, with `deriveBits` as its only use.

## Client link

`<client origin>/u#<token>.<public key>`

- Token: 32 random bytes, base64url, 43 characters.
- Public key: uncompressed P-256 point, 65 bytes, base64url, 87 characters. Importing it must reject a point that isn't on the curve.
- Client origin: an exact `https:` origin with no path. `http:` is allowed for `localhost` only.
- Token hash, the only form the server gets: SHA-256 of the 32 decoded bytes, as 64 lowercase hex characters.

The token code must not import `@hpke/core`, because the client Worker uses it too.

## Encrypted file

HPKE base mode with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and AES-256-GCM, and an empty `info`. Each file gets a new context.

1. Message 0: UTF-8 JSON `{"name":…,"type":…}`.
2. Message 1: the file contents.

- Authenticated data for both: UTF-8 JSON `{"version":1,"requestId":…,"fileId":…}`, with the keys in that order and no spaces. Both ids are lowercase UUIDs, so there is only one spelling.
- Stored: the 65-byte HPKE public value (`enc`), sealed message 0, sealed message 1, and the SHA-256 of sealed message 1.
- Each sealed message is 16 bytes longer than its input.
- Opening follows the same order. Showing only the name opens message 0. Downloading starts a new context and opens both.

## Errors

Every failure is a `CryptoError` with a fixed `code` and a fixed message. Neither ever includes the input, a key, a code, a token, a file name, or the original error.

| Code | When |
| --- | --- |
| `recovery-code-format` | The typed code can't be a valid code |
| `owner-key-unlock` | Wrong recovery code, or the locked key was changed. AES-GCM can't tell which |
| `link-invalid` | The link is incomplete or damaged |
| `file-open` | Wrong key, wrong request or file, or changed data. AES-GCM can't tell which. Also a name and type that open but are malformed |
| `version-unsupported` | Made by a newer format version |
| `input-invalid` | A caller passed a bad id, origin, or malformed stored data |

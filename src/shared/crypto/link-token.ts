// The Workers use this module too, so it must never import @hpke/core.
import { decodeBase64url, encodeBase64url, encodeHex } from './encoding';
import { CryptoError } from './errors';

const TOKEN_BYTES = 32;

export function decodeToken(token: unknown): Uint8Array<ArrayBuffer> | null {
  const bytes = typeof token === 'string' ? decodeBase64url(token) : null;
  return bytes?.length === TOKEN_BYTES ? bytes : null;
}

export function createLinkToken(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));
}

export async function hashLinkToken(token: string): Promise<string> {
  const bytes = decodeToken(token);
  if (bytes === null) throw new CryptoError('link-invalid');
  return encodeHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

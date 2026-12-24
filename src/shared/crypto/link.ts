// The client Worker uses this module too, so it must never import @hpke/core.
import { decodeBase64url, encodeBase64url, encodeHex } from './encoding';
import { CryptoError } from './errors';

const TOKEN_BYTES = 32;
const POINT_BYTES = 65;
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;

function decodeToken(token: unknown): Uint8Array<ArrayBuffer> | null {
  const bytes = typeof token === 'string' ? decodeBase64url(token) : null;
  return bytes?.length === TOKEN_BYTES ? bytes : null;
}

function isClientOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  // url.origin drops paths, default ports and odd spellings, so anything but an exact origin differs.
  if (url.origin !== origin) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
}

export function createLinkToken(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));
}

export async function hashLinkToken(token: string): Promise<string> {
  const bytes = decodeToken(token);
  if (bytes === null) throw new CryptoError('link-invalid');
  return encodeHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

export async function buildClientLink(origin: string, token: string, publicKey: CryptoKey): Promise<string> {
  const algorithm = publicKey?.algorithm as Partial<EcKeyAlgorithm> | undefined;
  if (
    !isClientOrigin(origin) ||
    decodeToken(token) === null ||
    publicKey?.type !== 'public' ||
    !publicKey.extractable ||
    algorithm?.name !== CURVE.name ||
    algorithm.namedCurve !== CURVE.namedCurve
  ) {
    throw new CryptoError('input-invalid');
  }
  const point = await crypto.subtle.exportKey('raw', publicKey);
  return `${origin}/u#${token}.${encodeBase64url(new Uint8Array(point))}`;
}

export async function parseClientLink(fragment: string): Promise<{ token: string; publicKey: CryptoKey }> {
  const parts = typeof fragment === 'string' ? fragment.replace(/^#/, '').split('.') : [];
  const [token, key] = parts;
  const point = key === undefined ? null : decodeBase64url(key);
  if (
    parts.length !== 2 ||
    token === undefined ||
    decodeToken(token) === null ||
    point?.length !== POINT_BYTES ||
    point[0] !== 4
  ) {
    throw new CryptoError('link-invalid');
  }
  let publicKey: CryptoKey;
  try {
    // Fails for a point that is not on the curve.
    publicKey = await crypto.subtle.importKey('raw', point, CURVE, true, []);
  } catch {
    throw new CryptoError('link-invalid');
  }
  return { token, publicKey };
}

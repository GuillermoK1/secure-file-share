import { decodeBase64url, encodeBase64url } from './encoding';
import { CryptoError } from './errors';
import { formatRecoveryCode, generateRecoveryCode, parseRecoveryCode } from './recovery-code';

const VERSION = 1;
const LABEL = new TextEncoder().encode('secure-file-share owner key v1');
const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const SALT_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
// A version 1 key is far smaller. The limit stops oversized stored data from being processed.
const MAX_CIPHERTEXT_BYTES = 1024;

export interface LockedKey {
  version: 1;
  salt: string;
  nonce: string;
  ciphertext: string;
}

async function deriveAesKey(
  code: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', code, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: LABEL },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

export async function createOwnerKey(): Promise<{ recoveryCode: string; lockedKey: LockedKey }> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const plaintext = new TextEncoder().encode(JSON.stringify({ kty, crv, x, y, d }));

  const code = generateRecoveryCode();
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const aesKey = await deriveAesKey(code, salt, 'encrypt');
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: LABEL },
    aesKey,
    plaintext,
  );

  return {
    recoveryCode: formatRecoveryCode(code),
    lockedKey: {
      version: VERSION,
      salt: encodeBase64url(salt),
      nonce: encodeBase64url(nonce),
      ciphertext: encodeBase64url(new Uint8Array(ciphertext)),
    },
  };
}

function decodeField(value: unknown): Uint8Array<ArrayBuffer> {
  const bytes = typeof value === 'string' ? decodeBase64url(value) : null;
  if (bytes === null) throw new CryptoError('input-invalid');
  return bytes;
}

function readLockedKey(value: unknown) {
  if (typeof value !== 'object' || value === null) throw new CryptoError('input-invalid');
  const fields = value as Record<string, unknown>;
  const version = fields['version'];
  if (typeof version === 'number' && Number.isInteger(version) && version > VERSION) {
    throw new CryptoError('version-unsupported');
  }
  if (version !== VERSION) throw new CryptoError('input-invalid');

  // Checked before decoding, so a huge string is never processed.
  const text = fields['ciphertext'];
  if (typeof text !== 'string' || text.length > Math.ceil((MAX_CIPHERTEXT_BYTES * 4) / 3)) {
    throw new CryptoError('input-invalid');
  }
  const salt = decodeField(fields['salt']);
  const nonce = decodeField(fields['nonce']);
  const ciphertext = decodeField(text);
  if (salt.length !== SALT_BYTES || nonce.length !== NONCE_BYTES || ciphertext.length <= TAG_BYTES) {
    throw new CryptoError('input-invalid');
  }
  return { salt, nonce, ciphertext };
}

async function importKeyPair(plaintext: ArrayBuffer): Promise<CryptoKeyPair> {
  let jwk: unknown;
  try {
    jwk = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    throw new CryptoError('input-invalid');
  }
  if (typeof jwk !== 'object' || jwk === null) throw new CryptoError('input-invalid');
  const { kty, crv, x, y, d } = jwk as Record<string, unknown>;
  const [xBytes, yBytes, dBytes] = [x, y, d].map(decodeField);
  if (kty !== 'EC' || crv !== 'P-256' || [xBytes, yBytes, dBytes].some((part) => part?.length !== 32)) {
    throw new CryptoError('input-invalid');
  }
  const point = new Uint8Array(65);
  point[0] = 4;
  point.set(xBytes!, 1);
  point.set(yBytes!, 33);

  try {
    const publicKey = await crypto.subtle.importKey('raw', point, CURVE, true, []);
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      { kty, crv, x: x as string, y: y as string, d: d as string },
      CURVE,
      false,
      ['deriveBits'],
    );
    return { publicKey, privateKey };
  } catch {
    throw new CryptoError('input-invalid');
  }
}

export async function unlockOwnerKey(lockedKey: unknown, typedCode: string): Promise<CryptoKeyPair> {
  const { salt, nonce, ciphertext } = readLockedKey(lockedKey);
  const aesKey = await deriveAesKey(parseRecoveryCode(typedCode), salt, 'decrypt');
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: LABEL },
      aesKey,
      ciphertext,
    );
  } catch {
    throw new CryptoError('owner-key-unlock');
  }
  return importKeyPair(plaintext);
}

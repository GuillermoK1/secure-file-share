import { CryptoError } from './errors';

// Crockford base32: no I, L, O or U.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_BYTES = 16;
const CODE_CHARS = 26;

export function generateRecoveryCode(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(CODE_BYTES));
}

export function formatRecoveryCode(bytes: Uint8Array): string {
  if (bytes.length !== CODE_BYTES) throw new CryptoError('input-invalid');
  let chars = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0x1fff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      chars += ALPHABET.charAt((buffer >> bits) & 31);
    }
  }
  // 128 bits leave 3 over, followed by 2 zero bits.
  chars += ALPHABET.charAt((buffer << (5 - bits)) & 31);
  return [0, 5, 10, 15, 20].map((start) => chars.slice(start, start === 20 ? CODE_CHARS : start + 5)).join('-');
}

export function parseRecoveryCode(typed: string): Uint8Array<ArrayBuffer> {
  if (typeof typed !== 'string') throw new CryptoError('recovery-code-format');
  // ASCII letters only: toUpperCase() on the whole string would turn some other letters into valid ones.
  const chars = typed
    .replace(/[\s-]/g, '')
    .replace(/[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (chars.length !== CODE_CHARS) throw new CryptoError('recovery-code-format');

  const out = new Uint8Array(CODE_BYTES);
  let buffer = 0;
  let bits = 0;
  let length = 0;
  for (let i = 0; i < chars.length; i++) {
    const value = ALPHABET.indexOf(chars.charAt(i));
    if (value < 0) throw new CryptoError('recovery-code-format');
    buffer = ((buffer << 5) | value) & 0x1fff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[length++] = (buffer >> bits) & 255;
    }
  }
  if ((buffer & 3) !== 0) throw new CryptoError('recovery-code-format');
  return out;
}

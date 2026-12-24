import * as z from 'zod';
import { decodeBase64url } from './crypto/encoding';
import * as limits from './limits';

// Zod otherwise builds functions from strings, which a strict CSP blocks.
z.config({ jitless: true });

export const DOCUMENT_TYPES = [
  'identity-card',
  'passport',
  'residence-permit',
  'proof-of-address',
  'payslip',
  'employment-contract',
  'bank-statement',
  'tax-return',
  'tax-certificate',
  'invoice',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const uuid = z.string().regex(new RegExp(`^${UUID_PATTERN}$`));
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const reference = z
  .string()
  .max(limits.MAX_REFERENCE_CHARS)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/);

function base64url(minBytes: number, maxBytes: number) {
  return (
    z
      .string()
      // Checked before decoding, so a huge string is never processed.
      .max(Math.ceil((maxBytes * 4) / 3))
      .refine((text) => {
        const bytes = decodeBase64url(text);
        return bytes !== null && bytes.length >= minBytes && bytes.length <= maxBytes;
      })
  );
}

export const saveKeySchema = z.strictObject({
  lockedKey: z.strictObject({
    version: z.literal(1),
    salt: base64url(limits.SALT_BYTES, limits.SALT_BYTES),
    nonce: base64url(limits.NONCE_BYTES, limits.NONCE_BYTES),
    ciphertext: base64url(limits.MIN_LOCKED_KEY_BYTES, limits.MAX_LOCKED_KEY_BYTES),
  }),
});

export const createRequestSchema = z.strictObject({
  reference,
  documentTypes: z
    .array(z.enum(DOCUMENT_TYPES))
    .min(1)
    .max(DOCUMENT_TYPES.length)
    .refine((types) => new Set(types).size === types.length),
  lifetimeDays: z.int().min(limits.MIN_LIFETIME_DAYS).max(limits.MAX_LIFETIME_DAYS),
  tokenHash: sha256Hex,
});

export const reserveSchema = z.strictObject({
  id: uuid,
  size: z.int().min(limits.SEAL_OVERHEAD_BYTES).max(limits.MAX_SEALED_FILE_BYTES),
  sha256: sha256Hex,
  // An uncompressed point starts with the byte 4, which is "B" in base64url.
  enc: base64url(limits.ENC_BYTES, limits.ENC_BYTES).refine((text) => decodeBase64url(text)?.[0] === 4),
  sealedInfo: base64url(limits.MIN_SEALED_INFO_BYTES, limits.MAX_SEALED_INFO_BYTES),
});

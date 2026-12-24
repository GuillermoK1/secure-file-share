import { describe, expect, it } from 'vitest';
import { formatRecoveryCode, generateRecoveryCode, parseRecoveryCode } from '../../src/shared/crypto/recovery-code';
import { expectCode } from './helpers';

const vectors = [
  ['00000000000000000000000000000000', '00000-00000-00000-00000-000000'],
  ['ffffffffffffffffffffffffffffffff', 'ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZW'],
  ['00112233445566778899aabbccddeeff', '008J4-CT4AN-K7F24-SNAXW-SQFEZW'],
] as const;

describe('recovery code', () => {
  it.each(vectors)('encodes %s', (hex, code) => {
    expect(formatRecoveryCode(Buffer.from(hex, 'hex'))).toBe(code);
    expect(Buffer.from(parseRecoveryCode(code)).toString('hex')).toBe(hex);
  });

  it('survives format then parse', () => {
    for (let i = 0; i < 200; i++) {
      const bytes = generateRecoveryCode();
      expect(bytes.length).toBe(16);
      expect(Buffer.from(parseRecoveryCode(formatRecoveryCode(bytes))).equals(bytes)).toBe(true);
    }
  });

  it('rejects the wrong number of bytes', () =>
    expectCode(() => formatRecoveryCode(new Uint8Array(15)), 'input-invalid'));
});

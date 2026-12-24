import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeBase64url, encodeBase64url, encodeHex } from '../../src/shared/crypto/encoding';

describe('encoding', () => {
  it('matches Node for every short length and a large one', () => {
    for (const length of [...Array(70).keys(), 300_000]) {
      const bytes = randomBytes(length);
      const text = bytes.toString('base64url');
      expect(encodeBase64url(bytes)).toBe(text);
      expect(Buffer.from(decodeBase64url(text)!).equals(bytes)).toBe(true);
      expect(encodeHex(bytes)).toBe(bytes.toString('hex'));
    }
  });

  it.each(['A', 'AB', 'AAB', 'AA==', 'AA+/', 'AA A', 'AAAAA'])('rejects %s', (text) => {
    expect(decodeBase64url(text)).toBeNull();
  });
});

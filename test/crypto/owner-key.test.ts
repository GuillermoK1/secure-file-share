import { createDecipheriv, hkdfSync } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOwnerKey, unlockOwnerKey, type LockedKey } from '../../src/shared/crypto/owner-key';
import { changeFirst, expectCode } from './helpers';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

let recoveryCode: string;
let lockedKey: LockedKey;

beforeAll(async () => {
  ({ recoveryCode, lockedKey } = await createOwnerKey());
});

const rawPublic = async (key: CryptoKey) => Buffer.from(await crypto.subtle.exportKey('raw', key));

describe('round trip', () => {
  it('returns only the code and the locked key', async () => {
    const created = await createOwnerKey();
    expect(Object.keys(created).sort()).toEqual(['lockedKey', 'recoveryCode']);
    expect(Object.keys(created.lockedKey).sort()).toEqual(['ciphertext', 'nonce', 'salt', 'version']);
    // Everything random must differ from the first key made in this run.
    expect(created.recoveryCode === recoveryCode).toBe(false);
    for (const field of ['salt', 'nonce', 'ciphertext'] as const) expect(created.lockedKey[field]).not.toBe(lockedKey[field]);
    expect(created.recoveryCode).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{6}$/);
  });

  it.each([
    ['as shown', (code: string) => code],
    ['in lower case', (code: string) => code.toLowerCase()],
    ['with spaces', (code: string) => ` ${code.replaceAll('-', ' ')} `],
    ['without dashes', (code: string) => code.replaceAll('-', '')],
    ['with O and I', (code: string) => code.replaceAll('0', 'O').replaceAll('1', 'I')],
    ['with o and l', (code: string) => code.replaceAll('0', 'o').replaceAll('1', 'l')],
  ])('unlocks with the code %s', async (_, typed) => {
    const pair = await unlockOwnerKey(JSON.parse(JSON.stringify(lockedKey)), typed(recoveryCode));
    expect(pair.publicKey.type).toBe('public');
    expect(pair.privateKey.type).toBe('private');
  });

  it('gives a private key that matches and cannot be exported', async () => {
    const { publicKey, privateKey } = await unlockOwnerKey(lockedKey, recoveryCode);
    expect(privateKey.extractable).toBe(false);
    expect(privateKey.usages).toEqual(['deriveBits']);
    await expect(crypto.subtle.exportKey('jwk', privateKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow();

    const other = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const mine = await crypto.subtle.deriveBits({ name: 'ECDH', public: other.publicKey }, privateKey, 256);
    const theirs = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, other.privateKey, 256);
    expect(Buffer.from(mine).equals(Buffer.from(theirs))).toBe(true);
  });

  it('stores neither the code nor the public key', async () => {
    const point = await rawPublic((await unlockOwnerKey(lockedKey, recoveryCode)).publicKey);
    const stored = JSON.stringify(lockedKey);
    const absent = [
      recoveryCode,
      recoveryCode.replaceAll('-', ''),
      point.subarray(1, 33).toString('base64url'),
      point.subarray(33).toString('base64url'),
    ];
    for (const value of absent) expect(stored.includes(value)).toBe(false);
  });
});

describe('rejection', () => {
  const unlock = (value: unknown, code = recoveryCode) => () => unlockOwnerKey(value, code);

  it('wrong but well-formed code', async () => {
    const other = await createOwnerKey();
    await expectCode(unlock(lockedKey, other.recoveryCode), 'owner-key-unlock');
  });

  it('malformed code', async () => {
    for (const code of ['', 'ABC', `${recoveryCode}0`, `U${recoveryCode.slice(1)}`, `ſ${recoveryCode.slice(1)}`]) {
      await expectCode(unlock(lockedKey, code), 'recovery-code-format');
    }
    await expectCode(unlock(lockedKey, null as never), 'recovery-code-format');
  });

  it('code with nonzero last 2 bits', async () => {
    const last = ALPHABET.indexOf(recoveryCode.slice(-1));
    for (const bits of [1, 2, 3]) {
      await expectCode(unlock(lockedKey, recoveryCode.slice(0, -1) + ALPHABET[last + bits]), 'recovery-code-format');
    }
  });

  it.each(['salt', 'nonce', 'ciphertext'] as const)('changed %s', (field) =>
    expectCode(unlock({ ...lockedKey, [field]: changeFirst(lockedKey[field]) }), 'owner-key-unlock'),
  );

  it.each(['salt', 'nonce', 'ciphertext'] as const)('malformed %s', async (field) => {
    for (const value of [undefined, null, 5, '', 'AAAA', `${lockedKey[field]}=`, '+/+/', 'A'.repeat(5000)]) {
      await expectCode(unlock({ ...lockedKey, [field]: value }), 'input-invalid');
    }
  });

  it('version 2', () => expectCode(unlock({ ...lockedKey, version: 2 }), 'version-unsupported'));

  it('other bad versions', async () => {
    for (const version of [undefined, null, 0, '1', 1.5]) {
      await expectCode(unlock({ ...lockedKey, version }), 'input-invalid');
    }
  });

  it('missing fields, null and non-objects', async () => {
    for (const field of ['version', 'salt', 'nonce', 'ciphertext'] as const) {
      const { [field]: _, ...rest } = lockedKey;
      await expectCode(unlock(rest), 'input-invalid');
    }
    for (const value of [null, undefined, {}, [], 'key', 1]) {
      await expectCode(unlock(value), 'input-invalid');
    }
  });
});

describe('format lock', () => {
  it('unlocks with node:crypto and values written from the spec', async () => {
    let bits = 0n;
    for (const char of recoveryCode.replaceAll('-', '')) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(char));
    const code = Buffer.from((bits >> 2n).toString(16).padStart(32, '0'), 'hex');
    const salt = Buffer.from(lockedKey.salt, 'base64url');
    const nonce = Buffer.from(lockedKey.nonce, 'base64url');
    const sealed = Buffer.from(lockedKey.ciphertext, 'base64url');
    expect([lockedKey.version, salt.length, nonce.length]).toEqual([1, 32, 12]);

    const key = Buffer.from(hkdfSync('sha256', code, salt, 'secure-file-share owner key v1', 32));
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from('secure-file-share owner key v1', 'utf8'));
    decipher.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    const jwk = JSON.parse(plain.toString('utf8'));
    // Booleans only, so a failure never prints key values.
    expect(Object.keys(jwk).sort().join()).toBe('crv,d,kty,x,y');
    expect(jwk.kty === 'EC' && jwk.crv === 'P-256').toBe(true);

    const point = await rawPublic((await unlockOwnerKey(lockedKey, recoveryCode)).publicKey);
    expect(point.subarray(1, 33).toString('base64url') === jwk.x).toBe(true);
    expect(point.subarray(33).toString('base64url') === jwk.y).toBe(true);
  });
});

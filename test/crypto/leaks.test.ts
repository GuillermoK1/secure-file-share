import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encryptFile, openFile } from '../../src/shared/crypto/file';
import { buildClientLink, parseClientLink } from '../../src/shared/crypto/link';
import { createLinkToken, hashLinkToken } from '../../src/shared/crypto/link-token';
import { createOwnerKey, unlockOwnerKey } from '../../src/shared/crypto/owner-key';
import { changeFirst, flip, rejection } from './helpers';

describe('errors', () => {
  it('never contain a code, token, file name or key value', async () => {
    const { recoveryCode, lockedKey } = await createOwnerKey();
    const other = await createOwnerKey();
    const keyPair = await unlockOwnerKey(lockedKey, recoveryCode);
    const point = Buffer.from(await crypto.subtle.exportKey('raw', keyPair.publicKey));
    const token = createLinkToken();
    const name = 'confidential-sample-7Q9.pdf';
    const badCode = `${other.recoveryCode}X`;
    const ids = { requestId: randomUUID(), fileId: randomUUID() };
    const sealed = await encryptFile({
      publicKey: keyPair.publicKey,
      ...ids,
      name,
      type: 'application/pdf',
      data: new Uint8Array(8),
    });

    const errors = await Promise.all(
      [
        () => unlockOwnerKey(lockedKey, badCode),
        () => unlockOwnerKey(lockedKey, other.recoveryCode),
        () => unlockOwnerKey({ ...lockedKey, ciphertext: changeFirst(lockedKey.ciphertext) }, recoveryCode),
        () => unlockOwnerKey({ ...lockedKey, version: 2 }, recoveryCode),
        () => unlockOwnerKey({ ...lockedKey, salt: 'AAAA' }, recoveryCode),
        () => parseClientLink(`${token}.${point.toString('base64url')}A`),
        () => hashLinkToken(`${token}A`),
        () => buildClientLink('http://files.example.com', token, keyPair.publicKey),
        () => openFile({ keyPair, ...ids, ...sealed, sealedData: flip(sealed.sealedData, 0) }),
        () => openFile({ keyPair, ...ids, ...sealed, requestId: name }),
      ].map(rejection),
    );

    expect(new Set(errors.map((error) => error.code)).size).toBe(6);

    const secrets = [
      recoveryCode,
      other.recoveryCode,
      badCode,
      token,
      name,
      point.toString('base64url'),
      point.subarray(1, 33).toString('base64url'),
      point.subarray(33).toString('base64url'),
      lockedKey.ciphertext,
      lockedKey.salt,
    ];
    for (const error of errors) {
      expect(error.cause).toBeUndefined();
      const text = [error.message, error.stack, JSON.stringify(error), String(error.cause)].join('\n');
      expect(secrets.some((secret) => text.includes(secret))).toBe(false);
    }
  });
});

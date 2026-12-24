import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openFile, openFileInfo } from '../../src/shared/crypto/file';
import { buildClientLink, parseClientLink } from '../../src/shared/crypto/link';
import { createOwnerKey, unlockOwnerKey } from '../../src/shared/crypto/owner-key';
import { MAX_FILE_BYTES } from '../../src/shared/limits';
import { expectError, realSealed, startApi, type Api } from './harness';

let api: Api;
let keyPair: CryptoKeyPair;

beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

describe('full path', () => {
  it('saves the locked key once', async () => {
    expect((await api.owner('GET', '/api/owner/key')).json).toEqual({ lockedKey: null });
    const { recoveryCode, lockedKey } = await createOwnerKey();
    expect((await api.owner('POST', '/api/owner/key', { lockedKey })).status).toBe(201);
    const other = await createOwnerKey();
    expectError(await api.owner('POST', '/api/owner/key', { lockedKey: other.lockedKey }), 409, 'key-exists');
    const saved = await api.owner('GET', '/api/owner/key');
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ lockedKey });
    keyPair = await unlockOwnerKey(saved.json.lockedKey, recoveryCode);
  });

  it.each([
    ['a small file', 1000],
    ['a 25 MiB file', MAX_FILE_BYTES],
    ['an empty file', 0],
  ])('round trips %s', async (_, size) => {
    const created = await api.createRequest({ documentTypes: ['payslip', 'passport'] });
    const link = await buildClientLink('https://files.example.com', created.token, keyPair.publicKey);
    const { token, publicKey } = await parseClientLink(new URL(link).hash);

    const shown = await api.describeRequest(token);
    expect(shown.status).toBe(200);
    expect(shown.json).toEqual({
      requestId: created.id,
      reference: '2026-014',
      documentTypes: ['payslip', 'passport'],
      expiresAt: created.expiresAt,
      deleteAt: created.deleteAt,
      filesLeft: 10,
      maxFileBytes: MAX_FILE_BYTES,
    });

    const data = new Uint8Array(size);
    for (let at = 0; at < size; at += 65_536) crypto.getRandomValues(data.subarray(at, at + 65_536));
    const file = await realSealed({ publicKey, requestId: created.id, name: 'sample.pdf', type: 'application/pdf', data });
    const reserved = await api.reserve(token, file);
    expect([reserved.status, reserved.json]).toEqual([201, { id: file.id }]);
    const sent = await api.put(token, file.id, file.data);
    expect(sent.status).toBe(200);
    expect((await api.describeRequest(token)).json.filesLeft).toBe(9);

    const list = await api.owner('GET', '/api/owner/requests');
    expect(list.status).toBe(200);
    expect(list.body.includes('token')).toBe(false);
    const listed = list.json.requests.find((entry: any) => entry.id === created.id);
    expect(listed).toMatchObject({ status: 'open', fileCount: 1, totalBytes: file.size });
    expect(listed.files).toEqual([
      { id: file.id, size: file.size, enc: file.enc, sealedInfo: file.sealedInfo, receivedAt: sent.json.receivedAt },
    ]);

    const download = await api.owner('GET', `/api/owner/files/${file.id}`);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toBe('application/octet-stream');
    expect(download.headers['content-disposition']).toBe('attachment');
    expect(download.headers['content-length']).toBe(String(file.size));

    const sealed = {
      keyPair,
      requestId: created.id,
      fileId: file.id,
      enc: Buffer.from(listed.files[0].enc, 'base64url'),
      sealedInfo: Buffer.from(listed.files[0].sealedInfo, 'base64url'),
    };
    expect(await openFileInfo(sealed)).toEqual({ name: 'sample.pdf', type: 'application/pdf' });
    const opened = await openFile({ ...sealed, sealedData: new Uint8Array(download.body) });
    expect(opened.name).toBe('sample.pdf');
    expect(Buffer.from(opened.data).equals(Buffer.from(data))).toBe(true);
    await api.expectCounters();
  });
});

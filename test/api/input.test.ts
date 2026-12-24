import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as limits from '../../src/shared/limits';
import { createOwnerKey } from '../../src/shared/crypto/owner-key';
import { MAX_SEALED_FILE_BYTES } from '../../src/shared/limits';
import { expectError, fakeSealed, send, startApi, type Api, type SendOptions, type TestRequest } from './harness';

let api: Api;
let request: TestRequest;

beforeAll(async () => {
  api = await startApi();
  request = await api.createRequest();
});
afterAll(() => api.stop());

const b64 = (length: number, first = 4) => {
  const bytes = Buffer.alloc(length, 1);
  bytes[0] = first;
  return bytes.toString('base64url');
};

const validRequest = () => ({
  reference: '2026-014',
  documentTypes: ['payslip'],
  lifetimeDays: 7,
  tokenHash: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex'),
});

const create = (change: object) => api.owner('POST', '/api/owner/requests', { ...validRequest(), ...change });
const reserve = (change: object) => api.reserve(request.token, fakeSealed(), change);
const count = async () =>
  api.rows('SELECT (SELECT COUNT(*) FROM requests) AS r, (SELECT COUNT(*) FROM files) AS f, (SELECT COUNT(*) FROM events) AS e');

it('uses the limits from the plan', () => {
  const { MAX_FILES_PER_REQUEST, MAX_SEALED_FILE_BYTES, MAX_TOTAL_BYTES, MAX_UPLOADS_PER_DAY } = limits;
  expect([MAX_FILES_PER_REQUEST, MAX_SEALED_FILE_BYTES]).toEqual([10, 26_214_416]);
  expect([MAX_TOTAL_BYTES, MAX_UPLOADS_PER_DAY]).toEqual([5_000_000_000, 500]);
  expect([limits.MAX_LIFETIME_DAYS, limits.DELETE_AFTER_DAYS]).toEqual([14, 7]);
});

describe('new request', () => {
  it.each(['', ' 2026', '-1', 'a'.repeat(41), 'café', 'a\nb', 'a\n', 'a<b>', 7, null])('refuses reference %j', async (reference) => {
    expectError(await create({ reference }), 400, 'invalid-input');
  });

  it.each(['2026-014', 'A', 'a'.repeat(40), '1 a._/-b'])('accepts reference %j', async (reference) => {
    expect((await create({ reference })).status).toBe(201);
  });

  it.each([[[]], [['other']], [['payslip', 'payslip']], ['payslip'], [[1]]])('refuses document types %j', async (documentTypes) => {
    expectError(await create({ documentTypes }), 400, 'invalid-input');
  });

  it.each([0, 15, 1.5, -1, '7', null, undefined])('refuses lifetime %j', async (lifetimeDays) => {
    expectError(await create({ lifetimeDays }), 400, 'invalid-input');
  });

  it.each([1, 14])('accepts lifetime %j', async (lifetimeDays) => {
    expect((await create({ lifetimeDays })).status).toBe(201);
  });

  it.each(['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64)])('refuses token hash %j', async (tokenHash) => {
    expectError(await create({ tokenHash }), 400, 'invalid-input');
  });

  it('refuses a token hash a second time', async () => {
    const tokenHash = 'b'.repeat(64);
    expect((await create({ tokenHash })).status).toBe(201);
    const before = await count();
    expectError(await create({ tokenHash }), 409, 'token-used');
    expect(await count()).toEqual(before);
  });
});

describe('reservation', () => {
  it.each<[string, object]>([
    ['one byte over the limit', { size: MAX_SEALED_FILE_BYTES + 1 }],
    ['15 bytes', { size: 15 }],
    ['a fraction', { size: 20.5 }],
    ['a size as text', { size: '64' }],
    ['a bad id', { id: 'abc' }],
    ['an upper case id', { id: '3F2504E0-4F89-41D3-9A0C-0305E82C3301' }],
    ['a bad hash', { sha256: 'x'.repeat(64) }],
    ['a short enc', { enc: b64(64) }],
    ['a long enc', { enc: b64(66) }],
    ['a compressed enc', { enc: b64(65, 2) }],
    ['a padded enc', { enc: `${b64(65)}=` }],
    ['a short sealedInfo', { sealedInfo: b64(16) }],
    ['a long sealedInfo', { sealedInfo: b64(2049) }],
    ['a sealedInfo that is not base64url', { sealedInfo: '+'.repeat(40) }],
    ['a missing field', { sha256: undefined }],
    ['an unknown field', { name: 'sample.pdf' }],
  ])('refuses %s', async (_, change) => {
    const before = await count();
    expectError(await reserve(change), 400, 'invalid-input');
    expect(await count()).toEqual(before);
  });

  it.each<[string, object]>([
    ['an empty file, 16 bytes', { size: 16 }],
    ['the largest size', { size: MAX_SEALED_FILE_BYTES }],
    ['the longest sealedInfo', { sealedInfo: b64(2048) }],
    ['the shortest sealedInfo', { sealedInfo: b64(17) }],
  ])('accepts %s', async (_, change) => {
    expect((await reserve(change)).status).toBe(201);
  });
});

describe('locked key', () => {
  it('refuses wrong shapes', async () => {
    const { lockedKey } = await createOwnerKey();
    for (const body of [
      lockedKey,
      { lockedKey: { ...lockedKey, version: 2 } },
      { lockedKey: { ...lockedKey, salt: b64(31) } },
      { lockedKey: { ...lockedKey, nonce: b64(13) } },
      { lockedKey: { ...lockedKey, ciphertext: b64(16) } },
      { lockedKey: { ...lockedKey, ciphertext: b64(1025) } },
      { lockedKey: { ...lockedKey, d: 'x' } },
      { lockedKey, recoveryCode: 'x' },
      null,
      [],
    ]) {
      expectError(await api.owner('POST', '/api/owner/key', body), 400, 'invalid-input');
    }
    expect(await api.rows('SELECT * FROM owner_key')).toEqual([]);
  });
});

describe('JSON bodies', () => {
  const targets = (): [string, Record<string, string>][] => [
    [`${api.origins.owner}/api/owner/requests`, api.ownerHeaders()],
    [`${api.origins.owner}/api/owner/key`, api.ownerHeaders()],
    [`${api.origins.client}/api/u/files`, api.bearer(request.token)],
  ];

  it.each<[string, SendOptions, number, string]>([
    ['invalid JSON', { body: '{' }, 400, 'invalid-input'],
    ['an empty body', { body: '' }, 400, 'invalid-input'],
    ['a body over 8 KB', { body: JSON.stringify({ a: 'x'.repeat(8192) }) }, 413, 'body-too-large'],
    ['no Content-Length', { body: '{}', chunked: true }, 411, 'length-required'],
    ['a form content type', { body: '{}', headers: { 'Content-Type': 'text/plain' } }, 415, 'unsupported-type'],
    ['no content type', { body: '{}', headers: { 'Content-Type': undefined } }, 415, 'unsupported-type'],
  ])('refuses %s', async (_, options, status, code) => {
    const before = await count();
    for (const [url, headers] of targets()) {
      const answer = await send(url, {
        ...options,
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', ...options.headers },
      });
      expectError(answer, status, code);
    }
    expect(await count()).toEqual(before);
  });

  it('allows a charset on the content type', async () => {
    const answer = await send(`${api.origins.owner}/api/owner/requests`, {
      method: 'POST',
      headers: { ...api.ownerHeaders(), 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(validRequest()),
    });
    expect(answer.status).toBe(201);
  });
});

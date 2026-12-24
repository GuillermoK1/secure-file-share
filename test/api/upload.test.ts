import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DAY_MS } from '../../src/shared/limits';
import { expectError, fakeSealed, send, startApi, type Api, type TestRequest } from './harness';

let api: Api;

beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

async function reserved(request: TestRequest, size = 5000) {
  const file = fakeSealed(size);
  expect((await api.reserve(request.token, file)).status).toBe(201);
  return file;
}

describe('upload', () => {
  it('needs a Content-Length, and the right one', async () => {
    const request = await api.createRequest();
    const file = await reserved(request);
    const url = `${api.origins.client}/api/u/files/${file.id}`;
    const chunked = await send(url, { method: 'PUT', headers: api.bearer(request.token), body: file.data, chunked: true });
    expectError(chunked, 411, 'length-required');
    for (const length of [file.size - 1, file.size + 1]) {
      const data = new Uint8Array(length);
      expectError(await api.put(request.token, file.id, data), 400, 'size-mismatch');
    }
    expect(await api.fileStatus(file.id)).toBe('reserved');
    expect((await api.put(request.token, file.id, file.data)).status).toBe(200);
    await api.expectCounters();
  });

  it('refuses a changed byte, keeps nothing and gives back all but the daily count', async () => {
    const request = await api.createRequest();
    const file = await reserved(request);
    const before = await api.usage();
    const changed = new Uint8Array(file.data);
    changed[100] = changed[100]! ^ 1;
    expectError(await api.put(request.token, file.id, changed), 422, 'upload-failed');
    expect(await api.objectKeys(`${request.id}/`)).toEqual([]);
    expect(await api.fileStatus(file.id)).toBeUndefined();
    const after = await api.usage();
    expect(after['total_bytes']).toBe(before['total_bytes'] - file.size);
    expect(after['uploads_today']).toBe(before['uploads_today']);
    expect((await api.describeRequest(request.token)).json.filesLeft).toBe(10);
    // The attempt is used up.
    expectError(await api.put(request.token, file.id, file.data), 409, 'reservation-unavailable');
    await api.expectCounters();
  });

  it('hides a file from the owner until it has arrived', async () => {
    const request = await api.createRequest();
    const file = await reserved(request);
    expectError(await api.owner('GET', `/api/owner/files/${file.id}`), 404, 'not-found');
    const { requests } = (await api.owner('GET', '/api/owner/requests')).json;
    expect(requests.find((row: { id: string }) => row.id === request.id).files).toEqual([]);
  });

  it('never overwrites a stored file', async () => {
    const request = await api.createRequest();
    const file = await api.uploadFile(request.token, fakeSealed(3000));
    const other = fakeSealed(3000);
    expectError(await api.put(request.token, file.id, other.data), 409, 'reservation-unavailable');
    expectError(await api.reserve(request.token, { ...other, id: file.id }), 409, 'id-used');
    const object = await api.bucket.get(`${request.id}/${file.id}`);
    expect(Buffer.from(await object!.arrayBuffer()).equals(Buffer.from(file.data))).toBe(true);
    await api.expectCounters();
  });

  it('gives the same answer for another request’s file, a used file and an unknown file', async () => {
    const mine = await api.createRequest();
    const theirs = await api.createRequest();
    const foreign = await reserved(theirs);
    const used = await api.uploadFile(mine.token);
    const answers = [
      await api.put(mine.token, foreign.id, foreign.data),
      // A wrong length must not reveal that the file exists elsewhere.
      await api.put(mine.token, foreign.id, new Uint8Array(17)),
      await api.put(mine.token, used.id, used.data),
      await api.put(mine.token, fakeSealed().id, used.data),
    ];
    for (const answer of answers) {
      expectError(answer, 409, 'reservation-unavailable');
      expect(answer.body.equals(answers[0]!.body)).toBe(true);
    }
    expect(await api.fileStatus(foreign.id)).toBe('reserved');
  });

  it.each([
    ['expiring', (id: string) => api.db.prepare('UPDATE requests SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, id).run()],
    ['closing', (id: string) => api.owner('POST', `/api/owner/requests/${id}/close`)],
  ])('removes the file when the link is %s between send and confirm', async (_, stop) => {
    const request = await api.createRequest();
    const file = await reserved(request, 300_000);
    const upload = await api.startUpload(request.token, file);
    await stop(request.id);
    expectError(await upload.finish(), 404, 'link-unavailable');
    expect(await api.objectKeys(`${request.id}/`)).toEqual([]);
    expect(await api.fileStatus(file.id)).toBeUndefined();
    await api.expectCounters();
  });
});

describe('daily count', () => {
  const today = () => Math.floor(Date.now() / DAY_MS);

  it('starts again on a new day', async () => {
    const request = await api.createRequest();
    await api.db.prepare('UPDATE usage SET day = ?, uploads_today = 500').bind(today() - 1).run();
    await reserved(request);
    expect(await api.usage()).toMatchObject({ day: today(), uploads_today: 1 });
  });

  it('is not reset by an older timestamp that arrives just after midnight', async () => {
    const request = await api.createRequest();
    await api.db.prepare('UPDATE usage SET day = 0, uploads_today = 0').run();
    const midnight = today() * DAY_MS;
    for (const at of [midnight, midnight - 1, midnight + 1]) {
      const file = fakeSealed();
      await api.db
        .prepare(
          `INSERT INTO files (id, request_id, status, size, sha256, enc, sealed_info, reserved_at)
           VALUES (?, ?, 'reserved', ?, ?, ?, ?, ?)`,
        )
        .bind(file.id, request.id, file.size, file.sha256, file.enc, file.sealedInfo, at)
        .run();
    }
    expect(await api.usage()).toMatchObject({ day: today(), uploads_today: 3 });
    await api.expectCounters();
  });
});

describe('limit messages', () => {
  it('names the file limit', async () => {
    const request = await api.createRequest();
    for (let i = 0; i < 10; i++) await reserved(request, 16);
    expectError(await api.reserve(request.token, fakeSealed()), 409, 'file-limit');
  });
});

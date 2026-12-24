// Link states, deletion, the log and the dates.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLinkToken } from '../../src/shared/crypto/link-token';
import { createOwnerKey } from '../../src/shared/crypto/owner-key';
import { DAY_MS } from '../../src/shared/limits';
import { expectError, fakeSealed, send, startApi, type Answer, type Api, type Sealed } from './harness';

let api: Api;

beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

const set = (column: 'expires_at' | 'delete_at' | 'status', value: number | string, id: string) =>
  api.db.prepare(`UPDATE requests SET ${column} = ? WHERE id = ?`).bind(value, id).run();

describe('unusable links', () => {
  it('give byte-identical answers on all three client routes', async () => {
    const expired = await api.createRequest();
    const closed = await api.createRequest();
    const deleting = await api.createRequest();
    const links = [expired, closed, deleting];
    const files: Sealed[] = [];
    for (const link of links) {
      const file = fakeSealed();
      expect((await api.reserve(link.token, file)).status).toBe(201);
      files.push(file);
    }
    await set('expires_at', Date.now() - 1, expired.id);
    await api.owner('POST', `/api/owner/requests/${closed.id}/close`);
    await set('status', 'deleting', deleting.id);

    const authorizations = [
      undefined,
      '',
      'Bearer',
      'Bearer abc',
      `Basic ${expired.token}`,
      `Bearer ${expired.token}A`,
      `Bearer ${'A'.repeat(42)}B`,
      `Bearer ${createLinkToken()}`,
      ...links.map((link) => `Bearer ${link.token}`),
    ];
    const file = files[0]!;
    const { data, ...fields } = fakeSealed();
    const calls = authorizations.flatMap((Authorization, i) => {
      const own = files[i - (authorizations.length - 3)] ?? file;
      return [
        send(`${api.origins.client}/api/u/request`, { headers: { Authorization } }),
        send(`${api.origins.client}/api/u/files`, {
          method: 'POST',
          headers: { Authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify(fields),
        }),
        send(`${api.origins.client}/api/u/files/${own.id}`, { method: 'PUT', headers: { Authorization }, body: own.data }),
      ];
    });
    const answers = await Promise.all(calls);
    const shape = ({ status, headers: { date: _, ...headers }, body }: Answer) =>
      JSON.stringify([status, headers, body.toString('base64')]);
    for (const answer of answers) expectError(answer, 404, 'link-unavailable');
    expect(new Set(answers.map(shape)).size).toBe(1);
    for (const each of files) expect(await api.fileStatus(each.id)).toBe('reserved');
    await api.expectCounters();
  });
});

describe('dates', () => {
  it('deletes 7 days after the link expires, or after it is closed, never later', async () => {
    const before = Date.now();
    const request = await api.createRequest({ lifetimeDays: 14 });
    expect(request.expiresAt).toBeGreaterThanOrEqual(before + 14 * DAY_MS - 1000);
    expect(request.expiresAt).toBeLessThanOrEqual(Date.now() + 14 * DAY_MS + 1000);
    expect(request.deleteAt).toBe(request.expiresAt + 7 * DAY_MS);

    const closing = Date.now();
    const closed = await api.owner('POST', `/api/owner/requests/${request.id}/close`);
    expect(closed.status).toBe(200);
    expect(closed.json.deleteAt).toBeGreaterThanOrEqual(closing + 7 * DAY_MS - 1000);
    expect(closed.json.deleteAt).toBeLessThan(request.deleteAt);
    const again = await api.owner('POST', `/api/owner/requests/${request.id}/close`);
    expect([again.status, again.json]).toEqual([200, closed.json]);
  });

  it('keeps an earlier deletion date when an expired request is closed', async () => {
    const request = await api.createRequest();
    const deleteAt = Date.now() + DAY_MS;
    await set('expires_at', deleteAt - 7 * DAY_MS, request.id);
    await set('delete_at', deleteAt, request.id);
    const closed = await api.owner('POST', `/api/owner/requests/${request.id}/close`);
    expect(closed.json).toEqual({ deleteAt });
  });

  it('cannot close a deleting request', async () => {
    const request = await api.createRequest();
    await set('status', 'deleting', request.id);
    expectError(await api.owner('POST', `/api/owner/requests/${request.id}/close`), 404, 'not-found');
  });
});

describe('deletion', () => {
  it('removes objects and rows and keeps the events', async () => {
    const request = await api.createRequest();
    const other = await api.createRequest();
    const kept = await api.uploadFile(other.token);
    await api.uploadFile(request.token);
    await api.uploadFile(request.token);
    expect((await api.reserve(request.token, fakeSealed())).status).toBe(201);
    // An object with no row, as left by a Worker that died halfway.
    await api.bucket.put(`${request.id}/orphan`, 'sample');

    const answer = await api.owner('DELETE', `/api/owner/requests/${request.id}`);
    expect([answer.status, answer.body.length]).toEqual([204, 0]);
    expect(await api.objectKeys(`${request.id}/`)).toEqual([]);
    expect(await api.objectKeys(`${other.id}/`)).toEqual([`${other.id}/${kept.id}`]);
    expect(await api.rows('SELECT id FROM requests WHERE id = ?', request.id)).toEqual([]);
    expect(await api.rows('SELECT id FROM files WHERE request_id = ?', request.id)).toEqual([]);
    const types = (await api.events()).filter((e) => e['request_id'] === request.id).map((e) => e['type']);
    expect(types).toEqual(['request-created', 'file-received', 'file-received', 'request-deleted']);
    expectError(await api.owner('DELETE', `/api/owner/requests/${request.id}`), 404, 'not-found');
    await api.expectCounters();
  });

  it('stays deleting when R2 fails, and finishes on a second try', async () => {
    const request = await api.createRequest();
    const file = await api.uploadFile(request.token);
    const route = `/api/owner/requests/${request.id}`;
    const failed = await api.owner('DELETE', route, undefined, api.origins.brokenBucket);
    expectError(failed, 503, 'unavailable');
    expect(await api.rows('SELECT status FROM requests WHERE id = ?', request.id)).toEqual([{ status: 'deleting' }]);
    expect((await api.events()).at(-1)).toMatchObject({
      request_id: request.id,
      type: 'request-delete-failed',
      actor: 'owner',
    });
    expectError(await api.describeRequest(request.token), 404, 'link-unavailable');
    expectError(await api.owner('GET', `/api/owner/files/${file.id}`), 404, 'not-found');
    expect(await api.objectKeys(`${request.id}/`)).toHaveLength(1);

    expect((await api.owner('DELETE', route)).status).toBe(204);
    expect(await api.objectKeys(`${request.id}/`)).toEqual([]);
    expect(await api.rows('SELECT id FROM requests WHERE id = ?', request.id)).toEqual([]);
    await api.expectCounters();
  });
});

describe('log', () => {
  beforeEach(() => api.db.prepare('DELETE FROM events').run().then(() => undefined));

  /** The events added by one action. */
  async function logged(action: () => Promise<unknown>) {
    const before = (await api.events()).length;
    await action();
    return (await api.events()).slice(before).map(({ type, actor, request_id, file_id }) => ({
      type,
      actor,
      request_id,
      file_id,
    }));
  }
  const event = (type: string, actor: string, request_id: string | null = null, file_id: string | null = null) => [
    { type, actor, request_id, file_id },
  ];

  it('writes exactly one event for each action, and none for a refused one', async () => {
    const { lockedKey } = await createOwnerKey();
    const save = () => api.owner('POST', '/api/owner/key', { lockedKey });
    expect(await logged(save)).toEqual(event('key-saved', 'owner'));
    expect(await logged(save)).toEqual([]);

    let request!: Awaited<ReturnType<Api['createRequest']>>;
    const created = await logged(async () => (request = await api.createRequest({ reference: 'REF-778' })));
    expect(created).toEqual(event('request-created', 'owner', request.id));

    const file = fakeSealed();
    expect(await logged(() => api.reserve(request.token, file))).toEqual([]);
    expect(await logged(() => api.put(request.token, file.id, new Uint8Array(17)))).toEqual([]);
    expect(await logged(() => api.put(request.token, file.id, file.data))).toEqual(
      event('file-received', 'client', request.id, file.id),
    );
    expect(await logged(() => api.put(request.token, file.id, file.data))).toEqual([]);

    const bad = fakeSealed();
    await api.reserve(request.token, bad);
    expect(await logged(() => api.put(request.token, bad.id, new Uint8Array(bad.size + 1)))).toEqual([]);
    const second = fakeSealed();
    await api.reserve(request.token, second);
    const changed = new Uint8Array(second.data);
    changed[0] = changed[0]! ^ 1;
    expect(await logged(() => api.put(request.token, second.id, changed))).toEqual(
      event('file-failed', 'client', request.id, second.id),
    );

    expect(await logged(() => api.owner('GET', `/api/owner/files/${file.id}`))).toEqual(
      event('file-downloaded', 'owner', request.id, file.id),
    );
    // A failed file is gone.
    expect(await logged(() => api.owner('GET', `/api/owner/files/${second.id}`))).toEqual([]);

    const close = () => api.owner('POST', `/api/owner/requests/${request.id}/close`);
    expect(await logged(close)).toEqual(event('request-closed', 'owner', request.id));
    expect(await logged(close)).toEqual([]);
    expect(await logged(() => api.reserve(request.token, fakeSealed()))).toEqual([]);

    // Neither the reference nor the token reaches any other table.
    const tables = await api.rows(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    );
    const names = tables.map((table) => table['name'] as string).sort();
    expect(names).toEqual(['events', 'files', 'owner_key', 'requests', 'usage']);
    for (const name of names) {
      const content = JSON.stringify(await api.rows(`SELECT * FROM ${name}`));
      expect(content.includes(request.token), name).toBe(false);
      if (name !== 'files' && name !== 'requests') expect(content.includes('REF-778'), name).toBe(false);
    }

    const list = await api.owner('GET', '/api/owner/requests');
    expect(list.json.events[0]).toMatchObject({ type: 'request-closed', actor: 'owner', requestId: request.id });

    const remove = () => api.owner('DELETE', `/api/owner/requests/${request.id}`);
    expect(await logged(remove)).toEqual(event('request-deleted', 'owner', request.id));
    expect(await logged(remove)).toEqual([]);
  });

  it('lists the newest 1,000 events', async () => {
    await api.db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1005)
         INSERT INTO events (at, type, actor) SELECT i, 'key-saved', 'owner' FROM n`,
      )
      .run();
    const { events } = (await api.owner('GET', '/api/owner/requests')).json;
    expect([events.length, events[0].at, events[999].at]).toEqual([1000, 1005, 6]);
  });

  it('logs a download before sending it, and sends nothing if logging fails', async () => {
    const request = await api.createRequest();
    const file = await api.uploadFile(request.token, fakeSealed(100_000));
    await api.db
      .prepare(
        "CREATE TRIGGER test_no_log BEFORE INSERT ON events WHEN NEW.type = 'file-downloaded' BEGIN SELECT RAISE(ABORT, 'forced'); END",
      )
      .run();
    const refused = await api.owner('GET', `/api/owner/files/${file.id}`);
    await api.db.prepare('DROP TRIGGER test_no_log').run();
    expectError(refused, 503, 'unavailable');
    expect(refused.body.length).toBeLessThan(200);

    // The event is there as soon as the answer starts.
    const response = await fetch(`${api.origins.owner}/api/owner/files/${file.id}`, { headers: api.ownerHeaders() });
    expect((await api.events()).at(-1)).toMatchObject({ type: 'file-downloaded', file_id: file.id });
    expect((await response.arrayBuffer()).byteLength).toBe(file.size);
  });
});

// The scheduled handler of the built owner Worker: what it deletes, when, and what happens when a part of it fails.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS, HOUR_MS, RUN_EVERY_MS } from '../../src/shared/limits';
import { expectError, fakeSealed, path, send, startApi, until, type Api } from './harness';

let api: Api;

beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api?.stop());

beforeEach(async () => {
  for (const table of ['files', 'requests', 'events']) await run(`DELETE FROM ${table}`);
  await run('UPDATE usage SET total_bytes = 0, day = 0, uploads_today = 0');
  const keys = await api.objectKeys();
  if (keys.length) await api.bucket.delete(keys);
  api.logs.length = 0;
});

const run = (sql: string, ...values: unknown[]) => api.db.prepare(sql).bind(...values).run();
const setRequest = (column: 'delete_at' | 'status', value: number | string, id: string) =>
  run(`UPDATE requests SET ${column} = ? WHERE id = ?`, value, id);
const setReserved = (at: number, id: string) => run('UPDATE files SET reserved_at = ? WHERE id = ?', at, id);
const ids = async (table: 'files' | 'requests') =>
  (await api.rows(`SELECT id FROM ${table}`)).map((row) => row['id'] as string).sort();
/** The events the job or a deletion added. */
const eventsBy = async (actor: string) =>
  (await api.events()).filter((e) => e['actor'] === actor).map((e) => [e['type'], e['request_id'], e['file_id']]);

/** A time whose 10-minute period selects this digit for the objects without a row, about the present. */
function timeFor(digit: string): number {
  const period = Math.floor(Date.now() / RUN_EVERY_MS);
  return (period - (period % 16) + parseInt(digit, 16)) * RUN_EVERY_MS;
}

/** A request row made by hand, with a chosen id. */
async function insertRequest(id: string, deleteAt: number, status = 'open'): Promise<string> {
  await run(
    `INSERT INTO requests (id, reference, document_types, token_hash, created_at, expires_at, delete_at, status)
     VALUES (?1, 'made-up', '["payslip"]', ?1, 0, ?2, ?2, ?3)`,
    id,
    deleteAt,
    status,
  );
  return id;
}

const numbered = (i: number) => `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;

/** Makes a temporary D1 failure around one run. */
async function withTrigger<T>(when: string, action: () => Promise<T>): Promise<T> {
  await run(`CREATE TRIGGER test_job ${when} BEGIN SELECT RAISE(ABORT, 'forced'); END`);
  try {
    return await action();
  } finally {
    await run('DROP TRIGGER test_job');
  }
}

/** A request with a received file that is due for deletion. */
async function dueRequest() {
  const request = await api.createRequest();
  const file = await api.uploadFile(request.token);
  await setRequest('delete_at', 0, request.id);
  return { ...request, file };
}

/** A reservation old enough to be removed, in a request that stays. */
async function staleReservation() {
  const request = await api.createRequest();
  const file = fakeSealed();
  expect((await api.reserve(request.token, file)).status).toBe(201);
  await setReserved(0, file.id);
  return { ...request, file };
}

describe('expired requests', () => {
  it('disappear completely, and nothing else is touched', async () => {
    const due = await dueRequest();
    await api.uploadFile(due.token);
    expect((await api.reserve(due.token, fakeSealed())).status).toBe(201);
    const other = await api.createRequest();
    const kept = await api.uploadFile(other.token);

    expect(await api.runJob(Date.now())).toBe('ok');
    expect(await ids('requests')).toEqual([other.id]);
    expect(await ids('files')).toEqual([kept.id]);
    expect(await api.objectKeys()).toEqual([`${other.id}/${kept.id}`]);
    expect((await api.usage())['total_bytes']).toBe(kept.size);
    expectError(await api.describeRequest(due.token), 404, 'link-unavailable');
    expect((await api.describeRequest(other.token)).status).toBe(200);
    expect(await eventsBy('system')).toEqual([['request-deleted', due.id, null]]);
    await api.expectCounters();
  });

  it('go when the deletion date is exactly 2 hours away, not 1 ms later', async () => {
    const now = Date.now();
    const at = await insertRequest(numbered(1), now + 2 * HOUR_MS);
    const later = await insertRequest(numbered(2), now + 2 * HOUR_MS + 1);
    expect(await api.runJob(now)).toBe('ok');
    expect(await ids('requests')).toEqual([later]);
    expect(await eventsBy('system')).toEqual([['request-deleted', at, null]]);
  });

  it('are finished when deleting, whatever the date is', async () => {
    await insertRequest(numbered(1), Date.now() + 30 * DAY_MS, 'deleting');
    expect(await api.runJob(Date.now())).toBe('ok');
    expect(await ids('requests')).toEqual([]);
  });

  it('go 2 a run, due ones oldest first and before deleting ones', async () => {
    const now = Date.now();
    // Due, with the newest first by id, so that only the date can give the right order.
    const due: string[] = [];
    for (let i = 0; i < 3; i++) due.push(await insertRequest(numbered(50 - i), now - 20 * DAY_MS + i));
    // Older than any due date, and still after them.
    const deleting = await insertRequest(numbered(1), 0, 'deleting');

    expect(await api.runJob(now)).toBe('ok');
    expect(await ids('requests')).toEqual([deleting, due[2]!].sort());
    const deleted = (id: string) => ['request-deleted', id, null];
    expect(await eventsBy('system')).toEqual(due.slice(0, 2).map(deleted));
    expect(await api.runJob(now)).toBe('ok');
    expect(await ids('requests')).toEqual([]);
    expect(await eventsBy('system')).toEqual([...due, deleting].map(deleted));
  });

  it('are still deleted after one whose deletion throws', async () => {
    const older = await insertRequest(numbered(1), 0);
    await insertRequest(numbered(2), 1);
    const outcome = await withTrigger(`BEFORE DELETE ON requests WHEN OLD.id = '${older}'`, () => api.runJob(Date.now()));
    expect(await ids('requests')).toEqual([older]);
    expect(outcome).toBe('exception');
    expect(await api.runJob(Date.now())).toBe('ok');
    expect(await ids('requests')).toEqual([]);
  });

  it('are deleted although one of them fails, and the next run finishes that one', async () => {
    const bad = await dueRequest();
    const good = await dueRequest();
    // The failing one is the older, so it is tried first.
    await setRequest('delete_at', -1, bad.id);
    const stale = await staleReservation();
    await run("INSERT INTO events (at, type, actor) VALUES (0, 'key-saved', 'owner')");
    await api.bucket.put(`test-fail/${bad.id}/`, 'marker');

    expect(await api.runJob(Date.now(), 'list-fails')).toBe('exception');
    expect(await ids('requests')).toEqual([bad.id, stale.id].sort());
    expect(await api.rows('SELECT status FROM requests WHERE id = ?', bad.id)).toEqual([{ status: 'deleting' }]);
    expect(await ids('files')).toEqual([bad.file.id]);
    expect(await api.rows('SELECT at FROM events WHERE at = 0')).toEqual([]);
    expect(await eventsBy('system')).toEqual([
      ['request-delete-failed', bad.id, null],
      ['request-deleted', good.id, null],
      ['file-failed', stale.id, stale.file.id],
    ]);

    await api.bucket.delete(`test-fail/${bad.id}/`);
    expect(await api.runJob(Date.now(), 'list-fails')).toBe('ok');
    expect(await ids('requests')).toEqual([stale.id]);
    expect(await api.objectKeys(`${bad.id}/`)).toEqual([]);
    await api.expectCounters();
  });
});

describe('a failure in one task', () => {
  /** Something for each of the four tasks to do. */
  async function work() {
    const due = await dueRequest();
    const stale = await staleReservation();
    const orphan = `${stale.id.slice(0, 1)}-orphan/x`;
    await api.bucket.put(orphan, 'sample');
    await run("INSERT INTO events (at, type, actor) VALUES (0, 'key-saved', 'owner')");
    const state = async () => ({
      requests: !(await ids('requests')).includes(due.id),
      uploads: !(await ids('files')).includes(stale.file.id),
      objects: !(await api.objectKeys()).includes(orphan),
      log: (await api.rows('SELECT at FROM events WHERE at = 0')).length === 0,
    });
    return { due, time: timeFor(orphan.slice(0, 1)), state };
  }
  const all = { requests: true, uploads: true, objects: true, log: true };

  it.each([
    ['requests', 'BEFORE DELETE ON requests', 'cleanup-requests-failed'],
    ['uploads', "BEFORE INSERT ON events WHEN NEW.type = 'file-failed'", 'cleanup-uploads-failed'],
    ['log', 'BEFORE DELETE ON events', 'cleanup-log-failed'],
  ])('leaves the others running when D1 fails in the %s task', async (task, when, label) => {
    const { time, state } = await work();
    expect(await withTrigger(when, () => api.runJob(time))).toBe('exception');
    expect(await state()).toEqual({ ...all, [task]: false });
    expect(api.logs.join('\n')).toContain(label);
  });

  it('leaves the others running when the objects task fails', async () => {
    const { time, state } = await work();
    // Its own list is the only one with a single digit as the prefix.
    const marker = `test-fail/${(Math.floor(time / RUN_EVERY_MS) % 16).toString(16)}`;
    await api.bucket.put(marker, 'marker');
    expect(await api.runJob(time, 'list-fails')).toBe('exception');
    expect(await state()).toEqual({ ...all, objects: false });
    expect(api.logs.join('\n')).toContain('cleanup-objects-failed');
  });

  it('logs only fixed labels and the name of the error', async () => {
    const { due, time } = await work();
    await withTrigger('BEFORE DELETE ON requests', () => api.runJob(time));
    // The first run removed the old entry, so the log task needs a new one to fail on.
    await run("INSERT INTO events (at, type, actor) VALUES (0, 'key-saved', 'owner')");
    await withTrigger('BEFORE DELETE ON events', () => api.runJob(time));
    // The second run deleted the request, so deleting objects needs a new one to fail on.
    const next = await dueRequest();
    await api.runJob(time, 'delete-fails');
    await until(async () => api.logs.some((line) => line.includes('cleanup-log-failed')));
    const text = api.logs.join('\n');
    for (const secret of ['forced', due.id, due.token, due.file.id, next.id]) expect(text).not.toContain(secret);
    const own = api.logs.filter((line) => /cleanup-\w+-failed|request-delete-failed/.test(line));
    expect(own.length).toBeGreaterThanOrEqual(3);
    for (const line of own) expect(line).toMatch(/^(cleanup-\w+-failed|request-delete-failed) \w+$/);
  });
});

describe('unfinished uploads', () => {
  it('are removed when exactly an hour old, not 1 ms younger', async () => {
    const request = await api.createRequest();
    const [old, young] = [fakeSealed(), fakeSealed()];
    for (const file of [old, young]) expect((await api.reserve(request.token, file)).status).toBe(201);
    const now = Date.now();
    await setReserved(now - HOUR_MS, old.id);
    await setReserved(now - HOUR_MS + 1, young.id);
    expect(await api.runJob(now)).toBe('ok');
    expect(await ids('files')).toEqual([young.id]);
  });

  it('are removed in both states, with the space back and the daily count kept', async () => {
    const request = await api.createRequest();
    const received = await api.uploadFile(request.token);
    const [reserved, uploading] = [fakeSealed(), fakeSealed()];
    for (const file of [reserved, uploading]) expect((await api.reserve(request.token, file)).status).toBe(201);
    await run("UPDATE files SET status = 'uploading' WHERE id = ?", uploading.id);
    await api.bucket.put(`${request.id}/${uploading.id}`, 'sample');
    for (const file of [received, reserved, uploading]) await setReserved(0, file.id);
    const before = await api.usage();

    expect(await api.runJob(Date.now())).toBe('ok');
    expect(await ids('files')).toEqual([received.id]);
    expect(await api.objectKeys()).toEqual([`${request.id}/${received.id}`]);
    expect(await api.usage()).toEqual({ ...before, total_bytes: received.size });
    expect((await eventsBy('system')).sort()).toEqual(
      [reserved, uploading].map((file) => ['file-failed', request.id, file.id]).sort(),
    );
    await api.expectCounters();
  });

  it('are removed 500 a run, oldest first', async () => {
    const request = await insertRequest(numbered(9999), Date.now() + 30 * DAY_MS);
    // The higher the id, the older the reservation.
    await run(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 501)
       INSERT INTO files (id, request_id, status, size, sha256, enc, sealed_info, reserved_at)
       SELECT printf('%08d-0000-4000-8000-000000000000', i), ?, 'reserved', 1, '', '', '', 1000 - i FROM n`,
      request,
    );
    const removed = Array.from({ length: 500 }, (_, i) => numbered(i + 2));
    const logged = async () =>
      (await api.events()).filter((e) => e['type'] === 'file-failed').map((e) => e['file_id'] as string).sort();

    expect(await api.runJob(Date.now())).toBe('ok');
    expect(await ids('files')).toEqual([numbered(1)]);
    expect(await logged()).toEqual(removed);

    expect(await api.runJob(Date.now())).toBe('ok');
    expect(await ids('files')).toEqual([]);
    expect(await logged()).toEqual([numbered(1), ...removed]);
    await api.expectCounters();
  });

  it('that is still running answers link-unavailable and leaves nothing', async () => {
    const request = await api.createRequest();
    const file = fakeSealed(300_000);
    expect((await api.reserve(request.token, file)).status).toBe(201);
    const upload = await api.startUpload(request.token, file);
    await setReserved(0, file.id);
    expect(await api.runJob(Date.now())).toBe('ok');
    expectError(await upload.finish(), 404, 'link-unavailable');
    expect(await api.objectKeys()).toEqual([]);
    expect(await ids('files')).toEqual([]);
    expect((await api.events()).filter((e) => e['type'] === 'file-received')).toEqual([]);
    await api.expectCounters();
  });

  it('leave an object for the objects task when deleting it fails', async () => {
    const stale = await staleReservation();
    const key = `${stale.id}/${stale.file.id}`;
    await api.bucket.put(key, 'sample');
    const time = timeFor(stale.id.slice(0, 1));
    // Another digit, so that only the uploads task can fail here.
    expect(await api.runJob(time + RUN_EVERY_MS, 'delete-fails')).toBe('exception');
    expect(await ids('files')).toEqual([]);
    expect(await api.objectKeys()).toEqual([key]);
    expect(await api.runJob(time)).toBe('ok');
    expect(await api.objectKeys()).toEqual([]);
  });
});

describe('objects without a row', () => {
  const digits = [...'0123456789abcdef'];
  const orphanOf = (digit: string) => `${digit}0000000-0000-4000-8000-000000000000/orphan`;

  it('are checked one digit a run, and all of them in 16 runs', async () => {
    for (const digit of digits) await api.bucket.put(orphanOf(digit), 'sample');
    const start = timeFor('0');
    const left = new Set(digits.map(orphanOf));
    for (let i = 0; i < 16; i++) {
      // Starts in the middle of the digits, because any 16 runs in a row must do.
      const time = start + (i + 7) * RUN_EVERY_MS;
      expect(await api.runJob(time)).toBe('ok');
      left.delete(orphanOf(digits[(i + 7) % 16]!));
      expect(await api.objectKeys()).toEqual([...left].sort());
    }
  });

  it('are those with no row for exactly that request and file', async () => {
    // The uploads are new at the time of the run, which can be hours away from the present.
    const time = timeFor('a');
    const request = await insertRequest('a0000000-0000-4000-8000-000000000000', time + 30 * DAY_MS);
    const other = await insertRequest('a1111111-0000-4000-8000-000000000000', time + 30 * DAY_MS);
    const keys: string[] = [];
    for (const [i, status] of ['reserved', 'uploading', 'received'].entries()) {
      await run(
        `INSERT INTO files (id, request_id, status, size, sha256, enc, sealed_info, reserved_at)
         VALUES (?, ?, ?, 1, '', '', '', ?)`,
        numbered(i),
        request,
        status,
        time,
      );
      keys.push(`${request}/${numbered(i)}`);
    }
    const wrong = [`${other}/${numbered(2)}`, `${request}/${numbered(9)}`];
    for (const key of [...keys, ...wrong]) await api.bucket.put(key, 'sample');
    expect(await api.runJob(time)).toBe('ok');
    expect(await api.objectKeys()).toEqual(keys.sort());
  });
});

describe('the log', () => {
  it('loses entries exactly 90 days old, not 1 ms younger', async () => {
    const now = Date.now();
    for (const at of [now - 90 * DAY_MS, now - 90 * DAY_MS + 1]) {
      await run("INSERT INTO events (at, type, actor) VALUES (?, 'key-saved', 'owner')", at);
    }
    expect(await api.runJob(now)).toBe('ok');
    expect((await api.events()).map((e) => e['at'])).toEqual([now - 90 * DAY_MS + 1]);
  });

  it('loses 1,000 old entries a run, oldest first', async () => {
    // Inserted from the newest to the oldest.
    await run(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001)
       INSERT INTO events (at, type, actor) SELECT 10000 - i, 'key-saved', 'owner' FROM n`,
    );
    expect(await api.runJob(Date.now())).toBe('ok');
    expect((await api.events()).map((e) => e['at'])).toEqual([9999]);
  });
});

describe('the job itself', () => {
  it('can run twice at the same moment', async () => {
    const due = [await dueRequest(), await dueRequest()];
    const stale = await staleReservation();
    const time = Date.now();
    expect(await Promise.all([api.runJob(time), api.runJob(time)])).toEqual(['ok', 'ok']);
    expect((await eventsBy('system')).sort()).toEqual(
      [...due.map((r) => ['request-deleted', r.id, null]), ['file-failed', stale.id, stale.file.id]].sort(),
    );
    expect(await ids('requests')).toEqual([stale.id]);
    expect((await api.usage())['total_bytes']).toBe(0);
    await api.expectCounters();
  });

  it('succeeds on an empty database and bucket, and changes nothing', async () => {
    const before = await api.usage();
    expect(await api.runJob(Date.now())).toBe('ok');
    expect([await api.events(), await api.objectKeys(), await api.usage()]).toEqual([[], [], before]);
  });

  it('has one cron, every 10 minutes, in the owner Worker only', () => {
    const config = (worker: string) =>
      JSON.parse(readFileSync(path(`src/${worker}/wrangler.jsonc`), 'utf8').replace(/^\s*\/\/.*$/gm, '')) as {
        triggers?: { crons: string[] };
      };
    expect(config('owner-worker').triggers).toEqual({ crons: ['7,17,27,37,47,57 * * * *'] });
    expect(config('client-worker').triggers).toBeUndefined();
  });

  it('cannot be started over HTTP', async () => {
    const id = await insertRequest(numbered(1), 0);
    for (const route of ['/', '/scheduled', '/__scheduled', '/cdn-cgi/handler/scheduled', '/api/owner/scheduled']) {
      for (const method of ['GET', 'POST']) {
        await api.owner(method, route);
        await send(`${api.origins.client}${route}`, { method });
      }
    }
    expect(await ids('requests')).toEqual([id]);
  });
});

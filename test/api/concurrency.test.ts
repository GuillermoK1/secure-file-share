import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DAY_MS, MAX_TOTAL_BYTES } from '../../src/shared/limits';
import { fakeSealed, startApi, type Answer, type Api } from './harness';

let api: Api;

beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  await api.db.batch([
    api.db.prepare('DELETE FROM files'),
    api.db.prepare('DELETE FROM requests'),
    api.db.prepare('UPDATE usage SET total_bytes = 0, day = 0, uploads_today = 0'),
  ]);
});

const outcomes = (answers: Answer[]) =>
  answers.reduce<Record<string, number>>((counts, answer) => {
    const key = answer.code ? `${answer.status} ${answer.code}` : String(answer.status);
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});

const twenty = <T>(make: (i: number) => T) => Array.from({ length: 20 }, (_, i) => make(i));

describe('many at once', () => {
  it('receives exactly 10 of 20 uploads on one link', async () => {
    const { token, id } = await api.createRequest();
    const answers = await Promise.all(
      twenty(async () => {
        const file = fakeSealed(2000);
        const reserved = await api.reserve(token, file);
        return reserved.status === 201 ? api.put(token, file.id, file.data) : reserved;
      }),
    );
    expect(outcomes(answers)).toEqual({ 200: 10, '409 file-limit': 10 });
    expect(await api.rows("SELECT COUNT(*) AS n FROM files WHERE status = 'received'")).toEqual([{ n: 10 }]);
    expect(await api.objectKeys(`${id}/`)).toHaveLength(10);
    await api.expectCounters();
  });

  it('reserves exactly 3 when storage has room for 3', async () => {
    const { token } = await api.createRequest();
    const preset = MAX_TOTAL_BYTES - 3 * 1000;
    await api.db.prepare('UPDATE usage SET total_bytes = ?').bind(preset).run();
    const answers = await Promise.all(twenty(() => api.reserve(token, fakeSealed(1000))));
    expect(outcomes(answers)).toEqual({ 201: 3, '507 storage-full': 17 });
    await api.expectCounters(preset);
    expect((await api.usage())['total_bytes']).toBe(MAX_TOTAL_BYTES);
  });

  it('reserves exactly 5 when 495 were already used today', async () => {
    const links = [await api.createRequest(), await api.createRequest(), await api.createRequest()];
    const today = Math.floor(Date.now() / DAY_MS);
    await api.db.prepare('UPDATE usage SET day = ?, uploads_today = 495').bind(today).run();
    const answers = await Promise.all(twenty((i) => api.reserve(links[i % 3]!.token, fakeSealed())));
    expect(outcomes(answers)).toEqual({ 201: 5, '429 daily-limit': 15 });
    expect((await api.usage())['uploads_today']).toBe(500);
    await api.expectCounters();
  });

  it('lets one of two identical sends win', async () => {
    const { token, id } = await api.createRequest();
    const file = fakeSealed(100_000);
    expect((await api.reserve(token, file)).status).toBe(201);
    const answers = await Promise.all([api.put(token, file.id, file.data), api.put(token, file.id, file.data)]);
    expect(outcomes(answers)).toEqual({ 200: 1, '409 reservation-unavailable': 1 });
    expect(await api.objectKeys(`${id}/`)).toEqual([`${id}/${file.id}`]);
    await api.expectCounters();
  });

  it('lets one of two reservations with the same id win', async () => {
    const links = [await api.createRequest(), await api.createRequest()];
    const file = fakeSealed();
    const answers = await Promise.all(links.map((link) => api.reserve(link.token, file)));
    expect(outcomes(answers)).toEqual({ 201: 1, '409 id-used': 1 });
    expect((await api.usage())['uploads_today']).toBe(1);
    await api.expectCounters();
  });

  it('keeps no object when a request is closed during uploads', async () => {
    const { token, id } = await api.createRequest();
    const files = Array.from({ length: 5 }, () => fakeSealed(200_000));
    for (const file of files) expect((await api.reserve(token, file)).status).toBe(201);
    const uploads = [];
    for (const file of files) uploads.push(await api.startUpload(token, file));
    expect((await api.owner('POST', `/api/owner/requests/${id}/close`)).status).toBe(200);
    const answers = await Promise.all(uploads.map((upload) => upload.finish()));
    expect(outcomes(answers)).toEqual({ '404 link-unavailable': 5 });
    expect(await api.objectKeys(`${id}/`)).toEqual([]);
    expect(await api.rows('SELECT * FROM files')).toEqual([]);
    await api.expectCounters();
  });

  it('keeps no object when a request is deleted during uploads', async () => {
    const { token, id } = await api.createRequest();
    const files = Array.from({ length: 5 }, () => fakeSealed(200_000));
    for (const file of files) expect((await api.reserve(token, file)).status).toBe(201);
    const uploads = [];
    for (const file of files) uploads.push(await api.startUpload(token, file));
    expect((await api.owner('DELETE', `/api/owner/requests/${id}`)).status).toBe(204);
    const answers = await Promise.all(uploads.map((upload) => upload.finish()));
    expect(outcomes(answers)).toEqual({ '404 link-unavailable': 5 });
    expect(await api.objectKeys(`${id}/`)).toEqual([]);
    expect(await api.rows('SELECT * FROM files')).toEqual([]);
    await api.expectCounters();
  });

  it('stays consistent when closing and deleting race with whole uploads', async () => {
    for (const method of ['POST', 'DELETE']) {
      const { token, id } = await api.createRequest();
      const uploads = Array.from({ length: 10 }, async () => {
        const file = fakeSealed(50_000);
        const reserved = await api.reserve(token, file);
        return reserved.status === 201 ? api.put(token, file.id, file.data) : reserved;
      });
      const route = `/api/owner/requests/${id}${method === 'POST' ? '/close' : ''}`;
      const [answers, stopped] = await Promise.all([Promise.all(uploads), api.owner(method, route)]);
      expect(stopped.status).toBe(method === 'POST' ? 200 : 204);
      for (const answer of answers) {
        if (answer.status !== 200) expect([answer.status, answer.code]).toEqual([404, 'link-unavailable']);
      }
      // Only files that were confirmed before the request stopped may remain.
      const received = await api.rows("SELECT id FROM files WHERE request_id = ? AND status = 'received'", id);
      const keys = received.map((row) => `${id}/${row['id']}`).sort();
      expect(await api.objectKeys(`${id}/`)).toEqual(method === 'POST' ? keys : []);
      await api.expectCounters();
    }
  });
});

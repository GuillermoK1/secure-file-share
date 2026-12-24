import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOwnerKey } from '../../src/shared/crypto/owner-key';
import {
  expectError,
  fakeSealed,
  path,
  send,
  startApi,
  type Api,
  type Sealed,
  type TestRequest,
} from './harness';

let api: Api;
let request: TestRequest;
let file: Sealed;

beforeAll(async () => {
  api = await startApi();
  request = await api.createRequest();
  file = await api.uploadFile(request.token);
});
afterAll(() => api.stop());

const ownerRoutes = () => [
  ['GET', '/api/owner/key'],
  ['POST', '/api/owner/key'],
  ['GET', '/api/owner/requests'],
  ['POST', '/api/owner/requests'],
  ['POST', `/api/owner/requests/${request.id}/close`],
  ['DELETE', `/api/owner/requests/${request.id}`],
  ['GET', `/api/owner/files/${file.id}`],
];

const everything = async () =>
  JSON.stringify([
    await api.rows('SELECT * FROM owner_key'),
    await api.rows('SELECT * FROM requests'),
    await api.rows('SELECT * FROM files'),
    await api.rows('SELECT * FROM usage'),
    await api.events(),
    await api.objectKeys(),
  ]);

/** A body that would succeed, so a route that wrongly let a request through would change something. */
async function validBody(method: string, route: string): Promise<string | undefined> {
  if (method !== 'POST') return undefined;
  if (route === '/api/owner/key') return JSON.stringify({ lockedKey: (await createOwnerKey()).lockedKey });
  if (route === '/api/owner/requests') {
    return JSON.stringify({ reference: 'x', documentTypes: ['payslip'], lifetimeDays: 1, tokenHash: 'a'.repeat(64) });
  }
  return undefined;
}

describe('access', () => {
  it('refuses every bad or missing token on every route', async () => {
    const other = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
    const valid = await api.accessToken();
    const [head, body, signature] = valid.split('.') as [string, string, string];
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const hs256 = `${encode({ alg: 'HS256', kid: 'k1' })}.${body}`;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as { exp: number };
    const tokens = [
      undefined,
      'not-a-token',
      await api.accessToken({}, {}, other.privateKey),
      await api.accessToken({ iss: 'https://other.cloudflareaccess.com' }),
      await api.accessToken({ aud: ['other'] }),
      await api.accessToken({ exp: Math.floor(Date.now() / 1000) - 1 }),
      await api.accessToken({ email: 'someone@example.com' }),
      `${encode({ alg: 'none', kid: 'k1' })}.${body}.`,
      `${hs256}.${createHmac('sha256', 'secret').update(hs256).digest('base64url')}`,
      `${head}.${encode({ ...claims, exp: claims.exp + 1 })}.${signature}`,
    ];
    const before = await everything();
    for (const [method, route] of [...ownerRoutes(), ['GET', '/nothing']]) {
      const content = await validBody(method!, route!);
      const answers = await Promise.all(
        tokens.map((token) =>
          send(`${api.origins.owner}${route}`, {
            method: method!,
            headers: { ...api.ownerHeaders(), 'Cf-Access-Jwt-Assertion': token, 'Content-Type': 'application/json' },
            ...(content === undefined ? {} : { body: content }),
          }),
        ),
      );
      for (const answer of answers) expectError(answer, 401, 'sign-in-required');
    }
    expect(await everything()).toBe(before);
    expect((await api.owner('GET', '/api/owner/key')).status).toBe(200);
  });

  it.each(['noDomain', 'noAudience', 'noEmail'] as const)('refuses everything with a missing setting: %s', async (name) => {
    for (const [method, route] of [...ownerRoutes(), ['GET', '/nothing']]) {
      expectError(await api.owner(method!, route!, undefined, api.origins[name]), 401, 'sign-in-required');
    }
  });

  it('answers 404 on an unknown path or method once signed in', async () => {
    for (const [method, route] of [
      ['GET', '/nothing'],
      ['GET', '/api/owner/files/abc'],
      ['PUT', '/api/owner/key'],
      ['GET', `/api/owner/requests/${request.id}`],
      ['POST', `/api/owner/requests/${randomUUID()}/close`],
      ['DELETE', `/api/owner/requests/${randomUUID()}`],
      ['GET', `/api/owner/files/${randomUUID()}`],
    ]) {
      expectError(await api.owner(method!, route!), 404, 'not-found');
    }
  });
});

describe('request forgery', () => {
  it('needs X-Requested-With on every route and the exact Origin on changing ones', async () => {
    const before = await everything();
    for (const [method, route] of ownerRoutes()) {
      const content = await validBody(method!, route!);
      const call = (headers: Record<string, string | undefined>) =>
        send(`${api.origins.owner}${route}`, {
          method: method!,
          headers: { ...api.ownerHeaders(), 'Content-Type': 'application/json', ...headers },
          ...(content === undefined ? {} : { body: content }),
        });
      expectError(await call({ 'X-Requested-With': undefined }), 403, 'request-blocked');
      expectError(await call({ 'X-Requested-With': 'fetch' }), 403, 'request-blocked');
      if (method === 'GET') continue;
      for (const Origin of [undefined, 'https://other.example.workers.dev', api.origins.client, 'null']) {
        expectError(await call({ Origin }), 403, 'request-blocked');
      }
    }
    expect(await everything()).toBe(before);
  });
});

describe('client Worker', () => {
  it('has no owner route, even with a valid sign-in', async () => {
    const before = await everything();
    for (const [, route] of ownerRoutes()) {
      for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
        const answer = await send(`${api.origins.client}${route}`, {
          method,
          headers: { ...api.ownerHeaders(api.origins.client), ...api.bearer(request.token) },
        });
        expectError(answer, 404, 'not-found');
      }
    }
    expect(await everything()).toBe(before);
  });

  it('cannot list, download or delete', async () => {
    const before = await everything();
    for (const [method, route] of [
      ['GET', '/api/u/files'],
      ['DELETE', '/api/u/files'],
      ['GET', `/api/u/files/${file.id}`],
      ['DELETE', `/api/u/files/${file.id}`],
      ['POST', `/api/u/files/${file.id}`],
      ['DELETE', '/api/u/request'],
      ['GET', `/api/u/request/${request.id}`],
      ['GET', `/${request.id}/${file.id}`],
    ]) {
      const answer = await send(`${api.origins.client}${route}`, { method: method!, headers: api.bearer(request.token) });
      expectError(answer, 404, 'not-found');
    }
    expect(await everything()).toBe(before);
  });

  it('is built without owner routes or the encryption library', () => {
    const bundle = readFileSync(path('dist/client-worker/index.js'), 'utf8');
    for (const text of ['/api/owner', '@hpke', 'HpkeError', 'DhkemP256', 'CipherSuite']) {
      expect(bundle.includes(text), text).toBe(false);
    }
    expect(readFileSync(path('dist/owner-worker/index.js'), 'utf8').includes('HpkeError')).toBe(false);
  });

  it.each(['owner-worker', 'client-worker'])('%s imports neither file encryption nor the other Worker', (worker) => {
    const seen = new Set<string>();
    const packages = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
        if (fileName.startsWith('.')) visit(resolve(dirname(file), `${fileName}.ts`));
        else packages.add(fileName);
      }
    };
    const entry = path(`src/${worker}/index.ts`);
    expect(existsSync(entry)).toBe(true);
    visit(entry);
    const files = [...seen].map((name) => name.replaceAll('\\', '/'));
    expect(files.some((name) => name.endsWith('/crypto/file.ts'))).toBe(false);
    const other = worker === 'owner-worker' ? '/client-worker/' : '/owner-worker/';
    expect(files.some((name) => name.includes(other))).toBe(false);
    expect([...packages]).toEqual(['zod']);
  });
});

describe('every answer', () => {
  // `send` checks the headers of every answer. These reach each kind.
  it('has the security headers, also for OPTIONS', async () => {
    const statuses = [
      await api.owner('GET', '/api/owner/requests'),
      await api.owner('GET', `/api/owner/files/${file.id}`),
      await api.owner('POST', `/api/owner/requests/${(await api.createRequest()).id}/close`),
      await api.owner('DELETE', `/api/owner/requests/${(await api.createRequest()).id}`),
      await send(`${api.origins.owner}/api/owner/key`, { method: 'OPTIONS', headers: { Origin: 'null' } }),
      await api.owner('OPTIONS', '/api/owner/key'),
      await api.describeRequest(request.token),
      await api.reserve(request.token, fakeSealed()),
      await send(`${api.origins.client}/api/u/files`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://other.example', 'Access-Control-Request-Method': 'POST' },
      }),
    ].map((answer) => answer.status);
    expect(statuses).toEqual([200, 200, 200, 204, 401, 404, 200, 201, 404]);
  });

  it('answers 503 without details when the database fails', async () => {
    await api.db.prepare('ALTER TABLE owner_key RENAME TO owner_key_away').run();
    const answer = await api.owner('GET', '/api/owner/key');
    await api.db.prepare('ALTER TABLE owner_key_away RENAME TO owner_key').run();
    expectError(answer, 503, 'unavailable');
    expect(answer.body.includes('owner_key')).toBe(false);
  });
});

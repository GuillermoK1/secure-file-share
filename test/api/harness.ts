// Runs the bundles Wrangler built on workerd, reached over real HTTP.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare, Response as MiniflareResponse } from 'miniflare';
import { expect } from 'vitest';
import { encryptFile } from '../../src/shared/crypto/file';
import { createLinkToken, hashLinkToken } from '../../src/shared/crypto/link-token';

export const TEAM_DOMAIN = 'test-team.cloudflareaccess.com';
export const AUDIENCE = 'test-audience';
export const OWNER_EMAIL = 'owner@example.com';
const CERTS_URL = `https://${TEAM_DOMAIN}/cdn-cgi/access/certs`;
const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

export const path = (relative: string) => fileURLToPath(new URL(`../../${relative}`, import.meta.url));

/** The D1 `exec` method takes one statement per line, so the real file is split here. */
function migrationStatements(): string[] {
  const sql = readFileSync(path('migrations/0001_init.sql'), 'utf8').replace(/--.*$/gm, '');
  const statements: string[] = [];
  let current = '';
  for (const part of sql.split(/;[ \t\r]*$/m)) {
    current += current ? `;${part}` : part;
    if (/^\s*CREATE TRIGGER/.test(current) && !/\bEND\s*$/.test(current)) continue;
    if (current.trim()) statements.push(current);
    current = '';
  }
  return statements;
}

export interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** The JSON body, or null. */
  json: any;
  code: string | undefined;
}

export interface SendOptions {
  method?: string;
  headers?: Record<string, string | undefined>;
  body?: Uint8Array | string;
  /** Sends the body without a Content-Length. */
  chunked?: boolean;
}

export function expectSecurityHeaders(headers: IncomingHttpHeaders): void {
  expect(headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'");
  expect(headers['strict-transport-security']).toBe('max-age=31536000');
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['cache-control']).toBe('no-store');
  expect(headers['cross-origin-resource-policy']).toBe('same-origin');
  expect(Object.keys(headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
}

function open(url: string, options: SendOptions): { outgoing: ClientRequest; answer: Promise<Answer> } {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value !== undefined) headers[name] = value;
  }
  const method = options.method ?? 'GET';
  if (options.chunked) headers['Transfer-Encoding'] = 'chunked';
  else if (options.body !== undefined) headers['Content-Length'] ??= String(Buffer.byteLength(options.body));
  else if (method === 'POST' || method === 'PUT') headers['Content-Length'] ??= '0';

  let outgoing!: ClientRequest;
  const answer = new Promise<Answer>((resolve, reject) => {
    outgoing = httpRequest(url, { method, headers, agent: false }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('error', reject);
      incoming.on('end', () => {
        const body = Buffer.concat(chunks);
        let json: any = null;
        if (incoming.headers['content-type'] === 'application/json') json = JSON.parse(body.toString('utf8'));
        try {
          // Checked for every answer of every test.
          expectSecurityHeaders(incoming.headers);
        } catch (error) {
          reject(error as Error);
        }
        resolve({ status: incoming.statusCode!, headers: incoming.headers, body, json, code: json?.error });
      });
    });
    outgoing.on('error', reject);
  });
  return { outgoing, answer };
}

export function send(url: string, options: SendOptions = {}): Promise<Answer> {
  const { outgoing, answer } = open(url, options);
  outgoing.end(options.body);
  return answer;
}

export function expectError(answer: Answer, status: number, code: string): void {
  expect([answer.status, answer.code]).toEqual([status, code]);
  expect(Object.keys(answer.json)).toEqual(['error', 'message']);
}

export async function until(condition: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('The condition never became true');
}

export interface Sealed {
  id: string;
  size: number;
  sha256: string;
  enc: string;
  sealedInfo: string;
  data: Uint8Array<ArrayBuffer>;
}

export interface TestRequest {
  id: string;
  token: string;
  expiresAt: number;
  deleteAt: number;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

/** Random bytes dressed as a sealed file, for tests where real encryption doesn't matter. */
export function fakeSealed(size = 64): Sealed {
  const data = new Uint8Array(size);
  crypto.getRandomValues(data.subarray(0, Math.min(size, 65_536)));
  const enc = new Uint8Array(65);
  crypto.getRandomValues(enc);
  enc[0] = 4;
  return {
    id: randomUUID(),
    size,
    sha256: createHash('sha256').update(data).digest('hex'),
    enc: b64(enc),
    sealedInfo: b64(crypto.getRandomValues(new Uint8Array(40))),
    data,
  };
}

export async function realSealed(input: {
  publicKey: CryptoKey;
  requestId: string;
  name: string;
  type: string;
  data: Uint8Array<ArrayBuffer>;
}): Promise<Sealed> {
  const id = randomUUID();
  const sealed = await encryptFile({ ...input, fileId: id });
  return {
    id,
    size: sealed.sealedData.length,
    sha256: sealed.sha256,
    enc: b64(sealed.enc),
    sealedInfo: b64(sealed.sealedInfo),
    data: sealed.sealedData,
  };
}

/** The assets settings of a real Wrangler config, so that a wrong one fails a test. */
function assetsOf(bundle: 'owner-worker' | 'client-worker') {
  const folder = path(`src/${bundle}/`);
  // The config files only have comments on lines of their own.
  const text = readFileSync(`${folder}wrangler.jsonc`, 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const { assets } = JSON.parse(text) as { assets: { directory: string; run_worker_first: string[] } };
  return {
    directory: resolve(folder, assets.directory),
    run_worker_first: assets.run_worker_first,
    routerConfig: { has_user_worker: true },
    assetConfig: { html_handling: 'auto-trailing-slash', not_found_handling: 'none' },
  };
}

/** With `pages`, the two Workers also serve their built pages. */
export async function startApi({ pages = false } = {}) {
  const signingKey = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', signingKey.publicKey)), kid: 'k1' };
  const blocked: string[] = [];
  const outboundService = (request: { url: string }) => {
    if (request.url === CERTS_URL) return new MiniflareResponse(JSON.stringify({ keys: [jwk] }));
    blocked.push(request.url);
    return new MiniflareResponse(null, { status: 599 });
  };

  const settings = { TEAM_DOMAIN, ACCESS_AUD: AUDIENCE, OWNER_EMAIL };
  const worker = (name: string, bundle: 'owner-worker' | 'client-worker', extra: object = {}) => ({
    name,
    modules: true,
    script: readFileSync(path(`dist/${bundle}/index.js`), 'utf8'),
    compatibilityDate: '2026-12-01',
    d1Databases: { DB: 'db' },
    r2Buckets: { BUCKET: 'bucket' },
    bindings: bundle === 'owner-worker' ? settings : {},
    outboundService,
    unsafeDirectSockets: [{ port: 0 }],
    ...extra,
  });
  const without = (name: keyof typeof settings) =>
    Object.fromEntries(Object.entries(settings).filter(([key]) => key !== name));
  /** The same owner Worker and database, with one of the faulty buckets below. */
  const faulty = (name: string, entrypoint: string) =>
    worker(name, 'owner-worker', { r2Buckets: {}, serviceBindings: { BUCKET: { name: 'faulty', entrypoint } } });
  /** Everything the Workers write to the console. */
  const logs: string[] = [];

  const mf = new Miniflare(
    convertV4MiniflareOptions({
      handleStructuredLogs: ({ message }) => logs.push(message),
      workers: [
        worker('owner', 'owner-worker', pages ? { assets: assetsOf('owner-worker') } : {}),
        worker('client', 'client-worker', pages ? { assets: assetsOf('client-worker') } : {}),
        worker('no-domain', 'owner-worker', { bindings: without('TEAM_DOMAIN') }),
        worker('no-audience', 'owner-worker', { bindings: without('ACCESS_AUD') }),
        worker('no-email', 'owner-worker', { bindings: without('OWNER_EMAIL') }),
        // Every call fails.
        faulty('broken-bucket', 'FaultyBucket'),
        // Listing fails for each prefix marked in the real bucket with "test-fail/<prefix>".
        faulty('list-fails', 'ListFails'),
        faulty('delete-fails', 'DeleteFails'),
        {
          name: 'faulty',
          modules: true,
          compatibilityDate: '2026-12-01',
          r2Buckets: { REAL: 'bucket' },
          script: `import { WorkerEntrypoint } from 'cloudflare:workers';
            export class FaultyBucket extends WorkerEntrypoint {
              list() { throw new Error('forced'); }
              delete() { throw new Error('forced'); }
            }
            // Only the fields the Workers use, because R2 objects can't be passed between Workers.
            const list = async (bucket, options) => {
              const { objects, truncated, cursor } = await bucket.list(options);
              return { objects: objects.map(({ key }) => ({ key })), truncated, cursor };
            };
            export class ListFails extends WorkerEntrypoint {
              async list(options) {
                if (await this.env.REAL.head('test-fail/' + options.prefix)) throw new Error('forced');
                return list(this.env.REAL, options);
              }
              delete(keys) { return this.env.REAL.delete(keys); }
            }
            export class DeleteFails extends WorkerEntrypoint {
              list(options) { return list(this.env.REAL, options); }
              delete() { throw new Error('forced'); }
            }
            export default { fetch: () => new Response(null) };`,
        },
      ],
    }),
  );
  await mf.ready;
  const origin = async (name: string) => (await mf.unsafeGetDirectURL(name)).origin;
  const origins = {
    owner: await origin('owner'),
    client: await origin('client'),
    noDomain: await origin('no-domain'),
    noAudience: await origin('no-audience'),
    noEmail: await origin('no-email'),
    brokenBucket: await origin('broken-bucket'),
  };
  const db = await mf.getD1Database('DB', 'owner');
  const bucket = await mf.getR2Bucket('BUCKET', 'owner');
  for (const statement of migrationStatements()) await db.prepare(statement).run();

  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  async function accessToken(claims: object = {}, header: object = {}, key = signingKey.privateKey) {
    const seconds = Math.floor(Date.now() / 1000);
    const head = encode({ alg: 'RS256', kid: 'k1', ...header });
    const body = encode({
      iss: `https://${TEAM_DOMAIN}`,
      aud: [AUDIENCE],
      exp: seconds + 600,
      nbf: seconds - 10,
      email: OWNER_EMAIL,
      ...claims,
    });
    const signature = await crypto.subtle.sign(RSA.name, key, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64(new Uint8Array(signature))}`;
  }
  const validToken = await accessToken();

  const ownerHeaders = (base = origins.owner) => ({
    'Cf-Access-Jwt-Assertion': validToken,
    'X-Requested-With': 'XMLHttpRequest',
    Origin: base,
  });

  /** A request as the owner page would send it. */
  function owner(method: string, route: string, body?: unknown, base = origins.owner): Promise<Answer> {
    return send(`${base}${route}`, {
      method,
      headers: { ...ownerHeaders(base), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const describeRequest = (token: string) =>
    send(`${origins.client}/api/u/request`, { headers: bearer(token) });

  const reserve = (token: string, { data: _, ...file }: Sealed, extra: object = {}) =>
    send(`${origins.client}/api/u/files`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...file, ...extra }),
    });

  const put = (token: string, id: string, data: Uint8Array) =>
    send(`${origins.client}/api/u/files/${id}`, { method: 'PUT', headers: bearer(token), body: data });

  /** Sends half of a file and waits until the Worker has started on it. */
  async function startUpload(token: string, file: Sealed) {
    const half = Math.floor(file.data.length / 2);
    const { outgoing, answer } = open(`${origins.client}/api/u/files/${file.id}`, {
      method: 'PUT',
      headers: { ...bearer(token), 'Content-Length': String(file.data.length) },
    });
    outgoing.write(file.data.subarray(0, half));
    await until(async () => (await fileStatus(file.id)) === 'uploading');
    return {
      finish() {
        outgoing.end(file.data.subarray(half));
        return answer;
      },
    };
  }

  async function createRequest(extra: object = {}): Promise<TestRequest> {
    const token = createLinkToken();
    const answer = await owner('POST', '/api/owner/requests', {
      reference: '2026-014',
      documentTypes: ['payslip'],
      lifetimeDays: 7,
      tokenHash: await hashLinkToken(token),
      ...extra,
    });
    expect(answer.status).toBe(201);
    return { token, ...answer.json };
  }

  async function uploadFile(token: string, file = fakeSealed()): Promise<Sealed> {
    expect((await reserve(token, file)).status).toBe(201);
    expect((await put(token, file.id, file.data)).status).toBe(200);
    return file;
  }

  async function rows<T = Record<string, any>>(sql: string, ...values: unknown[]): Promise<T[]> {
    return (await db.prepare(sql).bind(...values).all()).results as T[];
  }

  const fileStatus = async (id: string) => (await rows('SELECT status FROM files WHERE id = ?', id))[0]?.['status'];
  const usage = async () => (await rows('SELECT total_bytes, day, uploads_today FROM usage'))[0]!;
  const events = () => rows('SELECT at, request_id, file_id, type, actor FROM events ORDER BY rowid');
  const objectKeys = async (prefix = '') => (await bucket.list({ prefix })).objects.map((o) => o.key).sort();

  /** The counters must equal the sums of the rows. `preset` is space a test added by hand. */
  async function expectCounters(preset = 0): Promise<void> {
    const wrong = await rows(
      `SELECT r.id FROM requests r
       WHERE r.file_count <> (SELECT COUNT(*) FROM files f WHERE f.request_id = r.id)
          OR r.total_bytes <> (SELECT COALESCE(SUM(size), 0) FROM files f WHERE f.request_id = r.id)`,
    );
    expect(wrong).toEqual([]);
    const sum = (await rows('SELECT COALESCE(SUM(size), 0) AS bytes FROM files'))[0]!;
    expect((await usage())['total_bytes']).toBe(sum['bytes'] + preset);
  }

  /** Starts the real scheduled handler of a built owner Worker. */
  async function runJob(time: number, name = 'owner'): Promise<string> {
    const target = await mf.getWorker(name);
    const { outcome } = await target.scheduled({ scheduledTime: new Date(time), cron: '7,17,27,37,47,57 * * * *' });
    return outcome;
  }

  return {
    mf,
    logs,
    runJob,
    db,
    bucket,
    origins,
    blocked,
    accessToken,
    ownerHeaders,
    owner,
    bearer,
    describeRequest,
    reserve,
    put,
    startUpload,
    createRequest,
    uploadFile,
    rows,
    fileStatus,
    usage,
    events,
    objectKeys,
    expectCounters,
    async stop() {
      await mf.dispose();
      expect(blocked).toEqual([]);
    },
  };
}

export type Api = Awaited<ReturnType<typeof startApi>>;

// What the two Workers answer for the built pages.
import { readdirSync } from 'node:fs';
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSecurityHeaders, path, send, startApi, type Api } from '../api/harness';

const HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

/** The demo page has a second policy, which the browser enforces as well. */
const DEMO_HEADERS = { ...HEADERS, 'content-security-policy': `${HEADERS['content-security-policy']}, connect-src 'none'` };

let api: Api;
beforeAll(async () => {
  api = await startApi({ pages: true });
});
afterAll(() => api?.stop());

const built = (site: 'owner' | 'client') =>
  readdirSync(path(`dist/pages/${site}`), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== '_headers')
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').split(`dist/pages/${site}/`)[1]!);

/** A static file is fetched without the API header check of `send`. */
const get = (base: string, route: string) => fetch(`${base}${route}`, { redirect: 'manual' });

describe.each(['owner', 'client'] as const)('the %s Worker', (site) => {
  it('sends the exact headers with every built file', async () => {
    const files = built(site);
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      const route = file === 'index.html' ? '/' : file.endsWith('.html') ? `/${file.slice(0, -5)}` : `/${file}`;
      const answer = await get(api.origins[site], route);
      expect([route, answer.status]).toEqual([route, 200]);
      const headers = Object.fromEntries(answer.headers);
      expect(headers).toMatchObject(route === '/demo' ? DEMO_HEADERS : HEADERS);
      expect(Object.keys(headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
      await answer.arrayBuffer();
    }
  });

  it('refuses any path without a file, including the header file', async () => {
    const other = site === 'owner' ? '/u' : '/';
    for (const route of ['/_headers', '/missing', other]) {
      // The owner Worker asks for a sign-in before anything else.
      const answer = await send(`${api.origins[site]}${route}`);
      expect([route, answer.status]).toEqual([route, site === 'owner' ? 401 : 404]);
      expectSecurityHeaders(answer.headers);
    }
  });

  it('still answers the API from the Worker', async () => {
    const answer = await send(`${api.origins[site]}/api/nothing`);
    expect(answer.code).toBe(site === 'owner' ? 'sign-in-required' : 'not-found');
  });
});

it('serves the privacy notice at /privacy with the exact headers', async () => {
  const answer = await get(api.origins.client, '/privacy');
  expect(answer.status).toBe(200);
  expect(Object.fromEntries(answer.headers)).toMatchObject(HEADERS);
  expect(await answer.text()).toContain('<title>Privacy notice</title>');
});

it('serves the demo at /demo with the second policy, also with a query', async () => {
  for (const route of ['/demo', '/demo?x=1']) {
    const answer = await get(api.origins.client, route);
    expect([route, answer.status]).toEqual([route, 200]);
    expect(Object.fromEntries(answer.headers)).toMatchObject(DEMO_HEADERS);
    expect(await answer.text()).toContain('<title>Secure file requests: demo</title>');
  }
});

/** Sent exactly as written: fetch would tidy up some of these. */
const raw = (route: string) =>
  new Promise<{ status: number; location: string | undefined; policy: unknown }>((resolve, reject) => {
    const { hostname, port } = new URL(api.origins.client);
    request({ hostname, port, path: route, agent: false }, (answer) => {
      answer.resume();
      const { location, 'content-security-policy': policy } = answer.headers;
      resolve({ status: answer.statusCode!, location, policy });
    })
      .on('error', reject)
      .end();
  });

// These are the same address as /demo: a browser never sends them, and the server reads them as /demo.
it.each(['/./demo', '/x/../demo', '/%2e/demo'])('keeps the policy at %s', async (route) => {
  const answer = await raw(route);
  expect(answer).toMatchObject({ status: 200, policy: DEMO_HEADERS['content-security-policy'] });
});

it.each([
  '/demo.html',
  '/demo/',
  '/demo/index',
  '/demo/index.html',
  '/%64emo',
  '/d%65mo',
  '/%64emo.html',
  '/demo%2Ehtml',
  '/demo%2F',
  '/Demo',
  '/DEMO',
  '//demo',
  '/demo//',
  '/\\demo',
  '/demo;x',
])('never serves the demo without its policy at %s', async (route) => {
  const { status, location } = await raw(route);
  if (status === 404) return;
  expect([301, 302, 307, 308]).toContain(status);
  expect(new URL(location!, api.origins.client).pathname).toBe('/demo');
});

// What the two Workers answer for the built pages.
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSecurityHeaders, path, send, startApi, type Api } from '../api/harness';

const HEADERS = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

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
      expect(headers).toMatchObject(HEADERS);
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

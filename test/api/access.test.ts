// The Access check on its own, with a controlled clock and key address.
import { beforeAll, expect, test } from 'vitest';
import { createVerifier, type AccessConfig } from '../../src/owner-worker/access';

const DOMAIN = 'team.cloudflareaccess.com';
const CONFIG = { TEAM_DOMAIN: DOMAIN, ACCESS_AUD: 'test-audience', OWNER_EMAIL: 'owner@example.com' };
const START = 1_800_000_000_000;
const SECONDS = START / 1000;
const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
};

let keys: CryptoKeyPair;
let jwk: object;

beforeAll(async () => {
  keys = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
});

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function sign(claims: object = {}, header: object = {}) {
  const head = encode({ alg: 'RS256', kid: 'k1', ...header });
  const body = encode({
    iss: `https://${DOMAIN}`,
    aud: ['test-audience'],
    exp: SECONDS + 600,
    nbf: SECONDS - 10,
    email: 'owner@example.com',
    ...claims,
  });
  const signature = await crypto.subtle.sign(RSA.name, keys.privateKey, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${Buffer.from(signature).toString('base64url')}`;
}

function setup(respond = (): { ok: boolean; json(): Promise<unknown> } => ({ ok: true, json: async () => ({ keys: [jwk] }) })) {
  const state = { time: START, urls: [] as string[] };
  const verify = createVerifier({
    fetch: async (url) => {
      state.urls.push(url);
      return respond();
    },
    now: () => state.time,
  });
  const check = (token: string | undefined, config: AccessConfig = CONFIG) => {
    const headers: Record<string, string> = token === undefined ? {} : { 'Cf-Access-Jwt-Assertion': token };
    return verify(new Request('https://owner.test/api/owner/check', { headers }), config);
  };
  return { state, check };
}

test('accepts a valid token and reads the right key address', async () => {
  const { state, check } = setup();
  expect(await check(await sign())).toBe(true);
  expect(state.urls).toEqual([`https://${DOMAIN}/cdn-cgi/access/certs`]);
});

test('accepts a missing nbf, a string aud and an email in other case', async () => {
  const { check } = setup();
  const token = await sign({ nbf: undefined, aud: 'test-audience', email: 'Owner@Example.com' });
  expect(await check(token)).toBe(true);
});

test('refuses no token', async () => {
  expect(await setup().check(undefined)).toBe(false);
});

test('refuses a tampered signature', async () => {
  const token = await sign();
  const at = token.lastIndexOf('.') + 1;
  const changed = token.slice(0, at) + (token[at] === 'A' ? 'B' : 'A') + token.slice(at + 1);
  expect(await setup().check(changed)).toBe(false);
});

test.each([
  ['an expired token', { exp: SECONDS - 1 }],
  ['a future nbf', { nbf: SECONDS + 60 }],
  ['a wrong aud', { aud: ['other'] }],
  ['a wrong iss', { iss: 'https://other.cloudflareaccess.com' }],
  ['a wrong email', { email: 'someone@example.com' }],
])('refuses %s', async (_, claims) => {
  expect(await setup().check(await sign(claims))).toBe(false);
});

test('refuses alg none', async () => {
  const [, body] = (await sign()).split('.');
  const head = encode({ alg: 'none', kid: 'k1' });
  const { check } = setup();
  expect(await check(`${head}.${body}.`)).toBe(false);
  expect(await check(await sign({}, { alg: 'none' }))).toBe(false);
});

test('refuses an unknown kid', async () => {
  expect(await setup().check(await sign({}, { kid: 'other' }))).toBe(false);
});

test.each(Object.keys(CONFIG))('refuses an empty or missing %s', async (name) => {
  const { check } = setup();
  const token = await sign();
  expect(await check(token, { ...CONFIG, [name]: '' })).toBe(false);
  expect(await check(token, { ...CONFIG, [name]: undefined } as unknown as AccessConfig)).toBe(false);
});

test('refuses when the key fetch fails', async () => {
  const token = await sign();
  const thrown = setup(() => {
    throw new Error('offline');
  });
  expect(await thrown.check(token)).toBe(false);
  const notOk = setup(() => ({ ok: false, json: async () => ({ keys: [jwk] }) }));
  expect(await notOk.check(token)).toBe(false);
});

test('refuses a malicious TEAM_DOMAIN without fetching', async () => {
  const { state, check } = setup();
  const domains = ['evil.com/x.cloudflareaccess.com', 'a.b.cloudflareaccess.com', `${DOMAIN}.evil.com`, `${DOMAIN}\n`];
  for (const domain of domains) {
    const token = await sign({ iss: `https://${domain}` });
    expect(await check(token, { ...CONFIG, TEAM_DOMAIN: domain })).toBe(false);
  }
  expect(state.urls).toEqual([]);
});

test('keeps keys for up to one hour', async () => {
  const { state, check } = setup();
  const token = await sign({ exp: SECONDS + 7200 });
  expect(await check(token)).toBe(true);
  expect(await check(await sign())).toBe(true);
  expect(state.urls).toHaveLength(1);
  state.time = START + 60 * 60 * 1000;
  expect(await check(token)).toBe(true);
  expect(state.urls).toHaveLength(2);
});

test('refetches for unknown kids at most once a minute', async () => {
  const { state, check } = setup();
  expect(await check(await sign())).toBe(true);
  const unknown = await sign({}, { kid: 'other' });
  for (let i = 0; i < 5; i++) expect(await check(unknown)).toBe(false);
  expect(state.urls).toHaveLength(1);
  state.time = START + 60_000;
  for (let i = 0; i < 5; i++) expect(await check(unknown)).toBe(false);
  expect(state.urls).toHaveLength(2);
});

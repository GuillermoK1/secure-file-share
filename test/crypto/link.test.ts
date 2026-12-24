import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildClientLink, parseClientLink } from '../../src/shared/crypto/link';
import { createLinkToken, hashLinkToken } from '../../src/shared/crypto/link-token';
import { expectCode } from './helpers';

const origin = 'https://files.example.com';
let publicKey: CryptoKey;
let token: string;
let key: string;

beforeAll(async () => {
  publicKey = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']))
    .publicKey;
  token = createLinkToken();
  key = Buffer.from(await crypto.subtle.exportKey('raw', publicKey)).toString('base64url');
});

describe('link', () => {
  it('round trip, with or without #', async () => {
    const link = await buildClientLink(origin, token, publicKey);
    expect(link).toBe(`${origin}/u#${token}.${key}`);
    expect([token.length, key.length]).toEqual([43, 87]);
    const hash = new URL(link).hash;
    for (const fragment of [hash, hash.slice(1)]) {
      const parsed = await parseClientLink(fragment);
      expect(parsed.token).toBe(token);
      expect(Buffer.from(await crypto.subtle.exportKey('raw', parsed.publicKey)).toString('base64url')).toBe(key);
    }
  });

  it('makes a new token each time', () => expect(createLinkToken() === token).toBe(false));

  it('hashes the decoded token bytes', async () => {
    const expected = createHash('sha256').update(Buffer.from(token, 'base64url')).digest('hex');
    expect(await hashLinkToken(token)).toBe(expected);
  });

  it('rejects damaged links', async () => {
    const point = Buffer.from(key, 'base64url');
    const offCurve = Buffer.alloc(65, 1);
    offCurve[0] = 4;
    const wrongPrefix = Buffer.from(point);
    wrongPrefix[0] = 2;
    const changedY = Buffer.from(point);
    changedY[64] = changedY[64]! ^ 1;
    const short = Buffer.alloc(31).toString('base64url');
    const long = Buffer.alloc(33).toString('base64url');
    // The last character of 32 bytes in base64url has 2 unused bits.
    const nonCanonical = `${'A'.repeat(42)}B`;
    const bad = [
      '',
      '#',
      token,
      key,
      `.${key}`,
      `${token}.`,
      `${token}.${key}.x`,
      `${key}.${token}`,
      `##${token}.${key}`,
      `${short}.${key}`,
      `${long}.${key}`,
      `${nonCanonical}.${key}`,
      `${token}=.${key}`,
      `${token}.${key}=`,
      `${token}.${key.slice(0, -1)}`,
      `${token}.${key}A`,
      ...[offCurve, wrongPrefix, changedY].map((bytes) => `${token}.${bytes.toString('base64url')}`),
    ];
    for (const fragment of bad) await expectCode(() => parseClientLink(fragment), 'link-invalid');
  });

  it('rejects a bad token when hashing', async () => {
    for (const bad of ['', 'abc', `${token}A`, `${'A'.repeat(42)}B`]) {
      await expectCode(() => hashLinkToken(bad), 'link-invalid');
    }
  });

  it.each(['http://localhost', 'http://localhost:8787'])('allows %s', async (allowed) => {
    expect(await buildClientLink(allowed, token, publicKey)).toBe(`${allowed}/u#${token}.${key}`);
  });

  it.each([
    '',
    'files.example.com',
    `${origin}/`,
    `${origin}/app`,
    `${origin}?a=1`,
    `${origin}:443`,
    'https://user@files.example.com',
    'http://files.example.com',
    'http://127.0.0.1',
    'http://localhost.example.com',
    'ftp://files.example.com',
  ])('rejects origin %s', (bad) => expectCode(() => buildClientLink(bad, token, publicKey), 'input-invalid'));

  it('rejects a bad token or key when building', async () => {
    await expectCode(() => buildClientLink(origin, 'abc', publicKey), 'input-invalid');
    await expectCode(() => buildClientLink(origin, token, null as never), 'input-invalid');
  });

  it.each(['link', 'link-token'])('%s never imports @hpke/core, directly or indirectly', (module) => {
    const seen = new Set<string>();
    const packages: string[] = [];
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
        if (fileName.startsWith('.')) visit(resolve(dirname(file), `${fileName}.ts`));
        else packages.push(fileName);
      }
    };
    visit(fileURLToPath(new URL(`../../src/shared/crypto/${module}.ts`, import.meta.url)));
    expect(seen.size).toBeGreaterThan(1);
    expect(packages).toEqual([]);
  });
});

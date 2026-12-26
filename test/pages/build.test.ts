import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAMPLES } from '../../src/pages/client/demo/samples';
import { fillSampleValues } from '../../scripts/sample-values.mjs';
import { checkClientOrigin, checkPrivacyContact, checkRecipientName } from '../../scripts/build-values.mjs';
import { path } from '../api/harness';

const files = (folder: string) =>
  readdirSync(path(folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, text: readFileSync(`${entry.parentPath}/${entry.name}`, 'utf8') }));

describe('build values', () => {
  it('takes an exact client origin only', () => {
    for (const good of ['https://files.example.com', 'http://localhost:8790', 'https://a.example.com:8443']) {
      expect(checkClientOrigin(good)).toBe(good);
    }
    for (const bad of [
      undefined,
      '',
      'files.example.com',
      'http://files.example.com',
      'http://127.0.0.1:8790',
      'https://files.example.com/',
      'https://files.example.com/u',
      'https://Files.example.com',
      'https://files.example.com:443',
      'ftp://localhost',
    ]) {
      expect(() => checkClientOrigin(bad)).toThrow('CLIENT_ORIGIN');
    }
  });

  it('takes a recipient name of 1 to 80 characters', () => {
    for (const good of ['A', 'Example Accounting', 'é'.repeat(80)]) expect(checkRecipientName(good)).toBe(good);
    for (const bad of [undefined, '', ' ', ' Example', 'Example\n', 'a'.repeat(81)]) {
      expect(() => checkRecipientName(bad)).toThrow('RECIPIENT_NAME');
    }
  });

  it('takes one plain email address as the privacy contact', () => {
    const longest = `${'a'.repeat(242)}@example.com`;
    for (const good of ['privacy@example.com', 'First.Last+data_1-x@mail.example.co.uk', longest]) {
      expect(checkPrivacyContact(good)).toBe(good);
    }
    for (const bad of [
      undefined,
      '',
      'privacy',
      'privacy@example',
      '@example.com',
      'privacy@.com',
      'privacy@example.',
      'a@b@example.com',
      ' privacy@example.com',
      'privacy@example.com\n',
      'privacy@example.com?subject=x',
      'privacy@example.com,other@example.com',
      'Privacy <privacy@example.com>',
      'mailto:privacy@example.com',
      'priv%40cy@example.com',
      'privacidad-ñ@example.com',
      `a${longest}`,
    ]) {
      expect(() => checkPrivacyContact(bad)).toThrow('PRIVACY_CONTACT');
    }
  });

  it.each([
    ['owner', 'CLIENT_ORIGIN', undefined],
    ['owner', 'CLIENT_ORIGIN', 'http://files.example.com'],
    ['client', 'RECIPIENT_NAME', undefined],
    ['client', 'RECIPIENT_NAME', 'a'.repeat(81)],
    ['client', 'PRIVACY_CONTACT', undefined],
    ['client', 'PRIVACY_CONTACT', 'not-an-address'],
  ])('stops the %s build when %s is %j', (page, variable, value) => {
    const env: NodeJS.ProcessEnv = fillSampleValues({ ...process.env });
    if (value === undefined) delete env[variable];
    else env[variable] = value;
    const run = spawnSync(process.execPath, [path('scripts/build-pages.mjs'), page], { env, encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(variable);
  });

  it('serves each Worker on its own domain only', () => {
    for (const [site, host] of [
      ['owner', 'owner.gkdevservices.com'],
      ['client', 'files.gkdevservices.com'],
    ]) {
      // The config files only have comments on lines of their own.
      const text = readFileSync(path(`src/${site}-worker/wrangler.jsonc`), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      const { routes, workers_dev, preview_urls } = JSON.parse(text) as Record<string, unknown>;
      expect({ routes, workers_dev, preview_urls }).toEqual({
        routes: [{ pattern: host, custom_domain: true }],
        workers_dev: false,
        preview_urls: false,
      });
    }
    expect(
      files('src')
        .filter(({ text }) => /[\w-]+\.workers\.dev/.test(text))
        .map(({ name }) => name),
    ).toEqual([]);
  });

  it('builds each page as part of its deployment', () => {
    for (const site of ['owner', 'client']) {
      expect(readFileSync(path(`src/${site}-worker/wrangler.jsonc`), 'utf8')).toContain(`pages:${site}`);
    }
  });
});

describe('the built pages', () => {
  it('has no owner route or owner page in the client build', () => {
    const client = files('dist/pages/client');
    for (const { text } of client) {
      expect(text).not.toContain('/api/owner');
      expect(text).not.toContain('Recovery code');
    }
    // The control: the same search does find them in the owner build.
    expect(files('dist/pages/owner').some(({ text }) => text.includes('/api/owner'))).toBe(true);
  });

  it('has the privacy notice in the client build and not in the owner build', () => {
    const holds = (site: string, what: string) => files(`dist/pages/${site}`).some(({ text }) => text.includes(what));
    for (const what of ['Who is responsible', 'How long it is kept']) {
      expect([what, holds('client', what), holds('owner', what)]).toEqual([what, true, false]);
    }
  });

  it('has no source maps and no inline code', () => {
    for (const site of ['owner', 'client']) {
      const built = files(`dist/pages/${site}`);
      expect(built.filter(({ name }) => name.endsWith('.map'))).toEqual([]);
      for (const { name, text } of built) {
        expect(text).not.toContain('sourceMappingURL');
        if (name.endsWith('.html')) expect(text).not.toMatch(/<style|style=|\son\w+=|<script(?![^>]*\ssrc=)/);
      }
    }
  });
});

describe('the demo', () => {
  const source = [
    ...files('src/pages/client/demo'),
    ...['demo.ts', 'demo.html'].map((name) => ({ name, text: readFileSync(path(`src/pages/client/${name}`), 'utf8') })),
  ];

  it('has no way to send anything, and nothing to click through or type into', () => {
    const forbidden = [
      /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/,
      /(from|import)\s*\(?\s*'[^']*\/(http|api)'/,
      /<(a|form|input)\b/,
      /RECIPIENT_NAME|PRIVACY_CONTACT|CLIENT_ORIGIN/,
    ];
    expect(source.length).toBeGreaterThanOrEqual(7);
    const found = source.flatMap(({ name, text }) =>
      forbidden.filter((rule) => rule.test(text)).map((rule) => `${name}: ${rule}`),
    );
    expect(found).toEqual([]);
  });

  it('has three small ASCII samples that say they are made up', () => {
    expect(SAMPLES.map((sample) => sample.name)).toEqual([
      'sample-payslip.txt',
      'sample-proof-of-address.txt',
      'sample-invoice.csv',
    ]);
    for (const { name, text } of SAMPLES) {
      expect([name, /^[\n\x20-\x7e]+$/.test(text), Buffer.byteLength(text) < 300]).toEqual([name, true, true]);
      expect(text.split('\n')[0]).toBe('SAMPLE - MADE-UP DATA');
    }
  });

  it('uses the real encryption functions, with no copy of them', () => {
    const all = source.map(({ text }) => text).join('\n');
    for (const name of [
      'createOwnerKey',
      'unlockOwnerKey',
      'createLinkToken',
      'hashLinkToken',
      'buildClientLink',
      'encryptFile',
      'openFile',
      'encodeBase64url',
    ]) {
      expect(all).toMatch(new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '../../../shared/crypto/`));
    }
    expect(all).not.toMatch(/subtle\.|@hpke\/core'/);
  });

  it('is linked from no other page', () => {
    const others = files('src/pages').filter(
      ({ name }) => /\.(vue|ts|html)$/.test(name) && !source.some((file) => file.name === name),
    );
    expect(others.filter(({ text }) => /['"`]\/demo\b/.test(text)).map(({ name }) => name)).toEqual([]);
  });

  it('is not in the owner build', () => {
    const holds = (site: string, what: string) => files(`dist/pages/${site}`).some(({ text }) => text.includes(what));
    for (const what of ['Secure file requests: demo', 'Create a sample link', 'SAMPLE - MADE-UP DATA']) {
      expect([what, holds('client', what), holds('owner', what)]).toEqual([what, true, false]);
    }
  });
});

describe('the page code', () => {
  it('follows the rules', () => {
    const forbidden = [
      /v-html/,
      /:style|v-bind:style|\sstyle=/,
      /<style/,
      /localStorage|sessionStorage|indexedDB|document\.cookie/,
      /console\./,
      /innerHTML|insertAdjacentHTML|\beval\(|new Function/,
      /history\.(push|replace)State|location\.(hash|href|search)\s*=[^=]/,
      /from '(zod|[^']*(schemas|shared\/http|-worker)[^']*)'/,
    ];
    const source = files('src/pages').filter(({ name }) => /\.(ts|vue|html)$/.test(name));
    expect(source.length).toBeGreaterThan(10);
    const found = source.flatMap(({ name, text }) =>
      forbidden
        // The pages have their own http.ts, which is not the Workers' one.
        .filter((rule) => rule.test(text.replaceAll("'../shared/http'", "''")))
        .map((rule) => `${name}: ${rule}`),
    );
    expect(found).toEqual([]);
  });
});

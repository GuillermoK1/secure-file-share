// The whole flow in each browser, with the checks on the security policy and on what leaves the pages.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_FILE_BYTES } from '../../src/shared/limits';
import * as ui from './support';

const CODE_SHAPE = /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}-[0-9A-Z]{6}$/;
const BIG = 'sample-large-scan.pdf';
const SMALL = 'sample-payslip-marker.txt';
const MARKER = 'made-up sample contents "quoted" & <marked> 7c1f';

/** The private key, opened by hand as encryption-format.md describes, to know what must never be sent. */
async function privateKeyOf(code: string, locked: Record<string, string>): Promise<Record<string, string>> {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let bits = 0n;
  for (const char of code.replaceAll('-', '')) bits = (bits << 5n) | BigInt(alphabet.indexOf(char));
  const bytes = Buffer.from((bits >> 2n).toString(16).padStart(32, '0'), 'hex');
  const label = new TextEncoder().encode('secure-file-share owner key v1');
  const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'base64url'));
  const material = await crypto.subtle.importKey('raw', new Uint8Array(bytes), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: bytesOf(locked['salt']!), info: label },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytesOf(locked['nonce']!), additionalData: label },
    key,
    bytesOf(locked['ciphertext']!),
  );
  return { ...JSON.parse(new TextDecoder().decode(plain)), codeBytes: bytes.toString('hex') };
}

/** Every spelling in which a secret could plausibly leave. */
function spellings(secret: string | Buffer): Buffer[] {
  const bytes = Buffer.from(secret);
  const texts = [bytes.toString('base64').replace(/=+$/, ''), bytes.toString('base64url'), bytes.toString('hex')];
  if (typeof secret === 'string') texts.push(JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret));
  return [bytes, ...texts.map((text) => Buffer.from(text))];
}

/** Where a recorded request holds a secret. */
function places(request: ui.Recorded, secret: string | Buffer): string[] {
  const wanted = spellings(secret);
  const holds = (text: Buffer) => wanted.some((spelling) => text.includes(spelling));
  return [
    ...(holds(Buffer.from(request.url)) ? ['address'] : []),
    ...request.headers.filter(([, value]) => holds(Buffer.from(value))).map(([name]) => name),
    ...(holds(request.body) ? ['body'] : []),
  ];
}

describe.each<ui.Engine>(['chrome', 'firefox'])('the whole flow in %s', (engine) => {
  let site: ui.Site;
  let session: ui.Session;
  let owner: ui.Watched;
  let client: ui.Watched;
  let code = '';
  let link = '';
  const big = Buffer.alloc(MAX_FILE_BYTES);
  for (let at = 0; at < big.length; at += 65_536) crypto.getRandomValues(big.subarray(at, at + 65_536));
  const small = Buffer.from(MARKER);

  beforeAll(async () => {
    site = await ui.startSite({ clientPort: Number(new URL(ui.CLIENT_ORIGIN).port) });
    session = await ui.startBrowser(engine);
  }, 60_000);
  afterAll(async () => {
    await session?.stop();
    await site?.stop();
  });

  it('sets up and unlocks', async () => {
    owner = await ui.openPage(session, site.owner.origin);
    const { page } = owner;
    await ui.click(page, 'Create my recovery code');
    code = await ui.shownText(page, 'Your recovery code');
    expect(code).toMatch(CODE_SHAPE);
    await ui.click(page, 'I have saved it');
    await ui.see(page, 'Type your recovery code');
    expect(await ui.textOf(page)).not.toContain(code);
    await ui.click(page, 'Show the code again');
    expect(await ui.shownText(page, 'Your recovery code')).toBe(code);
    await ui.click(page, 'I have saved it');
    expect(await site.api.rows('SELECT * FROM owner_key')).toEqual([]);
    await ui.fill(page, 'Recovery code', code.toLowerCase());
    await ui.click(page, 'Check the code and save my key');
    await ui.see(page, 'New request');
    expect(await site.api.rows('SELECT version FROM owner_key')).toEqual([{ version: 1 }]);

    // A reload drops the key.
    await page.reload();
    await ui.see(page, 'Unlock');
    expect(await ui.textOf(page)).not.toContain('New request');
    await ui.unlock(page, code);
  });

  it('creates a link and receives files from it, exactly as shown', async () => {
    link = await ui.createLink(owner.page, '2026-014');
    expect(link).toMatch(new RegExp(`^${ui.CLIENT_ORIGIN}/u#[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{87}$`));
    expect(await ui.textOf(owner.page)).not.toContain(link);

    client = await ui.openPage(session, link);
    await ui.see(client.page, `${ui.RECIPIENT_NAME} receives your files, for reference 2026-014.`);
    await ui.chooseFiles(client.page, session.file(BIG, big), session.file(SMALL, small));
    await ui.click(client.page, 'Send 2 files');
    await ui.see(client.page, '2 files arrived. You can close this page.', 60_000);
  }, 90_000);

  it('downloads both files with every byte unchanged', async () => {
    const { page } = owner;
    await ui.click(page, 'Refresh');
    for (const [name, data] of [[BIG, big], [SMALL, small]] as const) {
      await ui.click(page, `Download ${name}`);
      await ui.see(page, 'The server cannot check files for harmful content.');
      await ui.click(page, 'Download file');
      const saved = readFileSync(await ui.downloaded(session, name));
      expect(saved.length).toBe(data.length);
      expect(saved.equals(data)).toBe(true);
    }
  }, 60_000);

  it('breaks no rule of the security policy', () => {
    for (const watched of [owner, client]) {
      expect(watched.violations).toEqual([]);
      expect(watched.errors).toEqual([]);
    }
  });

  it('sends no secret anywhere, and the token only where it belongs', async () => {
    const lockedKey = (await site.api.rows<Record<string, string>>('SELECT salt, nonce, ciphertext FROM owner_key'))[0]!;
    const privateKey = await privateKeyOf(code, lockedKey);
    const token = new URL(link).hash.slice(1).split('.')[0]!;
    const secrets: Record<string, string | Buffer> = {
      code,
      'code without dashes': code.replaceAll('-', ''),
      'lower case code': code.toLowerCase(),
      'code bytes': Buffer.from(privateKey['codeBytes']!, 'hex'),
      'private key': privateKey['d']!,
      'private key bytes': Buffer.from(privateKey['d']!, 'base64url'),
      'large file name': BIG,
      'small file name': SMALL,
      'small file contents': MARKER,
      'large file contents': big.subarray(1000, 1048),
    };

    const sent = site.log;
    const uploads = sent.filter((r) => r.site === 'client' && r.method === 'PUT');
    expect(uploads.map((r) => r.body.length).sort((a, b) => a - b)).toEqual([small.length + 16, big.length + 16]);
    expect(sent.filter((r) => r.method === 'POST' && r.url === '/api/u/files')).toHaveLength(2);

    // Controls: the search does find what is there.
    const reservations = sent.filter((r) => r.url === '/api/u/files');
    const hash = createHash('sha256').update(uploads[0]!.body).digest('hex');
    expect(reservations.some((r) => places(r, hash).includes('body'))).toBe(true);
    expect(places(uploads[0]!, uploads[0]!.body.subarray(0, 32))).toContain('body');
    expect(sent.some((r) => places(r, '2026-014').includes('body'))).toBe(true);

    const found = sent.flatMap((request) =>
      Object.entries(secrets).flatMap(([what, secret]) =>
        places(request, secret).map((place) => `${what} in the ${place} of ${request.method} ${request.url}`),
      ),
    );
    expect(found).toEqual([]);

    const withToken = sent.filter((r) => places(r, token).length > 0);
    expect(withToken.length).toBeGreaterThanOrEqual(5);
    for (const request of withToken) {
      expect([request.site, places(request, token)]).toEqual(['client', ['authorization']]);
    }
    expect(sent.some((r) => r.headers.some(([name]) => name === 'referer'))).toBe(false);
    // The browser itself asked for nothing outside the two sites.
    const elsewhere = [...owner.addresses, ...client.addresses].filter(
      (url) => ![site.owner.origin, ui.CLIENT_ORIGIN, 'blob:', 'data:'].some((start) => url.startsWith(start)),
    );
    expect(elsewhere).toEqual([]);
  });

  it('leaves storage, cookies and the console empty', async () => {
    for (const { page, console } of [owner, client]) {
      expect(
        await page.evaluate(async () => [
          localStorage.length,
          sessionStorage.length,
          (await indexedDB.databases()).length,
          document.cookie,
        ]),
      ).toEqual([0, 0, 0, '']);
      expect(console).toEqual([]);
    }
    expect(await session.browser.cookies()).toEqual([]);
  });

  it('would notice a violation', async () => {
    const control = await ui.openPage(session, site.owner.origin);
    await ui.see(control.page, 'Unlock');
    await control.page.evaluate(() => {
      document.body.setAttribute('style', 'color: red');
      new Image().src = 'https://example.invalid/pixel.png';
    });
    const seen = await ui.eventually(() => control.violations.join('\n'), (all) => all.includes('img-src'));
    expect(seen).toContain('img-src');
    expect(seen).toContain('style-src');
    await control.page.close();
  });
});

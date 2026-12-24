// The demo page: the real encryption on made-up samples, and nothing sent.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLES } from '../../src/pages/client/demo/samples';
import { parseClientLink } from '../../src/shared/crypto/link';
import { hashLinkToken } from '../../src/shared/crypto/link-token';
import { DELETE_AFTER_DAYS, EVENT_KEEP_DAYS, SEAL_OVERHEAD_BYTES } from '../../src/shared/limits';
import * as ui from './support';

const CREATE = 'Create a sample link';
const ENCRYPT = 'Encrypt this file';
const OTHER_KEY = 'Open with a different key';
const CHANGED = 'Open with one byte changed';
const OWNER_KEY = "Open with the owner's key";
const REFUSAL = 'This file could not be opened. It may be damaged, or it was made for a different key or request.';
const REFUSED_KEY = `A new key was made and tried. Refused: ${REFUSAL}`;
const REFUSED_BYTE = `One byte of the encrypted contents was changed. Refused: ${REFUSAL}`;
const EVERY_BYTE = 'Every byte matches the original.';
const STEPS = [
  '1. The owner creates a link',
  '2. The client encrypts a file',
  '3. What the server would store',
  '4. Who can open it',
];
const TYPES: Record<string, string> = {
  'sample-payslip.txt': 'Payslip',
  'sample-proof-of-address.txt': 'Proof of address',
  'sample-invoice.csv': 'Invoice',
};

/** The text of each element, with the line breaks of the source taken out. */
const textsOf = (page: Page, selector: string) =>
  page.$$eval(selector, (all) => all.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));
const headings = (page: Page) => textsOf(page, '.try-it h3');
const liveText = (page: Page) => page.$eval('[aria-live="polite"]', (e) => e.textContent);

async function announced(page: Page, text: string): Promise<void> {
  expect(await ui.eventually(() => liveText(page), (now) => now === text)).toBe(text);
}

async function chooseSample(page: Page, name: string): Promise<void> {
  await (await ui.field(page, 'Sample file')).select(name);
}

async function createLink(page: Page): Promise<string> {
  await ui.click(page, CREATE);
  await announced(page, 'The sample link is ready.');
  return ui.shownText(page, 'Sample link');
}

async function encrypt(page: Page): Promise<void> {
  await ui.click(page, ENCRYPT);
  await announced(page, 'The file is encrypted.');
}

async function storedValues(page: Page) {
  const value = (label: string) => ui.shownText(page, label);
  return {
    reference: await value('Reference'),
    documentType: await value('Document type'),
    size: await value('Size of the encrypted file'),
    tokenHash: await value("Hash of the link's token"),
    fileHash: await value('Hash of the encrypted file'),
    enc: await value('Public value for this file'),
    info: await value('Encrypted name and type'),
    data: await value('Encrypted contents'),
  };
}

/** The lines and the decrypted contents of the one result on screen. */
const resultOf = (page: Page) =>
  page.$$eval('.result', (all) =>
    all.map((e) => ({
      lines: [...e.querySelectorAll('p')].map((p) => p.textContent),
      contents: e.querySelector('pre')?.textContent ?? null,
    })),
  );

async function tryToOpen(page: Page, button: string, line: string): Promise<void> {
  await ui.click(page, button);
  await announced(page, line);
  expect(await resultOf(page)).toEqual([{ lines: [line], contents: null }]);
}

/** Loaded completely, including the icon, which some browsers ask for late. */
async function openDemo(site: ui.Site, session: ui.Session, before?: (page: Page) => Promise<unknown>) {
  const from = site.log.length;
  const watched = await ui.openPage(session);
  await before?.(watched.page);
  await watched.page.goto(`${site.client.origin}/demo`);
  await ui.eventually(() => site.log.slice(from), (log) => log.some((r) => r.url === '/favicon.svg'), 3_000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { ...watched, from };
}

describe.each<ui.Engine>(['chrome', 'firefox'])('the demo page in %s', (engine) => {
  let site: ui.Site;
  let session: ui.Session;

  beforeAll(async () => {
    site = await ui.startSite();
    session = await ui.startBrowser(engine);
  }, 60_000);
  afterAll(async () => {
    await session?.stop();
    await site?.stop();
  });

  it('runs every step with every sample, and sends nothing', async () => {
    const demo = await openDemo(site, session);
    const { page } = demo;
    const loaded = site.log.slice(demo.from);
    expect(loaded.map((r) => r.url)).toContain('/demo');
    for (const request of loaded) {
      expect([request.method, request.url]).toEqual(['GET', expect.stringMatching(/^\/(demo|favicon\.svg|assets\/.+)$/)]);
    }
    const sent = site.log.length;
    const asked = demo.addresses.length;
    expect(await headings(page)).toEqual(STEPS.slice(0, 1));
    expect(await ui.textOf(page)).not.toContain(ui.RECIPIENT_NAME);

    const link = await createLink(page);
    expect(await headings(page)).toEqual(STEPS.slice(0, 2));
    expect(link).toMatch(/^https:\/\/files\.example\.com\/u#[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{87}$/);
    expect(await page.$$eval('.try-it a, .try-it input, .try-it form', (all) => all.length)).toBe(0);
    const { token } = await parseClientLink(new URL(link).hash);
    const tokenHash = await hashLinkToken(token);
    expect(tokenHash).toBe(createHash('sha256').update(Buffer.from(token, 'base64url')).digest('hex'));

    expect(await textsOf(page, 'option')).toEqual(SAMPLES.map((sample) => sample.name));
    for (const sample of SAMPLES) {
      await chooseSample(page, sample.name);
      expect(await headings(page)).toEqual(STEPS.slice(0, 2));
      expect(await ui.shownText(page, 'Contents of the sample file')).toBe(sample.text);
      await encrypt(page);
      expect(await headings(page)).toEqual(STEPS);

      const first = await storedValues(page);
      const data = Buffer.from(first.data, 'base64url');
      const info = Buffer.from(first.info, 'base64url');
      const enc = Buffer.from(first.enc, 'base64url');
      expect([first.reference, first.documentType, first.tokenHash]).toEqual([
        '2026-014',
        TYPES[sample.name],
        tokenHash,
      ]);
      expect(data.length).toBe(Buffer.byteLength(sample.text) + SEAL_OVERHEAD_BYTES);
      expect(first.size).toBe(`${data.length} bytes`);
      expect(first.fileHash).toBe(createHash('sha256').update(data).digest('hex'));
      expect([enc.length, enc[0]]).toEqual([65, 4]);
      // No stored value holds the name or the contents, as they are or decoded.
      const everything = Buffer.concat([Buffer.from(Object.values(first).join('\n')), data, info, enc]);
      for (const secret of [sample.name, ...sample.text.split('\n').filter(Boolean)]) {
        expect(everything.includes(secret)).toBe(false);
      }

      await tryToOpen(page, OTHER_KEY, REFUSED_KEY);
      await tryToOpen(page, CHANGED, REFUSED_BYTE);
      await ui.click(page, OWNER_KEY);
      await announced(page, `Opened: ${sample.name} ${EVERY_BYTE}`);
      expect(await resultOf(page)).toEqual([
        { lines: [`Opened: ${sample.name}`, EVERY_BYTE], contents: sample.text },
      ]);

      // The same sample again gives different values, and clears the result.
      await encrypt(page);
      expect(await resultOf(page)).toEqual([]);
      const second = await storedValues(page);
      for (const key of ['enc', 'info', 'data', 'fileHash'] as const) expect(second[key]).not.toBe(first[key]);
    }

    expect(site.log.slice(sent)).toEqual([]);
    expect(demo.addresses.slice(asked)).toEqual([]);
    expect([demo.violations, demo.errors, demo.console]).toEqual([[], [], []]);
    expect(
      await page.evaluate(async () => [
        localStorage.length,
        sessionStorage.length,
        (await indexedDB.databases()).length,
        document.cookie,
        location.href,
      ]),
    ).toEqual([0, 0, 0, '', `${site.client.origin}/demo`]);
    expect(await session.browser.cookies()).toEqual([]);

    await page.reload();
    await ui.role(page, 'button', CREATE);
    expect(await headings(page)).toEqual(STEPS.slice(0, 1));
    await page.close();
  }, 60_000);

  it('clears what is old', async () => {
    const { page } = await openDemo(site, session);
    const first = await createLink(page);
    await chooseSample(page, SAMPLES[1].name);
    await encrypt(page);
    await tryToOpen(page, CHANGED, REFUSED_BYTE);

    await chooseSample(page, SAMPLES[2].name);
    expect(await headings(page)).toEqual(STEPS.slice(0, 2));
    expect(await ui.shownText(page, 'Sample link')).toBe(first);
    await encrypt(page);
    expect(await resultOf(page)).toEqual([]);
    await tryToOpen(page, CHANGED, REFUSED_BYTE);

    expect(await createLink(page)).not.toBe(first);
    expect(await headings(page)).toEqual(STEPS.slice(0, 2));
    expect(await ui.shownText(page, 'Contents of the sample file')).toBe(SAMPLES[0].text);
    await page.close();
  });

  it('ignores a second press, and drops a slow result for an older sample', async () => {
    const { page } = await openDemo(site, session);
    await page.evaluate(() => {
      const counts = { keys: 0, sealed: 0, delay: 0 };
      Object.assign(window, { counts });
      const subtle = crypto.subtle as any;
      for (const [name, count] of [['generateKey', 'keys'], ['encrypt', 'sealed']] as const) {
        const real = subtle[name].bind(subtle);
        subtle[name] = (...args: unknown[]) => {
          counts[count] += 1;
          return real(...args);
        };
      }
      const digest = subtle.digest.bind(subtle);
      subtle.digest = async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, counts.delay));
        return digest(...args);
      };
    });
    const counts = () => page.evaluate(() => ({ ...(window as any).counts }));
    const pressTwice = async (name: string) =>
      (await ui.role(page, 'button', name)).evaluate((button) => {
        (button as HTMLButtonElement).click();
        (button as HTMLButtonElement).click();
      });

    await pressTwice(CREATE);
    await announced(page, 'The sample link is ready.');
    // One key pair for the owner. Encrypting makes another one for the file, and seals two messages.
    expect((await counts()).keys).toBe(1);
    const before = await counts();
    await pressTwice(ENCRYPT);
    await announced(page, 'The file is encrypted.');
    // The owner key was locked once; the file has two sealed messages.
    expect((await counts()).sealed - before.sealed).toBe(2);

    await page.evaluate(() => ((window as any).counts.delay = 600));
    await ui.click(page, ENCRYPT);
    await chooseSample(page, SAMPLES[1].name);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await headings(page)).toEqual(STEPS.slice(0, 2));
    expect(await liveText(page)).toBe('');
    await page.close();
  });

  it('is blocked by the policy from sending anything, unlike the privacy page', async () => {
    const attempt = (page: Page, how: string) =>
      page.evaluate((how) => {
        const address = `${location.origin}/probe-${how}`;
        try {
          if (how === 'fetch') void fetch(address).catch(() => {});
          if (how === 'xhr') {
            const request = new XMLHttpRequest();
            request.open('GET', address);
            request.send();
          }
          if (how === 'beacon') navigator.sendBeacon(address, 'sample');
          if (how === 'events') {
            const source = new EventSource(address);
            source.onerror = () => source.close();
          }
          if (how === 'socket') new WebSocket(address.replace('http', 'ws'));
        } catch {
          // Some engines throw for a blocked address.
        }
      }, how);
    const ways = ['fetch', 'xhr', 'beacon', 'events', 'socket'];
    const arrived = (how: string) => site.log.filter((r) => r.url === `/probe-${how}`).length;

    const demo = await openDemo(site, session);
    for (const how of ways) {
      demo.violations.length = 0;
      await attempt(demo.page, how);
      const seen = await ui.eventually(() => demo.violations.join('\n'), (all) => all.includes('connect-src'));
      expect([how, seen]).toEqual([how, expect.stringContaining('connect-src')]);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(ways.map(arrived)).toEqual([0, 0, 0, 0, 0]);
    await demo.page.close();

    // The control: the same calls do arrive from a page with the normal policy.
    const control = await ui.openPage(session, `${site.client.origin}/privacy`);
    await ui.see(control.page, 'Your rights');
    for (const how of ways) {
      await attempt(control.page, how);
      const count = await ui.eventually(() => arrived(how), (n) => n > 0);
      expect([how, count > 0]).toEqual([how, true]);
    }
    expect(control.violations).toEqual([]);
    await control.page.close();
  });

  it.each([OTHER_KEY, CHANGED, OWNER_KEY])('drops a slow result of "%s" for an older sample', async (button) => {
    const { page, errors } = await openDemo(site, session);
    await createLink(page);
    await encrypt(page);
    await page.evaluate(() => {
      const subtle = crypto.subtle as any;
      // The first call of each kind is late, so the opening is still running when the sample changes.
      for (const name of ['generateKey', 'decrypt']) {
        const real = subtle[name].bind(subtle);
        let late = true;
        subtle[name] = async (...args: unknown[]) => {
          const wait = late ? 600 : 0;
          late = false;
          await new Promise((resolve) => setTimeout(resolve, wait));
          return real(...args);
        };
      }
    });
    await ui.click(page, button);
    await chooseSample(page, SAMPLES[1].name);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(await liveText(page)).toBe('');
    expect(await resultOf(page)).toEqual([]);
    expect(await headings(page)).toEqual(STEPS.slice(0, 2));
    expect(await ui.textOf(page)).not.toContain('Something went wrong');
    expect(errors).toEqual([]);
    await page.close();
  });

  it('seals every press with the same request id and a new file id', async () => {
    const { page } = await openDemo(site, session);
    await createLink(page);
    await page.evaluate(() => {
      const subtle = crypto.subtle as any;
      const real = subtle.encrypt.bind(subtle);
      const seen: string[] = [];
      Object.assign(window, { seen });
      subtle.encrypt = (algorithm: AesGcmParams, ...rest: unknown[]) => {
        seen.push(new TextDecoder().decode(algorithm.additionalData));
        return real(algorithm, ...rest);
      };
    });
    await encrypt(page);
    await encrypt(page);
    const seen = await page.evaluate(() => (window as any).seen as string[]);
    // Two sealed messages for each press.
    const ids = seen.map((data) => JSON.parse(data) as { requestId: string; fileId: string });
    expect(ids).toHaveLength(4);
    expect(new Set(ids.map((id) => id.requestId)).size).toBe(1);
    expect([ids[0]!.fileId === ids[1]!.fileId, ids[2]!.fileId === ids[3]!.fileId]).toEqual([true, true]);
    expect(ids[0]!.fileId).not.toBe(ids[2]!.fileId);
    await page.close();
  });

  it('shows the decrypted name, cleaned', async () => {
    const { page } = await openDemo(site, session);
    await createLink(page);
    await page.evaluate(() => {
      const real = JSON.stringify;
      JSON.stringify = ((value: any, ...rest: []) =>
        real(value && 'name' in value && 'type' in value ? { ...value, name: '../sample\u202Egpj.txt' } : value, ...rest)) as typeof real;
    });
    await encrypt(page);
    await ui.click(page, OWNER_KEY);
    const line = 'Opened: _samplegpj.txt';
    await ui.see(page, EVERY_BYTE);
    expect(await resultOf(page)).toEqual([{ lines: [line, EVERY_BYTE], contents: SAMPLES[0].text }]);
    await announced(page, `${line} ${EVERY_BYTE}`);
    await page.close();
  });

  /** Encrypts, breaks Web Crypto in one way, presses a button and expects the general message only. */
  async function fails(button: string, sabotage: (page: Page) => Promise<unknown>): Promise<void> {
    const { page, violations } = await openDemo(site, session);
    // Installed first, so that it can see what is encrypted. It does nothing until it is switched on.
    await page.evaluate(() => {
      const subtle = crypto.subtle as any;
      const encrypt = subtle.encrypt.bind(subtle);
      const plain = new Map<string, ArrayBuffer>();
      Object.assign(window, { plain });
      subtle.encrypt = async (algorithm: unknown, key: CryptoKey, data: BufferSource) => {
        const sealed = await encrypt(algorithm, key, data);
        plain.set(new Uint8Array(sealed).join(), new Uint8Array(data as ArrayBuffer).slice().buffer);
        return sealed;
      };
    });
    await createLink(page);
    await encrypt(page);
    await sabotage(page);
    await ui.click(page, button);
    await ui.see(page, 'Something went wrong');
    await ui.see(page, 'Reload the page and try again.');
    const focused = () => page.evaluate(() => [document.activeElement!.tagName, document.activeElement!.textContent]);
    expect(await ui.eventually(focused, ([tag]) => tag === 'H2')).toEqual(['H2', 'Something went wrong']);
    expect(await resultOf(page)).toEqual([]);
    const shown = await ui.textOf(page);
    for (const text of ['Refused', 'Opened:', EVERY_BYTE, 'Try it']) expect(shown).not.toContain(text);
    expect(shown).toContain("Why the link can't open files");
    expect(violations).toEqual([]);
    await ui.click(page, 'Reload');
    await ui.role(page, 'button', CREATE);
    await ui.gone(page, 'Something went wrong');
    await page.close();
  }

  it('shows no result when another key unexpectedly opens the file', async () => {
    await fails(OTHER_KEY, (page) =>
      page.evaluate(() => {
        const subtle = crypto.subtle as any;
        const decrypt = subtle.decrypt.bind(subtle);
        const plain = (window as any).plain as Map<string, ArrayBuffer>;
        subtle.decrypt = async (algorithm: unknown, key: CryptoKey, data: ArrayBuffer) =>
          plain.get(new Uint8Array(data).join()) ?? decrypt(algorithm, key, data);
      }),
    );
  });

  it.each([OTHER_KEY, CHANGED, OWNER_KEY])('shows no result when "%s" fails with another error', async (button) => {
    await fails(button, (page) =>
      page.evaluate(() => {
        const encode = TextEncoder.prototype.encode;
        // Opening starts by encoding this data, outside the library that would turn the error into a refusal.
        TextEncoder.prototype.encode = function (text?: string) {
          if (text?.startsWith('{"version"')) throw new TypeError('sample failure');
          return encode.call(this, text);
        };
      }),
    );
  });

  it('shows no result when the decrypted bytes differ', async () => {
    await fails(OWNER_KEY, (page) =>
      page.evaluate((size) => {
        const subtle = crypto.subtle as any;
        const decrypt = subtle.decrypt.bind(subtle);
        subtle.decrypt = async (...args: unknown[]) => {
          const opened: ArrayBuffer = await decrypt(...args);
          if (opened.byteLength === size) new Uint8Array(opened)[size - 1]! ^= 1;
          return opened;
        };
      }, SAMPLES[0].text.length),
    );
  });

  it('shows no result when opening fails with another CryptoError', async () => {
    await fails(CHANGED, (page) =>
      page.evaluate(() => {
        // The check of the key then fails with "input-invalid".
        Object.defineProperty(CryptoKey.prototype, 'algorithm', { get: () => ({ name: 'sample' }) });
      }),
    );
  });

  it('shows no result when extra bytes follow the original', async () => {
    await fails(OWNER_KEY, (page) =>
      page.evaluate((size) => {
        const subtle = crypto.subtle as any;
        const decrypt = subtle.decrypt.bind(subtle);
        subtle.decrypt = async (...args: unknown[]) => {
          const opened: ArrayBuffer = await decrypt(...args);
          return opened.byteLength === size ? new Uint8Array([...new Uint8Array(opened), 1]).buffer : opened;
        };
      }, SAMPLES[0].text.length),
    );
  });

  it('keeps the fixed text and says why when there is no Web Crypto', async () => {
    const { page, errors } = await openDemo(site, session, (page) =>
      page.evaluateOnNewDocument(() => Object.defineProperty(Crypto.prototype, 'subtle', { get: () => undefined })),
    );
    await ui.see(page, 'This browser cannot encrypt files');
    await ui.see(page, 'Open this page in a current version of Chrome, Edge, Firefox or Safari.');
    await ui.see(page, "What this design doesn't protect against");
    expect(await page.$$eval('button, select, h3', (all) => all.length)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });
});

/** The text file as blocks, each with the element it should be shown as. */
function expectedText(): [string, string][] {
  return readFileSync(new URL('../../docs/demo-page.md', import.meta.url), 'utf8')
    .split(/^---\r?$/m)[1]!
    .replaceAll('{days}', String(DELETE_AFTER_DAYS))
    .replaceAll('{log days}', String(EVENT_KEEP_DAYS))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line): [string, string][] => {
      if (line === '{try it}') return [['TRY', '']];
      if (line.startsWith('-> ')) return [['P', line.slice(3)]];
      const box = /^\d+\. (.*)$/.exec(line);
      if (box) return box[1]!.split(' | ').map((part) => ['P', part]);
      const [, mark, text] = /^(##? |- )?(.*)$/.exec(line)!;
      return [[{ '# ': 'H1', '## ': 'H2', '- ': 'LI' }[mark ?? ''] ?? 'P', text!]];
    });
}

describe('the text of the demo page', () => {
  let site: ui.Site;
  let session: ui.Session;

  beforeAll(async () => {
    site = await ui.startSite();
    session = await ui.startBrowser();
  }, 60_000);
  afterAll(async () => {
    await session?.stop();
    await site?.stop();
  });

  it('is exactly that of the text file, with the drawing and the order of the blocks', async () => {
    const { page } = await openDemo(site, session);
    const shown = await page.evaluate(() => {
      const all = document.querySelectorAll<HTMLElement>('.try-it, main h1, main h2, main p, main li:not(.drawing li)');
      return [...all]
        .filter((e) => e.matches('.try-it') || !e.closest('.try-it'))
        .map((e) => (e.matches('.try-it') ? ['TRY', ''] : [e.tagName, e.innerText.replace(/\s+/g, ' ').trim()]));
    });
    const expected = expectedText();
    expect(shown).toEqual(expected);

    // Five boxes of three lines, in an ordered list, with an arrow after all but the last.
    const boxes = await page.$$eval('ol.drawing > li', (all) =>
      all.map((li) => [li.querySelectorAll('.box p').length, li.querySelectorAll('.arrow').length]),
    );
    expect(boxes).toEqual([[3, 1], [3, 1], [3, 1], [3, 1], [3, 0]]);

    // Nothing is shown outside those elements either.
    await page.$eval('.try-it', (e) => e.remove());
    const words = expected.map(([, text]) => text).filter(Boolean).join(' ');
    expect((await ui.textOf(page)).replace(/\s+/g, ' ').trim()).toBe(words);
    await page.close();
  });

  it('has the exact words in the interactive part', async () => {
    const { page } = await openDemo(site, session);
    await createLink(page);
    await encrypt(page);
    expect(await textsOf(page, '.try-it h2')).toEqual(['Try it']);
    expect(await headings(page)).toEqual(STEPS);
    expect(await textsOf(page, '.try-it button')).toEqual([CREATE, ENCRYPT, OTHER_KEY, CHANGED, OWNER_KEY]);
    expect(await textsOf(page, '.try-it p:not([aria-live]):not(.label), .try-it label')).toEqual([
      "The owner's browser creates a key pair and a link. The private key never leaves that browser unlocked.",
      "This link is only an example. It has two pieces after the #, and browsers don't send that part when they load a page.",
      'The first piece is a token. It lets the client add files. The server stores only its SHA-256 hash.',
      "The second piece is the owner's public key. It can lock files, but not open them.",
      'Sample file',
      'In this demo, none of this leaves the page. The real tool also stores random ids, dates and a log of what happened.',
      'The server can read',
      "The server can't read",
      "Each button really tries to open the encrypted file, with the same code as the owner's page.",
    ]);
    expect(await textsOf(page, '.try-it p.label')).toEqual([
      'Sample link',
      'Contents of the sample file',
      'Reference',
      'Document type',
      'Size of the encrypted file',
      "Hash of the link's token",
      'Hash of the encrypted file',
      'Public value for this file',
      'Encrypted name and type',
      'Encrypted contents',
    ]);
    await page.close();
  });

  it('wraps the long values on a narrow screen', async () => {
    const { page } = await openDemo(site, session, (page) => page.setViewport({ width: 320, height: 800 }));
    await createLink(page);
    await encrypt(page);
    const wider = await page.$$eval('pre', (all) => all.filter((e) => e.scrollWidth > e.clientWidth).length);
    expect(wider).toBe(0);
    await page.close();
  });
});

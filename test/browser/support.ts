// Runs the built pages in an installed browser, on both Workers in the simulator.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer, { type Browser, type ElementHandle, type Page } from 'puppeteer-core';
import { expect } from 'vitest';
import { fillSampleValues } from '../../scripts/sample-values.mjs';
import { createOwnerKey } from '../../src/shared/crypto/owner-key';
import { startApi } from '../api/harness';

fillSampleValues(process.env);
export const CLIENT_ORIGIN = process.env['CLIENT_ORIGIN']!;
export const RECIPIENT_NAME = process.env['RECIPIENT_NAME']!;
export const PRIVACY_CONTACT = process.env['PRIVACY_CONTACT']!;

export type Engine = 'chrome' | 'firefox';

const BROWSERS = {
  chrome: ['CHROME_PATH', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
  firefox: ['FIREFOX_PATH', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe'],
} as const;

export interface Recorded {
  site: 'owner' | 'client';
  method: string;
  url: string;
  headers: [string, string][];
  body: Buffer;
}

/** Answers or breaks a request itself, and returns true. */
export type Intercept = (request: IncomingMessage, response: ServerResponse) => boolean | Promise<boolean>;

/** A small local proxy in front of one Worker. It records everything the page sends. */
async function startProxy(site: 'owner' | 'client', target: string, host: string, port: number, log: Recorded[]) {
  const control = {
    origin: '',
    headers: {} as Record<string, string>,
    intercept: null as Intercept | null,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
    incoming.on('end', async () => {
      const body = Buffer.concat(chunks);
      const headers: [string, string][] = [];
      for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
        headers.push([incoming.rawHeaders[i]!.toLowerCase(), incoming.rawHeaders[i + 1]!]);
      }
      log.push({ site, method: incoming.method!, url: incoming.url!, headers, body });
      if (await control.intercept?.(incoming, outgoing)) return;
      const forward = httpRequest(
        `${target}${incoming.url}`,
        { method: incoming.method!, headers: { ...incoming.headers, ...control.headers }, agent: false },
        (answer) => {
          outgoing.writeHead(answer.statusCode!, answer.headers);
          answer.pipe(outgoing);
        },
      );
      forward.on('error', () => outgoing.destroy());
      forward.end(body);
    });
  });
  // A WebSocket would arrive as an upgrade: recorded too, then closed.
  server.on('upgrade', (incoming, socket) => {
    log.push({ site, method: incoming.method!, url: incoming.url!, headers: [], body: Buffer.alloc(0) });
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  control.origin = `http://${host}:${(server.address() as AddressInfo).port}`;
  return control;
}

export async function startSite({ clientPort = 0 } = {}) {
  const api = await startApi({ pages: true });
  const log: Recorded[] = [];
  const owner = await startProxy('owner', api.origins.owner, '127.0.0.1', 0, log);
  const client = await startProxy('client', api.origins.client, 'localhost', clientPort, log);
  const token = await api.accessToken();
  /** The sign-in goes to the owner Worker only. */
  const signIn = (signedIn: boolean) => {
    owner.headers = signedIn ? { 'cf-access-jwt-assertion': token } : {};
  };
  signIn(true);

  /** A saved key, as if setup had been done before. */
  async function saveKey() {
    const created = await createOwnerKey();
    // The proxied page has another origin than the Worker address used here.
    expect((await api.owner('POST', '/api/owner/key', { lockedKey: created.lockedKey })).status).toBe(201);
    return created;
  }

  return {
    api,
    log,
    owner,
    client,
    signIn,
    saveKey,
    /** A shown link, pointed at this site's own client address. */
    local: (link: string) => link.replace(CLIENT_ORIGIN, client.origin),
    async stop() {
      await owner.close();
      await client.close();
      await api.stop();
    },
  };
}

export type Site = Awaited<ReturnType<typeof startSite>>;

export interface Session {
  browser: Browser;
  downloads: string;
  /** Temporary files for the test. */
  folder: string;
  file(name: string, data: Uint8Array | string): string;
  stop(): Promise<void>;
}

export async function startBrowser(engine: Engine = 'chrome'): Promise<Session> {
  const [variable, fallback] = BROWSERS[engine];
  const executablePath = process.env[variable] ?? fallback;
  if (!existsSync(executablePath)) {
    throw new Error(`These tests need ${engine}. It is not at "${executablePath}". Set ${variable} to its path.`);
  }
  const folder = mkdtempSync(join(tmpdir(), 'sfs-test-'));
  const downloads = mkdtempSync(join(folder, 'downloads-'));
  // Puppeteer gives every launch a new temporary profile.
  const browser = await puppeteer.launch({
    browser: engine,
    executablePath,
    headless: true,
    downloadBehavior: { policy: 'allow', downloadPath: downloads },
  });
  return {
    browser,
    downloads,
    folder,
    file(name, data) {
      const path = join(folder, name);
      writeFileSync(path, data);
      return path;
    },
    async stop() {
      await browser.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

export interface Watched {
  page: Page;
  violations: string[];
  console: string[];
  errors: string[];
  addresses: string[];
}

const VIOLATION = 'policy-violation:';

/** A new page that notes policy violations, console messages and errors from the first script on. */
export async function openPage(session: Session, url?: string): Promise<Watched> {
  const page = await session.browser.newPage();
  const watched: Watched = { page, violations: [], console: [], errors: [], addresses: [] };
  page.on('console', (message) => {
    const text = message.text();
    if (text.startsWith(VIOLATION)) watched.violations.push(text);
    else watched.console.push(text);
  });
  page.on('pageerror', (error) => watched.errors.push(String(error)));
  page.on('request', (request) => watched.addresses.push(request.url()));
  await page.evaluateOnNewDocument((prefix: string) => {
    const log = console.log.bind(console);
    document.addEventListener('securitypolicyviolation', (event) => {
      log(`${prefix} ${event.violatedDirective} ${event.blockedURI}`);
    });
  }, VIOLATION);
  if (url) await page.goto(url);
  return watched;
}

const WAIT_MS = 10_000;

/** Tries until the value is there, then returns it. A short limit, so that a failure says what is missing. */
export async function eventually<T>(read: () => Promise<T> | T, done: (value: T) => boolean, limit = WAIT_MS): Promise<T> {
  const end = Date.now() + limit;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > end) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Empty while the page is loading again, so that a waiting check just tries once more. */
export const textOf = (page: Page) => page.evaluate(() => document.body.innerText).catch(() => '');

export async function see(page: Page, text: string, limit = WAIT_MS): Promise<void> {
  const shown = await eventually(() => textOf(page), (all) => all.includes(text), limit);
  expect(shown).toContain(text);
}

export async function gone(page: Page, text: string): Promise<void> {
  const shown = await eventually(() => textOf(page), (all) => !all.includes(text));
  expect(shown).not.toContain(text);
}

async function find(page: Page, selector: string, what: string): Promise<ElementHandle<Element>> {
  // A page in the background draws no frames, so waiting on it would not work.
  await page.bringToFront();
  const found = await page.waitForSelector(selector, { timeout: WAIT_MS }).catch(() => null);
  expect(found, `${what} was not found`).not.toBeNull();
  return found!;
}

/** By role and accessible name, as a screen reader would find it. */
export function role(page: Page, kind: 'button' | 'heading' | 'dialog', name: string) {
  return find(page, `::-p-aria([name="${name}"][role="${kind}"])`, `The ${kind} "${name}"`);
}

export async function click(page: Page, name: string, how: 'click' | 'tap' = 'click'): Promise<void> {
  const button = await role(page, 'button', name);
  await eventually(() => button.evaluate((b) => !(b as HTMLButtonElement).disabled), Boolean);
  // Scrolled to the middle first, so that a tap lands on it.
  await button.evaluate((b) => b.scrollIntoView({ block: 'center' }));
  await button[how]();
}

/** The field or box that belongs to a label. */
export async function field(page: Page, label: string): Promise<ElementHandle<HTMLInputElement>> {
  await page.bringToFront();
  const handle = await page
    .waitForFunction(
      (wanted: string) =>
        [...document.querySelectorAll('label')].find((l) => l.textContent!.trim() === wanted)?.control,
      { timeout: WAIT_MS },
      label,
    )
    .catch(() => null);
  expect(handle, `The field "${label}" was not found`).not.toBeNull();
  return handle as unknown as ElementHandle<HTMLInputElement>;
}

/** The plain text shown under a label, such as the recovery code. */
export async function shownText(page: Page, label: string): Promise<string> {
  await page.bringToFront();
  const handle = await page
    .waitForFunction(
      (wanted: string) =>
        [...document.querySelectorAll('[aria-labelledby]')].find(
          (e) => document.getElementById(e.getAttribute('aria-labelledby')!)?.textContent!.trim() === wanted,
        )?.textContent,
      { timeout: WAIT_MS },
      label,
    )
    .catch(() => null);
  expect(handle, `The text "${label}" was not found`).not.toBeNull();
  return (await handle!.jsonValue()) as string;
}

export async function fill(page: Page, label: string, text: string): Promise<void> {
  const input = await field(page, label);
  await input.evaluate((f) => (f.value = ''));
  await input.type(text);
}

export async function chooseFiles(page: Page, ...paths: string[]): Promise<void> {
  const input = await field(page, 'Choose files to send');
  await input.uploadFile(...paths);
  // Not every engine sends the event after setting files this way.
  await input.evaluate((f) => {
    if (f.files?.length) f.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Waits until a download is complete and returns the names in the folder. */
export async function downloaded(session: Session, name: string): Promise<string> {
  const path = join(session.downloads, name);
  const names = await eventually(
    () => readdirSync(session.downloads),
    (all) => all.includes(name) && !all.some((n) => /\.(crdownload|part)$/.test(n)),
    20_000,
  );
  expect(names).toContain(name);
  return path;
}

export async function unlock(page: Page, code: string): Promise<void> {
  await fill(page, 'Recovery code', code);
  await click(page, 'Unlock');
  await see(page, 'New request');
}

/** Creates a request on the unlocked owner page and returns the shown link. */
export async function createLink(page: Page, reference: string, how: 'click' | 'tap' = 'click'): Promise<string> {
  await fill(page, 'Reference', reference);
  await (await field(page, 'Payslip'))[how]();
  await click(page, 'Create link', how);
  const link = await shownText(page, 'Client link');
  await click(page, 'Done', how);
  return link;
}

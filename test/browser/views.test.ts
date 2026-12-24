// Every main view at phone and desktop widths: no sideways scrolling, large enough controls, and axe.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildClientLink } from '../../src/shared/crypto/link';
import { createOwnerKey, unlockOwnerKey } from '../../src/shared/crypto/owner-key';
import * as ui from './support';

const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

async function check(page: Page, view: string): Promise<void> {
  const problems = await page.evaluate(() => {
    const found: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth) found.push(`scrolls sideways: ${root.scrollWidth}`);
    const controls = document.querySelectorAll<HTMLElement>('button, input, select, textarea');
    for (const control of controls) {
      // A checkbox is used through its whole label.
      const target = control.matches('[type=checkbox]') ? control.closest('label')! : control;
      const { height, width } = target.getBoundingClientRect();
      if (!height || !width) continue;
      const size = parseFloat(getComputedStyle(target).fontSize);
      if (height < 43.5) found.push(`${control.outerHTML.slice(0, 80)} is ${height} high`);
      if (size < 16) found.push(`${control.outerHTML.slice(0, 80)} has ${size}px text`);
    }
    return found;
  });
  expect([view, problems]).toEqual([view, []]);

  if (!(await page.evaluate(() => 'axe' in window))) await page.evaluate(axe);
  const violations = await page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: { run(): Promise<{ violations: any[] }> } }).axe.run();
    return violations.map((v) => `${v.id}: ${v.nodes.map((n: any) => n.target.join(' ')).join(', ')}`);
  });
  expect([view, violations]).toEqual([view, []]);
}

describe.each([320, 390, 1280])('at %i pixels wide', (width) => {
  const touch = width < 1000;
  const how = touch ? 'tap' : 'click';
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

  async function open(url: string) {
    const watched = await ui.openPage(session);
    await watched.page.setViewport({ width, height: 800, isMobile: touch, hasTouch: touch });
    await watched.page.goto(url);
    return watched;
  }

  it('shows the privacy notice, which asks the server and the browser for nothing', async () => {
    const before = site.log.length;
    const notice = await open(`${site.client.origin}/privacy`);
    await ui.see(notice.page, 'Your rights');
    await check(notice.page, 'privacy notice');
    expect([notice.violations, notice.errors, notice.console]).toEqual([[], [], []]);
    expect(site.log.slice(before).filter((r) => r.url.startsWith('/api/'))).toEqual([]);
    expect(
      await notice.page.evaluate(async () => [
        localStorage.length,
        sessionStorage.length,
        (await indexedDB.databases()).length,
        document.cookie,
      ]),
    ).toEqual([0, 0, 0, '']);
    expect(await session.browser.cookies()).toEqual([]);
    await notice.page.close();
  });

  it('shows the demo before, during and after its steps', async () => {
    const demo = await open(`${site.client.origin}/demo`);
    const { page } = demo;
    await ui.role(page, 'button', 'Create a sample link');
    await check(page, 'demo');
    await ui.click(page, 'Create a sample link', how);
    await ui.see(page, 'Sample link');
    await check(page, 'demo link');
    await ui.click(page, 'Encrypt this file', how);
    await ui.see(page, 'Who can open it');
    await check(page, 'demo encrypted');
    for (const [button, result] of [
      ['Open with a different key', 'A new key was made and tried. Refused:'],
      ['Open with one byte changed', 'One byte of the encrypted contents was changed. Refused:'],
      ["Open with the owner's key", 'Every byte matches the original.'],
    ] as const) {
      await ui.click(page, button, how);
      await ui.see(page, result);
      await check(page, button);
    }
    expect([demo.violations, demo.errors, demo.console]).toEqual([[], [], []]);
    await page.close();
  });

  it('works through the whole flow', async () => {
    const owner = await open(site.owner.origin);
    const { page } = owner;
    await ui.see(page, 'Set up your key');
    await check(page, 'setup');
    await ui.click(page, 'Create my recovery code', how);
    const code = await ui.shownText(page, 'Your recovery code');
    await check(page, 'recovery code');
    await ui.click(page, 'I have saved it', how);
    await ui.fill(page, 'Recovery code', code);
    await check(page, 'type the code');
    await ui.click(page, 'Check the code and save my key', how);
    await ui.see(page, 'No requests yet.');
    await check(page, 'new request');

    await ui.fill(page, 'Reference', '2026-014');
    await (await ui.field(page, 'Payslip'))[how]();
    await (await ui.field(page, 'Proof of address'))[how]();
    await ui.click(page, 'Create link', how);
    const link = site.local(await ui.shownText(page, 'Client link'));
    await check(page, 'link');
    await ui.click(page, 'Done', how);

    const client = await open(link);
    await ui.see(client.page, ui.RECIPIENT_NAME);
    const name = 'sample-payslip-with-a-very-long-name-that-has-no-spaces-at-all-december-2026.pdf';
    await ui.chooseFiles(client.page, session.file(name, 'made-up sample'), session.file('empty.txt', ''));
    await ui.see(client.page, 'it is empty');
    await check(client.page, 'files chosen');
    await ui.click(client.page, 'Send 1 file', how);
    await ui.see(client.page, '1 file arrived.');
    await check(client.page, 'files sent');

    await page.bringToFront();
    await ui.click(page, 'Refresh', how);
    await ui.see(page, name);
    await check(page, 'requests and log');
    for (const [button, view] of [
      [`Download ${name}`, 'download dialog'],
      ['Close request 2026-014', 'close dialog'],
      ['Delete request 2026-014', 'delete dialog'],
    ] as const) {
      await ui.click(page, button, how);
      await ui.role(page, 'button', 'Cancel');
      await check(page, view);
      await ui.click(page, 'Cancel', how);
    }

    await page.reload();
    await ui.see(page, 'Locked file');
    await check(page, 'locked');
    site.signIn(false);
    await ui.click(page, 'Refresh', how);
    await ui.see(page, 'Your sign-in has expired');
    await check(page, 'expired');

    const damaged = await open(`${site.client.origin}/u#damaged`);
    await ui.see(damaged.page, 'incomplete or damaged');
    await check(damaged.page, 'damaged link');

    for (const watched of [owner, client, damaged]) {
      expect([watched.violations, watched.errors]).toEqual([[], []]);
    }
  }, 90_000);
});

const LINK = 'Privacy notice (opens in a new tab)';

/** The notice file as blocks, each with the element it should be shown as. */
function expectedNotice(): [string, string][] {
  return readFileSync(new URL('../../docs/privacy-notice.md', import.meta.url), 'utf8')
    .replaceAll('{recipient}', ui.RECIPIENT_NAME)
    .replaceAll('{contact}', ui.PRIVACY_CONTACT)
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const [, mark, text] = /^(##? |- )?(.*)$/.exec(line.trim())!;
      return [{ '# ': 'H1', '## ': 'H2', '- ': 'LI' }[mark ?? ''] ?? 'P', text!];
    });
}

describe('the privacy notice and its link', () => {
  let site: ui.Site;
  let session: ui.Session;
  let link = '';

  beforeAll(async () => {
    site = await ui.startSite();
    session = await ui.startBrowser();
    const saved = await site.saveKey();
    const keyPair = await unlockOwnerKey(saved.lockedKey, saved.recoveryCode);
    const { token } = await site.api.createRequest();
    link = site.local(await buildClientLink(ui.CLIENT_ORIGIN, token, keyPair.publicKey));
  }, 60_000);
  afterAll(async () => {
    await session?.stop();
    await site?.stop();
  });

  it('shows exactly the text of the notice file', async () => {
    const { page } = await ui.openPage(session, `${site.client.origin}/privacy`);
    await ui.see(page, 'Your rights');
    const shown = await page.$$eval('h1, h2, h3, p, li', (all) =>
      all.map((e) => [e.tagName, (e as HTMLElement).innerText.replace(/\s+/g, ' ').trim()]),
    );
    const expected = expectedNotice();
    expect(shown).toEqual(expected);
    // Nothing is shown outside those elements either.
    expect((await ui.textOf(page)).replace(/\s+/g, ' ').trim()).toBe(expected.map(([, text]) => text).join(' '));
    const addresses = await page.$$eval('a', (all) => all.map((a) => [a.textContent, a.getAttribute('href')]));
    expect(addresses.length).toBeGreaterThanOrEqual(1);
    for (const address of addresses) {
      expect(address).toEqual([ui.PRIVACY_CONTACT, `mailto:${ui.PRIVACY_CONTACT}`]);
    }
    await page.close();
  });

  it('links to it before the send button, in a new tab that keeps the files and learns nothing', async () => {
    const { page } = await ui.openPage(session, link);
    await ui.chooseFiles(page, session.file('sample.txt', 'made-up sample'));
    await ui.role(page, 'button', 'Send 1 file');
    const anchor = (await page.$('a[href="/privacy"]'))!;
    expect(
      await anchor.evaluate((a) => {
        const button = [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Send 1 file')!;
        const style = getComputedStyle(a);
        return [
          a.textContent!.trim(),
          a.getAttribute('target'),
          a.getAttribute('rel'),
          style.textDecorationLine,
          Boolean(a.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
        ];
      }),
    ).toEqual([LINK, '_blank', 'noopener', 'underline', true]);

    const before = site.log.length;
    const opened = session.browser.waitForTarget((target) => target.url().includes('/privacy'));
    await anchor.click();
    const tab = (await (await opened).page())!;
    await ui.see(tab, 'Your rights');
    expect(tab.url()).toBe(`${site.client.origin}/privacy`);
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);

    const [token, publicKey] = new URL(link).hash.slice(1).split('.') as [string, string];
    const made = site.log.slice(before);
    expect(made.some((r) => r.url === '/privacy')).toBe(true);
    for (const request of made) {
      const all = `${request.url} ${JSON.stringify(request.headers)} ${request.body}`;
      expect(request.url.startsWith('/api/')).toBe(false);
      expect(all).not.toContain(token);
      expect(all).not.toContain(publicKey);
    }
    await tab.close();

    await page.bringToFront();
    await ui.see(page, 'sample.txt');
    await ui.role(page, 'button', 'Send 1 file');
    await page.close();
  });

  it('keeps the link when the client link cannot be used', async () => {
    const unknown = link.replace(/#[^.]+/, `#${'A'.repeat(43)}`);
    for (const [address, message] of [
      [`${site.client.origin}/u#damaged`, 'incomplete or damaged'],
      [unknown, 'This link is not available.'],
    ] as const) {
      const { page } = await ui.openPage(session, address);
      await ui.see(page, message);
      await ui.see(page, LINK);
      expect(await page.$eval('a[href="/privacy"]', (a) => [a.getAttribute('target'), a.getAttribute('rel')])).toEqual([
        '_blank',
        'noopener',
      ]);
      await page.close();
    }
  });
});

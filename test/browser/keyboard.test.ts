// The whole flow with keys only.
import { readFileSync } from 'node:fs';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as ui from './support';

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

/** What a screen reader would call the focused element. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLInputElement | null;
    if (!element || element === document.body) return { name: '', tag: 'BODY', visible: false };
    const label = element.labels?.[0]?.textContent;
    return {
      name: (element.getAttribute('aria-label') ?? label ?? element.textContent ?? '').trim(),
      tag: element.tagName,
      visible: getComputedStyle(element).outlineStyle !== 'none',
    };
  });

/** Presses Tab, or Shift+Tab, until the named control has the focus. */
async function tabTo(page: Page, name: string, back = false): Promise<void> {
  const seen: string[] = [];
  for (let i = 0; i < 60; i++) {
    if (back) await page.keyboard.down('Shift');
    await page.keyboard.press('Tab');
    if (back) await page.keyboard.up('Shift');
    const now = await focused(page);
    seen.push(now.name);
    if (now.tag !== 'H2' && now.name === name) {
      expect([name, now.visible]).toEqual([name, true]);
      return;
    }
  }
  expect(seen).toContain(name);
}

async function onHeading(page: Page, name: string): Promise<void> {
  const now = await ui.eventually(() => focused(page), (f) => f.name === name);
  expect([now.tag, now.name, now.visible]).toEqual(['H2', name, true]);
}

/** A page that has just opened leaves the focus alone and says where it is. */
async function justOpened(page: Page, view: string): Promise<void> {
  const announced = () => page.$eval('[aria-live="polite"]', (e) => e.textContent);
  expect(await ui.eventually(announced, (text) => text === view)).toBe(view);
  expect((await focused(page)).tag).toBe('BODY');
}

async function press(page: Page, name: string, key: 'Enter' | 'Space' = 'Enter', back = false) {
  await tabTo(page, name, back);
  await page.keyboard.press(key);
}

describe('with a keyboard only', () => {
  it('sets up, creates, sends, downloads and deletes', async () => {
    const { page } = await ui.openPage(session, site.owner.origin);
    await justOpened(page, 'Set up your key');
    await press(page, 'Create my recovery code');
    await onHeading(page, 'Save your recovery code');
    const code = await ui.shownText(page, 'Your recovery code');
    await press(page, 'I have saved it', 'Space');
    await onHeading(page, 'Type your recovery code');
    await tabTo(page, 'Recovery code');
    await page.keyboard.type(code);
    await page.keyboard.press('Enter');
    await onHeading(page, 'New request');

    await tabTo(page, 'Reference');
    await page.keyboard.type('2026-014');
    await press(page, 'Payslip', 'Space');
    await press(page, 'Create link');
    await onHeading(page, 'Link for 2026-014');
    const link = site.local(await ui.shownText(page, 'Client link'));
    await press(page, 'Done');
    await onHeading(page, 'New request');

    const client = await ui.openPage(session, link);
    await justOpened(client.page, 'Request 2026-014');
    await tabTo(client.page, 'Choose files to send');
    const [chooser] = await Promise.all([client.page.waitForFileChooser(), client.page.keyboard.press('Enter')]);
    await chooser.accept([session.file('sample.txt', 'made-up sample')]);
    await ui.see(client.page, 'sample.txt');
    await press(client.page, 'Send 1 file');
    await ui.see(client.page, '1 file arrived.');

    await page.bringToFront();
    await page.reload();
    await ui.see(page, 'Locked file');
    await justOpened(page, 'Unlock');
    await tabTo(page, 'Recovery code');
    await page.keyboard.type(code);
    await press(page, 'Unlock', 'Space');
    await onHeading(page, 'New request');
    await ui.see(page, 'sample.txt');

    // A dialog starts on the safe choice, and Escape gives the focus back.
    await press(page, 'Download sample.txt');
    expect((await focused(page)).name).toBe('Cancel');
    await page.keyboard.press('Escape');
    expect((await ui.eventually(() => focused(page), (f) => f.name !== 'Cancel')).name).toBe('Download sample.txt');
    await page.keyboard.press('Enter');
    await press(page, 'Download file');
    expect(readFileSync(await ui.downloaded(session, 'sample.txt'), 'utf8')).toBe('made-up sample');
    const after = await ui.eventually(() => focused(page), (f) => f.name === 'Download sample.txt');
    expect(after.name).toBe('Download sample.txt');

    await press(page, 'Delete request 2026-014');
    expect((await focused(page)).name).toBe('Cancel');
    await page.keyboard.press('Enter');
    expect((await ui.eventually(() => focused(page), (f) => f.name !== 'Cancel')).name).toBe(
      'Delete request 2026-014',
    );
    await page.keyboard.press('Space');
    await press(page, 'Delete request');
    await onHeading(page, 'Requests');
    await ui.see(page, 'No requests yet.');
    // Backwards works too.
    await tabTo(page, 'Create link', true);
  }, 90_000);

  it('runs the whole demo, and the focus stays on the pressed button', async () => {
    const { page } = await ui.openPage(session, `${site.client.origin}/demo`);
    await ui.role(page, 'button', 'Create a sample link');
    expect((await focused(page)).tag).toBe('BODY');
    const announced = () => page.$eval('[aria-live="polite"]', (e) => e.textContent);
    async function pressed(name: string, said: string, key: 'Enter' | 'Space' = 'Enter', back = false) {
      await press(page, name, key, back);
      expect(await ui.eventually(announced, (text) => !!text?.startsWith(said))).toContain(said);
      expect(await focused(page)).toEqual({ name, tag: 'BUTTON', visible: true });
    }

    await pressed('Create a sample link', 'The sample link is ready.');
    await tabTo(page, 'Sample file');
    await page.keyboard.press('ArrowDown');
    expect(await ui.shownText(page, 'Contents of the sample file')).toContain('Sample Water Company');
    await pressed('Encrypt this file', 'The file is encrypted.', 'Space');
    await pressed('Open with a different key', 'A new key was made and tried. Refused:');
    await pressed('Open with one byte changed', 'One byte of the encrypted contents was changed. Refused:', 'Space');
    await pressed("Open with the owner's key", 'Opened: sample-proof-of-address.txt Every byte matches the original.');
    await pressed('Create a sample link', 'The sample link is ready.', 'Enter', true);
    await page.close();
  });
});

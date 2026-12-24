// Every main view at phone and desktop widths: no sideways scrolling, large enough controls, and axe.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

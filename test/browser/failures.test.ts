// What the pages do when something goes wrong.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildClientLink, parseClientLink } from '../../src/shared/crypto/link';
import { unlockOwnerKey } from '../../src/shared/crypto/owner-key';
import { createOwnerKey } from '../../src/shared/crypto/owner-key';
import { DAY_MS, MAX_FILES_PER_REQUEST, MAX_TOTAL_BYTES, MAX_UPLOADS_PER_DAY } from '../../src/shared/limits';
import { fakeSealed, realSealed } from '../api/harness';
import { formatDate } from '../../src/pages/shared/format';
import * as ui from './support';

let site: ui.Site;
let session: ui.Session;
let code = '';
let keyPair: CryptoKeyPair;

beforeAll(async () => {
  site = await ui.startSite();
  session = await ui.startBrowser();
  const saved = await site.saveKey();
  code = saved.recoveryCode;
  keyPair = await unlockOwnerKey(saved.lockedKey, code);
}, 60_000);
afterAll(async () => {
  await session?.stop();
  await site?.stop();
});

async function request(reference: string) {
  const created = await site.api.createRequest({ reference });
  const link = site.local(await buildClientLink(ui.CLIENT_ORIGIN, created.token, keyPair.publicKey));
  return { ...created, link };
}

async function ownerPage() {
  site.signIn(true);
  const watched = await ui.openPage(session, site.owner.origin);
  await ui.unlock(watched.page, code);
  await ui.see(watched.page, 'Log');
  return watched;
}

/** What one request in the list shows and offers. */
const card = (page: Page, reference: string) =>
  page.evaluate((wanted) => {
    const item = [...document.querySelectorAll('h3')].find((h) => h.textContent === wanted)!.parentElement!;
    return { text: item.innerText, buttons: [...item.querySelectorAll('button')].map((b) => b.textContent!.trim()) };
  }, reference);

/** Lets a test hold an answer back. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 300));

/** The values of everything that the browser treats as a form field. */
const fieldValues = (page: Page) =>
  page.$$eval('input, textarea, select, [contenteditable]', (all) =>
    all.map((e) => (e as HTMLInputElement).value ?? e.textContent ?? '').join('\n'),
  );

const text = (content: string) => new TextEncoder().encode(content);
const sent = (route: RegExp, method: string) =>
  site.log.filter((r) => r.method === method && route.test(r.url));

describe('the owner page', () => {
  it('says that a recovery code is wrong', async () => {
    const { page } = await ui.openPage(session, site.owner.origin);
    const other = (await createOwnerKey()).recoveryCode;
    await ui.fill(page, 'Recovery code', other);
    await ui.click(page, 'Unlock');
    await ui.see(page, 'The key could not be unlocked.');
    await ui.fill(page, 'Recovery code', 'abc');
    await ui.click(page, 'Unlock');
    await ui.see(page, 'That does not look like a recovery code.');
    expect(await ui.textOf(page)).not.toContain('New request');
    await page.close();
  });

  it.each(['401', 'redirect'])('asks for a reload when the sign-in expired, by %s', async (kind) => {
    await request(`expired-${kind}`);
    const { page } = await ownerPage();
    let followed = 0;
    if (kind === '401') site.signIn(false);
    else {
      site.owner.intercept = (incoming, response) => {
        if (incoming.url === '/sign-in-elsewhere') followed += 1;
        else if (!incoming.url!.startsWith('/api/')) return false;
        response.writeHead(302, { location: '/sign-in-elsewhere' }).end();
        return true;
      };
    }
    await ui.click(page, 'Refresh');
    await ui.see(page, 'Your sign-in has expired');
    await ui.see(page, 'enter your recovery code again');
    const shown = await ui.textOf(page);
    for (const hidden of ['Requests', 'New request', 'Log', `expired-${kind}`]) expect(shown).not.toContain(hidden);
    expect(await page.$$('input')).toEqual([]);
    expect(followed).toBe(0);

    site.owner.intercept = null;
    site.signIn(true);
    await ui.click(page, 'Reload');
    // The key is gone after the reload.
    await ui.see(page, 'Unlock');
    expect(await ui.textOf(page)).not.toContain('New request');
    await page.close();
  });

  it('drops the key when the page is left', async () => {
    const { page } = await ownerPage();
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
    await ui.see(page, 'Unlock');
    expect(await ui.textOf(page)).not.toContain('New request');
    await page.close();
  });

  it('saves nothing when a file was changed', async () => {
    const created = await request('changed-file');
    const file = await realSealed({
      publicKey: keyPair.publicKey,
      requestId: created.id,
      name: 'sample-changed.pdf',
      type: 'application/pdf',
      data: text('made-up sample'),
    });
    await site.api.uploadFile(created.token, file);
    const changed = file.data.slice();
    changed[0] = changed[0]! ^ 1;
    await site.api.bucket.put(`${created.id}/${file.id}`, changed);

    const { page } = await ownerPage();
    await ui.click(page, 'Download sample-changed.pdf');
    await ui.click(page, 'Download file');
    await ui.see(page, 'This file could not be opened.');
    expect(readdirSync(session.downloads)).toEqual([]);
    await page.close();
  });

  it('cleans a hostile file name and warns before the download', async () => {
    const created = await request('hostile-name');
    const file = await realSealed({
      publicKey: keyPair.publicKey,
      requestId: created.id,
      name: '..\\..\\<img src=x onerror=alert(1)>\u202Efdp.exe',
      type: 'text/html',
      data: text('made-up sample'),
    });
    await site.api.uploadFile(created.token, file);
    const cleaned = '_..__img src=x onerror=alert(1)_fdp.exe';

    const watched = await ownerPage();
    const { page } = watched;
    await ui.see(page, cleaned);
    expect(await ui.textOf(page)).not.toContain('\u202E');
    expect(await page.$$('img')).toEqual([]);
    await ui.click(page, `Download ${cleaned}`);
    await ui.see(page, 'Warning: this is not a usual document or picture type.');
    await ui.click(page, 'Download file');
    expect(readFileSync(await ui.downloaded(session, cleaned), 'utf8')).toBe('made-up sample');
    expect(watched.violations).toEqual([]);
    await page.close();
  });

  it('closes and deletes only after asking', async () => {
    await request('to-remove');
    const { page } = await ownerPage();
    await ui.click(page, 'Close request to-remove');
    await ui.see(page, 'The link stops working');
    await ui.click(page, 'Cancel');
    expect(await site.api.rows("SELECT status FROM requests WHERE reference = 'to-remove'")).toEqual([
      { status: 'open' },
    ]);
    await ui.click(page, 'Close request to-remove');
    await ui.click(page, 'Close request');
    await ui.see(page, 'State: Closed');
    await ui.click(page, 'Delete request to-remove');
    await ui.see(page, 'This cannot be undone.');
    await ui.click(page, 'Delete request');
    await ui.gone(page, 'to-remove');
    await ui.see(page, 'Deleted request');
    expect(await site.api.rows("SELECT id FROM requests WHERE reference = 'to-remove'")).toEqual([]);
    await page.close();
  });

  it('shows the newest 50 log entries first, with the rest on request', async () => {
    for (let i = 0; i < 60; i++) {
      await site.api.db
        .prepare("INSERT INTO events (at, type, actor) VALUES (?, 'key-saved', 'owner')")
        .bind(i)
        .run();
    }
    const { page } = await ownerPage();
    const entries = () => page.$$eval('section:last-of-type li', (all) => all.length);
    expect(await entries()).toBe(50);
    const total = (await site.api.rows('SELECT COUNT(*) AS n FROM events'))[0]!['n'] as number;
    await ui.click(page, `Show ${total - 50} more`);
    expect(await ui.eventually(entries, (n) => n === total)).toBe(total);
    await page.close();
  });

  it('selects the text when it cannot be copied', async () => {
    const { page } = await ownerPage();
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('refused'));
    });
    await ui.fill(page, 'Reference', '2026-015');
    await (await ui.field(page, 'Invoice')).click();
    await ui.click(page, 'Create link');
    await ui.click(page, 'Copy link');
    await ui.see(page, 'The text is selected');
    const link = await ui.shownText(page, 'Client link');
    expect(await page.evaluate(() => getSelection()!.toString())).toBe(link);
    await page.close();
  });
});

describe('the owner page at work', () => {
  it('keeps the code field hidden until asked, and out of form history', async () => {
    const { page } = await ui.openPage(session, site.owner.origin);
    const input = await ui.field(page, 'Recovery code');
    const state = () => input.evaluate((f) => [f.type, f.getAttribute('autocomplete')]);
    expect(await state()).toEqual(['password', 'off']);
    await ui.click(page, 'Show what I type');
    expect(await ui.eventually(state, ([type]) => type === 'text')).toEqual(['text', 'off']);
    await page.close();
  });

  it('refuses a bad new request without asking the server', async () => {
    const { page } = await ownerPage();
    const before = sent(/^\/api\/owner\/requests$/, 'POST').length;
    await ui.click(page, 'Create link');
    await ui.see(page, 'Enter a reference.');
    await ui.fill(page, 'Reference', '#no');
    await ui.click(page, 'Create link');
    await ui.see(page, 'Use letters without accents');
    await ui.fill(page, 'Reference', '2026-016');
    await ui.click(page, 'Create link');
    await ui.see(page, 'Choose at least one document type.');
    await pause();
    expect(sent(/^\/api\/owner\/requests$/, 'POST')).toHaveLength(before);
    await page.close();
  });

  it('saves the chosen lifetime, and uses a new token after an error', async () => {
    const { page } = await ownerPage();
    const before = sent(/^\/api\/owner\/requests$/, 'POST').length;
    site.owner.intercept = (incoming, response) => {
      if (incoming.method !== 'POST') return false;
      response.writeHead(503).end();
      return true;
    };
    await ui.fill(page, 'Reference', 'three-days');
    await (await ui.field(page, 'Payslip')).click();
    await (await ui.field(page, 'Link lifetime')).select('3');
    await ui.click(page, 'Create link');
    await ui.see(page, 'The server gave an unexpected answer.');
    site.owner.intercept = null;
    await ui.click(page, 'Create link');
    await ui.shownText(page, 'Client link');
    const hashes = sent(/^\/api\/owner\/requests$/, 'POST')
      .slice(before)
      .map((r) => (JSON.parse(r.body.toString()) as { tokenHash: string }).tokenHash);
    expect(hashes).toHaveLength(2);
    expect(hashes[0]).not.toBe(hashes[1]);
    expect(
      await site.api.rows("SELECT expires_at - created_at AS life FROM requests WHERE reference = 'three-days'"),
    ).toEqual([{ life: 3 * DAY_MS }]);
    await page.close();
  });

  it('keeps the shown link out of every form field', async () => {
    const { page } = await ownerPage();
    await ui.fill(page, 'Reference', 'shown-link');
    await (await ui.field(page, 'Payslip')).click();
    await ui.click(page, 'Create link');
    const link = await ui.shownText(page, 'Client link');
    expect(link).toContain('/u#');
    expect(await fieldValues(page)).not.toContain(new URL(link).hash.slice(1, 44));
    await page.close();
  });

  it('shows expired and unfinished requests with what they still offer', async () => {
    for (const reference of ['state-expired', 'state-deleting']) {
      const created = await request(reference);
      const file = await realSealed({
        publicKey: keyPair.publicKey,
        requestId: created.id,
        name: `${reference}.pdf`,
        type: 'application/pdf',
        data: text('made-up sample'),
      });
      await site.api.uploadFile(created.token, file);
    }
    const set = (change: string, reference: string) =>
      site.api.db.prepare(`UPDATE requests SET ${change} WHERE reference = ?`).bind(reference).run();
    await set('expires_at = 1', 'state-expired');
    await set("status = 'deleting'", 'state-deleting');

    const { page } = await ownerPage();
    await ui.see(page, 'state-expired.pdf');
    await ui.see(page, 'state-deleting.pdf');
    const expired = await card(page, 'state-expired');
    expect(expired.text).toContain('State: Expired');
    // The files of an expired link stay until the deletion date, so they can still be downloaded.
    expect(expired.buttons).toEqual(['Download', 'Delete']);
    const deleting = await card(page, 'state-deleting');
    expect(deleting.text).toContain('State: Deletion not finished');
    expect(deleting.buttons).toEqual(['Delete']);
    await page.close();
  });

  it('warns about requests that are still there after their deletion date', async () => {
    const WARNING =
      'Automatic deletion is late. Delete the overdue requests yourself, then check the cleanup job in Cloudflare.';
    await request('overdue-open');
    await request('overdue-deleting');
    const set = (change: string, reference: string) =>
      site.api.db.prepare(`UPDATE requests SET ${change} WHERE reference = ?`).bind(reference).run();

    const { page } = await ownerPage();
    await ui.see(page, 'overdue-open');
    expect(await ui.textOf(page)).not.toContain(WARNING);
    expect((await card(page, 'overdue-open')).text).toContain('Deleted automatically by:');

    // A deleting request alone is enough for the warning.
    await set("delete_at = 1, status = 'deleting'", 'overdue-deleting');
    await ui.click(page, 'Refresh');
    await ui.see(page, WARNING);
    expect((await card(page, 'overdue-deleting')).text).toContain('State: Deletion not finished');
    expect(await ui.textOf(page)).not.toContain('Deletion overdue');

    await set('delete_at = 1', 'overdue-open');
    await ui.click(page, 'Refresh');
    await ui.see(page, 'State: Deletion overdue');
    expect((await card(page, 'overdue-open')).buttons).toEqual(['Delete']);
    const shown = await ui.textOf(page);
    expect(shown.indexOf(WARNING)).toBeLessThan(shown.indexOf('overdue-open'));

    await site.api.db.prepare("DELETE FROM requests WHERE reference LIKE 'overdue-%'").run();
    await page.close();
  });

  it('says that an unfinished upload was removed automatically', async () => {
    await site.api.db
      .prepare("INSERT INTO events (at, type, actor) VALUES (?, 'file-failed', 'system')")
      .bind(Date.now())
      .run();
    const { page } = await ownerPage();
    const newest = await page.$eval('section:last-of-type li', (li) => (li as HTMLElement).innerText);
    expect(newest.split('\n').slice(1)).toEqual(['Unfinished upload removed automatically']);
    await page.close();
  });

  it('says that an upload by the client failed', async () => {
    await site.api.db
      .prepare("INSERT INTO events (at, type, actor) VALUES (?, 'file-failed', 'client')")
      .bind(Date.now())
      .run();
    const { page } = await ownerPage();
    const newest = await page.$eval('section:last-of-type li', (li) => (li as HTMLElement).innerText);
    expect(newest.split('\n').slice(1)).toEqual(['File upload failed by the client']);
    await page.close();
  });

  it('offers no download for a file whose name cannot be opened', async () => {
    const created = await request('unreadable');
    await site.api.uploadFile(created.token);
    const { page } = await ownerPage();
    await ui.see(page, 'File whose name cannot be opened');
    expect((await card(page, 'unreadable')).buttons).toEqual(['Close', 'Delete']);
    await page.close();
  });

  it('closes and deletes while it is locked', async () => {
    await request('while-locked');
    const { page } = await ui.openPage(session, site.owner.origin);
    await ui.click(page, 'Close request while-locked');
    await ui.click(page, 'Close request');
    await ui.see(page, 'The request is closed.');
    await ui.eventually(() => card(page, 'while-locked'), (c) => c.text.includes('State: Closed'));
    expect((await card(page, 'while-locked')).text).toContain('State: Closed');
    await ui.click(page, 'Delete request while-locked');
    await ui.click(page, 'Delete request');
    await ui.see(page, 'The request and its files are deleted.');
    expect(await site.api.rows("SELECT id FROM requests WHERE reference = 'while-locked'")).toEqual([]);
    expect(await ui.textOf(page)).not.toContain('New request');
    await page.close();
  });

  /** A request with one file that the owner can open. */
  async function withFile(reference: string) {
    const created = await request(reference);
    const name = `${reference}.pdf`;
    const file = await realSealed({
      publicKey: keyPair.publicKey,
      requestId: created.id,
      name,
      type: 'application/pdf',
      data: text('made-up sample'),
    });
    await site.api.uploadFile(created.token, file);
    return name;
  }

  it('downloads nothing before the dialog is confirmed', async () => {
    const name = await withFile('not-confirmed');
    const { page } = await ownerPage();
    const before = sent(/^\/api\/owner\/files\//, 'GET').length;
    await ui.click(page, `Download ${name}`);
    await ui.role(page, 'button', 'Cancel');
    await pause();
    expect(sent(/^\/api\/owner\/files\//, 'GET')).toHaveLength(before);
    await ui.click(page, 'Cancel');
    await pause();
    expect(sent(/^\/api\/owner\/files\//, 'GET')).toHaveLength(before);
    await page.close();
  });

  it('leaves the focus where the owner put it during a download', async () => {
    const name = await withFile('typing-meanwhile');
    const { page } = await ownerPage();
    const held = gate();
    site.owner.intercept = async (incoming) => {
      if (incoming.url!.startsWith('/api/owner/files/')) await held.opened;
      return false;
    };
    await ui.click(page, `Download ${name}`);
    await ui.click(page, 'Download file');
    await (await ui.field(page, 'Reference')).focus();
    held.open();
    await ui.downloaded(session, name);
    await ui.see(page, 'The file was saved to your downloads.');
    await pause();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('INPUT');
    site.owner.intercept = null;
    await page.close();
  });

  it('gives the focus back to a button that a click did not focus, as in Safari', async () => {
    await request('dialog-focus');
    const { page } = await ownerPage();
    const opener = await ui.role(page, 'button', 'Delete request dialog-focus');
    // Safari doesn't focus a clicked button. A scripted click doesn't either.
    await (await ui.role(page, 'button', 'Refresh')).focus();
    await opener.evaluate((button) => (button as HTMLButtonElement).click());
    await ui.click(page, 'Cancel');
    await pause();
    expect(await opener.evaluate((button) => document.activeElement === button)).toBe(true);
    await page.close();
  });

  it('keeps the newer list when an older answer arrives late', async () => {
    await request('race-old');
    const { page } = await ownerPage();
    await ui.see(page, 'race-old');
    const held = gate();
    let holding = true;
    site.owner.intercept = async (incoming, response) => {
      if (!holding || incoming.url !== '/api/owner/requests') return false;
      holding = false;
      await held.opened;
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"requests":[],"events":[]}');
      return true;
    };
    await ui.click(page, 'Refresh');
    await ui.eventually(() => holding, (still) => !still);
    await request('race-new');
    await ui.click(page, 'Refresh');
    await ui.see(page, 'race-new');
    held.open();
    await pause();
    expect(await ui.textOf(page)).toContain('race-new');
    site.owner.intercept = null;
    await page.close();
  });

  it('shows and announces when the list was last updated', async () => {
    const { page } = await ownerPage();
    const shown = async () => /Last updated at (\d\d:\d\d:\d\d)/.exec(await ui.textOf(page))?.[1];
    const first = await shown();
    expect(first).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await ui.click(page, 'Refresh');
    const second = await ui.eventually(shown, (time) => time !== first);
    expect(second).not.toBe(first);
    await ui.see(page, `List updated at ${second}.`);
    await page.close();
  });

  it('says who did what in the log', async () => {
    await site.api.db.prepare("INSERT INTO events (at, type, actor) VALUES (?, 'request-deleted', 'system')").bind(Date.now()).run();
    const created = await request('log-words');
    await site.api.uploadFile(created.token);
    const { page } = await ownerPage();
    await ui.see(page, 'Request created by you');
    await ui.see(page, 'File received by the client');
    await ui.see(page, 'Request deleted automatically');
    await page.close();
  });
});

describe('the client page', () => {
  async function clientPage(link: string) {
    const watched = await ui.openPage(session, link);
    await ui.see(watched.page, 'Choose files to send');
    return watched;
  }

  it('reports a damaged link', async () => {
    const { page } = await ui.openPage(session, `${site.client.origin}/u#damaged`);
    await ui.see(page, 'This link is incomplete or damaged.');
    await ui.see(page, 'send you a new link');
    expect(await page.$$('input')).toEqual([]);
    await page.close();
  });

  it('says the same for a closed and an unknown link', async () => {
    const closed = await request('closed-link');
    expect((await site.api.owner('POST', `/api/owner/requests/${closed.id}/close`)).status).toBe(200);
    const unknown = `${site.client.origin}/u#${'A'.repeat(43)}.${closed.link.split('.').pop()}`;
    const seen: string[] = [];
    for (const link of [closed.link, unknown]) {
      const { page } = await ui.openPage(session, link);
      await ui.see(page, 'This link is not available.');
      await ui.see(page, 'send you a new link');
      seen.push(await ui.textOf(page));
      await page.close();
    }
    expect(seen[0]).toBe(seen[1]);
  });

  it('keeps the count of arrived files when the link stops working', async () => {
    const created = await request('closed-midway');
    const { page } = await clientPage(created.link);
    await ui.chooseFiles(page, session.file('first.txt', 'made-up sample'));
    await ui.click(page, 'Send 1 file');
    await ui.see(page, '1 file arrived.');
    await ui.chooseFiles(page, session.file('second.txt', 'made-up sample'));
    expect((await site.api.owner('POST', `/api/owner/requests/${created.id}/close`)).status).toBe(200);
    await ui.click(page, 'Send 1 file');
    await ui.see(page, 'Sending stopped. This link is not available.');
    await ui.see(page, 'send you a new one');
    await ui.see(page, '1 file arrived.');
    expect(await page.$$('input, button')).toEqual([]);
    await page.close();
  });

  it('shows a hostile file name cleaned', async () => {
    const created = await request('client-hostile');
    const { page } = await clientPage(created.link);
    // Windows allows no such name on disk, so the file is made in the page.
    await (await ui.field(page, 'Choose files to send')).evaluate((input) => {
      const files = new DataTransfer();
      for (const content of ['made-up sample', '']) {
        files.items.add(new File([content], '..\\..\\<img src=x onerror=alert(1)>\u202Efdp.exe'));
      }
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const cleaned = '_..__img src=x onerror=alert(1)_fdp.exe';
    await ui.see(page, `${cleaned} was not added: it is empty.`);
    await ui.see(page, `${cleaned} (less than 0.1 MB)`);
    expect(await ui.textOf(page)).not.toContain('\u202E');
    expect(await page.$$('img')).toEqual([]);
    await page.close();
  });

  /** Sends one file while the proxy answers in the server's place, and expects it not to count. */
  async function notCounted(reference: string, message: string, intercept: ui.Intercept) {
    const created = await request(reference);
    const { page } = await clientPage(created.link);
    await ui.chooseFiles(page, session.file('sample.txt', 'made-up sample'));
    site.client.intercept = intercept;
    await ui.click(page, 'Send 1 file');
    await ui.see(page, `Not sent. ${message}`);
    await ui.see(page, 'No files have arrived.');
    site.client.intercept = null;
    await page.close();
  }
  const UNEXPECTED = 'The server gave an unexpected answer. Try again later.';
  const received = (response: Parameters<ui.Intercept>[1], id: string) =>
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, receivedAt: Date.now() }));

  it('does not count an answer that came after a redirect', async () => {
    let id = '';
    let followed = 0;
    await notCounted('redirected', UNEXPECTED, (incoming, response) => {
      if (incoming.url === '/elsewhere') {
        followed += 1;
        received(response, id);
      } else if (incoming.method === 'PUT') {
        id = incoming.url!.split('/').pop()!;
        response.writeHead(307, { location: '/elsewhere' }).end();
      } else return false;
      return true;
    });
    // The browser did follow it, so the page's own check is what refused the answer.
    expect(followed).toBe(1);
  });

  it('does not count an answer about another file', async () => {
    await notCounted('other-id', UNEXPECTED, (incoming, response) => {
      if (incoming.method !== 'PUT') return false;
      received(response, randomUUID());
      return true;
    });
  });

  it('does not count a refused upload, and says why', async () => {
    await notCounted('refused', 'The upload failed. Start it again.', (incoming, response) => {
      if (incoming.method !== 'PUT') return false;
      response
        .writeHead(422, { 'content-type': 'application/json' })
        .end('{"error":"upload-failed","message":"The upload failed. Start it again."}');
      return true;
    });
  });

  it('does not count an error answer that looks like a success', async () => {
    await notCounted('error-status', UNEXPECTED, (incoming, response) => {
      if (incoming.method !== 'PUT') return false;
      const id = incoming.url!.split('/').pop()!;
      response
        .writeHead(500, { 'content-type': 'application/json' })
        .end(JSON.stringify({ id, receivedAt: Date.now() }));
      return true;
    });
  });

  it('gives fixed text for an unexpected error page', async () => {
    await notCounted('error-page', UNEXPECTED, (incoming, response) => {
      if (incoming.method !== 'POST') return false;
      response.writeHead(500, { 'content-type': 'text/html' }).end('<h1>internal detail</h1>');
      return true;
    });
  });

  it('stops when the storage is full', async () => {
    await stopsAll('storage', 'Sending stopped. The storage is full.', async () => {
      await site.api.db.prepare('UPDATE usage SET total_bytes = ?').bind(MAX_TOTAL_BYTES).run();
    });
    await site.api.db.prepare('UPDATE usage SET total_bytes = (SELECT COALESCE(SUM(size), 0) FROM files)').run();
  });

  it('shows a general view for an unexpected error, not its text', async () => {
    const created = await request('broken-page');
    const watched = await clientPage(created.link);
    const { page } = watched;
    await page.evaluate(() => {
      Object.defineProperty(File.prototype, 'size', {
        get: () => {
          throw new Error('internal detail');
        },
      });
    });
    await ui.chooseFiles(page, session.file('sample.txt', 'made-up sample'));
    await ui.see(page, 'Something went wrong');
    expect(await ui.textOf(page)).not.toContain('internal detail');
    expect([watched.console, watched.errors]).toEqual([[], []]);
    await page.close();
  });

  it('loads again when the part after # changes', async () => {
    const first = await request('first-link');
    const second = await request('second-link');
    const { page } = await clientPage(first.link);
    await page.evaluate((hash) => (location.hash = hash), new URL(second.link).hash);
    await ui.see(page, 'Request second-link');
    await page.close();
  });

  it('refuses empty, too large and surplus files by name', async () => {
    const created = await request('refusals');
    for (let i = 0; i < MAX_FILES_PER_REQUEST - 1; i++) await site.api.uploadFile(created.token);
    const { page } = await clientPage(created.link);
    await ui.chooseFiles(
      page,
      session.file('empty.txt', ''),
      session.file('too-large.bin', new Uint8Array(26_214_401)),
      session.file('fits.txt', 'made-up sample'),
      session.file('surplus.txt', 'made-up sample'),
    );
    await ui.see(page, 'empty.txt was not added: it is empty.');
    await ui.see(page, 'too-large.bin was not added: it is over 25 MB.');
    await ui.see(page, 'surplus.txt was not added: this request cannot take more files.');
    await ui.click(page, 'Remove fits.txt');
    await ui.gone(page, 'Remove');
    await page.close();
  });

  it('sends a file again after a lost connection, with a new id', async () => {
    const created = await request('lost-connection');
    const { page } = await clientPage(created.link);
    site.client.intercept = (incoming) => {
      if (incoming.method !== 'PUT') return false;
      incoming.socket.destroy();
      return true;
    };
    const before = sent(/^\/api\/u\/files$/, 'POST').length;
    await ui.chooseFiles(page, session.file('lost.txt', 'made-up sample'));
    await ui.click(page, 'Send 1 file');
    await ui.see(page, 'Not sent. No connection to the server.');
    await ui.see(page, 'No files have arrived.');
    site.client.intercept = null;
    await ui.click(page, 'Send 1 file');
    await ui.see(page, '1 file arrived. You can close this page.');
    const reservations = sent(/^\/api\/u\/files$/, 'POST')
      .slice(before)
      .map((r) => JSON.parse(r.body.toString()) as { id: string; enc: string });
    expect(reservations).toHaveLength(2);
    expect(reservations[0]!.id).not.toBe(reservations[1]!.id);
    expect(reservations[0]!.enc).not.toBe(reservations[1]!.enc);
    await page.close();
  });

  it('asks before the page is closed only while files are being sent', async () => {
    const created = await request('closing');
    const { page } = await clientPage(created.link);
    const asks = () =>
      page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    site.client.intercept = async (incoming) => {
      if (incoming.method === 'PUT') await held;
      return false;
    };
    await ui.chooseFiles(page, session.file('held.txt', 'made-up sample'));
    expect(await asks()).toBe(false);
    await ui.click(page, 'Send 1 file');
    await ui.see(page, 'Sending');
    expect(await asks()).toBe(true);
    release();
    await ui.see(page, '1 file arrived.');
    expect(await asks()).toBe(false);
    site.client.intercept = null;
    await page.close();
  });

  /** Two files are chosen, and the first one meets a failure that would hit both. */
  async function stopsAll(reference: string, message: string, arrange: (token: string) => Promise<void>) {
    const created = await request(reference);
    const { page } = await clientPage(created.link);
    await ui.chooseFiles(page, session.file('one.txt', 'made-up sample'), session.file('two.txt', 'made-up sample'));
    await arrange(created.token);
    const before = sent(/^\/api\/u\/files$/, 'POST').length;
    await ui.click(page, 'Send 2 files');
    await ui.see(page, message);
    await ui.see(page, 'No files have arrived.');
    expect((await ui.textOf(page)).split(message)).toHaveLength(2);
    expect(await ui.textOf(page)).toContain('Waiting');
    // Only the browser's own reservations count, and the second file was never tried.
    expect(sent(/^\/api\/u\/files$/, 'POST').length - before).toBe(1);
    await page.close();
  }

  it('stops at a full request', async () => {
    await stopsAll('full', 'Sending stopped. This request cannot take more files.', async (token) => {
      for (let i = 0; i < MAX_FILES_PER_REQUEST; i++) {
        expect((await site.api.reserve(token, fakeSealed())).status).toBe(201);
      }
    });
  });

  it('stops at the daily limit of the service', async () => {
    const day = Math.floor(Date.now() / DAY_MS);
    await stopsAll('daily', 'Sending stopped. The daily upload limit has been reached.', async () => {
      await site.api.db.prepare('UPDATE usage SET day = ?, uploads_today = ?').bind(day, MAX_UPLOADS_PER_DAY).run();
    });
    await site.api.db.prepare('UPDATE usage SET uploads_today = 0').run();
  });

  it('stops at too many requests, answered with a page instead of JSON', async () => {
    const message =
      "Sending stopped. The service is getting too many requests. Wait a minute and try again. If that doesn't help, try again tomorrow.";
    await stopsAll('daily-html', message, async () => {
      site.client.intercept = (incoming, response) => {
        if (incoming.method !== 'POST') return false;
        response.writeHead(429, { 'content-type': 'text/html' }).end(`<h1>Error ${randomUUID()}</h1>`);
        return true;
      };
    });
    site.client.intercept = null;
  });

  it('gives a clear message in a browser without Web Crypto', async () => {
    const created = await request('no-crypto');
    const { page } = await ui.openPage(session);
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(Crypto.prototype, 'subtle', { get: () => undefined });
    });
    await page.goto(created.link);
    await ui.see(page, 'This browser cannot encrypt files');
    expect(await page.$$('input')).toEqual([]);
    await page.close();
  });
});

describe('first-time setup', () => {
  let fresh: ui.Site;
  beforeAll(async () => {
    fresh = await ui.startSite();
  });
  afterAll(() => fresh?.stop());

  const savedKeys = () => fresh.api.rows('SELECT salt, nonce, ciphertext FROM owner_key');

  /** A new setup, up to the field where the shown code is typed. */
  async function toTyping() {
    fresh.owner.intercept = null;
    await fresh.api.db.prepare('DELETE FROM owner_key').run();
    const { page } = await ui.openPage(session, fresh.owner.origin);
    await ui.click(page, 'Create my recovery code');
    // Nothing was clicked with the keyboard, so the new heading has the focus but no outline.
    const heading = await page.evaluate(() => [
      document.activeElement!.textContent,
      getComputedStyle(document.activeElement!).outlineStyle,
    ]);
    expect(heading).toEqual(['Save your recovery code', 'none']);
    const code = await ui.shownText(page, 'Your recovery code');
    expect(await fieldValues(page)).not.toContain(code.slice(0, 5));
    await ui.click(page, 'I have saved it');
    return { page, code };
  }

  async function submit(page: Page, typed: string) {
    await ui.fill(page, 'Recovery code', typed);
    await ui.click(page, 'Check the code and save my key');
  }

  it('saves nothing for a wrong code', async () => {
    const { page } = await toTyping();
    await submit(page, (await createOwnerKey()).recoveryCode);
    await ui.see(page, 'The key could not be unlocked.');
    await pause();
    expect(await savedKeys()).toEqual([]);
    expect(await ui.textOf(page)).not.toContain('New request');
    await page.close();
  });

  it('finishes when an earlier answer got lost', async () => {
    const { page, code } = await toTyping();
    fresh.owner.intercept = async (incoming) => {
      if (incoming.method !== 'POST') return false;
      // The key is saved, and the answer never arrives.
      await fresh.api.owner('POST', '/api/owner/key', JSON.parse(fresh.log.at(-1)!.body.toString()));
      incoming.socket.destroy();
      return true;
    };
    await submit(page, code);
    await ui.see(page, 'Keep your recovery code: it may already be in use.');
    expect(await savedKeys()).toHaveLength(1);
    fresh.owner.intercept = null;
    await ui.click(page, 'Check the code and save my key');
    await ui.see(page, 'New request');
    expect(await ui.textOf(page)).not.toContain('A key already exists');
    await page.close();
  });

  it('keeps the code when the saved key cannot be read', async () => {
    const { page, code } = await toTyping();
    await fresh.saveKey();
    fresh.owner.intercept = (incoming, response) => {
      if (incoming.method !== 'GET' || incoming.url !== '/api/owner/key') return false;
      response.writeHead(503).end();
      return true;
    };
    await submit(page, code);
    await ui.see(page, 'it could not be read. Keep your recovery code');
    expect(await ui.textOf(page)).not.toContain('is not used');
    // Another try is possible, and this time the two keys are compared.
    fresh.owner.intercept = null;
    await ui.click(page, 'Check the code and save my key');
    await ui.see(page, 'A key has already been saved, perhaps in another tab.');
    await page.close();
  });

  it('drops the new key when another one was saved meanwhile', async () => {
    const { page, code } = await toTyping();
    await fresh.saveKey();
    await submit(page, code);
    await ui.see(page, 'A key has already been saved, perhaps in another tab.');
    await ui.see(page, 'Reload the page.');
    expect(await ui.textOf(page)).not.toContain('New request');
    await page.close();
  });
});

describe('what the client is told before sending', () => {
  /** The page's text above the send button. */
  async function beforeSending(link: string) {
    const { page } = await ui.openPage(session, link);
    await ui.chooseFiles(page, session.file('sample.txt', 'made-up sample'));
    await ui.see(page, 'Send 1 file');
    const shown = await ui.textOf(page);
    await page.close();
    return shown.slice(0, shown.indexOf('Send 1 file'));
  }

  it('says why the documents are asked for', async () => {
    const { link } = await request('told-why');
    expect(await beforeSending(link)).toContain(`${ui.RECIPIENT_NAME} asks for these documents to do its work for you:`);
  });

  it('says when the files are deleted at the latest, as the server gives it', async () => {
    const created = await request('told-when');
    // Not the usual 7 days after the expiry, so the page can't have worked it out itself.
    const deleteAt = created.expiresAt + 3 * DAY_MS;
    await site.api.db.prepare('UPDATE requests SET delete_at = ? WHERE id = ?').bind(deleteAt, created.id).run();
    expect(await beforeSending(created.link)).toContain(`The files are deleted on ${formatDate(deleteAt)} at the latest.`);
  });
});

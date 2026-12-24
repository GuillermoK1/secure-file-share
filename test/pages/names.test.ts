import { describe, expect, it } from 'vitest';
import { formatDate, formatSize } from '../../src/pages/shared/format';
import { messageOf } from '../../src/pages/shared/http';
import { cleanName, isUsualType } from '../../src/pages/shared/names';
import { CryptoError } from '../../src/shared/crypto/errors';

describe('cleanName', () => {
  it.each([
    ['sample.pdf', 'sample.pdf'],
    ['cafe\u0301.pdf', 'caf\u00e9.pdf'],
    ['a\u0000b\u0007c\u009f.txt', 'abc.txt'],
    ['invoice\u202Efdp.exe', 'invoicefdp.exe'],
    ['\u200Ba\u00AD\uFEFF\u2066b\u2069\u3164.txt', 'ab.txt'],
    ['a/b\\c:d*e?f"g<h>i|j', 'a_b_c_d_e_f_g_h_i_j'],
    ['  .. secret.txt .. ', 'secret.txt'],
    ['../../etc/passwd', '_.._etc_passwd'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['Com1.tar.gz', '_Com1.tar.gz'],
    ['LPT¹', '_LPT¹'],
    ['console.txt', 'console.txt'],
    ['', 'file'],
    [' . . ', 'file'],
    ['\u202E\u200F', 'file'],
  ])('turns %j into %j', (raw, cleaned) => {
    expect(cleanName(raw)).toBe(cleaned);
  });

  it('keeps at most 120 characters and a short ending', () => {
    expect(cleanName(`${'a'.repeat(200)}.pdf`)).toBe(`${'a'.repeat(116)}.pdf`);
    expect(cleanName(`${'a'.repeat(200)}.abcdefghij`)).toBe(`${'a'.repeat(109)}.abcdefghij`);
    expect(cleanName(`${'a'.repeat(200)}.abcdefghijk`)).toBe('a'.repeat(120));
  });

  it('cuts no character in half', () => {
    const cleaned = cleanName(`${'😀'.repeat(200)}.png`);
    expect(Array.from(cleaned)).toHaveLength(120);
    expect(cleaned).toBe(`${'😀'.repeat(116)}.png`);
    expect(cleaned).not.toMatch(/\p{Cs}/u);
  });

  it('knows usual document and picture types', () => {
    for (const name of ['a.pdf', 'b.JPG', 'c.docx']) expect(isUsualType(name)).toBe(true);
    for (const name of ['a.exe', 'b.pdf.js', 'c.html', 'd.svg', 'e.docm', 'pdf', 'f.zip']) {
      expect(isUsualType(name)).toBe(false);
    }
  });
});

describe('formatting', () => {
  it('writes dates in words', () => {
    expect(formatDate(new Date(2026, 11, 31, 14, 30).getTime())).toBe('31 December 2026, 14:30');
    expect(formatDate(new Date(2027, 0, 1, 0, 5).getTime())).toBe('1 January 2027, 00:05');
  });

  it('writes sizes in MB', () => {
    expect(formatSize(26_214_400)).toBe('25 MB');
    expect(formatSize(1_572_864)).toBe('1.5 MB');
    expect(formatSize(14)).toBe('less than 0.1 MB');
    expect(formatSize(0)).toBe('0 MB');
  });
});

describe('messageOf', () => {
  it('never shows the text of an unexpected error', () => {
    for (const unexpected of [new Error('internal detail'), new TypeError('internal detail'), 'internal detail', null]) {
      expect(messageOf(unexpected)).toBe('Something went wrong. Reload the page and try again.');
    }
    const known = new CryptoError('file-open');
    expect(messageOf(known)).toBe(known.message);
  });
});

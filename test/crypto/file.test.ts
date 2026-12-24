import { createHash, randomUUID } from 'node:crypto';
import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { encryptFile, openFile, openFileInfo, sealedSize, type SealedFile } from '../../src/shared/crypto/file';
import { expectCode, flip } from './helpers';

const curve = { name: 'ECDH', namedCurve: 'P-256' } as const;
const requestId = randomUUID();
const fileId = randomUUID();
const name = 'sample-payslip.pdf';
const type = 'application/pdf';
const data = new TextEncoder().encode('Made-up sample contents. '.repeat(40));

const newPair = () => crypto.subtle.generateKey(curve, false, ['deriveBits']);

let keyPair: CryptoKeyPair;
let sealed: SealedFile;

beforeAll(async () => {
  keyPair = await newPair();
  sealed = await encrypt();
});

function encrypt(contents: ArrayBuffer | Uint8Array = data, fileName = name) {
  return encryptFile({ publicKey: keyPair.publicKey, requestId, fileId, name: fileName, type, data: contents });
}

function open(changes: Partial<Parameters<typeof openFile>[0]> = {}) {
  const { enc, sealedInfo, sealedData } = sealed;
  return openFile({ keyPair, requestId, fileId, enc, sealedInfo, sealedData, ...changes });
}

async function roundTrip(contents: ArrayBuffer | Uint8Array, expected: Uint8Array, fileName = name) {
  const result = await encrypt(contents, fileName);
  const opened = await openFile({ keyPair, requestId, fileId, ...result });
  expect(opened.name).toBe(fileName);
  expect(opened.type).toBe(type);
  expect(opened.data.byteLength).toBe(expected.byteLength);
  expect(Buffer.from(opened.data).equals(expected)).toBe(true);
  expect(result.sealedData.byteLength).toBe(sealedSize(expected.byteLength));
  expect(result.enc.byteLength).toBe(65);
  expect(result.sha256).toBe(createHash('sha256').update(result.sealedData).digest('hex'));
}

describe('round trip', () => {
  it('empty file', () => roundTrip(new ArrayBuffer(0), new Uint8Array(0)));
  it('one byte', () => roundTrip(new Uint8Array([7]), new Uint8Array([7])));
  it('view with an offset into a bigger buffer', async () => {
    const big = Uint8Array.from({ length: 100 }, (_, i) => i);
    const view = big.subarray(10, 30);
    await roundTrip(view, new Uint8Array(view));
  });
  it('non-ASCII name', () => roundTrip(data, data, 'nómina-Ω-文件-🗎.pdf'));
  it('25 MiB', async () => {
    const large = new Uint8Array(26_214_400);
    for (let offset = 0; offset < large.length; offset += 65_536) {
      crypto.getRandomValues(large.subarray(offset, offset + 65_536));
    }
    await roundTrip(large.buffer, large);
  }, 60_000);

  it('accepts sealed parts that are views with an offset', async () => {
    const shifted = (bytes: Uint8Array) => {
      const big = new Uint8Array(bytes.length + 6);
      big.set(bytes, 3);
      return big.subarray(3, 3 + bytes.length);
    };
    const opened = await open({
      enc: shifted(sealed.enc),
      sealedInfo: shifted(sealed.sealedInfo),
      sealedData: shifted(sealed.sealedData),
    });
    expect(Buffer.from(opened.data).equals(data)).toBe(true);
  });

  it('shows the name without the contents', async () => {
    const { enc, sealedInfo } = sealed;
    expect(await openFileInfo({ keyPair, requestId, fileId, enc, sealedInfo })).toEqual({ name, type });
  });

  it('gives different output each time', async () => {
    const other = await encrypt();
    for (const part of ['enc', 'sealedInfo', 'sealedData'] as const) {
      expect(Buffer.from(other[part]).equals(sealed[part])).toBe(false);
    }
    expect(other.sha256).not.toBe(sealed.sha256);
  });

  it('computes sealed sizes', () => {
    expect(sealedSize(0)).toBe(16);
    expect(sealedSize(26_214_400)).toBe(26_214_416);
  });
});

describe('tampering', () => {
  it.each([0, 40])('changed byte %i of enc', (index) =>
    expectCode(() => open({ enc: flip(sealed.enc, index) }), 'file-open'),
  );

  it('changed byte in sealedInfo', async () => {
    const sealedInfo = flip(sealed.sealedInfo, 3);
    await expectCode(() => open({ sealedInfo }), 'file-open');
    await expectCode(() => openFileInfo({ keyPair, requestId, fileId, enc: sealed.enc, sealedInfo }), 'file-open');
  });

  it.each([
    ['start', () => 0],
    ['middle', () => Math.floor(data.length / 2)],
    ['tag', () => sealed.sealedData.length - 1],
  ])('changed byte at the %s of sealedData', (_, index) =>
    expectCode(() => open({ sealedData: flip(sealed.sealedData, index()) }), 'file-open'),
  );

  it('truncated data', async () => {
    for (const length of [sealed.sealedData.length - 1, 15, 0]) {
      await expectCode(() => open({ sealedData: sealed.sealedData.slice(0, length) }), 'file-open');
    }
    await expectCode(() => open({ sealedInfo: sealed.sealedInfo.slice(0, -1) }), 'file-open');
    await expectCode(() => open({ enc: sealed.enc.slice(0, -1) }), 'file-open');
  });

  it('extended data', async () => {
    const extend = (bytes: Uint8Array) => new Uint8Array([...bytes, 0]);
    await expectCode(() => open({ sealedData: extend(sealed.sealedData) }), 'file-open');
    await expectCode(() => open({ sealedInfo: extend(sealed.sealedInfo) }), 'file-open');
    await expectCode(() => open({ enc: extend(sealed.enc) }), 'file-open');
  });

  it('wrong key', async () => {
    const other = await newPair();
    await expectCode(() => open({ keyPair: other }), 'file-open');
  });

  it('another requestId', () => expectCode(() => open({ requestId: randomUUID() }), 'file-open'));
  it('another fileId', () => expectCode(() => open({ fileId: randomUUID() }), 'file-open'));

  it('parts taken from another file of the same request', async () => {
    const other = await encrypt();
    await expectCode(() => open({ sealedInfo: other.sealedInfo }), 'file-open');
    await expectCode(() => open({ sealedData: other.sealedData }), 'file-open');
  });

  it('sealedInfo and sealedData exchanged', () =>
    expectCode(() => open({ sealedInfo: sealed.sealedData, sealedData: sealed.sealedInfo }), 'file-open'));
});

describe('bad input', () => {
  it('rejects ids that are not lowercase UUIDs', async () => {
    for (const bad of ['', 'abc', requestId.toUpperCase(), `{${requestId}}`]) {
      await expectCode(() => open({ requestId: bad }), 'input-invalid');
      await expectCode(() => open({ fileId: bad }), 'input-invalid');
      await expectCode(
        () => encryptFile({ publicKey: keyPair.publicKey, requestId: bad, fileId, name, type, data }),
        'input-invalid',
      );
    }
  });

  it('rejects wrong key types, data types and sizes', async () => {
    const input = { publicKey: keyPair.publicKey, requestId, fileId, name, type, data };
    await expectCode(() => encryptFile({ ...input, publicKey: keyPair.privateKey }), 'input-invalid');
    await expectCode(() => encryptFile({ ...input, data: 'text' as never }), 'input-invalid');
    await expectCode(() => encryptFile({ ...input, name: 1 as never }), 'input-invalid');
    await expectCode(() => open({ enc: null as never }), 'input-invalid');
    await expectCode(() => sealedSize(-1), 'input-invalid');
    await expectCode(() => sealedSize(1.5), 'input-invalid');
  });

  it.each(['not json', 'null', '{"name":"a"}', '{"name":1,"type":"b"}'])(
    'rejects decrypted info %s',
    async (info) => {
      const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
      const sender = await suite.createSenderContext({ recipientPublicKey: keyPair.publicKey });
      const aad = new TextEncoder().encode(`{"version":1,"requestId":"${requestId}","fileId":"${fileId}"}`);
      const sealedInfo = new Uint8Array(await sender.seal(new TextEncoder().encode(info), aad));
      await expectCode(
        () => openFileInfo({ keyPair, requestId, fileId, enc: new Uint8Array(sender.enc), sealedInfo }),
        'file-open',
      );
    },
  );
});

describe('format lock', () => {
  it('opens with @hpke/core and authenticated data written from the spec', async () => {
    const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
    const aad = new TextEncoder().encode(`{"version":1,"requestId":"${requestId}","fileId":"${fileId}"}`);
    const context = await suite.createRecipientContext({ recipientKey: keyPair, enc: sealed.enc });
    const info = await context.open(sealed.sealedInfo, aad);
    expect(new TextDecoder().decode(info)).toBe(`{"name":"${name}","type":"${type}"}`);
    const contents = await context.open(sealed.sealedData, aad);
    expect(Buffer.from(contents).equals(data)).toBe(true);
  });
});

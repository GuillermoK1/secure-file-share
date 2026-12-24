import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256, HpkeError } from '@hpke/core';
import { encodeHex } from './encoding';
import { CryptoError, type CryptoErrorCode } from './errors';

const FORMAT_VERSION = 1;
const TAG_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const suite = new CipherSuite({
  kem: new DhkemP256HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});

type Bytes = ArrayBuffer | Uint8Array;

export interface SealedFile {
  enc: Uint8Array<ArrayBuffer>;
  sealedInfo: Uint8Array<ArrayBuffer>;
  sealedData: Uint8Array<ArrayBuffer>;
  /** SHA-256 of sealedData, as lowercase hex. */
  sha256: string;
}

export interface FileInfo {
  name: string;
  type: string;
}

interface OpenInfoInput {
  keyPair: CryptoKeyPair;
  requestId: string;
  fileId: string;
  enc: Bytes;
  sealedInfo: Bytes;
}

export function sealedSize(plainSize: number): number {
  if (!Number.isSafeInteger(plainSize) || plainSize < 0) throw new CryptoError('input-invalid');
  return plainSize + TAG_BYTES;
}

function authenticatedData(requestId: string, fileId: string): ArrayBuffer {
  for (const id of [requestId, fileId]) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new CryptoError('input-invalid');
  }
  // The key order is part of the format.
  return new TextEncoder().encode(JSON.stringify({ version: FORMAT_VERSION, requestId, fileId })).buffer;
}

function checkKey(key: CryptoKey | undefined, type: 'public' | 'private'): void {
  const algorithm = key?.algorithm as Partial<EcKeyAlgorithm> | undefined;
  if (key?.type !== type || algorithm?.name !== 'ECDH' || algorithm.namedCurve !== 'P-256') {
    throw new CryptoError('input-invalid');
  }
}

/** A buffer or a whole-buffer view is passed on as it is. The library copies only partial views. */
function asInput(data: Bytes): ArrayBuffer | Uint8Array {
  if (data instanceof ArrayBuffer) return data;
  if (!(data instanceof Uint8Array)) throw new CryptoError('input-invalid');
  const { buffer } = data;
  return buffer instanceof ArrayBuffer && data.byteLength === buffer.byteLength ? buffer : data;
}

async function orFail<T>(code: CryptoErrorCode, operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof HpkeError) throw new CryptoError(code);
    throw error;
  }
}

export async function encryptFile(input: {
  publicKey: CryptoKey;
  requestId: string;
  fileId: string;
  name: string;
  type: string;
  data: Bytes;
}): Promise<SealedFile> {
  const { publicKey, requestId, fileId, name, type } = input;
  checkKey(publicKey, 'public');
  const aad = authenticatedData(requestId, fileId);
  if (typeof name !== 'string' || typeof type !== 'string') throw new CryptoError('input-invalid');
  const data = asInput(input.data);

  const sender = await suite.createSenderContext({ recipientPublicKey: publicKey });
  // Order matters: the info is message 0 and the contents are message 1.
  const sealedInfo = await sender.seal(new TextEncoder().encode(JSON.stringify({ name, type })), aad);
  const sealedData = await sender.seal(data, aad);
  const digest = await crypto.subtle.digest('SHA-256', sealedData);

  return {
    enc: new Uint8Array(sender.enc),
    sealedInfo: new Uint8Array(sealedInfo),
    sealedData: new Uint8Array(sealedData),
    sha256: encodeHex(new Uint8Array(digest)),
  };
}

function readInfo(plaintext: ArrayBuffer): FileInfo {
  let info: unknown;
  try {
    info = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    throw new CryptoError('file-open');
  }
  const { name, type } = (info ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || typeof type !== 'string') throw new CryptoError('file-open');
  return { name, type };
}

async function startOpening(input: OpenInfoInput) {
  const { keyPair, requestId, fileId } = input;
  checkKey(keyPair?.publicKey, 'public');
  checkKey(keyPair?.privateKey, 'private');
  const aad = authenticatedData(requestId, fileId);
  const enc = asInput(input.enc);
  const sealedInfo = asInput(input.sealedInfo);

  // The whole pair: with a lone private key, the library would need it to be exportable.
  const context = await orFail('file-open', suite.createRecipientContext({ recipientKey: keyPair, enc }));
  const info = readInfo(await orFail('file-open', context.open(sealedInfo, aad)));
  return { context, aad, info };
}

/**
 * Opens the name and type only.
 * The returned name is hostile text chosen by the sender: the page must clean it before saving.
 */
export async function openFileInfo(input: OpenInfoInput): Promise<FileInfo> {
  return (await startOpening(input)).info;
}

/**
 * The returned name is hostile text chosen by the sender: the page must clean it before saving.
 */
export async function openFile(
  input: OpenInfoInput & { sealedData: Bytes },
): Promise<FileInfo & { data: Uint8Array<ArrayBuffer> }> {
  const sealedData = asInput(input.sealedData);
  const { context, aad, info } = await startOpening(input);
  const data = await orFail('file-open', context.open(sealedData, aad));
  return { ...info, data: new Uint8Array(data) };
}

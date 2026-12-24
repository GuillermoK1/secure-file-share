import { expect } from 'vitest';
import { CryptoError, type CryptoErrorCode } from '../../src/shared/crypto/errors';

export async function rejection(action: () => unknown): Promise<CryptoError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(CryptoError);
    return error as CryptoError;
  }
  throw new Error('Expected a CryptoError, but nothing was thrown');
}

export async function expectCode(action: () => unknown, code: CryptoErrorCode): Promise<void> {
  expect((await rejection(action)).code).toBe(code);
}

export function flip(bytes: Uint8Array, index: number): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes);
  copy[index] = copy[index]! ^ 1;
  return copy;
}

/** Changes the first character, which keeps a base64url string canonical. */
export function changeFirst(text: string): string {
  return (text.startsWith('A') ? 'B' : 'A') + text.slice(1);
}

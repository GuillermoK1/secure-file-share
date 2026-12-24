import { CryptoError } from '../../shared/crypto/errors';

export const NO_CONNECTION = 'No connection to the server. Check your internet connection and try again.';
export const UNEXPECTED = 'The server gave an unexpected answer. Try again later.';
export const DAILY_LIMIT = 'The service has reached its daily limit. Try again tomorrow.';
const UNKNOWN = 'Something went wrong. Reload the page and try again.';

/** An error whose message is safe to show. */
export class Failure extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'Failure';
  }
}

export function messageOf(error: unknown): string {
  return error instanceof CryptoError || error instanceof Failure ? error.message : UNKNOWN;
}

export async function send(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(path, { ...init, cache: 'no-store', credentials: 'same-origin', redirect: 'manual' });
  } catch {
    throw new Failure(NO_CONNECTION);
  }
}

/** The API's own message, or fixed text: Cloudflare can answer with a page of its own. */
export function refusal(status: number, text: string): Failure {
  try {
    const { error, message } = JSON.parse(text) as Record<string, unknown>;
    if (typeof error === 'string' && typeof message === 'string') return new Failure(message, error, status);
  } catch {
    // Not JSON.
  }
  if (status === 429) return new Failure(DAILY_LIMIT, 'daily-limit', status);
  return new Failure(UNEXPECTED, undefined, status);
}

/** The body of a successful answer, checked for the fields the page is going to use. */
export async function readJson<T>(
  response: Response,
  status: number,
  isExpected: (body: Record<string, unknown>) => boolean,
): Promise<T> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new Failure(NO_CONNECTION);
  }
  if (response.status !== status) throw refusal(response.status, text);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Failure(UNEXPECTED);
  }
  if (typeof body !== 'object' || body === null || !isExpected(body as Record<string, unknown>)) {
    throw new Failure(UNEXPECTED);
  }
  return body as T;
}

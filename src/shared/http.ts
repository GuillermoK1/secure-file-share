import type * as z from 'zod';
import { MAX_JSON_BYTES } from './limits';

export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const;

const ERRORS = {
  'invalid-input': [400, 'Some of the data sent is not valid.'],
  'size-mismatch': [400, 'The file size does not match the reservation.'],
  'sign-in-required': [401, 'Sign in to continue.'],
  'request-blocked': [403, 'This request was blocked.'],
  'not-found': [404, 'Not found.'],
  'link-unavailable': [404, 'This link is not available.'],
  'key-exists': [409, 'A key has already been saved.'],
  'token-used': [409, 'This link token has already been used.'],
  'file-limit': [409, 'This request cannot take more files.'],
  'id-used': [409, 'This file id has already been used.'],
  'reservation-unavailable': [409, 'This upload is not available. Start it again.'],
  'length-required': [411, 'The length of the data is missing.'],
  'body-too-large': [413, 'The data sent is too large.'],
  'unsupported-type': [415, 'The data must be sent as JSON.'],
  'upload-failed': [422, 'The upload failed. Start it again.'],
  'daily-limit': [429, 'The daily upload limit has been reached. Try again tomorrow.'],
  unavailable: [503, 'The service is not available right now. Try again later.'],
  'storage-full': [507, 'The storage is full.'],
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** Thrown to answer with a fixed error. */
export class Refusal extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
    this.name = 'Refusal';
  }
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function errorResponse(code: ErrorCode): Response {
  const [status, message] = ERRORS[code];
  return json(status, { error: code, message });
}

/** Only a fixed label and the error's name, so nothing from a request reaches the logs. */
export function logFailure(label: string, error: unknown): void {
  console.error(label, error instanceof Error ? error.name : 'unknown');
}

/** Every answer of a Worker goes through here. */
export async function respond(route: () => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    response = await route();
  } catch (error) {
    if (!(error instanceof Refusal)) logFailure('request-failed', error);
    response = errorResponse(error instanceof Refusal ? error.code : 'unavailable');
  }
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}

export function contentLength(request: Request): number {
  const header = request.headers.get('Content-Length');
  if (header === null || !/^\d+$/.test(header)) throw new Refusal('length-required');
  return Number(header);
}

export async function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  if (contentLength(request) > MAX_JSON_BYTES) throw new Refusal('body-too-large');
  const type = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') throw new Refusal('unsupported-type');
  let value: unknown;
  try {
    value = JSON.parse(await request.text());
  } catch {
    throw new Refusal('invalid-input');
  }
  const result = schema.safeParse(value);
  if (!result.success) throw new Refusal('invalid-input');
  return result.data;
}

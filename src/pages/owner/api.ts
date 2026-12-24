import type { LockedKey } from '../../shared/crypto/owner-key';
import type { DocumentType } from '../../shared/fields';
import { Failure, readJson, refusal, send, UNEXPECTED } from '../shared/http';
import { expire } from './session';

export interface StoredFile {
  id: string;
  /** Encrypted size. */
  size: number;
  enc: string;
  sealedInfo: string;
  receivedAt: number;
}

export interface StoredRequest {
  id: string;
  reference: string;
  documentTypes: DocumentType[];
  createdAt: number;
  expiresAt: number;
  deleteAt: number;
  status: 'open' | 'closed' | 'deleting';
  files: StoredFile[];
}

export interface LogEvent {
  at: number;
  requestId: string | null;
  fileId: string | null;
  type: string;
  actor: string;
}

export interface Listing {
  requests: StoredRequest[];
  events: LogEvent[];
}

async function call(path: string, method = 'GET', body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await send(`/api/owner/${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // Access answers an expired sign-in with a 401, or with a redirect to its sign-in page.
  if (response.status === 401 || response.type === 'opaqueredirect') {
    expire();
    throw new Failure('Your sign-in has expired.', 'sign-in-required', 401);
  }
  return response;
}

export async function getKey(): Promise<LockedKey | null> {
  const body = await readJson<{ lockedKey: LockedKey | null }>(
    await call('key'),
    200,
    (answer) => typeof answer['lockedKey'] === 'object',
  );
  return body.lockedKey;
}

export async function saveKey(lockedKey: LockedKey): Promise<void> {
  await readJson(await call('key', 'POST', { lockedKey }), 201, () => true);
}

export async function listRequests(): Promise<Listing> {
  return readJson<Listing>(
    await call('requests'),
    200,
    (answer) => Array.isArray(answer['requests']) && Array.isArray(answer['events']),
  );
}

export async function createRequest(input: {
  reference: string;
  documentTypes: DocumentType[];
  lifetimeDays: number;
  tokenHash: string;
}): Promise<{ expiresAt: number; deleteAt: number }> {
  return readJson(
    await call('requests', 'POST', input),
    201,
    (answer) => typeof answer['expiresAt'] === 'number' && typeof answer['deleteAt'] === 'number',
  );
}

export async function closeRequest(id: string): Promise<void> {
  await readJson(await call(`requests/${id}/close`, 'POST'), 200, (answer) => typeof answer['deleteAt'] === 'number');
}

export async function deleteRequest(id: string): Promise<void> {
  const response = await call(`requests/${id}`, 'DELETE');
  if (response.status !== 204) throw refusal(response.status, await response.text().catch(() => ''));
}

export async function downloadFile(id: string): Promise<ArrayBuffer> {
  const response = await call(`files/${id}`);
  const isFile = response.headers.get('Content-Type') === 'application/octet-stream';
  if (response.status !== 200 || !isFile) {
    if (response.status === 200) throw new Failure(UNEXPECTED);
    throw refusal(response.status, await response.text().catch(() => ''));
  }
  try {
    return await response.arrayBuffer();
  } catch {
    throw new Failure('The download did not finish. Try again.');
  }
}

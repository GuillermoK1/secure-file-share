import { json, readJson, Refusal } from '../shared/http';
import { DAY_MS, DELETE_AFTER_DAYS, MAX_EVENTS_LISTED } from '../shared/limits';
import { createRequestSchema, saveKeySchema } from '../shared/schemas';
import { deleteRequest } from './delete-request';

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL?: string;
}

export async function getKey(env: Env): Promise<Response> {
  const row = await env.DB.prepare('SELECT version, salt, nonce, ciphertext FROM owner_key').first();
  return json(200, { lockedKey: row });
}

export async function saveKey(request: Request, env: Env): Promise<Response> {
  const { lockedKey } = await readJson(request, saveKeySchema);
  const { version, salt, nonce, ciphertext } = lockedKey;
  const [, saved] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO events (at, type, actor)
       SELECT ?, 'key-saved', 'owner' WHERE NOT EXISTS (SELECT 1 FROM owner_key)`,
    ).bind(Date.now()),
    env.DB.prepare(
      `INSERT INTO owner_key (id, version, salt, nonce, ciphertext) VALUES (1, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
    ).bind(version, salt, nonce, ciphertext),
  ]);
  if (!saved?.results.length) throw new Refusal('key-exists');
  return json(201, {});
}

export async function listRequests(env: Env): Promise<Response> {
  const [requests, files, events] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT id, reference, document_types AS documentTypes, created_at AS createdAt,
         expires_at AS expiresAt, delete_at AS deleteAt, status,
         file_count AS fileCount, total_bytes AS totalBytes
       FROM requests ORDER BY created_at DESC, id`,
    ),
    env.DB.prepare(
      `SELECT request_id AS requestId, id, size, enc, sealed_info AS sealedInfo, received_at AS receivedAt
       FROM files WHERE status = 'received' ORDER BY received_at, id`,
    ),
    env.DB.prepare(
      `SELECT at, request_id AS requestId, file_id AS fileId, type, actor
       FROM events ORDER BY at DESC, rowid DESC LIMIT ?`,
    ).bind(MAX_EVENTS_LISTED),
  ]);
  // One pass over the files, to stay within the CPU limit on a long list.
  const filesOf = new Map<unknown, object[]>();
  for (const { requestId, ...file } of files!.results) filesOf.set(requestId, [...(filesOf.get(requestId) ?? []), file]);
  return json(200, {
    requests: requests!.results.map((row) => ({
      ...row,
      documentTypes: JSON.parse(row['documentTypes'] as string) as unknown,
      files: filesOf.get(row['id']) ?? [],
    })),
    events: events!.results,
  });
}

export async function createRequest(request: Request, env: Env): Promise<Response> {
  const input = await readJson(request, createRequestSchema);
  const id = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + input.lifetimeDays * DAY_MS;
  const deleteAt = expiresAt + DELETE_AFTER_DAYS * DAY_MS;
  const [created] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO requests (id, reference, document_types, token_hash, created_at, expires_at, delete_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
       ON CONFLICT (token_hash) DO NOTHING RETURNING id`,
    ).bind(id, input.reference, JSON.stringify(input.documentTypes), input.tokenHash, now, expiresAt, deleteAt),
    env.DB.prepare(
      `INSERT INTO events (at, request_id, type, actor)
       SELECT ?, id, 'request-created', 'owner' FROM requests WHERE id = ?`,
    ).bind(now, id),
  ]);
  if (!created?.results.length) throw new Refusal('token-used');
  return json(201, { id, expiresAt, deleteAt });
}

export async function closeRequest(env: Env, id: string): Promise<Response> {
  const now = Date.now();
  const [, , closed] = await env.DB.batch<{ deleteAt: number }>([
    env.DB.prepare(
      `INSERT INTO events (at, request_id, type, actor)
       SELECT ?, id, 'request-closed', 'owner' FROM requests WHERE id = ? AND status = 'open'`,
    ).bind(now, id),
    // MIN, so that closing never moves the deletion date later.
    env.DB.prepare(
      "UPDATE requests SET status = 'closed', delete_at = MIN(delete_at, ?) WHERE id = ? AND status = 'open'",
    ).bind(now + DELETE_AFTER_DAYS * DAY_MS, id),
    env.DB.prepare("SELECT delete_at AS deleteAt FROM requests WHERE id = ? AND status = 'closed'").bind(id),
  ]);
  const row = closed?.results[0];
  if (!row) throw new Refusal('not-found');
  return json(200, { deleteAt: row.deleteAt });
}

export async function removeRequest(env: Env, id: string): Promise<Response> {
  const result = await deleteRequest(env, id, 'owner');
  if (result === 'not-found') throw new Refusal('not-found');
  if (result === 'failed') throw new Refusal('unavailable');
  return new Response(null, { status: 204 });
}

export async function downloadFile(env: Env, id: string): Promise<Response> {
  // Logged first: if this fails, nothing is sent.
  const logged = await env.DB.prepare(
    `INSERT INTO events (at, request_id, file_id, type, actor)
     SELECT ?, f.request_id, f.id, 'file-downloaded', 'owner'
     FROM files f JOIN requests r ON r.id = f.request_id
     WHERE f.id = ? AND f.status = 'received' AND r.status <> 'deleting'
     RETURNING request_id AS requestId`,
  )
    .bind(Date.now(), id)
    .first<{ requestId: string }>();
  if (logged === null) throw new Refusal('not-found');
  const object = await env.BUCKET.get(`${logged.requestId}/${id}`);
  if (object === null) throw new Error('A received file has no object');
  return new Response(object.body, {
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' },
  });
}

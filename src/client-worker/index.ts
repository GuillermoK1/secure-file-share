import { hashLinkToken } from '../shared/crypto/link-token';
import { contentLength, json, logFailure, readJson, Refusal, respond } from '../shared/http';
import {
  DAY_MS,
  MAX_FILE_BYTES,
  MAX_FILES_PER_REQUEST,
  MAX_TOTAL_BYTES,
  MAX_UPLOADS_PER_DAY,
} from '../shared/limits';
import { reserveSchema, UUID_PATTERN } from '../shared/schemas';

interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
}

const UPLOAD_PATH = new RegExp(`^/api/u/files/(${UUID_PATTERN})$`);

/** The one definition of a usable link. The arguments are the numbers of the bound parameters. */
function usable(tokenHash: number, now: number): string {
  return `r.token_hash = ?${tokenHash} AND r.status = 'open' AND r.expires_at > ?${now}`;
}

/** Every bad token gets the same answer as an unknown one. */
async function tokenHashOf(request: Request): Promise<string> {
  const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (token === undefined) throw new Refusal('link-unavailable');
  try {
    return await hashLinkToken(token);
  } catch {
    throw new Refusal('link-unavailable');
  }
}

async function showRequest(request: Request, env: Env): Promise<Response> {
  const tokenHash = await tokenHashOf(request);
  const row = await env.DB.prepare(
    `SELECT r.id, r.reference, r.document_types AS documentTypes, r.expires_at AS expiresAt,
       r.delete_at AS deleteAt, r.file_count AS fileCount
     FROM requests r WHERE ${usable(1, 2)}`,
  )
    .bind(tokenHash, Date.now())
    .first<{
      id: string;
      reference: string;
      documentTypes: string;
      expiresAt: number;
      deleteAt: number;
      fileCount: number;
    }>();
  if (row === null) throw new Refusal('link-unavailable');
  return json(200, {
    requestId: row.id,
    reference: row.reference,
    documentTypes: JSON.parse(row.documentTypes) as unknown,
    expiresAt: row.expiresAt,
    deleteAt: row.deleteAt,
    filesLeft: MAX_FILES_PER_REQUEST - row.fileCount,
    maxFileBytes: MAX_FILE_BYTES,
  });
}

async function reserve(request: Request, env: Env): Promise<Response> {
  const tokenHash = await tokenHashOf(request);
  const { id, size, sha256, enc, sealedInfo } = await readJson(request, reserveSchema);
  const now = Date.now();
  const today = Math.floor(now / DAY_MS);
  const uploadsToday = (day: number) => `(CASE WHEN u.day >= ?${day} THEN u.uploads_today ELSE 0 END)`;

  // One transaction: the second statement only picks the message when nothing was inserted.
  const [inserted, state] = await env.DB.batch<{
    fileCount: number;
    totalBytes: number;
    uploadsToday: number;
    idUsed: number;
  }>([
    env.DB.prepare(
      `INSERT INTO files (id, request_id, status, size, sha256, enc, sealed_info, reserved_at)
       SELECT ?1, r.id, 'reserved', ?2, ?3, ?4, ?5, ?6 FROM requests r, usage u
       WHERE ${usable(7, 6)}
         AND r.file_count < ?8
         AND u.total_bytes + ?2 <= ?9
         AND ${uploadsToday(10)} < ?11
         AND NOT EXISTS (SELECT 1 FROM files WHERE id = ?1)
       RETURNING id`,
    ).bind(
      id,
      size,
      sha256,
      enc,
      sealedInfo,
      now,
      tokenHash,
      MAX_FILES_PER_REQUEST,
      MAX_TOTAL_BYTES,
      today,
      MAX_UPLOADS_PER_DAY,
    ),
    env.DB.prepare(
      `SELECT r.file_count AS fileCount, u.total_bytes AS totalBytes, ${uploadsToday(3)} AS uploadsToday,
         EXISTS (SELECT 1 FROM files WHERE id = ?4) AS idUsed
       FROM requests r, usage u WHERE ${usable(1, 2)}`,
    ).bind(tokenHash, now, today, id),
  ]);
  if (inserted!.results.length) return json(201, { id });

  const why = state!.results[0];
  if (!why) throw new Refusal('link-unavailable');
  if (why.idUsed) throw new Refusal('id-used');
  if (why.fileCount >= MAX_FILES_PER_REQUEST) throw new Refusal('file-limit');
  if (why.totalBytes + size > MAX_TOTAL_BYTES) throw new Refusal('storage-full');
  if (why.uploadsToday >= MAX_UPLOADS_PER_DAY) throw new Refusal('daily-limit');
  throw new Error('A reservation was refused for no known reason');
}

async function upload(request: Request, env: Env, fileId: string): Promise<Response> {
  const length = contentLength(request);
  const tokenHash = await tokenHashOf(request);

  // Uses up the only attempt. A different length leaves it unused.
  const now = Date.now();
  const [started, state] = await env.DB.batch<{
    requestId: string;
    sha256: string;
    status: string | null;
    size: number | null;
  }>([
    env.DB.prepare(
      `UPDATE files SET status = 'uploading'
       WHERE id = ?1 AND status = 'reserved' AND size = ?2
         AND request_id = (SELECT r.id FROM requests r WHERE ${usable(3, 4)})
       RETURNING request_id AS requestId, sha256`,
    ).bind(fileId, length, tokenHash, now),
    env.DB.prepare(
      `SELECT f.status, f.size FROM requests r
       LEFT JOIN files f ON f.id = ?1 AND f.request_id = r.id
       WHERE ${usable(2, 3)}`,
    ).bind(fileId, tokenHash, now),
  ]);
  const file = started!.results[0];
  if (!file) {
    const why = state!.results[0];
    if (!why) throw new Refusal('link-unavailable');
    if (why.status === 'reserved' && why.size !== length) throw new Refusal('size-mismatch');
    throw new Refusal('reservation-unavailable');
  }

  const { requestId, sha256 } = file;
  const key = `${requestId}/${fileId}`;
  const ownUpload = "id = ? AND request_id = ? AND status = 'uploading'";

  // The object goes first: while the row exists, nobody can reserve the same id again.
  const discard = async () => {
    await env.BUCKET.delete(key);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO events (at, request_id, file_id, type, actor)
         SELECT ?, request_id, id, 'file-failed', 'client' FROM files WHERE ${ownUpload}`,
      ).bind(Date.now(), fileId, requestId),
      env.DB.prepare(`DELETE FROM files WHERE ${ownUpload}`).bind(fileId, requestId),
    ]);
  };

  let stored = false;
  try {
    // R2 checks the SHA-256, so the file never has to be held in memory.
    const object = await env.BUCKET.put(key, request.body, { sha256, onlyIf: { etagDoesNotMatch: '*' } });
    stored = object !== null;
  } catch (error) {
    logFailure('upload-failed', error);
  }
  if (!stored) {
    await discard();
    throw new Refusal('upload-failed');
  }

  const receivedAt = Date.now();
  const stillWanted = `id = ?1 AND request_id = ?2 AND status = 'uploading'
    AND EXISTS (SELECT 1 FROM requests r WHERE r.id = ?2 AND ${usable(3, 4)})`;
  const [, confirmed] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO events (at, request_id, file_id, type, actor)
       SELECT ?4, request_id, id, 'file-received', 'client' FROM files WHERE ${stillWanted}`,
    ).bind(fileId, requestId, tokenHash, receivedAt),
    env.DB.prepare(
      `UPDATE files SET status = 'received', received_at = ?4 WHERE ${stillWanted} RETURNING id`,
    ).bind(fileId, requestId, tokenHash, receivedAt),
  ]);
  if (!confirmed!.results.length) {
    await discard();
    throw new Refusal('link-unavailable');
  }
  return json(200, { id: fileId, receivedAt });
}

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  const { method } = request;
  if (pathname === '/api/u/request' && method === 'GET') return showRequest(request, env);
  if (pathname === '/api/u/files' && method === 'POST') return reserve(request, env);
  const fileId = UPLOAD_PATH.exec(pathname)?.[1];
  if (fileId && method === 'PUT') return upload(request, env, fileId);
  throw new Refusal('not-found');
}

export default {
  fetch: (request, env) => respond(() => route(request, env)),
} satisfies ExportedHandler<Env>;

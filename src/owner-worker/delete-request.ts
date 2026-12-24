import { logFailure } from '../shared/http';

export type Actor = 'owner' | 'system';

async function deleteObjects(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list(cursor === undefined ? { prefix } : { prefix, cursor });
    if (page.objects.length > 0) await bucket.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
}

export async function deleteRequest(
  env: { DB: D1Database; BUCKET: R2Bucket },
  requestId: string,
  actor: Actor,
): Promise<'deleted' | 'not-found' | 'failed'> {
  // Makes the link unusable and stops uploads from being confirmed.
  const marked = await env.DB.prepare("UPDATE requests SET status = 'deleting' WHERE id = ? RETURNING id")
    .bind(requestId)
    .first();
  if (marked === null) return 'not-found';

  try {
    // Listed from R2 itself, which also catches objects that have no row.
    await deleteObjects(env.BUCKET, `${requestId}/`);
  } catch (error) {
    logFailure('request-delete-failed', error);
    await env.DB.prepare(
      "INSERT INTO events (at, request_id, type, actor) VALUES (?, ?, 'request-delete-failed', ?)",
    )
      .bind(Date.now(), requestId, actor)
      .run();
    return 'failed';
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO events (at, request_id, type, actor)
       SELECT ?, id, 'request-deleted', ? FROM requests WHERE id = ?`,
    ).bind(Date.now(), actor, requestId),
    env.DB.prepare('DELETE FROM files WHERE request_id = ?').bind(requestId),
    env.DB.prepare('DELETE FROM requests WHERE id = ?').bind(requestId),
  ]);
  return 'deleted';
}

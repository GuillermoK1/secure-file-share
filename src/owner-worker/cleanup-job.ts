import { logFailure } from '../shared/http';
import {
  DAY_MS,
  DELETE_AHEAD_HOURS,
  EVENT_KEEP_DAYS,
  EVENTS_PER_RUN,
  HOUR_MS,
  OBJECTS_PER_RUN,
  RUN_EVERY_MS,
  UNFINISHED_AFTER_HOURS,
  UNFINISHED_PER_RUN,
} from '../shared/limits';
import { deleteRequest } from './delete-request';

interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
}

/** Deletes the next request that is due, if there is one. False if it could not be deleted. */
async function deleteDueRequest(env: Env, now: number): Promise<boolean> {
  // A deletion that keeps failing leaves its request "deleting", so those go last and can't hold up the others.
  const next = await env.DB.prepare(
    `SELECT id FROM requests WHERE delete_at <= ?1 OR status = 'deleting'
     ORDER BY status = 'deleting', delete_at, id LIMIT 1`,
  )
    .bind(now + DELETE_AHEAD_HOURS * HOUR_MS)
    .first<{ id: string }>();
  return next === null || (await deleteRequest(env, next.id, 'system')) !== 'failed';
}

async function removeUnfinishedUploads(env: Env, now: number): Promise<void> {
  const unfinished = `FROM files WHERE status IN ('reserved', 'uploading') AND reserved_at <= ?1
    ORDER BY reserved_at, id LIMIT ?2`;
  const cutoff = now - UNFINISHED_AFTER_HOURS * HOUR_MS;
  // The rows go first, so that an upload which is still running can't be confirmed after its object is gone.
  const [, removed] = await env.DB.batch<{ requestId: string; id: string }>([
    env.DB.prepare(
      `INSERT INTO events (at, request_id, file_id, type, actor)
       SELECT ?3, request_id, id, 'file-failed', 'system' ${unfinished}`,
    ).bind(cutoff, UNFINISHED_PER_RUN, Date.now()),
    env.DB.prepare(
      `DELETE FROM files WHERE id IN (SELECT id ${unfinished}) RETURNING request_id AS requestId, id`,
    ).bind(cutoff, UNFINISHED_PER_RUN),
  ]);
  const keys = removed!.results.map((file) => `${file.requestId}/${file.id}`);
  if (keys.length > 0) await env.BUCKET.delete(keys);
}

async function removeObjectsWithoutRow(env: Env, now: number): Promise<void> {
  // One digit a tidying run, so that 16 of them, an hour apart, check all objects.
  const prefix = (Math.floor(now / HOUR_MS) % 16).toString(16);
  // The list comes first: a row always exists before its object.
  const { objects } = await env.BUCKET.list({ prefix, limit: OBJECTS_PER_RUN });
  if (objects.length === 0) return;
  const { results } = await env.DB.prepare(
    `SELECT k.value AS key FROM json_each(?) k
     WHERE NOT EXISTS (
       SELECT 1 FROM files f
       WHERE f.id = substr(k.value, instr(k.value, '/') + 1)
         AND f.request_id = substr(k.value, 1, instr(k.value, '/') - 1)
     )`,
  )
    .bind(JSON.stringify(objects.map((object) => object.key)))
    .all<{ key: string }>();
  if (results.length > 0) await env.BUCKET.delete(results.map((row) => row.key));
}

async function removeOldEvents(env: Env, now: number): Promise<void> {
  await env.DB.prepare(
    'DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE at <= ? ORDER BY at, rowid LIMIT ?)',
  )
    .bind(now - EVENT_KEEP_DAYS * DAY_MS, EVENTS_PER_RUN)
    .run();
}

/** The first run of each hour tidies up; every other run deletes. Never both, to stay within the CPU limit. */
const isTidyingRun = (now: number) => now % HOUR_MS < RUN_EVERY_MS;

/** Safe to run twice, late, or at the same moment as an upload or an owner action. */
export async function runCleanupJob(env: Env, now: number): Promise<void> {
  let failed = false;
  const task = async (label: string, run: () => Promise<unknown>) => {
    try {
      if ((await run()) === false) failed = true;
    } catch (error) {
      logFailure(label, error);
      failed = true;
    }
  };
  if (isTidyingRun(now)) {
    await task('cleanup-uploads-failed', () => removeUnfinishedUploads(env, now));
    await task('cleanup-objects-failed', () => removeObjectsWithoutRow(env, now));
    await task('cleanup-log-failed', () => removeOldEvents(env, now));
  } else {
    await task('cleanup-requests-failed', () => deleteDueRequest(env, now));
  }
  // So that Cloudflare lists the run as failed. Whatever is left is done in a later run.
  if (failed) throw new Error('The cleanup job failed');
}

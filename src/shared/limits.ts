export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export const MIN_LIFETIME_DAYS = 1;
export const MAX_LIFETIME_DAYS = 14;
export const DEFAULT_LIFETIME_DAYS = 7;
export const DELETE_AFTER_DAYS = 7;

export const MAX_FILES_PER_REQUEST = 10;
export const MAX_FILE_BYTES = 26_214_400;
/** The authentication tag that encryption adds. */
export const SEAL_OVERHEAD_BYTES = 16;
export const MAX_SEALED_FILE_BYTES = MAX_FILE_BYTES + SEAL_OVERHEAD_BYTES;
export const MAX_TOTAL_BYTES = 5_000_000_000;
export const MAX_UPLOADS_PER_DAY = 500;

export const MAX_JSON_BYTES = 8 * 1024;
export const MIN_SEALED_INFO_BYTES = 17;
export const MAX_SEALED_INFO_BYTES = 2048;

export const MAX_REFERENCE_CHARS = 40;
export const MAX_EVENTS_LISTED = 1000;

// The cleanup job.
export const RUN_EVERY_MS = 10 * 60 * 1000;
export const UNFINISHED_AFTER_HOURS = 1;
/** So that files are gone by the date shown, even if several runs are missed. */
export const DELETE_AHEAD_HOURS = 2;
export const EVENT_KEEP_DAYS = 90;
export const REQUESTS_PER_RUN = 2;
export const UNFINISHED_PER_RUN = 500;
export const OBJECTS_PER_RUN = 1000;
export const EVENTS_PER_RUN = 1000;

/** How long D1 can recover deleted records on the free plan: Cloudflare's number, not ours. The privacy notice states it. */
export const D1_RECOVERY_DAYS = 7;

export const ENC_BYTES = 65;
export const SALT_BYTES = 32;
export const NONCE_BYTES = 12;
export const MIN_LOCKED_KEY_BYTES = 17;
export const MAX_LOCKED_KEY_BYTES = 1024;

export const DAY_MS = 24 * 60 * 60 * 1000;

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

export const ENC_BYTES = 65;
export const SALT_BYTES = 32;
export const NONCE_BYTES = 12;
export const MIN_LOCKED_KEY_BYTES = 17;
export const MAX_LOCKED_KEY_BYTES = 1024;

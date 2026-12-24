CREATE TABLE owner_key (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL,
  salt TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL
);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  document_types TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  delete_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'deleting')),
  file_count INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE files (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES requests (id),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'uploading', 'received')),
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  enc TEXT NOT NULL,
  sealed_info TEXT NOT NULL,
  reserved_at INTEGER NOT NULL,
  received_at INTEGER
);

CREATE INDEX files_request ON files (request_id);

-- No foreign keys: the log outlives the request.
CREATE TABLE events (
  at INTEGER NOT NULL,
  request_id TEXT,
  file_id TEXT,
  type TEXT NOT NULL CHECK (type IN (
    'key-saved', 'request-created', 'request-closed', 'request-deleted',
    'request-delete-failed', 'file-received', 'file-failed', 'file-downloaded'
  )),
  actor TEXT NOT NULL CHECK (actor IN ('owner', 'client', 'system'))
);

CREATE INDEX events_at ON events (at);

CREATE TABLE usage (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  total_bytes INTEGER NOT NULL,
  day INTEGER NOT NULL,
  uploads_today INTEGER NOT NULL
);

INSERT INTO usage (id, total_bytes, day, uploads_today) VALUES (1, 0, 0, 0);

-- The counters change only here, so each change is counted once, whichever code made it.
-- "day" is the UTC day number. It never goes back, so a slightly older timestamp
-- arriving just after midnight counts towards the new day instead of resetting it.
CREATE TRIGGER files_added AFTER INSERT ON files
BEGIN
  UPDATE requests SET file_count = file_count + 1, total_bytes = total_bytes + NEW.size
    WHERE id = NEW.request_id;
  UPDATE usage SET
    total_bytes = total_bytes + NEW.size,
    uploads_today = CASE WHEN NEW.reserved_at / 86400000 > day THEN 1 ELSE uploads_today + 1 END,
    day = MAX(day, NEW.reserved_at / 86400000);
END;

-- The daily count is not given back.
CREATE TRIGGER files_removed AFTER DELETE ON files
BEGIN
  UPDATE requests SET file_count = file_count - 1, total_bytes = total_bytes - OLD.size
    WHERE id = OLD.request_id;
  UPDATE usage SET total_bytes = total_bytes - OLD.size;
END;

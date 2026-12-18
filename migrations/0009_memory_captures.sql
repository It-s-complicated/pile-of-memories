BEGIN;

-- Keep retries idempotent even after publication, subsequent edits and deletion.
-- A permanent deletion clears the digest but reserves the UUID against replay.
CREATE TABLE IF NOT EXISTS memory_capture_receipts (
  id uuid PRIMARY KEY,
  fingerprint bytea
);

CREATE TABLE IF NOT EXISTS memory_captures (
  id uuid PRIMARY KEY REFERENCES memory_capture_receipts(id),
  body text NOT NULL CHECK (body <> ''),
  metadata jsonb NOT NULL,
  supplied_label_ids uuid[] NOT NULL,
  x double precision NOT NULL,
  y double precision NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);

CREATE INDEX IF NOT EXISTS memory_captures_due_idx
  ON memory_captures (next_attempt_at, captured_at);

ALTER TABLE memory_capture_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE memory_captures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON memory_capture_receipts, memory_captures FROM PUBLIC;

DO $access$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON memory_capture_receipts, memory_captures FROM %I', role_name);
    END IF;
  END LOOP;
END;
$access$;

COMMIT;

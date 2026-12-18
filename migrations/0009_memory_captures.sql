BEGIN;

-- Only pending captures contain Markdown. Once published, the ID and digest
-- acknowledge retries even after edits. Deleting the card clears the digest.
CREATE TABLE IF NOT EXISTS memory_captures (
  id uuid PRIMARY KEY,
  fingerprint bytea,
  pending jsonb,
  supplied_label_ids uuid[] NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz DEFAULT now(),
  CHECK (pending IS NOT NULL OR next_attempt_at IS NULL)
);

CREATE INDEX IF NOT EXISTS memory_captures_due_idx
  ON memory_captures (next_attempt_at, captured_at, id) WHERE next_attempt_at IS NOT NULL;

ALTER TABLE memory_captures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON memory_captures FROM PUBLIC;

DO $access$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON memory_captures FROM %I', role_name);
    END IF;
  END LOOP;
END;
$access$;

COMMIT;

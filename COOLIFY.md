# Deploying on Coolify

One Node 26 service, one local persistent volume, one active process. **Do not push a preview
or deploy this change until preview credentials and volume isolation have been checked.** Do not
allow an automatic main deployment to race the first cutover.

## Application setup

- Keep the existing **Dockerfile** build pack, root `/`, file `/Dockerfile`, runtime stage,
  port 3000 and public HTTPS domain. Use the image's `node build` and Node health check.
  `GET /` tests the signed-out page, not all writes. The optional `compose.coolify.yaml` is
  not read by this build pack. Do not switch build packs during cutover.
- Keep the proxy's public Host, trusted `PROTOCOL_HEADER=x-forwarded-proto`, unbuffered SSE and
  long-lived requests. Do not expose the internal port directly. Remove the old PG network
  connection and database variables after cutover. No database daemon, tunnel or migration job.
- In Coolify Persistent Storage, mount the named volume at **/data**, not just the file: SQLite also needs adjacent
  WAL, SHM and lock files and space for backups. Use a persistent local filesystem with working
  locks and fsync, not NFS or a synced folder. The non-root Node user (UID/GID 1000) needs
  read/write and directory traversal; verify a new volume inherits mode 0700 and ownership
  or provision it explicitly. Keep at least a database copy plus migration and WAL headroom.
- Production: `DATABASE_PATH=/data/memories.sqlite`, `DATABASE_PREVIEW=false` (set both explicitly for Dockerfile deployments).
  A missing, zero-byte, untracked or divergent production file stops startup. Never enable preview
  creation to fix this. For a deliberate **new** installation only, initialize a fresh file in
  a private staging directory with the matching checkout and Node 26:
  `node --input-type=module -e 'import {openDatabase} from "./src/lib/server/db/migrate.ts"; openDatabase(process.argv[1],true).close()' /secure/new.sqlite`.
  Verify the destination is empty first. Existing boards must follow the import procedure.
- Disable rolling overlap: stop the old container completely before starting the next (brief
  downtime). No replicas, cluster mode or separate worker. A second process using the same path
  fails the sidecar lock before migrating or serving. Stop it and retry after the first exits;
  never unlink a live lock. Automatic migrations and consistent pre-upgrade backups happen
  before the worker starts. On failure keep traffic off and inspect disk, ownership and history.

### Runtime variables

For the Dockerfile deployment set `BETTER_AUTH_URL=${COOLIFY_URL}` (or the production HTTPS
origin) and `MCP_RESOURCE_URI=${COOLIFY_URL}/api/mcp`. Keep the existing `BETTER_AUTH_SECRET`
and `ANALYTICS_FINGERPRINT_KEY` stable, runtime-only and backed up separately. Rotating them breaks token decryption
or historical fingerprint comparisons. Set `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and
the single `APPROVED_OIDC_SUB` as in [Authentication](README.md#authentication). Register
`<public origin>/api/auth/callback/pocket-id`. Keep MCP issuer, audience and scopes enforced;
never enable the development bypass. Optional `OPENCODE_API_KEY` and `TYPESAFE_API_KEY` enable AI.
Use resolved values, not literal Coolify placeholders, in standalone containers.

### Automatic PR previews

Keep automatic previews for trusted PRs. Verify fork restrictions and network isolation before
pushing. Never let a preview mount production data or backups. Use explicit blank preview
overrides with both build and runtime disabled for the PostgreSQL URLs, SSL flag and obsolete auth
keys. Deleting a preview key can re-enable production fallback in Coolify. Keep all preview
variables out of builds. Use independent auth and analytics secrets. The owner permits shared
OpenCode and TypeSafe runtime keys **only for trusted previews**; untrusted PRs must not receive them.

Use `DATABASE_PREVIEW=true` and `DATABASE_PATH=/data/preview.sqlite` only for previews. In
Coolify enable the PR suffix on the named volume mounted at `/data`. Do not use a host bind.
Inspect the actual mounts after the first deployment: production and each PR must have different
volume IDs, stable across redeploys of that PR. Confirm an empty first preview and persistent
synthetic edits after restart. Remove only the PR volume after closure.

Pocket ID can be deferred. With the disabled preview issuer, check the signed-out page,
health and rejected private requests only. Never enable an auth bypass. To enable sign-in later,
register `https://<preview-host>/api/auth/callback/pocket-id` on a dedicated test client. Set the
preview issuer, client ID, secret and approved test subject, then redeploy only the preview.
Verify signed-in behavior and persistence before relying on preview results.

## Optional production indexing

The default `runtime` target stays Python- and model-free. For **personal noncommercial use**
only, the `embeddings` target adds the Node worker and Python CPU runtime, not weights. It uses
[Jina AI's jina-embeddings-v5-text-nano-text-matching](https://huggingface.co/jinaai/jina-embeddings-v5-text-nano-text-matching/tree/a75863a1a1ada69eda80f20ae26b5f40b4a823bc)
unchanged under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). No remote model
code. Do not publish the volume or put model files under `static`, `build` or the build context.

1. Check isolation **before** switching targets. Set explicit preview overrides
   `LOCAL_EMBEDDINGS=false`, `LOCAL_EMBEDDING_MODEL=` (blank), `TYPESAFE_BACKGROUND_JUDGMENT=false`.
   Never provision a preview, even if it shares the build target. Do not override Coolify's
   `COOLIFY_BRANCH` or `COOLIFY_CONTAINER_NAME`: both provisioning and indexing require `main`
   and a nonempty name without the `-pr-N` suffix, in addition to the exact production settings
   below. Keep the separate PR volumes and preview database settings above.
2. Back up the board. Allow ~710 MB for the uncompressed image, ~827 MiB on `/data` for the
   model plus private cache (~20 KiB/card), WAL, backups and free space. Check host headroom:
   a synthetic long input peaked around 2 GiB including file cache on Linux amd64. Reserve
   at least 3 GiB for the app and monitor actual usage; this isn't a hard upper bound.
3. Deploy the reviewed `embeddings` Dockerfile target, one process, runtime-only
   `DATABASE_PATH=/data/memories.sqlite`, `DATABASE_PREVIEW=false`, `LOCAL_EMBEDDINGS=false`
   and `TYPESAFE_BACKGROUND_JUDGMENT=false`. Verify health. In `/app` as `node` (UID 1000),
   confirm `printenv COOLIFY_BRANCH COOLIFY_CONTAINER_NAME` shows `main` and the expected
   production container in the task environment. Run **once** via a Coolify task or terminal:
   `node scripts/provision-embeddings.ts`.
   Allow outbound HTTPS to Hugging Face and its asset CDN for this command only. It needs no
   token, sends no board content, stages three public files privately on `/data`, verifies
   [pinned SHA-256 digests](scripts/production-embeddings.ts) and renames the complete directory
   into place. Require `Jina v5 Nano model verified` and revision
   `a75863a1a1ada69eda80f20ae26b5f40b4a823bc`. Rerunning verifies an existing copy offline;
   a mismatch fails without replacing it. Disable/remove the one-off task.
4. Set production runtime-only `LOCAL_EMBEDDING_MODEL=/data/jina-v5-nano-matching-a75863a1`
   and `LOCAL_EMBEDDINGS=true`, restart and verify health. This backfills active cards without
   a browser. **Local indexing does not authorize external processing**; keep
   [background judgments](README.md#optional-background-typesafe-judgment) off unless separately
   authorized. They can transmit existing memories and incur charges.

Unlike the local CLI, production truncates at **2,048 tokens** to bound attention memory and
uses two ONNX intra-op threads. The token limit is part of the cache key. The worker verifies
the files before inference and rechecks on change. Never edit them while serving. Monitor memory,
CPU, disk and counts (`SELECT count(*) FROM relationship_discoveries` in the board and
`SELECT count(*) FROM embeddings` in `/data/memories.sqlite.embeddings.sqlite`, read-only).
Health alone doesn't prove indexing. `Local embedding update failed` retries after 1–60 minutes;
check model verification, free space and the [small-board limits](README.md#automatic-local-indexing)
including the 15-minute batch deadline. A failed batch doesn't publish new rankings.

**Rollback:** disable both opt-ins, stop the container, return to `runtime` and redeploy. Keep
the board and backups; stored evidence and owner decisions remain. The vector sidecar and model
directory are disposable only while stopped. For repair, move a damaged model aside privately
while stopped; repeat provisioning with indexing off. Remove abandoned `.tmp-` model directories
only when no provisioning task is running.

**Manual release smoke** (not automatic PR CI; downloads the licensed model): in a clean checkout
run `docker build --target embeddings -t memories:embeddings .` then
`bash scripts/smoke-embeddings.sh memories:embeddings`. This uses a fresh disposable volume,
synthetic long cards and no application network. It checks provisioning, offline verification,
health, actual inference under a 3 GiB limit and cache reuse on restart. With Podman build using
`--format docker` to retain the health check.

## PostgreSQL cutover

One supervised maintenance window. Rehearse on disposable synthetic data first. The v3 JSON export
omits receipts, leases, analytics and identities; it is **not** a backup or import source.

1. Pause automatic production releases. Stop ingress (including MCP) and **all** old writers,
   workers and development connections. Take a consistent full PostgreSQL backup, protect it
   off-host and test restoration. An earlier online backup is a rehearsal copy, **not** the
   cutover snapshot. Keep the old image, configuration and frozen database for rollback.

   The existing Coolify PostgreSQL 18 job uses `pg_dumpall` (compressed SQL, not a custom
   `pg_restore` archive). Check the execution message for storage-upload warnings even when
   the status is success. Verify a downloaded off-host copy in a protected recovery environment.
   The dump includes role credentials: never put it in a worktree, PR or build context.
   Use an isolated, empty PostgreSQL 18 cluster with a **different** bootstrap superuser
   not present in the dump. Restore only trusted archives; SQL runs as that superuser.
   In Bash with the private archive path and isolated restore container set:

   ```sh
   set -euo pipefail
   gzip -t -- "$ARCHIVE"
   gzip -dc -- "$ARCHIVE" | docker exec -i "$RESTORE_CONTAINER" \
     psql -X -v ON_ERROR_STOP=1 -U restore_admin -d postgres
   ```

   Use a new disposable cluster after any error. Check the restored application database,
   not the bootstrap user's default database. Never point these commands at the live server.

2. On the **approved isolated restore** check `SELECT to_regclass('public.memory_captures');`.
   Use `0008` for the pre-#19 schema (no capture table) or `0009` when present. Do not infer this
   from the Git branch or apply #19 to production just to migrate. Earlier schemas need separate
   rehearsal on the restore. Check ownership and counts including archived cards, assignment
   lengths, labels, identities, analytics and any pending/repair rows. Use the table owner so
   RLS cannot hide data; the importer explicitly disables silent policy filtering.
3. From the matching trusted checkout with Node 26 and full `pnpm install --frozen-lockfile`
   dependencies, use a protected local staging directory on a filesystem supporting hard links.
   Inject `IMPORT_POSTGRES_URL` privately for the restore only; don't source the app's `.env`,
   put a password on the command line, expose PostgreSQL publicly or disable TLS verification.
   The runtime image deliberately omits import tooling. For example:

   ```sh
   umask 077
   node scripts/import-postgres.ts 0009 /secure/stage/memories.sqlite
   unset IMPORT_POSTGRES_URL
   ```

   The importer reads one read-only repeatable snapshot into memory, closes PostgreSQL, validates
   columns, pending payloads, label references and counts, and builds a temporary SQLite file.
   It verifies integrity and foreign keys, checkpoints and closes it before publishing without
   overwrite. A version mismatch, ambiguous Unicode names, invalid data or existing target fails
   closed. Investigate on a copy and rerun into a **new path**. Do not run two imports or start
   a server on the staging path. Protect and clean any interrupted `.import-*` directories.

4. Compare the printed counts against the frozen source, including `card_labels` vs the sum of
   tag/topic array lengths. Compare samples privately: IDs, Markdown bytes, ordered assignments,
   archive state, positions, timestamps (millisecond precision), edited vocabulary, receipt
   digests and queue state. Check analytics and the approved Pocket ID account-to-user mapping.
   User and account IDs and encrypted tokens survive; keep the same auth secret and issuer.
   **Sessions and verification challenges are intentionally omitted**: sign in again.
   Do not run the worker on the sole staging copy during verification.
5. With servers stopped, install the verified closed file into the correct persistent volume
   as UID/GID 1000, mode 0600. Never overwrite an existing DB or mix it with stale WAL/SHM.
   Compare checksums after transfer. Run the checks below. Start one service behind maintenance
   access and verify sign-in, export and pending publication. Opening the service starts the
   worker immediately; it may already write. Validate in a fresh browser profile, check two-tab
   edits and MCP authorization, then reopen ingress and resume automatic releases.

### Installing without shell access to the application host

For Dockerfile deployments, the optional `cutover` build target can perform step 5 without
transferring the file. Keep automatic releases paused, stop the old app first, take the
final backups, restore separately and verify steps 1–4. Obtain the expected digest on that
**closed, verified SQLite copy**, with the matching checkout:

```sh
node --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; import {importDigest} from "./scripts/import-postgres.ts"; using db = new DatabaseSync(process.argv[1],{readOnly:true}); console.log(importDigest(db))' /secure/stage/memories.sqlite
```

Set production runtime-only `CUTOVER_SNAPSHOT=0008:<digest>` (or `0009:<digest>`) and the
production SQLite settings. Keep the existing internal `DATABASE_CONNECTION_STRING` available at
runtime only. Never enable these migration settings in previews. Deploy the reviewed commit with
Dockerfile target `cutover`. It reads the frozen source, checks every imported table against
the restore digest and checks the owner link before publishing a fresh file. There is deliberately
no web listener. Require the “SQLite cutover verified and installed” log and compare counts. On
failure, do not launch the app. Clear the cutover setting and PostgreSQL connection variables,
switch back to the `runtime` target and force a fresh build before opening traffic. Use Coolify's
consistent container name setting to prevent overlapping releases. Keep the rollback image, secrets
and original database available independently.

**Rollback:** stop SQLite immediately, preserve the complete new state and compare post-cutover
writes, including background work. If no new writes must survive, restore the old configuration
and image against the untouched frozen PostgreSQL database and resume only that service. Otherwise
stay in maintenance and reconcile new changes explicitly first. There is no reverse replication;
switching back blindly loses accepted captures. For later SQLite release rollback restore the
pre-migration copy and matching previous image together, with the same write-loss precautions.

## Backups and restore

Schedule `node scripts/backup.ts` in the running container (for example nightly and before changes).
It uses the configured file and SQLite `VACUUM INTO` to include committed WAL data, checks the
copy and prints the completed path under `/data/backups/`. Do **not** copy a live main file alone.
Ship finished copies encrypted **off-host**; monitor failures, age and disk space. Arrange retention
and pruning after confirmed upload (for example seven daily and four weekly plus release backups).
Local copies are not disaster recovery and there is no point-in-time recovery.

Regularly restore an off-host copy into a new private directory on an isolated host, with external
calls blocked. On the closed copy run these checks with a SQLite shell or Node 26:

```sql
PRAGMA integrity_check;    -- one row: ok
PRAGMA foreign_key_check;  -- no rows
SELECT count(*), sum(archived) FROM cards;
SELECT count(*) FROM memory_labels;
SELECT count(*) FROM card_labels;
SELECT name, hash FROM __drizzle_migrations ORDER BY id;
```

Compare counts and queue state with the backup record. Rehearse starting the matching release on a
disposable copy with mocked services. A restore may revive sessions: clear `session` and
`verification` on the stopped restore before admitting traffic. For actual recovery, stop all
processes, retain the damaged volume intact, install the tested copy in a fresh volume, verify
permissions, secrets, identity, migration history and worker recovery, then restore traffic.

## Capture worker

Each claim lasts 90 seconds; a provider has a 60-second deadline. After 5- and 20-second retries
the worker publishes fallback metadata; missing credentials skip retries. A crash consumes the
claimed attempt. Monitor errors and pending work older than five minutes without logging Markdown:

```sql
SELECT count(next_attempt_at) AS pending,
       datetime(min(captured_at) FILTER (WHERE next_attempt_at IS NOT NULL)/1000,'unixepoch') AS oldest,
       datetime(min(next_attempt_at)/1000,'unixepoch') AS next_due,
       count(*) FILTER (WHERE next_attempt_at IS NULL) AS needs_repair
FROM memory_captures WHERE pending IS NOT NULL;
```

For backlog check the running process, disk space and permissions. Do not reset active leases.
“Memory capture needs database repair” means the pending text remains exportable but is not
retried. Stop the service and back up first; investigate and correct the conflict, then set only
that pending row's `next_attempt_at` to `unixepoch()*1000` before restarting.

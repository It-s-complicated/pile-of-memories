# Deploying on Coolify

Pile of Memories runs on Coolify as two separate resources:

- **Application (`compose.coolify.yaml`):** builds only the SvelteKit Node app from `Dockerfile`.
- **PostgreSQL:** a separate Coolify standalone PostgreSQL resource with its own lifecycle and backups.

## Application setup

In Coolify, deploy this repository with:

- **Build strategy:** Docker Compose; repository root `/`; Compose location `/compose.coolify.yaml`.
  Use normal Coolify-managed Compose, not raw mode. The `app` service builds the Dockerfile's
  `runtime` stage; no application build arguments or secrets are needed.
- **Internal port:** `3000` on service `app`; no public host-port mapping. Node listens on `0.0.0.0`.
- **Network:** enable **Connect to predefined network** so `app` can reach the separate PostgreSQL
  resource over its internal hostname.
- **Domain:** set the `app` service's public HTTPS domain, routed to internal port `3000`.
  `SERVICE_URL_APP_3000` links the generated URL to this service and port.
- **Start command:** leave the image default (`node build`). No application volume is needed.
- **Health check:** use the Dockerfile's built-in Node-based check. Dashboard HTTP checks need
  curl/wget, which this image does not install. `GET /` checks the signed-out page, including
  Better Auth's initial schema validation, not ongoing board-query/`LISTEN` readiness.

### Coolify-owned URLs and secrets

Coolify discovers and manages these generated variables from `compose.coolify.yaml` and passes them
to the application under its existing names:

- `SERVICE_URL_APP_3000` → `BETTER_AUTH_URL` (the public HTTPS origin, without an internal port or path).
- `SERVICE_BASE64_64_APP` → `BETTER_AUTH_SECRET`.
- `SERVICE_BASE64_64_ANALYTICS` → `ANALYTICS_FINGERPRINT_KEY` (a separate key).

Keep `SERVICE_BASE64_64_APP` and `SERVICE_BASE64_64_ANALYTICS` stable once set: rotating the auth
key breaks decryption of stored OAuth tokens, and rotating the analytics key changes fingerprints.

Provision the remaining variables at **runtime only**, not build-time:

- `DATABASE_CONNECTION_STRING` and `DATABASE_LISTEN_CONNECTION_STRING` (both pointing at the
  internal PostgreSQL URL for the non-superuser application role)
- `DATABASE_SSL=false` for Coolify's TLS-free private network (keep `true` if TLS is enabled; never
  send unencrypted connections over the public internet)
- `APPROVED_OIDC_SUB`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (`OIDC_ISSUER` defaults to
  `https://auth.homelab.einzelmensch.de` in `compose.coolify.yaml`)
- `OPENCODE_API_KEY`, `TYPESAFE_API_KEY` for AI features. Missing credentials disable the
  corresponding provider; saved captures still publish with fallback metadata.

Behind Coolify's trusted proxy, `compose.coolify.yaml` sets `PROTOCOL_HEADER=x-forwarded-proto`.
The proxy must preserve the public `Host` header (or also set `HOST_HEADER=x-forwarded-host` if it
rewrites `Host`). Never expose the Node port directly with trusted-header settings.

The image builds without `.env`, production credentials, or database access using synthetic build
values only. Startup rejects missing or invalid runtime variables. Do not put literal `$SERVICE_*`
references in local `.env` or `docker run --env-file` files: Node and Docker do not expand them.

For preview deployments, use an isolated database and add the preview's callback URL
(`https://PREVIEW_DOMAIN/api/auth/callback/pocket-id`) to the Pocket ID client, or give previews a
client of their own. Never point automated
previews at the production database.

### Direct Dockerfile alternative

If deploying with `/Dockerfile` (stage `runtime`, port `3000`) instead of Compose, provision all
required variables in `.env.example` at runtime, including `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`,
`ANALYTICS_FINGERPRINT_KEY`, and `PROTOCOL_HEADER=x-forwarded-proto`.

## PostgreSQL setup and backups

- Run PostgreSQL 15 or newer (analytics views use `security_invoker`) with a persistent volume and
  public access disabled.
- Use a dedicated non-superuser login role that owns the application database (for example
  `memories_app`). Run schema migrations as that owner role, not as the bootstrap superuser:
  RLS-enabled analytics and labels tables have no public policies and rely on table ownership.
- Configure scheduled, encrypted **off-server** backups and retention in Coolify, and periodically
  verify restores into a disposable database. A persistent volume or same-server backup is not
  disaster recovery, and scheduled dumps do not provide point-in-time recovery.
- Coolify can also restore a PostgreSQL archive via the database's **Import Backup** page. If a
  restored database is owned by `postgres`, transfer ownership of the database and application
  tables, views, and functions back to the non-superuser app role.

## Migrations before each release

Run migrations **from the new release image**, on the database's network, before routing traffic
to that release:

```sh
docker run --rm --network YOUR_COOLIFY_NETWORK \
  --env-file /secure/path/memories.runtime.env \
  YOUR_RELEASE_IMAGE node scripts/migrate.mjs
```

Use the actual image tag and destination network from Coolify's deployment details. The env file
lives on the server outside the checkout, readable only by its owner, and needs the **resolved**
`DATABASE_CONNECTION_STRING`. For `psql`, TLS is controlled by `sslmode` in that URL (or
`PGSSLMODE`), **not** `DATABASE_SSL` — use `sslmode=disable` on a TLS-free private network.

Run one migration job at a time; the runner reapplies the idempotent SQL files in `migrations/` and
has no migration lock or version ledger. Abort deployment if migrations fail. For future
incompatible schema changes, use a maintenance window or expand/contract migrations.

### Capture worker

Keep at least one Node replica running. No extra service, scheduler or HTTP keep-alive is needed.
Each process runs two capture slots; a rolling restart can interrupt a provider call, but the
database lease expires after 90 seconds. Back up the entire database, including pending captures
and receipts. Never run a development worker against the deployed database unless you intend it
to process real captures with its configured providers. Keep the analytics key stable: it also
authenticates capture retry fingerprints.

Check logs for failed enrichment, worker database failures or captures older than five minutes.
For an overdue queue, check migrations, database permissions/connectivity and running replicas.
Inspect only counts and timestamps, not private Markdown. Do not truncate the queue or reset live
leases. Provider failures alone should reach fallback after at most three calls. A data constraint
that still fails with minimal metadata logs “Memory capture needs database repair” and sets
`next_attempt_at` to `infinity`. These captures remain in exports. Back up the database, investigate
the reported SQLSTATE and fix the constraint or conflicting data before resetting that specific row's
`next_attempt_at` to `now()`.

```sql
SELECT count(*) AS pending, min(captured_at) AS oldest, min(next_attempt_at) AS next_due,
       count(*) FILTER (WHERE lease_until < now()) AS expired,
       count(*) FILTER (WHERE next_attempt_at = 'infinity') AS needs_repair
FROM memory_captures;
```

## Local development against the Coolify database

For an intentionally shared board, local development can reach the Coolify PostgreSQL container
through SSH without publishing a database port. Keep both local database URLs in the ignored `.env`,
using the application role/password/database with host `127.0.0.1`, port `15432`, and
`sslmode=disable`. Set `DATABASE_SSL=false` and `DATABASE_SSH_HOST=USER@YOUR_SERVER`. Preserve the
local OAuth URL and credentials. Keep `.env` readable only by its owner.

`vp run db:tunnel` listens only on loopback and carries each PostgreSQL connection over SSH.
Run it in a separate terminal before `vp run db:migrate` or `vp dev`, and restart it after reboot.
SSH host-key checking and noninteractive authentication stay enabled; verify the server key through
a trusted channel before adding it to your known hosts.

The SSH account/key must have a **forced command limited to the database stream**, rather than a
shell. On the Coolify host, an administrator can append this restricted entry to the account's
`authorized_keys`, using the developer's public key and the actual database container name:

```text
restrict,command="exec docker exec -i YOUR_DATABASE_CONTAINER nc 127.0.0.1 5432" ssh-ed25519 YOUR_PUBLIC_KEY memories-local-db-only
```

This also works when `AllowTcpForwarding` is disabled. Confirm `nc` exists in that container first.
The command resolves the container by name on every connection, so changing Docker IPs does not
break access. Remove that authorized-key entry to revoke access. Never copy Coolify's private SSH
key to a workstation. The script is intended only for a key with this forced command.

Local writes and migrations affect the deployed board when connected to it. **Never run
`DATABASE_INTEGRATION_TEST=1` against the live board** — it truncates cards and modifies labels.
Use a disposable database (or `vp run db:mock`) for integration tests and schema experiments.

## Verification checklist

- Sign in as the approved Pocket ID account; confirm other accounts cannot open the board.
- Create, edit, move, and archive a temporary card, and edit a label; confirm state after reload
  (including in a fresh browser profile so browser cache cannot mask database issues).
- Open two tabs: edits in one must update the other without reload, including after staying open
  beyond 60 seconds.
- Restart or redeploy the app: live updates should recover automatically and an accepted capture
  should publish once even with its originating tab closed.
- Verify AI title/label enrichment and exploration separately.

References: [Coolify Dockerfile deployments](https://coolify.io/docs/applications/builds/dockerfile),
[Compose generated values](https://coolify.io/docs/applications/builds/docker-compose#generated-stack-values),
[health checks](https://coolify.io/docs/applications/configuration/health-checks), and
[SvelteKit Node proxy settings](https://svelte.dev/docs/kit/adapter-node#Environment-variables).

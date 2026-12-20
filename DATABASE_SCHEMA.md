# Database schema

The authoritative database is one local SQLite file, **not** the TanStack browser cache.
[Drizzle tables](src/lib/server/db/schema.ts) describe the application and Better Auth schema.
`drizzle/*/migration.sql` is the release history; `migrations/` is the frozen PostgreSQL
fixture history for [import and cutover](COOLIFY.md#postgresql-cutover). Never run those
PostgreSQL scripts against SQLite or use the JSON export as a database backup.

## Opening and changing the schema

Node 26's built-in `node:sqlite` uses WAL, foreign keys, FULL synchronous commits and a five-second
busy timeout. SvelteKit initializes storage at runtime before serving or starting capture work.
Better Auth uses its own native connection to keep asynchronous adapter transactions separate from
the board. Build-time route analysis uses no board file. A separate SQLite exclusive lock on
`<file>.lock` lasts for the process lifetime, not a long transaction on the board. The OS releases
it on crash. Use one canonical path on a local disk; do not delete the lock to force a rollout.

Change the schema, run `pnpm exec drizzle-kit generate --name <description>` and inspect the SQL
and snapshots. Use `--custom` for data and report migrations. Commit the generated folder; never
modify applied SQL or run schema push in production. Startup checks ordered migration names and
hashes in `__drizzle_migrations`, refusing unrelated files, divergence or downgrades. Before
applying pending files to an existing board, it writes and verifies a consistent `VACUUM INTO`
backup. Migration or backup errors abort startup. See [recovery](COOLIFY.md#backups-and-restore).

## Cards and vocabulary

UUIDs are text. Board, queue and analytics timestamps are Unix milliseconds; the board API exposes
UTC ISO strings. Auth dates are ISO text as required by Better Auth's SQLite adapter. Cards store
kind, title, exact Markdown, coordinates, archive state and creation/content-edit times. Links
are derived from Markdown. Moves, archive and restore do not change the edit time.

`memory_labels` holds ID, name, kind and description. A unique normalized Unicode case key avoids
SQLite's ASCII-only NOCASE. `card_labels` holds unique card/label pairs and ordered slots 0–199.
Names and kinds are joined at read time. Writes deduplicate and resolve names against the current
catalog and reject unknown selections. Rename, retype and deletion touch all assigned cards,
including archived ones, in the same transaction. Description-only edits do not. Foreign keys
cascade assignment deletion, never card deletion. Initial vocabulary is seeded once; imports
replace it completely, including deletions.

All board writes use short synchronous immediate transactions. Publication and MCP placement
read current cards after taking the writer lock. Manual layout Apply compares reviewed active IDs
and coordinates before changing anything. On commit the process invalidates the live queries.
Each subscription registers before its first read; changes during a read or a slow yield coalesce.
Reconnects read complete snapshots ordered by creation time and ID. There is no cross-process bus:
do not run multiple servers or edit the database externally while serving.

## Living Themes

`themes` stores a title, Markdown body with `?memory=<id>` citations, status (proposed, active or hidden)
and creation and update times. A pending update occupies the nullable `proposed_title`, `proposed_body`,
`proposed_card_ids` (full JSON array) and `proposed_at` on an active row. Keep both creates a separate
active row. No review history is retained.

`theme_cards` keys each theme/card pair. Removal and rejected additions leave an excluded link until
the owner includes it again. Archive temporarily hides links. Deleting either endpoint cascades only
to its links. Themes stream separately from the card cache and are included in SQLite backups,
outside the v4 content export.

## Relationships

[Server-only operations](src/lib/server/relationships.ts) use the board database, not the
embedding cache. They do not edit cards, trigger discovery or expose an endpoint.

- `recordDiscoveries(seed, method, results)` atomically replaces one seed's outgoing list in
  `relationship_discoveries`. Pass the original `Card` snapshots used for ranking, a stable
  method/version key (including model and retrieval recipe), and ordered `{ card, score }`
  results. Rank is one-based, not inferred from score. An empty list clears that seed.
  Missing, archived, changed, duplicate or self targets abort the whole write.
- `setRelationshipDecision(a, b, decision)` stores one `confirmed`, `rejected` or `manual`
  choice per sorted UUID pair in `relationship_decisions`. Both cards must be active. A new
  choice replaces the old one; `null` removes it, revealing any still-current discoveries.
- `listRelationships(seedId, method)` returns `links` in rank order, then owner-only links by
  ID. Each has the other card's `id`, nullable `decision` and nullable `{ rank, score }`
  `evidence`. Owner links apply both ways; evidence never reverses. Rejected pairs are omitted
  from links in both directions, including after recomputation, and listed separately as
  `rejectedIds` for undo.

Evidence is current only for the requested method and matching SHA-256 fingerprints of both
cards' kind, title, exact Markdown, tags and topics. Moves don't matter. Archive hides a pair;
restore reveals the choice and any matching evidence. Permanent deletion cascades through both
tables. Neither a changed model nor discarded results erase decisions.

The [v4 content export](README.md#export) adds a required `relationshipDecisions` array
of `{ firstId, secondId, decision }` in pair order, separate from Markdown URLs in `links`.
Each pair occurs once, with `firstId < secondId` and both UUIDs in `memories` (active or
archived, never pending). [Local seeding](README.md#local-development-snapshot) restores
these rows with the cards in one transaction. V3 has no decisions. Only a full
[SQLite backup](COOLIFY.md#backups-and-restore) also retains discovery evidence.

### Optional background judgments

`relationship_judgments` caches one result per canonical unordered card pair, with a
versioned model/recipe, hash of the exact text sent, usefulness probability and conditional
relationship kind. It contains no card text. Both foreign keys cascade on deletion. Replacing
local discovery results does not erase the cache or owner decisions. Only matching cache
entries for current eligible evidence can affect ordering, never eligibility or owner choices.

`relationship_judgment_usage` counts attempted background requests per UTC date, reserved
atomically before dispatch. It is independent of card deletion and cache replacement.
Both tables are part of SQLite backups, not content exports. Restoring an older backup or
creating another board can reset the board-local allowance, not the provider's bill.

## Saved captures

Save commits a `memory_captures` row before acknowledgement. The ID and SHA-256 digest of the parsed
request (including UUID but excluding viewport) preserve PostgreSQL retry semantics. A matching
retry succeeds even after edits. Permanent deletion clears the digest but retains the ID. Only
pending payloads contain the Markdown, optional metadata, exploration origin and fallback point.
The export reads cards, vocabulary, owner decisions and public pending fields in one transaction.

One atomic claim increments attempts and sets a 90-second deadline. Enrichment runs outside the
transaction. Retries and publication check both the attempt number and lease expiry. Publication
re-reads saved input and surviving label IDs, computes a free position, consumes the pending payload
and inserts one card with the original capture timestamp in one transaction. Failure rolls back
both writes. An expired lease can be reclaimed. A pending payload with a null next attempt needs
manual repair; it remains exportable. Only published cards enter live snapshots.

## Exploration analytics

Enrichment attempts, historical reviews, exploration runs and events keep counts, identifiers,
fingerprints, provider cost, timings, usage and safe outcomes, not provider payloads or private
text. Fingerprint arrays are JSON; costs use SQLite REAL. Supplied titles are excluded from
generated-title acceptance. A unique partial index limits `idea_saved` to once per card.
Publication records it in a savepoint so telemetry failure does not lose the capture. Deleting a
card nulls analytics references. Automated enrichment does not invent review records.

The `analytics_ai_enrichment_*` daily, failure, latency, usage, review and acceptance views and
`analytics_ai_exploration_daily` / `analytics_ai_exploration_funnel` remain available. Days are UTC;
the latency views use Node 26 SQLite's `percentile_cont` (some external SQLite shells omit it).
The file, its WAL and backups are private. Instead of PostgreSQL grants and RLS, restrict the
directory to the app account and protect access at the web and MCP boundaries.

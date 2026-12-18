# Database schema

`migrations/0001_cards.sql` owns the cards table and its change-notification trigger;
`migrations/0002_better_auth.sql` owns Better Auth's user, session, account, and verification
tables; `migrations/0003_enrichment_analytics.sql` owns the private AI-enrichment analytics tables,
views, row-level security, and grants. `migrations/0004_card_kind.sql` adds the card kind
(`memory`, `idea`, or `note`), assigning `memory` to all existing cards.
`migrations/0005_drop_card_links.sql` removes the unused stored links column.
`migrations/0006_managed_labels.sql` adds the private `memory_labels` catalog and assignment triggers.
`migrations/0007_exploration_analytics.sql` adds private exploration run/event analytics and
distinguishes generated titles from titles supplied by an exploration draft.
`migrations/0008_refine_tag_descriptions.sql` narrows the four default broad tags to the owner's
intended meanings, updating only descriptions that still match the original defaults.
`migrations/0009_memory_captures.sql` separates accepted Markdown from published cards.
Run all migrations with `vp run db:migrate` before starting the application. Runtime application
code never creates or alters schema.

Each card stores its UUID, kind, title, Markdown body, canvas coordinates, tags, topics,
archive flag, creation timestamp, and last content-edit timestamp. Moving, archiving, or restoring a
card does not change its content-edit timestamp. Application reads return complete snapshots ordered
by `created_at, id`; links are re-derived from the Markdown body.

The `cards_changed` trigger publishes an empty payload only after a transaction commits. It is an
invalidation signal: application processes re-read the table rather than treating notifications as
card data or event history. The label catalog publishes on the same channel.

## Saved captures

Each `memory_captures` row starts with a validated pending payload: Markdown, supplied metadata,
source/exploration context and a fallback point. The row also stores resolved label IDs and the
capture time. Only pending payloads enter the version-3 export, read in the same repeatable-read
transaction as cards and labels. They never enter live snapshots. RLS and revocations restrict access.

The UUID primary key deduplicates concurrent inserts. PostgreSQL computes a SHA-256 digest of the
normalized request (including the random UUID, excluding the viewport). After publication the payload
and label IDs are cleared. The digest distinguishes a matching retry from a changed draft even after
the card has been edited. Permanent deletion clears the digest but retains the UUID to prevent
resurrection. No analytics secret is involved.

A single committed `SKIP LOCKED` claim advances `next_attempt_at` by 90 seconds and increments
`attempts`. Retry and publication require the same attempt number before its deadline. Enrichment
runs outside the transaction. Publication takes the placement lock, resolves surviving label IDs under
row locks and uses the current board. Supplied labels precede suggestions. In one transaction it
inserts the card with the original Markdown and timestamp and clears the pending payload. The existing
card trigger invalidates snapshots on commit. Failure rolls back both
changes; the worker can reclaim a timed-out attempt. A pending payload with no next attempt needs manual repair.

## Managed vocabulary

`memory_labels` stores a UUID, case-insensitively unique name (1–40 characters), kind
(`tag` or `topic`), and enrichment description (up to 1,000 characters). The initial migration
seeds the default vocabulary and backfills custom labels, including archived-card assignments.
Seeding runs only when the catalog is first created; subsequent migrations preserve edits/deletions.
Description upgrades do not reclassify existing cards.

Cards continue to use their existing string arrays. A before-write trigger validates labels,
canonicalizes names, deduplicates assignments, and places each label in the array matching its
current catalog kind. Unknown labels are rejected rather than silently discarded. Matching
definitions are locked during card writes to protect against concurrent renames or deletions.

Catalog rename/type changes cascade to assigned cards in the same transaction. Deleting a label
removes its assignments while retaining the cards. Both operations update affected cards'
content-edit timestamps; changing only a description does not. The catalog uses row-level security
and revokes `PUBLIC` access; app remote functions require the approved session.

## Exploration analytics

`analytics_ai_exploration_runs` records related-card and reflection operations: session, provider,
model, outcome, latency, token usage, context/result counts, and a safe error category.
`analytics_ai_exploration_events` records opening/closing, card inclusion/removal, draft selection,
draft cancellation, and successful saves. Saves are recorded by the server only after card
insertion succeeds, within the publication transaction; client telemetry cannot report a successful save. A saved card is counted
once. Session/run IDs connect a reflection, its draft enrichment, and the eventual saved card.

Analytics retain counts and identifiers, without question text, card bodies, generated ideas, or
provider error payloads. Both tables use row-level security and revoke `PUBLIC` access.
Telemetry failures are logged without blocking the interaction.

`analytics_ai_exploration_daily` summarizes operation outcomes, latency, and usage.
`analytics_ai_exploration_funnel` summarizes each session's card additions, drafts, cancellations,
and saves. Enrichment attempts record `title_source` and optional exploration session/run IDs;
supplied titles are excluded from generated-title acceptance rates. Automated captures record
enrichment attempts, never reviews or inferred user acceptance. Historical reviews remain intact.

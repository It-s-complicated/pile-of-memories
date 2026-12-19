# Inspect candidate themes privately

From the worktree root with Node 26 and dependencies installed:

```sh
node scripts/themes.ts .data/mock.sqlite .data/themes.json
```

Use a **closed, standalone local board** with the [relationship tables](DATABASE_SCHEMA.md#relationships), not a content export, embedding cache or ratings file. Stop the local server first and keep the file unchanged throughout. Input: `.data/NAME.sqlite` or `.data/snapshot/board.sqlite`, no links. SQLite opens it read-only and immutable to avoid creating sidecars. If there is a WAL, SHM or rollback journal, the command refuses to proceed. **Don't delete sidecars**; use a cleanly closed board instead.

Output must be a **new** `.data/NAME.json` file (mode `0600`). Success is silent. IDs, labels and relationships are private even without titles or Markdown. Keep the report in this worktree's ignored `.data/`; never publish, serve or commit it. The command doesn't load `.env`, contact services, run models, change the board or create pages.

## What to inspect

Each candidate is a trio of active cards. Follow `sourceIds` back to the original memories. Look for an idea common to all three; a connection might instead be a contrast or a coincidence. `topics` and `tags` are only existing labels shared by all three. No label is required or assigned. A card can participate in several trios; no one theme has to win.

Check the three `pairs` for support:

- An owner `manual` or `confirmed` decision suffices in either direction, even after edits. A rejection rules out the entire trio.
- Otherwise **both** cards must rank the other in the first four, each with cosine similarity at least 0.65. `forward` is `a` → `b`; `reverse` is `b` → `a`. A top-24 list can include every other card on a small board. These stricter cutoffs are experimental, not calibrated probabilities.

Only saved discoveries matching both current card fingerprints count. `method` identifies the single local cosine recipe and model digest found among those rows. With no matches, mixed methods or an unsupported recipe, `method` is `null` and only owner links count. The offline snapshot can't establish whether indexing finished or which model is deployed now. It does not use cached provider judgments.

`activeCards` counts all active cards, including those outside trios. Empty `candidates` means insufficient support under this rule, not absence of themes. Chains and one-way links won't qualify. Dense groups may generate many similar trios (four fully connected cards yield four); use small boards. Order is by ID, not quality. Review privately before drawing conclusions.

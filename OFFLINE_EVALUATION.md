# Blind evaluation of saved rankings

Use Node 26 from the worktree root. `evaluate.ts` needs no board, model, provider or `.env`.
Keep everything private: use regular, unlinked `.data/NAME.json` files in this worktree
(ignored by Git and Docker). Outputs are new files only, mode `0600`. `evaluate.ts` prints
nothing on success. Never commit, upload or serve these files.

## Inspect local discovery and optionally freeze rankings

Stop the server and embedding commands first. Use a trusted local `.data/NAME.sqlite` or
`.data/snapshot/board.sqlite` only. Keep the files unchanged until the command exits. It opens
SQLite read-only and immutable; links and leftover WAL, SHM or journal files are refused.
Don't delete those files to bypass the check. No migrations, `.env`, inference or network.

```sh
node scripts/discovery.ts .data/mock.sqlite mock
node scripts/discovery.ts .data/mock.sqlite mock --model /path/to/model --export .data/pack.json
```

Both print aggregate JSON only. Choose `mock` or `live` explicitly: **both are offline** and
select only the matching Jev 1.14 pair-v1 cache. To check the model hash, supply the same
files used for [indexing](README.md#offline-related-memories-optional) as regular files, not
symlinks or hard links. Only the local 8,192-token recipe is supported. The production model
directory is refused and 2,048-token evidence won't match. Without `--model`, model-dependent
counts are unknown (`null`).

- Embedding coverage checks input fingerprints, not vector integrity. Discovery evidence is
  directional: inactive or changed endpoints are excluded first, then other methods. Current
  means a match for the supplied model and both source fingerprints, **not** proof of a
  completed pass. `visibleLinks` counts directions after owner choices, including owner-only
  links. Owner counts are unordered active pairs, with inactive choices counted separately.
- `judgments.kinds` counts matching active text/recipe cache entries, including low scores and
  pairs no longer eligible. `eligible` counts distinct undecided pairs in either current top
  eight. `strong` is the subset of scored pairs at or above 0.7; missing is not negative.
  Attempts are board-wide background reservations across recipes, not successes or cost.
  Worker state, last successful pass and failure counts aren't persisted.

Only `--export` writes a file. It requires a supplied model and some current evidence. The
private pack compares saved `local` order with offline `cached-mock` or `cached-live` promotion,
using the same owner rules, slots and fallback as relationship reads. Check coverage first:
partial results and empty rows are retained; the orders may be identical. This measures
owner-adjusted lists before the reader groups and limits them, not independent retrieval
quality. All active cards are seeds in creation time then ID order. The hash binds that
ordered UUID list and exact source fingerprints
(kind, title, Markdown, tags, topics), not scores or positions. Use the pack with `blind` below.

## Replay existing judgments

Use local copies of the matching pack and sparse `{hash, ratings}` JSON. For the first
five entries of `seeds` at depth five:

```sh
node scripts/evaluate.ts score .data/pack.json .data/report.json --ratings .data/ratings.json --first 5 --k 5
```

Defaults: all listed seeds and `--k 5`. For another fixed subset, put just those indexes
in `seeds` in a copy of the pack; **don't renumber cards or move ranking rows**.
The script requires equal snapshot hashes. It cannot reconstruct or verify the source
snapshot itself. Old judgments measure only the pairs already reviewed, not generalization.

## Fresh held-out evaluation

Freeze methods, candidate lists, cutoff and held-out seeds before review. Keep pairs used
for tuning out of the holdout, including reversed pairs. Example synthetic pack:

```json
{
  "hash": "fixture",
  "seeds": [2, 0],
  "ranks": {
    "a": [[2, 1], null, [0, 1]],
    "b": [[1, 2], null, [1, 0]]
  }
}
```

Indexes are zero-based. `ranks[method][seed]` is an ordered array of neighbor indexes;
use `[]` for no results. Unselected rows can be `null`. Legacy `groups` are ignored.
For new packs, include `cardIds`, an array mapping each index to its existing card UUID.
Use an opaque snapshot hash tied to the ordered IDs and original Markdown. Never reuse
it after reordering or editing cards. Legacy packs without `cardIds` need their original
private index lookup; indexes aren't durable identities.

```sh
node scripts/evaluate.ts blind .data/pack.json .data/review.json --k 1
node scripts/evaluate.ts score .data/pack.json .data/report.json --ratings .data/review.json --k 1
```

Between commands, review only the worksheet and the corresponding original Markdown.
It lists each unordered `min:max` pair once in deterministic hash order, with no methods,
ranks, retrieval scores or text. If available, `cardIds` maps the referenced indexes to UUIDs.
Replace `null` values in `ratings` with **0** unrelated, **1** weak, **2** meaningful or
**3** valuable surprise. Leave uncertain pairs `null` or absent. To resume an old review
instead, add `--ratings .data/ratings.json` to `blind`; only in-scope judgments carry over.

## Reading the report

Self matches and repeats are removed before taking each top k. Missing ratings never
promote lower results. Each display counts: if A recommends B and B recommends A, the
same judgment counts twice for that method. Overall metrics pool displays; compare
`perSeed` to see whether a single seed drives a difference.

`coverage` is rated / displayed. `mean` and the fractions `useful` (≥2), `surprises` (=3)
and `unrelated` (=0) use only rated displays. Zero denominators give `null`.
`complete` requires every requested slot to be filled and rated, for every method.
Check `slots`, `displayed` and `rated`: even 100% coverage can hide short lists.
Treat incomplete comparisons as descriptive only, not a winner.

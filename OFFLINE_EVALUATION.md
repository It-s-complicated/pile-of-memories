# Blind evaluation of saved rankings

Use Node 26 from the worktree root. No board, model, provider or `.env` is involved.
Keep everything private: use regular, unlinked `.data/NAME.json` files in this worktree
(ignored by Git and Docker). Outputs are new files only, mode `0600`; nothing is printed
on success. Never commit, upload or serve these files.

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

import { hash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";

class EvaluationError extends Error {}

const index = z.int().nonnegative();
const snapshot = z.string().min(1);
const packSchema = z.object({
  hash: snapshot,
  cardIds: z.array(z.uuid().toLowerCase()).optional(),
  seeds: z.array(index).min(1),
  ranks: z.record(z.string().min(1), z.array(z.array(index).nullable())),
});
const pair = z
  .string()
  .regex(/^(0|[1-9]\d*):[1-9]\d*$/)
  .refine((key) => {
    const [a, b] = key.split(":").map(Number);
    return a < b && Number.isSafeInteger(b);
  });
const judgments = z.object({
  hash: snapshot,
  ratings: z.record(pair, z.int().min(0).max(3).nullable()),
});

// Keep the cutoff independent of which pairs the owner has judged.
function top(seed: number, row: number[] | null, k: number) {
  if (!row) throw new EvaluationError("Missing ranking for a selected seed");
  const pairs = new Set<string>();
  for (const other of row) {
    if (seed === other) continue;
    pairs.add(seed < other ? `${seed}:${other}` : `${other}:${seed}`);
    if (pairs.size === k) break;
  }
  return [...pairs];
}

function summarize(pairs: string[], ratings: z.infer<typeof judgments>["ratings"], slots: number) {
  const values = pairs.map((key) => ratings[key]).filter((value) => value != null);
  const rated = values.length;
  const rate = (count: number) => (rated ? count / rated : null);
  return {
    complete: rated === slots,
    slots,
    displayed: pairs.length,
    rated,
    coverage: pairs.length ? rated / pairs.length : null,
    mean: rate(values.reduce((sum, value) => sum + value, 0)),
    useful: rate(values.filter((v) => v >= 2).length),
    surprises: rate(values.filter((v) => v === 3).length),
    unrelated: rate(values.filter((v) => v === 0).length),
  };
}

const file = z.string().regex(/^\.data\/[\w.-]+\.json$/);
const positive = z.coerce.number().int().positive();
const args = z.object({
  positionals: z.tuple([z.enum(["blind", "score"]), file, file]),
  values: z.object({ k: positive, first: positive.optional(), ratings: file.optional() }),
});

function read<T>(path: string, schema: z.ZodType<T>) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1)
    throw new EvaluationError("Expected a regular file without links");
  return schema.parse(JSON.parse(readFileSync(path, "utf8")));
}

function main() {
  const {
    positionals: [command, input, output],
    values: { k, first, ratings },
  } = args.parse(
    parseArgs({
      allowPositionals: true,
      options: {
        k: { type: "string", default: "5" },
        first: { type: "string" },
        ratings: { type: "string" },
      },
    }),
  );
  if (command === "score" && !ratings) throw new EvaluationError("Scoring requires --ratings");
  if (!lstatSync(".data").isDirectory())
    throw new EvaluationError("Expected a local .data directory");
  const pack = read(input, packSchema);
  const { cardIds } = pack;
  const seeds = pack.seeds.slice(0, first);
  if (new Set(seeds).size !== seeds.length || (first && seeds.length !== first)) {
    throw new EvaluationError("Expected the requested number of distinct seeds");
  }
  const methods = Object.entries(pack.ranks).map(([method, rows]) => ({
    method,
    lists: seeds.map((seed) => top(seed, rows[seed], k)),
  }));
  if (!methods.length) throw new EvaluationError("No rankings to compare");
  const prior: z.infer<typeof judgments> = ratings
    ? read(ratings, judgments)
    : { hash: pack.hash, ratings: {} };
  if (prior.hash !== pack.hash)
    throw new EvaluationError("Ratings hash does not match the ranking pack");

  const pairs = new Set(methods.flatMap(({ lists }) => lists.flat()));
  const indexes = new Set([...pairs].flatMap((key) => key.split(":").map(Number)));
  if (
    cardIds &&
    (new Set(cardIds).size !== cardIds.length || [...indexes, ...seeds].some((i) => !cardIds[i]))
  ) {
    throw new EvaluationError("Expected unique card IDs covering all selected cards");
  }
  if (command === "blind") {
    // Order by snapshot and pair alone, never by rank, seed or method order.
    const ordered = [...pairs]
      .map((key) => ({ key, order: hash("sha256", `${pack.hash}:${key}`, "buffer") }))
      .sort((a, b) => a.order.compare(b.order));
    write(output, {
      hash: pack.hash,
      cardIds: cardIds && Object.fromEntries([...indexes].map((i) => [i, cardIds[i]])),
      ratings: Object.fromEntries(ordered.map(({ key }) => [key, prior.ratings[key] ?? null])),
    });
    return;
  }
  const results = methods.map(({ method, lists }) => ({
    method,
    ...summarize(lists.flat(), prior.ratings, seeds.length * k),
    perSeed: lists.map((list, i) => ({ seed: seeds[i], ...summarize(list, prior.ratings, k) })),
  }));
  write(output, { hash: pack.hash, k, complete: results.every((r) => r.complete), results });
}

function write(path: string, data: unknown) {
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
}

try {
  main();
} catch (error) {
  // Parser and filesystem diagnostics can include private input or paths.
  console.error(
    error instanceof EvaluationError
      ? error.message
      : "Check arguments, pack, ratings and local .data files. Output must not exist.",
  );
  process.exitCode = 1;
}

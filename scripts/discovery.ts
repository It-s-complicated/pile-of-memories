import { hash } from "node:crypto";
import { lstatSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/node-sqlite";
import * as z from "zod";
import { readCards, relationshipFingerprint } from "../src/lib/server/db/read-cards.ts";
import {
  currentEvidence,
  ownerDecisions,
  resolveRelationships,
} from "../src/lib/server/db/read-relationships.ts";
import {
  decisions,
  discoveries,
  judgmentKinds,
  judgments,
  judgmentUsage,
  relationshipDecisions,
} from "../src/lib/server/db/schema.ts";
import { embeddingInput, embeddingBoardPath } from "../src/lib/server/embeddings.ts";
import { CANDIDATE_LIMIT } from "../src/lib/server/exploration-candidates.ts";
import {
  eligibleJudgments,
  judgmentText,
  pair,
  promoteJudgments,
  strongJudgment,
} from "../src/lib/server/judgment-ranking.ts";
import { localCacheFiles, localModelFiles, modelKey } from "./local-embeddings.ts";
import { productionModel } from "./production-embeddings.ts";

const args = z.object({
  positionals: z.tuple([embeddingBoardPath, z.enum(["mock", "live"])]),
  values: z.object({
    model: z.string().min(1).optional(),
    export: z
      .string()
      .regex(/^\.data\/[\w.-]+\.json$/)
      .optional(),
  }),
});

function checkFile(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== resolve(path)) throw new Error();
}

// Even readOnly connections can create WAL/SHM files. Require a cleanly stopped board
// before using immutable, which does not participate in locking or read pending WAL.
function openStopped(path: string) {
  checkFile(path);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) throw new Error();
  }
  return new DatabaseSync(`file:${path}?immutable=1`, { readOnly: true });
}

function embeddingCoverage(
  active: ReturnType<typeof readCards>,
  cache: DatabaseSync | undefined,
  key: string | undefined,
) {
  const rows = cache?.prepare("SELECT id, fingerprint FROM embeddings").all() ?? [];
  const fingerprints = new Map(rows.map((row) => [row.id, row.fingerprint]));
  const present = active.filter((card) => fingerprints.has(card.id));
  const matches = key
    ? present.filter((card) => fingerprints.get(card.id) === embeddingInput(key, card).fingerprint)
        .length
    : null;
  return {
    cachePresent: !!cache,
    missing: active.length - present.length,
    inactive: rows.length - present.length,
    current: matches,
    stale: matches === null ? null : present.length - matches,
  };
}

async function main() {
  const {
    positionals: [path, mode],
    values: { model, export: output },
  } = args.parse(
    parseArgs({
      allowPositionals: true,
      options: { model: { type: "string" }, export: { type: "string" } },
    }),
  );
  const { cachePath, existing } = localCacheFiles(path);
  if (model) {
    // The pinned server directory selects a different (2,048-token) recipe.
    if (resolve(model) === productionModel) throw new Error();
    for (const file of localModelFiles(model)) checkFile(file.path);
  }
  const key = model && (await modelKey(model));
  const method = key && `local-cosine-v1:${CANDIDATE_LIMIT}:${key}`;
  const recipe = `jev-1.14.0:pair-v1:${mode}`;
  using board = openStopped(path);
  using cache = existing ? openStopped(cachePath) : undefined;
  const db = drizzle({ client: board });
  const cards = readCards(db);
  const active = cards.filter((card) => !card.archived);
  const sources = new Map(active.map((card) => [card.id, relationshipFingerprint(card)]));
  const texts = new Map(active.map((card) => [card.id, judgmentText(card)]));
  const indexes = new Map(active.map(({ id }, i) => [id, i]));

  const evidence = db.select().from(discoveries).orderBy(discoveries.rank).all();
  const fresh = evidence.filter((row) => currentEvidence(row, sources));
  const current = fresh.filter((row) => row.method === method);
  const bySeed = Map.groupBy(current, (row) => row.seedId);
  const pairs = db.select().from(decisions).orderBy(decisions.firstId, decisions.secondId).all();
  const owner = { confirmed: 0, manual: 0, rejected: 0, inactive: 0 };
  for (const row of pairs) {
    if (!sources.has(row.firstId) || !sources.has(row.secondId)) owner.inactive++;
    else owner[z.enum(relationshipDecisions).parse(row.decision)]++;
  }

  const kinds = { shared_theme: 0, complement: 0, tension: 0, evolution: 0 };
  const scores = new Map<string, number>();
  let staleOrInactive = 0;
  let otherRecipe = 0;
  for (const row of db.select().from(judgments).all()) {
    if (row.recipe !== recipe) otherRecipe++;
    else if (pair(texts, row.firstId, row.secondId)?.fingerprint !== row.fingerprint)
      staleOrInactive++;
    else {
      kinds[z.enum(judgmentKinds).parse(row.kind)]++;
      scores.set(`${row.firstId}:${row.secondId}`, row.usefulness);
    }
  }
  const byFirst = Map.groupBy(pairs, (row) => row.firstId);
  const bySecond = Map.groupBy(pairs, (row) => row.secondId);
  const eligiblePairs = new Set<string>();
  const local: number[][] = [];
  const promoted: number[][] = [];
  let visibleLinks = 0;
  for (const { id } of key ? active : []) {
    // All owners with smaller IDs come first, as in the server's canonical pair order.
    const choices = ownerDecisions(id, [...(bySecond.get(id) ?? []), ...(byFirst.get(id) ?? [])]);
    const { links } = resolveRelationships(id, bySeed.get(id) ?? [], choices, sources);
    const eligible = eligibleJudgments(links);
    const matches = new Map<string, number>();
    for (const link of eligible) {
      const pairId = [id, link.id].sort().join(":");
      eligiblePairs.add(pairId);
      const score = scores.get(pairId);
      if (score !== undefined) matches.set(link.id, score);
    }
    visibleLinks += links.length;
    if (!output) continue;
    local.push(links.map((link) => indexes.get(link.id)!));
    promoted.push(promoteJudgments(links, eligible, matches).map((link) => indexes.get(link.id)!));
  }
  const scored = eligiblePairs.intersection(scores);
  const today = new Date().toISOString().slice(0, 10);
  const usage = z
    .array(z.object({ day: z.string(), attempts: z.int().nonnegative() }))
    .parse(db.select().from(judgmentUsage).all());
  const report = {
    active: active.length,
    archived: cards.length - active.length,
    model: key ? "supplied" : "unknown",
    embeddings: embeddingCoverage(active, cache, key),
    evidence: {
      stored: evidence.length,
      staleOrInactive: evidence.length - fresh.length,
      otherMethod: key ? fresh.length - current.length : null,
      current: key ? current.length : null,
      seedsWithCurrentEvidence: key ? bySeed.size : null,
      visibleLinks: key ? visibleLinks : null,
    },
    owner,
    judgments: {
      recipe,
      matching: scores.size,
      kinds,
      staleOrInactive,
      otherRecipe,
      eligible: key
        ? {
            pairs: eligiblePairs.size,
            scored: scored.size,
            strong: [...scored].filter((id) => strongJudgment(scores.get(id))).length,
            missing: eligiblePairs.size - scored.size,
          }
        : null,
      attemptsAllRecipes: {
        todayUTC: usage.find((row) => row.day === today)?.attempts ?? 0,
        total: usage.reduce((sum, row) => sum + row.attempts, 0),
      },
      failedAttempts: null,
    },
  };
  if (output) {
    if (!current.length) throw new Error();
    const cardIds = z.array(z.uuid().toLowerCase()).parse([...indexes.keys()]);
    if (new Set(cardIds).size !== cardIds.length) throw new Error();
    const pack = {
      hash: hash("sha256", JSON.stringify([...sources])),
      cardIds,
      seeds: [...indexes.values()],
      ranks: { local, [`cached-${mode}`]: promoted },
    };
    writeFileSync(output, JSON.stringify(pack) + "\n", { mode: 0o600, flag: "wx" });
  }
  console.log(JSON.stringify(report, null, 2));
}

try {
  await main();
} catch {
  // Never echo private arguments, card data, database errors or model paths.
  console.error(
    "Usage: node scripts/discovery.ts BOARD (mock|live) [--model DIR] [--export .data/NEW.json]\nCheck local files and stop the server. Export requires current evidence for the supplied model.",
  );
  process.exitCode = 1;
}

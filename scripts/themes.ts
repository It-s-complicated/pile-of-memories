import { lstatSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { drizzle, type NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import { z } from "zod";
import { readCards, relationshipFingerprint } from "../src/lib/server/db/read-cards.ts";
import { decisions, discoveries } from "../src/lib/server/db/schema.ts";
import { embeddingBoardPath } from "../src/lib/server/embeddings.ts";
import { CANDIDATE_LIMIT } from "../src/lib/server/exploration-candidates.ts";

const localMethod = new RegExp(`^local-cosine-v1:${CANDIDATE_LIMIT}:[a-f0-9]{64}$`);
type Support = "confirmed" | "manual" | { rank: number; score: number };

function themes(db: NodeSQLiteDatabase) {
  const active = readCards(db).filter((card) => !card.archived);
  const cards = new Map(
    active.map((card) => [
      card.id,
      {
        fingerprint: relationshipFingerprint(card),
        links: new Map<string, Support>(),
        topics: card.topics,
        tags: card.tags,
      },
    ]),
  );

  // The live worker's current method isn't persisted. Never pool different model runs.
  const current = db
    .select()
    .from(discoveries)
    .all()
    .filter(
      (row) =>
        row.seedFingerprint === cards.get(row.seedId)?.fingerprint &&
        row.targetFingerprint === cards.get(row.targetId)?.fingerprint,
    );
  const methods = new Set(current.map((row) => row.method));
  const method =
    methods.size === 1 && localMethod.test(current[0].method) ? current[0].method : null;
  if (method) {
    for (const { seedId, targetId, rank, score } of current) {
      if (rank <= 4 && score >= 0.65) cards.get(seedId)!.links.set(targetId, { rank, score });
    }
  }
  for (const { firstId, secondId, decision } of db.select().from(decisions).all()) {
    const first = cards.get(firstId)?.links;
    const second = cards.get(secondId)?.links;
    if (!first || !second) continue;
    if (decision === "rejected") {
      first.delete(secondId);
      second.delete(firstId);
    } else {
      first.set(secondId, decision);
      second.set(firstId, decision);
    }
  }

  function pair(a: string, b: string) {
    const forward = cards.get(a)!.links.get(b);
    const reverse = cards.get(b)!.links.get(a);
    if (!forward || !reverse) return;
    return typeof forward === "string" ? { a, b, decision: forward } : { a, b, forward, reverse };
  }

  // A < B < C emits each triangle once. A bridge can participate in several.
  const candidates = [];
  for (const a of [...cards.keys()].sort()) {
    const first = cards.get(a)!;
    const neighbors = [...first.links.keys()].filter((id) => id > a).sort();
    for (const b of neighbors) {
      const ab = pair(a, b);
      if (!ab) continue;
      for (const c of neighbors) {
        if (c <= b) continue;
        const ac = pair(a, c);
        const bc = pair(b, c);
        if (!ac || !bc) continue;
        const shared = (key: "topics" | "tags") =>
          first[key].filter(
            (name) => cards.get(b)![key].includes(name) && cards.get(c)![key].includes(name),
          );
        candidates.push({
          sourceIds: [a, b, c],
          topics: shared("topics"),
          tags: shared("tags"),
          pairs: [ab, ac, bc],
        });
      }
    }
  }
  return { activeCards: active.length, method, candidates };
}

try {
  const [input, output] = z
    .tuple([embeddingBoardPath, z.string().regex(/^\.data\/[\w.-]+\.json$/)])
    .parse(process.argv.slice(2));
  const file = lstatSync(input);
  if (!file.isFile() || file.nlink !== 1 || realpathSync(input) !== resolve(input))
    throw new Error();
  // immutable avoids SQLite creating WAL/SHM files, but ignores pending journal data.
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (lstatSync(input + suffix, { throwIfNoEntry: false })) throw new Error();
  }
  using board = new DatabaseSync(`${pathToFileURL(input).href}?immutable=1`, { readOnly: true });
  const report = themes(drizzle({ client: board }));
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });
} catch {
  console.error("Check the closed local .data board and choose a new .data/NAME.json output.");
  process.exitCode = 1;
}

import { hash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { drizzle } from "drizzle-orm/node-sqlite";
import { readCards, relationshipFingerprint } from "../src/lib/server/db/read-cards.ts";
import { neighborLookup } from "../src/lib/server/embeddings.ts";
import { CANDIDATE_LIMIT } from "../src/lib/server/exploration-candidates.ts";
import { indexLocal, localCacheFiles, modelKey } from "./local-embeddings.ts";

const { boardPath, directory } = workerData;

async function discover(previous?: string) {
  const { cachePath } = localCacheFiles(boardPath);
  const key = await modelKey(directory);
  const method = `local-cosine-v1:${CANDIDATE_LIMIT}:${key}`;
  using board = new DatabaseSync(boardPath, { readOnly: true });
  using cache = new DatabaseSync(cachePath);
  const { indexed } = indexLocal(board, cache, key, directory);
  // Match the exact card snapshots to current vectors in one read transaction.
  const { cards, revision, neighbors } = drizzle({ client: board }).transaction((tx) => {
    const cards = readCards(tx).filter((card) => !card.archived);
    const inputs = cards.map((card) => [card.id, relationshipFingerprint(card)]);
    const revision = hash("sha256", JSON.stringify([method, inputs]));
    const unchanged = previous === revision && !indexed;
    return { cards, revision, neighbors: unchanged ? null : neighborLookup(board, cache, key) };
  });
  const rankings = [];
  if (neighbors) {
    const byId = new Map(cards.map((card) => [card.id, card]));
    for (const seed of cards) {
      const hits = neighbors(seed.id, CANDIDATE_LIMIT);
      // A new or edited card raced inference. Never publish a partial index.
      if (!hits) return null;
      const results = hits.map(({ id, score }) => ({ card: byId.get(id)!, score }));
      rankings.push({ seed, results });
    }
  }
  return { method, revision, rankings };
}

export type DiscoveryResult = Awaited<ReturnType<typeof discover>>;

parentPort!.on("message", async (previous?: string) => {
  try {
    parentPort!.postMessage(await discover(previous));
  } catch {
    // Don't forward errors or Python stderr: they can contain private text.
    parentPort!.postMessage(false);
  }
});

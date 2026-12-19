import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/node-sqlite";
import { z } from "zod";
import { explorationInputSchema } from "../src/lib/exploration.ts";
import { readCards } from "../src/lib/server/db/read-cards.ts";
import { currentNeighbors, embeddingBoardPath as path } from "../src/lib/server/embeddings.ts";
import {
  CANDIDATE_LIMIT,
  explorationCandidates,
} from "../src/lib/server/exploration-candidates.ts";
import { localCacheFiles, localEmbeddings, modelKey } from "./local-embeddings.ts";

export { modelKey };

const folder = z.string().min(1);
const args = z.union([
  z.tuple([z.literal("index"), path, folder]),
  z.tuple([z.literal("hybrid"), path, folder, z.uuid(), explorationInputSchema.shape.question]),
  z.tuple([
    z.literal("related"),
    path,
    folder,
    z.uuid(),
    z.coerce.number().int().positive().optional(),
  ]),
]);

async function main() {
  const parsed = args.safeParse(process.argv.slice(2));
  if (!parsed.success)
    throw new Error(
      "Usage: node scripts/embeddings.ts (index BOARD MODEL_DIR | related BOARD MODEL_DIR CARD_UUID [LIMIT] | hybrid BOARD MODEL_DIR CARD_UUID [QUESTION])\nBOARD: .data/NAME.sqlite or .data/snapshot/board.sqlite",
    );
  const [command, boardPath, directory, id, option] = parsed.data;
  if (command !== "hybrid") return localEmbeddings(boardPath, directory, id, option);

  const { cachePath, existing } = localCacheFiles(boardPath);
  using board = new DatabaseSync(boardPath, { readOnly: true });
  using cache = existing ? new DatabaseSync(cachePath, { readOnly: true }) : undefined;
  const key = cache ? await modelKey(directory) : undefined;
  // Read labels, text and vector fingerprints against one board snapshot.
  return drizzle({ client: board }).transaction((tx) => {
    const cards = readCards(tx);
    const seed = cards.find((card) => card.id === id && !card.archived);
    if (!seed) throw new Error("Expected an active seed card");
    const neighbors =
      cache && key ? currentNeighbors(board, cache, key, id, CANDIDATE_LIMIT) : undefined;
    return explorationCandidates(
      seed,
      cards,
      option,
      neighbors?.map(({ id }) => id),
    ).map(({ id, title }) => ({ id, title }));
  });
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await main(), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Embedding command failed");
    process.exitCode = 1;
  }
}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-sqlite";
import { z } from "zod";
import { explorationInputSchema } from "../src/lib/exploration.ts";
import { readCards } from "../src/lib/server/db/read-cards.ts";
import { currentNeighbors, indexMemories, relatedMemories } from "../src/lib/server/embeddings.ts";
import {
  CANDIDATE_LIMIT,
  explorationCandidates,
} from "../src/lib/server/exploration-candidates.ts";

const path = z
  .string()
  .regex(/^\.data\/[\w.-]+\.sqlite$/)
  .or(z.literal(".data/snapshot/board.sqlite"));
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

const adapter = fileURLToPath(new URL("./embed.py", import.meta.url));

// Fingerprint the actual files, not a mutable directory name or a user-supplied version.
export async function modelKey(directory: string) {
  const digest = createHash("sha256");
  for (const file of [
    adapter,
    join(directory, "tokenizer.json"),
    join(directory, "onnx/model.onnx"),
    join(directory, "onnx/model.onnx_data"),
  ]) {
    const part = createHash("sha256");
    for await (const chunk of createReadStream(file)) part.update(chunk);
    digest.update(part.digest());
  }
  return digest.digest("hex");
}

async function main() {
  const parsed = args.safeParse(process.argv.slice(2));
  if (!parsed.success)
    throw new Error(
      "Usage: node scripts/embeddings.ts (index BOARD MODEL_DIR | related BOARD MODEL_DIR CARD_UUID [LIMIT] | hybrid BOARD MODEL_DIR CARD_UUID [QUESTION])\nBOARD: .data/NAME.sqlite or .data/snapshot/board.sqlite",
    );
  const [command, boardPath, directory, id, option] = parsed.data;
  const cachePath = `${boardPath}.embeddings.sqlite`;
  const existing = lstatSync(cachePath, { throwIfNoEntry: false });
  if (
    realpathSync(boardPath) !== resolve(boardPath) ||
    (existing && (!existing.isFile() || existing.nlink !== 1))
  )
    throw new Error("Expected local files under .data without links");
  if (command === "related" && !existing) throw new Error("Run index first");

  using board = new DatabaseSync(boardPath, { readOnly: true });
  if (command === "hybrid") {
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

  const key = await modelKey(directory);
  using cache = new DatabaseSync(cachePath, { readOnly: command === "related" });
  if (command === "related") return relatedMemories(board, cache, key, id, option);
  return indexMemories(board, cache, key, (texts) => {
    const output = execFileSync("python3", ["-I", adapter, directory], {
      input: JSON.stringify(texts),
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    });
    return JSON.parse(output);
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

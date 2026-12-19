import { z } from "zod";
import { localEmbeddings } from "./local-embeddings.ts";

const path = z
  .string()
  .regex(/^\.data\/[\w.-]+\.sqlite$/)
  .or(z.literal(".data/snapshot/board.sqlite"));
const folder = z.string().min(1);
const args = z.union([
  z.tuple([z.literal("index"), path, folder]),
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
      "Usage: node scripts/embeddings.ts (index BOARD MODEL_DIR | related BOARD MODEL_DIR CARD_UUID [LIMIT])\nBOARD: .data/NAME.sqlite or .data/snapshot/board.sqlite",
    );
  const [, boardPath, directory, id, limit] = parsed.data;
  return localEmbeddings(boardPath, directory, id, limit);
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Embedding command failed");
  process.exitCode = 1;
}

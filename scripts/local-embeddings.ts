import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { indexMemories, relatedMemories } from "../src/lib/server/embeddings.ts";

const adapter = fileURLToPath(new URL("./embed.py", import.meta.url));

let previous: { revision: string; key: string } | undefined;

export function localModelFiles(directory: string) {
  return [
    adapter,
    join(directory, "tokenizer.json"),
    join(directory, "onnx/model.onnx"),
    join(directory, "onnx/model.onnx_data"),
  ];
}

function modelFiles(directory: string) {
  const files = localModelFiles(directory);
  const revision = files
    .map((file) => {
      const { dev, ino, size, ctimeNs, mtimeNs } = statSync(file, { bigint: true });
      return [dev, ino, size, ctimeNs, mtimeNs].join(":");
    })
    .join("/");
  return { files, revision };
}

// Reuse the content digest while the same local files are in place.
export async function modelKey(directory: string) {
  const { files, revision } = modelFiles(directory);
  if (previous?.revision === revision) return previous.key;

  const digest = createHash("sha256");
  for (const file of files) {
    const part = createHash("sha256");
    for await (const chunk of createReadStream(file)) part.update(chunk);
    digest.update(part.digest());
  }
  if (modelFiles(directory).revision !== revision) throw new Error("Model files changed");
  previous = { revision, key: digest.digest("hex") };
  return previous.key;
}

export function localCacheFiles(boardPath: string) {
  const cachePath = `${boardPath}.embeddings.sqlite`;
  const existing = lstatSync(cachePath, { throwIfNoEntry: false });
  if (
    realpathSync(boardPath) !== resolve(boardPath) ||
    (existing && (!existing.isFile() || existing.nlink !== 1))
  )
    throw new Error("Expected local files under .data without links");
  return { cachePath, existing };
}

export async function localEmbeddings(
  boardPath: string,
  directory: string,
  seedId?: string,
  limit?: number,
) {
  const { cachePath, existing } = localCacheFiles(boardPath);
  if (seedId !== undefined && !existing) throw new Error("Run index first");

  const key = await modelKey(directory);
  using board = new DatabaseSync(boardPath, { readOnly: true });
  using cache = new DatabaseSync(cachePath, { readOnly: seedId !== undefined });
  if (seedId !== undefined) return relatedMemories(board, cache, key, seedId, limit);
  return indexLocal(board, cache, key, directory);
}

export function indexLocal(
  board: DatabaseSync,
  cache: DatabaseSync,
  key: string,
  directory: string,
) {
  return indexMemories(board, cache, key, (texts) => {
    const output = execFileSync("python3", ["-I", "-B", adapter, directory], {
      input: JSON.stringify(texts),
      encoding: "utf8",
      stdio: "pipe",
      timeout: 15 * 60_000,
      killSignal: "SIGKILL",
      maxBuffer: 128 * 1024 * 1024,
    });
    if (modelFiles(directory).revision !== previous?.revision || previous.key !== key)
      throw new Error("Model files changed");
    return JSON.parse(output);
  });
}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { indexMemories, relatedMemories } from "../src/lib/server/embeddings.ts";
import { assets, productionModel } from "./production-embeddings.ts";

const adapter = fileURLToPath(new URL("./embed.py", import.meta.url));

let previous: { revision: string; key: string } | undefined;

export function localModelFiles(directory: string) {
  return [
    { path: adapter, sha: undefined },
    ...Object.entries(assets).map(([name, sha]) => ({ path: join(directory, name), sha })),
  ];
}

function modelFiles(directory: string, pinned = directory === productionModel) {
  const files = localModelFiles(directory);
  const revision = files
    .map(({ path }) => {
      const file = statSync(path, { bigint: true });
      if (pinned && (!file.isFile() || realpathSync(path) !== path))
        throw new Error("Expected regular model files without links");
      const { dev, ino, size, ctimeNs, mtimeNs } = file;
      return [dev, ino, size, ctimeNs, mtimeNs].join(":");
    })
    .join("/");
  return { files, revision: `${pinned}/${revision}` };
}

// Reuse the content digest while the same local files are in place.
export async function modelKey(directory: string, pinned = directory === productionModel) {
  const { files, revision } = modelFiles(directory, pinned);
  if (previous?.revision === revision) return previous.key;

  const digest = createHash("sha256");
  // The same adapter has a shorter token window on the shared server.
  if (pinned) digest.update("--production");
  for (const { path, sha } of files) {
    const part = createHash("sha256");
    for await (const chunk of createReadStream(path)) part.update(chunk);
    const bytes = part.digest();
    if (pinned && sha && bytes.toString("hex") !== sha)
      throw new Error("Unverified production model");
    digest.update(bytes);
  }
  if (modelFiles(directory, pinned).revision !== revision) throw new Error("Model files changed");
  previous = { revision, key: digest.digest("hex") };
  return previous.key;
}

export function localCacheFiles(boardPath: string) {
  const cachePath = `${boardPath}.embeddings.sqlite`;
  const existing = lstatSync(cachePath, { throwIfNoEntry: false });
  if (
    realpathSync(boardPath) !== resolve(boardPath) ||
    statSync(boardPath).nlink !== 1 ||
    (existing && (!existing.isFile() || existing.nlink !== 1))
  )
    throw new Error("Expected board and cache files without links");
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
    const production = directory === productionModel;
    const args = ["-I", "-B", adapter, directory];
    if (production) args.push("--production");
    const output = execFileSync("python3", args, {
      env: production ? { PATH: process.env.PATH, OPENBLAS_NUM_THREADS: "1" } : process.env,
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

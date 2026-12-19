import { createWriteStream, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { localCacheFiles, modelKey } from "./local-embeddings.ts";
import {
  assets,
  isProductionBoard,
  productionBoard,
  productionModel,
  revision,
} from "./production-embeddings.ts";

// Explicit operator command only. Never fetch model files at build or server startup.
async function provision() {
  if (!isProductionBoard() || process.getuid?.() !== 1000) throw new Error("Unsafe environment");
  localCacheFiles(productionBoard);
  if (lstatSync(productionModel, { throwIfNoEntry: false })) {
    await modelKey(productionModel);
    return;
  }
  const staging = mkdtempSync(`${productionModel}.tmp-`);
  try {
    mkdirSync(join(staging, "onnx"));
    // Downloads share the board volume. Bound the total even for chunked responses.
    let remaining = 870_000_000;
    for (const name of Object.keys(assets)) {
      const response = await fetch(
        `https://huggingface.co/jinaai/jina-embeddings-v5-text-nano-text-matching/resolve/${revision}/${name}`,
        { signal: AbortSignal.timeout(15 * 60_000) },
      );
      if (!response.ok || !response.body) throw new Error("Download failed");
      await pipeline(
        response.body,
        async function* (chunks) {
          for await (const chunk of chunks) {
            remaining -= chunk.length;
            if (remaining < 0) throw new Error("Oversized model");
            yield chunk;
          }
        },
        createWriteStream(join(staging, name), { flags: "wx" }),
      );
    }
    await modelKey(staging, true);
    renameSync(staging, productionModel);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

try {
  await provision();
  console.log("Jina v5 Nano model verified", revision);
} catch {
  console.error(
    "Model provisioning failed. Check production identity, files, permissions, disk and network.",
  );
  process.exitCode = 1;
}

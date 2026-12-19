import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { onBoardChange } from "./card-changes";

// Like the database, keep one worker and subscription across dev module reloads.
const runtime = globalThis as { embeddingWorkerStarted?: boolean };

export function startEmbeddingWorker(boardPath: string) {
  const directory = process.env.LOCAL_EMBEDDING_MODEL?.trim();
  if (process.env.LOCAL_EMBEDDINGS !== "true" || !directory || runtime.embeddingWorkerStarted)
    return;
  runtime.embeddingWorkerStarted = true;

  function retry() {
    console.warn("Local embedding worker unavailable; retrying in one minute");
    setTimeout(launch, 60_000).unref();
  }

  function launch() {
    try {
      const worker = new Worker(resolve("scripts/embedding-worker.ts"), {
        workerData: { boardPath, directory },
      });
      const unsubscribe = onBoardChange(() => worker.postMessage(null));
      // Never forward worker exceptions: they may contain private data.
      worker.on("error", () => {});
      worker.once("exit", () => {
        unsubscribe();
        retry();
      });
      worker.unref();
    } catch {
      retry();
    }
  }

  launch();
}

import { relative, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";
import { onBoardChange } from "./card-changes";
import { embeddingBoardPath } from "./embeddings";

// Like the database, keep one worker and subscription across dev module reloads.
const runtime = globalThis as { embeddingWorkerStarted?: boolean };

export function startEmbeddingWorker(boardPath: string) {
  const directory = process.env.LOCAL_EMBEDDING_MODEL?.trim();
  if (process.env.LOCAL_EMBEDDINGS !== "true" || !directory || runtime.embeddingWorkerStarted)
    return;
  const localPath = relative(process.cwd(), boardPath).split(sep).join("/");
  if (!embeddingBoardPath.safeParse(localPath).success) {
    console.warn("Local embeddings require a supported board under .data");
    return;
  }
  runtime.embeddingWorkerStarted = true;
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let dirty = false;
  let retryMinutes = 1;

  function schedule() {
    dirty = true;
    if (!running && !timer) timer = setTimeout(run, 1000).unref();
  }

  function finish(success: boolean) {
    running = false;
    if (success) {
      retryMinutes = 1;
      if (dirty) schedule();
    } else {
      console.warn("Local embedding update failed", { retryMinutes });
      timer = setTimeout(run, retryMinutes * 60_000).unref();
      retryMinutes = Math.min(60, retryMinutes * 2);
    }
  }

  function run() {
    timer = undefined;
    dirty = false;
    running = true;
    try {
      if (!worker) {
        worker = new Worker(resolve("scripts/embedding-worker.ts"), {
          workerData: { boardPath, directory },
        });
        worker.on("message", finish);
        // A crash also emits exit. Retry there without logging the exception.
        worker.on("error", () => {});
        worker.once("exit", () => {
          worker = undefined;
          if (running) finish(false);
        });
        worker.unref();
      }
      worker.postMessage(null);
    } catch {
      finish(false);
    }
  }

  const unsubscribe = onBoardChange(schedule);
  schedule();
  return async () => {
    unsubscribe();
    clearTimeout(timer);
    running = false;
    worker?.off("message", finish);
    await worker?.terminate();
    runtime.embeddingWorkerStarted = false;
  };
}

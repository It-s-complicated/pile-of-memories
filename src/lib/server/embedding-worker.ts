import { relative, resolve, sep } from "node:path";
import { setImmediate } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import type { DiscoveryResult } from "../../../scripts/embedding-worker";
import {
  isProductionBoard,
  productionBoard,
  productionModel,
} from "../../../scripts/production-embeddings";
import { onBoardChange } from "./card-changes";
import { embeddingBoardPath } from "./embeddings";
import { recordDiscoveries } from "./relationships";
import { startJudgments } from "./relationship-judgments";

// Like the database, keep one worker and subscription across dev module reloads.
const runtime = globalThis as { embeddingWorkerStarted?: boolean; discoveryMethod?: string };

export function currentDiscoveryMethod() {
  return runtime.discoveryMethod;
}

export function startEmbeddingWorker(boardPath: string) {
  const directory = process.env.LOCAL_EMBEDDING_MODEL?.trim();
  if (process.env.LOCAL_EMBEDDINGS !== "true" || !directory || runtime.embeddingWorkerStarted)
    return;
  const localPath = relative(process.cwd(), boardPath).split(sep).join("/");
  const local =
    !process.env.COOLIFY_BRANCH &&
    !process.env.COOLIFY_CONTAINER_NAME &&
    !process.env.COOLIFY_RESOURCE_UUID &&
    process.env.DATABASE_PREVIEW !== "true" &&
    embeddingBoardPath.safeParse(localPath).success;
  const production =
    boardPath === productionBoard && directory === productionModel && isProductionBoard();
  if (!local && !production) {
    console.warn("Local embeddings disabled for this board or deployment");
    return;
  }
  runtime.embeddingWorkerStarted = true;
  let worker: Worker | undefined;
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let dirty = false;
  let revision: string | undefined;
  let retryMinutes = 1;
  let stopJudgments: (() => void) | undefined;

  function schedule() {
    stopJudgments?.();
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

  async function publish(result: DiscoveryResult | false) {
    if (result === false) return finish(false);
    // Board writes notify synchronously. Coalesce changes during inference or
    // publication into the next pass instead of committing stale rankings.
    if (dirty) return finish(true);
    if (!result) return finish(false);
    try {
      revision = undefined;
      for (const { seed, results } of result.rankings) {
        recordDiscoveries(seed, result.method, results);
        await setImmediate();
        if (!running) return;
        if (dirty) return finish(true);
      }
      revision = result.revision;
      runtime.discoveryMethod = result.method;
      finish(true);
      stopJudgments = startJudgments(result.method);
    } catch {
      finish(false);
    }
  }

  function run() {
    timer = undefined;
    dirty = false;
    running = true;
    runtime.discoveryMethod = undefined;
    try {
      if (!worker) {
        worker = new Worker(resolve("scripts/embedding-worker.ts"), {
          workerData: { boardPath, directory },
        });
        worker.on("message", publish);
        // A crash also emits exit. Retry there without logging the exception.
        worker.on("error", () => {});
        worker.once("exit", () => {
          worker = undefined;
          if (running) finish(false);
        });
        worker.unref();
      }
      worker.postMessage(revision);
    } catch {
      finish(false);
    }
  }

  const unsubscribe = onBoardChange(schedule);
  schedule();
  return async () => {
    unsubscribe();
    stopJudgments?.();
    clearTimeout(timer);
    running = false;
    runtime.discoveryMethod = undefined;
    worker?.off("message", publish);
    await worker?.terminate();
    runtime.embeddingWorkerStarted = false;
  };
}

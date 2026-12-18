import { setTimeout as delay } from "node:timers/promises";
import { enrichmentInputSchema } from "../enrichment";
import { listLabels } from "./database";
import {
  claimCapture,
  overdueCaptureCount,
  publishCapture,
  retryCapture,
  type CaptureEnrichment,
} from "./captures";
import { runEnrichment } from "./enrichment-attempt";
import { EnrichmentExecutionError } from "./enrichment";

const MAX_ATTEMPTS = 3;

export async function processNextCapture(): Promise<boolean> {
  const lease = await claimCapture();
  if (!lease) return false;
  const { input, attempts } = lease;
  const { body, title, kind, sourceIds, exploration } = input;
  let enrichment: CaptureEnrichment | undefined;
  // A crash during the final provider call consumes that attempt. On recovery,
  // publish without another call rather than retrying a broken provider forever.
  if (!lease.fallbackOnly && attempts <= MAX_ATTEMPTS) {
    try {
      const vocabulary = await listLabels();
      const output = await runEnrichment(
        enrichmentInputSchema.parse({ description: body, title, kind, sourceIds, exploration }),
        vocabulary,
      );
      enrichment = { output, vocabulary };
    } catch (error) {
      const code = error instanceof EnrichmentExecutionError ? error.errorCode : "unknown";
      const retry = attempts < MAX_ATTEMPTS && code !== "configuration_missing";
      console.warn("Memory enrichment failed", { code, attempts, retry });
      if (retry) {
        await retryCapture(lease);
        return true;
      }
    }
  } else if (attempts > MAX_ATTEMPTS) {
    console.warn("Recovering memory after exhausted attempts", { attempts });
  }

  if (!(await publishCapture(lease, enrichment))) {
    console.warn("Capture publication skipped; check lease or repair diagnostics");
  }
  return true;
}

async function drain(signal: AbortSignal) {
  while (!signal.aborted) {
    try {
      if (await processNextCapture()) continue;
    } catch {
      // A failed publish keeps its durable lease until expiry. Never log the
      // database exception (constraint failures may contain private content).
      console.error("Memory capture worker database operation failed");
      await delay(15_000, undefined, { ref: false });
    }
    await delay(1500, undefined, { ref: false });
  }
}

export function startCaptureWorker() {
  // SvelteKit can reload server modules during development. Retire the previous
  // loops; any in-flight call can still finish under its original database fence.
  const runtime = globalThis as { memoryWorker?: AbortController };
  runtime.memoryWorker?.abort();
  const controller = new AbortController();
  runtime.memoryWorker = controller;
  void drain(controller.signal);
  void drain(controller.signal);
  const health = setInterval(async () => {
    try {
      const overdue = await overdueCaptureCount();
      if (overdue) console.warn("Memory captures pending over five minutes", { overdue });
    } catch {
      console.error("Could not check memory capture queue");
    }
  }, 60_000);
  health.unref();
  controller.signal.addEventListener("abort", () => clearInterval(health));
}

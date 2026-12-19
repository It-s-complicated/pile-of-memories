import { parentPort, workerData } from "node:worker_threads";
import { localEmbeddings } from "./local-embeddings.ts";

const { boardPath, directory } = workerData;
let scheduled = false;

function schedule() {
  if (scheduled) return;
  scheduled = true;
  setTimeout(reconcile, 1000);
}

async function reconcile() {
  try {
    // All awaits (model hashing) precede the board read. Messages sent during
    // synchronous inference queue on the port and schedule a fresh pass.
    await localEmbeddings(boardPath, directory);
    scheduled = false;
  } catch {
    console.warn("Local embedding update failed; retrying in one minute");
    setTimeout(reconcile, 60_000);
  }
}

parentPort!.on("message", schedule);
schedule();

import { parentPort, workerData } from "node:worker_threads";
import { localEmbeddings } from "./local-embeddings.ts";

const { boardPath, directory } = workerData;
parentPort!.on("message", async () => {
  try {
    await localEmbeddings(boardPath, directory);
    parentPort!.postMessage(true);
  } catch {
    // Don't forward errors or Python stderr: they can contain private text.
    parentPort!.postMessage(false);
  }
});

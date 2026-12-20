import { fork } from "node:child_process";
import { once } from "node:events";

// The board is a single shared dataset. A fresh browser context alone would
// leave saves behind for later tests, other browsers and retries.
export async function withBoard(
  browser: string,
  use: (origin: string) => Promise<void>,
  parallelIndex = 0,
) {
  const port = Number(process.env.UI_TEST_PORT ?? 5191) + parallelIndex;
  const server = fork(new URL("./server.ts", import.meta.url), {
    env: { UI_TEST_PORT: String(port) },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = once(server, "exit");
  try {
    const [origin] = await Promise.race([once(server, "message"), exited]);
    if (typeof origin !== "string")
      throw new Error(`Could not start ${browser} board on port ${port}`);
    await use(origin);
  } finally {
    if (server.connected) server.disconnect();
    await exited;
  }
}

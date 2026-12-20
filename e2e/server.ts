import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import * as z from "zod";
import { seedBoard } from "./seed.ts";

const port = z.coerce
  .number()
  .int()
  .min(1024)
  .max(65535)
  .parse(process.env.UI_TEST_PORT ?? 5191);
const host = "127.0.0.1";
const origin = `http://${host}:${port}`;
const root = resolve(import.meta.dirname, "..");

// Mock mode deliberately insists on .data/mock.sqlite relative to the working
// directory. Give it a new root, without a developer's .env or snapshot flags.
process.env = { BETTER_AUTH_URL: origin };
mkdirSync(join(root, ".data"), { recursive: true });
const directory = mkdtempSync(join(root, ".data", "ui-"));
process.once("exit", () => {
  process.chdir(root);
  rmSync(directory, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM", "disconnect"] as const) {
  process.once(signal, () => process.exit(0));
}

for (const file of [
  ".env.mock",
  "package.json",
  "tsconfig.json",
  "vite.config.ts",
  "drizzle",
  "scripts/production-embeddings.ts",
  "src",
  "static",
]) {
  cpSync(join(root, file), join(directory, file), {
    recursive: true,
    // Vitest also discovers tests under .data while this server is running.
    filter: (source) => !source.endsWith(".test.ts"),
  });
}
process.chdir(directory);
seedBoard(join(directory, ".data", "mock.sqlite"));

const { createServer } = await import("vite-plus");
const server = await createServer({
  mode: "mock",
  cacheDir: ".vite",
  server: {
    host,
    port,
    strictPort: true,
    watch: null,
    hmr: false,
    fs: { allow: [directory, join(root, "node_modules")] },
  },
});
await server.listen();
if (process.send) process.send(origin);
else server.printUrls();

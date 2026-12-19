import { dev } from "$app/env";
import { DATABASE_PATH, DATABASE_PREVIEW } from "$app/env/private";
import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { connect, openDatabase } from "./migrate";

const snapshot = dev && import.meta.env.MODE === "mock" && process.env.DEV_SNAPSHOT === "1";
const snapshotPath = resolve(".data/snapshot/board.sqlite");

function initialize(path: string) {
  const preview = DATABASE_PREVIEW === "true";
  if (preview && DATABASE_PATH !== "/data/preview.sqlite")
    throw new Error("Previews require a dedicated /data/preview.sqlite volume");
  if (import.meta.env.MODE === "mock" && DATABASE_PATH !== ".data/mock.sqlite")
    throw new Error("Mock mode only runs against .data/mock.sqlite");
  if (snapshot) {
    // Never create a blank snapshot or follow a link to another board.
    if (realpathSync(path) !== path || statSync(path).nlink !== 1)
      throw new Error("Expected an isolated local snapshot");
  } else if (path === snapshotPath) {
    throw new Error("Only dev:snapshot may open the snapshot");
  }
  const board = openDatabase(path, !snapshot && (dev || preview));
  // Better Auth owns its connection; its async transactions must never
  // accidentally include a synchronous board write.
  return { ...board, auth: connect(path), path };
}

const runtime = globalThis as { memoryDatabase?: ReturnType<typeof initialize> };
export function database() {
  const path = snapshot ? snapshotPath : resolve(DATABASE_PATH);
  const current = (runtime.memoryDatabase ??= initialize(path));
  if (current.path !== path) throw new Error("Restart after changing DATABASE_PATH");
  return current;
}
export function getDb() {
  return database().db;
}

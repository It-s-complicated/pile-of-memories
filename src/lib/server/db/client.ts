import { dev } from "$app/env";
import { DATABASE_PATH, DATABASE_PREVIEW } from "$app/env/private";
import { resolve } from "node:path";
import { connect, openDatabase } from "./migrate";

function initialize() {
  const preview = DATABASE_PREVIEW === "true";
  if (preview && DATABASE_PATH !== "/data/preview.sqlite")
    throw new Error("Previews require a dedicated /data/preview.sqlite volume");
  if (import.meta.env.MODE === "mock" && DATABASE_PATH !== ".data/mock.sqlite")
    throw new Error("Mock mode only runs against .data/mock.sqlite");
  const path = resolve(DATABASE_PATH);
  const board = openDatabase(path, dev || preview);
  // Better Auth owns its connection; its async transactions must never
  // accidentally include a synchronous board write.
  return { ...board, auth: connect(path), path };
}

const runtime = globalThis as { memoryDatabase?: ReturnType<typeof initialize> };
export function database() {
  const current = (runtime.memoryDatabase ??= initialize());
  if (current.path !== resolve(DATABASE_PATH))
    throw new Error("Restart after changing DATABASE_PATH");
  return current;
}
export function getDb() {
  return database().db;
}

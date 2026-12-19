import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "../src/lib/server/db/migrate";
import { GET } from "../src/routes/export/+server";

let board: ReturnType<typeof openDatabase>;
vi.mock("../src/lib/server/db/client", () => ({ getDb: () => board.db }));
vi.mock("$app/server", () => ({ getRequestEvent: () => ({ locals: { user: { id: "owner" } } }) }));

const date = "2026-05-01T11:22:33.456Z";
const card = {
  id: crypto.randomUUID(),
  kind: "idea",
  title: "A walk",
  body: "    code  \r\n\r\n[川](https://example.test/)  ",
  links: ["https://example.test/"],
  position: { x: -1.25, y: 22.75 },
  tags: ["Outdoors"],
  topics: ["Water", "Hiking"],
  archived: false,
  createdAt: date,
  updatedAt: "2026-06-01T11:22:33.789Z",
};
const pending = {
  id: crypto.randomUUID(),
  body: "Private pending text",
  createdAt: date,
  title: null,
  kind: "note",
  sourceIds: [card.id],
};
const fixture = {
  version: 3,
  exportedAt: "2026-07-01T00:00:00.000Z",
  memories: [
    card,
    { ...card, id: crypto.randomUUID(), archived: true, createdAt: card.updatedAt, tags: [] },
  ],
  labels: [
    { id: crypto.randomUUID(), kind: "topic", name: "Hiking", description: "Going on foot" },
    { id: crypto.randomUUID(), kind: "tag", name: "Outdoors", description: "" },
    { id: crypto.randomUUID(), kind: "tag", name: "Unused", description: "Not on any card" },
    { id: crypto.randomUUID(), kind: "topic", name: "Water", description: "Rivers and lakes" },
  ],
  tags: ["Outdoors", "Unused"],
  topics: ["Hiking", "Water"],
  pendingMemories: [pending],
};

let cwd: string;
const path = ".data/snapshot/board.sqlite";
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "seed-test-"));
  symlinkSync(resolve("drizzle"), join(cwd, "drizzle"), "dir");
  writeFileSync(join(cwd, "export.json"), JSON.stringify(fixture));
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

function run(env = {}, args = ["export.json"]) {
  return spawnSync(process.execPath, [resolve("scripts/seed.ts"), "--", ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}

it("round-trips the published v3 board through SQLite and the export endpoint, never queuing pending text", async () => {
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Skipped 1 pending");
  board = openDatabase(join(cwd, path));
  try {
    expect(await (await GET()).json()).toEqual({
      ...fixture,
      exportedAt: expect.any(String),
      pendingMemories: [],
    });
    for (const table of [
      "memory_captures",
      "user",
      "account",
      "session",
      "analytics_ai_enrichment_attempts",
      "analytics_ai_exploration_runs",
    ]) {
      expect(board.db.$client.prepare(`SELECT * FROM ${table}`).get()).toBeUndefined();
    }
  } finally {
    board.close();
  }
});

it("allows offline indexing of the seeded snapshot but not arbitrary nested boards", () => {
  // An empty board needs no inference runtime or model weights.
  writeFileSync(
    join(cwd, "export.json"),
    JSON.stringify({ ...fixture, memories: [], pendingMemories: [] }),
  );
  expect(run().status).toBe(0);
  mkdirSync(join(cwd, "onnx"));
  for (const file of ["tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data"])
    writeFileSync(join(cwd, file), "");
  const index = (file: string) =>
    spawnSync(process.execPath, [resolve("scripts/embeddings.ts"), "index", file, "."], {
      cwd,
      encoding: "utf8",
    });
  const result = index(path);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ indexed: 0, reused: 0 });
  const other = ".data/snapshot/other.sqlite";
  writeFileSync(join(cwd, other), readFileSync(join(cwd, path)));
  expect(index(other).status).toBe(1);
  expect(existsSync(join(cwd, `${other}.embeddings.sqlite`))).toBe(false);
});

it("leaves normal, mock and existing snapshot files alone, even for an empty replacement", () => {
  mkdirSync(join(cwd, ".data"));
  const files = [".data/memories.sqlite", ".data/mock.sqlite"];
  for (const file of files) writeFileSync(join(cwd, file), "untouched");
  expect(run().status).toBe(0);
  const before = readFileSync(join(cwd, path));
  writeFileSync(
    join(cwd, "export.json"),
    JSON.stringify({ ...fixture, memories: [], pendingMemories: [] }),
  );
  expect(run().status).toBe(1);
  expect(readFileSync(join(cwd, path))).toEqual(before);
  for (const file of files) expect(readFileSync(join(cwd, file), "utf8")).toBe("untouched");
});

it.each([
  { version: 2 },
  { session: [] },
  { memories: [card, card] },
  { memories: [{ ...card, body: "Private pending text\0", links: [] }] },
  { memories: [{ ...card, topics: ["Outdoors"] }] },
  { memories: [{ ...card, links: [] }] },
  { memories: [{ ...card, tags: ["Outdoors", "Outdoors"] }] },
  { memories: [{ ...card, updatedAt: "tomorrow" }] },
  { pendingMemories: [{ ...pending, id: card.id }] },
  { pendingMemories: [{ ...pending, attempts: 2 }] },
  {
    labels: [...fixture.labels, { ...fixture.labels[0], id: crypto.randomUUID(), name: "HIKING" }],
    topics: [...fixture.topics, "HIKING"],
  },
])("rejects inconsistent v3 input before writing (#%#)", (change) => {
  writeFileSync(join(cwd, "export.json"), JSON.stringify({ ...fixture, ...change }));
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr + result.stdout).not.toContain(pending.body);
  expect(existsSync(join(cwd, ".data"))).toBe(false);
});

it("does not echo private content on malformed JSON", () => {
  writeFileSync(join(cwd, "export.json"), pending.body);
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr + result.stdout).not.toContain(pending.body);
  expect(existsSync(join(cwd, path))).toBe(false);
});

it("does not publish an unmigrated database when migrations are unavailable", () => {
  rmSync(join(cwd, "drizzle"));
  expect(run().status).toBe(1);
  expect(existsSync(join(cwd, path))).toBe(false);
});

it("refuses configured app or deployment environments, extra destinations and linked data directories", () => {
  for (const env of [
    { DATABASE_PATH: path },
    { DATABASE_PREVIEW: "true" },
    { NODE_ENV: "production" },
  ]) {
    expect(run(env).status).toBe(1);
  }
  expect(run({}, ["export.json", "other.sqlite"]).status).toBe(1);
  expect(existsSync(join(cwd, "other.sqlite"))).toBe(false);
  symlinkSync(cwd, join(cwd, ".data"), "dir");
  expect(run().status).toBe(1);
  expect(existsSync(join(cwd, "snapshot"))).toBe(false);
});

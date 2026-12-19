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
import { saveCapture } from "../src/lib/server/captures";
import { insertCard, updateCard } from "../src/lib/server/database";
import { openDatabase } from "../src/lib/server/db/migrate";
import { judgments, judgmentUsage } from "../src/lib/server/db/schema";
import {
  listRelationships,
  recordDiscoveries,
  setRelationshipDecision,
} from "../src/lib/server/relationships";
import { GET } from "../src/routes/export/+server";

let board: ReturnType<typeof openDatabase>;
vi.mock("../src/lib/server/db/client", () => ({ getDb: () => board.db }));
vi.mock("$app/server", () => ({ getRequestEvent: () => ({ locals: { user: { id: "owner" } } }) }));

const date = "2026-05-01T11:22:33.456Z";
const firstId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const pair = { firstId, secondId, decision: "rejected" };
const card = {
  id: firstId,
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
  id: "00000000-0000-4000-8000-000000000099",
  body: "Private pending text",
  createdAt: date,
  title: null,
  kind: "note",
  sourceIds: [card.id],
};
const fixture = {
  version: 3,
  exportedAt: "2026-07-01T00:00:00.000Z",
  memories: [card, { ...card, id: secondId, archived: true, createdAt: card.updatedAt, tags: [] }],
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
      version: 4,
      relationshipDecisions: [],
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

it("round-trips owner decisions through v4, including hidden pairs but not generated evidence", async () => {
  board = openDatabase(join(cwd, "source.sqlite"), true);
  const save = (id: string) =>
    insertCard({
      id,
      kind: "idea",
      title: card.title,
      body: card.body,
      position: card.position,
      archived: false,
      tags: [],
      topics: [],
    });
  const a = await save(firstId);
  const b = await save(secondId);
  const c = await save("00000000-0000-4000-8000-000000000003");
  const d = await save("00000000-0000-4000-8000-000000000004");
  await saveCapture({ id: pending.id, body: pending.body, position: card.position });
  recordDiscoveries(a, "local", [{ card: d, score: 0.8 }]);
  board.db
    .insert(judgments)
    .values({
      firstId: a.id,
      secondId: d.id,
      recipe: "test",
      fingerprint: "test",
      usefulness: 0.7,
      kind: "tension",
    })
    .run();
  board.db.insert(judgmentUsage).values({ day: "2026-07-01", attempts: 1 }).run();
  setRelationshipDecision(c.id, b.id, "manual");
  setRelationshipDecision(a.id, c.id, "confirmed");
  setRelationshipDecision(b.id, a.id, "rejected");
  await updateCard(b.id, { archived: true });
  const download = await (await GET()).json();
  board.close();
  expect(download.relationshipDecisions).toEqual([
    pair,
    { firstId: a.id, secondId: c.id, decision: "confirmed" },
    { firstId: b.id, secondId: c.id, decision: "manual" },
  ]);
  writeFileSync(join(cwd, "export.json"), JSON.stringify(download));
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Skipped 1 pending");
  board = openDatabase(join(cwd, path));
  try {
    expect(await (await GET()).json()).toEqual({
      ...download,
      exportedAt: expect.any(String),
      pendingMemories: [],
    });
    expect(listRelationships(a.id, "local")).toEqual({
      links: [{ id: c.id, decision: "confirmed", evidence: null }],
      rejectedIds: [],
    });
    await updateCard(b.id, { archived: false });
    recordDiscoveries(a, "local", [{ card: b, score: 1 }]);
    expect(listRelationships(b.id, "local")).toEqual({
      links: [{ id: c.id, decision: "manual", evidence: null }],
      rejectedIds: [a.id],
    });
    expect(listRelationships(a.id, "local").rejectedIds).toEqual([b.id]);
    setRelationshipDecision(a.id, b.id, null);
    expect(listRelationships(a.id, "local").links).toContainEqual({
      id: b.id,
      decision: null,
      evidence: { rank: 1, score: 1 },
    });
    expect((await (await GET()).json()).relationshipDecisions).not.toContainEqual(pair);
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
  { version: 5, relationshipDecisions: [] },
  { version: "4", relationshipDecisions: [] },
  { relationshipDecisions: [] },
  { version: 4 },
  { version: 4, relationshipDecisions: null },
  ...[
    [pair, pair],
    [pair, { ...pair, decision: "confirmed" }],
    [pair, { firstId: secondId, secondId: firstId, decision: "manual" }],
    [{ ...pair, firstId: secondId }],
    [{ ...pair, secondId: "00000000-0000-4000-8000-000000000003" }],
    [{ ...pair, secondId: pending.id }],
    [{ ...pair, decision: "suggested" }],
    [{ ...pair, decision: null }],
    [{ ...pair, score: 1 }],
  ].map((relationshipDecisions) => ({ version: 4, relationshipDecisions })),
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
])("rejects malformed or inconsistent exports before writing (#%#)", (change) => {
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

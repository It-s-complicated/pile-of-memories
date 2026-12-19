import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  getBoardSnapshot,
  insertCard,
  listCards,
  listLabels,
  removeCard,
  updateCard,
} from "./database";
import { openDatabase } from "./db/migrate";
import { listRelationships, recordDiscoveries, setRelationshipDecision } from "./relationships";

let board: ReturnType<typeof openDatabase>;
vi.mock("./db/client", () => ({ getDb: () => board.db }));
let folder: string;
let path: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "relationships-"));
  path = join(folder, "board.sqlite");
  board = openDatabase(path, true);
});
afterEach(() => {
  board.close();
  rmSync(folder, { recursive: true });
});

function save(title: string, id: string = crypto.randomUUID()) {
  return insertCard({
    id,
    title,
    body: `# ${title}\n\nOriginal **Markdown**`,
    kind: "note",
    tags: [],
    topics: [],
    archived: false,
    position: { x: 23, y: -7 },
  });
}

it("stores directional rankings and suppresses rejected pairs across recomputation and restart", async () => {
  const a = await save("A");
  const b = await save("B");
  const c = await save("C");
  const before = await getBoardSnapshot();
  recordDiscoveries(a, "v1", [
    { card: c, score: 0.4 },
    { card: b, score: 0.7 },
  ]);
  expect(listRelationships(a.id, "v1").links).toEqual([
    { id: c.id, decision: null, evidence: { rank: 1, score: 0.4 } },
    { id: b.id, decision: null, evidence: { rank: 2, score: 0.7 } },
  ]);
  expect(listRelationships(b.id, "v1").links).toEqual([]);
  setRelationshipDecision(b.id, a.id, "rejected");
  recordDiscoveries(a, "v2", [{ card: b, score: 1 }]);
  recordDiscoveries(b, "v2", [{ card: a, score: 0.8 }]);
  board.close();
  board = openDatabase(path);
  expect(listRelationships(a.id, "v2")).toEqual({ links: [], rejectedIds: [b.id] });
  expect(listRelationships(b.id, "v2")).toEqual({ links: [], rejectedIds: [a.id] });
  setRelationshipDecision(a.id, b.id, null);
  expect(listRelationships(a.id, "v1").links).toEqual([]);
  expect(listRelationships(a.id, "v2").links).toEqual([
    { id: b.id, decision: null, evidence: { rank: 1, score: 1 } },
  ]);
  expect(listRelationships(b.id, "v2").links).toEqual([
    { id: a.id, decision: null, evidence: { rank: 1, score: 0.8 } },
  ]);
  expect(await getBoardSnapshot()).toEqual(before);
});

it("keeps one owner link across new methods, edits and empty rankings until undone", async () => {
  const a = await save("A");
  const b = await save("B");
  recordDiscoveries(a, "v1", [{ card: b, score: 0.9 }]);
  setRelationshipDecision(a.id, b.id, "confirmed");
  expect(listRelationships(a.id, "v1").links).toEqual([
    { id: b.id, decision: "confirmed", evidence: { rank: 1, score: 0.9 } },
  ]);
  expect(listRelationships(a.id, "v2").links).toEqual([
    { id: b.id, decision: "confirmed", evidence: null },
  ]);
  recordDiscoveries(a, "v2", []);
  await updateCard(a.id, { body: "Different text" });
  expect(listRelationships(b.id, "v2").links).toEqual([
    { id: a.id, decision: "confirmed", evidence: null },
  ]);
  setRelationshipDecision(b.id, a.id, "rejected");
  expect(listRelationships(a.id, "v2").links).toEqual([]);
  setRelationshipDecision(a.id, b.id, "manual");
  expect(listRelationships(b.id, "v2").links).toEqual([
    { id: a.id, decision: "manual", evidence: null },
  ]);
  setRelationshipDecision(b.id, a.id, null);
  expect(listRelationships(a.id, "v2")).toEqual({ links: [], rejectedIds: [] });
});

it("checks both source snapshots, including edits within one millisecond, but ignores moves", async () => {
  using _clock = vi.spyOn(Date, "now").mockReturnValue(123456789);
  const a = await save("A");
  const b = await save("B");
  const c = await save("C");
  recordDiscoveries(a, "v1", [
    { card: b, score: 1 },
    { card: c, score: 0.4 },
  ]);
  await updateCard(b.id, { position: { x: 500, y: 1 } });
  expect(listRelationships(a.id, "v1").links).toHaveLength(2);
  await updateCard(b.id, { body: "# B\n\nOriginal Markdown" });
  expect(listRelationships(a.id, "v1").links).toEqual([
    { id: c.id, decision: null, evidence: { rank: 2, score: 0.4 } },
  ]);
  expect(() => recordDiscoveries(a, "v1", [{ card: b, score: 1 }])).toThrow();
  await updateCard(a.id, { title: "Edited" });
  expect(listRelationships(a.id, "v1").links).toEqual([]);
  expect(() => recordDiscoveries(a, "v1", [{ card: c, score: 1 }])).toThrow();
});

it("hides archived endpoints, restores decisions and removes all traces on deletion", async () => {
  const a = await save("A");
  const b = await save("B");
  recordDiscoveries(a, "v1", [{ card: b, score: 1 }]);
  recordDiscoveries(b, "v1", [{ card: a, score: 1 }]);
  setRelationshipDecision(a.id, b.id, "confirmed");
  await updateCard(b.id, { archived: true });
  expect(listRelationships(a.id, "v1").links).toEqual([]);
  expect(listRelationships(b.id, "v1").links).toEqual([]);
  expect(() => setRelationshipDecision(a.id, b.id, "manual")).toThrow();
  expect(() => recordDiscoveries(a, "v1", [{ card: b, score: 1 }])).toThrow();
  await updateCard(b.id, { archived: false });
  expect(listRelationships(a.id, "v1").links).toMatchObject([{ id: b.id, decision: "confirmed" }]);
  await removeCard(b.id);
  expect(() => setRelationshipDecision(a.id, b.id, "manual")).toThrow();
  await save("B", b.id);
  expect(listRelationships(a.id, "v1")).toEqual({ links: [], rejectedIds: [] });
  expect(listRelationships(b.id, "v1")).toEqual({ links: [], rejectedIds: [] });
});

it("rejects self-links and duplicates without losing the previous ranking", async () => {
  const a = await save("A");
  const b = await save("B");
  const hit = { card: b, score: 0.6 };
  recordDiscoveries(a, "v1", [hit]);
  expect(() => recordDiscoveries(a, "v1", [hit, hit])).toThrow();
  expect(() => recordDiscoveries(a, "v1", [{ card: a, score: 1 }])).toThrow();
  expect(() => setRelationshipDecision(a.id, a.id, "manual")).toThrow();
  expect(listRelationships(a.id, "v1").links).toEqual([
    { id: b.id, decision: null, evidence: { rank: 1, score: 0.6 } },
  ]);
});

it("upgrades an existing board, leaving a restorable pre-relationship backup", async () => {
  const previous = join(folder, "previous");
  for (const name of ["20261218162658_board", "20261218162658_vocabulary_and_reports"]) {
    cpSync(join("drizzle", name), join(previous, name), { recursive: true });
  }
  board.close();
  const oldPath = join(folder, "previous.sqlite");
  board = openDatabase(oldPath, true, previous);
  const a = await save("A");
  const b = await save("B");
  // The old schema and its backup predate the decisions included in today's export.
  const content = () => Promise.all([listCards(), listLabels()]);
  const before = await content();
  board.close();
  board = openDatabase(oldPath);
  expect(await content()).toEqual(before);
  setRelationshipDecision(a.id, b.id, "manual");
  board.close();
  expect(() => openDatabase(oldPath, false, previous)).toThrow("divergent");
  const backups = join(folder, "backups");
  expect(readdirSync(backups)).toHaveLength(1);
  board = openDatabase(join(backups, readdirSync(backups)[0]), false, previous);
  expect(await content()).toEqual(before);
});

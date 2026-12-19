import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { insertCard, updateCard } from "./server/database";
import { openDatabase } from "./server/db/migrate";
import { listRelationships, recordDiscoveries } from "./server/relationships";
import { getRelatedMemories, saveRelationship } from "./relationships.remote";

const getRequestEvent = vi.hoisted(() => vi.fn());
vi.mock("$app/server", () => {
  const remote =
    (type: string) =>
    (schema: { parse(input: unknown): unknown }, handler: (input: unknown) => unknown) =>
      Object.assign(async (input: unknown) => handler(schema.parse(input)), { __: { type } });
  return { getRequestEvent, command: remote("command"), query: remote("query") };
});

let board: ReturnType<typeof openDatabase>;
vi.mock("./server/db/client", () => ({ getDb: () => board.db }));
// Supply synthetic rankings without enabling a model. Decisions and card validation use real SQLite.
vi.mock("#lib/server/current-relationships.js", () => ({
  listCurrentRelationships: (seedId: string) => listRelationships(seedId, "fixture"),
}));

beforeEach(() => {
  getRequestEvent.mockReturnValue({ locals: { user: { id: "owner" } } });
  const folder = mkdtempDisposableSync(join(tmpdir(), "related-"));
  board = openDatabase(join(folder.path, "board.sqlite"), true);
  return () => {
    board.close();
    folder.remove();
  };
});

function create(title: string) {
  return insertCard({
    id: crypto.randomUUID(),
    title,
    body: title,
    kind: "note",
    position: { x: 0, y: 0 },
    tags: [],
    topics: [],
    archived: false,
  });
}

it("requires the approved session for reads and changes", async () => {
  const { id: seedId } = await create("First");
  const { id: targetId } = await create("Second");
  getRequestEvent.mockReturnValue({ locals: { user: null } });
  await expect(getRelatedMemories(seedId)).rejects.toMatchObject({ status: 401 });
  await expect(saveRelationship({ seedId, targetId, decision: "manual" })).rejects.toMatchObject({
    status: 401,
  });
});

it("returns up to five ranked suggestions without scores, independently of all owner links", async () => {
  const seed = await create("Seed");
  const cards = await Promise.all(["A", "B", "C", "D", "E", "F", "G", "H"].map(create));
  const [a, b, c, d, e, f, g, h] = cards;
  recordDiscoveries(
    seed,
    "fixture",
    cards.map((card) => ({ card, score: 0.9 })),
  );
  await saveRelationship({ seedId: seed.id, targetId: a.id, decision: "confirmed" });
  await saveRelationship({ seedId: h.id, targetId: seed.id, decision: "manual" });
  expect(await getRelatedMemories(seed.id)).toEqual({
    owned: [
      { id: a.id, decision: "confirmed" },
      { id: h.id, decision: "manual" },
    ],
    suggestedIds: [b.id, c.id, d.id, e.id, f.id],
    rejectedIds: [],
  });
  await saveRelationship({ seedId: seed.id, targetId: b.id, decision: "rejected" });
  expect(await getRelatedMemories(seed.id)).toMatchObject({
    suggestedIds: [c.id, d.id, e.id, f.id, g.id],
  });
});

it("lets either endpoint undo a rejection, without allowing stale actions to override it", async () => {
  const a = await create("First");
  const b = await create("Second");
  recordDiscoveries(a, "fixture", [{ card: b, score: 0.5 }]);
  recordDiscoveries(b, "fixture", [{ card: a, score: 0.6 }]);
  await saveRelationship({ seedId: a.id, targetId: b.id, decision: "rejected" });
  expect(await getRelatedMemories(b.id)).toEqual({
    owned: [],
    suggestedIds: [],
    rejectedIds: [a.id],
  });
  await expect(
    saveRelationship({ seedId: b.id, targetId: a.id, decision: "confirmed" }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    saveRelationship({ seedId: b.id, targetId: a.id, decision: "manual", undo: true }),
  ).rejects.toMatchObject({ status: 409 });
  await saveRelationship({ seedId: b.id, targetId: a.id, decision: "rejected", undo: true });
  expect(await getRelatedMemories(a.id)).toMatchObject({ suggestedIds: [b.id], rejectedIds: [] });
});

it("allows manual links without discovery but not stale confirmations or inactive targets", async () => {
  const a = await create("First");
  const b = await create("Second");
  const pair = { seedId: a.id, targetId: b.id };
  recordDiscoveries(a, "fixture", [{ card: b, score: 1 }]);
  await updateCard(a.id, { body: "Edited" });
  await expect(saveRelationship({ ...pair, decision: "confirmed" })).rejects.toMatchObject({
    status: 409,
  });
  await saveRelationship({ ...pair, decision: "manual" });
  expect(await getRelatedMemories(b.id)).toMatchObject({
    owned: [{ id: a.id, decision: "manual" }],
  });
  await saveRelationship({ seedId: b.id, targetId: a.id, decision: "manual", undo: true });
  expect(await getRelatedMemories(a.id)).toMatchObject({ owned: [] });
  await updateCard(b.id, { archived: true });
  await expect(saveRelationship({ ...pair, decision: "manual" })).rejects.toMatchObject({
    status: 503,
  });
  await expect(saveRelationship({ ...pair, targetId: a.id, decision: "manual" })).rejects.toThrow();
});

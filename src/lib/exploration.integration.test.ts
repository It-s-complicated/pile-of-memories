import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupServer } from "msw/node";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { opencodeHandlers } from "../mocks/opencode";
import { typesafeHandlers } from "../mocks/typesafe";
import { reflectOnCards, suggestExploration } from "./exploration.remote";
import { insertCard, updateCard } from "./server/database";
import { openDatabase } from "./server/db/migrate";
import { currentDiscoveryMethod } from "./server/embedding-worker";
import { recordDiscoveries, setRelationshipDecision } from "./server/relationships";

vi.mock("$app/server", () => ({
  getRequestEvent: () => ({
    locals: { user: { id: "owner" } },
    request: { signal: AbortSignal.timeout(5000) },
  }),
  command: (schema: { parse: (value: unknown) => unknown }, handler: (input: unknown) => unknown) =>
    Object.assign(async (input: unknown) => handler(schema.parse(input)), {
      __: { type: "command" },
    }),
}));
vi.mock("$app/env/private", () => ({ TYPESAFE_API_KEY: "mock", OPENCODE_API_KEY: "mock" }));
vi.mock("./server/db/client", () => ({ getDb: () => board.db }));
// Exercise the shared reader without loading a model or starting a worker.
vi.mock("./server/embedding-worker", () => ({ currentDiscoveryMethod: vi.fn() }));

let board: ReturnType<typeof openDatabase>;
let folder: string;
const providers = setupServer(...typesafeHandlers, ...opencodeHandlers);
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "explore-"));
  board = openDatabase(join(folder, "board.sqlite"), true);
  providers.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  vi.restoreAllMocks();
  providers.close();
  board.close();
  rmSync(folder, { recursive: true });
});

function save(title: string, body = "A note") {
  return insertCard({
    id: crypto.randomUUID(),
    title,
    body,
    kind: "note",
    tags: [],
    topics: [],
    archived: false,
    position: { x: 0, y: 0 },
  });
}

it("sends one bounded hybrid shortlist, honoring owner links but not forcing suggestions", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(123456789);
  const seed = await save("Orchard", "Apple");
  const neighbor = await save("Harvest");
  const stale = await save("Old");
  const archived = await save("Hidden");
  const manual = await save("Map");
  const confirmed = await save("Calendar");
  const questionMatch = await save("Winter storage");
  const rejected = await save("Orchard winter storage");
  vi.mocked(currentDiscoveryMethod).mockReturnValueOnce("synthetic");
  recordDiscoveries(
    seed,
    "synthetic",
    [rejected, archived, stale, neighbor, confirmed].map((card) => ({ card, score: 0.8 })),
  );
  setRelationshipDecision(seed.id, manual.id, "manual");
  setRelationshipDecision(confirmed.id, seed.id, "confirmed");
  setRelationshipDecision(rejected.id, seed.id, "rejected");
  await updateCard(stale.id, { title: "Edited" });
  await updateCard(archived.id, { archived: true });
  clock.mockRestore();
  for (let i = 0; i < 30; i++) await save(`Trees ${i}`, "Orchard");
  await updateCard(rejected.id, { body: "Most recent" });

  const fetch = vi.spyOn(globalThis, "fetch");
  const result = await suggestExploration({ seedId: seed.id, question: "Winter storage?" });
  expect(result).toMatchObject({
    scannedCount: 24,
    totalCount: 36,
    suggestions: [{ cardId: questionMatch.id }],
  });
  expect(fetch).toHaveBeenCalledOnce();
  const { state, questions } = await new Request(...fetch.mock.calls[0]!).json();
  const titles = state.candidates.map((card: { title: string }) => card.title);
  expect(new Set(titles).size).toBe(24);
  expect(Object.keys(questions)).toHaveLength(48);
  expect(titles).toEqual(
    expect.arrayContaining([neighbor.title, manual.title, confirmed.title, questionMatch.title]),
  );
  for (const title of ["Edited", archived.title, rejected.title])
    expect(titles).not.toContain(title);
});

it("keeps the cap when owner links alone fill the shortlist without semantic evidence", async () => {
  const seed = await save("Orchard", "Winter storage");
  for (let i = 0; i < 25; i++) {
    const linked = await save(`Map ${i}`);
    setRelationshipDecision(seed.id, linked.id, i % 2 ? "manual" : "confirmed");
  }
  await save("Winter storage");
  const result = await suggestExploration({ seedId: seed.id });
  expect(result).toMatchObject({ scannedCount: 24, totalCount: 26, suggestions: [] });
});

it("excludes rejected pairs both ways without evidence but still reflects on explicit sources", async () => {
  const a = await save("First");
  const b = await save("Second");
  setRelationshipDecision(a.id, b.id, "rejected");
  const fetch = vi.spyOn(globalThis, "fetch");
  for (const seedId of [a.id, b.id]) {
    await expect(suggestExploration({ seedId })).resolves.toMatchObject({
      scannedCount: 0,
      totalCount: 1,
      suggestions: [],
    });
  }
  expect(fetch).not.toHaveBeenCalled();
  const cardIds = [a.id, b.id];
  const reflection = await reflectOnCards({ cardIds });
  expect(reflection.observations[0]?.sourceIds).toEqual(cardIds);
});

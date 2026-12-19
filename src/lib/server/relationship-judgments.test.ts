import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { typesafeHandlers } from "../../mocks/typesafe";
import { listCurrentRelationships } from "./current-relationships";
import { openDatabase } from "./db/migrate";
import { readCards } from "./db/read-cards";
import { judgments } from "./db/schema";
import { judgeRelationships, startJudgments } from "./relationship-judgments";
import { recordDiscoveries, setRelationshipDecision } from "./relationships";

const server = setupServer(...typesafeHandlers);
let board: ReturnType<typeof openDatabase>;
let folder: string;
const config = vi.hoisted(() => ({ TYPESAFE_API_KEY: "mock" }));
vi.mock("$app/env/private", () => config);
vi.mock("./db/client", () => ({ getDb: () => board.db }));
vi.mock("./embedding-worker", () => ({ currentDiscoveryMethod: () => "test" }));
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());

beforeEach(() => {
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "true");
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", "1");
  folder = mkdtempSync(join(tmpdir(), "judgments-"));
  board = openDatabase(join(folder, "board.sqlite"), true);
  board.db.$client
    .exec(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at) VALUES
    ('a','note','Orchard','Harvest apples',0,0,0,1,1),
    ('b','note','Bicycle','Oiling the chain',0,0,0,1,1),
    ('c','note','Autumn','Harvest apples',0,0,0,1,1),
    ('d','note','Train','Train trip',0,0,0,1,1)`);
  const [a, b, c] = readCards(board.db);
  recordDiscoveries(a!, "test", [
    { card: b!, score: 0.9 },
    { card: c!, score: 0.8 },
  ]);
  recordDiscoveries(c!, "test", [{ card: a!, score: 0.8 }]);
});
afterEach(() => {
  board.close();
  rmSync(folder, { recursive: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  config.TYPESAFE_API_KEY = "mock";
});

const run = () => judgeRelationships("test", new AbortController().signal);
const order = () => listCurrentRelationships("a").links.map((link) => link.id);

it("needs explicit opt-in, a valid allowance and a key; disabling it restores local order", async () => {
  const calls = vi.spyOn(globalThis, "fetch");
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", undefined);
  await run();
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "true");
  for (const value of [undefined, "0", "-1", "1.1", "100", "1usd"]) {
    vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", value);
    await run();
  }
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", "1");
  config.TYPESAFE_API_KEY = "";
  await run();
  expect(calls).not.toHaveBeenCalled();
  config.TYPESAFE_API_KEY = "mock";
  await run();
  expect(order()).toEqual(["c", "b"]);
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "false");
  expect(order()).toEqual(["b", "c"]);
});

it("judges beyond a daily cap only with explicit unlimited access and counts attempts across modes", async () => {
  const calls = vi.spyOn(globalThis, "fetch");
  const [a, b, c, d] = readCards(board.db);
  recordDiscoveries(d!, "test", [
    { card: a!, score: 0.9 },
    { card: b!, score: 0.8 },
  ]);
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "unlimited");
  // A conflicting cap or missing key must not authorize uncapped processing.
  await run();
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", undefined);
  config.TYPESAFE_API_KEY = "";
  await run();
  expect(calls).not.toHaveBeenCalled();

  config.TYPESAFE_API_KEY = "mock";
  await run();
  await run();
  expect(calls).toHaveBeenCalledTimes(4);
  expect(order()).toEqual(["c", "b"]);

  recordDiscoveries(b!, "test", [{ card: c!, score: 1 }]);
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "true");
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", "1");
  await run();
  expect(calls).toHaveBeenCalledTimes(4);
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "unlimited");
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", undefined);
  await run();
  expect(calls).toHaveBeenCalledTimes(5);
});

it("judges each unordered pair once, retaining local alternatives and reusing only matching text and recipe", async () => {
  const calls = vi.spyOn(globalThis, "fetch");
  await run();
  expect(calls).toHaveBeenCalledTimes(2);
  const body = calls.mock.calls[0]![1]!.body;
  expect(JSON.parse(typeof body === "string" ? body : "").state).toEqual({
    first: { title: "Orchard", body: "Harvest apples" },
    second: { title: "Bicycle", body: "Oiling the chain" },
  });
  expect(board.db.select().from(judgments).all()).toContainEqual(
    expect.objectContaining({ firstId: "a", secondId: "c", kind: "shared_theme", usefulness: 0.9 }),
  );
  board.close();
  board = openDatabase(join(folder, "board.sqlite"));
  board.db.$client.exec("UPDATE cards SET x=5");
  await run();
  expect(calls).toHaveBeenCalledTimes(2);
  expect(order()).toEqual(["c", "b"]);
  board.db.$client.exec("UPDATE relationship_judgments SET recipe='old' WHERE second_id='c'");
  expect(order()).toEqual(["b", "c"]);
  await run();
  expect(calls).toHaveBeenCalledTimes(3);
  expect(order()).toEqual(["c", "b"]);
  board.db.$client.exec("UPDATE cards SET body='Different text' WHERE id='c'");
  const [a, b, c] = readCards(board.db);
  recordDiscoveries(a!, "test", [
    { card: b!, score: 0.9 },
    { card: c!, score: 0.8 },
  ]);
  expect(order()).toEqual(["b", "c"]);
  await run();
  expect(calls).toHaveBeenCalledTimes(3);
  expect(order()).toEqual(["b", "c"]);
});

it("promotes at most three matches and preserves owner positions and other local alternatives", async () => {
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", "3");
  board.db.$client
    .exec(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at) VALUES
    ('e','note','Picking','Harvest apples',0,0,0,1,1),
    ('f','note','Cooking','Harvest apples',0,0,0,1,1),
    ('g','note','Juice','Harvest apples',0,0,0,1,1)`);
  const [a, b, c, d, e, f, g] = readCards(board.db);
  recordDiscoveries(
    a!,
    "test",
    [b!, d!, c!, e!, f!, g!].map((card) => ({ card, score: 0.8 })),
  );
  setRelationshipDecision("a", "d", "confirmed");
  await run();
  expect(order()).toEqual(["c", "d", "e", "f", "b", "g"]);
});

it("honors decisions made during a request and reuses the result on undo", async () => {
  setRelationshipDecision("b", "a", "manual");
  const calls = vi.spyOn(globalThis, "fetch");
  const pending = run();
  setRelationshipDecision("c", "a", "rejected");
  await pending;
  expect(calls).toHaveBeenCalledTimes(1);
  expect(order()).toEqual(["b"]);
  setRelationshipDecision("a", "c", null);
  await run();
  expect(order()).toEqual(["b", "c"]);
  expect(calls).toHaveBeenCalledTimes(1);
});

it("reserves attempts even on failure, keeps the local fallback and resumes after UTC midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-01-01T23:59:55Z"));
  const calls = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("private provider error"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const stop = startJudgments("test");
  await vi.advanceTimersByTimeAsync(1);
  expect(warn).toHaveBeenCalledWith(
    "Background relationship judgment paused; keeping local results",
  );
  stop?.();
  for (let i = 0; i < 2; i++) await expect(run()).rejects.toThrow();
  board.close();
  board = openDatabase(join(folder, "board.sqlite"));
  const resume = startJudgments("test");
  await vi.advanceTimersByTimeAsync(1000);
  expect(calls).toHaveBeenCalledTimes(3);
  expect(order()).toEqual(["b", "c"]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(calls).toHaveBeenCalledTimes(4);
  resume?.();
});

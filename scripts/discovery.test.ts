import { spawnSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "../src/lib/server/db/migrate";
import { readCards } from "../src/lib/server/db/read-cards";
import { judgments, judgmentUsage } from "../src/lib/server/db/schema";
import { indexMemories } from "../src/lib/server/embeddings";
import { judgmentText, pair } from "../src/lib/server/judgment-ranking";
import { recordDiscoveries, setRelationshipDecision } from "../src/lib/server/relationships";
import { modelKey } from "./local-embeddings";

const path = ".data/board.sqlite";
const cachePath = `${path}.embeddings.sqlite`;
const pack = ".data/pack.json";
const ids = Array.from({ length: 6 }, () => crypto.randomUUID()).sort();
let cwd: string;
let board: ReturnType<typeof openDatabase>;
vi.mock("../src/lib/server/db/client", () => ({ getDb: () => board.db }));
// Pin the empty fixture files so both token-window recipes can use identical bytes.
vi.mock("./production-embeddings", async (original) => {
  const config = await original<typeof import("./production-embeddings")>();
  const { hash } = await import("node:crypto");
  return {
    ...config,
    assets: Object.fromEntries(
      Object.keys(config.assets).map((name) => [name, hash("sha256", "")]),
    ),
  };
});

beforeEach(async () => {
  cwd = mkdtempSync(join(tmpdir(), "discovery-"));
  mkdirSync(join(cwd, "onnx"));
  for (const file of ["tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data"])
    writeFileSync(join(cwd, file), "");
  const key = await modelKey(cwd);
  const method = `local-cosine-v1:24:${key}`;
  const shorterWindow = `local-cosine-v1:24:${await modelKey(cwd, true)}`;
  board = openDatabase(join(cwd, path), true);
  const db = board.db.$client;
  try {
    const insert =
      db.prepare(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at)
      VALUES (?, 'note', 'private title', ?, 0, 0, 0, 1, 1)`);
    for (const id of ids.toReversed()) insert.run(id, `private Markdown ${id}`);
    const cards = readCards(board.db);
    const [a, b, c, d, e, f] = cards;
    recordDiscoveries(
      a!,
      method,
      [b!, c!, d!, e!, f!].map((card) => ({ card, score: 0.1 })),
    );
    recordDiscoveries(b!, method, [{ card: a!, score: 0.5 }]);
    recordDiscoveries(c!, method, [
      { card: d!, score: 0.3 },
      { card: a!, score: 0.4 },
    ]);
    recordDiscoveries(d!, shorterWindow, [{ card: c!, score: 1 }]);
    setRelationshipDecision(a!.id, d!.id, "rejected");
    setRelationshipDecision(b!.id, c!.id, "manual");
    setRelationshipDecision(b!.id, d!.id, "confirmed");
    setRelationshipDecision(b!.id, f!.id, "manual");
    const texts = new Map(cards.map((card) => [card.id, judgmentText(card)]));
    for (const [first, second, usefulness, mode] of [
      [a!, b!, 0, "mock"],
      [a!, c!, 0.9, "mock"],
      [b!, e!, 1, "mock"],
      [c!, d!, 1, "live"],
    ] as const) {
      const { firstId, secondId, fingerprint } = pair(texts, first.id, second.id)!;
      board.db
        .insert(judgments)
        .values({
          firstId,
          secondId,
          fingerprint,
          kind: "complement",
          usefulness,
          recipe: `jev-1.14.0:pair-v1:${mode}`,
        })
        .run();
    }
    board.db.insert(judgmentUsage).values({ day: "2020-01-02", attempts: 7 }).run();
    using cache = new DatabaseSync(join(cwd, cachePath));
    indexMemories(db, cache, key, (texts) => texts.map(() => [1, 0]));
    db.prepare("UPDATE cards SET body = 'edited' WHERE id=?").run(e!.id);
    db.prepare("UPDATE cards SET archived = 1 WHERE id=?").run(f!.id);
  } finally {
    board.close();
  }
});
afterEach(() => rmSync(cwd, { force: true, recursive: true }));

function run(script: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [resolve(`scripts/${script}.ts`), ...args], {
    cwd,
    env: {},
    encoding: "utf8",
  });
  expect(result.stdout + result.stderr).not.toContain("private");
  return result;
}
const discover = (...args: string[]) => run("discovery", path, "mock", ...args);
const read = (file: string) => JSON.parse(readFileSync(join(cwd, file), "utf8"));
const model = ["--model", "."];
const save = [...model, "--export", pack];

it("reports only aggregates, separating current, missing, stale and unknown evidence without writes", () => {
  const files = () =>
    readdirSync(join(cwd, ".data")).map((file) => readFileSync(join(cwd, ".data", file)));
  const before = files();
  const result = discover(...model);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).not.toContain(ids[0]);
  expect(JSON.parse(result.stdout)).toMatchObject({
    active: 5,
    archived: 1,
    embeddings: { current: 4, stale: 1, inactive: 1, missing: 0 },
    evidence: {
      stored: 9,
      current: 6,
      staleOrInactive: 2,
      otherMethod: 1,
      seedsWithCurrentEvidence: 3,
      visibleLinks: 9,
    },
    owner: { confirmed: 1, manual: 1, rejected: 1, inactive: 1 },
    judgments: {
      matching: 2,
      kinds: { complement: 2 },
      staleOrInactive: 1,
      otherRecipe: 1,
      eligible: { pairs: 3, scored: 2, strong: 1, missing: 1 },
      attemptsAllRecipes: { total: 7, todayUTC: 0 },
      failedAttempts: null,
    },
  });
  expect(JSON.parse(discover().stdout)).toMatchObject({
    model: "unknown",
    embeddings: { current: null },
    evidence: { current: null },
    judgments: { eligible: null },
  });
  expect(files()).toEqual(before);
  rmSync(join(cwd, cachePath));
  expect(JSON.parse(discover(...model).stdout)).toMatchObject({
    embeddings: { cachePresent: false, missing: 5 },
    evidence: { current: 6 },
  });
  writeFileSync(join(cwd, "tokenizer.json"), "other");
  expect(JSON.parse(discover(...model).stdout).evidence.current).toBe(0);
  expect(discover(...save).status).toBe(1);
});

it("replays owner-aware local vs selected cached ordering through blind and score", () => {
  const result = discover(...save);
  expect(result.status, result.stderr).toBe(0);
  expect(statSync(join(cwd, pack)).mode & 0o777).toBe(0o600);
  const { hash } = read(pack);
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
  expect(read(pack)).toEqual({
    hash,
    cardIds: ids.slice(0, 5),
    seeds: [0, 1, 2, 3, 4],
    ranks: {
      local: [[1, 2], [0, 2, 3], [3, 0, 1], [1], []],
      "cached-mock": [[2, 1], [0, 2, 3], [0, 3, 1], [1], []],
    },
  });
  const sheet = ".data/sheet.json";
  const report = ".data/report.json";
  const subset = ["--first", "1", "--k", "1"];
  expect(run("evaluate", "blind", pack, sheet, ...subset).status).toBe(0);
  const review = read(sheet);
  expect(review.ratings).toEqual({ "0:1": null, "0:2": null });
  review.ratings["0:2"] = 3;
  writeFileSync(join(cwd, sheet), JSON.stringify(review));
  expect(run("evaluate", "score", pack, report, "--ratings", sheet, ...subset).status).toBe(0);
  expect(read(report).results).toMatchObject([
    { method: "local", rated: 0, mean: null },
    { method: "cached-mock", rated: 1, mean: 3 },
  ]);
  const again = ".data/again.json";
  expect(run("discovery", path, "live", ...model, "--export", again).status).toBe(0);
  expect(read(again).hash).toBe(hash);
  expect(read(again).ranks["cached-live"]).toEqual(read(pack).ranks.local);
  {
    using db = new DatabaseSync(join(cwd, path));
    db.prepare("UPDATE cards SET body='another edit' WHERE id=?").run(ids[4]!);
  }
  const edited = ".data/edited.json";
  expect(discover(...model, "--export", edited).status).toBe(0);
  expect(read(edited).hash).not.toBe(hash);
});

it("refuses links, pending WAL, unsafe paths and overwrites", () => {
  expect(discover("--export", pack).status).toBe(1);
  expect(discover(...model, "--export", ".data/../private.json").status).toBe(1);
  expect(run("discovery", join(cwd, path), "mock").status).toBe(1);
  linkSync(join(cwd, "tokenizer.json"), join(cwd, "linked-tokenizer"));
  expect(discover(...model).status).toBe(1);
  rmSync(join(cwd, "linked-tokenizer"));
  writeFileSync(join(cwd, pack), "private");
  expect(discover(...save).status).toBe(1);
  expect(readFileSync(join(cwd, pack), "utf8")).toBe("private");
  symlinkSync(join(cwd, path), join(cwd, ".data/link.sqlite"));
  expect(run("discovery", ".data/link.sqlite", "mock").status).toBe(1);
  symlinkSync(join(cwd, "private.json"), join(cwd, ".data/link.json"));
  expect(discover(...model, "--export", ".data/link.json").status).toBe(1);
  writeFileSync(join(cwd, `${path}-wal`), "");
  expect(discover().status).toBe(1);
  rmSync(join(cwd, `${path}-wal`));
  linkSync(join(cwd, path), join(cwd, "hardlink"));
  expect(discover().status).toBe(1);
});

import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { openDatabase } from "../src/lib/server/db/migrate";
import { readCards } from "../src/lib/server/db/read-cards";
import { recordDiscoveries, setRelationshipDecision } from "../src/lib/server/relationships";

const input = ".data/board.sqlite";
const output = ".data/themes.json";
const method = `local-cosine-v1:24:${"a".repeat(64)}`;
let cwd: string;
let board: ReturnType<typeof openDatabase>;
vi.mock("../src/lib/server/db/client", () => ({ getDb: () => board.db }));

beforeEach(() => {
  mkdirSync(".data", { recursive: true });
  cwd = mkdtempSync(".data/themes-");
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
});

function fixture(prepare: (sql: (query: string) => void) => void) {
  board = openDatabase(join(cwd, input), true);
  try {
    const sql = (query: string) => board.db.$client.exec(query);
    sql(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at)
      SELECT value,'note','Private title','Private body',0,0,0,1,1 FROM json_each('["a","b","c","d","e"]');
      INSERT INTO card_labels SELECT cards.id,memory_labels.id,0 FROM cards,memory_labels
        WHERE cards.id IN ('a','b','c') AND name='CSS';`);
    prepare(sql);
  } finally {
    board.close();
  }
}

function rank(seed: string, targets: string, score = 0.9) {
  const cards = new Map(readCards(board.db).map((card) => [card.id, card]));
  recordDiscoveries(
    cards.get(seed)!,
    method,
    targets.split("").map((id) => ({ card: cards.get(id)!, score })),
  );
}

function run(from = input, to = output) {
  return spawnSync(process.execPath, [resolve("scripts/themes.ts"), from, to], {
    cwd,
    env: {},
    encoding: "utf8",
  });
}

function report(to = output) {
  const result = run(input, to);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout + result.stderr).toBe("");
  const json = readFileSync(join(cwd, to), "utf8");
  expect(json).not.toContain("Private");
  return JSON.parse(json);
}

it("reports overlapping trios with directional support and common labels without changing the board", () => {
  fixture(() => {
    rank("c", "deab");
    rank("b", "ca");
    rank("a", "bc");
    rank("e", "dc");
    rank("d", "ec");
  });
  const before = readFileSync(join(cwd, input));
  const files = readdirSync(join(cwd, ".data"));
  const result = report();
  expect(result).toMatchObject({
    activeCards: 5,
    method,
    candidates: [
      {
        sourceIds: ["a", "b", "c"],
        topics: ["CSS"],
        pairs: [
          { a: "a", b: "b", forward: { rank: 1, score: 0.9 }, reverse: { rank: 2, score: 0.9 } },
          { a: "a", b: "c" },
          { a: "b", b: "c" },
        ],
      },
      { sourceIds: ["c", "d", "e"], topics: [] },
    ],
  });
  expect(readFileSync(join(cwd, input))).toEqual(before);
  expect(readdirSync(join(cwd, ".data")).sort()).toEqual([...files, "themes.json"].sort());
  expect(statSync(join(cwd, output)).mode & 0o777).toBe(0o600);
  expect(report(".data/repeat.json")).toEqual(result);
});

it("doesn't infer a theme from weak neighbors, one-way hits, shared topics or a chain", () => {
  fixture(() => {
    rank("a", "bcde", 0.12);
    rank("b", "acde", 0.12);
    rank("c", "abde");
    rank("d", "ec");
    rank("e", "d");
    setRelationshipDecision("c", "d", "manual");
  });
  expect(report().candidates).toEqual([]);
});

it("honors a rejection despite rediscovery, and keeps owner links after edits", () => {
  fixture((sql) => {
    setRelationshipDecision("b", "a", "rejected");
    rank("a", "bc");
    rank("b", "ac");
    rank("c", "abde");
    rank("d", "c");
    setRelationshipDecision("e", "c", "confirmed");
    setRelationshipDecision("d", "e", "manual");
    sql("UPDATE cards SET body='Edited' WHERE id='e'");
  });
  expect(report().candidates).toMatchObject([
    {
      sourceIds: ["c", "d", "e"],
      pairs: [
        { a: "c", b: "d" },
        { a: "c", b: "e", decision: "confirmed" },
        { a: "d", b: "e", decision: "manual" },
      ],
    },
  ]);
});

it("works with owner evidence alone", () => {
  fixture(() => {
    setRelationshipDecision("a", "c", "manual");
    setRelationshipDecision("b", "c", "confirmed");
    setRelationshipDecision("a", "b", "manual");
  });
  expect(report()).toMatchObject({ method: null, candidates: [{ sourceIds: ["a", "b", "c"] }] });
});

it.each([
  "UPDATE cards SET archived=1 WHERE id='c'",
  "UPDATE relationship_discoveries SET rank=5 WHERE seed_id='b'",
  "UPDATE relationship_discoveries SET method='old'",
  "UPDATE relationship_discoveries SET target_fingerprint='stale' WHERE seed_id='a'",
  "DELETE FROM cards WHERE id='c'",
  "DELETE FROM card_labels WHERE card_id='a'",
  "UPDATE relationship_discoveries SET method='old' WHERE seed_id='b'",
])("excludes inactive or stale support after %s", (change) => {
  fixture((sql) => {
    rank("a", "b");
    rank("b", "a");
    setRelationshipDecision("a", "c", "manual");
    setRelationshipDecision("b", "c", "confirmed");
    sql(change);
  });
  expect(report().candidates).toEqual([]);
});

it("refuses linked inputs, sidecars, escaping paths and overwrites without printing private values", () => {
  fixture(() => {});
  symlinkSync("board.sqlite", join(cwd, ".data/link.sqlite"));
  expect(run(".data/link.sqlite").status).toBe(1);
  const escape = run(input, ".data/../Private.json");
  expect(escape.status).toBe(1);
  expect(escape.stdout + escape.stderr).not.toContain("Private");
  writeFileSync(join(cwd, output), "Private");
  expect(run().status).toBe(1);
  expect(readFileSync(join(cwd, output), "utf8")).toBe("Private");
  writeFileSync(join(cwd, input + "-wal"), "");
  expect(run(input, ".data/other.json").status).toBe(1);
});

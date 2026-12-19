import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vite-plus/test";
import { openDatabase } from "./db/migrate";
import { indexMemories, relatedMemories } from "./embeddings";

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "memories-embeddings-"));
  const database = openDatabase(join(folder, "board.sqlite"), true);
  onTestFinished(() => {
    database.close();
    rmSync(folder, { recursive: true });
  });
  const board = database.db.$client;
  board.exec(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at) VALUES
    ('a','note','Orchard','Apple tree',0,0,0,1,1),
    ('b','idea','Bake','Apple pie',0,0,0,2,2),
    ('c','memory','Train','Late again',0,0,0,3,3),
    ('d','note','Old','Archived',0,0,1,4,4)`);
  return board;
}

it("returns nearest active cards by cosine, not dot product, with a stable cutoff", () => {
  const board = fixture();
  using cache = new DatabaseSync(":memory:");
  indexMemories(board, cache, "v1", () => [
    [2, 0],
    [3, 4],
    [10, 100],
  ]);
  expect(relatedMemories(board, cache, "v1", "a", 1)).toEqual([
    { id: "b", title: "Bake", score: 0.6 },
  ]);
  indexMemories(board, cache, "v2", () => [
    [1, 0],
    [-2, 0],
    [-3, 0],
  ]);
  expect(relatedMemories(board, cache, "v2", "a")).toEqual([
    { id: "b", title: "Bake", score: -1 },
    { id: "c", title: "Train", score: -1 },
  ]);
});

it("reuses unchanged inputs across moves but not edits, model or recipe changes", () => {
  const board = fixture();
  using cache = new DatabaseSync(":memory:");
  const encode = (texts: string[]) => texts.map(() => [1, 0]);
  expect(indexMemories(board, cache, "v1", encode)).toEqual({ indexed: 3, reused: 0 });
  board.exec("UPDATE cards SET x=5");
  expect(
    indexMemories(board, cache, "v1", () => {
      throw new Error("offline");
    }),
  ).toEqual({ indexed: 0, reused: 3 });
  board.exec(
    "UPDATE cards SET title='New' WHERE id='b'; UPDATE cards SET body='On time' WHERE id='c'",
  );
  expect(relatedMemories(board, cache, "v1", "a")).toEqual([]);
  expect(() => relatedMemories(board, cache, "v1", "b")).toThrow("index");
  expect(
    indexMemories(board, cache, "v1", (texts) => {
      expect(texts).toEqual(["New\n\nApple pie", "Train\n\nOn time"]);
      return encode(texts);
    }),
  ).toEqual({ indexed: 2, reused: 1 });
  expect(() => relatedMemories(board, cache, "v2", "a")).toThrow("index");
  expect(indexMemories(board, cache, "v2", encode)).toEqual({ indexed: 3, reused: 0 });
});

it("excludes archived and deleted cards immediately, including as seeds, and prunes on rebuild", () => {
  const board = fixture();
  using cache = new DatabaseSync(":memory:");
  const encode = (texts: string[]) => texts.map(() => [1]);
  indexMemories(board, cache, "v1", encode);
  board.exec("UPDATE cards SET archived=1 WHERE id='b'; DELETE FROM cards WHERE id='c'");
  expect(relatedMemories(board, cache, "v1", "a")).toEqual([]);
  for (const id of ["b", "c"])
    expect(() => relatedMemories(board, cache, "v1", id)).toThrow("index");
  indexMemories(board, cache, "v1", encode);
  board.exec("UPDATE cards SET archived=0 WHERE id='b'");
  expect(relatedMemories(board, cache, "v1", "a")).toEqual([]);
});

it("keeps unaffected work but drops edits and removals that race inference", () => {
  const board = fixture();
  using cache = new DatabaseSync(":memory:");
  indexMemories(board, cache, "v1", (texts) => {
    board.exec(`UPDATE cards SET body='Changed' WHERE id='b';
      DELETE FROM cards WHERE id='c';
      UPDATE cards SET archived=0 WHERE id='d'`);
    return texts.map(() => [1]);
  });
  // Reverting the edit must not bring a discarded result back to life.
  board.exec("UPDATE cards SET body='Apple pie' WHERE id='b'");
  expect(relatedMemories(board, cache, "v1", "a")).toEqual([]);
  board.exec("UPDATE cards SET body='Changed' WHERE id='b'");
  indexMemories(board, cache, "v1", (texts) => {
    expect(texts).toEqual(["Bake\n\nChanged", "Old\n\nArchived"]);
    board.exec("UPDATE cards SET archived=1 WHERE id='a'");
    return texts.map(() => [1]);
  });
  board.exec("UPDATE cards SET archived=0 WHERE id='a'");
  expect(relatedMemories(board, cache, "v1", "b")).toEqual([{ id: "d", title: "Old", score: 1 }]);
});

it("rejects malformed or incompatible output without replacing the usable index", () => {
  const board = fixture();
  using cache = new DatabaseSync(":memory:");
  indexMemories(board, cache, "v1", () => [
    [1, 0],
    [1, 0],
    [0, 1],
  ]);
  board.exec("UPDATE cards SET title='Changed' WHERE id='c'");
  for (const bad of [[], [[]], [[0, 0]], [[Infinity, 1]], [[NaN, 1]], [[1]]]) {
    expect(() => indexMemories(board, cache, "v1", () => bad)).toThrow();
  }
  expect(relatedMemories(board, cache, "v1", "a")).toEqual([{ id: "b", title: "Bake", score: 1 }]);
});

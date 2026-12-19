import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vite-plus/test";
import { openDatabase } from "../src/lib/server/db/migrate";
import { indexMemories } from "../src/lib/server/embeddings";
import { modelKey } from "./embeddings";

it("runs hybrid offline with only current neighbors and falls back without a cache or current seed", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "hybrid-test-"));
  const path = ".data/board.sqlite";
  const board = openDatabase(join(cwd, path), true);
  onTestFinished(() => {
    board.close();
    rmSync(cwd, { recursive: true });
  });
  const db = board.db.$client;
  const insert =
    db.prepare(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at)
    VALUES (?, 'note', ?, ?, 0, 0, 0, 1, ?)`);
  const seed = crypto.randomUUID();
  const neighbor = crypto.randomUUID();
  const edited = crypto.randomUUID();
  insert.run(seed, "Orchard", "Apple", 1);
  insert.run(neighbor, "Harvest", "Autumn", 1);
  insert.run(edited, "Bake", "Pie", 1);
  for (let i = 0; i < 30; i++) insert.run(crypto.randomUUID(), "Orchard", "Tree", 2);

  const lookup = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [resolve("scripts/embeddings.ts"), "hybrid", path, ".", seed],
        { cwd, env: {}, encoding: "utf8" },
      ),
    );
  const cachePath = join(cwd, `${path}.embeddings.sqlite`);
  const fallback = lookup();
  expect(fallback).toHaveLength(24);
  expect(fallback).not.toContainEqual({ id: neighbor, title: "Harvest" });
  expect(existsSync(cachePath)).toBe(false);

  mkdirSync(join(cwd, "onnx"));
  for (const file of ["tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data"])
    writeFileSync(join(cwd, file), "");
  using cache = new DatabaseSync(cachePath);
  indexMemories(db, cache, await modelKey(cwd), (texts) =>
    texts.map((text) => (text.endsWith("Tree") ? [0, 1] : [1, 0])),
  );
  db.prepare("UPDATE cards SET body='Changed' WHERE id=?").run(edited);
  const hybrid = lookup();
  expect(hybrid).toHaveLength(24);
  expect(hybrid).toContainEqual({ id: neighbor, title: "Harvest" });
  expect(hybrid).not.toContainEqual({ id: edited, title: "Bake" });
  db.prepare("UPDATE cards SET body='Pear' WHERE id=?").run(seed);
  expect(lookup()).toEqual(fallback);
});

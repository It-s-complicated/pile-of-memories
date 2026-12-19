import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vite-plus/test";
import { openDatabase } from "../src/lib/server/db/migrate";

it("backfills, catches up on edits during inference, and rechecks replaced model files", async () => {
  const directory = mkdtempSync(join(tmpdir(), "local-index-"));
  const boardPath = join(directory, "board.sqlite");
  const board = openDatabase(boardPath, true);
  const db = board.db.$client;
  db.exec(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at) VALUES
    ('a','note','Orchard','Apple tree',0,0,0,1,1), ('b','note','Bake','Pie',0,0,0,1,1)`);
  mkdirSync(join(directory, "onnx"));
  for (const file of ["tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data"])
    writeFileSync(join(directory, file), "");

  // Stand in for Python without installing a runtime or downloading any weights.
  const calls = join(directory, "calls");
  writeFileSync(
    join(directory, "python3"),
    `#!/usr/bin/env node
    const fs = require('node:fs');
    const texts = JSON.parse(fs.readFileSync(0, 'utf8'));
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(texts) + '\\n');
    setTimeout(() => console.log(JSON.stringify(texts.map(() => [1]))), 400);
  `,
    { mode: 0o700 },
  );
  const worker = new Worker(resolve("scripts/embedding-worker.ts"), {
    workerData: { boardPath, directory },
    env: { PATH: `${directory}:${process.env.PATH}` },
  });
  const batches = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const wait = { timeout: 5000 };
  try {
    await vi.waitFor(
      () => expect(batches()).toEqual([["Orchard\n\nApple tree", "Bake\n\nPie"]]),
      wait,
    );
    db.exec("UPDATE cards SET body='Draft' WHERE id='b'");
    worker.postMessage(null);
    db.exec("UPDATE cards SET body='**Final**' WHERE id='b'");
    worker.postMessage(null);
    using cache = new DatabaseSync(`${boardPath}.embeddings.sqlite`, { readOnly: true });
    const rows = () => cache.prepare("SELECT id FROM embeddings ORDER BY id").all();
    await vi.waitFor(() => expect(rows()).toEqual([{ id: "a" }, { id: "b" }]), wait);
    expect(batches()[1]).toEqual(["Bake\n\n**Final**"]);
    db.exec("UPDATE cards SET x=5; UPDATE cards SET archived=1 WHERE id='b'");
    worker.postMessage(null);
    await vi.waitFor(() => expect(rows()).toEqual([{ id: "a" }]), wait);
    expect(batches()).toHaveLength(2);
    writeFileSync(join(directory, "tokenizer.json"), "new revision");
    worker.postMessage(null);
    await vi.waitFor(() => expect(batches()[2]).toEqual(["Orchard\n\nApple tree"]), wait);
  } finally {
    await worker.terminate();
    board.close();
    rmSync(directory, { recursive: true });
  }
}, 20_000);

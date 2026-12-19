import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { boardChanged } from "../src/lib/server/card-changes";
import { openDatabase } from "../src/lib/server/db/migrate";
import { startEmbeddingWorker } from "../src/lib/server/embedding-worker";
import { localEmbeddings } from "./local-embeddings";

it("only starts for an explicit opt-in, configured model and supported local board", () => {
  const local = resolve(".data/test.sqlite");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.stubEnv("LOCAL_EMBEDDINGS", undefined);
    vi.stubEnv("LOCAL_EMBEDDING_MODEL", "model");
    expect(startEmbeddingWorker(local)).toBeUndefined();
    vi.stubEnv("LOCAL_EMBEDDINGS", "true");
    vi.stubEnv("LOCAL_EMBEDDING_MODEL", " ");
    expect(startEmbeddingWorker(local)).toBeUndefined();
    vi.stubEnv("LOCAL_EMBEDDING_MODEL", "model");
    expect(startEmbeddingWorker(resolve("other/test.sqlite"))).toBeUndefined();
    expect(startEmbeddingWorker(resolve(".data/other/test.sqlite"))).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    warn.mockRestore();
  }
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "local-index-"));
  const boardPath = resolve(`.data/${crypto.randomUUID()}.sqlite`);
  const board = openDatabase(boardPath, true);
  const db = board.db.$client;
  db.exec(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at) VALUES
    ('a','note','Orchard','Apple tree',0,0,0,1,1), ('b','note','Bake','Pie',0,0,0,1,1)`);
  mkdirSync(join(directory, "onnx"));
  for (const file of ["tokenizer.json", "onnx/model.onnx", "onnx/model.onnx_data"])
    writeFileSync(join(directory, file), "");

  // Stand in for Python without installing a runtime or downloading any weights.
  const calls = join(directory, "calls");
  const fail = join(directory, "fail");
  writeFileSync(
    join(directory, "python3"),
    `#!/usr/bin/env node
    const fs = process.getBuiltinModule('node:fs');
    const texts = JSON.parse(fs.readFileSync(0, 'utf8'));
    fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(texts) + '\\n');
    if (fs.existsSync(${JSON.stringify(fail)})) {
      console.error('private text');
      process.exit(1);
    }
    setTimeout(() => console.log(JSON.stringify(texts.map(() => [1]))), 200);
  `,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
  vi.stubEnv("LOCAL_EMBEDDINGS", "true");
  vi.stubEnv("LOCAL_EMBEDDING_MODEL", directory);
  const stop = startEmbeddingWorker(boardPath);
  onTestFinished(async () => {
    await stop?.();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
    board.close();
    for (const suffix of ["", ".lock", ".embeddings.sqlite"])
      rmSync(boardPath + suffix, { force: true });
    rmSync(directory, { recursive: true });
  });
  const batches = () =>
    readFileSync(calls, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const related = () => localEmbeddings(boardPath, directory, "a");
  return { db, directory, batches, related, fail };
}

it("backfills, catches up on edits during inference, and rechecks replaced model files", async () => {
  const { db, directory, batches, related } = fixture();
  const wait = { timeout: 5000 };
  await vi.waitFor(
    () => expect(batches()).toEqual([["Orchard\n\nApple tree", "Bake\n\nPie"]]),
    wait,
  );
  db.exec("UPDATE cards SET body='Draft' WHERE id='b'");
  boardChanged();
  db.exec("UPDATE cards SET body='**Final**' WHERE id='b'");
  boardChanged();
  await vi.waitFor(async () => expect(await related()).toMatchObject([{ id: "b" }]), wait);
  expect(batches()[1]).toEqual(["Bake\n\n**Final**"]);
  db.exec("UPDATE cards SET x=5; UPDATE cards SET archived=1 WHERE id='b'");
  boardChanged();
  writeFileSync(join(directory, "tokenizer.json"), "new revision");
  boardChanged();
  await vi.waitFor(async () => expect(await related()).toEqual([]), wait);
  expect(batches().slice(2)).toEqual([["Orchard\n\nApple tree"]]);
}, 15_000);

it("backs off across edits and recovers after repeated failures without logging text", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { fail, related, batches } = fixture();
  writeFileSync(fail, "");
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), { timeout: 3000 });
  boardChanged();
  await vi.advanceTimersByTimeAsync(55_000);
  expect(batches()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2), { timeout: 3000 });
  rmSync(fail);
  await vi.advanceTimersByTimeAsync(115_000);
  expect(batches()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(async () => expect(await related()).toMatchObject([{ id: "b" }]), {
    timeout: 3000,
  });
  expect(warn.mock.calls.flat().join(" ")).not.toContain("private text");
}, 10_000);

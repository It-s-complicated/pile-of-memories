import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { boardChanged } from "../src/lib/server/card-changes";
import { listCurrentRelationships } from "../src/lib/server/current-relationships";
import { openDatabase } from "../src/lib/server/db/migrate";
import { startEmbeddingWorker } from "../src/lib/server/embedding-worker";
import { setRelationshipDecision } from "../src/lib/server/relationships";
import { localEmbeddings } from "./local-embeddings";

let board: ReturnType<typeof openDatabase>;
vi.mock("../src/lib/server/db/client", () => ({ getDb: () => board.db }));
vi.mock("$app/env/private", () => ({ TYPESAFE_API_KEY: "mock" }));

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

it("rejects previews even with inherited opt-ins, and limits Coolify to the canonical production board and model", async () => {
  const board = "/data/memories.sqlite";
  const directory = "/data/jina-v5-nano-matching-a75863a1";
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => {
    vi.unstubAllEnvs();
    warn.mockRestore();
  });
  vi.stubEnv("LOCAL_EMBEDDINGS", "true");
  vi.stubEnv("LOCAL_EMBEDDING_MODEL", directory);
  vi.stubEnv("DATABASE_PATH", board);
  vi.stubEnv("DATABASE_PREVIEW", "false");
  vi.stubEnv("COOLIFY_BRANCH", "pull/123/head");
  vi.stubEnv("COOLIFY_CONTAINER_NAME", "app");
  expect(startEmbeddingWorker(board)).toBeUndefined();
  vi.stubEnv("COOLIFY_BRANCH", "main");
  vi.stubEnv("COOLIFY_CONTAINER_NAME", "app-pr-123");
  expect(startEmbeddingWorker(board)).toBeUndefined();
  vi.stubEnv("COOLIFY_CONTAINER_NAME", "app");
  vi.stubEnv("DATABASE_PREVIEW", "true");
  expect(startEmbeddingWorker(board)).toBeUndefined();
  vi.stubEnv("DATABASE_PREVIEW", "false");
  vi.stubEnv("DATABASE_PATH", "/data/other/../memories.sqlite");
  expect(startEmbeddingWorker(board)).toBeUndefined();
  vi.stubEnv("DATABASE_PATH", board);
  for (const other of [
    "/data/preview.sqlite",
    "/data/snapshot/board.sqlite",
    resolve(".data/mock.sqlite"),
    resolve(".data/snapshot/board.sqlite"),
  ])
    expect(startEmbeddingWorker(other)).toBeUndefined();
  vi.stubEnv("LOCAL_EMBEDDING_MODEL", "/data/other");
  expect(startEmbeddingWorker(board)).toBeUndefined();
  vi.stubEnv("LOCAL_EMBEDDING_MODEL", directory);
  const stop = startEmbeddingWorker(board);
  expect(stop).toBeDefined();
  await stop?.();
});

function fixture() {
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", undefined);
  const directory = mkdtempSync(join(tmpdir(), "local-index-"));
  const boardPath = resolve(`.data/${crypto.randomUUID()}.sqlite`);
  board = openDatabase(boardPath, true);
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
    const alternate = fs.readFileSync(${JSON.stringify(join(directory, "tokenizer.json"))}, 'utf8');
    setTimeout(() => console.log(JSON.stringify(texts.map(text =>
      text.startsWith('Orchard') ? [2, 0] : text.startsWith('Bake') ? [alternate ? -3 : 3, 4] : [10, 100]
    ))), 200);
  `,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
  vi.stubEnv("LOCAL_EMBEDDINGS", "true");
  vi.stubEnv("LOCAL_EMBEDDING_MODEL", directory);
  let stop = startEmbeddingWorker(boardPath);
  const restart = async () => {
    await stop?.();
    stop = startEmbeddingWorker(boardPath);
  };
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
  return { db, directory, batches, related, fail, restart, boardPath };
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
  await vi.waitFor(
    () =>
      expect(listCurrentRelationships("a").links).toEqual([
        { id: "b", decision: null, evidence: { rank: 1, score: 0.6 } },
      ]),
    wait,
  );
  expect(batches()[1]).toEqual(["Bake\n\n**Final**"]);
  db.exec("UPDATE cards SET x=5; UPDATE cards SET archived=1 WHERE id='b'");
  boardChanged();
  writeFileSync(join(directory, "tokenizer.json"), "new revision");
  boardChanged();
  await vi.waitFor(async () => expect(await related()).toEqual([]), wait);
  expect(batches().slice(2)).toEqual([["Orchard\n\nApple tree"]]);
  await vi.waitFor(() => {
    expect(
      db.prepare("SELECT 1 FROM relationship_discoveries WHERE seed_id='a'").get(),
    ).toBeUndefined();
  }, wait);
  db.exec("UPDATE cards SET archived=0 WHERE id='b'");
  boardChanged();
  await vi.waitFor(
    () =>
      expect(listCurrentRelationships("a").links).toMatchObject([
        { id: "b", evidence: { score: -0.6 } },
      ]),
    wait,
  );
  db.exec("DELETE FROM cards WHERE id='b'");
  boardChanged();
  expect(listCurrentRelationships("a").links).toEqual([]);
}, 15_000);

it("publishes local results before optional judgment and cancels in-flight work on edits", async () => {
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(
    (_url, init) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
      }),
  );
  const { db } = fixture();
  vi.stubEnv("TYPESAFE_BACKGROUND_JUDGMENT", "true");
  vi.stubEnv("TYPESAFE_JUDGMENT_DAILY_CENTS", "1");
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1), { timeout: 5000 });
  expect(listCurrentRelationships("a").links[0]?.id).toBe("b");
  db.exec("UPDATE cards SET body='New text' WHERE id='b'");
  boardChanged();
  expect(request.mock.calls[0]![1]?.signal?.aborted).toBe(true);
  expect(listCurrentRelationships("a").links).toEqual([]);
}, 10_000);

it("bounds distinct neighbors, reuses moves and refreshes changed metadata without inference", async () => {
  vi.useFakeTimers();
  const { db, batches } = fixture();
  for (let i = 0; i < 30; i++) {
    db.prepare(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at)
      VALUES (?, 'note', 'Train', 'Travel', 0, 0, 0, 1, 1)`).run("c" + i);
  }
  const links = () => listCurrentRelationships("a").links;
  const wait = { timeout: 5000 };
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(links()).toHaveLength(24), wait);
  expect(links()[0]).toEqual({ id: "b", decision: null, evidence: { rank: 1, score: 0.6 } });
  expect(new Set(links().map(({ id }) => id)).size).toBe(24);
  expect(links().some(({ id }) => id === "a")).toBe(false);
  expect(listCurrentRelationships("c1").links).toHaveLength(24);

  db.exec("UPDATE cards SET x=5");
  const writes = () => db.prepare("SELECT total_changes() AS n").get()!.n;
  const before = writes();
  boardChanged();
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(links()).toHaveLength(24), wait);
  expect(writes()).toBe(before);

  db.exec("UPDATE cards SET kind='idea' WHERE id='a'");
  boardChanged();
  expect(links()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(links()[0]?.id).toBe("b"), wait);
  db.exec(
    `INSERT INTO card_labels(card_id,label_id,ordinal) SELECT 'b',id,0 FROM memory_labels WHERE kind='tag' LIMIT 1`,
  );
  boardChanged();
  expect(links().some(({ id }) => id === "b")).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(links()[0]?.id).toBe("b"), wait);
  expect(batches()).toHaveLength(1);
}, 15_000);

it("keeps decisions but hides old evidence when disabled, rebuilding or failing a model switch", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { db, restart, directory, fail, boardPath } = fixture();
  db.exec(`INSERT INTO cards(id,kind,title,body,x,y,archived,created_at,updated_at)
    VALUES ('c', 'note', 'Train', 'Travel', 0, 0, 0, 1, 1)`);
  setRelationshipDecision("b", "a", "manual");
  setRelationshipDecision("c", "a", "rejected");
  const ownerOnly = {
    links: [{ id: "b", decision: "manual", evidence: null }],
    rejectedIds: ["c"],
  };
  const read = () => listCurrentRelationships("a");
  const wait = { timeout: 5000 };
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(read().links[0].evidence?.score).toBe(0.6), wait);
  vi.stubEnv("LOCAL_EMBEDDINGS", undefined);
  await restart();
  expect(read()).toEqual(ownerOnly);
  rmSync(boardPath + ".embeddings.sqlite");
  vi.stubEnv("LOCAL_EMBEDDINGS", "true");
  await restart();
  expect(read()).toEqual(ownerOnly);
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(read().links[0].evidence?.score).toBe(0.6), wait);

  writeFileSync(join(directory, "tokenizer.json"), "other model");
  writeFileSync(fail, "");
  boardChanged();
  await vi.advanceTimersByTimeAsync(1000);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), wait);
  expect(read()).toEqual(ownerOnly);
  rmSync(fail);
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(
    () =>
      expect(read()).toEqual({
        links: [{ id: "b", decision: "manual", evidence: { rank: 2, score: -0.6 } }],
        rejectedIds: ["c"],
      }),
    wait,
  );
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
  await vi.waitFor(() => expect(listCurrentRelationships("a").links).toMatchObject([{ id: "b" }]), {
    timeout: 3000,
  });
  expect(warn.mock.calls.flat().join(" ")).not.toContain("private text");
}, 10_000);

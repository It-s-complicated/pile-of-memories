import { readFile } from "node:fs/promises";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { Card, CardInput } from "../card";
import {
  insertCard,
  insertAutoPlacedCard,
  patchCard,
  recordEnrichmentAttemptFailed,
  recordEnrichmentAttemptSucceeded,
  listCards,
  listLabels,
  removeCard,
  updateCard,
  updateCardPositions,
  updateLabel,
  getBoardSnapshot,
} from "./database";
import {
  claimCapture,
  overdueCaptureCount,
  publishCapture,
  retryCapture,
  saveCapture,
} from "./captures";
import { processNextCapture } from "./capture-worker";
import { placeMemory } from "./placement";
import { enrichMemory, EnrichmentExecutionError } from "./enrichment";
import { MAX_LABELS } from "../labels";
import { streamCardSnapshots } from "./card-changes";
import { withDeadline } from "./deadline";

vi.mock("./enrichment", async (original) => ({
  ...(await original<typeof import("./enrichment")>()),
  enrichMemory: vi.fn(),
}));

const connectionString = process.env.DATABASE_CONNECTION_STRING;
const ssl = process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false };
const runIntegration = process.env.DATABASE_INTEGRATION_TEST === "1" && connectionString;
const describeIntegration = runIntegration ? describe : describe.skip;
const FIRST_ID = "00000000-0000-4000-8000-000000000001";
const SECOND_ID = "00000000-0000-4000-8000-000000000002";
const MISSING_ID = "00000000-0000-4000-8000-000000000099";
let pool: Pool;

function input(id: string): CardInput {
  return {
    id,
    kind: "idea",
    title: `Card ${id.at(-1)}`,
    body: "Body",
    position: { x: 0, y: 0 },
    tags: [],
    topics: [],
    archived: false,
  };
}

async function nextSnapshot(snapshots: AsyncGenerator<Card[]>): Promise<Card[]> {
  const { value, done } = await withDeadline(
    snapshots.next(),
    10_000,
    () => new Error("Timed out waiting for card snapshot"),
  );
  if (done) throw new Error("Card snapshot stream ended");
  return value;
}

it("returns snapshots and rejects an exhausted stream without a database", async () => {
  async function* snapshots(): AsyncGenerator<Card[]> {
    yield [];
  }
  const stream = snapshots();
  await expect(nextSnapshot(stream)).resolves.toEqual([]);
  await expect(nextSnapshot(stream)).rejects.toThrow("Card snapshot stream ended");
});

async function listenerCount(): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::integer AS count FROM pg_stat_activity
     WHERE pid <> pg_backend_pid() AND query ILIKE 'listen%cards_changed%'`,
  );
  return rows[0].count;
}

async function waitForListenerCount(expected: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await listenerCount()) === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${expected} PostgreSQL listeners`);
}

async function runBlockingTransaction(work: (client: Client) => Promise<void>): Promise<void> {
  const blocker = new Client({ connectionString: connectionString!, ssl });
  await blocker.connect();
  try {
    await blocker.query("BEGIN");
    await work(blocker);
    await blocker.query("COMMIT");
  } catch (error) {
    await blocker.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await blocker.end();
  }
}

describeIntegration("PostgreSQL card integration", { concurrent: false }, () => {
  beforeAll(async () => {
    if (!new URL(connectionString!).pathname.endsWith("_test")) {
      throw new Error("Use a disposable database ending in _test");
    }
    pool = new Pool({ connectionString: connectionString!, ssl, max: 1 });
    for (const file of [
      "../../../migrations/0001_cards.sql",
      "../../../migrations/0003_enrichment_analytics.sql",
      "../../../migrations/0004_card_kind.sql",
      "../../../migrations/0005_drop_card_links.sql",
      "../../../migrations/0006_managed_labels.sql",
      "../../../migrations/0007_exploration_analytics.sql",
      "../../../migrations/0009_memory_captures.sql",
    ]) {
      await pool.query(await readFile(new URL(file, import.meta.url), "utf8"));
    }
    await pool.query("TRUNCATE cards, memory_captures CASCADE");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("commits once, exports exact pending Markdown without job state, then streams only the finished card", async () => {
    const capture = {
      id: crypto.randomUUID(),
      body: "    code  \r\n\r\n\tSecond line 👋  ",
      position: { x: 25, y: -70 },
    };
    expect(await Promise.all([saveCapture(capture), saveCapture(capture)])).toEqual([
      "saved",
      "saved",
    ]);
    expect(await saveCapture({ ...capture, body: "Different" })).toBe("changed");
    expect(await listCards()).toEqual([]);
    const lease = (await claimCapture())!;
    expect(await claimCapture()).toBeNull();
    const snapshot = await getBoardSnapshot();
    expect(snapshot.memories).toEqual([]);
    expect(snapshot.pendingMemories).toEqual([
      {
        id: capture.id,
        body: capture.body,
        createdAt: expect.any(Date),
        title: null,
        kind: null,
        tags: null,
        topics: null,
        sourceIds: null,
      },
    ]);

    const controller = new AbortController();
    const stream = streamCardSnapshots(listCards, controller.signal);
    try {
      expect(await nextSnapshot(stream)).toEqual([]);
      expect(await nextSnapshot(stream)).toEqual([]);
      expect(await publishCapture(lease)).toBe(true);
      const capturedAt = snapshot.pendingMemories[0].createdAt.toISOString();
      expect(await nextSnapshot(stream)).toMatchObject([
        {
          ...capture,
          title: "code",
          kind: "memory",
          createdAt: capturedAt,
          updatedAt: capturedAt,
        },
      ]);
    } finally {
      controller.abort();
      await stream.return(undefined);
    }
    expect((await getBoardSnapshot()).pendingMemories).toEqual([]);
    await updateCard(capture.id, { body: "Edited" });
    expect(await saveCapture({ ...capture, position: { x: 999, y: 999 } })).toBe("saved");
    expect(await saveCapture({ ...capture, body: "A changed draft" })).toBe("changed");
    expect(await publishCapture(lease)).toBe(false);
    expect(await claimCapture()).toBeNull();
    expect(await listCards()).toMatchObject([{ body: "Edited" }]);
    await removeCard(capture.id);
    expect(await saveCapture(capture)).toBe("unavailable");
    expect(await claimCapture()).toBeNull();
  });

  it("recovers expired leases, fences stale retries and replies and falls back after a final crash", async () => {
    const capture = {
      id: crypto.randomUUID(),
      body: "Idea body",
      title: "My idea",
      kind: "idea" as const,
      tags: ["Project", "No such label"],
      position: { x: 20, y: 30 },
    };
    await saveCapture(capture);
    const first = (await claimCapture())!;
    await retryCapture(first);
    expect(await claimCapture()).toBeNull();
    await pool.query(
      "UPDATE memory_captures SET next_attempt_at = now(), captured_at = now() - interval '6 minutes' WHERE pending IS NOT NULL",
    );
    expect(await overdueCaptureCount()).toBe(1);
    const second = (await claimCapture())!;
    const expire = () =>
      pool.query("UPDATE memory_captures SET next_attempt_at = now() WHERE pending IS NOT NULL");
    await expire();
    expect(await publishCapture(second)).toBe(false);
    const third = (await claimCapture())!;
    await retryCapture(second);
    expect(await publishCapture(second)).toBe(false);
    expect(await claimCapture()).toBeNull();
    await expire();
    await expect(processNextCapture()).resolves.toBe(true);
    expect(await listCards()).toMatchObject([{ ...capture, tags: ["Project"] }]);
    expect(await publishCapture(third)).toBe(false);
    expect(await overdueCaptureCount()).toBe(0);
    await removeCard(capture.id);
  });

  it("clears stale analytics when an attempt outcome changes", async () => {
    const attempt = {
      id: crypto.randomUUID(),
      provider: "test-provider",
      model: "test-model",
      promptVersion: "v1",
      latencyMs: 125,
      inputCharacterCount: 20,
      existingTagCount: 2,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, providerCost: 0.01 },
      generatedTitleFingerprint: "title-fingerprint",
      generatedTagFingerprints: ["tag-fingerprint"],
      generatedTagCount: 1,
      vocabularyReuseCount: 0,
    };

    const outcome = async () =>
      (
        await pool.query(
          "SELECT status, error_code, generated_title_fingerprint, total_tokens FROM analytics_ai_enrichment_attempts WHERE id = $1",
          [attempt.id],
        )
      ).rows;
    await recordEnrichmentAttemptSucceeded(attempt);
    await recordEnrichmentAttemptFailed({
      ...attempt,
      errorCode: "provider_timeout",
      usage: { promptTokens: null, completionTokens: null, totalTokens: null, providerCost: null },
    });
    expect(await outcome()).toEqual([
      {
        status: "failed",
        error_code: "provider_timeout",
        generated_title_fingerprint: null,
        total_tokens: null,
      },
    ]);
    await recordEnrichmentAttemptSucceeded(attempt);
    expect(await outcome()).toEqual([
      {
        status: "succeeded",
        error_code: null,
        generated_title_fingerprint: "title-fingerprint",
        total_tokens: 15,
      },
    ]);
  });

  it("publishes an idea and its save event once, without recording a review", async () => {
    const runId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO analytics_ai_exploration_runs
      (id, session_id, operation, status, provider, model, selected_card_count, question_character_count)
      VALUES ($1,$2,'reflection','started','test','test',1,0)`,
      [runId, sessionId],
    );
    await saveCapture({
      id,
      body: "An idea",
      title: "Keep me",
      kind: "idea",
      position: { x: 0, y: 0 },
      exploration: { runId, sessionId, ideaIndex: 1, sourceCardCount: 1 },
    });
    vi.mocked(enrichMemory).mockResolvedValueOnce({
      output: { title: "Suggested", kind: "note", tags: ["Project"], topics: ["AI"] },
      latencyMs: 10,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, providerCost: null },
    });
    await processNextCapture();
    await processNextCapture();
    expect(await listCards()).toMatchObject([
      { id, body: "An idea", title: "Keep me", kind: "idea", tags: ["Project"], topics: ["AI"] },
    ]);
    expect(
      (
        await pool.query(
          "SELECT card_id, event FROM analytics_ai_exploration_events WHERE run_id=$1",
          [runId],
        )
      ).rows,
    ).toEqual([{ card_id: id, event: "idea_saved" }]);
    expect(
      (await pool.query("SELECT 1 FROM analytics_ai_enrichment_reviews WHERE card_id=$1", [id]))
        .rows,
    ).toEqual([]);
    await removeCard(id);
  });

  it("retries a provider outage, then publishes one fallback without logging private text", async () => {
    const capture = {
      id: crypto.randomUUID(),
      body: "Private Markdown\nMore text",
      position: { x: 0, y: 0 },
    };
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await saveCapture(capture);
      vi.mocked(enrichMemory).mockRejectedValue(new Error(capture.body));
      for (let attempt = 0; attempt < 2; attempt++) {
        await processNextCapture();
        expect(await listCards()).toEqual([]);
        expect((await getBoardSnapshot()).pendingMemories).toMatchObject([{ body: capture.body }]);
        await pool.query("UPDATE memory_captures SET next_attempt_at = now() WHERE id = $1", [
          capture.id,
        ]);
      }
      await processNextCapture();
      await processNextCapture();
      expect(await listCards()).toMatchObject([
        { ...capture, title: "Private Markdown", kind: "memory" },
      ]);
      expect((await getBoardSnapshot()).pendingMemories).toEqual([]);
      expect(JSON.stringify(log.mock.calls)).not.toContain("Private Markdown");
    } finally {
      log.mockRestore();
      vi.mocked(enrichMemory).mockReset();
      await removeCard(capture.id);
    }
  });

  it("publishes supplied metadata immediately when providers aren't configured", async () => {
    const capture = {
      id: crypto.randomUUID(),
      body: "Original",
      title: "Keep this idea",
      kind: "idea" as const,
      position: { x: 0, y: 0 },
    };
    await saveCapture(capture);
    vi.mocked(enrichMemory).mockRejectedValueOnce(
      new EnrichmentExecutionError("configuration_missing", 0, {
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        providerCost: null,
      }),
    );
    await processNextCapture();
    expect(await listCards()).toMatchObject([capture]);
    await removeCard(capture.id);
  });

  it("preserves conflicting Markdown for repair without retrying or reporting a backlog", async () => {
    const conflict = { id: crypto.randomUUID(), body: "Preserved", position: { x: 0, y: 0 } };
    await saveCapture(conflict);
    await insertCard(input(conflict.id));
    expect(await publishCapture((await claimCapture())!)).toBe(false);
    expect(await claimCapture()).toBeNull();
    expect((await getBoardSnapshot()).pendingMemories).toMatchObject([{ body: "Preserved" }]);
    await pool.query("UPDATE memory_captures SET captured_at = now() - interval '6 minutes'");
    expect(await overdueCaptureCount()).toBe(0);
    expect(await listCards()).toMatchObject([{ id: conflict.id, body: "Body" }]);
    await pool.query("TRUNCATE cards, memory_captures CASCADE");
  });

  it("serializes publication with layout Apply even before the next snapshot arrives", async () => {
    const before = await insertCard(input(crypto.randomUUID()));
    const expected = [{ id: before.id, position: before.position }];
    const proposed = [{ id: before.id, position: { x: 1000, y: 0 } }];
    const capture = { id: crypto.randomUUID(), body: "Incoming", position: proposed[0].position };
    await saveCapture(capture);
    const lease = (await claimCapture())!;
    const [published, applied] = await Promise.all([
      publishCapture(lease),
      updateCardPositions(proposed, expected),
    ]);
    expect(published).toBe(true);
    const cards = await listCards();
    expect(cards[0].position).toEqual(applied ? proposed[0].position : before.position);
    expect(cards[1].position).not.toEqual(cards[0].position);
    expect(await updateCardPositions(proposed, expected)).toBeNull();
    await pool.query("TRUNCATE cards, memory_captures CASCADE");
  });

  it("rechecks label identities and places simultaneous publications without moving existing cards", async () => {
    const { rows: labels } = await pool.query(
      "INSERT INTO memory_labels (name, kind) VALUES ('Old area','tag'), ('Gone','topic') RETURNING id",
    );
    const anchor = await insertCard({
      ...input(crypto.randomUUID()),
      tags: ["Old area"],
      position: { x: 4000, y: -200 },
    });
    const vocabulary = await listLabels();
    const enrichment = {
      vocabulary,
      output: { title: "New", kind: "note" as const, tags: ["Old area"], topics: ["Gone"] },
    };
    const captures = Array.from({ length: 4 }, () => ({
      id: crypto.randomUUID(),
      body: "Text",
      position: { x: 0, y: 0 },
    }));
    await Promise.all(captures.map(saveCapture));
    const leases = await Promise.all(captures.map(() => claimCapture()));
    await pool.query("UPDATE memory_labels SET name = 'Current', kind = 'topic' WHERE id = $1", [
      labels[0].id,
    ]);
    await pool.query("DELETE FROM memory_labels WHERE id = $1", [labels[1].id]);
    await pool.query("INSERT INTO memory_labels (name, kind) VALUES ('Gone','topic')");
    expect(await Promise.all(leases.map((lease) => publishCapture(lease!, enrichment)))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    const cards = await listCards();
    expect(cards.find(({ id }) => id === anchor.id)?.position).toEqual(anchor.position);
    expect(new Set(cards.map(({ position }) => JSON.stringify(position))).size).toBe(5);
    for (const card of cards) {
      expect(card.position.x).toBeGreaterThan(3000);
      expect(card.tags).toEqual([]);
      expect(card.topics).toEqual(["Current"]);
    }
    await pool.query("DELETE FROM memory_labels WHERE name IN ('Current','Gone')");
  });

  it("keeps concurrent MCP auto-placement and capture publication in separate slots", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    const { position, ...draft } = input(crypto.randomUUID());
    await saveCapture({ id: crypto.randomUUID(), body: "From the board", position });
    const capture = (await claimCapture())!;
    await Promise.all([
      publishCapture(capture),
      insertAutoPlacedCard(draft, (cards) => placeMemory(cards, draft, position)),
    ]);
    const cards = await listCards();
    expect(cards).toHaveLength(2);
    expect(cards[0].position).not.toEqual(cards[1].position);
  });

  it("preserves concurrent partial label edits and rejects an over-limit combination", async () => {
    const { id } = await insertCard(input(crypto.randomUUID()));
    await Promise.all([patchCard(id, { tags: ["Project"] }), patchCard(id, { topics: ["AI"] })]);
    const overflow = Array.from({ length: MAX_LABELS }, (_, i) => "Topic " + i);
    await expect(patchCard(id, { topics: overflow })).rejects.toThrow("Too many labels");
    expect((await listCards()).find((card) => card.id === id)).toMatchObject({
      tags: ["Project"],
      topics: ["AI"],
    });
  });

  it("canonicalizes managed labels and cascades rename, retype, and deletion to archived cards", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    const {
      rows: [label],
    } = await pool.query<{ id: string }>(
      `INSERT INTO memory_labels (name, kind, description)
       VALUES ('Integration area', 'tag', 'A test area') RETURNING id`,
    );
    const card = await insertCard({
      ...input(FIRST_ID),
      tags: [],
      topics: [" integration AREA ", "Integration area"],
      archived: true,
    });
    expect(card.tags).toEqual(["Integration area"]);
    expect(card.topics).toEqual([]);
    await pool.query(
      "UPDATE memory_labels SET name = 'Integration topic', kind = 'topic' WHERE id = $1",
      [label.id],
    );
    expect((await listCards())[0]).toMatchObject({
      tags: [],
      topics: ["Integration topic"],
      archived: true,
    });
    await expect(
      updateCard(FIRST_ID, { tags: ["Unknown label"], topics: [] }),
    ).rejects.toMatchObject({ code: "23503" });
    expect((await listCards())[0].topics).toEqual(["Integration topic"]);
    await pool.query("DELETE FROM memory_labels WHERE id = $1", [label.id]);
    expect((await listCards())[0]).toMatchObject({ tags: [], topics: [], archived: true });
  });

  it("persists concurrent edits to different labels on the same card after a deadlock", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    const { rows: labels } = await pool.query<{ id: string; name: string; kind: "tag" | "topic" }>(
      `INSERT INTO memory_labels (name, kind) VALUES
       ('Concurrent first', 'tag'), ('Concurrent second', 'topic') RETURNING *`,
    );
    await insertCard({ ...input(FIRST_ID), tags: [labels[0].name], topics: [labels[1].name] });
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const blocking = runBlockingTransaction(async (blocker) => {
      await blocker.query("SELECT id FROM cards WHERE id = $1 FOR UPDATE", [FIRST_ID]);
      locked.resolve();
      await release.promise;
    });
    await locked.promise;
    const edits = Promise.allSettled(
      labels.map((label) =>
        updateLabel(label.id, {
          name: `${label.name} renamed`,
          kind: label.kind,
          description: "Renamed concurrently",
        }),
      ),
    );
    try {
      // Both edits hold their label row and wait for the same card before we release it.
      await expect
        .poll(async () => {
          const {
            rows: [row],
          } = await pool.query<{ count: number }>(
            `SELECT count(*)::integer AS count FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND query LIKE '%UPDATE memory_labels SET name%'`,
          );
          return row.count;
        })
        .toBe(2);
    } finally {
      release.resolve();
      await blocking;
    }
    expect(await edits).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);
    expect((await listCards())[0]).toMatchObject({
      tags: ["Concurrent first renamed"],
      topics: ["Concurrent second renamed"],
    });
    for (const { id } of labels) {
      await pool.query("DELETE FROM memory_labels WHERE id = $1", [id]);
    }
  }, 10_000);

  it("exports one board state when a label rename commits between its reads", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    const {
      rows: [label],
    } = await pool.query<{ id: string }>(
      `INSERT INTO memory_labels (name, kind)
       VALUES ('Snapshot before', 'tag') RETURNING id`,
    );
    await insertCard({ ...input(FIRST_ID), tags: ["Snapshot before"] });
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const blocking = runBlockingTransaction(async (blocker) => {
      await blocker.query("LOCK TABLE memory_labels IN ACCESS EXCLUSIVE MODE");
      locked.resolve();
      await release.promise;
      await blocker.query("UPDATE memory_labels SET name = 'Snapshot after' WHERE id = $1", [
        label.id,
      ]);
    });
    await locked.promise;
    const exporting = getBoardSnapshot();
    try {
      await expect
        .poll(async () => {
          const {
            rows: [row],
          } = await pool.query<{ count: number }>(
            `SELECT count(*)::integer AS count FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
             AND query LIKE '%FROM memory_labels label%'`,
          );
          return row.count;
        })
        .toBe(1);
    } finally {
      release.resolve();
      await blocking;
    }
    const { memories, vocabulary } = await exporting;
    expect(memories[0].tags).toEqual(["Snapshot before"]);
    expect(vocabulary.find(({ id }) => id === label.id)?.name).toBe("Snapshot before");
    expect((await listCards())[0].tags).toEqual(["Snapshot after"]);
    await pool.query("DELETE FROM memory_labels WHERE id = $1", [label.id]);
  });

  it("updates a position batch atomically without changing content timestamps", async () => {
    await insertCard(input(FIRST_ID));
    await insertCard(input(SECOND_ID));
    const contentTimestamp = new Date("2020-01-02T03:04:05.000Z");
    await pool.query("UPDATE cards SET updated_at = $1", [contentTimestamp]);

    const updated = await updateCardPositions([
      { id: FIRST_ID, position: { x: 10, y: 20 } },
      { id: SECOND_ID, position: { x: 30, y: 40 } },
    ]);
    expect(updated?.map(({ position }) => position)).toEqual([
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
    expect(updated?.map(({ updatedAt }) => updatedAt)).toEqual([
      contentTimestamp.toISOString(),
      contentTimestamp.toISOString(),
    ]);

    await expect(
      updateCardPositions([
        { id: FIRST_ID, position: { x: 99, y: 99 } },
        { id: MISSING_ID, position: { x: 99, y: 99 } },
      ]),
    ).resolves.toBeNull();
    expect((await listCards()).find(({ id }) => id === FIRST_ID)).toMatchObject({
      position: { x: 10, y: 20 },
      updatedAt: contentTimestamp.toISOString(),
    });
  });

  it("changes the update date only for content edits", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    await insertCard(input(FIRST_ID));
    const contentTimestamp = new Date("2020-01-02T03:04:05.000Z");
    await pool.query("UPDATE cards SET updated_at = $1", [contentTimestamp]);

    const archived = await updateCard(FIRST_ID, { archived: true });
    expect(archived?.updatedAt).toBe(contentTimestamp.toISOString());

    const moved = await updateCard(FIRST_ID, { position: { x: 10, y: 20 } });
    expect(moved?.updatedAt).toBe(contentTimestamp.toISOString());

    const edited = await updateCard(FIRST_ID, { title: "Updated" });
    expect(new Date(edited!.updatedAt).getTime()).toBeGreaterThan(contentTimestamp.getTime());
  });

  it("persists and changes card types", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    expect((await insertCard(input(FIRST_ID))).kind).toBe("idea");
    expect((await updateCard(FIRST_ID, { kind: "note" }))?.kind).toBe("note");
    expect((await listCards())[0].kind).toBe("note");
    await expect(
      pool.query("UPDATE cards SET kind = 'task' WHERE id = $1", [FIRST_ID]),
    ).rejects.toThrow();
  });

  it("derives links from Markdown without a stored links column", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    const card = { ...input(FIRST_ID), body: "Read [this](https://example.com)." };
    expect((await insertCard(card)).links).toEqual(["https://example.com"]);
    expect(
      (await pool.query("SELECT * FROM cards WHERE id = $1", [FIRST_ID])).rows[0],
    ).not.toHaveProperty("links");
    expect((await listCards())[0].links).toEqual(["https://example.com"]);
    expect((await updateCard(FIRST_ID, { body: "No links" }))?.links).toEqual([]);
  });

  it("streams authoritative snapshots and releases its listener", async () => {
    await pool.query("TRUNCATE cards CASCADE");
    const controller = new AbortController();
    const snapshots = streamCardSnapshots(listCards, controller.signal);

    expect(await nextSnapshot(snapshots)).toEqual([]);
    const subscribed = nextSnapshot(snapshots);
    await waitForListenerCount(1);
    expect(await subscribed).toEqual([]);

    await insertCard(input(FIRST_ID));
    expect(await nextSnapshot(snapshots)).toMatchObject([{ id: FIRST_ID, title: "Card 1" }]);

    await updateCard(FIRST_ID, { title: "Updated", archived: true });
    expect(await nextSnapshot(snapshots)).toMatchObject([
      { id: FIRST_ID, title: "Updated", archived: true },
    ]);

    await removeCard(FIRST_ID);
    expect(await nextSnapshot(snapshots)).toEqual([]);

    const waiting = snapshots.next();
    controller.abort();
    await expect(waiting).resolves.toEqual({ value: undefined, done: true });
    await waitForListenerCount(0);
  });
});

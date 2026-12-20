import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "./db/migrate";
import { sortAndFilterCards, type Card, type CardInput } from "../card";
import {
  createLabel,
  deleteLabel,
  findCard,
  insertCard,
  insertAutoPlacedCard,
  patchCard,
  recordEnrichmentAttemptFailed,
  recordEnrichmentAttemptSucceeded,
  listCards,
  listLabels,
  mergeLabels,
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

const folder = mkdtempSync(join(tmpdir(), "memories-test-"));
const path = join(folder, "test.sqlite");
let board = openDatabase(path, true);
vi.mock("./db/client", () => ({ getDb: () => board.db }));
vi.mock("$app/env/private", () => ({
  BETTER_AUTH_URL: "http://localhost:5173",
  ANALYTICS_FINGERPRINT_KEY: "test-key",
  OPENCODE_API_KEY: "mock",
  TYPESAFE_API_KEY: "mock",
}));
const FIRST_ID = "00000000-0000-4000-8000-000000000001";
const SECOND_ID = "00000000-0000-4000-8000-000000000002";
const MISSING_ID = "00000000-0000-4000-8000-000000000099";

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

describe("SQLite card integration", () => {
  beforeEach(() => {
    board.db.$client.exec("DELETE FROM cards; DELETE FROM memory_captures");
  });
  afterAll(() => {
    board.close();
    rmSync(folder, { recursive: true });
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
    board.close();
    board = openDatabase(path);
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
        sourceIds: null,
      },
    ]);

    const controller = new AbortController();
    const stream = streamCardSnapshots(listCards, controller.signal);
    try {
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
      position: { x: 20, y: 30 },
    };
    await saveCapture(capture);
    const first = (await claimCapture())!;
    await retryCapture(first);
    expect(await claimCapture()).toBeNull();
    board.db.$client.exec(
      "UPDATE memory_captures SET next_attempt_at=0,captured_at=0 WHERE pending IS NOT NULL",
    );
    expect(await overdueCaptureCount()).toBe(1);
    const second = (await claimCapture())!;
    board.close();
    board = openDatabase(path);
    expect(await claimCapture()).toBeNull();
    const expire = () =>
      board.db.$client.exec(
        "UPDATE memory_captures SET next_attempt_at=0 WHERE pending IS NOT NULL",
      );
    expire();
    expect(await publishCapture(second)).toBe(false);
    const third = (await claimCapture())!;
    await retryCapture(second);
    expect(await publishCapture(second)).toBe(false);
    expect(await claimCapture()).toBeNull();
    expire();
    await expect(processNextCapture()).resolves.toBe(true);
    expect(await listCards()).toMatchObject([{ ...capture, tags: [], topics: [] }]);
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

    const outcome = () =>
      board.db.$client
        .prepare(
          "SELECT status, error_code, generated_title_fingerprint, total_tokens FROM analytics_ai_enrichment_attempts WHERE id = ?",
        )
        .all(attempt.id);
    await recordEnrichmentAttemptSucceeded(attempt);
    await recordEnrichmentAttemptFailed({
      ...attempt,
      errorCode: "provider_timeout",
      usage: { promptTokens: null, completionTokens: null, totalTokens: null, providerCost: null },
    });
    expect(outcome()).toEqual([
      {
        status: "failed",
        error_code: "provider_timeout",
        generated_title_fingerprint: null,
        total_tokens: null,
      },
    ]);
    await recordEnrichmentAttemptSucceeded(attempt);
    expect(outcome()).toEqual([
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
    board.db.$client
      .prepare(`INSERT INTO analytics_ai_exploration_runs
      (id, session_id, operation, status, provider, model, selected_card_count, question_character_count,prompt_version,created_at)
      VALUES (?,?,'reflection','started','test','test',1,0,'v1',0)`)
      .run(runId, sessionId);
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
      board.db.$client
        .prepare("SELECT card_id,event FROM analytics_ai_exploration_events WHERE run_id=?")
        .all(runId),
    ).toEqual([{ card_id: id, event: "idea_saved" }]);
    expect(
      board.db.$client
        .prepare("SELECT 1 FROM analytics_ai_enrichment_reviews WHERE card_id=?")
        .all(id),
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
        board.db.$client
          .prepare("UPDATE memory_captures SET next_attempt_at=0 WHERE id=?")
          .run(capture.id);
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
    board.db.$client.exec("UPDATE memory_captures SET captured_at=0");
    expect(await overdueCaptureCount()).toBe(0);
    expect(await listCards()).toMatchObject([{ id: conflict.id, body: "Body" }]);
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
    expect(cards.find((card) => card.id === before.id)?.position).toEqual(
      applied ? proposed[0].position : before.position,
    );
    expect(cards[1].position).not.toEqual(cards[0].position);
    expect(await updateCardPositions(proposed, expected)).toBeNull();
  });

  it("rechecks label identities and places simultaneous publications without moving existing cards", async () => {
    const old = await createLabel({ name: "Old area", kind: "tag", description: "" });
    const gone = await createLabel({ name: "Gone", kind: "topic", description: "" });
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
    const fallback = { x: 0, y: 0 };
    const captures = Array.from({ length: 4 }, () => ({
      id: crypto.randomUUID(),
      body: "Text",
      position: fallback,
    }));
    await Promise.all(captures.map(saveCapture));
    const leases = await Promise.all(captures.map(() => claimCapture()));
    await updateLabel(old.id, { name: "Current", kind: "topic", description: "" });
    await deleteLabel(gone.id);
    await createLabel({ name: "Gone", kind: "topic", description: "" });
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
      // Ties can make a newly published card the anchor for the next one.
      const distanceTo = ({ x, y }: Card["position"]) =>
        Math.hypot(card.position.x - x, card.position.y - y);
      expect(distanceTo(anchor.position)).toBeLessThan(distanceTo(fallback));
      expect(card.tags).toEqual([]);
      expect(card.topics).toEqual(["Current"]);
    }
  });

  it("keeps concurrent MCP auto-placement and capture publication in separate slots", async () => {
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
    const label = await createLabel({
      name: "Integration area",
      kind: "tag",
      description: "A test area",
    });
    const card = await insertCard({
      ...input(FIRST_ID),
      tags: [],
      topics: [" integration AREA ", "Integration area"],
      archived: true,
    });
    expect(card.tags).toEqual(["Integration area"]);
    expect(card.topics).toEqual([]);
    await updateLabel(label.id, { name: "Integration topic", kind: "topic", description: "" });
    expect((await listCards())[0]).toMatchObject({
      tags: [],
      topics: ["Integration topic"],
      archived: true,
    });
    await expect(
      updateCard(FIRST_ID, { tags: ["Unknown label"], topics: [] }),
    ).rejects.toMatchObject({ code: "unknown_label" });
    expect((await listCards())[0].topics).toEqual(["Integration topic"]);
    await deleteLabel(label.id);
    expect((await listCards())[0]).toMatchObject({ tags: [], topics: [], archived: true });
  });

  it("preserves order, Unicode uniqueness and content timestamps across label edits", async () => {
    await createLabel({ name: "Straße", kind: "topic", description: "" });
    await expect(
      createLabel({ name: "STRAẞE", kind: "tag", description: "" }),
    ).rejects.toMatchObject({ code: "duplicate_label" });
    const label = await createLabel({ name: "École", kind: "topic", description: "" });
    await expect(
      createLabel({ name: "e\u0301COLE", kind: "tag", description: "" }),
    ).rejects.toMatchObject({ code: "duplicate_label" });
    await insertCard({ ...input(FIRST_ID), topics: ["Vue", "école", "CSS", "ÉCOLE"] });
    board.db.$client.exec("UPDATE cards SET updated_at=0");
    await updateLabel(label.id, { name: "École", kind: "topic", description: "French" });
    expect(await findCard(FIRST_ID)).toMatchObject({
      topics: ["Vue", "École", "CSS"],
      updatedAt: "1970-01-01T00:00:00.000Z",
    });
    const snapshot = getBoardSnapshot();
    await updateLabel(label.id, { name: "School", kind: "topic", description: "" });
    expect((await snapshot).memories[0].topics).toContain("École");
    expect((await snapshot).vocabulary.find((l) => l.id === label.id)).toMatchObject({
      name: "École",
      usageCount: 1,
    });
    expect(await findCard(FIRST_ID)).toMatchObject({
      topics: ["Vue", "School", "CSS"],
      updatedAt: expect.not.stringContaining("1970"),
    });
    board.db.$client.exec("UPDATE cards SET updated_at=0");
    await deleteLabel(label.id);
    expect(await findCard(FIRST_ID)).toMatchObject({
      topics: ["Vue", "CSS"],
      updatedAt: expect.not.stringContaining("1970"),
    });
    expect(await findCard(MISSING_ID)).toBeNull();
  });

  it("updates a position batch atomically without changing content timestamps", async () => {
    await insertCard(input(FIRST_ID));
    await insertCard(input(SECOND_ID));
    const contentTimestamp = new Date("2020-01-02T03:04:05.000Z");
    board.db.$client.prepare("UPDATE cards SET updated_at = ?").run(contentTimestamp.getTime());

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
    await insertCard(input(FIRST_ID));
    const contentTimestamp = new Date("2020-01-02T03:04:05.000Z");
    board.db.$client.prepare("UPDATE cards SET updated_at = ?").run(contentTimestamp.getTime());

    const archived = await updateCard(FIRST_ID, { archived: true });
    expect(archived?.updatedAt).toBe(contentTimestamp.toISOString());

    const moved = await updateCard(FIRST_ID, { position: { x: 10, y: 20 } });
    expect(moved?.updatedAt).toBe(contentTimestamp.toISOString());

    const edited = await updateCard(FIRST_ID, { title: "Updated" });
    expect(new Date(edited!.updatedAt).getTime()).toBeGreaterThan(contentTimestamp.getTime());
  });

  it("persists and changes card types", async () => {
    expect((await insertCard(input(FIRST_ID))).kind).toBe("idea");
    expect((await updateCard(FIRST_ID, { kind: "note" }))?.kind).toBe("note");
    expect((await listCards())[0].kind).toBe("note");
    expect(() => board.db.$client.exec("UPDATE cards SET kind = 'task'")).toThrow();
  });

  it("derives links from Markdown without a stored links column", async () => {
    const card = { ...input(FIRST_ID), body: "Read [this](https://example.com)." };
    expect((await insertCard(card)).links).toEqual(["https://example.com"]);
    expect(
      board.db.$client.prepare("SELECT * FROM cards WHERE id=?").get(FIRST_ID),
    ).not.toHaveProperty("links");
    expect((await listCards())[0].links).toEqual(["https://example.com"]);
    expect((await updateCard(FIRST_ID, { body: "No links" }))?.links).toEqual([]);
  });

  it("streams the merged vocabulary and cards, preserving searchable text and label order", async () => {
    const vue = await createLabel({ kind: "topic", name: "Vue tips", description: "" });
    const react = await createLabel({ kind: "topic", name: "React tips", description: "" });
    const target = { name: "UI Frameworks", description: "Building interfaces" };
    await insertCard({
      ...input(FIRST_ID),
      body: "Vue and React",
      topics: ["CSS", vue.name, "Vue", react.name],
    });
    await insertCard({ ...input(SECOND_ID), archived: true, topics: [react.name] });
    board.db.$client.exec("UPDATE cards SET updated_at=0");

    const controller = new AbortController();
    const cardStream = streamCardSnapshots(listCards, controller.signal);
    const catalog = streamCardSnapshots(listLabels, controller.signal);
    try {
      await cardStream.next();
      await catalog.next();
      await mergeLabels({ kind: "topic", sourceIds: [react.id, vue.id], target });
      const cards = await nextSnapshot(cardStream);
      expect(cards).toMatchObject([
        {
          body: "Vue and React",
          topics: ["CSS", target.name, "Vue"],
          updatedAt: expect.not.stringContaining("1970"),
        },
        { archived: true, topics: [target.name], updatedAt: expect.not.stringContaining("1970") },
      ]);
      expect(
        sortAndFilterCards(cards, { sort: "title-asc", kinds: [], tags: [target.name] }, "React"),
      ).toEqual([cards[0]]);
      const { value: labels } = await catalog.next();
      expect(labels).toContainEqual({
        ...target,
        id: expect.any(String),
        kind: "topic",
        usageCount: 2,
      });
      expect(labels).not.toContainEqual(expect.objectContaining({ id: vue.id }));
      expect(labels).not.toContainEqual(expect.objectContaining({ id: react.id }));
    } finally {
      controller.abort();
      await cardStream.return(undefined);
      await catalog.return(undefined);
    }
  });

  it("keeps an existing target once and removes unused sources without editing unrelated cards", async () => {
    const source = await createLabel({ kind: "tag", name: "Library", description: "" });
    const unused = await createLabel({ kind: "tag", name: "Unused", description: "" });
    const target = await createLabel({ kind: "tag", name: "Software", description: "Keep me" });
    await insertCard({ ...input(FIRST_ID), tags: [source.name, "Job", target.name] });
    const other = await insertCard({ ...input(SECOND_ID), tags: [target.name] });
    await mergeLabels({
      kind: "tag",
      sourceIds: [source.id, unused.id],
      target: { id: target.id },
    });
    expect((await findCard(FIRST_ID))?.tags).toEqual(["Job", target.name]);
    expect(await findCard(SECOND_ID)).toEqual(other);
    const labels = await listLabels();
    expect(labels).toContainEqual({ ...target, usageCount: 2 });
    expect(labels).not.toContainEqual(unused);
  });

  it("rejects stale, repeated, mixed-kind and duplicate-name merges without changing the board", async () => {
    const tag = await createLabel({ kind: "tag", name: "Area", description: "" });
    const topic = await createLabel({ kind: "topic", name: "Subject", description: "" });
    await insertCard({ ...input(FIRST_ID), tags: [tag.name], topics: [topic.name] });
    const before = await getBoardSnapshot();
    const merge = {
      kind: "tag" as const,
      sourceIds: [tag.id],
      target: { name: "New area", description: "" },
    };
    for (const id of [MISSING_ID, tag.id, topic.id]) {
      expect(await mergeLabels({ ...merge, sourceIds: [tag.id, id] })).toBe(false);
      expect(await mergeLabels({ ...merge, target: { id } })).toBe(false);
    }
    await expect(
      mergeLabels({ ...merge, target: { name: "SUBJECT", description: "" } }),
    ).rejects.toMatchObject({ code: "duplicate_label" });
    expect(await getBoardSnapshot()).toEqual(before);
  });

  it("rolls back the new target and all card changes if source deletion fails", async () => {
    const source = await createLabel({ kind: "topic", name: "Keep", description: "" });
    await insertCard({ ...input(FIRST_ID), topics: [source.name] });
    const before = await getBoardSnapshot();
    board.db.$client.exec(`
      CREATE TEMP TRIGGER prevent_deletion BEFORE DELETE ON memory_labels
      BEGIN SELECT RAISE(ABORT, 'Deletion failed'); END;
    `);
    try {
      await expect(
        mergeLabels({
          kind: "topic",
          sourceIds: [source.id],
          target: { name: "Replacement", description: "" },
        }),
      ).rejects.toThrow();
      expect(await getBoardSnapshot()).toEqual(before);
    } finally {
      board.db.$client.exec("DROP TRIGGER prevent_deletion");
    }
  });

  it("streams committed MCP writes and label changes to both queries, but not rolled-back edits", async () => {
    const controller = new AbortController();
    const cardStream = streamCardSnapshots(listCards, controller.signal);
    const catalog = streamCardSnapshots(listLabels, controller.signal);
    try {
      await cardStream.next();
      await catalog.next();
      const label = await createLabel({ name: "First", kind: "tag", description: "" });
      expect((await catalog.next()).value).toContainEqual({ ...label, usageCount: 0 });
      await nextSnapshot(cardStream);
      const { position, ...draft } = input(FIRST_ID);
      await insertAutoPlacedCard({ ...draft, tags: ["First"] }, () => position);
      expect(await nextSnapshot(cardStream)).toMatchObject([{ tags: ["First"] }]);
      expect((await catalog.next()).value).toContainEqual({ ...label, usageCount: 1 });
      const next = nextSnapshot(cardStream);
      await expect(
        patchCard(FIRST_ID, { body: "Never saved", topics: ["Missing"] }),
      ).rejects.toMatchObject({ code: "unknown_label" });
      await updateLabel(label.id, { name: "Second", kind: "topic", description: "" });
      expect(await next).toMatchObject([{ body: "Body", tags: [], topics: ["Second"] }]);
      await deleteLabel(label.id);
      expect(await nextSnapshot(cardStream)).toMatchObject([{ topics: [] }]);
    } finally {
      controller.abort();
      await cardStream.return(undefined);
      await catalog.return(undefined);
    }
  });

  it("streams authoritative snapshots and releases its listener", async () => {
    const controller = new AbortController();
    const snapshots = streamCardSnapshots(listCards, controller.signal);

    expect(await nextSnapshot(snapshots)).toEqual([]);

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
  });
});

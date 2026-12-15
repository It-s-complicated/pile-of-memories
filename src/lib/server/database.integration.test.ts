import { readFile } from "node:fs/promises";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Card, CardInput } from "../card";
import {
  insertCard,
  listCards,
  removeCard,
  updateCard,
  updateCardPositions,
  updateLabel,
  getBoardSnapshot,
} from "./database";
import { streamCardSnapshots } from "./card-changes";
import { withDeadline } from "./deadline";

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
    pool = new Pool({ connectionString: connectionString!, ssl, max: 1 });
    for (const file of [
      "../../../migrations/0001_cards.sql",
      "../../../migrations/0004_card_kind.sql",
      "../../../migrations/0005_drop_card_links.sql",
      "../../../migrations/0006_managed_labels.sql",
    ]) {
      await pool.query(await readFile(new URL(file, import.meta.url), "utf8"));
    }
    await pool.query("TRUNCATE cards CASCADE");
  });

  afterAll(async () => {
    await pool?.end();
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

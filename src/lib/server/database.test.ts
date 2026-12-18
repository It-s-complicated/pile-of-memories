import { expect, it, vi } from "vite-plus/test";

const { poolQuery, poolConnect, poolOn } = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  poolConnect: vi.fn(),
  poolOn: vi.fn(),
}));
vi.mock("pg", () => ({
  Pool: class {
    query = poolQuery;
    connect = poolConnect;
    on = poolOn;
  },
}));
vi.mock("$app/env/private", () => ({ DATABASE_CONNECTION_STRING: "test", DATABASE_SSL: "true" }));

import {
  CardValidationError,
  findCard,
  insertAutoPlacedCard,
  insertCard,
  listCards,
  getBoardSnapshot,
  patchCard,
  updateLabel,
  deleteLabel,
  recordEnrichmentAttemptFailed,
  recordEnrichmentAttemptSucceeded,
  updateCard,
} from "./database";
import { MAX_LABELS } from "../labels";

function createMockClient() {
  const query = vi.fn();
  const release = vi.fn();
  return { query, release };
}

it("reads export cards and vocabulary on the same repeatable-read connection", async () => {
  poolQuery.mockReset();
  poolConnect.mockReset();
  const label = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Project",
    kind: "tag",
    description: "A concrete undertaking.",
    usageCount: 0,
  };
  const client = createMockClient();
  client.query
    .mockResolvedValueOnce({ rows: [] }) // BEGIN
    .mockResolvedValueOnce({ rows: [] }) // cards
    .mockResolvedValueOnce({ rows: [label] }) // memory_labels
    .mockResolvedValueOnce({ rows: [] }) // pending memories
    .mockResolvedValueOnce({ rows: [] }); // COMMIT
  poolConnect.mockResolvedValueOnce(client);

  await expect(getBoardSnapshot()).resolves.toEqual({
    memories: [],
    vocabulary: [label],
    pendingMemories: [],
  });
  expect(client.query.mock.calls.map(([text]) => text)).toEqual([
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    expect.stringContaining("FROM cards"),
    expect.stringContaining("FROM memory_labels"),
    expect.stringContaining("FROM memory_captures"),
    "COMMIT",
  ]);
  expect(client.release).toHaveBeenCalledOnce();
  expect(poolQuery).not.toHaveBeenCalled();
});

it("retries the whole label edit after a deadlock before reading its saved result", async () => {
  poolQuery.mockReset();
  const label = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Renamed",
    kind: "topic" as const,
    description: "Updated definition",
    usageCount: 1,
  };
  poolQuery
    .mockRejectedValueOnce({ code: "40P01" })
    .mockResolvedValueOnce({ rows: [], rowCount: 1 })
    .mockResolvedValueOnce({ rows: [label] });

  await expect(updateLabel(label.id, label)).resolves.toEqual(label);
  expect(poolQuery).toHaveBeenCalledTimes(3);
  expect(poolQuery.mock.calls[0]).toEqual(poolQuery.mock.calls[1]);
  expect(poolQuery.mock.calls[2][0]).toContain("FROM memory_labels");
});

it("retries a deadlocked label deletion", async () => {
  poolQuery.mockReset();
  poolQuery
    .mockRejectedValueOnce({ code: "40P01" })
    .mockResolvedValueOnce({ rows: [], rowCount: 1 });
  await expect(deleteLabel("00000000-0000-4000-8000-000000000001")).resolves.toBe(true);
  expect(poolQuery).toHaveBeenCalledTimes(2);
  expect(poolQuery.mock.calls[0]).toEqual(poolQuery.mock.calls[1]);
});

it.each([
  [{ code: "40P01" }, 3],
  [{ code: "23505" }, 1],
  [{ code: "23503" }, 1],
  [new Error("Connection lost"), 1],
])("bounds retries and preserves database failures (%j)", async (error, attempts) => {
  poolQuery.mockReset();
  poolQuery.mockRejectedValue(error);
  await expect(deleteLabel("00000000-0000-4000-8000-000000000001")).rejects.toBe(error);
  expect(poolQuery).toHaveBeenCalledTimes(attempts);
});

it("writes only card content and derives links from returned Markdown", async () => {
  poolQuery.mockReset();
  const input = {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "memory" as const,
    title: "Reference",
    body: "Read [this](https://example.com).",
    position: { x: 0, y: 0 },
    tags: [],
    topics: [],
    archived: false,
  };
  const { position, ...content } = input;
  const row = {
    ...content,
    x: position.x,
    y: position.y,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
  };
  poolQuery.mockResolvedValue({ rows: [row] });

  const client = createMockClient();
  client.query.mockResolvedValue({ rows: [row] });
  poolConnect.mockResolvedValueOnce(client);
  expect((await insertCard(input)).links).toEqual(["https://example.com"]);
  expect(client.query.mock.calls[2][0]).not.toMatch(/\blinks\b/);
  expect((await listCards())[0].links).toEqual(["https://example.com"]);

  row.body = "No links";
  client.query.mockClear();
  poolConnect.mockResolvedValueOnce(client);
  expect((await updateCard(input.id, { body: row.body }))?.links).toEqual([]);
  expect(client.query.mock.calls[2][0]).toBe(
    "UPDATE cards SET updated_at = $1, body = $2 WHERE id = $3 RETURNING *",
  );
  expect(client.query.mock.calls[2][1]).toEqual([expect.any(Date), row.body, input.id]);
  expect((await listCards())[0].links).toEqual([]);
});

it("replaces completed attempt fields when switching between success and failure", async () => {
  poolQuery.mockReset();
  poolQuery.mockResolvedValue({ rows: [] });
  const attempt = {
    id: "00000000-0000-4000-8000-000000000001",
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
  const succeededParams = [
    attempt.id,
    "succeeded",
    attempt.provider,
    attempt.model,
    attempt.promptVersion,
    "generated",
    null,
    null,
    null,
    attempt.latencyMs,
    attempt.inputCharacterCount,
    attempt.existingTagCount,
    attempt.generatedTitleFingerprint,
    attempt.generatedTagFingerprints,
    1,
    0,
    10,
    5,
    15,
    0.01,
  ];
  function expectWrite(expectedParams: unknown[]): void {
    expect(poolQuery).toHaveBeenCalledOnce();
    const [text, params] = poolQuery.mock.calls[0];
    expect(text).toMatch(/ON CONFLICT \(id\) DO UPDATE SET/);
    expect(text).toContain("now()");
    expect(params).toEqual(expectedParams);
    poolQuery.mockClear();
  }

  await recordEnrichmentAttemptSucceeded(attempt);
  expectWrite(succeededParams);

  await recordEnrichmentAttemptFailed({
    ...attempt,
    errorCode: "provider_timeout",
    usage: { promptTokens: null, completionTokens: null, totalTokens: null, providerCost: null },
  });
  expectWrite([
    attempt.id,
    "failed",
    attempt.provider,
    attempt.model,
    attempt.promptVersion,
    "generated",
    null,
    null,
    "provider_timeout",
    attempt.latencyMs,
    attempt.inputCharacterCount,
    attempt.existingTagCount,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ]);

  await recordEnrichmentAttemptSucceeded(attempt);
  expectWrite(succeededParams);
});

it("finds a single card by id", async () => {
  poolQuery.mockReset();
  const id = "00000000-0000-4000-8000-000000000001";
  const row = {
    id,
    kind: "memory" as const,
    title: "Single lookup",
    body: "Body",
    x: 10,
    y: 20,
    tags: ["Project"],
    topics: ["AI"],
    archived: false,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
  };
  poolQuery.mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rows: [] });

  await expect(findCard(id)).resolves.toMatchObject({
    id,
    title: "Single lookup",
    position: { x: 10, y: 20 },
  });
  expect(poolQuery.mock.calls[0]).toEqual(["SELECT * FROM cards WHERE id = $1", [id]]);
  await expect(findCard(id)).resolves.toBeNull();
});

it("locks the card row inside a transaction for partial label patches and validates MAX_LABELS", async () => {
  poolQuery.mockReset();
  poolConnect.mockReset();
  const id = "00000000-0000-4000-8000-000000000001";
  const existingRow = {
    id,
    kind: "memory" as const,
    title: "Existing",
    body: "",
    x: 0,
    y: 0,
    tags: ["Project"],
    topics: ["Hosting"],
    archived: false,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
  };
  const updatedRow = { ...existingRow, topics: ["AI"] };

  const client = createMockClient();
  client.query
    .mockResolvedValueOnce({ rows: [] }) // BEGIN
    .mockResolvedValueOnce({ rows: [] }) // placement lock
    .mockResolvedValueOnce({ rows: [existingRow] }) // SELECT ... FOR UPDATE
    .mockResolvedValueOnce({ rows: [updatedRow] }) // UPDATE
    .mockResolvedValueOnce({ rows: [] }); // COMMIT
  poolConnect.mockResolvedValueOnce(client);

  const updated = await patchCard(id, { topics: ["AI"] });
  expect(updated).toMatchObject({ id, tags: ["Project"], topics: ["AI"] });
  expect(client.query.mock.calls[0]).toEqual(["BEGIN"]);
  expect(client.query.mock.calls[1][0]).toContain("pg_advisory_xact_lock");
  expect(client.query.mock.calls[2]).toEqual([
    "SELECT * FROM cards WHERE id = $1 FOR UPDATE",
    [id],
  ]);
  expect(client.query.mock.calls[3]).toEqual([
    "UPDATE cards SET updated_at = $1, tags = $2, topics = $3 WHERE id = $4 RETURNING *",
    [expect.any(Date), ["Project"], ["AI"], id],
  ]);
  expect(client.query.mock.calls[4]).toEqual(["COMMIT"]);
  expect(client.release).toHaveBeenCalledOnce();

  // Rejects when merged tags + topics exceed MAX_LABELS without executing UPDATE.
  const overflowingRow = {
    ...existingRow,
    tags: Array.from({ length: MAX_LABELS }, (_, index) => `tag-${index}`),
  };
  const overflowClient = createMockClient();
  overflowClient.query
    .mockResolvedValueOnce({ rows: [] }) // BEGIN
    .mockResolvedValueOnce({ rows: [] }) // placement lock
    .mockResolvedValueOnce({ rows: [overflowingRow] }) // SELECT ... FOR UPDATE
    .mockResolvedValueOnce({ rows: [] }); // ROLLBACK
  poolConnect.mockResolvedValueOnce(overflowClient);

  await expect(patchCard(id, { topics: ["one-too-many"] })).rejects.toBeInstanceOf(
    CardValidationError,
  );
  expect(overflowClient.query.mock.calls.map(([text]) => text)).toEqual([
    "BEGIN",
    expect.stringContaining("pg_advisory_xact_lock"),
    "SELECT * FROM cards WHERE id = $1 FOR UPDATE",
    "ROLLBACK",
  ]);
  expect(overflowClient.release).toHaveBeenCalledOnce();
});

it("serializes auto-placed card inserts behind a transaction advisory lock", async () => {
  poolQuery.mockReset();
  poolConnect.mockReset();
  const existingRow = {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "memory" as const,
    title: "Existing",
    body: "",
    x: 0,
    y: 0,
    tags: ["Project"],
    topics: [],
    archived: false,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    updated_at: new Date("2026-01-01T00:00:00.000Z"),
  };
  const createdRow = {
    ...existingRow,
    id: "00000000-0000-4000-8000-000000000002",
    title: "Auto placed",
    x: 320,
    y: 40,
  };

  const client = createMockClient();
  client.query
    .mockResolvedValueOnce({ rows: [] }) // BEGIN
    .mockResolvedValueOnce({ rows: [] }) // advisory lock
    .mockResolvedValueOnce({ rows: [existingRow] }) // listCards
    .mockResolvedValueOnce({ rows: [createdRow] }) // INSERT
    .mockResolvedValueOnce({ rows: [] }); // COMMIT
  poolConnect.mockResolvedValueOnce(client);

  const computePosition = vi.fn(() => ({ x: 320, y: 40 }));
  const created = await insertAutoPlacedCard(
    {
      id: createdRow.id,
      kind: "memory",
      title: "Auto placed",
      body: "",
      tags: ["Project"],
      topics: [],
      archived: false,
    },
    computePosition,
  );

  expect(created).toMatchObject({ id: createdRow.id, position: { x: 320, y: 40 } });
  expect(computePosition).toHaveBeenCalledWith([
    expect.objectContaining({ id: existingRow.id, position: { x: 0, y: 0 } }),
  ]);
  expect(client.query.mock.calls.map(([text]) => text)).toEqual([
    "BEGIN",
    expect.stringContaining("pg_advisory_xact_lock"),
    expect.stringContaining("FROM cards"),
    expect.stringContaining("INSERT INTO cards"),
    "COMMIT",
  ]);
  expect(client.release).toHaveBeenCalledOnce();
});

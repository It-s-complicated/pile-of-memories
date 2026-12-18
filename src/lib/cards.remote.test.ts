import { beforeEach, expect, it, vi } from "vite-plus/test";

const database = vi.hoisted(() => ({
  saveCapture: vi.fn(),
  updateCard: vi.fn(),
  listCards: vi.fn(),
  removeCard: vi.fn(),
  updateCardPositions: vi.fn(),
}));
const { getRequestEvent, submitEdit } = vi.hoisted(() => ({
  getRequestEvent: vi.fn(),
  submitEdit: vi.fn(),
}));
vi.mock("#lib/server/captures.js", () => ({ saveCapture: database.saveCapture }));
vi.mock("#lib/server/database.js", () => database);
vi.mock("#lib/server/card-changes.js", () => ({ streamCardSnapshots: vi.fn() }));
vi.mock("$app/server", () => ({
  getRequestEvent,
  form: (schema: { parse: (input: unknown) => unknown }, handler: (input: unknown) => unknown) => {
    submitEdit.mockImplementation(async (input: unknown) => handler(schema.parse(input)));
    return { __: { type: "form" } };
  },
  command: (schema: { parse: (input: unknown) => unknown }, handler: (input: unknown) => unknown) =>
    Object.assign(async (input: unknown) => handler(schema.parse(input)), {
      __: { type: "command" },
    }),
  query: { live: () => Object.assign(vi.fn(), { __: { type: "query_live" } }) },
}));
import { captureMemory, deleteCard, updateCard, updateCardPositions } from "./cards.remote";

const id = "00000000-0000-4000-8000-000000000001";
const capture = { id, body: "Keep this text", position: { x: 12, y: -4 } };
const card = { ...capture, title: "A memory" };

beforeEach(() => {
  vi.clearAllMocks();
  getRequestEvent.mockReturnValue({ locals: { user: { id: "owner" } } });
  database.saveCapture.mockResolvedValue("saved");
  database.updateCard.mockResolvedValue(card);
});

it("waits for durable acceptance and returns only the correlation ID", async () => {
  const committing = Promise.withResolvers<string>();
  database.saveCapture.mockReturnValueOnce(committing.promise);
  const input = {
    ...capture,
    title: "Idea",
    kind: "idea" as const,
    sourceIds: [id],
    exploration: { sessionId: id, runId: id, ideaIndex: 1, sourceCardCount: 2 },
  };
  const ack = vi.fn();
  const saving = captureMemory(input).then(ack);
  await Promise.resolve();
  expect(ack).not.toHaveBeenCalled();
  expect(database.saveCapture).toHaveBeenCalledWith(input);
  committing.resolve("saved");
  await saving;
  expect(ack).toHaveBeenCalledWith({ id });
  database.saveCapture.mockResolvedValueOnce("changed");
  await expect(captureMemory(capture)).rejects.toMatchObject({ status: 409 });
});

it("authenticates capture and edit before database access", async () => {
  getRequestEvent.mockReturnValue({ locals: { user: null } });
  await expect(captureMemory(capture)).rejects.toMatchObject({ status: 401 });
  await expect(submitEdit({ id, changes: { title: card.title } })).rejects.toMatchObject({
    status: 401,
  });
  expect(database.saveCapture).not.toHaveBeenCalled();
  expect(database.updateCard).not.toHaveBeenCalled();
});

it("returns authoritative edits for the local cache", async () => {
  expect(await submitEdit({ id, changes: { title: " A memory ", body: card.body } })).toEqual(card);
  expect(database.updateCard).toHaveBeenCalledWith(id, {
    title: card.title,
    body: card.body,
    tags: [],
    topics: [],
  });
});

it("reports stale label assignments as conflicts for edits", async () => {
  database.updateCard.mockRejectedValue({ code: "23503", detail: "Private SQL" });
  const expected = {
    status: 409,
    body: {
      message:
        "A selected tag or topic was renamed or deleted. Remove the old selection and choose its current name. Your text has been kept.",
    },
  };
  await expect(
    submitEdit({ id, changes: { title: card.title, tags: ["Old label"] } }),
  ).rejects.toMatchObject(expected);
  await expect(
    updateCard({ id, changes: { tags: ["Old label"], topics: [] } }),
  ).rejects.toMatchObject(expected);
});

it("hides database failures and preserves missing-card errors", async () => {
  const positions = [{ id, position: card.position }];
  for (const operation of Object.values(database))
    operation.mockRejectedValue(new Error("Private SQL details"));
  const expected = { status: 503, body: { message: "Database unavailable" } };
  await expect(captureMemory(capture)).rejects.toMatchObject(expected);
  await expect(submitEdit({ id, changes: { title: card.title } })).rejects.toMatchObject(expected);
  await expect(updateCard({ id, changes: { archived: true } })).rejects.toMatchObject(expected);
  await expect(updateCardPositions({ positions })).rejects.toMatchObject(expected);
  await expect(deleteCard({ id })).rejects.toMatchObject(expected);

  database.updateCard.mockResolvedValue(null);
  database.updateCardPositions.mockResolvedValue(null);
  database.removeCard.mockResolvedValue(false);
  await expect(submitEdit({ id, changes: { title: card.title } })).rejects.toMatchObject({
    status: 404,
  });
  await expect(updateCard({ id, changes: { archived: true } })).rejects.toMatchObject({
    status: 404,
  });
  await expect(updateCardPositions({ positions })).rejects.toMatchObject({ status: 404 });
  await expect(deleteCard({ id })).rejects.toMatchObject({ status: 404 });
});

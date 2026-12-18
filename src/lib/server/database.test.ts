import { expect, it, vi } from "vite-plus/test";

const poolQuery = vi.hoisted(() => vi.fn());
vi.mock("pg", () => ({
  Pool: class {
    query = poolQuery;
    on() {}
  },
}));
vi.mock("$app/env/private", () => ({ DATABASE_CONNECTION_STRING: "test", DATABASE_SSL: "true" }));

import { findCard, updateLabel, deleteLabel } from "./database";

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
});

it("retries a deadlocked label deletion", async () => {
  poolQuery.mockReset();
  poolQuery
    .mockRejectedValueOnce({ code: "40P01" })
    .mockResolvedValueOnce({ rows: [], rowCount: 1 });
  await expect(deleteLabel("00000000-0000-4000-8000-000000000001")).resolves.toBe(true);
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
  await expect(findCard(id)).resolves.toBeNull();
});

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { processNextCapture } from "./capture-worker";
import { EnrichmentExecutionError } from "./enrichment";

const mocks = vi.hoisted(() => ({
  claimCapture: vi.fn(),
  publishCapture: vi.fn(),
  retryCapture: vi.fn(),
  listLabels: vi.fn(),
  runEnrichment: vi.fn(),
}));
vi.mock("./captures", () => mocks);
vi.mock("./database", () => mocks);
vi.mock("./enrichment-attempt", () => mocks);
vi.mock("$app/env/private", () => ({ OPENCODE_API_KEY: undefined, TYPESAFE_API_KEY: undefined }));

const id = crypto.randomUUID();
const exploration = {
  sessionId: crypto.randomUUID(),
  runId: crypto.randomUUID(),
  ideaIndex: 1,
  sourceCardCount: 1,
};
const input = {
  id,
  title: "My title",
  kind: "idea",
  body: "  Private Markdown  ",
  sourceIds: [id],
  exploration,
};
const lease = { input, attempts: 1, token: crypto.randomUUID(), suppliedLabelIds: [] };
const vocabulary = [{ id, name: "Project", kind: "tag", description: "" }];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.claimCapture.mockResolvedValue(lease);
  mocks.listLabels.mockResolvedValue(vocabulary);
  mocks.publishCapture.mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());

it("passes supplied context to enrichment and forwards the fenced publication", async () => {
  const output = { title: input.title, kind: input.kind, tags: ["Project"], topics: [] };
  mocks.runEnrichment.mockResolvedValue(output);
  mocks.publishCapture.mockResolvedValueOnce(false);
  await processNextCapture();
  expect(mocks.runEnrichment).toHaveBeenCalledWith(
    {
      description: input.body.trim(),
      title: input.title,
      kind: input.kind,
      sourceIds: [id],
      exploration,
    },
    vocabulary,
  );
  expect(mocks.publishCapture).toHaveBeenCalledWith(lease, { output, vocabulary });
});

it("retries twice, publishes fallback on the third failure, and never logs private inputs", async () => {
  mocks.runEnrichment.mockRejectedValue(new Error(input.body));
  for (const attempts of [1, 2, 3]) {
    mocks.claimCapture.mockResolvedValueOnce({ ...lease, attempts });
    await processNextCapture();
  }
  expect(mocks.retryCapture).toHaveBeenCalledTimes(2);
  expect(mocks.publishCapture).toHaveBeenCalledExactlyOnceWith(
    { ...lease, attempts: 3 },
    undefined,
  );
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("Private Markdown");
});

it("falls back immediately when credentials are missing", async () => {
  const { enrichMemory } = await import("./enrichment");
  mocks.runEnrichment.mockImplementation(enrichMemory);
  await expect(enrichMemory({ description: "A memory" }, [])).rejects.toBeInstanceOf(
    EnrichmentExecutionError,
  );
  await processNextCapture();
  expect(mocks.retryCapture).not.toHaveBeenCalled();
  expect(mocks.publishCapture).toHaveBeenCalledWith(lease, undefined);
});

it("leaves a failed publication recoverable without reporting a save", async () => {
  mocks.publishCapture.mockRejectedValueOnce(new Error("Database down"));
  await expect(processNextCapture()).rejects.toThrow("Database down");
  expect(mocks.retryCapture).not.toHaveBeenCalled();
});

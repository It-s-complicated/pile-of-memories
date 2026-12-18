import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as z from "zod";
import { chat } from "@tanstack/ai";
import { openaiCompatible } from "@tanstack/ai-openai/compatible";
import { classifyEnrichmentError, enrichMemory } from "./enrichment";
import { memorySourceIds } from "../enrichment";

vi.mock("$app/env/private", () => ({ OPENCODE_API_KEY: "test-zen", TYPESAFE_API_KEY: "test" }));
vi.mock("@tanstack/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/ai")>()),
  chat: vi.fn(),
  generateMessageId: () => "test",
}));
vi.mock("@tanstack/ai-openai/compatible", { spy: true });
afterEach(() => vi.unstubAllGlobals());
const vocabulary = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: "CSS",
    kind: "topic" as const,
    description: "CSS layout and styling.",
  },
];

it("extracts only valid, unique source-card IDs from generated Markdown", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  expect(
    memorySourceIds(
      `[Source](?memory=${id}) [Again](?memory=${id}) [Invalid](?memory=bad) [External](https://example.com/?memory=00000000-0000-4000-8000-000000000002)`,
      "https://board.example.test",
    ),
  ).toEqual([id]);
});

it("combines a generated title with only vocabulary-selected labels, including no matches", async () => {
  vi.mocked(chat).mockResolvedValue({ text: "A CSS note", chunks: [] });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() =>
      Response.json({
        model: "jev-1.13.0",
        answers: {
          kind: {
            type: "choice",
            choice: "note",
            probabilities: { memory: 0, idea: 0, note: 1 },
            confidence: 1,
          },
          label_0: {
            type: "noul",
            noul: 0.9,
          },
        },
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
    ),
  );
  const result = await enrichMemory({ description: "Learning CSS grid" }, vocabulary);
  expect(result.output).toEqual({ kind: "note", title: "A CSS note", tags: [], topics: ["CSS"] });
  expect(openaiCompatible).toHaveBeenCalledWith({
    name: "opencode-zen",
    defaultHeaders: { "x-opencode-session": "test" },
    baseURL: "https://opencode.ai/inference/openai/v1",
    apiKey: "test-zen",
    models: ["gpt-6-luna"],
    api: "responses",
  });
  expect(chat).toHaveBeenCalledWith(expect.objectContaining({ threadId: "test", stream: false }));
  expect(result.usage.providerCost).toBeNull();
  expect((await enrichMemory({ description: "Learning CSS grid" }, [])).output).toEqual({
    kind: "note",
    title: "A CSS note",
    tags: [],
    topics: [],
  });
});

it("cuts a title that runs long instead of failing the enrichment", async () => {
  vi.mocked(chat).mockResolvedValue({ text: `${"Long ".repeat(20)}title\n`, chunks: [] });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() =>
      Response.json({
        model: "jev-1.13.0",
        answers: {
          kind: {
            type: "choice",
            choice: "idea",
            probabilities: { memory: 0, idea: 1, note: 0 },
            confidence: 1,
          },
        },
        usage: { input_tokens: 10, output_tokens: 1 },
      }),
    ),
  );

  const { output } = await enrichMemory({ description: "A long thought" }, []);

  expect(output).toMatchObject({ kind: "idea", title: "Long ".repeat(16).trim() });
});

it("reuses an idea title and kind without calling the title provider, retaining source context and exact usage", async () => {
  vi.mocked(chat).mockClear();
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({
      model: "jev-1.13.0",
      answers: { label_0: { type: "noul", noul: 0.9 } },
      usage: { input_tokens: 120, output_tokens: 3 },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const sourceContext = [
    { title: "Layout experiments", body: "CSS grid techniques", tags: [], topics: ["CSS"] },
  ];
  const result = await enrichMemory(
    {
      description: "Make a reusable layout checklist",
      title: "My existing idea title",
      kind: "idea",
      sourceContext,
    },
    vocabulary,
  );
  expect(result.output).toEqual({
    title: "My existing idea title",
    kind: "idea",
    tags: [],
    topics: ["CSS"],
  });
  expect(chat).not.toHaveBeenCalled();
  expect(result.usage).toEqual({
    promptTokens: 120,
    completionTokens: 3,
    totalTokens: 123,
    providerCost: null,
  });
  const request = JSON.parse(fetchMock.mock.calls[0]![1].body);
  expect(request.state.sourceContext).toEqual(sourceContext);
  expect(request.state.title).toBe("My existing idea title");
  expect(request.questions.kind).toBeUndefined();
});

it("cancels the other provider on failure so the caller can use its manual fallback", async () => {
  vi.mocked(chat).mockRejectedValue(new SyntaxError("invalid json"));
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, request) => {
      signal = request.signal;
      return new Promise((_resolve, reject) =>
        signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
      );
    }),
  );
  await expect(enrichMemory({ description: "Memory" }, vocabulary)).rejects.toMatchObject({
    errorCode: "invalid_provider_json",
  });
  expect(signal?.aborted).toBe(true);
});

describe("enrichment error analytics", () => {
  const invalidOutput = z.string().safeParse(42);
  if (invalidOutput.success) throw new Error("Expected invalid fixture");

  it.each([
    [{ name: "AbortError" }, {}, "provider_timeout"],
    [new DOMException("aborted", "AbortError"), {}, "provider_timeout"],
    [{ status: 429 }, {}, "provider_rejected"],
    [{ status: 429, response: "invalid" }, {}, "provider_rejected"],
    [new SyntaxError("private provider response"), {}, "invalid_provider_json"],
    [invalidOutput.error, {}, "invalid_provider_output"],
    [new Error("private provider error"), {}, "unknown"],
  ] as const)("classifies a safe error category", (error, options, expected) => {
    expect(classifyEnrichmentError(error, options)).toBe(expected);
  });
});

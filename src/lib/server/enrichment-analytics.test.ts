import { createHmac } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import {
  buildAttemptStarted,
  buildAttemptSucceeded,
  hasAnalyticsFingerprintKey,
} from "./enrichment-analytics";

function hmac(value: string, key: string): string {
  return createHmac("sha256", key).update(value).digest("base64url");
}

describe("server enrichment analytics", () => {
  const attemptId = "00000000-0000-4000-8000-000000000001";
  const input = { description: "A private memory" };
  const vocabulary = [
    { id: attemptId, name: "CSS", kind: "topic" as const, description: "" },
    {
      id: "00000000-0000-4000-8000-000000000002",
      name: "Job",
      kind: "tag" as const,
      description: "",
    },
  ];

  it("attributes supplied-title enrichment to TypeSafe and its exploration session", () => {
    const started = buildAttemptStarted(
      attemptId,
      {
        description: "A proposed checklist",
        title: "Existing idea title",
        kind: "idea",
        exploration: { sessionId: attemptId, runId: attemptId, ideaIndex: 0, sourceCardCount: 2 },
      },
      vocabulary,
    );
    expect(started).toMatchObject({
      provider: "typesafe",
      model: "jev-latest",
      titleSource: "supplied",
      explorationSessionId: attemptId,
      explorationRunId: attemptId,
    });
  });

  it("fingerprints and counts both tags and topics without retaining private text", () => {
    const key = "a-secure-analytics-key-with-32-characters";
    const started = buildAttemptStarted(attemptId, input, vocabulary);
    const output = {
      kind: "note" as const,
      title: " Title ",
      tags: ["Job"],
      topics: ["css", "New"],
    };
    const succeeded = buildAttemptSucceeded(
      started,
      vocabulary,
      output,
      {
        output,
        latencyMs: 125,
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, providerCost: null },
      },
      key,
    );
    expect(started.provider).toBe("opencode-zen+typesafe");
    expect(started.existingTagCount).toBe(2);
    expect(succeeded.generatedTitleFingerprint).toBe(hmac("Title", key));
    expect(succeeded.generatedTagFingerprints).toEqual([
      hmac("job", key),
      hmac("css", key),
      hmac("new", key),
    ]);
    expect(succeeded.generatedTagCount).toBe(3);
    expect(succeeded.vocabularyReuseCount).toBe(2);
    expect(JSON.stringify(succeeded)).not.toContain("A private memory");
  });

  it("degrades to null fingerprints when the key is too short", () => {
    expect(hasAnalyticsFingerprintKey("short")).toBe(false);
    const output = { kind: "note" as const, title: "Title", tags: [], topics: ["CSS"] };
    const succeeded = buildAttemptSucceeded(
      buildAttemptStarted(attemptId, input, vocabulary),
      vocabulary,
      output,
      {
        output,
        latencyMs: 1,
        usage: {
          promptTokens: null,
          completionTokens: null,
          totalTokens: null,
          providerCost: null,
        },
      },
      "short",
    );
    expect(succeeded.generatedTitleFingerprint).toBeNull();
    expect(succeeded.generatedTagFingerprints).toBeNull();
  });
});

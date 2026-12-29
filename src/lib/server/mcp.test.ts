import type { AuthInfo } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Card, CardChanges, CardInput } from "#lib/card.js";
import type { LabelInput, ManagedLabel } from "#lib/labels.js";

vi.mock("$app/env/private", () => ({
  ANALYTICS_FINGERPRINT_KEY: "test-analytics-fingerprint-key-at-least-32-chars",
  BETTER_AUTH_URL: "https://memories.example.test",
  OIDC_ISSUER: "https://auth.example.test",
  MCP_OAUTH_ISSUER: undefined,
  MCP_RESOURCE_URI: "https://memories.example.test/api/mcp",
  MCP_OAUTH_ALLOWED_SUBS: undefined,
  MCP_DEV_BYPASS: "false",
  OPENCODE_API_KEY: "test",
  TYPESAFE_API_KEY: "test",
}));

vi.mock("./enrichment", async (original) => ({
  ...(await original<typeof import("./enrichment")>()),
  enrichMemory: vi.fn(),
}));
vi.mock("./database", async (original) => ({
  ...(await original<typeof import("./database")>()),
  recordEnrichmentAttemptStarted: async () => {},
  recordEnrichmentAttemptSucceeded: async () => {},
  recordEnrichmentAttemptFailed: async () => {},
}));
import { enrichMemory, EnrichmentExecutionError } from "./enrichment";
import { createMemoriesMcpHandler } from "./mcp";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE } from "./mcp-auth";

const APP_ORIGIN = "https://memories.example.test";
const RESOURCE_URI = `${APP_ORIGIN}/api/mcp`;
const METADATA_URL = `${APP_ORIGIN}/.well-known/oauth-protected-resource/api/mcp`;
const CARD_1_ID = "00000000-0000-4000-8000-000000000001";
const CARD_2_ID = "00000000-0000-4000-8000-000000000002";
const CARD_3_ID = "00000000-0000-4000-8000-000000000005";
const CARD_NEW_ID = "00000000-0000-4000-8000-000000000003";
const CARD_NEW_ID_2 = "00000000-0000-4000-8000-000000000004";

function makeAuth(scopes: string[], clientId = "openmausbot"): AuthInfo {
  return {
    token: "test-token",
    clientId,
    scopes,
    expiresAt: Math.floor(Date.now() / 1000) + 600,
    resource: new URL(RESOURCE_URI),
    resourceMetadataUrl: METADATA_URL,
    extra: { sub: "user-1" },
  };
}

async function rpcCall(
  handler: ReturnType<typeof createMemoriesMcpHandler>,
  body: Record<string, unknown>,
  authInfo: AuthInfo,
) {
  const response = await handler.fetch(
    new Request(RESOURCE_URI, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    }),
    { authInfo },
  );
  const raw = await response.text();
  let parsed: unknown = null;
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = raw
      .split("\n")
      .find((line) => line.startsWith("data: "))
      ?.slice("data: ".length);
    parsed = dataLine ? JSON.parse(dataLine) : null;
  } else if (raw) {
    parsed = JSON.parse(raw);
  }
  return { response, parsed };
}

function parseToolJson(rpcResponse: unknown): Record<string, unknown> {
  const result = (
    rpcResponse as { result: { content: Array<{ text: string }>; isError?: boolean } }
  ).result;
  expect(result.isError).not.toBe(true);
  return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe("Pile of Memories MCP server", () => {
  let cards: Card[];
  let labels: ManagedLabel[];
  let findCard: ReturnType<typeof vi.fn<(id: string) => Promise<Card | null>>>;
  let listCards: ReturnType<typeof vi.fn<() => Promise<Card[]>>>;
  let insertCard: ReturnType<typeof vi.fn<(card: CardInput) => Promise<Card>>>;
  let updateCard: ReturnType<
    typeof vi.fn<(id: string, changes: CardChanges) => Promise<Card | null>>
  >;
  let createLabel: ReturnType<typeof vi.fn<(label: LabelInput) => Promise<ManagedLabel>>>;
  let handler: ReturnType<typeof createMemoriesMcpHandler>;

  beforeEach(() => {
    cards = [
      {
        id: CARD_1_ID,
        kind: "memory",
        title: "Homelab Pocket ID",
        body: "Passkey OIDC provider at https://auth.example.test",
        position: { x: 0, y: 0 },
        tags: ["Project"],
        topics: ["hosting"],
        links: ["https://auth.example.test/"],
        archived: false,
        createdAt: "2026-12-10T10:00:00.000Z",
        updatedAt: "2026-12-12T10:00:00.000Z",
      },
      {
        id: CARD_2_ID,
        kind: "idea",
        title: "Old archived sketch",
        body: "Archived draft",
        position: { x: 400, y: 0 },
        tags: ["Project"],
        topics: ["ai"],
        links: [],
        archived: true,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-02T10:00:00.000Z",
      },
    ];
    labels = [
      {
        id: "00000000-0000-4000-8000-000000000010",
        name: "Project",
        kind: "tag",
        description: "Projects",
        usageCount: 2,
      },
      {
        id: "00000000-0000-4000-8000-000000000011",
        name: "hosting",
        kind: "topic",
        description: "Self-hosting",
        usageCount: 1,
      },
    ];

    findCard = vi.fn(async (id: string) => cards.find((item) => item.id === id) ?? null);
    listCards = vi.fn(async () => [...cards]);

    insertCard = vi.fn(async (input: CardInput) => {
      const created: Card = {
        ...input,
        links: [],
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      };
      cards.push(created);
      return created;
    });

    updateCard = vi.fn(async (id: string, changes: CardChanges) => {
      const index = cards.findIndex((item) => item.id === id);
      if (index === -1) return null;
      const updated: Card = {
        ...cards[index]!,
        ...changes,
        updatedAt: "2026-12-15T01:00:00.000Z",
      };
      cards[index] = updated;
      return updated;
    });

    createLabel = vi.fn(async (input: LabelInput) => {
      const created: ManagedLabel = {
        id: "00000000-0000-4000-8000-000000000099",
        ...input,
        usageCount: 0,
      };
      labels.push(created);
      return created;
    });

    vi.mocked(enrichMemory).mockImplementation(async (input) => ({
      output: {
        title:
          input.title ??
          (input.sourceContext?.map(({ title }) => title).join(" + ") || "No linked memories"),
        kind: input.kind ?? "note",
        tags: ["Project"],
        topics: ["hosting"],
      },
      latencyMs: 120,
      usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60, providerCost: null },
    }));

    let nextId = 0;
    const ids = [CARD_NEW_ID, CARD_NEW_ID_2];
    handler = createMemoriesMcpHandler({
      findCard,
      listCards,
      listLabels: async () => labels,
      insertCard,
      updateCard,
      createLabel,
      generateId: () => ids[nextId++] ?? CARD_NEW_ID,
      appOrigin: APP_ORIGIN,
    });
  });

  it("lists all 7 tools with safe annotations and exposes no hard-delete tools", async () => {
    const { response, parsed } = await rpcCall(
      handler,
      { method: "tools/list" },
      makeAuth([MCP_READ_SCOPE]),
    );
    expect(response.status).toBe(200);

    const tools = (
      parsed as {
        result: { tools: Array<{ name: string; annotations?: Record<string, boolean> }> };
      }
    ).result.tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_memories",
      "get_memory",
      "list_labels",
      "enrich_memory",
      "create_memory",
      "update_memory",
      "create_label",
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it("filters list_memories by archived/kinds/tags/topics/query and fetches single cards & labels", async () => {
    const readAuth = makeAuth([MCP_READ_SCOPE]);

    const active = parseToolJson(
      (
        await rpcCall(
          handler,
          { method: "tools/call", params: { name: "list_memories", arguments: {} } },
          readAuth,
        )
      ).parsed,
    );
    expect(active.total).toBe(1);
    expect((active.memories as Card[])[0]?.id).toBe(CARD_1_ID);

    const allWithQuery = parseToolJson(
      (
        await rpcCall(
          handler,
          {
            method: "tools/call",
            params: {
              name: "list_memories",
              arguments: { archived: "all", kinds: ["idea"], query: "sketch" },
            },
          },
          readAuth,
        )
      ).parsed,
    );
    expect(allWithQuery.total).toBe(1);
    expect((allWithQuery.memories as Card[])[0]?.id).toBe(CARD_2_ID);

    listCards.mockClear();
    const fetched = parseToolJson(
      (
        await rpcCall(
          handler,
          { method: "tools/call", params: { name: "get_memory", arguments: { id: CARD_1_ID } } },
          readAuth,
        )
      ).parsed,
    );
    expect((fetched.memory as Card & { url: string }).title).toBe("Homelab Pocket ID");
    expect((fetched.memory as Card & { url: string }).url).toBe(
      `${APP_ORIGIN}/?memory=${CARD_1_ID}`,
    );
    expect(fetched.labelDetails).toEqual([
      { name: "Project", kind: "tag", description: "Projects", usageCount: 2 },
      { name: "hosting", kind: "topic", description: "Self-hosting", usageCount: 1 },
    ]);
    expect(findCard).toHaveBeenCalledWith(CARD_1_ID);

    // Missing cards fail fast via findCard without scanning the full board.
    listCards.mockClear();
    const missing = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "get_memory",
          arguments: { id: "00000000-0000-4000-8000-000000000099" },
        },
      },
      readAuth,
    );
    expect((missing.parsed as { result: { isError?: boolean } }).result.isError).toBe(true);
    expect(listCards).not.toHaveBeenCalled();

    const topicsOnly = parseToolJson(
      (
        await rpcCall(
          handler,
          { method: "tools/call", params: { name: "list_labels", arguments: { kind: "topic" } } },
          readAuth,
        )
      ).parsed,
    );
    expect(topicsOnly.count).toBe(1);
    expect((topicsOnly.labels as ManagedLabel[])[0]?.name).toBe("hosting");
  });

  it("includes linkedMemories, backlinks, spatial nearbyMemories, board url, and referenced labelDetails", async () => {
    cards.push({
      id: CARD_3_ID,
      kind: "note",
      title: "Remote MCP Architecture",
      body: `Connects to [Homelab Pocket ID](?memory=${CARD_1_ID}) and [Old archived sketch](${APP_ORIGIN}/?memory=${CARD_2_ID}).`,
      position: { x: 344, y: 0 },
      tags: ["Project"],
      topics: ["hosting"],
      links: [],
      archived: false,
      createdAt: "2026-12-13T10:00:00.000Z",
      updatedAt: "2026-12-14T10:00:00.000Z",
    });

    const readAuth = makeAuth([MCP_READ_SCOPE]);
    const listed = parseToolJson(
      (
        await rpcCall(
          handler,
          {
            method: "tools/call",
            params: { name: "list_memories", arguments: { includeNearby: true } },
          },
          readAuth,
        )
      ).parsed,
    );
    const items = listed.memories as Array<{
      id: string;
      url: string;
      linkedMemories: Array<{ id: string }>;
      backlinks: Array<{ id: string }>;
      nearbyMemories?: Array<{
        id: string;
        distance: number;
        sharedTags: string[];
        sharedTopics: string[];
      }>;
    }>;
    expect(items[0]?.id).toBe(CARD_3_ID);
    expect(items[0]?.url).toBe(`${APP_ORIGIN}/?memory=${CARD_3_ID}`);
    expect(items[0]?.linkedMemories.map((ref) => ref.id)).toEqual([CARD_1_ID, CARD_2_ID]);
    expect(items[0]?.nearbyMemories).toEqual([
      {
        id: CARD_1_ID,
        title: "Homelab Pocket ID",
        kind: "memory",
        distance: 344,
        sharedTags: ["Project"],
        sharedTopics: ["hosting"],
        url: `${APP_ORIGIN}/?memory=${CARD_1_ID}`,
      },
    ]);
    expect(items[1]?.backlinks.map((ref) => ref.id)).toEqual([CARD_3_ID]);

    const archivedRes = parseToolJson(
      (
        await rpcCall(
          handler,
          { method: "tools/call", params: { name: "get_memory", arguments: { id: CARD_2_ID } } },
          readAuth,
        )
      ).parsed,
    );
    expect(archivedRes.memory).toMatchObject({
      backlinks: [{ id: CARD_3_ID }],
      nearbyMemories: [],
    });
  });

  it("keeps links across page boundaries and ignores self, missing and duplicate targets", async () => {
    cards[0]!.body = [
      `[Self](?memory=${CARD_1_ID})`,
      `[Missing](?memory=${CARD_NEW_ID})`,
      `[Sketch](?memory=${CARD_2_ID})`,
      `[Again](?memory=${CARD_2_ID})`,
    ].join(" ");
    cards[1]!.body = `[Homelab](?memory=${CARD_1_ID})`;
    const readAuth = makeAuth([MCP_READ_SCOPE]);
    const page = async (offset: number) => {
      const { parsed } = await rpcCall(
        handler,
        {
          method: "tools/call",
          params: { name: "list_memories", arguments: { archived: "all", limit: 1, offset } },
        },
        readAuth,
      );
      return parseToolJson(parsed);
    };

    expect(await page(0)).toMatchObject({
      memories: [
        {
          id: CARD_1_ID,
          linkedMemories: [{ id: CARD_2_ID, archived: true }],
          backlinks: [{ id: CARD_2_ID, archived: true }],
        },
      ],
    });
    expect(await page(1)).toMatchObject({
      total: 2,
      memories: [
        {
          id: CARD_2_ID,
          linkedMemories: [{ id: CARD_1_ID }],
          backlinks: [{ id: CARD_1_ID }],
        },
      ],
    });
    expect(await page(2)).toMatchObject({ total: 2, count: 0, memories: [], labelDetails: [] });
  });

  it("supports two-step enrich_memory preview and one-step create_memory with autoEnrich", async () => {
    const readAuth = makeAuth([MCP_READ_SCOPE]);
    const rwAuth = makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);

    // Two-step preview: read-only scope, detects both absolute board URLs and root-relative links,
    // ignores external origins and writes nothing.
    const previewBody =
      `Follow-up to [Homelab Pocket ID](${APP_ORIGIN}/?memory=${CARD_1_ID}), ` +
      `[Archived](/?memory=${CARD_2_ID}), and ` +
      `[External](https://other.example.test/?memory=${CARD_1_ID}).`;
    const previewRes = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "enrich_memory",
          arguments: { body: previewBody },
        },
      },
      readAuth,
    );
    const preview = parseToolJson(previewRes.parsed);
    expect(preview).toEqual({
      title: "Homelab Pocket ID + Old archived sketch",
      kind: "note",
      tags: ["Project"],
      topics: ["hosting"],
      labelDetails: [
        { name: "Project", kind: "tag", description: "Projects", usageCount: 2 },
        { name: "hosting", kind: "topic", description: "Self-hosting", usageCount: 1 },
      ],
    });
    expect(cards).toHaveLength(2);

    // One-step autoEnrich: detects absolute board URLs (or explicit sourceIds) and honors overrides.
    const createdRes = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_memory",
          arguments: {
            body: `Set up Coolify preview URLs for [Homelab Pocket ID](${APP_ORIGIN}/?memory=${CARD_1_ID}).`,
            kind: "idea",
            autoEnrich: true,
          },
        },
      },
      rwAuth,
    );
    const createdPayload = parseToolJson(createdRes.parsed);
    expect(createdPayload.enriched).toBe(true);
    const created = createdPayload.memory as Card & { url: string };
    expect(created.title).toBe("Homelab Pocket ID");
    expect(created.kind).toBe("idea");
    expect(created.tags).toEqual(["Project"]);
    expect(created.topics).toEqual(["hosting"]);
    expect(created.url).toBe(`${APP_ORIGIN}/?memory=${CARD_NEW_ID}`);

    // Omitting title without autoEnrich fails cleanly with guidance.
    const missingTitle = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_memory",
          arguments: { body: "No title and no autoEnrich" },
        },
      },
      rwAuth,
    );
    const missingTitleResult = (
      missingTitle.parsed as { result: { isError?: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(missingTitleResult.isError).toBe(true);
    expect(missingTitleResult.content[0]?.text).toContain("autoEnrich");

    // Provider outage returns an actionable error without saving.
    vi.mocked(enrichMemory).mockRejectedValueOnce(
      new EnrichmentExecutionError("provider_timeout", 60_000, {
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        providerCost: null,
      }),
    );
    const failedEnrich = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_memory",
          arguments: { body: "Something while provider is down", autoEnrich: true },
        },
      },
      rwAuth,
    );
    const failedResult = (
      failedEnrich.parsed as { result: { isError?: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(failedResult.isError).toBe(true);
    expect(failedResult.content[0]?.text).toContain("AI enrichment is unavailable");
    expect(cards.map(({ id }) => id)).toEqual([CARD_1_ID, CARD_2_ID, CARD_NEW_ID]);
  });

  it("reserves space above existing cards for MCP titles longer than the capture limit", async () => {
    cards[0].position = { x: 0, y: 800 };
    const result = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: { name: "create_memory", arguments: { title: "WWWWWW ".repeat(100) } },
      },
      makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]),
    );
    const created = parseToolJson(result.parsed).memory as Card;
    expect(Math.abs(created.position.x)).toBeGreaterThanOrEqual(344);
  });

  it("honors explicit create_memory coordinates without auto-placement", async () => {
    const position = { x: 1, y: 2 };
    const result = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: { name: "create_memory", arguments: { title: "Manual", position } },
      },
      makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]),
    );
    expect(parseToolJson(result.parsed).memory).toMatchObject({ position });
  });

  it("auto-places newly created memories without overlapping existing cards and merges tags/topics on partial update", async () => {
    const rwAuth = makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);

    const createdRes = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_memory",
          arguments: {
            title: "MCP OAuth notes",
            body: "Uses RFC 9728 and Pocket ID",
            tags: ["Project"],
            topics: ["hosting"],
          },
        },
      },
      rwAuth,
    );
    const created = parseToolJson(createdRes.parsed).memory as Card;
    expect(created.id).toBe(CARD_NEW_ID);
    // Near the matching active card but outside its 320px width.
    expect(Math.abs(created.position.x)).toBeGreaterThanOrEqual(320);
    expect(Math.hypot(created.position.x, created.position.y)).toBeLessThan(600);

    // Partial label update (only topics provided) keeps existing tags so cardChangesSchema passes.
    const updatedRes = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "update_memory",
          arguments: { id: CARD_1_ID, topics: ["ai"], archived: true },
        },
      },
      rwAuth,
    );
    const updated = parseToolJson(updatedRes.parsed).memory as Card;
    expect(updated.tags).toEqual(["Project"]);
    expect(updated.topics).toEqual(["ai"]);
    expect(updated.archived).toBe(true);
  });

  it("serializes concurrent auto-placed create_memory calls and concurrent partial label updates", async () => {
    const rwAuth = makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);

    // Add async delay to listCards/findCard/insertCard/updateCard to expose race windows.
    listCards.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return [...cards];
    });
    findCard.mockImplementation(async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return cards.find((item) => item.id === id) ?? null;
    });
    insertCard.mockImplementation(async (input: CardInput) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      const created: Card = {
        ...input,
        links: [],
        createdAt: "2026-12-15T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      };
      cards.push(created);
      return created;
    });
    updateCard.mockImplementation(async (id: string, changes: CardChanges) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      const index = cards.findIndex((item) => item.id === id);
      if (index === -1) return null;
      const updated: Card = {
        ...cards[index]!,
        ...changes,
        updatedAt: "2026-12-15T01:00:00.000Z",
      };
      cards[index] = updated;
      return updated;
    });

    const [firstRes, secondRes] = await Promise.all([
      rpcCall(
        handler,
        {
          method: "tools/call",
          params: {
            name: "create_memory",
            arguments: { title: "Concurrent 1", tags: ["Project"], topics: ["hosting"] },
          },
        },
        rwAuth,
      ),
      rpcCall(
        handler,
        {
          method: "tools/call",
          params: {
            name: "create_memory",
            arguments: { title: "Concurrent 2", tags: ["Project"], topics: ["hosting"] },
          },
        },
        rwAuth,
      ),
    ]);
    const first = parseToolJson(firstRes.parsed).memory as Card;
    const second = parseToolJson(secondRes.parsed).memory as Card;
    expect(first.position).not.toEqual(second.position);

    const [tagUpdateRes, topicUpdateRes] = await Promise.all([
      rpcCall(
        handler,
        {
          method: "tools/call",
          params: { name: "update_memory", arguments: { id: CARD_1_ID, tags: ["Job"] } },
        },
        rwAuth,
      ),
      rpcCall(
        handler,
        {
          method: "tools/call",
          params: { name: "update_memory", arguments: { id: CARD_1_ID, topics: ["ai"] } },
        },
        rwAuth,
      ),
    ]);
    parseToolJson(tagUpdateRes.parsed);
    parseToolJson(topicUpdateRes.parsed);
    const finalCard = cards.find((item) => item.id === CARD_1_ID)!;
    expect(finalCard.tags).toEqual(["Job"]);
    expect(finalCard.topics).toEqual(["ai"]);
  });

  it("maps unknown labels on cards and duplicate names on labels to actionable messages", async () => {
    const rwAuth = makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
    insertCard.mockRejectedValueOnce(
      Object.assign(new Error("fk violation"), { code: "unknown_label" }),
    );

    const fkRes = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_memory",
          arguments: { title: "Bad tag", tags: ["nonexistent"] },
        },
      },
      rwAuth,
    );
    const fkResult = (
      fkRes.parsed as { result: { isError?: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(fkResult.isError).toBe(true);
    expect(fkResult.content[0]?.text).toContain("list_labels");
    expect(fkResult.content[0]?.text).toContain("create_label");

    createLabel.mockRejectedValueOnce(
      Object.assign(new Error("unique"), { code: "duplicate_label" }),
    );
    const dupRes = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_label",
          arguments: { name: "Project", kind: "tag" },
        },
      },
      rwAuth,
    );
    const dupResult = (
      dupRes.parsed as { result: { isError?: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(dupResult.isError).toBe(true);
    expect(dupResult.content[0]?.text).toContain("already exists");
  });

  it("challenges writes with 403 insufficient_scope when token only has memories:read, and vice versa", async () => {
    const readOnly = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: { name: "create_label", arguments: { name: "mcp", kind: "topic" } },
      },
      makeAuth([MCP_READ_SCOPE]),
    );
    expect(readOnly.response.status).toBe(403);
    const writeHeader = readOnly.response.headers.get("www-authenticate") ?? "";
    expect(writeHeader).toContain('error="insufficient_scope"');
    expect(writeHeader).toContain(`scope="${MCP_READ_SCOPE} ${MCP_WRITE_SCOPE}"`);
    expect(writeHeader).toContain(`resource_metadata="${METADATA_URL}"`);

    const writeOnly = await rpcCall(
      handler,
      { method: "tools/call", params: { name: "list_memories", arguments: {} } },
      makeAuth([MCP_WRITE_SCOPE]),
    );
    expect(writeOnly.response.status).toBe(403);
    const readHeader = writeOnly.response.headers.get("www-authenticate") ?? "";
    expect(readHeader).toContain('error="insufficient_scope"');
    expect(readHeader).toContain(`scope="${MCP_READ_SCOPE}"`);
  });

  it("enforces the 2,000-character body limit on MCP create, update, and enrich without blocking metadata updates on longer cards", async () => {
    const rwAuth = makeAuth([MCP_READ_SCOPE, MCP_WRITE_SCOPE]);
    const atLimit = "a".repeat(2_000);
    const overLimit = "a".repeat(2_001);

    const createdAtLimit = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: {
          name: "create_memory",
          arguments: { title: "At limit", body: atLimit },
        },
      },
      rwAuth,
    );
    expect((parseToolJson(createdAtLimit.parsed).memory as Card).body).toBe(atLimit);

    for (const call of [
      { name: "create_memory", arguments: { title: "Too long", body: overLimit } },
      { name: "update_memory", arguments: { id: CARD_1_ID, body: overLimit } },
      { name: "enrich_memory", arguments: { body: overLimit } },
    ]) {
      const rejected = await rpcCall(handler, { method: "tools/call", params: call }, rwAuth);
      const parsed = rejected.parsed as {
        error?: { message: string };
        result?: { isError?: boolean; content: Array<{ text: string }> };
      };
      const message = parsed.error?.message ?? parsed.result?.content[0]?.text ?? "";
      expect(parsed.error !== undefined || parsed.result?.isError === true).toBe(true);
      expect(message).toContain("2000");
    }

    // Existing cards saved outside MCP with >2,000 chars can still have metadata updated.
    cards[0]!.body = "x".repeat(3_500);
    const metadataUpdate = await rpcCall(
      handler,
      {
        method: "tools/call",
        params: { name: "update_memory", arguments: { id: CARD_1_ID, archived: true } },
      },
      rwAuth,
    );
    expect((parseToolJson(metadataUpdate.parsed).memory as Card).archived).toBe(true);
  });
});

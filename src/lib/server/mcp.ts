import { BETTER_AUTH_URL, MCP_RESOURCE_URI } from "$app/env/private";
import { randomUUID } from "node:crypto";
import {
  createMcpHandler,
  McpServer,
  requireScopes,
  type McpHttpHandler,
  type ScopeChallengeHandler,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { Lexer, marked, type TokensList } from "marked";
import * as z from "zod";
import {
  cardChangesSchema,
  cardIdSchema,
  cardInputSchema,
  cardKindSchema,
  sortAndFilterCards,
  type Card,
  type CardChanges,
  type CardInput,
  type CardKind,
  type MemoryListSettings,
} from "#lib/card.js";
import {
  enrichmentInputSchema,
  type EnrichmentInput,
  type EnrichmentOutput,
} from "#lib/enrichment.js";
import type {
  EnrichmentAttemptFailed,
  EnrichmentAttemptStarted,
  EnrichmentAttemptSucceeded,
  EnrichmentUsage,
} from "#lib/enrichment-analytics.js";
import { findClusterPosition } from "#lib/cluster-layout.js";
import {
  labelInputSchema,
  labelKindSchema,
  MAX_LABEL_DESCRIPTION_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LABELS,
  type LabelDefinition,
  type LabelInput,
  type LabelKind,
  type ManagedLabel,
} from "#lib/labels.js";
import {
  CardValidationError,
  createLabel as createLabelInDatabase,
  findCard as findCardInDatabase,
  insertAutoPlacedCard as insertAutoPlacedCardInDatabase,
  insertCard as insertCardInDatabase,
  listCards as listCardsFromDatabase,
  listLabels as listLabelsFromDatabase,
  patchCard as patchCardInDatabase,
  recordEnrichmentAttemptFailed as recordEnrichmentAttemptFailedInDatabase,
  recordEnrichmentAttemptStarted as recordEnrichmentAttemptStartedInDatabase,
  recordEnrichmentAttemptSucceeded as recordEnrichmentAttemptSucceededInDatabase,
  updateCard as updateCardInDatabase,
  type PartialCardChanges,
} from "./database.js";
import { withDeadline } from "./deadline.js";
import {
  buildAttemptStarted,
  buildAttemptSucceeded,
  hasAnalyticsFingerprintKey,
  reportAnalyticsFailure,
} from "./enrichment-analytics.js";
import {
  enrichMemory as enrichMemoryWithProvider,
  EnrichmentExecutionError,
  type EnrichmentExecution,
} from "./enrichment.js";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE } from "./mcp-auth.js";

const DEFAULT_NEARBY_LIMIT = 5;
const MAX_ENRICHMENT_SOURCES = 8;
const ENRICHMENT_DEADLINE_MS = 60_000;
const RELATIVE_URL_BASE = "https://memory.invalid";
const EMPTY_ENRICHMENT_USAGE: EnrichmentUsage = {
  promptTokens: null,
  completionTokens: null,
  totalTokens: null,
  providerCost: null,
};
const databaseErrorSchema = z.object({ code: z.string() }).loose();

const rawLabelSchema = z.string().min(1).max(MAX_LABEL_LENGTH);
const rawLabelsArraySchema = z.array(rawLabelSchema).max(MAX_LABELS);

const sortSchema = z.enum([
  "updated-desc",
  "updated-asc",
  "created-desc",
  "created-asc",
  "title-asc",
  "title-desc",
]);

const positionInputSchema = z.object({
  x: z.number().finite().describe("Horizontal canvas coordinate."),
  y: z.number().finite().describe("Vertical canvas coordinate."),
});

const listMemoriesInput = z.object({
  kinds: z
    .array(cardKindSchema)
    .optional()
    .describe('Filter by card kinds: "memory", "idea", and/or "note".'),
  tags: z
    .array(rawLabelSchema)
    .optional()
    .describe("Filter to cards having at least one of these tags."),
  topics: z
    .array(rawLabelSchema)
    .optional()
    .describe("Filter to cards having at least one of these topics."),
  archived: z
    .enum(["false", "true", "all"])
    .optional()
    .describe('Archived filter: "false" (default, active only), "true", or "all".'),
  query: z
    .string()
    .optional()
    .describe("Optional case-insensitive substring match against title or markdown body."),
  sort: sortSchema.optional().describe('Sort order (default: "updated-desc").'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe("Maximum number of memories to return (1-200, default: 50)."),
  offset: z.number().int().min(0).optional().describe("Pagination offset (default: 0)."),
  includeNearby: z
    .boolean()
    .optional()
    .describe(
      "Include closest neighboring cards on the spatial board for each memory (default: false; always included on get_memory).",
    ),
});

const getMemoryInput = z.object({
  id: cardIdSchema.describe("UUIDv4 of the memory card to fetch."),
  nearbyLimit: z
    .number()
    .int()
    .min(0)
    .max(20)
    .optional()
    .describe(
      `Maximum number of spatially nearby cards to include (0-20, default: ${DEFAULT_NEARBY_LIMIT}).`,
    ),
});

const listLabelsInput = z.object({
  kind: labelKindSchema
    .optional()
    .describe('Optional filter: "tag" or "topic". Omit to return all managed labels.'),
});

const enrichMemoryInput = z.object({
  body: z.string().min(1).max(8_000).describe("Raw memory text or markdown to analyze."),
  title: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe("Optional pre-chosen title; when supplied, title generation is skipped."),
  kind: cardKindSchema.optional().describe('Optional kind override: "memory", "idea", or "note".'),
  sourceIds: z
    .array(cardIdSchema)
    .max(8)
    .optional()
    .describe(
      "Optional related memory UUIDs for context (also auto-detected from ?memory=<id> links in body).",
    ),
});

const createMemoryInput = z.object({
  title: z.string().min(1).optional().describe("Card title. Required unless autoEnrich is true."),
  body: z
    .string()
    .optional()
    .describe("Markdown body text (default: empty string; required when autoEnrich is true)."),
  kind: cardKindSchema
    .optional()
    .describe(
      'Card kind: "memory" (default), "idea", or "note". When autoEnrich is true and omitted, inferred automatically.',
    ),
  tags: rawLabelsArraySchema
    .optional()
    .describe(
      "Existing managed tag names (check list_labels or create with create_label first). When autoEnrich is true and omitted, chosen automatically from the managed vocabulary.",
    ),
  topics: rawLabelsArraySchema
    .optional()
    .describe(
      "Existing managed topic names (check list_labels or create with create_label first). When autoEnrich is true and omitted, chosen automatically from the managed vocabulary.",
    ),
  archived: z.boolean().optional().describe("Whether the card starts archived (default: false)."),
  position: positionInputSchema
    .optional()
    .describe("Optional canvas { x, y }. Omit to auto-place near similar cards without overlap."),
  autoEnrich: z
    .boolean()
    .optional()
    .describe(
      "When true, runs the server's AI enrichment pipeline on body to generate title, kind, tags, and topics from the managed vocabulary before saving. Any explicitly supplied fields override the generated values.",
    ),
  sourceIds: z
    .array(cardIdSchema)
    .max(MAX_ENRICHMENT_SOURCES)
    .optional()
    .describe(
      "Optional related memory UUIDs for AI enrichment context when autoEnrich is true (also auto-detected from board ?memory=<id> links in body).",
    ),
});

const updateMemoryInput = z.object({
  id: cardIdSchema.describe("UUIDv4 of the memory card to update."),
  title: z.string().min(1).optional().describe("Updated title."),
  body: z.string().optional().describe("Updated markdown body."),
  kind: cardKindSchema.optional().describe('Updated kind: "memory", "idea", or "note".'),
  tags: rawLabelsArraySchema.optional().describe("Replacement list of existing managed tag names."),
  topics: rawLabelsArraySchema
    .optional()
    .describe("Replacement list of existing managed topic names."),
  archived: z
    .boolean()
    .optional()
    .describe("Archive (true) or unarchive (false) the card. Reversible alternative to deletion."),
});

const createLabelInput = z.object({
  name: rawLabelSchema.describe(`Label name (1-${MAX_LABEL_LENGTH} characters).`),
  kind: labelKindSchema.describe('Label kind: "tag" or "topic".'),
  description: z
    .string()
    .max(MAX_LABEL_DESCRIPTION_LENGTH)
    .optional()
    .describe("Optional description explaining when to apply this label."),
});

const requireReadScope: ScopeChallengeHandler = requireScopes(MCP_READ_SCOPE);

const requireWriteScope: ScopeChallengeHandler = ({ authInfo }) => {
  if (authInfo === undefined || authInfo.scopes.includes(MCP_WRITE_SCOPE)) {
    return undefined;
  }
  const scopes: readonly [string, ...string[]] = authInfo.scopes.includes(MCP_READ_SCOPE)
    ? [MCP_READ_SCOPE, MCP_WRITE_SCOPE]
    : [MCP_WRITE_SCOPE];
  return {
    scopes,
    errorDescription: `Write access requires ${MCP_WRITE_SCOPE}`,
  };
};

function assertScope(ctx: ServerContext, requiredScope: string): string | null {
  const authInfo = ctx.http?.authInfo;
  if (!authInfo || authInfo.scopes.includes(requiredScope)) return null;
  return `Insufficient scope: requires ${requiredScope}`;
}

function jsonTextResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function databaseErrorCode(error: unknown): string | undefined {
  return databaseErrorSchema.safeParse(error).data?.code;
}

type MemoryReference = {
  id: string;
  title: string;
  kind: CardKind;
  archived: boolean;
  url: string;
};

type NearbyMemory = {
  id: string;
  title: string;
  kind: CardKind;
  distance: number;
  sharedTags: string[];
  sharedTopics: string[];
  url: string;
};

type LabelDetail = {
  name: string;
  kind: LabelKind;
  description: string;
  usageCount: number;
};

type EnrichedMemory = Card & {
  url: string;
  linkedMemories: MemoryReference[];
  backlinks: MemoryReference[];
  nearbyMemories?: NearbyMemory[];
};

function defaultAppOrigin(): string {
  const candidate = MCP_RESOURCE_URI ?? BETTER_AUTH_URL;
  return new URL(candidate).origin;
}

function memoryUrl(origin: string, id: string): string {
  const url = new URL("/", origin);
  url.searchParams.set("memory", id);
  return url.href;
}

function toMemoryReference(card: Card, origin: string): MemoryReference {
  return {
    id: card.id,
    title: card.title,
    kind: card.kind,
    archived: card.archived,
    url: memoryUrl(origin, card.id),
  };
}

/**
 * Extracts internal `?memory=<uuid>` references from markdown links in `body`,
 * matching relative board links (e.g. `?memory=<id>`, `/?memory=<id>`) as well
 * as full URLs on the board's own origin.
 */
function extractLinkedMemoryIds(body: string, origin: string): string[] {
  if (!body.includes("memory=")) return [];
  const tokens = Lexer.lex(body, { gfm: true, breaks: true }) as TokensList;
  const ids: string[] = [];
  const seen = new Set<string>();

  void marked.walkTokens(tokens, (token) => {
    if (token.type !== "link" || typeof token.href !== "string") return;
    let parsed: URL;
    try {
      parsed = new URL(token.href, RELATIVE_URL_BASE);
    } catch {
      return;
    }
    if (parsed.origin !== RELATIVE_URL_BASE && parsed.origin !== origin) return;
    const rawId = parsed.searchParams.get("memory");
    const result = cardIdSchema.safeParse(rawId);
    if (!result.success || seen.has(result.data)) return;
    seen.add(result.data);
    ids.push(result.data);
  });

  return ids;
}

function buildLinkGraph(cards: Card[], origin: string) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const outgoing = new Map<string, MemoryReference[]>();
  const incoming = new Map<string, MemoryReference[]>();

  for (const card of cards) {
    const refs: MemoryReference[] = [];
    for (const targetId of extractLinkedMemoryIds(card.body, origin)) {
      if (targetId === card.id) continue;
      const target = byId.get(targetId);
      if (!target) continue;
      refs.push(toMemoryReference(target, origin));
      const existingBacklinks = incoming.get(targetId) ?? [];
      existingBacklinks.push(toMemoryReference(card, origin));
      incoming.set(targetId, existingBacklinks);
    }
    outgoing.set(card.id, refs);
  }

  return { outgoing, incoming };
}

function findNearbyMemories(
  card: Card,
  allCards: Card[],
  origin: string,
  limit: number,
): NearbyMemory[] {
  if (card.archived || limit <= 0) return [];
  const tagSet = new Set(card.tags.map((tag) => tag.toLowerCase()));
  const topicSet = new Set(card.topics.map((topic) => topic.toLowerCase()));

  return allCards
    .filter((other) => !other.archived && other.id !== card.id)
    .map((other) => ({
      other,
      distance: Math.round(
        Math.hypot(other.position.x - card.position.x, other.position.y - card.position.y),
      ),
    }))
    .toSorted((a, b) => a.distance - b.distance || a.other.id.localeCompare(b.other.id))
    .slice(0, limit)
    .map(({ other, distance }) => ({
      id: other.id,
      title: other.title,
      kind: other.kind,
      distance,
      sharedTags: other.tags.filter((tag) => tagSet.has(tag.toLowerCase())),
      sharedTopics: other.topics.filter((topic) => topicSet.has(topic.toLowerCase())),
      url: memoryUrl(origin, other.id),
    }));
}

function resolveLabelDetails(cards: Card[], vocabulary: ManagedLabel[]): LabelDetail[] {
  const referenced = new Set<string>();
  for (const card of cards) {
    for (const tag of card.tags) referenced.add(tag.toLowerCase());
    for (const topic of card.topics) referenced.add(topic.toLowerCase());
  }
  if (referenced.size === 0) return [];

  return vocabulary
    .filter((label) => referenced.has(label.name.toLowerCase()))
    .map(({ name, kind, description, usageCount }) => ({
      name,
      kind,
      description,
      usageCount,
    }));
}

function attachMemoryContext(
  card: Card,
  allCards: Card[],
  graph: ReturnType<typeof buildLinkGraph>,
  origin: string,
  nearbyLimit?: number,
): EnrichedMemory {
  return {
    ...card,
    url: memoryUrl(origin, card.id),
    linkedMemories: graph.outgoing.get(card.id) ?? [],
    backlinks: graph.incoming.get(card.id) ?? [],
    ...(nearbyLimit !== undefined && {
      nearbyMemories: findNearbyMemories(card, allCards, origin, nearbyLimit),
    }),
  };
}

function computeNextPosition(existingCards: Card[], tags: string[], topics: string[]) {
  const activeNodes = existingCards
    .filter((card) => !card.archived)
    .map((card) => ({
      id: card.id,
      position: card.position,
      data: { tags: card.tags, topics: card.topics },
    }));
  return findClusterPosition(activeNodes, { tags, topics }, { x: 0, y: 0 });
}

function createMutex() {
  let tail: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task, task);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

export type EnrichMemoryProvider = (
  input: EnrichmentInput & { sourceContext?: Pick<Card, "title" | "body" | "tags" | "topics">[] },
  vocabulary: LabelDefinition[],
) => Promise<EnrichmentExecution>;

export type MemoriesMcpDependencies = {
  findCard?: (id: string) => Promise<Card | null>;
  listCards?: () => Promise<Card[]>;
  listLabels?: () => Promise<ManagedLabel[]>;
  insertCard?: (card: CardInput) => Promise<Card>;
  insertAutoPlacedCard?: (
    card: Omit<CardInput, "position">,
    computePosition: (existingCards: Card[]) => CardInput["position"],
  ) => Promise<Card>;
  updateCard?: (id: string, changes: CardChanges) => Promise<Card | null>;
  patchCard?: (id: string, changes: PartialCardChanges) => Promise<Card | null>;
  createLabel?: (label: LabelInput) => Promise<ManagedLabel>;
  enrichMemory?: EnrichMemoryProvider;
  recordEnrichmentAttemptStarted?: (attempt: EnrichmentAttemptStarted) => Promise<void>;
  recordEnrichmentAttemptSucceeded?: (attempt: EnrichmentAttemptSucceeded) => Promise<void>;
  recordEnrichmentAttemptFailed?: (attempt: EnrichmentAttemptFailed) => Promise<void>;
  generateId?: () => string;
  appOrigin?: string;
};

type ResolvedMemoriesMcpDependencies = {
  findCard: (id: string) => Promise<Card | null>;
  listCards: () => Promise<Card[]>;
  listLabels: () => Promise<ManagedLabel[]>;
  insertCard: (card: CardInput) => Promise<Card>;
  insertAutoPlacedCard: (
    card: Omit<CardInput, "position">,
    computePosition: (existingCards: Card[]) => CardInput["position"],
  ) => Promise<Card>;
  patchCard: (id: string, changes: PartialCardChanges) => Promise<Card | null>;
  createLabel: (label: LabelInput) => Promise<ManagedLabel>;
  enrichMemory: EnrichMemoryProvider;
  recordEnrichmentAttemptStarted: (attempt: EnrichmentAttemptStarted) => Promise<void>;
  recordEnrichmentAttemptSucceeded: (attempt: EnrichmentAttemptSucceeded) => Promise<void>;
  recordEnrichmentAttemptFailed: (attempt: EnrichmentAttemptFailed) => Promise<void>;
  generateId: () => string;
  resolveOrigin: () => string;
};

function resolveDependencies(deps: MemoriesMcpDependencies): ResolvedMemoriesMcpDependencies {
  const listCards = deps.listCards ?? (() => listCardsFromDatabase());
  const findCard =
    deps.findCard ??
    (deps.listCards
      ? async (id: string) => (await listCards()).find((item) => item.id === id) ?? null
      : (id: string) => findCardInDatabase(id));
  const listLabels = deps.listLabels ?? (() => listLabelsFromDatabase());
  const insertCard = deps.insertCard ?? insertCardInDatabase;
  const updateCard = deps.updateCard ?? updateCardInDatabase;
  const createLabel = deps.createLabel ?? createLabelInDatabase;
  const enrichMemory = deps.enrichMemory ?? enrichMemoryWithProvider;
  const recordEnrichmentAttemptStarted =
    deps.recordEnrichmentAttemptStarted ?? recordEnrichmentAttemptStartedInDatabase;
  const recordEnrichmentAttemptSucceeded =
    deps.recordEnrichmentAttemptSucceeded ?? recordEnrichmentAttemptSucceededInDatabase;
  const recordEnrichmentAttemptFailed =
    deps.recordEnrichmentAttemptFailed ?? recordEnrichmentAttemptFailedInDatabase;
  const generateId = deps.generateId ?? randomUUID;

  const placementLock = createMutex();
  const patchLock = createMutex();

  const insertAutoPlacedCard: ResolvedMemoriesMcpDependencies["insertAutoPlacedCard"] =
    deps.insertAutoPlacedCard ??
    (deps.insertCard || deps.listCards
      ? (card, computePosition) =>
          placementLock(async () => {
            const existingCards = await listCards();
            const input = cardInputSchema.parse({
              ...card,
              position: computePosition(existingCards),
            });
            return insertCard(input);
          })
      : insertAutoPlacedCardInDatabase);

  const patchCard: ResolvedMemoriesMcpDependencies["patchCard"] =
    deps.patchCard ??
    (deps.updateCard || deps.findCard || deps.listCards
      ? async (id, changes) => {
          if ((changes.tags === undefined) === (changes.topics === undefined)) {
            const parsed = cardChangesSchema.safeParse(changes);
            if (!parsed.success) {
              throw new CardValidationError(
                parsed.error.issues[0]?.message ?? "Invalid card update.",
              );
            }
            return updateCard(id, parsed.data);
          }

          return patchLock(async () => {
            const existing = await findCard(id);
            if (!existing) return null;

            const parsed = cardChangesSchema.safeParse({
              ...changes,
              tags: changes.tags ?? existing.tags,
              topics: changes.topics ?? existing.topics,
            });
            if (!parsed.success) {
              throw new CardValidationError(
                parsed.error.issues[0]?.message ?? "Invalid card update.",
              );
            }
            return updateCard(id, parsed.data);
          });
        }
      : patchCardInDatabase);

  return {
    findCard,
    listCards,
    listLabels,
    insertCard,
    insertAutoPlacedCard,
    patchCard,
    createLabel,
    enrichMemory,
    recordEnrichmentAttemptStarted,
    recordEnrichmentAttemptSucceeded,
    recordEnrichmentAttemptFailed,
    generateId,
    resolveOrigin: () => deps.appOrigin ?? defaultAppOrigin(),
  };
}

/**
 * Constructs a fresh stateless MCP server exposing Pile of Memories' read and
 * reversible write tools. Hard deletes (`removeCard`, `deleteLabel`) are
 * intentionally omitted; archiving via `update_memory` is the reversible path.
 */
export function createMemoriesMcpServer(deps: MemoriesMcpDependencies = {}): McpServer {
  return buildMemoriesMcpServer(resolveDependencies(deps));
}

function buildMemoriesMcpServer(deps: ResolvedMemoriesMcpDependencies): McpServer {
  const {
    findCard,
    listCards,
    listLabels,
    insertCard,
    insertAutoPlacedCard,
    patchCard,
    createLabel,
    enrichMemory,
    recordEnrichmentAttemptStarted,
    recordEnrichmentAttemptSucceeded,
    recordEnrichmentAttemptFailed,
    generateId,
    resolveOrigin,
  } = deps;

  async function runServerEnrichment(raw: {
    description: string;
    title?: string;
    kind?: CardKind;
    sourceIds?: string[];
  }): Promise<
    | { ok: true; output: EnrichmentOutput; vocabulary: ManagedLabel[] }
    | { ok: false; message: string }
  > {
    const parsed = enrichmentInputSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        message: parsed.error.issues[0]?.message ?? "Invalid enrichment input.",
      };
    }

    const vocabulary = await listLabels();
    const attemptId = randomUUID();
    const started = buildAttemptStarted(attemptId, parsed.data, vocabulary);
    void recordEnrichmentAttemptStarted(started).catch(() =>
      reportAnalyticsFailure("record_attempt_started"),
    );

    let execution: EnrichmentExecution;
    try {
      const sourceIds =
        parsed.data.sourceIds ??
        extractLinkedMemoryIds(parsed.data.description, resolveOrigin()).slice(
          0,
          MAX_ENRICHMENT_SOURCES,
        );
      const sources = sourceIds.length ? await listCards() : [];
      const sourceContext = sources
        .filter((card) => sourceIds.includes(card.id))
        .map(({ title, body, tags, topics }) => ({
          title,
          body: body.slice(0, 2_000),
          tags,
          topics,
        }));

      execution = await withDeadline(
        enrichMemory({ ...parsed.data, sourceContext }, vocabulary),
        ENRICHMENT_DEADLINE_MS,
        () =>
          new EnrichmentExecutionError(
            "provider_timeout",
            ENRICHMENT_DEADLINE_MS,
            EMPTY_ENRICHMENT_USAGE,
          ),
      );
    } catch (caught) {
      const failure =
        caught instanceof EnrichmentExecutionError
          ? caught
          : new EnrichmentExecutionError("unknown", 0, EMPTY_ENRICHMENT_USAGE);
      void recordEnrichmentAttemptFailed({
        ...started,
        errorCode: failure.errorCode,
        latencyMs: failure.latencyMs,
        usage: failure.usage,
      }).catch(() => reportAnalyticsFailure("record_attempt_failed"));
      return {
        ok: false,
        message:
          "AI enrichment is unavailable right now. Retry or pass title, kind, tags, and topics directly to create_memory.",
      };
    }

    try {
      const succeeded = buildAttemptSucceeded(started, vocabulary, execution.output, execution);
      if (!hasAnalyticsFingerprintKey()) reportAnalyticsFailure("fingerprint_key_missing");
      void recordEnrichmentAttemptSucceeded(succeeded).catch(() =>
        reportAnalyticsFailure("record_attempt_succeeded"),
      );
    } catch {
      reportAnalyticsFailure("build_attempt_succeeded");
    }

    return { ok: true, output: execution.output, vocabulary };
  }

  const server = new McpServer(
    { name: "pile-of-memories", version: "1.0.0" },
    {
      instructions:
        "Personal spatial memory board storing markdown cards (memory, idea, note) organized with managed tags and topics. Each memory includes a direct board `url` (?memory=<id>), outgoing `linkedMemories`, incoming `backlinks`, and referenced `labelDetails`. Use `get_memory` (or `list_memories` with `includeNearby: true`) to also see spatially nearby cards on the canvas. To capture raw text using the board's own AI title/tag/topic pipeline, either preview first with `enrich_memory` then call `create_memory`, or call `create_memory` directly with `autoEnrich: true`. Check `list_labels` before assigning manual tags or topics, or add new vocabulary with `create_label`. Hard deletes are not exposed; archive cards with `update_memory({ id, archived: true })`.",
    },
  );

  server.registerTool(
    "list_memories",
    {
      title: "List memories",
      description:
        "List memory cards filtered by kind, tags, topics, archived status, and text query, with sorting, pagination, direct board URLs, internal linkedMemories/backlinks, optional spatial nearbyMemories, and definitions for referenced labels.",
      inputSchema: listMemoriesInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: requireReadScope,
    },
    async (args, ctx) => {
      const denied = assertScope(ctx, MCP_READ_SCOPE);
      if (denied) return errorResult(denied);

      const archivedMode = args.archived ?? "false";
      const sort: MemoryListSettings["sort"] = args.sort ?? "updated-desc";
      const limit = args.limit ?? 50;
      const offset = args.offset ?? 0;
      const normalizedQuery = args.query?.trim().toLowerCase() ?? "";
      const wantedTags = new Set(
        (args.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean),
      );
      const wantedTopics = new Set(
        (args.topics ?? []).map((topic) => topic.trim().toLowerCase()).filter(Boolean),
      );

      const [allCards, vocabulary] = await Promise.all([listCards(), listLabels()]);
      let cards = allCards;

      if (archivedMode === "false") {
        cards = cards.filter((card) => !card.archived);
      } else if (archivedMode === "true") {
        cards = cards.filter((card) => card.archived);
      }

      if (wantedTags.size > 0) {
        cards = cards.filter((card) => card.tags.some((tag) => wantedTags.has(tag.toLowerCase())));
      }

      if (wantedTopics.size > 0) {
        cards = cards.filter((card) =>
          card.topics.some((topic) => wantedTopics.has(topic.toLowerCase())),
        );
      }

      if (normalizedQuery) {
        cards = cards.filter(
          (card) =>
            card.title.toLowerCase().includes(normalizedQuery) ||
            card.body.toLowerCase().includes(normalizedQuery),
        );
      }

      const sorted = sortAndFilterCards(cards, {
        sort,
        kinds: args.kinds ?? [],
        tags: [],
      });
      const page = sorted.slice(offset, offset + limit);
      const origin = resolveOrigin();
      const graph = buildLinkGraph(allCards, origin);
      const nearbyLimit = args.includeNearby ? DEFAULT_NEARBY_LIMIT : undefined;

      return jsonTextResult({
        total: sorted.length,
        count: page.length,
        offset,
        limit,
        memories: page.map((card) =>
          attachMemoryContext(card, allCards, graph, origin, nearbyLimit),
        ),
        labelDetails: resolveLabelDetails(page, vocabulary),
      });
    },
  );

  server.registerTool(
    "get_memory",
    {
      title: "Get memory",
      description:
        "Fetch a single memory card by UUID with full markdown body, direct board URL, external links, internal linkedMemories and backlinks, spatially nearbyMemories on the canvas, and definitions for its tags and topics.",
      inputSchema: getMemoryInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: requireReadScope,
    },
    async ({ id, nearbyLimit }, ctx) => {
      const denied = assertScope(ctx, MCP_READ_SCOPE);
      if (denied) return errorResult(denied);

      const card = await findCard(id);
      if (!card) {
        return errorResult(`Memory card ${id} was not found.`);
      }

      const [allCards, vocabulary] = await Promise.all([listCards(), listLabels()]);
      const origin = resolveOrigin();
      const graph = buildLinkGraph(allCards, origin);
      return jsonTextResult({
        memory: attachMemoryContext(
          card,
          allCards,
          graph,
          origin,
          nearbyLimit ?? DEFAULT_NEARBY_LIMIT,
        ),
        labelDetails: resolveLabelDetails([card], vocabulary),
      });
    },
  );

  server.registerTool(
    "list_labels",
    {
      title: "List managed labels",
      description:
        "List managed vocabulary labels (tags and topics) with descriptions and usage counts so cards reuse existing labels.",
      inputSchema: listLabelsInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: requireReadScope,
    },
    async ({ kind }, ctx) => {
      const denied = assertScope(ctx, MCP_READ_SCOPE);
      if (denied) return errorResult(denied);

      let labels = await listLabels();
      if (kind) {
        labels = labels.filter((label) => label.kind === kind);
      }
      return jsonTextResult({ count: labels.length, labels });
    },
  );

  server.registerTool(
    "enrich_memory",
    {
      title: "Enrich memory draft",
      description:
        "Preview the board's AI enrichment pipeline on raw memory text without saving. Returns suggested title, kind, tags, and topics from the managed vocabulary (plus definitions for the suggested labels) so you can review or tweak before calling create_memory.",
      inputSchema: enrichMemoryInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      scopeChallenge: requireReadScope,
    },
    async (args, ctx) => {
      const denied = assertScope(ctx, MCP_READ_SCOPE);
      if (denied) return errorResult(denied);

      const enriched = await runServerEnrichment({
        description: args.body,
        ...(args.title !== undefined && { title: args.title }),
        ...(args.kind !== undefined && { kind: args.kind }),
        ...(args.sourceIds !== undefined && { sourceIds: args.sourceIds }),
      });
      if (!enriched.ok) {
        return errorResult(enriched.message);
      }

      const { output, vocabulary } = enriched;
      const syntheticCard = { tags: output.tags, topics: output.topics } as Card;
      return jsonTextResult({
        ...output,
        labelDetails: resolveLabelDetails([syntheticCard], vocabulary),
      });
    },
  );

  server.registerTool(
    "create_memory",
    {
      title: "Create memory",
      description:
        "Create a new memory, idea, or note card on the board. Automatically places the card near related cards without overlap when position is omitted. Set autoEnrich: true to run the server's AI enrichment pipeline on body (generating title, kind, tags, and topics from the managed vocabulary; explicit fields override generated values).",
      inputSchema: createMemoryInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      scopeChallenge: requireWriteScope,
    },
    async (args, ctx) => {
      const denied = assertScope(ctx, MCP_WRITE_SCOPE);
      if (denied) return errorResult(denied);

      let title = args.title;
      let kind = args.kind;
      let rawTags = args.tags;
      let rawTopics = args.topics;

      if (args.autoEnrich) {
        const enriched = await runServerEnrichment({
          description: args.body ?? "",
          ...(args.title !== undefined && { title: args.title }),
          ...(args.kind !== undefined && { kind: args.kind }),
          ...(args.sourceIds !== undefined && { sourceIds: args.sourceIds }),
        });
        if (!enriched.ok) {
          return errorResult(enriched.message);
        }
        title = title?.trim() ? title : enriched.output.title;
        kind = kind ?? enriched.output.kind;
        rawTags = rawTags ?? enriched.output.tags;
        rawTopics = rawTopics ?? enriched.output.topics;
      } else if (!title?.trim()) {
        return errorResult(
          "Provide a non-empty title, or set autoEnrich: true with a non-empty body to generate title, kind, tags, and topics automatically.",
        );
      }

      const parsed = cardInputSchema.safeParse({
        id: generateId(),
        kind: kind ?? "memory",
        title,
        body: args.body ?? "",
        position: args.position ?? { x: 0, y: 0 },
        tags: rawTags ?? [],
        topics: rawTopics ?? [],
        archived: args.archived ?? false,
      });

      if (!parsed.success) {
        return errorResult(parsed.error.issues[0]?.message ?? "Invalid memory card input.");
      }

      try {
        let created: Card;
        if (args.position !== undefined) {
          created = await insertCard(parsed.data);
        } else {
          const { position: _placeholder, ...cardWithoutPosition } = parsed.data;
          created = await insertAutoPlacedCard(cardWithoutPosition, (existingCards) =>
            computeNextPosition(
              existingCards,
              cardWithoutPosition.tags,
              cardWithoutPosition.topics,
            ),
          );
        }
        return jsonTextResult({
          memory: { ...created, url: memoryUrl(resolveOrigin(), created.id) },
          ...(args.autoEnrich ? { enriched: true } : {}),
        });
      } catch (error) {
        if (databaseErrorCode(error) === "23503") {
          return errorResult(
            "One or more tags or topics do not exist in the managed vocabulary. Call list_labels to inspect existing labels or create_label to add new ones first.",
          );
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "update_memory",
    {
      title: "Update memory",
      description:
        "Patch title, body, kind, tags, topics, and/or archived flag on an existing memory card.",
      inputSchema: updateMemoryInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: requireWriteScope,
    },
    async (args, ctx) => {
      const denied = assertScope(ctx, MCP_WRITE_SCOPE);
      if (denied) return errorResult(denied);

      const hasChanges =
        args.title !== undefined ||
        args.body !== undefined ||
        args.kind !== undefined ||
        args.tags !== undefined ||
        args.topics !== undefined ||
        args.archived !== undefined;

      if (!hasChanges) {
        return errorResult(
          "Provide at least one field to update: title, body, kind, tags, topics, or archived.",
        );
      }

      const patch: PartialCardChanges = {
        ...(args.title !== undefined && { title: args.title }),
        ...(args.body !== undefined && { body: args.body }),
        ...(args.kind !== undefined && { kind: args.kind }),
        ...(args.tags !== undefined && { tags: args.tags }),
        ...(args.topics !== undefined && { topics: args.topics }),
        ...(args.archived !== undefined && { archived: args.archived }),
      };

      try {
        const updated = await patchCard(args.id, patch);
        if (!updated) {
          return errorResult(`Memory card ${args.id} was not found.`);
        }
        return jsonTextResult({
          memory: { ...updated, url: memoryUrl(resolveOrigin(), updated.id) },
        });
      } catch (error) {
        if (error instanceof CardValidationError) {
          return errorResult(error.message);
        }
        if (databaseErrorCode(error) === "23503") {
          return errorResult(
            "One or more tags or topics do not exist in the managed vocabulary. Call list_labels to inspect existing labels or create_label to add new ones first.",
          );
        }
        throw error;
      }
    },
  );

  server.registerTool(
    "create_label",
    {
      title: "Create managed label",
      description: "Add a new managed tag or topic to the board vocabulary.",
      inputSchema: createLabelInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      scopeChallenge: requireWriteScope,
    },
    async (args, ctx) => {
      const denied = assertScope(ctx, MCP_WRITE_SCOPE);
      if (denied) return errorResult(denied);

      const parsed = labelInputSchema.safeParse({
        name: args.name,
        kind: args.kind,
        description: args.description ?? "",
      });

      if (!parsed.success) {
        return errorResult(parsed.error.issues[0]?.message ?? "Invalid label input.");
      }

      try {
        const created = await createLabel(parsed.data);
        return jsonTextResult({ label: created });
      } catch (error) {
        if (databaseErrorCode(error) === "23505") {
          return errorResult(
            `A tag or topic named "${parsed.data.name}" already exists. Reuse it or choose a different name.`,
          );
        }
        throw error;
      }
    },
  );

  return server;
}

/**
 * Creates a stateless web-standard MCP HTTP handler serving both 2026-07-28
 * per-request exchanges and 2025 Streamable HTTP traffic.
 */
export function createMemoriesMcpHandler(deps: MemoriesMcpDependencies = {}): McpHttpHandler {
  const resolved = resolveDependencies(deps);
  return createMcpHandler(() => buildMemoriesMcpServer(resolved), { legacy: "stateless" });
}

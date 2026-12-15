import { randomUUID } from "node:crypto";
import {
  createMcpHandler,
  McpServer,
  requireScopes,
  type McpHttpHandler,
  type ScopeChallengeHandler,
  type ServerContext,
} from "@modelcontextprotocol/server";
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
  type MemoryListSettings,
} from "#lib/card.js";
import { findClusterPosition } from "#lib/cluster-layout.js";
import {
  labelInputSchema,
  labelKindSchema,
  MAX_LABEL_DESCRIPTION_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_LABELS,
  type LabelInput,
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
  updateCard as updateCardInDatabase,
  type PartialCardChanges,
} from "./database.js";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE } from "./mcp-auth.js";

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
});

const getMemoryInput = z.object({
  id: cardIdSchema.describe("UUIDv4 of the memory card to fetch."),
});

const listLabelsInput = z.object({
  kind: labelKindSchema
    .optional()
    .describe('Optional filter: "tag" or "topic". Omit to return all managed labels.'),
});

const createMemoryInput = z.object({
  title: z.string().min(1).describe("Card title."),
  body: z.string().optional().describe("Markdown body text (default: empty string)."),
  kind: cardKindSchema.optional().describe('Card kind: "memory" (default), "idea", or "note".'),
  tags: rawLabelsArraySchema
    .optional()
    .describe("Existing managed tag names (check list_labels or create with create_label first)."),
  topics: rawLabelsArraySchema
    .optional()
    .describe(
      "Existing managed topic names (check list_labels or create with create_label first).",
    ),
  archived: z.boolean().optional().describe("Whether the card starts archived (default: false)."),
  position: positionInputSchema
    .optional()
    .describe("Optional canvas { x, y }. Omit to auto-place near similar cards without overlap."),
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
  generateId?: () => string;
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
  generateId: () => string;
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
    generateId,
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
    generateId,
  } = deps;

  const server = new McpServer(
    { name: "pile-of-memories", version: "1.0.0" },
    {
      instructions:
        "Personal spatial memory board storing markdown cards (memory, idea, note) organized with managed tags and topics. Check list_labels before assigning tags or topics, or add new vocabulary with create_label. Hard deletes are not exposed; archive cards with update_memory({ id, archived: true }).",
    },
  );

  server.registerTool(
    "list_memories",
    {
      title: "List memories",
      description:
        "List memory cards filtered by kind, tags, topics, archived status, and text query, with sorting and pagination.",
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

      let cards = await listCards();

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

      return jsonTextResult({
        total: sorted.length,
        count: page.length,
        offset,
        limit,
        memories: page,
      });
    },
  );

  server.registerTool(
    "get_memory",
    {
      title: "Get memory",
      description:
        "Fetch a single memory card by UUID with full markdown body, links, tags, topics, and position.",
      inputSchema: getMemoryInput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      scopeChallenge: requireReadScope,
    },
    async ({ id }, ctx) => {
      const denied = assertScope(ctx, MCP_READ_SCOPE);
      if (denied) return errorResult(denied);

      const card = await findCard(id);
      if (!card) {
        return errorResult(`Memory card ${id} was not found.`);
      }
      return jsonTextResult({ memory: card });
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
    "create_memory",
    {
      title: "Create memory",
      description:
        "Create a new memory, idea, or note card on the board. Automatically places the card near related cards without overlap when position is omitted.",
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

      const rawTags = args.tags ?? [];
      const rawTopics = args.topics ?? [];

      const parsed = cardInputSchema.safeParse({
        id: generateId(),
        kind: args.kind ?? "memory",
        title: args.title,
        body: args.body ?? "",
        position: args.position ?? { x: 0, y: 0 },
        tags: rawTags,
        topics: rawTopics,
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
        return jsonTextResult({ memory: created });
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
        return jsonTextResult({ memory: updated });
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

import * as z from "zod";
import { explorationOriginSchema } from "./exploration-analytics.ts";
import { canonicalizeLabels, labelSchema, labelsSchema, MAX_LABELS } from "./labels.ts";
import { httpUrlSchema } from "./markdown.ts";

export const cardIdSchema = z.uuidv4();
export const cardKindSchema = z.enum(["memory", "idea", "note"]);
export type CardKind = z.infer<typeof cardKindSchema>;
export const cardKindLabels = { memory: "Memory", idea: "Idea", note: "Note" };

const positionSchema = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();

export const cardInputSchema = z
  .object({
    id: cardIdSchema,
    kind: cardKindSchema.default("memory"),
    title: z.string().trim().min(1),
    body: z.string(),
    position: positionSchema,
    tags: labelsSchema,
    topics: labelsSchema,
    archived: z.boolean(),
  })
  .strict()
  .refine(({ tags, topics }) => tags.length + topics.length <= MAX_LABELS, {
    message: "Too many labels",
    path: ["tags"],
  });

export type CardInput = z.infer<typeof cardInputSchema>;
export const cardSchema = z.object({
  ...cardInputSchema.shape,
  links: z.array(httpUrlSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Card = z.infer<typeof cardSchema>;

export const memoryListSettingsSchema = z
  .object({
    sort: z.enum([
      "updated-desc",
      "updated-asc",
      "created-desc",
      "created-asc",
      "title-asc",
      "title-desc",
    ]),
    kinds: z.array(cardKindSchema).default([]),
    themeIds: z.array(z.uuid()).default([]),
    // A selection can span more labels than a single memory can hold.
    tags: z.array(labelSchema).transform(canonicalizeLabels),
  })
  .strict();
export type MemoryListSettings = z.infer<typeof memoryListSettingsSchema>;

// A catalog search should not return every label that happens to share a card
// with the label being looked up.
export function findMemoriesByText(cards: Card[], search: string): Card[] {
  const term = search.trim().toLowerCase();
  if (!term) return [];
  return cards.filter(
    (card) => card.title.toLowerCase().includes(term) || card.body.toLowerCase().includes(term),
  );
}

export function sortAndFilterCards(
  cards: Card[],
  settings: Pick<MemoryListSettings, "sort" | "kinds" | "tags">,
  search = "",
): Card[] {
  const query = search.trim().toLowerCase();
  const selectedKinds = new Set(settings.kinds);
  const selectedTags = new Set(settings.tags.map((tag) => tag.toLowerCase()));
  const filtered = cards.filter(
    (card) =>
      (selectedKinds.size === 0 || selectedKinds.has(card.kind)) &&
      (selectedTags.size === 0 ||
        [...card.tags, ...card.topics].some((tag) => selectedTags.has(tag.toLowerCase()))) &&
      (!query ||
        [card.title, card.body, ...card.tags, ...card.topics].some((text) =>
          text.toLowerCase().includes(query),
        )),
  );

  return filtered.toSorted((a, b) => {
    switch (settings.sort) {
      case "updated-desc":
        return b.updatedAt.localeCompare(a.updatedAt);
      case "updated-asc":
        return a.updatedAt.localeCompare(b.updatedAt);
      case "created-desc":
        return b.createdAt.localeCompare(a.createdAt);
      case "created-asc":
        return a.createdAt.localeCompare(b.createdAt);
      case "title-desc":
        return b.title.localeCompare(a.title);
      default:
        return a.title.localeCompare(b.title);
    }
  });
}

export const cardChangesSchema = z
  .object({
    ...cardInputSchema.shape,
    kind: cardKindSchema,
  })
  .omit({ id: true })
  .partial()
  .strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "At least one card change is required",
  })
  .refine((value) => (value.tags === undefined) === (value.topics === undefined), {
    message: "Tags and topics must be supplied together",
    path: ["tags"],
  })
  .refine((value) => (value.tags?.length ?? 0) + (value.topics?.length ?? 0) <= MAX_LABELS, {
    message: "Too many labels",
    path: ["tags"],
  });

export type CardChanges = z.infer<typeof cardChangesSchema>;

export function validDatabaseText(value: string) {
  return !value.includes("\0") && value.isWellFormed();
}

export const captureInputSchema = z.strictObject({
  id: cardIdSchema,
  // Preserve Markdown indentation, line breaks and trailing spaces verbatim.
  body: z
    .string()
    .max(8000)
    .refine((body) => !!body.trim() && validDatabaseText(body)),
  position: positionSchema,
  title: z.string().trim().min(1).max(80).refine(validDatabaseText).optional(),
  kind: cardKindSchema.optional(),
  sourceIds: z.array(cardIdSchema).max(8).optional(),
  exploration: explorationOriginSchema.optional(),
});
export type CaptureInput = z.infer<typeof captureInputSchema>;

export const updateCardCommandSchema = z
  .object({
    id: cardIdSchema,
    changes: cardChangesSchema,
  })
  .strict();

export const updateCardFormSchema = updateCardCommandSchema.safeExtend({
  changes: cardChangesSchema.safeExtend({
    tags: labelsSchema.default([]),
    topics: labelsSchema.default([]),
  }),
});
export type UpdateCardFormInput = z.input<typeof updateCardFormSchema>;

export const deleteCardCommandSchema = z.object({ id: cardIdSchema }).strict();

const cardPositionUpdateSchema = z.object({ id: cardIdSchema, position: positionSchema }).strict();

export const updateCardPositionsCommandSchema = z
  .object({
    positions: z.array(cardPositionUpdateSchema).min(1),
    expectedBoard: z.array(cardPositionUpdateSchema).min(1).optional(),
  })
  .strict()
  .refine(({ positions }) => new Set(positions.map(({ id }) => id)).size === positions.length, {
    message: "Card IDs must be unique",
    path: ["positions"],
  });

export type CardPositionUpdate = z.infer<typeof cardPositionUpdateSchema>;

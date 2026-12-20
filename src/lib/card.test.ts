import { describe, expect, it } from "vite-plus/test";
import { MAX_LABELS } from "./labels";
import {
  cardChangesSchema,
  cardIdSchema,
  cardInputSchema,
  captureInputSchema,
  updateCardFormSchema,
  deleteCardCommandSchema,
  memoryListSettingsSchema,
  sortAndFilterCards,
  type Card,
  updateCardCommandSchema,
  updateCardPositionsCommandSchema,
} from "./card";

const CARD_ID = "00000000-0000-4000-8000-000000000001";
const validCard = {
  kind: "memory" as const,
  id: CARD_ID,
  title: "  Capture this  ",
  body: "Read [the reference](https://example.com/docs).",
  position: { x: 12, y: -4 },
  tags: [" job ", "Concept"],
  topics: ["CSS", "css"],
  archived: false,
};

describe("card creation validation", () => {
  it("normalizes titles and labels without writing derived links", () => {
    expect(cardInputSchema.safeParse(validCard)).toEqual({
      success: true,
      data: {
        ...validCard,
        title: "Capture this",
        tags: ["job", "Concept"],
        topics: ["CSS"],
      },
    });
  });

  it.each([
    ["unknown properties", { ...validCard, privateField: "nope" }],
    ["derived links", { ...validCard, links: ["https://example.com/docs"] }],
    ["invalid UUIDs", { ...validCard, id: "card-1" }],
    ["empty titles", { ...validCard, title: "   " }],
    ["non-finite positions", { ...validCard, position: { x: Number.POSITIVE_INFINITY, y: 0 } }],
    ["overlong labels", { ...validCard, tags: ["x".repeat(41)] }],
  ])("rejects %s", (_case, input) => {
    expect(cardInputSchema.safeParse(input).success).toBe(false);
  });

  it("accepts only capture fields and preserves the exact Markdown", () => {
    const input = { id: CARD_ID, position: validCard.position, body: "    code  \n" };
    expect(captureInputSchema.parse(input)).toEqual(input);
    expect(cardIdSchema.safeParse(CARD_ID).success).toBe(true);
    for (const change of [
      { id: "invalid" },
      { body: "  " },
      { body: "x".repeat(8001) },
      { body: "\0" },
      { title: " " },
      { title: "\0" },
      { tags: ["Project"] },
      { topics: ["CSS"] },
      { position: { x: Infinity, y: 0 } },
      { sourceIds: ["unknown"] },
      { attempts: 1 },
      { archived: false },
      { creation: { resultSource: "ai" } },
    ]) {
      expect(captureInputSchema.safeParse({ ...input, ...change }).success).toBe(false);
    }
    const tags = Array.from({ length: 101 }, (_, index) => `Tag ${index}`);
    const topics = Array.from({ length: 100 }, (_, index) => `Topic ${index}`);
    expect(updateCardFormSchema.safeParse({ id: CARD_ID, changes: { tags, topics } }).success).toBe(
      false,
    );
  });
});

describe("card change validation", () => {
  it("normalizes content changes without writing derived links", () => {
    expect(
      cardChangesSchema.safeParse({
        title: "  Updated  ",
        body: "Visit https://example.org.",
        tags: ["Personal development", "Svelte"],
        topics: ["CSS"],
        archived: true,
      }),
    ).toEqual({
      success: true,
      data: {
        title: "Updated",
        body: "Visit https://example.org.",
        tags: ["Personal development", "Svelte"],
        topics: ["CSS"],
        archived: true,
      },
    });
  });

  it.each([
    ["empty patches", {}],
    ["unknown properties", { title: "Updated", extra: true }],
    ["non-finite positions", { position: { x: Number.NaN, y: 0 } }],
    ["empty titles", { title: "  " }],
    ["tags without topics", { tags: ["Job"] }],
    ["topics without tags", { topics: ["CSS"] }],
    ["derived links", { body: "https://example.com", links: ["https://example.com"] }],
    ["card IDs in patches", { id: CARD_ID, title: "Updated" }],
    ["undefined-only patches", { kind: undefined }],
  ])("rejects %s", (_case, changes) => {
    expect(cardChangesSchema.safeParse(changes).success).toBe(false);
  });

  it("accepts archive-only changes and validates remote command IDs", () => {
    expect(cardChangesSchema.safeParse({ archived: false })).toEqual({
      success: true,
      data: { archived: false },
    });
    expect(
      updateCardCommandSchema.safeParse({ id: CARD_ID, changes: { archived: true } }).success,
    ).toBe(true);
    expect(
      updateCardCommandSchema.safeParse({ id: "invalid", changes: { archived: true } }).success,
    ).toBe(false);
    expect(deleteCardCommandSchema.safeParse({ id: CARD_ID }).success).toBe(true);
    expect(deleteCardCommandSchema.safeParse({ id: CARD_ID, extra: true }).success).toBe(false);
  });

  it("keeps omitted fields out of patches and enforces the combined label limit", () => {
    expect(cardChangesSchema.parse({ title: " Updated " })).toEqual({ title: "Updated" });
    const tags = Array.from({ length: 100 }, (_, index) => `Tag ${index}`);
    const topics = Array.from({ length: 100 }, (_, index) => `Topic ${index}`);
    expect(cardChangesSchema.parse({ tags, topics })).toEqual({ tags, topics });
    expect(cardChangesSchema.safeParse({ tags: [...tags, "Extra"], topics }).success).toBe(false);
  });

  it("accepts reorganizations with more than 200 changed cards", () => {
    const positions = Array.from({ length: 501 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      position: { x: index * 10, y: -index },
    }));
    expect(updateCardPositionsCommandSchema.parse({ positions }).positions).toEqual(positions);
    expect(
      updateCardPositionsCommandSchema.safeParse({
        positions: [...positions, positions[0]],
      }).success,
    ).toBe(false);
    expect(
      updateCardPositionsCommandSchema.safeParse({
        positions: positions.map((entry, index) =>
          index === 0 ? { ...entry, position: { x: Infinity, y: 0 } } : entry,
        ),
      }).success,
    ).toBe(false);
  });

  it("validates position batches before database work", () => {
    const position = { x: 1, y: 2 };
    expect(
      updateCardPositionsCommandSchema.safeParse({ positions: [{ id: CARD_ID, position }] })
        .success,
    ).toBe(true);
    expect(updateCardPositionsCommandSchema.safeParse({ positions: [] }).success).toBe(false);
    expect(
      updateCardPositionsCommandSchema.safeParse({
        positions: [
          { id: CARD_ID, position },
          { id: CARD_ID, position: { x: 3, y: 4 } },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("memory list", () => {
  const cards: Card[] = [
    {
      ...validCard,
      title: "Beta",
      kind: "note" as const,
      tags: ["Job"],
      topics: [],
      links: ["https://example.com/docs"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
    },
    {
      ...validCard,
      id: "00000000-0000-4000-8000-000000000002",
      title: "Alpha",
      tags: ["Project"],
      topics: ["CSS"],
      links: ["https://example.com/docs"],
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    },
  ];

  it("validates settings, matches any selected tag, and sorts the result", () => {
    const settings = memoryListSettingsSchema.parse({
      sort: "title-asc",
      tags: ["job", "css"],
    });

    expect(sortAndFilterCards(cards, settings).map(({ title }) => title)).toEqual([
      "Alpha",
      "Beta",
    ]);
    expect(memoryListSettingsSchema.safeParse({ sort: "random", tags: [] }).success).toBe(false);
  });

  it("accepts a selection across many cards without relaxing the limit on one card", () => {
    const tags = Array.from({ length: MAX_LABELS + 1 }, (_, i) => `Topic ${i}`);
    const settings = memoryListSettingsSchema.parse({ sort: "title-asc", tags });
    expect(settings.tags).toEqual(tags);
    expect(cardInputSchema.safeParse({ ...validCard, tags }).success).toBe(false);
  });

  it("searches titles, Markdown, tags and topics as literal text alongside filters and sorting", () => {
    const settings = memoryListSettingsSchema.parse({ sort: "title-asc", tags: [] });
    const results = (text: string) => sortAndFilterCards(cards, settings, text);
    expect(results("  bETA ")).toEqual([cards[0]]);
    expect(results("Job")).toEqual([cards[0]]);
    expect(results("css")).toEqual([cards[1]]);
    expect(results("[the reference]")).toEqual([cards[1], cards[0]]);
    expect(results(".*")).toEqual([]);
    expect(results("   ")).toEqual([cards[1], cards[0]]);
    expect(sortAndFilterCards(cards, { ...settings, kinds: ["note"] }, "reference")).toEqual([
      cards[0],
    ]);
    expect(sortAndFilterCards(cards, { ...settings, tags: ["css"] }, "Beta")).toEqual([]);
  });

  it("matches any selected kind and defaults to no kind filter", () => {
    expect(
      sortAndFilterCards(cards, { sort: "title-asc", kinds: ["note"], tags: [] }).map(
        ({ title }) => title,
      ),
    ).toEqual(["Beta"]);
    expect(
      sortAndFilterCards(cards, { sort: "title-asc", kinds: [], tags: [] }).map(
        ({ title }) => title,
      ),
    ).toEqual(["Alpha", "Beta"]);
  });
});

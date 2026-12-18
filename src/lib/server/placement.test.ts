import { describe, expect, it } from "vite-plus/test";
import type { Card } from "#lib/card.js";
import { CARD_GAP } from "#lib/cluster-layout.js";
import { placeMemory } from "./placement";

const draft = { tags: ["Project"], topics: ["Hosting"] };
const fallback = { x: -1800, y: 1200 };
const card: Card = {
  ...draft,
  id: "00000000-0000-4000-8000-000000000001",
  kind: "memory",
  title: "MCP OAuth notes and other interesting stories about OAuth RFC submissions",
  body: "Lorem ipsum ".repeat(500),
  links: ["https://example.com/"],
  position: { x: 0, y: 0 },
  archived: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("server memory placement", () => {
  it("uses the strongest active match, breaking ties by ID without moving cards", () => {
    const topic = { ...card, tags: ["Other"], topics: ["hosting"] };
    const position = { x: 400, y: 0 };
    const existing = [
      { ...card, id: "archived", archived: true, position },
      { ...card, id: "tag", topics: [], position: fallback },
      { ...topic, id: "tie", position: { x: 4000, y: 0 } },
      topic,
    ];
    const before = structuredClone(existing);
    const placed = placeMemory(existing, draft, fallback);
    expect(Math.hypot(placed.x, placed.y)).toBeLessThan(800);
    expect(placeMemory(existing.toReversed(), draft, fallback)).toEqual(placed);
    expect(existing).toEqual(before);
  });

  it("keeps a clear viewport fallback for unrelated cards, even when archived cards occupy it", () => {
    const archived = { ...card, id: "archived", position: fallback, archived: true };
    expect(placeMemory([], draft, fallback)).toEqual(fallback);
    expect(placeMemory([archived, card], { tags: [], topics: ["Music"] }, fallback)).toEqual(
      fallback,
    );
  });

  it.each([-300, 300])("avoids tall cards on either side of the fallback (y = %i)", (dy) => {
    const position = { x: fallback.x, y: fallback.y + dy };
    const placed = placeMemory([{ ...card, position }], { tags: [], topics: [] }, fallback);
    // Long Markdown and a wrapped title render at over 400px, not the 220px layout default.
    expect(Math.abs(placed.x - position.x)).toBeGreaterThanOrEqual(320 + CARD_GAP);
    expect(Math.hypot(placed.x - fallback.x, placed.y - fallback.y)).toBeLessThan(600);
  });

  it("clears wrapped titles and rows of labels when the only adjacent slots are vertical", () => {
    const tall = {
      ...card,
      title: "WWWWWW ".repeat(11),
      topics: Array.from(
        { length: 6 },
        (_, index) => `Long topic label that wraps in a card ${index}`,
      ),
    };
    const blockers = [-344, 344].map((x) => ({ ...card, id: String(x), position: { x, y: 0 } }));
    const placed = placeMemory([tall, ...blockers], tall, fallback);
    expect(placed.x).toBe(0);
    expect(placed.y).toBeGreaterThanOrEqual(750 + CARD_GAP);
  });
});

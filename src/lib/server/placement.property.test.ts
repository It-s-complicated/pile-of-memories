// A batch of equally related arrivals may spread in any direction. Check the
// space they occupy, without predicting which slot the placement search picks.
import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import fc from "fast-check";
import * as z from "zod";
import type { Card } from "../card";
import { placeMemory } from "./placement";

const anchor = { x: 10_000, y: -200 };
const fallback = { x: 0, y: 0 };
const minimumGap = 24;
const point = z.object({ x: z.number(), y: z.number() });
const step = z.object({ position: point, reversed: point, existing: z.map(z.string(), point) });

// Unrelated long notes can block a slot, but cannot attract an arrival.
// The note at -280 covers the capture point even with a short, one-line title.
const layouts = {
  open: { archived: false, notes: [] },
  sides: { archived: false, notes: [-400, 400].map((dx) => ({ x: anchor.x + dx, y: anchor.y })) },
  alone: { archived: true, notes: [] },
  clear: {
    archived: true,
    notes: [
      { x: 3000, y: 0 },
      { x: 0, y: 3000 },
    ],
  },
  covered: { archived: true, notes: [{ x: 0, y: -280 }] },
};

function memory(id: number, position: Card["position"], tall: boolean, archived = false): Card {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    title: tall ? "WWWWWW ".repeat(11).trim() : "Walk",
    body: tall ? "Along the river. ".repeat(200) : "Along the river",
    kind: "note",
    topics: tall
      ? Array.from({ length: 6 }, (_, i) => `Long topic label that wraps in a card ${i}`)
      : ["Walks along the pier"],
    tags: [],
    links: [],
    archived,
    position,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
  };
}

oracleProperty({
  id: "board.placement",
  owns: [
    "src/lib/server/placement.ts#placeMemory",
    "src/lib/cluster-layout.ts#findClusterPosition",
  ],
  law: {
    statement: "Never move or cover a previous arrival. Only an active match can attract a batch.",
    authority: "GUIDED_MEMORY_PLACEMENT.md, Capture and publication",
    limits: "One group, up to two unrelated notes and seven arrivals. Collapsed cards only.",
  },
  histories: {
    // The first ID is the original memory. Reordering the others changes which
    // already published memory can win a tie, even with identical labels.
    arbitrary: fc.record({
      ids: fc.shuffledSubarray([1, 2, 3, 4, 5, 6, 7, 8], { minLength: 2 }),
      layout: fc.constantFrom("open", "sides", "alone", "clear", "covered"),
      tall: fc.boolean(),
      labelsOnly: fc.boolean(),
    }),
    runs: 60,
    fixedSeeds: [42],
    states: ["archived match", "tall group", "covered capture point"],
    constructed: [
      {
        name: "only unrelated notes near a free capture point",
        enters: ["archived match"],
        build: (base) => ({ ...base, layout: "clear" }),
      },
      {
        name: "long notes with both sides blocked",
        enters: ["tall group"],
        build: (base) => ({ ...base, layout: "sides", tall: true }),
      },
      {
        name: "full Markdown just above the capture point",
        enters: ["covered capture point"],
        build: (base) => ({ ...base, layout: "covered" }),
      },
    ],
    fixed: [
      {
        name: "leftward chain",
        history: { ids: [4, 5, 3, 2, 1], layout: "open", tall: false, labelsOnly: false },
      },
      {
        name: "vertical neighbors",
        history: { ids: [1, 2, 3, 4, 5], layout: "sides", tall: true, labelsOnly: true },
      },
    ],
  },
  resolve({ ids: [first, ...ids], layout, tall, labelsOnly }) {
    const { archived, notes } = layouts[layout];
    const original = memory(first, anchor, tall, archived);
    const neighbors = notes.map((position, i) => ({
      ...memory(9 + i, position, false),
      topics: [],
      body: "Walk\n" + "Along the river. ".repeat(200),
    }));
    const arrivals = ids.map((id) => memory(id, { ...fallback }, tall));
    return { original, neighbors, arrivals, layout, tall, labelsOnly };
  },
  reached: ({ original, layout, tall }) => [
    ...(original.archived ? ["archived match"] : []),
    ...(layout === "sides" && tall ? ["tall group"] : []),
    ...(layout === "covered" ? ["covered capture point"] : []),
  ],
  model: ({ original }) => (original.archived ? fallback : anchor),
  driver({ original, neighbors, arrivals, labelsOnly }, observe) {
    const board = structuredClone([original, ...neighbors]);
    for (const card of structuredClone(arrivals)) {
      const draft = labelsOnly ? { topics: card.topics, tags: card.tags } : card;
      let position, reversed;
      try {
        position = placeMemory(board, draft, card.position);
        reversed = placeMemory(board.toReversed(), draft, card.position);
      } catch (error) {
        observe(`placing ${card.id}`, String(error));
        return;
      }
      observe(`before inserting ${card.id}`, {
        position,
        reversed,
        existing: new Map(board.map((c) => [c.id, c.position])),
      });
      // Report an invalid placement before it can poison the next search.
      if (!point.safeParse(position).success) return;
      board.push({ ...card, position });
    }
  },
  check({ original, neighbors, arrivals, layout, tall }, trace, near) {
    // Same minimum footprint as the existing placement examples. Choosing
    // more space is fine, and the next card can land on any side.
    const height = tall ? 750 : 220;
    const previous = new Map([original, ...neighbors].map((c) => [c.id, c.position]));
    for (const [i, { checkpoint, value }] of trace.entries()) {
      const result = step.safeParse(value);
      if (!result.success)
        return violation(checkpoint, "valid memories need finite positions", "placement", {
          actual: value,
          expected: "coordinates for both input orders",
        });
      const { position, reversed, existing } = result.data;
      if (original.archived && layout !== "covered" && i === 0) {
        const moved = differs(checkpoint, "free capture point", position, fallback);
        if (moved) return moved;
      }
      const changed =
        differs(checkpoint, "stationary cards", existing, previous) ??
        differs(checkpoint, "order independence", reversed, position);
      if (changed) return changed;
      const distance = (to: Card["position"]) => Math.hypot(position.x - to.x, position.y - to.y);
      if (distance(near) >= distance(original.archived ? anchor : fallback))
        return violation(checkpoint, "placed the memory in the wrong group", "proximity");
      for (const [id, other] of previous) {
        if (original.archived && id === original.id) continue;
        // The short-titled, full Markdown note rendered over 300px tall in
        // Chromium and WebKit. Only the upper card's height matters.
        const otherHeight = neighbors.some((card) => card.id === id) ? 300 : height;
        if (
          Math.abs(other.x - position.x) < 320 + minimumGap &&
          other.y + otherHeight + minimumGap > position.y &&
          position.y + height + minimumGap > other.y
        )
          return violation(checkpoint, "a new card covered an existing card", "clear space");
      }
      previous.set(arrivals[i].id, position);
    }
    return differs("published", "every arrival", trace.length, arrivals.length) ?? pass;
  },
  calibrations: [
    {
      name: "the first publication lands on the original card",
      law: "clear space",
      history: { fixed: "leftward chain" },
      corrupt: ([first, ...rest]) => [
        { ...first, value: { ...step.parse(first.value), position: anchor, reversed: anchor } },
        ...rest,
      ],
    },
    {
      name: "a previous memory shifts during placement",
      law: "stationary cards",
      history: { fixed: "leftward chain" },
      corrupt: ([first, ...rest], { original }) => {
        const value = step.parse(first.value);
        value.existing.set(original.id, { ...anchor, x: anchor.x + 1 });
        return [{ ...first, value }, ...rest];
      },
    },
  ],
});

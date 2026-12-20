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
const step = z.object({ position: point, reversed: point, existing: z.array(point) });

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
    limits: "One distant group, up to seven arrivals, full cards or labels-only drafts.",
  },
  histories: {
    // The first ID is the original memory. Reordering the others changes which
    // already published memory can win a tie, even with identical labels.
    arbitrary: fc.record({
      ids: fc.shuffledSubarray([1, 2, 3, 4, 5, 6, 7, 8], { minLength: 2 }),
      archived: fc.boolean(),
      tall: fc.boolean(),
      labelsOnly: fc.boolean(),
    }),
    runs: 60,
    fixedSeeds: [42],
    states: ["archived match", "tall group"],
    constructed: [
      {
        name: "no active neighbors",
        enters: ["archived match"],
        build: (base) => ({ ...base, archived: true }),
      },
      {
        name: "long notes with wrapping labels",
        enters: ["tall group"],
        build: (base) => ({ ...base, archived: false, tall: true }),
      },
    ],
    fixed: [
      {
        name: "leftward chain",
        history: { ids: [4, 5, 3, 2, 1], archived: false, tall: false, labelsOnly: false },
      },
      {
        name: "vertical neighbors",
        history: { ids: [1, 2, 3, 4, 5], archived: false, tall: true, labelsOnly: true },
      },
    ],
  },
  reached: ({ archived, tall }) => (archived ? ["archived match"] : tall ? ["tall group"] : []),
  model: ({ archived }) => (archived ? fallback : anchor),
  driver({ ids: [first, ...arrivals], archived, tall, labelsOnly }, observe) {
    const board = [memory(first, { ...anchor }, tall, archived)];
    for (const id of arrivals) {
      const card = memory(id, { ...fallback }, tall);
      const draft = labelsOnly ? { topics: card.topics, tags: card.tags } : card;
      let position, reversed;
      try {
        position = placeMemory(board, draft, card.position);
        reversed = placeMemory(board.toReversed(), draft, card.position);
      } catch (error) {
        observe(`placing ${id}`, String(error));
        return;
      }
      observe(`before inserting ${id}`, {
        position,
        reversed,
        existing: board.map((c) => c.position),
      });
      board.push({ ...card, position });
    }
  },
  check({ archived, tall, ids }, trace, near) {
    // Same minimum footprint as the existing placement examples. Choosing
    // more space is fine, and the next card can land on any side.
    const height = tall ? 750 : 220;
    const previous = [anchor];
    for (const { checkpoint, value } of trace) {
      const result = step.safeParse(value);
      if (!result.success)
        return violation(checkpoint, "valid memories need finite positions", "placement", {
          actual: value,
          expected: "coordinates for both input orders",
        });
      const { position, reversed, existing } = result.data;
      if (archived && previous.length === 1) {
        const moved = differs(checkpoint, "free capture point", position, fallback);
        if (moved) return moved;
      }
      const changed =
        differs(checkpoint, "stationary cards", existing, previous) ??
        differs(checkpoint, "order independence", reversed, position);
      if (changed) return changed;
      const distance = (to: Card["position"]) => Math.hypot(position.x - to.x, position.y - to.y);
      if (distance(near) >= distance(archived ? anchor : fallback))
        return violation(checkpoint, "placed the memory in the wrong group", "proximity");
      for (const other of previous.slice(archived ? 1 : 0)) {
        if (
          Math.abs(other.x - position.x) < 320 + minimumGap &&
          Math.abs(other.y - position.y) < height + minimumGap
        )
          return violation(checkpoint, "a new card covered an existing card", "clear space");
      }
      previous.push(position);
    }
    return differs("published", "every arrival", previous.length, ids.length) ?? pass;
  },
  calibrations: [
    {
      name: "the first publication lands on the original card",
      law: "clear space",
      history: { fixed: "leftward chain" },
      corrupt: ([first, ...rest]) => [
        { ...first, value: { existing: [anchor], position: anchor, reversed: anchor } },
        ...rest,
      ],
    },
  ],
});

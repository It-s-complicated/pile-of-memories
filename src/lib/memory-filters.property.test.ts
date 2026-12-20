// The list, board and a reopened board must agree about the same selection.
// Four known memories make each filter's answer explicit without a second search engine.
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import fc from "fast-check";
import { vi } from "vite-plus/test";
import type { Card, MemoryListSettings } from "./card";
import { MemoryFilters } from "./memory-filters.svelte";
import type { Theme } from "./themes";

const date = (day: number) => `2026-03-0${day}T12:00:00.000Z`;
const memories: Pick<Card, "title" | "kind" | "body" | "tags" | "topics">[] = [
  { title: "Atlas", kind: "note", body: "A **lake**", tags: ["Maps"], topics: [] },
  { title: "Bridge", kind: "memory", body: "At dawn", tags: ["Maps"], topics: ["Lake"] },
  { title: "Canal", kind: "idea", body: "Go by boat", tags: [], topics: ["Water"] },
  { title: "Dunes", kind: "note", body: "A literal .*", tags: [], topics: ["Lake"] },
];
const cards: Card[] = memories.map((card, i) => ({
  ...card,
  id: `00000000-0000-4000-8000-00000000000${i}`,
  position: { x: 400 * i, y: 0 },
  archived: false,
  links: [],
  createdAt: date([2, 1, 4, 3][i]),
  updatedAt: date([8, 6, 5, 7][i]),
}));

const themes: Theme[] = [[0, 1], [1, 2], []].map((members, i) => ({
  id: `10000000-0000-4000-8000-00000000000${i}`,
  title: ["Walking", "Waterways", "Empty"][i],
  body: "",
  status: "active",
  updatedAt: 1,
  cardIds: members.map((index) => cards[index].id),
  excludedIds: [],
  pending: null,
}));

// Each index is a row of the fixture above. Filtering can only remove entries
// from the chosen order. In particular, selecting both themes keeps Bridge once.
const order: Record<MemoryListSettings["sort"], number[]> = {
  "title-asc": [0, 1, 2, 3],
  "title-desc": [3, 2, 1, 0],
  "created-asc": [1, 0, 3, 2],
  "created-desc": [2, 3, 0, 1],
  "updated-asc": [2, 1, 3, 0],
  "updated-desc": [0, 3, 1, 2],
};
const kinds = { memory: [1], note: [0, 3], idea: [2] };
const labels = { MAPS: [0, 1], lake: [1, 3], WATER: [2] };
const readings = { Walking: [0, 1], Waterways: [1, 2], Empty: [] };
const queries = { "  LaKe ": [0, 1, 3], ".*": [3], bri: [1], missing: [], "": [0, 1, 2, 3] };
const keys = <T extends object>(table: T) => Object.keys(table) as (keyof T)[];
const selection = fc.record({
  kinds: fc.subarray(keys(kinds)),
  tags: fc.subarray(keys(labels)),
  themes: fc.subarray(keys(readings)),
  search: fc.constantFrom(...keys(queries)),
  sort: fc.constantFrom(...keys(order)),
});

oracleProperty({
  id: "board.selection",
  owns: ["src/lib/memory-filters.svelte.ts", "src/lib/card.ts#sortAndFilterCards"],
  law: {
    statement:
      "Choices in a group are alternatives. Intersect groups and forget only search on reload.",
    authority: "README.md, Finding memories",
    limits: "One fixed vocabulary and live snapshot, distinct dates and titles, writable storage.",
  },
  histories: {
    arbitrary: selection,
    runs: 100,
    fixedSeeds: [42],
    states: ["overlapping themes"],
    constructed: [
      {
        name: "a search across both themes",
        enters: ["overlapping themes"],
        build: (base) => ({
          ...base,
          kinds: [],
          tags: [],
          themes: ["Walking", "Waterways"],
        }),
      },
    ],
  },
  reached: ({ themes }) =>
    themes.includes("Walking") && themes.includes("Waterways") ? ["overlapping themes"] : [],
  model(plan) {
    const matches = <K extends string>(choices: K[], index: Record<K, number[]>) =>
      new Set(choices.length ? choices.flatMap((key) => index[key]) : order["title-asc"]);
    const groups = [
      matches(plan.kinds, kinds),
      matches(plan.tags, labels),
      matches(plan.themes, readings),
    ];
    const kept = order[plan.sort].filter((i) => groups.every((group) => group.has(i)));
    const terms: number[] = queries[plan.search];
    const initial = kept.filter((i) => terms.includes(i));
    return [initial, kept, order[plan.sort]];
  },
  driver(plan, observe) {
    const source = structuredClone({ activeCards: cards, activeThemes: themes });
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    try {
      let filters = new MemoryFilters(source);
      function record(step: string) {
        observe(step, {
          list: filters.results.map((card) => card.title),
          board: new Set(
            cards
              .filter((card) => filters.matchIds?.has(card.id) ?? true)
              .map((card) => card.title),
          ),
        });
      }
      filters.update({ sort: plan.sort, tags: plan.tags, kinds: plan.kinds });
      for (const name of plan.themes) filters.toggleTheme(themes.find((t) => t.title === name)!.id);
      filters.search = plan.search;
      record("selected");
      filters = new MemoryFilters(source);
      record("reopened");
      filters.reset();
      record("cleared");
    } finally {
      vi.unstubAllGlobals();
    }
  },
  check(_, trace, expected) {
    for (const [i, rows] of expected.entries()) {
      const list = rows.map((row) => cards[row].title);
      const diff = differs(["selected", "reopened", "cleared"][i], "selection", trace[i]?.value, {
        list,
        board: new Set(list),
      });
      if (diff) return diff;
    }
    return pass;
  },
  calibrations: [
    {
      name: "treating theme choices as an intersection",
      history: { constructed: "a search across both themes" },
      law: "selection",
      corrupt: ([first, reopened, cleared]) => [
        first,
        { ...reopened, value: { list: ["Bridge"], board: new Set(["Bridge"]) } },
        cleared,
      ],
    },
  ],
});

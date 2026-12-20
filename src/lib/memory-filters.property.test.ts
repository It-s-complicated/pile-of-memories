// The list, board and a reopened board must agree about the same memory IDs.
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
  { title: "Canal", kind: "note", body: "A literal .*", tags: [], topics: ["Lake"] },
];
const cards: Card[] = memories.map((card, i) => ({
  ...card,
  id: `00000000-0000-4000-8000-00000000000${i}`,
  position: { x: 400 * i, y: 0 },
  archived: false,
  links: [],
  createdAt: date([2, 1, 4, 4][i]),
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
const order: Record<MemoryListSettings["sort"], { by: keyof Card; rows: number[] }> = {
  "title-asc": { by: "title", rows: [0, 1, 2, 3] },
  "title-desc": { by: "title", rows: [3, 2, 1, 0] },
  "created-asc": { by: "createdAt", rows: [1, 0, 3, 2] },
  "created-desc": { by: "createdAt", rows: [2, 3, 0, 1] },
  "updated-asc": { by: "updatedAt", rows: [2, 1, 3, 0] },
  "updated-desc": { by: "updatedAt", rows: [0, 3, 1, 2] },
};
const kinds = { memory: [1], note: [0, 3], idea: [2] };
const labels = { MAPS: [0, 1], lake: [1, 3], WATER: [2] };
const readings = { Walking: [0, 1], Waterways: [1, 2], Empty: [] };
const all = [0, 1, 2, 3];
const queries = {
  "  LaKe ": [0, 1, 3],
  ".*": [3],
  bri: [1],
  canal: [2, 3],
  maps: [0, 1],
  missing: [],
  "": all,
};
const keys = <T extends object>(table: T) => Object.keys(table) as (keyof T)[];
const selection = fc.record({
  snapshot: fc.shuffledSubarray(all, { minLength: all.length }),
  kinds: fc.subarray(keys(kinds)),
  tags: fc.subarray(keys(labels)),
  themes: fc.shuffledSubarray(keys(readings)),
  search: fc.constantFrom(...keys(queries)),
  sort: fc.constantFrom(...keys(order)),
});

// The two Canals share a title and creation time, but only one belongs to
// Waterways. Keep each sort key attached to its ID. The sequence of keys
// counts duplicates while allowing either order within a tie.
function view(list: Card[], sort: MemoryListSettings["sort"], board?: Iterable<string>) {
  const { by } = order[sort];
  const members = new Map(list.map((card) => [card.id, card[by]]));
  return {
    members,
    order: list.map((card) => card[by]),
    board: new Set(board ?? members.keys()),
  };
}

oracleProperty({
  id: "board.selection",
  owns: ["src/lib/memory-filters.svelte.ts", "src/lib/card.ts#sortAndFilterCards"],
  law: {
    statement:
      "Match any choice within each group and every selected group. Forget only search on reload.",
    authority: "README.md, Finding memories",
    limits: "One vocabulary and live snapshot, writable storage and no tie-breaking policy.",
  },
  histories: {
    arbitrary: selection,
    runs: 100,
    fixedSeeds: [42],
    states: ["overlapping themes", "tied sort keys"],
    constructed: [
      {
        name: "a search across both themes",
        enters: ["overlapping themes", "tied sort keys"],
        build: (base) => ({
          ...base,
          kinds: [],
          tags: [],
          themes: ["Walking", "Waterways"],
          search: "canal",
          sort: "created-desc",
        }),
      },
    ],
  },
  reached({ themes, sort }) {
    const distinct = new Set(cards.map((card) => card[order[sort].by]));
    return [
      ...(themes.includes("Walking") && themes.includes("Waterways") ? ["overlapping themes"] : []),
      ...(distinct.size < cards.length ? ["tied sort keys"] : []),
    ];
  },
  model(plan) {
    const matches = <K extends string>(choices: K[], index: Record<K, number[]>) =>
      new Set(choices.length ? choices.flatMap((key) => index[key]) : all);
    const types = matches(plan.kinds, kinds);
    const labelsInUse = matches(plan.tags, labels);
    const byTheme = (names: typeof plan.themes) => {
      const members = matches(names, readings);
      return order[plan.sort].rows.filter(
        (i) => types.has(i) && labelsInUse.has(i) && members.has(i),
      );
    };
    const kept = byTheme(plan.themes);
    const terms: number[] = queries[plan.search];
    const initial = kept.filter((i) => terms.includes(i));
    // Removing Walking from the pair still leaves Bridge in Waterways.
    const remaining = byTheme(plan.themes.slice(1));
    const toggles = plan.themes.length ? [remaining, remaining, kept] : [];
    return [initial, kept, ...toggles, order[plan.sort].rows];
  },
  driver(plan, observe) {
    const source = structuredClone({
      activeCards: plan.snapshot.map((i) => cards[i]),
      activeThemes: themes,
    });
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    try {
      let filters = new MemoryFilters(source);
      function record(step: string) {
        const board = filters.matchIds ?? cards.map((card) => card.id);
        observe(step, view(filters.results, plan.sort, board));
      }
      filters.update({ sort: plan.sort, tags: plan.tags, kinds: plan.kinds });
      const chosen = plan.themes.map((name) => themes.find((t) => t.title === name)!.id);
      for (const id of chosen) filters.toggleTheme(id);
      filters.search = plan.search;
      record("selected");
      filters = new MemoryFilters(source);
      record("reopened");
      if (chosen.length) {
        filters.toggleTheme(chosen[0]);
        record("deselected");
        filters = new MemoryFilters(source);
        record("reopened after deselection");
        filters.toggleTheme(chosen[0]);
        record("reselected");
      }
      filters.reset();
      record("cleared");
    } finally {
      vi.unstubAllGlobals();
    }
  },
  check({ sort }, trace, expected) {
    for (const [i, rows] of expected.entries()) {
      const list = rows.map((row) => cards[row]);
      const diff = differs(
        trace[i]?.checkpoint ?? "missing result",
        "selection",
        trace[i]?.value,
        view(list, sort),
      );
      if (diff) return diff;
    }
    return pass;
  },
  calibrations: [
    {
      name: "treating theme choices as an intersection",
      history: { constructed: "a search across both themes" },
      law: "selection",
      corrupt: ([first, reopened, ...rest], { sort }) => [
        first,
        { ...reopened, value: view([cards[1]], sort) },
        ...rest,
      ],
    },
    {
      name: "deselecting Walking substitutes the other Canal with the same date",
      history: { constructed: "a search across both themes" },
      law: "selection",
      corrupt: ([first, reopened, removed, ...rest], { sort }) => [
        first,
        reopened,
        { ...removed, value: view([cards[3], cards[1]], sort) },
        ...rest,
      ],
    },
  ],
});

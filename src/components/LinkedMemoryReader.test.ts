import { render } from "svelte/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { Card } from "#lib/card.js";

const { page } = vi.hoisted(() => ({
  page: {
    url: new URL("https://memories.test/"),
    shallow: null as { url: URL } | null,
    state: {},
  },
}));

vi.mock("$app/navigation", () => ({ goto: vi.fn() }));
vi.mock("$app/state", () => ({ page }));
vi.mock("#lib/themes.remote.js", () => ({ editTheme: { pending: 0 } }));
vi.mock("#lib/cards.remote.js", () => ({ getLiveCards: () => live }));
vi.mock("#lib/relationships.remote.js", () => ({
  getRelatedMemories: () => related,
  saveRelationship: { pending: 0 },
}));

import LinkedMemoryReader from "./LinkedMemoryReader.svelte";

const source: Card = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "note",
  title: "Original source",
  body: "A **source detail** worth revisiting.",
  position: { x: 0, y: 0 },
  tags: [],
  topics: [],
  archived: false,
  links: [],
  createdAt: "2026-10-26T10:00:00.000Z",
  updatedAt: "2026-10-26T10:00:00.000Z",
};

const live = { ready: true, current: [source] };
type Result = Awaited<ReturnType<typeof import("#lib/relationships.remote.js").getRelatedMemories>>;
const related = {
  loading: false,
  error: false,
  current: undefined as Result | undefined,
};

async function read(cards: Card[], ready = true) {
  return (
    await render(LinkedMemoryReader, {
      props: {
        cards,
        themes: [],
        ontheme: vi.fn(),
        ready,
        loadError: false,
        canExplore: true,
        onexplore: vi.fn(),
      },
    })
  ).body.replace(/<!--[\s\S]*?-->/g, "");
}

beforeEach(() => {
  page.url = new URL(`https://memories.test/?memory=${source.id}`);
  page.shallow = null;
  live.current = [source];
  related.current = { owned: [], suggestedIds: [], rejectedIds: [] };
  related.loading = false;
  related.error = false;
});

it("renders an archived citation with its Markdown and without an exploration action", async () => {
  const html = await read([{ ...source, archived: true }]);
  expect(html).toContain("Archived memory");
  expect(html).not.toContain("Related memories");
  expect(html).toContain("Original source");
  expect(html).toContain("<strong>source detail</strong>");
  expect(html).not.toContain("Explore from here");
});

it("can explore an active source from the visible shallow URL", async () => {
  page.url = new URL("https://memories.test/");
  page.shallow = { url: new URL(`https://memories.test/?memory=${source.id}`) };
  const html = await read([source]);
  expect(html).toContain("Original source");
  expect(html).toContain("Explore from here");
  expect(html).not.toContain("Archived memory");
});

it("distinguishes owner links, suggestions and collapsed rejections", async () => {
  related.current = {
    owned: [
      { id: "linked", decision: "manual" },
      { id: "confirmed", decision: "confirmed" },
    ],
    suggestedIds: ["suggestion"],
    rejectedIds: ["hidden"],
  };
  live.current.push(
    { ...source, id: "linked", title: "Local note" },
    { ...source, id: "confirmed", title: "Approved note" },
    { ...source, id: "suggestion", title: "Candidate" },
    { ...source, id: "hidden", title: "Excluded" },
  );
  const html = await read(live.current);
  expect(html).toMatch(/Local note<.*?Linked</s);
  expect(html).toMatch(/Approved note<.*?Confirmed</s);
  expect(html).toContain("Confirm Candidate");
  expect(html).toContain("Reject Candidate");
  expect(html).toContain("Rejected (1)");
  expect(html).toContain("Undo rejection for Excluded");
  expect(html).not.toMatch(/<details[^>]*\bopen\b/);
  expect(html).not.toContain("Confirm Excluded");
});

it("withholds actions for a cached source missing from the live board", async () => {
  live.current = [];
  const html = await read([source]);
  expect(html).toContain("Related memories unavailable");
  expect(html).not.toContain("Link a memory");
});

it("offers manual linking without suggestions and explains loading and failure", async () => {
  expect(await read([source])).toContain("No related memories yet.");
  expect(await read([source])).toContain("Link a memory");
  related.loading = true;
  expect(await read([source])).toContain("Link a memory");
  related.current = undefined;
  expect(await read([source])).toContain("Loading related memories");
  related.loading = false;
  related.error = true;
  expect(await read([source])).toContain("Could not load related memories");
});

it("explains a deleted source after loading instead of leaving the link inert", async () => {
  const html = await read([]);
  expect(html).toContain("Memory unavailable");
  expect(html).toContain("It may have been deleted.");
  expect(html).not.toContain("Explore from here");
});

it("waits for source data before claiming a memory is missing", async () => {
  const html = await read([], false);
  expect(html).toContain("Loading memory…");
  expect(html).not.toContain("It may have been deleted.");
});

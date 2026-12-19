import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";
import { openDatabase } from "./db/migrate";
import { insertCard, listCards, updateCard, removeCard } from "./database";
import { setRelationshipDecision } from "./relationships";
import { changeTheme, listThemes, reviewContext, storeProposals } from "./themes";
import { validateReview } from "./theme-review";
import { themeActionSchema } from "../themes";

let board: ReturnType<typeof openDatabase>;
let folder: string;
vi.mock("./db/client", () => ({ getDb: () => board.db }));
vi.mock("$app/env/private", () => ({ OPENCODE_API_KEY: "mock", TYPESAFE_API_KEY: "mock" }));
const a = crypto.randomUUID(),
  b = crypto.randomUUID(),
  c = crypto.randomUUID();
const original = { title: "Walking", body: "My own **words**", cardIds: [a] };
const proposal = {
  title: "Walking in winter",
  body: `Compare [winter](?memory=${b})`,
  cardIds: [b],
};
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "themes-"));
  board = openDatabase(join(folder, "board.sqlite"), true);
  for (const id of [a, b, c])
    await insertCard({
      id,
      title: "River",
      body: "A walk",
      kind: "note",
      archived: false,
      tags: [],
      topics: [],
      position: { x: 10, y: 15 },
    });
});
afterEach(() => {
  board.close();
  rmSync(folder, { recursive: true });
});

function create() {
  return changeTheme({ action: "create", draft: original })!;
}
function propose(themeId: string | null) {
  const context = reviewContext();
  return storeProposals(
    context,
    validateReview(context, { proposals: [{ ...proposal, themeId }] }),
  );
}
async function theme(id: string) {
  const current = (await listThemes()).find((t) => t.id === id);
  if (!current) throw new Error("Missing theme");
  return current;
}

it("persists overlapping memberships independently of cards, including manual exclusions and re-adds", async () => {
  const before = await listCards();
  const id = create(),
    other = create();
  const stale = await theme(id);
  changeTheme({ ...stale, action: "membership", cardId: a, include: false });
  expect(await theme(id)).toMatchObject({ cardIds: [], excludedIds: [a] });
  expect(changeTheme({ ...stale, action: "delete" })).toBeNull();
  changeTheme({ ...(await theme(id)), action: "membership", cardId: a, include: true });
  changeTheme({ ...(await theme(id)), action: "hide" });
  board.close();
  board = openDatabase(join(folder, "board.sqlite"));
  expect(await theme(id)).toMatchObject({ status: "hidden", cardIds: [a], excludedIds: [] });
  changeTheme({ ...(await theme(id)), action: "unhide" });
  expect(await theme(id)).toMatchObject({ status: "active" });
  changeTheme({ ...(await theme(other)), action: "delete" });
  expect(await listThemes()).toHaveLength(1);
  expect(await listCards()).toEqual(before);
  await removeCard(a);
  expect(await theme(id)).toMatchObject({ cardIds: [] });
});

it("keeps new suggestions proposed until edited and accepted, and applies full replacement updates", async () => {
  expect(propose(null)).toBe(1);
  const [fresh] = await listThemes();
  expect(fresh).toMatchObject({ ...proposal, status: "proposed" });
  if (!fresh) throw new Error("Missing proposal");
  changeTheme({ ...fresh, action: "save", draft: { ...original, cardIds: [a, b] } });
  expect(await theme(fresh.id)).toMatchObject({
    ...original,
    status: "active",
    cardIds: expect.arrayContaining([a, b]),
  });
  propose(fresh.id);
  changeTheme({ ...(await theme(fresh.id)), action: "accept" });
  expect(await theme(fresh.id)).toMatchObject({
    ...proposal,
    status: "active",
    excludedIds: [a],
    pending: null,
  });
});

it("keeps current prose and membership while excluding rejected additions from future reviews", async () => {
  const id = create();
  expect(propose(id)).toBe(1);
  expect(await theme(id)).toMatchObject({ ...original, pending: proposal });
  changeTheme({ ...(await theme(id)), action: "keep" });
  expect(await theme(id)).toMatchObject({ ...original, pending: null, excludedIds: [b] });
  expect(() => propose(id)).toThrow();
  changeTheme({ ...(await theme(id)), action: "membership", cardId: b, include: true });
  expect(propose(id)).toBe(1);
  changeTheme({
    ...(await theme(id)),
    action: "save",
    draft: { ...original, title: "Edited", cardIds: [c] },
  });
  expect(await theme(id)).toMatchObject({
    title: "Edited",
    cardIds: [c],
    pending: null,
    excludedIds: expect.arrayContaining([a, b]),
  });
});

it("keeps both versions active without changing the original links or writing to cards", async () => {
  const before = await listCards();
  const id = create();
  propose(id);
  const copy = changeTheme({ ...(await theme(id)), action: "split" });
  expect(copy).not.toBe(id);
  expect(await theme(id)).toMatchObject({ ...original, pending: null, excludedIds: [] });
  expect(await theme(copy!)).toMatchObject({ ...proposal, status: "active", pending: null });
  expect(await listCards()).toEqual(before);
});

it("uses active evidence and owner decisions and rejects stale, hidden, excluded and invented sources", async () => {
  const id = create();
  setRelationshipDecision(a, b, "manual");
  setRelationshipDecision(a, c, "rejected");
  setRelationshipDecision(b, c, "confirmed");
  expect(
    reviewContext()
      .relationshipDecisions.map((d) => d.decision)
      .sort(),
  ).toEqual(["confirmed", "manual", "rejected"]);
  const old = reviewContext();
  await updateCard(c, { archived: true });
  expect(storeProposals(old, [{ ...proposal, themeId: id }])).toBeNull();
  const context = reviewContext();
  expect(context.cards).toHaveLength(2);
  expect(context.relationshipDecisions).toMatchObject([{ decision: "manual" }]);
  expect(validateReview(context, { proposals: [] })).toEqual([]);
  for (const invalid of [
    { cardIds: [b, c] },
    { cardIds: [b, b] },
    { body: `[source](?memory=${crypto.randomUUID()})` },
    { themeId: crypto.randomUUID() },
    { body: "No citations" },
  ]) {
    expect(() =>
      validateReview(context, { proposals: [{ themeId: id, ...proposal, ...invalid }] }),
    ).toThrow();
  }
  changeTheme({ ...(await theme(id)), action: "hide" });
  expect(() => propose(id)).toThrow();
  expect(() =>
    validateReview(reviewContext(), {
      proposals: [{ ...proposal, title: "walking", themeId: null }],
    }),
  ).toThrow();
  expect(
    themeActionSchema.safeParse({ action: "create", draft: { ...original, title: " " } }).success,
  ).toBe(false);
});

it("lets the owner repair a proposal after a source disappears without accepting stale citations", async () => {
  const id = create();
  propose(id);
  await updateCard(b, { archived: true });
  const target = await theme(id);
  expect(changeTheme({ ...target, action: "accept" })).toBeNull();
  expect(changeTheme({ ...target, action: "split" })).toBeNull();
  expect(await theme(id)).toMatchObject({ ...original, pending: proposal });
  await removeCard(b);
  changeTheme({
    ...target,
    action: "save",
    draft: { title: "Revised", body: `[Walk](?memory=${a})`, cardIds: [a] },
  });
  expect(await theme(id)).toMatchObject({ title: "Revised", cardIds: [a], pending: null });
});

it("accepts a new proposal and preserves its memberships through archive and restore", async () => {
  propose(null);
  const [fresh] = await listThemes();
  if (!fresh) throw new Error("Missing proposal");
  changeTheme({ ...fresh, action: "accept" });
  expect(await theme(fresh.id)).toMatchObject({ ...proposal, status: "active" });
  await updateCard(b, { archived: true });
  expect(await theme(fresh.id)).toMatchObject({ cardIds: [] });
  await updateCard(b, { archived: false });
  expect(await theme(fresh.id)).toMatchObject({ cardIds: [b] });
});

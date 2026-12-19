import { eq } from "drizzle-orm";
import type { NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import { validProposalSources, type Theme, type ThemeAction, type ThemeDraft } from "../themes";
import { getDb } from "./db/client";
import { cards, themes, themeCards, decisions } from "./db/schema";
import { readCards, writeBoard } from "./database";

const clearPending = {
  proposedTitle: null,
  proposedBody: null,
  proposedCardIds: null,
  proposedAt: null,
};

function readThemes(db: NodeSQLiteDatabase): Theme[] {
  const result = new Map<string, Theme>();
  for (const row of db.select().from(themes).orderBy(themes.title, themes.id).all()) {
    const {
      id,
      title,
      body,
      status,
      updatedAt,
      proposedTitle,
      proposedBody,
      proposedCardIds,
      proposedAt,
    } = row;
    result.set(id, {
      id,
      title,
      body,
      status,
      updatedAt,
      cardIds: [],
      excludedIds: [],
      pending:
        proposedAt !== null && proposedTitle !== null && proposedBody !== null && proposedCardIds
          ? { proposedAt, title: proposedTitle, body: proposedBody, cardIds: proposedCardIds }
          : null,
    });
  }
  // Archived memberships survive until restore, outside edits to the active pile.
  for (const { link } of db
    .select({ link: themeCards })
    .from(themeCards)
    .innerJoin(cards, eq(cards.id, themeCards.cardId))
    .where(eq(cards.archived, false))
    .orderBy(themeCards.cardId)
    .all()) {
    result
      .get(link.themeId)
      ?.[link.state === "included" ? "cardIds" : "excludedIds"].push(link.cardId);
  }
  return [...result.values()];
}

export async function listThemes() {
  return readThemes(getDb());
}

function link(db: NodeSQLiteDatabase, themeId: string, cardId: string, include: boolean) {
  const state = include ? "included" : "excluded";
  db.insert(themeCards)
    .values({ themeId, cardId, state })
    .onConflictDoUpdate({
      target: [themeCards.themeId, themeCards.cardId],
      set: { state },
    })
    .run();
}

function insert(
  db: NodeSQLiteDatabase,
  { title, body, cardIds }: ThemeDraft,
  status: "active" | "proposed",
) {
  const id = crypto.randomUUID();
  const now = Date.now();
  db.insert(themes).values({ id, title, body, status, createdAt: now, updatedAt: now }).run();
  for (const cardId of cardIds) link(db, id, cardId, true);
  return id;
}

export function changeTheme(input: ThemeAction) {
  return writeBoard((db) => {
    const active = new Set(
      db
        .select({ id: cards.id })
        .from(cards)
        .where(eq(cards.archived, false))
        .all()
        .map((row) => row.id),
    );
    if ("draft" in input && !input.draft.cardIds.every((id) => active.has(id))) return null;
    if (input.action === "create") return insert(db, input.draft, "active");
    const { id, action } = input;
    const current = readThemes(db).find((t) => t.id === id);
    if (!current || current.updatedAt !== input.updatedAt) return null;
    const { pending, cardIds, status } = current;
    const updatedAt = Math.max(Date.now(), current.updatedAt + 1);
    const target = eq(themes.id, id);
    if (action === "accept" || action === "split") {
      const proposed = status === "proposed" ? current : pending;
      if (!proposed || !validProposalSources(proposed, active)) return null;
    }
    if (action === "delete") {
      db.delete(themes).where(target).run();
    } else if (action === "hide" || action === "unhide") {
      db.update(themes)
        .set({ ...clearPending, status: action === "hide" ? "hidden" : "active", updatedAt })
        .where(target)
        .run();
    } else if (action === "membership") {
      if (status !== "active" || !active.has(input.cardId)) return null;
      link(db, id, input.cardId, input.include);
      const next = pending?.cardIds.filter((x) => x !== input.cardId);
      if (input.include) next?.push(input.cardId);
      db.update(themes).set({ updatedAt, proposedCardIds: next }).where(target).run();
    } else if (action === "split") {
      if (!pending) return null;
      db.update(themes)
        .set({ ...clearPending, updatedAt })
        .where(target)
        .run();
      return insert(db, pending, "active");
    } else {
      if (action === "keep" && !pending) return null;
      const draft =
        action === "save"
          ? input.draft
          : action === "keep" || status === "proposed"
            ? current
            : pending;
      if (!draft) return null;
      const included = new Set(draft.cardIds);
      // Reject omitted suggestions as well as members the owner removes.
      for (const x of new Set([...cardIds, ...(pending?.cardIds ?? [])])) {
        if (active.has(x) && !included.has(x)) link(db, id, x, false);
      }
      for (const x of included) if (!cardIds.includes(x)) link(db, id, x, true);
      db.update(themes)
        .set({
          ...clearPending,
          title: draft.title,
          body: draft.body,
          status: status === "hidden" ? "hidden" : "active",
          updatedAt,
        })
        .where(target)
        .run();
    }
    return id;
  });
}

export function reviewContext(db: NodeSQLiteDatabase = getDb()) {
  const sources = readCards(db)
    .filter((c) => !c.archived)
    .map(({ id, title, body, tags, topics }) => ({ id, title, body, tags, topics }));
  const ids = new Set(sources.map((c) => c.id));
  return {
    cards: sources,
    themes: readThemes(db),
    relationshipDecisions: db
      .select()
      .from(decisions)
      .all()
      .filter((d) => ids.has(d.firstId) && ids.has(d.secondId)),
  };
}
export type ReviewContext = ReturnType<typeof reviewContext>;

export function storeProposals(
  context: ReviewContext,
  proposals: (ThemeDraft & { themeId: string | null })[],
) {
  if (!proposals.length) return 0;
  return writeBoard((db) => {
    // A provider round trip may outlive edits, archiving or another review.
    if (JSON.stringify(reviewContext(db)) !== JSON.stringify(context)) return null;
    for (const { themeId, title, body, cardIds } of proposals) {
      if (!themeId) insert(db, { title, body, cardIds }, "proposed");
      else {
        const updatedAt = Math.max(
          Date.now(),
          (context.themes.find((t) => t.id === themeId)?.updatedAt ?? 0) + 1,
        );
        db.update(themes)
          .set({
            proposedTitle: title,
            proposedBody: body,
            proposedCardIds: cardIds,
            proposedAt: updatedAt,
            updatedAt,
          })
          .where(eq(themes.id, themeId))
          .run();
      }
    }
    return proposals.length;
  });
}

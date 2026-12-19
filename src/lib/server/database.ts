import { and, isNull, count, eq, inArray, isNotNull, min, notInArray } from "drizzle-orm";
import type { NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import {
  cardChangesSchema,
  cardInputSchema,
  type Card,
  type CardChanges,
  type CardInput,
  type CardPositionUpdate,
} from "../card";
import type {
  EnrichmentAttemptFailed,
  EnrichmentAttemptStarted,
  EnrichmentAttemptSucceeded,
} from "../enrichment-analytics";
import type {
  CompletedExplorationRun,
  ExplorationEvent,
  ExplorationRun,
} from "../exploration-analytics";
import type { LabelInput, ManagedLabel, MergeLabelsInput } from "../labels";
import { boardChanged } from "./card-changes";
import { getDb } from "./db/client";
import { labelKey } from "./db/label-key";
import { readCards } from "./db/read-cards";
import {
  assignments,
  attempts,
  captures,
  cards,
  decisions,
  events,
  labels,
  runs,
} from "./db/schema";

// All board writers take the SQLite writer lock before reading placement,
// assignments or reviewed positions. No await (or provider call) inside.
export const writeBoard: NodeSQLiteDatabase["transaction"] = (work) => {
  const result = getDb().transaction(work, { behavior: "immediate" });
  if (result !== null && result !== false) boardChanged();
  return result;
};

export { readCards };

export async function findCard(id: string) {
  return readCards(getDb(), [id])[0] ?? null;
}
export async function listCards() {
  return readCards(getDb());
}

function readLabels(db: NodeSQLiteDatabase): ManagedLabel[] {
  return db
    .select({
      id: labels.id,
      name: labels.name,
      kind: labels.kind,
      description: labels.description,
      usageCount: count(assignments.cardId),
    })
    .from(labels)
    .leftJoin(assignments, eq(labels.id, assignments.labelId))
    .groupBy(labels.id)
    .orderBy(labels.nameKey, labels.id)
    .all();
}
export async function listLabels() {
  return readLabels(getDb());
}

export async function getBoardSnapshot() {
  return getDb().transaction((tx) => ({
    memories: readCards(tx),
    vocabulary: readLabels(tx),
    relationshipDecisions: tx
      .select({
        firstId: decisions.firstId,
        secondId: decisions.secondId,
        decision: decisions.decision,
      })
      .from(decisions)
      .orderBy(decisions.firstId, decisions.secondId)
      .all(),
    pendingMemories: tx
      .select()
      .from(captures)
      .where(isNotNull(captures.pending))
      .orderBy(captures.capturedAt, captures.id)
      .all()
      .map(({ id, pending, capturedAt }) => ({
        id,
        body: pending!.body,
        createdAt: new Date(capturedAt),
        title: pending!.title ?? null,
        kind: pending!.kind ?? null,
        sourceIds: pending!.sourceIds ?? null,
      })),
  }));
}

function touchAssigned(db: NodeSQLiteDatabase, ids: string[]) {
  db.update(cards)
    .set({ updatedAt: Date.now() })
    .where(
      inArray(
        cards.id,
        db
          .select({ id: assignments.cardId })
          .from(assignments)
          .where(inArray(assignments.labelId, ids)),
      ),
    )
    .run();
}

function labelValues(db: NodeSQLiteDatabase, label: LabelInput, id?: string) {
  const nameKey = labelKey(label.name);
  const existing = db.select().from(labels).where(eq(labels.nameKey, nameKey)).get();
  if (existing && existing.id !== id)
    throw Object.assign(new Error("Duplicate label"), { code: "duplicate_label" });
  return { ...label, nameKey };
}

function insertLabel(db: NodeSQLiteDatabase, label: LabelInput): ManagedLabel {
  const id = crypto.randomUUID();
  db.insert(labels)
    .values({ id, ...labelValues(db, label) })
    .run();
  return { id, ...label, usageCount: 0 };
}

export async function createLabel(label: LabelInput) {
  return writeBoard((tx) => insertLabel(tx, label));
}
export async function updateLabel(id: string, label: LabelInput) {
  return writeBoard((tx) => {
    const before = tx.select().from(labels).where(eq(labels.id, id)).get();
    if (!before) return null;
    tx.update(labels)
      .set(labelValues(tx, label, id))
      .where(eq(labels.id, id))
      .run();
    if (before.name !== label.name || before.kind !== label.kind) touchAssigned(tx, [id]);
    return readLabels(tx).find((entry) => entry.id === id) ?? null;
  });
}
export async function deleteLabel(id: string) {
  return writeBoard((tx) => {
    touchAssigned(tx, [id]);
    return !!tx.delete(labels).where(eq(labels.id, id)).run().changes;
  });
}

export async function mergeLabels({ kind, sourceIds, target }: MergeLabelsInput) {
  return writeBoard((tx) => {
    const ids = "id" in target ? [...sourceIds, target.id] : sourceIds;
    const matches = tx
      .select({ count: count() })
      .from(labels)
      .where(and(eq(labels.kind, kind), inArray(labels.id, ids)))
      .get();
    // Every ID must still exist, be distinct and belong to the selected kind.
    if (!sourceIds.length || matches?.count !== ids.length) return false;

    const targetId = "id" in target ? target.id : insertLabel(tx, { ...target, kind }).id;
    touchAssigned(tx, sourceIds);

    // Keep an existing target in place. Otherwise reuse the first source slot
    // so even a full card can merge without disturbing other labels.
    const existing = tx
      .select({ id: assignments.cardId })
      .from(assignments)
      .where(eq(assignments.labelId, targetId));
    const slots = tx
      .select({ cardId: assignments.cardId, first: min(assignments.ordinal).as("first") })
      .from(assignments)
      .where(and(inArray(assignments.labelId, sourceIds), notInArray(assignments.cardId, existing)))
      .groupBy(assignments.cardId)
      .as("slots");
    tx.update(assignments)
      .set({ labelId: targetId })
      .from(slots)
      .where(and(eq(assignments.cardId, slots.cardId), eq(assignments.ordinal, slots.first)))
      .run();
    // The remaining source assignments cascade away with their labels.
    tx.delete(labels).where(inArray(labels.id, sourceIds)).run();
    return true;
  });
}

function assign(db: NodeSQLiteDatabase, cardId: string, names: string[]) {
  const keys = [...new Set(names.map(labelKey))];
  const catalog = db.select().from(labels).where(inArray(labels.nameKey, keys)).all();
  const byKey = new Map(catalog.map((label) => [label.nameKey, label.id]));
  if (byKey.size !== keys.length)
    throw Object.assign(new Error("Unknown tag or topic"), { code: "unknown_label" });
  db.delete(assignments).where(eq(assignments.cardId, cardId)).run();
  if (keys.length)
    db.insert(assignments)
      .values(
        keys.map((key, ordinal) => ({
          cardId,
          labelId: byKey.get(key)!,
          ordinal,
        })),
      )
      .run();
}

export function insertCardRow(db: NodeSQLiteDatabase, card: CardInput, createdAt = Date.now()) {
  const { tags, topics, position, ...content } = card;
  db.insert(cards)
    .values({ ...content, ...position, createdAt, updatedAt: createdAt })
    .run();
  assign(db, card.id, [...tags, ...topics]);
}

function createCard(db: NodeSQLiteDatabase, card: CardInput) {
  const [existing] = readCards(db, [card.id]);
  if (existing) return existing;
  insertCardRow(db, card);
  return readCards(db, [card.id])[0];
}

export async function insertCard(card: CardInput) {
  return writeBoard((tx) => createCard(tx, card));
}
export async function insertAutoPlacedCard(
  card: Omit<CardInput, "position">,
  computePosition: (existingCards: Card[]) => CardInput["position"],
) {
  return writeBoard((tx) =>
    createCard(tx, cardInputSchema.parse({ ...card, position: computePosition(readCards(tx)) })),
  );
}

export class CardValidationError extends Error {}
export type PartialCardChanges = Omit<CardChanges, "tags" | "topics"> & {
  tags?: string[];
  topics?: string[];
};

export async function patchCard(id: string, changes: PartialCardChanges) {
  return writeBoard((tx) => {
    const [existing] = readCards(tx, [id]);
    if (!existing) return null;
    const parsed = cardChangesSchema.safeParse(
      changes.tags || changes.topics
        ? {
            ...changes,
            tags: changes.tags ?? existing.tags,
            topics: changes.topics ?? existing.topics,
          }
        : changes,
    );
    if (!parsed.success)
      throw new CardValidationError(parsed.error.issues[0]?.message ?? "Invalid card update.");
    const { tags, topics, position, archived, kind, title, body } = parsed.data;
    const edited =
      tags !== undefined || kind !== undefined || title !== undefined || body !== undefined;
    tx.update(cards)
      .set({ ...position, archived, kind, title, body, updatedAt: edited ? Date.now() : undefined })
      .where(eq(cards.id, id))
      .run();
    if (tags && topics) assign(tx, id, [...tags, ...topics]);
    return readCards(tx, [id])[0];
  });
}
export async function updateCard(id: string, changes: CardChanges) {
  return patchCard(id, changes);
}

export async function removeCard(id: string) {
  return writeBoard((tx) => {
    if (!tx.delete(cards).where(eq(cards.id, id)).run().changes) return false;
    tx.update(captures)
      .set({ fingerprint: null })
      .where(and(eq(captures.id, id), isNull(captures.pending)))
      .run();
    return true;
  });
}

export async function updateCardPositions(
  positions: CardPositionUpdate[],
  expectedBoard?: CardPositionUpdate[],
) {
  return writeBoard((tx) => {
    const affected = expectedBoard ? undefined : positions.map(({ id }) => id);
    const current = new Map(readCards(tx, affected).map((card) => [card.id, card]));
    if (expectedBoard) {
      const active = [...current.values()].filter((card) => !card.archived);
      const expected = new Map(expectedBoard.map(({ id, position }) => [id, position]));
      if (
        expected.size !== active.length ||
        active.some(({ id, position }) => {
          const point = expected.get(id);
          return !point || point.x !== position.x || point.y !== position.y;
        })
      )
        return null;
    }
    if (positions.some(({ id }) => !current.has(id))) return null;
    return positions.map(({ id, position }) => {
      tx.update(cards).set(position).where(eq(cards.id, id)).run();
      return { ...current.get(id)!, position };
    });
  });
}

export async function recordEnrichmentAttemptStarted(attempt: EnrichmentAttemptStarted) {
  getDb()
    .insert(attempts)
    .values({
      ...attempt,
      status: "started",
      titleSource: attempt.titleSource ?? "generated",
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .run();
}

export async function recordExplorationRunStarted(run: ExplorationRun) {
  getDb()
    .insert(runs)
    .values({ ...run, status: "started", promptVersion: "exploration-v1", createdAt: Date.now() })
    .onConflictDoNothing()
    .run();
}

export async function recordExplorationRunCompleted(run: CompletedExplorationRun) {
  getDb()
    .update(runs)
    .set({
      status: run.status,
      latencyMs: run.latencyMs,
      errorCode: run.errorCode,
      ...run.metrics,
      ...run.usage,
      completedAt: Date.now(),
    })
    .where(eq(runs.id, run.id))
    .run();
}

export function insertExplorationEvent(
  db: NodeSQLiteDatabase,
  event: ExplorationEvent & { cardId?: string },
) {
  if (
    event.runId &&
    db.select().from(runs).where(eq(runs.id, event.runId)).get()?.sessionId !== event.sessionId
  )
    return;
  db.insert(events)
    .values({ ...event, id: crypto.randomUUID(), createdAt: Date.now() })
    .onConflictDoNothing()
    .run();
}

export async function recordExplorationEvent(event: ExplorationEvent) {
  insertExplorationEvent(getDb(), event);
}

function completeAttempt(attempt: EnrichmentAttemptSucceeded | EnrichmentAttemptFailed) {
  const failed = "errorCode" in attempt;
  const { usage, ...metadata } = attempt;
  const values = {
    ...metadata,
    ...usage,
    status: failed ? ("failed" as const) : ("succeeded" as const),
    titleSource: attempt.titleSource ?? "generated",
    explorationSessionId: attempt.explorationSessionId ?? null,
    explorationRunId: attempt.explorationRunId ?? null,
    errorCode: failed ? attempt.errorCode : null,
    generatedTitleFingerprint: failed ? null : attempt.generatedTitleFingerprint,
    generatedTagFingerprints: failed ? null : attempt.generatedTagFingerprints,
    generatedTagCount: failed ? null : attempt.generatedTagCount,
    vocabularyReuseCount: failed ? null : attempt.vocabularyReuseCount,
    completedAt: Date.now(),
  };
  getDb()
    .insert(attempts)
    .values({ ...values, createdAt: Date.now() })
    .onConflictDoUpdate({ target: attempts.id, set: values })
    .run();
}
export async function recordEnrichmentAttemptSucceeded(attempt: EnrichmentAttemptSucceeded) {
  completeAttempt(attempt);
}
export async function recordEnrichmentAttemptFailed(attempt: EnrichmentAttemptFailed) {
  completeAttempt(attempt);
}

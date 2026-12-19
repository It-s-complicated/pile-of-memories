import { hash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import type { NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import type { Card } from "../../card";
import { parseMarkdown } from "../../markdown.ts";
import { assignments, cards, labels } from "./schema.ts";

// Neither position nor the millisecond edit timestamp identifies retrieval input.
export function relationshipFingerprint({ kind, title, body, tags, topics }: Card) {
  return hash("sha256", JSON.stringify([kind, title, body, tags, topics]));
}

export function readCards(db: NodeSQLiteDatabase, ids?: string[]): Card[] {
  const rows = db
    .select({ card: cards, name: labels.name, kind: labels.kind })
    .from(cards)
    .leftJoin(assignments, eq(assignments.cardId, cards.id))
    .leftJoin(labels, eq(assignments.labelId, labels.id))
    .where(ids && inArray(cards.id, ids))
    .orderBy(cards.createdAt, cards.id, assignments.ordinal)
    .all();
  const result = new Map<string, Card>();
  for (const { card: row, name, kind } of rows) {
    let card = result.get(row.id);
    if (!card) {
      const { x, y, createdAt, updatedAt, ...content } = row;
      card = {
        ...content,
        position: { x, y },
        tags: [],
        topics: [],
        links: parseMarkdown(row.body).links,
        createdAt: new Date(createdAt).toISOString(),
        updatedAt: new Date(updatedAt).toISOString(),
      };
      result.set(row.id, card);
    }
    if (name && kind) card[kind === "tag" ? "tags" : "topics"].push(name);
  }
  return [...result.values()];
}

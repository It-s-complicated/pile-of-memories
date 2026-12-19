import { hash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { z } from "zod";
import { cards } from "./db/schema.ts";

export const embeddingBoardPath = z
  .string()
  .regex(/^\.data\/[\w.-]+\.sqlite$/)
  .or(z.literal(".data/snapshot/board.sqlite"));

const vector = z
  .array(z.number())
  .min(1)
  .refine((values) => {
    const norm = Math.hypot(...values);
    return norm > 0 && Number.isFinite(norm);
  }, "Invalid embedding norm");

export function embeddingInput(model: string, { title, body }: { title: string; body: string }) {
  const text = `${title}\n\n${body}`;
  return { text, fingerprint: hash("sha256", JSON.stringify([model, text])) };
}

// Always start from the live board, never from the contents of the disposable cache.
function activeInputs(board: DatabaseSync, model: string) {
  return drizzle({ client: board })
    .select({ id: cards.id, title: cards.title, body: cards.body })
    .from(cards)
    .where(eq(cards.archived, false))
    .orderBy(cards.id)
    .all()
    .map((card) => ({ id: card.id, title: card.title, ...embeddingInput(model, card) }));
}

function activeMemories(board: DatabaseSync, cache: DatabaseSync, model: string) {
  const rows = cache.prepare("SELECT id, fingerprint, vector FROM embeddings").all();
  const cached = new Map(rows.map((row) => [row.id, row]));
  const active = activeInputs(board, model).map((card) => {
    const row = cached.get(card.id);
    return {
      ...card,
      values:
        row?.fingerprint === card.fingerprint
          ? vector.parse(JSON.parse(String(row.vector)))
          : undefined,
    };
  });
  return { active, cachedCount: cached.size };
}

export function indexMemories(
  board: DatabaseSync,
  cache: DatabaseSync,
  model: string,
  encode: (texts: string[]) => unknown,
) {
  cache.exec(`CREATE TABLE IF NOT EXISTS embeddings (
    id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, vector TEXT NOT NULL
  ) STRICT`);
  const { active, cachedCount } = activeMemories(board, cache, model);
  const missing = active.filter((card) => !card.values);
  const counts = { indexed: missing.length, reused: active.length - missing.length };
  if (missing.length) {
    const generated = z
      .array(vector)
      .length(missing.length)
      .parse(encode(missing.map((card) => card.text)));
    missing.forEach((card, i) => {
      card.values = generated[i];
    });
  }
  if (active.some((card) => card.values?.length !== active[0].values?.length))
    throw new Error("Incompatible embedding dimensions");

  if (!missing.length && active.length === cachedCount) return counts;
  // Cards can change while Python runs. Keep finished work for unaffected
  // inputs; the post-commit notification will pick up new or changed ones.
  const current = new Map(
    activeInputs(board, model).map(({ id, fingerprint }) => [id, fingerprint]),
  );
  drizzle({ client: cache }).transaction(() => {
    cache.exec("DELETE FROM embeddings");
    const save = cache.prepare("INSERT INTO embeddings (id, fingerprint, vector) VALUES (?, ?, ?)");
    for (const card of active) {
      if (current.get(card.id) === card.fingerprint)
        save.run(card.id, card.fingerprint, JSON.stringify(card.values));
    }
  });
  return counts;
}

export function relatedMemories(
  board: DatabaseSync,
  cache: DatabaseSync,
  model: string,
  seedId: string,
  limit = 10,
) {
  const neighbors = currentNeighbors(board, cache, model, seedId, limit);
  if (!neighbors)
    throw new Error("No current embedding for this active card. Check the ID and run index.");
  return neighbors;
}

export function currentNeighbors(
  board: DatabaseSync,
  cache: DatabaseSync,
  model: string,
  seedId: string,
  limit: number,
) {
  return neighborLookup(board, cache, model)(seedId, limit);
}

// Parse and normalize the current vectors once, even when ranking every active seed.
export function neighborLookup(board: DatabaseSync, cache: DatabaseSync, model: string) {
  const { active } = activeMemories(board, cache, model);
  const directions = new Map<string, number[]>();
  for (const { id, values } of active) {
    if (!values) continue;
    const norm = Math.hypot(...values);
    directions.set(
      id,
      values.map((value) => value / norm),
    );
  }

  return (seedId: string, limit: number) => {
    const seed = directions.get(seedId);
    if (!seed) return undefined;
    const results = [];
    for (const { id, title } of active) {
      const values = directions.get(id);
      if (id === seedId || !values) continue;
      if (values.length !== seed.length) throw new Error("Incompatible embedding dimensions");
      const score = values.reduce((sum, value, i) => sum + value * seed[i], 0);
      results.push({ id, title, score });
    }
    // Stable sort preserves card ID order for ties.
    return results.sort((a, b) => b.score - a.score).slice(0, limit);
  };
}

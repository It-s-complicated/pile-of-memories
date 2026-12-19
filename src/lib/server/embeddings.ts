import { hash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-sqlite";
import { z } from "zod";
import { cards } from "./db/schema.ts";

const vector = z
  .array(z.number())
  .min(1)
  .refine((values) => {
    const norm = Math.hypot(...values);
    return norm > 0 && Number.isFinite(norm);
  }, "Invalid embedding norm");

// Always start from the live board, never from the contents of the disposable cache.
function activeMemories(board: DatabaseSync, cache: DatabaseSync, model: string) {
  const rows = cache.prepare("SELECT id, fingerprint, vector FROM embeddings").all();
  const cached = new Map(rows.map((row) => [row.id, row]));
  const active = drizzle({ client: board })
    .select({ id: cards.id, title: cards.title, body: cards.body })
    .from(cards)
    .where(eq(cards.archived, false))
    .orderBy(cards.id)
    .all()
    .map(({ id, title, body }) => {
      const text = `${title}\n\n${body}`;
      const fingerprint = hash("sha256", JSON.stringify([model, text]));
      const row = cached.get(id);
      return {
        id,
        title,
        text,
        fingerprint,
        values:
          row?.fingerprint === fingerprint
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

  // Publish one complete snapshot, also removing vectors for deleted/archived cards.
  if (!missing.length && active.length === cachedCount) return counts;
  drizzle({ client: cache }).transaction(() => {
    cache.exec("DELETE FROM embeddings");
    const save = cache.prepare("INSERT INTO embeddings (id, fingerprint, vector) VALUES (?, ?, ?)");
    for (const card of active) save.run(card.id, card.fingerprint, JSON.stringify(card.values));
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
  const { active } = activeMemories(board, cache, model);
  const seed = active.find((card) => card.id === seedId)?.values;
  if (!seed) return undefined;
  const seedNorm = Math.hypot(...seed);
  const direction = seed.map((value) => value / seedNorm);
  const results = [];
  for (const { id, title, values } of active) {
    if (id === seedId || !values) continue;
    if (values.length !== seed.length) throw new Error("Incompatible embedding dimensions");
    const norm = Math.hypot(...values);
    const score = values.reduce((sum, value, i) => sum + (value / norm) * direction[i], 0);
    results.push({ id, title, score });
  }
  // Stable sort preserves card ID order for ties.
  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}

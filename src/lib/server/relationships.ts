import { hash } from "node:crypto";
import { and, count, eq, inArray, or } from "drizzle-orm";
import type { NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import { z } from "zod";
import type { Card } from "../card";
import { readCards } from "./database";
import { getDb } from "./db/client";
import { cards, decisions, discoveries, relationshipDecisions } from "./db/schema";

// Neither position nor the millisecond edit timestamp identifies retrieval input.
function fingerprint({ kind, title, body, tags, topics }: Card) {
  return hash("sha256", JSON.stringify([kind, title, body, tags, topics]));
}

function activeSources(db: NodeSQLiteDatabase, ids: string[]) {
  return new Map(
    readCards(db, ids)
      .filter((card) => !card.archived)
      .map((card) => [card.id, fingerprint(card)]),
  );
}

// Pass the snapshots used for ranking, not cards re-read after retrieval.
export function recordDiscoveries(
  seed: Card,
  method: string,
  results: { card: Card; score: number }[],
) {
  z.string().trim().min(1).parse(method);
  getDb().transaction(
    (tx) => {
      const sources = activeSources(tx, [seed.id, ...results.map(({ card }) => card.id)]);
      function current(card: Card) {
        const digest = fingerprint(card);
        if (sources.get(card.id) !== digest)
          throw new Error("Missing, archived or stale discovery source");
        return digest;
      }
      const seedFingerprint = current(seed);
      const rows = results.map(({ card, score }, index) => ({
        seedId: seed.id,
        targetId: card.id,
        seedFingerprint,
        targetFingerprint: current(card),
        method,
        rank: index + 1,
        score: z.number().parse(score),
      }));
      tx.delete(discoveries).where(eq(discoveries.seedId, seed.id)).run();
      if (rows.length) tx.insert(discoveries).values(rows).run();
    },
    { behavior: "immediate" },
  );
}

const decisionSchema = z.enum(relationshipDecisions).nullable();

// null undoes the current decision without modifying either seed's evidence.
export function setRelationshipDecision(
  a: string,
  b: string,
  decision: z.infer<typeof decisionSchema>,
) {
  decisionSchema.parse(decision);
  const [firstId, secondId] = a < b ? [a, b] : [b, a];
  getDb().transaction(
    (tx) => {
      const active = tx
        .select({ count: count() })
        .from(cards)
        .where(and(inArray(cards.id, [a, b]), eq(cards.archived, false)))
        .get();
      if (active?.count !== 2) throw new Error("Expected two distinct active cards");
      if (decision === null) {
        tx.delete(decisions)
          .where(and(eq(decisions.firstId, firstId), eq(decisions.secondId, secondId)))
          .run();
      } else {
        tx.insert(decisions)
          .values({ firstId, secondId, decision })
          .onConflictDoUpdate({
            target: [decisions.firstId, decisions.secondId],
            set: { decision },
          })
          .run();
      }
    },
    { behavior: "immediate" },
  );
}

export function listRelationships(seedId: string, method: string) {
  return getDb().transaction((tx) => {
    const ranked = tx
      .select()
      .from(discoveries)
      .where(and(eq(discoveries.seedId, seedId), eq(discoveries.method, method)))
      .orderBy(discoveries.rank)
      .all();
    const pairs = tx
      .select()
      .from(decisions)
      .where(or(eq(decisions.firstId, seedId), eq(decisions.secondId, seedId)))
      .orderBy(decisions.firstId, decisions.secondId)
      .all();
    const owner = new Map(
      pairs.map(({ firstId, secondId, decision }) => [
        firstId === seedId ? secondId : firstId,
        decision,
      ]),
    );
    const sources = activeSources(tx, [
      seedId,
      ...ranked.map((row) => row.targetId),
      ...owner.keys(),
    ]);
    const evidence = new Map(
      ranked
        .filter(
          (row) =>
            row.seedFingerprint === sources.get(seedId) &&
            row.targetFingerprint === sources.get(row.targetId),
        )
        .map(({ targetId, rank, score }) => [targetId, { rank, score }]),
    );
    const links = [];
    const rejectedIds = [];
    for (const id of new Set([...evidence.keys(), ...owner.keys()])) {
      if (!sources.has(seedId) || !sources.has(id)) continue;
      const decision = owner.get(id) ?? null;
      if (decision === "rejected") rejectedIds.push(id);
      else links.push({ id, decision, evidence: evidence.get(id) ?? null });
    }
    return { links, rejectedIds };
  });
}

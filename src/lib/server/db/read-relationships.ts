import type { decisions, discoveries } from "./schema";

export function ownerDecisions(seedId: string, pairs: (typeof decisions.$inferSelect)[]) {
  return new Map(
    pairs.map(({ firstId, secondId, decision }) => [
      firstId === seedId ? secondId : firstId,
      decision,
    ]),
  );
}

export function currentEvidence(
  row: typeof discoveries.$inferSelect,
  sources: Map<string, string>,
) {
  return (
    row.seedFingerprint === sources.get(row.seedId) &&
    row.targetFingerprint === sources.get(row.targetId)
  );
}

// Use the same directional evidence and symmetric owner rules for live reads and offline replay.
export function resolveRelationships(
  seedId: string,
  ranked: (typeof discoveries.$inferSelect)[],
  owner: ReturnType<typeof ownerDecisions>,
  sources: Map<string, string>,
) {
  const evidence = new Map(
    ranked
      .filter((row) => currentEvidence(row, sources))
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
}

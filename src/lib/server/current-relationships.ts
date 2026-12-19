import { currentDiscoveryMethod } from "./embedding-worker";
import { listRelationships } from "./relationships";
import { rankJudgments } from "./relationship-judgments";

export function listCurrentRelationships(seedId: string) {
  // recordDiscoveries rejects empty methods, so this always preserves owner-only reads.
  const result = listRelationships(seedId, currentDiscoveryMethod() ?? "");
  try {
    result.links = rankJudgments(seedId, result.links);
  } catch {
    // Optional judgment must never hide local evidence or bypass owner decisions.
  }
  return result;
}

import { currentDiscoveryMethod } from "./embedding-worker";
import { listRelationships } from "./relationships";

export function listCurrentRelationships(seedId: string) {
  // recordDiscoveries rejects empty methods, so this always preserves owner-only reads.
  return listRelationships(seedId, currentDiscoveryMethod() ?? "");
}

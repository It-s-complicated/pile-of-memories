import { command, query } from "$app/server";
import { error } from "@sveltejs/kit";
import { z } from "zod";
import { cardIdSchema } from "#lib/card.js";
import { listCurrentRelationships } from "#lib/server/current-relationships.js";
import { relationshipDecisions } from "#lib/server/db/schema.js";
import { requirePrivateBoard } from "#lib/server/private-board.js";
import { setRelationshipDecision } from "#lib/server/relationships.js";

function current(seedId: string) {
  try {
    return listCurrentRelationships(seedId);
  } catch {
    error(503, "Could not load related memories.");
  }
}

export const getRelatedMemories = query(cardIdSchema, (seedId) => {
  requirePrivateBoard();
  const { links, rejectedIds } = current(seedId);
  return {
    owned: links.flatMap(({ id, decision }) => (decision ? [{ id, decision }] : [])),
    suggestedIds: links
      .filter(({ decision }) => !decision)
      .slice(0, 5)
      .map(({ id }) => id),
    rejectedIds,
  };
});

const input = z
  .strictObject({
    seedId: cardIdSchema,
    targetId: cardIdSchema,
    decision: z.enum(relationshipDecisions),
    undo: z.boolean().default(false),
  })
  .refine(({ seedId, targetId }) => seedId !== targetId);

export const saveRelationship = command(input, ({ seedId, targetId, decision, undo }) => {
  requirePrivateBoard();
  // Don't act on a stale suggestion or undo a different decision made in another tab.
  const { links, rejectedIds } = current(seedId);
  const link = links.find(({ id }) => id === targetId);
  const previous = rejectedIds.includes(targetId) ? "rejected" : (link?.decision ?? null);
  if (previous !== (undo ? decision : null) || (!undo && decision !== "manual" && !link)) {
    error(409, "This relationship has changed. Check the refreshed list.");
  }
  try {
    setRelationshipDecision(seedId, targetId, undo ? null : decision);
  } catch {
    error(503, "Could not save this decision. Check that both memories are still active.");
  }
});

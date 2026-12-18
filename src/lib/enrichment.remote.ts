import { command } from "$app/server";
import { error } from "@sveltejs/kit";
import { enrichmentInputSchema } from "#lib/enrichment.js";
import { listLabels } from "#lib/server/database.js";
import { runEnrichment } from "#lib/server/enrichment-attempt.js";
import { requirePrivateBoard } from "#lib/server/private-board.js";

export const enrichMemory = command(enrichmentInputSchema, async (input) => {
  requirePrivateBoard();
  const vocabulary = await listLabels().catch(() =>
    error(503, "Could not load tag and topic definitions."),
  );
  return runEnrichment(input, vocabulary).catch(() => error(502, "AI enrichment is unavailable"));
});

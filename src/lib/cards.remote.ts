import { command, form, getRequestEvent, query } from "$app/server";
import * as z from "zod";
import { error } from "@sveltejs/kit";
import {
  captureInputSchema,
  updateCardFormSchema,
  type CardChanges,
  deleteCardCommandSchema,
  updateCardCommandSchema,
  updateCardPositionsCommandSchema,
} from "#lib/card.js";
import {
  listCards,
  removeCard as removeCardFromDatabase,
  updateCard as updateCardInDatabase,
  updateCardPositions as updateCardPositionsInDatabase,
} from "#lib/server/database.js";
import { streamCardSnapshots } from "#lib/server/card-changes.js";
import { saveCapture } from "#lib/server/captures.js";
import { requirePrivateBoard } from "#lib/server/private-board.js";

function databaseUnavailable(): never {
  error(503, "Database unavailable");
}

const databaseErrorSchema = z.object({ code: z.string() }).loose();
function databaseFailure(caught: unknown): never {
  if (databaseErrorSchema.safeParse(caught).data?.code === "unknown_label") {
    error(
      409,
      "A selected tag or topic was renamed or deleted. Remove the old selection and choose its current name. Your text has been kept.",
    );
  }
  databaseUnavailable();
}

export const getLiveCards = query.live(async function* () {
  requirePrivateBoard();
  const signal = getRequestEvent().request.signal;

  try {
    yield* streamCardSnapshots(listCards, signal);
  } catch {
    if (!signal.aborted) databaseUnavailable();
  }
});

export const captureMemory = command(captureInputSchema, async (input) => {
  requirePrivateBoard();
  const saved = await saveCapture(input).catch(databaseFailure);
  if (saved === "unavailable")
    error(
      410,
      "The original memory is no longer available. Save this draft as a new memory instead.",
    );
  if (saved === "changed")
    error(409, "An earlier version was saved. You can save this edited draft as a new memory.");
  return { id: input.id };
});

async function persistCardChanges(id: string, changes: CardChanges) {
  const card = await updateCardInDatabase(id, changes).catch(databaseFailure);
  if (!card) error(404, "Card not found");
  return card;
}

export const saveCard = form(updateCardFormSchema, async ({ id, changes }) => {
  requirePrivateBoard();
  return persistCardChanges(id, changes);
});

export const updateCard = command(updateCardCommandSchema, async ({ id, changes }) => {
  requirePrivateBoard();
  return persistCardChanges(id, changes);
});

export const updateCardPositions = command(
  updateCardPositionsCommandSchema,
  async ({ positions, expectedBoard }) => {
    requirePrivateBoard();

    const cards = await updateCardPositionsInDatabase(positions, expectedBoard).catch(
      databaseUnavailable,
    );
    if (!cards && expectedBoard)
      error(409, "Board changed. Reorganize again to preview the current layout.");

    if (!cards) error(404, "Card not found");
    return cards;
  },
);

export const deleteCard = command(deleteCardCommandSchema, async ({ id }) => {
  requirePrivateBoard();

  const removed = await removeCardFromDatabase(id).catch(databaseUnavailable);

  if (!removed) error(404, "Card not found");
});

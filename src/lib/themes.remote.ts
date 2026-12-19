import { command, getRequestEvent, query } from "$app/server";
import { error } from "@sveltejs/kit";
import { themeActionSchema } from "./themes";
import { requirePrivateBoard } from "./server/private-board";
import { streamCardSnapshots } from "./server/card-changes";
import { listThemes, changeTheme, reviewContext, storeProposals } from "./server/themes";
import { generateThemeReview } from "./server/theme-review";

export const getLiveThemes = query.live(async function* () {
  requirePrivateBoard();
  const signal = getRequestEvent().request.signal;
  try {
    yield* streamCardSnapshots(listThemes, signal);
  } catch {
    if (!signal.aborted) error(503, "Could not load Living Themes.");
  }
});

export const editTheme = command(themeActionSchema, async (input) => {
  requirePrivateBoard();
  const id = changeTheme(input);
  if (!id) error(409, "The theme or its memories changed. Reopen the theme and try again.");
  return id;
});

export const reviewThemes = command(async () => {
  requirePrivateBoard();
  const context = reviewContext();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const proposals = await generateThemeReview(context, controller).catch(() =>
      error(502, "Could not generate a valid review. Check OpenCode or try again."),
    );
    const count = storeProposals(context, proposals);
    if (count === null) error(409, "The pile changed during review. Please review again.");
    return count;
  } finally {
    clearTimeout(timer);
  }
});

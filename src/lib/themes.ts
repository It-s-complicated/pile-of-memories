import { marked } from "marked";
import { parseMarkdown } from "./markdown";
import * as z from "zod";

export const themeDraftSchema = z.object({
  title: z.string().trim().min(1),
  body: z.string(),
  cardIds: z.array(z.uuid()).refine((ids) => new Set(ids).size === ids.length),
});
export type ThemeDraft = z.infer<typeof themeDraftSchema>;
export type Theme = ThemeDraft & {
  id: string;
  updatedAt: number;
  status: "active" | "proposed" | "hidden";
  excludedIds: string[];
  pending: (ThemeDraft & { proposedAt: number }) | null;
};

const target = z.object({ id: z.uuid(), updatedAt: z.int() });
export const themeActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), draft: themeDraftSchema }),
  target.extend({ action: z.literal("save"), draft: themeDraftSchema }),
  target.extend({ action: z.enum(["hide", "unhide", "delete", "accept", "keep", "split"]) }),
  target.extend({ action: z.literal("membership"), cardId: z.uuid(), include: z.boolean() }),
]);
export type ThemeAction = z.infer<typeof themeActionSchema>;

// Recheck at acceptance too. Sources can disappear after the model returns.
export function validProposalSources(
  { body, cardIds }: ThemeDraft,
  active: { has(id: string): boolean },
) {
  const ids = new Set(cardIds);
  if (ids.size !== cardIds.length || !cardIds.every((id) => active.has(id))) return false;
  const citations: string[] = [];
  void marked.walkTokens(parseMarkdown(body).tokens, (token) => {
    if (token.type === "link") citations.push(token.href);
  });
  return (
    citations.length > 0 &&
    citations.every((href) => href.startsWith("?memory=") && ids.has(href.slice("?memory=".length)))
  );
}

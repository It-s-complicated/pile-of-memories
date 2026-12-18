import * as z from "zod";
import { Lexer, marked } from "marked";
import { cardIdSchema, cardKindSchema } from "./card";
import { canonicalizeLabels, labelSchema } from "./labels";
import { explorationOriginSchema } from "./exploration-analytics";

export const enrichmentInputSchema = z
  .object({
    description: z.string().trim().min(1).max(8_000),
    title: z.string().trim().min(1).max(80).optional(),
    kind: cardKindSchema.optional(),
    sourceIds: z.array(cardIdSchema).max(8).optional(),
    exploration: explorationOriginSchema.optional(),
  })
  .strict();

export const enrichmentOutputSchema = z
  .object({
    kind: cardKindSchema,
    title: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .refine((value) => !value.includes("\0")),
    tags: z.array(labelSchema).max(5).transform(canonicalizeLabels),
    topics: z.array(labelSchema).max(5).transform(canonicalizeLabels),
  })
  .strict()
  .refine(({ tags, topics }) => tags.length + topics.length <= 5, {
    message: "Too many suggested labels",
  });

export type EnrichmentInput = z.infer<typeof enrichmentInputSchema>;
export type EnrichmentOutput = z.infer<typeof enrichmentOutputSchema>;

/** Board links only, including relative links in Markdown and same-origin URLs. */
export function memorySourceIds(description: string, origin: string): string[] {
  if (!description.includes("memory=")) return [];
  const ids = new Set<string>();
  void marked.walkTokens(Lexer.lex(description, { gfm: true, breaks: true }), (token) => {
    if (token.type !== "link") return;
    const url = URL.parse(token.href, origin);
    if (url?.origin !== origin) return;
    const id = cardIdSchema.safeParse(url.searchParams.get("memory"));
    if (id.success) ids.add(id.data);
  });
  return [...ids];
}

export function fallbackTitle(description: string): string {
  return (
    description
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean)
      ?.slice(0, 80)
      .toWellFormed() || "Untitled memory"
  );
}

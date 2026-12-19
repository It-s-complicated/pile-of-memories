import type { Card } from "../card";

export const CANDIDATE_LIMIT = 24;
const MATCH_LIMIT = 16;

// Supply only current neighbors of this seed, in descending similarity order.
export function explorationCandidates(
  seed: Card,
  cards: Card[],
  question: string,
  semanticIds: readonly string[] = [],
  ownerIds: readonly string[] = [],
): Card[] {
  const active = new Map<string, Card>();
  for (const card of cards) {
    if (!card.archived && card.id !== seed.id) active.set(card.id, card);
  }
  // Owner links get first consideration, not automatic inclusion in the answer.
  const linked: Card[] = [];
  for (const id of ownerIds) {
    const card = active.get(id);
    if (!card) continue;
    linked.push(card);
    active.delete(id);
    if (linked.length === CANDIDATE_LIMIT) return linked;
  }
  const semantic = new Map<string, number>();
  for (const id of semanticIds) {
    if (active.has(id) && !semantic.has(id)) semantic.set(id, 1 / (semantic.size + 1));
    if (semantic.size === CANDIDATE_LIMIT) break;
  }
  const others = [...active.values()];
  if (linked.length + others.length <= CANDIDATE_LIMIT && !semantic.size)
    return [...linked, ...others];

  const terms = new Set(
    `${seed.title} ${seed.body} ${question}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [],
  );
  const labels = new Set([...seed.tags, ...seed.topics].map((label) => label.toLowerCase()));
  const ranked = others
    .map((card) => {
      const words = new Set(
        `${card.title} ${card.body}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [],
      );
      return {
        card,
        weight:
          [...words].filter((word) => terms.has(word)).length +
          [...card.tags, ...card.topics].filter((label) => labels.has(label.toLowerCase())).length *
            4,
      };
    })
    .toSorted((a, b) => b.weight - a.weight || a.card.id.localeCompare(b.card.id));

  // Combine ranks, not raw cosine and keyword scores. Zero-overlap cards get
  // no lexical credit just for sorting early by UUID. Stable ties favor text.
  if (semantic.size) {
    ranked.forEach((match, index) => {
      match.weight = (match.weight ? 1 / (index + 1) : 0) + (semantic.get(match.card.id) ?? 0);
    });
    ranked.sort((a, b) => b.weight - a.weight);
  }

  const matches = ranked.slice(0, Math.max(0, MATCH_LIMIT - linked.length)).map(({ card }) => card);
  const ids = new Set(matches.map((card) => card.id));
  const recent = others
    .filter((card) => !ids.has(card.id))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
    .slice(0, CANDIDATE_LIMIT - linked.length - matches.length);
  return [...linked, ...matches, ...recent];
}

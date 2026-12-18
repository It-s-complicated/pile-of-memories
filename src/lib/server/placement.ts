import type { Card, CardInput } from "#lib/card.js";
import { DEFAULT_CARD_SIZE, findClusterPosition } from "#lib/cluster-layout.js";

// The server has no Svelte Flow measurements. Reserve MemoryNode's full 13rem
// Markdown viewport and allow for padding, metadata and the collapsed links row.
// Arrange mode leaves room for as few as six wide letters per title line.
// A labels-only draft reserves the capture limit; MCP can supply a longer title.
function placementSize(
  card: Pick<CardInput, "tags" | "topics"> & Partial<Pick<CardInput, "title" | "body">>,
) {
  const markdown = card.body === "" ? 0 : 13 * 16;
  const title = Math.ceil((card.title?.length ?? 80) / 6) * 24;
  // Each chip may start a new row and longer labels may wrap inside the chip.
  const labels = [...card.tags, ...card.topics].reduce(
    (height, label) => height + (label.length <= 20 ? 36 : 68),
    0,
  );
  return {
    width: DEFAULT_CARD_SIZE.width,
    height: Math.max(DEFAULT_CARD_SIZE.height, 128 + markdown + title + labels),
  };
}

export function placeMemory(
  existing: Card[],
  draft: Pick<CardInput, "tags" | "topics">,
  fallback: CardInput["position"],
): CardInput["position"] {
  const nodes = existing
    .filter((card) => !card.archived)
    .map((card) => ({
      id: card.id,
      position: card.position,
      data: card,
      ...placementSize(card),
    }));
  return findClusterPosition(nodes, draft, fallback, placementSize(draft));
}

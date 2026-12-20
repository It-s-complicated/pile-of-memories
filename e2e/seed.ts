import { openDatabase } from "../src/lib/server/db/migrate.ts";
import { assignments, cards, labels, themeCards, themes } from "../src/lib/server/db/schema.ts";

const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ferry = uuid(1);
const market = uuid(2);
const map = uuid(3);
const radio = uuid(4);

export function seedBoard(path: string) {
  const { db, close } = openDatabase(path, true);
  try {
    const walks = uuid(5);
    const sketches = uuid(6);
    db.insert(labels)
      .values([
        { id: walks, name: "Walks", nameKey: "walks", kind: "tag", description: "" },
        { id: sketches, name: "Sketches", nameKey: "sketches", kind: "topic", description: "" },
      ])
      .run();

    const memories = [
      {
        id: ferry,
        kind: "memory",
        title: "Lantern ferry",
        x: 0,
        y: 120,
        body: "A paper lantern floated past the ferry just as the harbour lights came on.",
      },
      {
        id: market,
        kind: "note",
        title: "Night market",
        x: 0,
        y: 410,
        body: "Follow the smell of roasted chestnuts to the last stall under the clock.",
      },
      {
        id: map,
        kind: "idea",
        title: "Pocket tide map",
        x: 1480,
        y: 180,
        body: "Sketch a folding map of the ferry route. Mark the steps that flood first.",
      },
      {
        id: radio,
        kind: "note",
        title: "Kitchen radio",
        x: 420,
        y: 150,
        body: "The shortwave station plays an old waltz every Sunday at noon.",
      },
    ] as const;
    for (const [index, memory] of memories.entries()) {
      const time = Date.UTC(2026, 4, 12 - index, 12);
      db.insert(cards)
        .values({ ...memory, archived: false, createdAt: time, updatedAt: time })
        .run();
    }
    db.insert(assignments)
      .values([
        { cardId: ferry, labelId: walks, ordinal: 0 },
        { cardId: market, labelId: walks, ordinal: 0 },
        { cardId: map, labelId: sketches, ordinal: 0 },
      ])
      .run();

    const time = Date.UTC(2026, 4, 13, 12);
    for (const [id, title, status, members] of [
      [uuid(7), "After dark", "active", [ferry, market]],
      [uuid(8), "On the water", "active", [ferry, map]],
      [uuid(9), "Sunday sounds", "hidden", [radio]],
      [uuid(10), "Things to draw", "proposed", [market, map]],
    ] as const) {
      const body = members
        .map((cardId) => `[${memories.find((m) => m.id === cardId)?.title}](?memory=${cardId})`)
        .join(" · ");
      db.insert(themes).values({ id, title, body, status, createdAt: time, updatedAt: time }).run();
      for (const cardId of members) {
        db.insert(themeCards).values({ themeId: id, cardId, state: "included" }).run();
      }
    }
  } finally {
    close();
  }
}

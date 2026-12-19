import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import * as z from "zod";
import {
  captureInputSchema,
  cardIdSchema,
  cardSchema,
  validDatabaseText,
} from "../src/lib/card.ts";
import { labelDefinitionSchema, labelSchema, MAX_LABELS } from "../src/lib/labels.ts";
import { parseMarkdown } from "../src/lib/markdown.ts";
import { labelKey } from "../src/lib/server/db/label-key.ts";
import { openDatabase, verifyDatabase } from "../src/lib/server/db/migrate.ts";
import {
  assignments,
  cards,
  decisions,
  labels,
  relationshipDecisions,
} from "../src/lib/server/db/schema.ts";

const timestamp = z.iso.datetime({ precision: 3 });
const pending = captureInputSchema.shape;
const v3 = z.strictObject({
  version: z.literal(3),
  exportedAt: timestamp,
  labels: z.array(labelDefinitionSchema),
  tags: z.array(labelSchema),
  topics: z.array(labelSchema),
  memories: z.array(cardSchema.strict().extend({ createdAt: timestamp, updatedAt: timestamp })),
  pendingMemories: z.array(
    z.strictObject({
      id: pending.id,
      body: pending.body,
      createdAt: timestamp,
      title: pending.title.unwrap().nullable(),
      kind: pending.kind.unwrap().nullable(),
      sourceIds: pending.sourceIds.unwrap().nullable(),
    }),
  ),
});

const exportSchema = z.discriminatedUnion("version", [
  v3,
  v3.extend({
    version: z.literal(4),
    relationshipDecisions: z.array(
      z.strictObject({
        firstId: cardIdSchema,
        secondId: cardIdSchema,
        decision: z.enum(relationshipDecisions),
      }),
    ),
  }),
]);

function readExport(file: string) {
  const raw: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file)),
  );
  const data = exportSchema.parse(raw);
  // Input schemas can trim, deduplicate or fill defaults. Never silently change an export.
  if (!isDeepStrictEqual(data, raw)) throw new Error("Noncanonical export");
  const catalog = new Map(data.labels.map((label) => [label.name, label]));
  const ids = [...data.memories, ...data.pendingMemories].map((row) => row.id);
  if (
    new Set(ids).size !== ids.length ||
    new Set(data.labels.map((label) => label.id)).size !== data.labels.length ||
    new Set(data.labels.map((label) => labelKey(label.name))).size !== data.labels.length ||
    data.labels.some(
      (label) => !validDatabaseText(label.name) || !validDatabaseText(label.description),
    ) ||
    !isDeepStrictEqual(
      data.tags,
      data.labels.filter((l) => l.kind === "tag").map((l) => l.name),
    ) ||
    !isDeepStrictEqual(
      data.topics,
      data.labels.filter((l) => l.kind === "topic").map((l) => l.name),
    )
  )
    throw new Error("Inconsistent IDs or vocabulary");

  const choices = data.version === 4 ? data.relationshipDecisions : [];
  const published = new Set(data.memories.map(({ id }) => id));
  const pairs = new Set<string>();
  for (const { firstId, secondId } of choices) {
    const pair = `${firstId}:${secondId}`;
    if (
      firstId >= secondId ||
      !published.has(firstId) ||
      !published.has(secondId) ||
      pairs.has(pair)
    )
      throw new Error("Invalid relationship pair");
    pairs.add(pair);
  }

  const rows = data.memories.map(
    ({ tags, topics, links, position, createdAt, updatedAt, ...card }) => {
      if (
        !validDatabaseText(card.title) ||
        !validDatabaseText(card.body) ||
        !isDeepStrictEqual(links, parseMarkdown(card.body).links) ||
        tags.length + topics.length > MAX_LABELS
      )
        throw new Error("Invalid card");
      const linksToLabels = [...tags, ...topics].map((name, ordinal) => {
        const label = catalog.get(name);
        if (label?.kind !== (ordinal < tags.length ? "tag" : "topic"))
          throw new Error("Invalid assignment");
        return { cardId: card.id, labelId: label.id, ordinal };
      });
      return {
        card: {
          ...card,
          ...position,
          createdAt: Date.parse(createdAt),
          updatedAt: Date.parse(updatedAt),
        },
        linksToLabels,
      };
    },
  );
  return { rows, choices, vocabulary: data.labels, skipped: data.pendingMemories.length };
}

const folder = ".data/snapshot";
function seed({ rows, choices, vocabulary, skipped }: ReturnType<typeof readExport>) {
  mkdirSync(".data", { recursive: true, mode: 0o700 });
  if (!lstatSync(".data").isDirectory()) throw new Error("Unsafe data directory");
  // Reserve the entire directory, including SQLite sidecars, before creating anything in it.
  mkdirSync(folder, { mode: 0o700 });
  const temp = `${folder}/staging.sqlite`;
  try {
    const { db, close } = openDatabase(temp, true);
    try {
      db.transaction((tx) => {
        tx.delete(labels).run();
        for (const label of vocabulary) {
          tx.insert(labels)
            .values({ ...label, nameKey: labelKey(label.name) })
            .run();
        }
        for (const { card, linksToLabels } of rows) {
          tx.insert(cards).values(card).run();
          if (linksToLabels.length) tx.insert(assignments).values(linksToLabels).run();
        }
        // Restore archived pairs too; the interactive decision command requires active cards.
        for (const choice of choices) tx.insert(decisions).values(choice).run();
      });
      verifyDatabase(db.$client);
      if (db.$client.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy !== 0)
        throw new Error("Snapshot checkpoint failed");
    } finally {
      close();
    }
    chmodSync(temp, 0o600);
    linkSync(temp, `${folder}/board.sqlite`);
  } finally {
    rmSync(temp, { force: true });
    rmSync(temp + ".lock", { force: true });
  }
  console.log(
    `Seeded ${rows.length} cards and ${vocabulary.length} labels. Skipped ${skipped} pending captures.`,
  );
}

if (import.meta.main) {
  const args = process.argv.slice(process.argv[2] === "--" ? 3 : 2);
  const { NODE_ENV, DATABASE_PREVIEW, DATABASE_PATH, COOLIFY_APP_UUID } = process.env;
  if (args.length !== 1) {
    console.error("Usage: vp run db:seed -- /path/to/memories.json");
    process.exitCode = 1;
  } else if (
    NODE_ENV === "production" ||
    DATABASE_PREVIEW === "true" ||
    DATABASE_PATH ||
    COOLIFY_APP_UUID
  ) {
    console.error(
      "Seeding requires an unconfigured local shell, not an app or preview environment.",
    );
    process.exitCode = 1;
  } else {
    let message = "Cannot read a valid v3 or v4 board export.";
    try {
      const data = readExport(args[0]);
      message = `Cannot seed ${folder}. Use a fresh directory; existing snapshots are never replaced.`;
      seed(data);
    } catch {
      // JSON, Zod and database errors can include private content.
      console.error(message);
      process.exitCode = 1;
    }
  }
}

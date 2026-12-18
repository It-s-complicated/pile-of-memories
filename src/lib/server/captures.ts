import { createHash } from "node:crypto";
import { and, count, eq, gt, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import * as z from "zod";
import { captureInputSchema, cardInputSchema, type CaptureInput } from "../card";
import { fallbackTitle, type EnrichmentOutput } from "../enrichment";
import type { LabelDefinition } from "../labels";
import { insertCardRow, insertExplorationEvent, readCards, writeBoard } from "./database";
import { getDb } from "./db/client";
import { captures, cards, labels } from "./db/schema";
import { placeMemory } from "./placement";

export async function saveCapture(
  input: CaptureInput,
): Promise<"saved" | "changed" | "unavailable"> {
  // Retain the PostgreSQL digest contract, including schema key order and
  // request ID but excluding the viewport (which can change on retry).
  const { position, ...content } = captureInputSchema.parse(input);
  const { id } = content;
  const fingerprint = createHash("sha256").update(JSON.stringify(content)).digest("hex");
  return getDb().transaction(
    (tx) => {
      const receipt = tx.select().from(captures).where(eq(captures.id, id)).get();
      if (receipt) {
        if (!receipt.fingerprint) return "unavailable";
        return receipt.fingerprint === fingerprint ? "saved" : "changed";
      }
      if (tx.select({ id: cards.id }).from(cards).where(eq(cards.id, id)).get())
        return "unavailable";
      const now = Date.now();
      tx.insert(captures)
        .values({
          id,
          fingerprint,
          pending: { ...content, position },
          capturedAt: now,
          nextAttemptAt: now,
        })
        .run();
      return "saved";
    },
    { behavior: "immediate" },
  );
}

type CaptureLease = { input: CaptureInput; attempts: number };

export async function claimCapture(): Promise<CaptureLease | null> {
  const db = getDb();
  const now = Date.now();
  const due = db
    .select({ id: captures.id })
    .from(captures)
    .where(lte(captures.nextAttemptAt, now))
    .orderBy(captures.nextAttemptAt, captures.capturedAt, captures.id)
    .limit(1);
  const row = db
    .update(captures)
    .set({ attempts: sql`${captures.attempts}+1`, nextAttemptAt: now + 90_000 })
    .where(inArray(captures.id, due))
    .returning()
    .get();
  return row ? { input: row.pending!, attempts: row.attempts } : null;
}

function active({ input, attempts }: CaptureLease) {
  return and(
    eq(captures.id, input.id),
    eq(captures.attempts, attempts),
    gt(captures.nextAttemptAt, Date.now()),
  );
}

export async function retryCapture(lease: CaptureLease) {
  getDb()
    .update(captures)
    .set({ nextAttemptAt: Date.now() + (lease.attempts === 1 ? 5000 : 20000) })
    .where(active(lease))
    .run();
}

export type CaptureEnrichment = {
  output: EnrichmentOutput;
  vocabulary: LabelDefinition[];
};

export async function publishCapture(
  lease: CaptureLease,
  enrichment?: CaptureEnrichment,
): Promise<boolean> {
  const suggested = new Set([
    ...(enrichment?.output.tags ?? []),
    ...(enrichment?.output.topics ?? []),
  ]);
  const ids =
    enrichment?.vocabulary.filter((label) => suggested.has(label.name)).map((label) => label.id) ??
    [];
  try {
    return writeBoard((tx) => {
      const row = tx.select().from(captures).where(active(lease)).get();
      if (!row?.pending) return false;
      const input = captureInputSchema.parse(row.pending);
      // Resolve identities, not old names. Ignore deleted labels even if
      // their names have been reused while the provider was working.
      const current = tx.select().from(labels).where(inArray(labels.id, ids)).all();
      const names = (kind: "tag" | "topic") =>
        ids.flatMap((id) => {
          const label = current.find((item) => item.id === id);
          return label?.kind === kind ? [label.name] : [];
        });
      const draft = {
        tags: names("tag"),
        topics: names("topic"),
        title: input.title ?? enrichment?.output.title ?? fallbackTitle(input.body),
        body: input.body,
      };
      const card = cardInputSchema.parse({
        id: row.id,
        ...draft,
        kind: input.kind ?? enrichment?.output.kind ?? "memory",
        archived: false,
        position: placeMemory(readCards(tx), draft, input.position),
      });
      if (
        !tx.update(captures).set({ pending: null, nextAttemptAt: null }).where(active(lease)).run()
          .changes
      )
        return false;
      insertCardRow(tx, card, row.capturedAt);
      const { exploration } = input;
      if (exploration) {
        try {
          tx.transaction((sp) =>
            insertExplorationEvent(sp, {
              sessionId: exploration.sessionId,
              runId: exploration.runId,
              ideaIndex: exploration.ideaIndex,
              selectedCardCount: exploration.sourceCardCount,
              event: "idea_saved",
              cardId: row.id,
            }),
          );
        } catch {
          console.warn("Could not record exploration save");
        }
      }
      return true;
    });
  } catch (error) {
    // SQLITE_CONSTRAINT (including extended codes) or bad input: retain
    // pending Markdown for repair. Other failures recover on lease expiry.
    const cause = error instanceof Error ? (error.cause ?? error) : error;
    const code = z.object({ errcode: z.number() }).safeParse(cause).data?.errcode;
    if (!(error instanceof z.ZodError) && (code === undefined || (code & 255) !== 19)) throw error;
    getDb().update(captures).set({ nextAttemptAt: null }).where(active(lease)).run();
    console.error("Memory capture needs database repair", { code: code ?? "validation" });
    return false;
  }
}

export async function overdueCaptureCount() {
  return getDb()
    .select({ count: count() })
    .from(captures)
    .where(and(isNotNull(captures.nextAttemptAt), lt(captures.capturedAt, Date.now() - 300_000)))
    .get()!.count;
}

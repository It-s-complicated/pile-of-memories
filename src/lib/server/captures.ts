import * as z from "zod";
import { captureInputSchema, cardInputSchema, type CaptureInput } from "../card";
import { fallbackTitle, type EnrichmentOutput } from "../enrichment";
import { MAX_LABELS, type LabelDefinition } from "../labels";
import { getPool, listCards, recordExplorationEvent, withPlacementLock } from "./database";
import { placeMemory } from "./placement";

// The same row becomes a content-free receipt when the card is published.
// Include the random ID, not the viewport: a retry can come from a different pan.
export async function saveCapture(
  input: CaptureInput,
): Promise<"saved" | "changed" | "unavailable"> {
  const { position, ...content } = captureInputSchema.parse(input);
  const { id, tags = [], topics = [] } = content;
  const serialized = JSON.stringify(content);
  const db = getPool();
  const inserted = await db.query(
    `INSERT INTO memory_captures (id, fingerprint, pending, supplied_label_ids)
     SELECT $1, sha256(convert_to($2, 'UTF8')), $3, ARRAY(
       SELECT id FROM unnest($4::text[]) WITH ORDINALITY AS supplied(label, ord)
       JOIN memory_labels ON lower(name) = lower(label) ORDER BY ord
     ) WHERE NOT EXISTS (SELECT 1 FROM cards WHERE id = $1)
     ON CONFLICT DO NOTHING`,
    [id, serialized, { ...content, position }, [...tags, ...topics]],
  );
  if (inserted.rowCount) return "saved";

  // A separate statement sees a simultaneous insert that won the unique constraint.
  const {
    rows: [receipt],
  } = await db.query<{ matches: boolean | null }>(
    "SELECT fingerprint = sha256(convert_to($2, 'UTF8')) AS matches FROM memory_captures WHERE id = $1",
    [id, serialized],
  );
  if (receipt?.matches == null) return "unavailable";
  return receipt.matches ? "saved" : "changed";
}

type CaptureLease = {
  input: CaptureInput;
  attempts: number;
  suppliedLabelIds: string[];
};

// The next due time doubles as crash recovery. A later claim increments attempts,
// so an old provider reply can never publish over it. No transaction spans the call.
export async function claimCapture(): Promise<CaptureLease | null> {
  const {
    rows: [row],
  } = await getPool().query<CaptureLease>(
    `UPDATE memory_captures SET attempts = attempts + 1,
       next_attempt_at = clock_timestamp() + interval '90 seconds'
     WHERE id = (
       SELECT id FROM memory_captures WHERE next_attempt_at <= now()
       ORDER BY next_attempt_at, captured_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     RETURNING pending AS input, attempts, supplied_label_ids AS "suppliedLabelIds"`,
  );
  return row ?? null;
}

export async function retryCapture({ input, attempts }: CaptureLease): Promise<void> {
  await getPool().query(
    `UPDATE memory_captures SET next_attempt_at = clock_timestamp() + $3 * interval '1 second'
     WHERE id = $1 AND attempts = $2 AND next_attempt_at > clock_timestamp()`,
    [input.id, attempts, attempts === 1 ? 5 : 20],
  );
}

export type CaptureEnrichment = {
  output: EnrichmentOutput;
  vocabulary: LabelDefinition[];
};

export async function publishCapture(
  { input, attempts, suppliedLabelIds }: CaptureLease,
  enrichment?: CaptureEnrichment,
): Promise<boolean> {
  const suggested = new Set([
    ...(enrichment?.output.tags ?? []),
    ...(enrichment?.output.topics ?? []),
  ]);
  const suggestedIds =
    enrichment?.vocabulary.filter(({ name }) => suggested.has(name)).map(({ id }) => id) ?? [];
  const ids = [...new Set([...suppliedLabelIds, ...suggestedIds])];
  return withPlacementLock(async (client) => {
    // Resolve identities, not old names: follow renames and retypes, ignore deleted
    // labels even if their names have been reused. Lock through the assignment trigger.
    const { rows: labels } = await client.query<Pick<LabelDefinition, "kind" | "name">>(
      `SELECT name, kind FROM memory_labels WHERE id = ANY($1::uuid[])
       ORDER BY array_position($1::uuid[], id) LIMIT $2 FOR SHARE`,
      [ids, MAX_LABELS],
    );
    const assignments = {
      tags: labels.filter(({ kind }) => kind === "tag").map(({ name }) => name),
      topics: labels.filter(({ kind }) => kind === "topic").map(({ name }) => name),
    };
    const draft = {
      ...assignments,
      title: input.title ?? enrichment?.output.title ?? fallbackTitle(input.body),
      body: input.body,
    };
    const card = cardInputSchema.parse({
      id: input.id,
      ...draft,
      kind: input.kind ?? enrichment?.output.kind ?? "memory",
      archived: false,
      position: placeMemory(await listCards(client), draft, input.position),
    });
    // Read the original text directly from the locked capture. A failed insert
    // rolls back without consuming the pending memory. Never upsert a card.
    const result = await client.query(
      `INSERT INTO cards (id, body, created_at, updated_at, kind, title, x, y, tags, topics)
       SELECT id, pending->>'body', captured_at, captured_at, $3, $4, $5, $6, $7, $8
       FROM memory_captures WHERE id = $1 AND attempts = $2 AND next_attempt_at > clock_timestamp()
       FOR UPDATE`,
      [
        card.id,
        attempts,
        card.kind,
        card.title,
        card.position.x,
        card.position.y,
        card.tags,
        card.topics,
      ],
    );
    if (!result.rowCount) return false;
    await client.query(
      `UPDATE memory_captures SET pending = NULL, next_attempt_at = NULL, supplied_label_ids = '{}'
       WHERE id = $1`,
      [card.id],
    );
    // Keep the idea_saved event atomic with publication but never make a
    // telemetry failure block the memory itself.
    const { exploration } = input;
    if (exploration) {
      await client.query("SAVEPOINT idea_event");
      try {
        await recordExplorationEvent(
          {
            sessionId: exploration.sessionId,
            runId: exploration.runId,
            ideaIndex: exploration.ideaIndex,
            selectedCardCount: exploration.sourceCardCount,
            event: "idea_saved",
            cardId: input.id,
          },
          client,
        );
      } catch {
        await client.query("ROLLBACK TO SAVEPOINT idea_event");
        console.warn("Could not record exploration save");
      }
    }
    return true;
  }).catch(async (error: unknown) => {
    // Invalid data or a constraint conflict won't heal on retry. Keep the text
    // exportable for repair. Transport failures instead recover on the next claim.
    const code =
      error instanceof z.ZodError
        ? "validation"
        : z.object({ code: z.string().regex(/^(22|23)[A-Z0-9]{3}$/) }).safeParse(error).data?.code;
    if (!code) throw error;
    await getPool().query(
      "UPDATE memory_captures SET next_attempt_at = NULL WHERE id = $1 AND attempts = $2 AND next_attempt_at > clock_timestamp()",
      [input.id, attempts],
    );
    console.error("Memory capture needs database repair", { code });
    return false;
  });
}

export async function overdueCaptureCount(): Promise<number> {
  const {
    rows: [row],
  } = await getPool().query<{ count: number }>(
    "SELECT count(*)::int AS count FROM memory_captures WHERE next_attempt_at IS NOT NULL AND captured_at < now() - interval '5 minutes'",
  );
  return row.count;
}

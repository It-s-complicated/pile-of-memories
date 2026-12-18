import * as z from "zod";
import { createHmac } from "node:crypto";
import { ANALYTICS_FINGERPRINT_KEY } from "$app/env/private";
import { captureInputSchema, cardInputSchema, type CaptureInput } from "../card";
import { fallbackTitle, type EnrichmentOutput } from "../enrichment";
import { MAX_LABELS, type LabelDefinition } from "../labels";
import {
  getPool,
  listCards,
  recordExplorationEvent,
  withPlacementLock,
  withTransaction,
} from "./database";
import { placeMemory } from "./placement";

// The receipt and the Markdown commit together. Retrying an uncertain write must not
// resurrect a card, overwrite edits, or acknowledge *different* Markdown as saved.
export async function saveCapture(
  input: CaptureInput,
): Promise<"saved" | "changed" | "unavailable"> {
  const { position, ...content } = captureInputSchema.parse(input);
  const { id, body, ...metadata } = content;
  const fingerprint = createHmac("sha256", ANALYTICS_FINGERPRINT_KEY)
    .update(JSON.stringify(content))
    .digest();
  return withTransaction(async (client) => {
    const reserved = await client.query(
      `INSERT INTO memory_capture_receipts (id, fingerprint)
       SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM cards WHERE id = $1)
       ON CONFLICT DO NOTHING`,
      [id, fingerprint],
    );
    if (!reserved.rowCount) {
      const {
        rows: [receipt],
      } = await client.query<{ matches: boolean | null }>(
        "SELECT fingerprint = $2 AS matches FROM memory_capture_receipts WHERE id = $1",
        [id, fingerprint],
      );
      if (receipt?.matches == null) return "unavailable";
      return receipt.matches ? "saved" : "changed";
    }
    const supplied = [...(metadata.tags ?? []), ...(metadata.topics ?? [])];
    await client.query(
      `INSERT INTO memory_captures (id, body, metadata, x, y, supplied_label_ids)
       VALUES ($1, $2, $3, $4, $5, ARRAY(
         SELECT id FROM unnest($6::text[]) WITH ORDINALITY AS supplied(label, ord)
         JOIN memory_labels ON lower(name) = lower(label) ORDER BY ord
       ))`,
      [id, body, metadata, position.x, position.y, supplied],
    );
    return "saved";
  });
}

export type CaptureLease = {
  input: CaptureInput;
  token: string;
  attempts: number;
  suppliedLabelIds: string[];
  fallbackOnly: boolean;
};

// One autocommitted statement. No connection or row lock survives the claim.
export async function claimCapture(): Promise<CaptureLease | null> {
  const {
    rows: [row],
  } = await getPool().query(
    `WITH due AS (
       SELECT id FROM memory_captures
       WHERE next_attempt_at <= now() AND (lease_until IS NULL OR lease_until <= now())
       ORDER BY next_attempt_at, captured_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE memory_captures c SET attempts = attempts + 1,
       lease_token = gen_random_uuid(), lease_until = clock_timestamp() + interval '90 seconds'
     FROM due WHERE c.id = due.id RETURNING c.*`,
  );
  if (!row) return null;
  // A later release may narrow the accepted metadata. Never strand Markdown
  // accepted by an earlier release just because it no longer passes validation.
  const base = { id: row.id, body: row.body, position: { x: row.x, y: row.y } };
  const parsed = captureInputSchema.safeParse({ ...row.metadata, ...base });
  if (!parsed.success) console.warn("Publishing saved Markdown without incompatible metadata");
  return {
    input: parsed.success ? parsed.data : base,
    fallbackOnly: !parsed.success,
    token: row.lease_token,
    attempts: row.attempts,
    suppliedLabelIds: row.supplied_label_ids,
  };
}

export async function retryCapture(lease: CaptureLease): Promise<void> {
  await getPool().query(
    `UPDATE memory_captures SET lease_token = NULL, lease_until = NULL,
       next_attempt_at = clock_timestamp() + $3 * interval '1 second'
     WHERE id = $1 AND lease_token = $2 AND lease_until > clock_timestamp()`,
    [lease.input.id, lease.token, lease.attempts === 1 ? 5 : 20],
  );
}

export type CaptureEnrichment = {
  output: EnrichmentOutput;
  vocabulary: LabelDefinition[];
};

// Permanent data/constraint failures have a safe final attempt without metadata.
// Transport failures instead leave the job leased and recoverable on another node.
const sqlState = z.object({ code: z.string().regex(/^(22|23)[A-Z0-9]{3}$/) });

export async function publishCapture(
  lease: CaptureLease,
  enrichment?: CaptureEnrichment,
): Promise<boolean> {
  try {
    return await publishCard(lease, enrichment);
  } catch (error) {
    if (!(error instanceof z.ZodError) && !sqlState.safeParse(error).success) throw error;
    console.error("Retrying capture publication without metadata");
  }
  const { id, body, position, exploration } = lease.input;
  try {
    return await publishCard({
      ...lease,
      input: { id, body, position, exploration },
      suppliedLabelIds: [],
    });
  } catch (error) {
    const code = error instanceof z.ZodError ? "validation" : sqlState.safeParse(error).data?.code;
    if (!code) throw error;
    // Do not loop forever on an irreconcilable constraint (e.g. a conflicting
    // imported UUID). Preserve the capture in exports for operator recovery.
    await getPool().query(
      `UPDATE memory_captures SET lease_token = NULL, lease_until = NULL, next_attempt_at = 'infinity'
       WHERE id = $1 AND lease_token = $2 AND lease_until > clock_timestamp()`,
      [id, lease.token],
    );
    console.error("Memory capture needs database repair", { code });
    return false;
  }
}

async function publishCard(lease: CaptureLease, enrichment?: CaptureEnrichment): Promise<boolean> {
  const { input, token, suppliedLabelIds } = lease;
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
    // Check the fence *after* waiting for the board and vocabulary locks. A failed
    // insert rolls back the deletion. Never upsert or mutate a published card.
    const result = await client.query(
      `WITH owned AS (
         DELETE FROM memory_captures
         WHERE id = $1 AND lease_token = $2 AND lease_until > clock_timestamp()
         RETURNING id, body, captured_at
       )
       INSERT INTO cards (id, body, created_at, updated_at, kind, title, x, y, tags, topics)
       SELECT id, body, captured_at, captured_at, $3, $4, $5, $6, $7, $8 FROM owned`,
      [
        card.id,
        token,
        card.kind,
        card.title,
        card.position.x,
        card.position.y,
        card.tags,
        card.topics,
      ],
    );
    if (!result.rowCount) return false;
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
  });
}

export async function overdueCaptureCount(): Promise<number> {
  const {
    rows: [row],
  } = await getPool().query<{ count: number }>(
    "SELECT count(*)::int AS count FROM memory_captures WHERE captured_at < now() - interval '5 minutes'",
  );
  return row.count;
}

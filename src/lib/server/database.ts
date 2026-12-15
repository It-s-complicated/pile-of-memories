import { DATABASE_CONNECTION_STRING } from "$app/env/private";
import postgres from "postgres";
import * as z from "zod";
import { databaseSsl } from "./database-options.js";
import {
  cardChangesSchema,
  cardInputSchema,
  type Card,
  type CardChanges,
  type CardInput,
  type CardPositionUpdate,
} from "../card";
import {
  compareTagFingerprints,
  type EnrichmentAttemptFailed,
  type EnrichmentAttemptStarted,
  type EnrichmentAttemptSucceeded,
  type EnrichmentReviewJob,
} from "../enrichment-analytics";
import { parseMarkdown } from "../markdown";
import type {
  CompletedExplorationRun,
  ExplorationEvent,
  ExplorationRun,
} from "../exploration-analytics";
import { managedLabelSchema, type LabelInput, type ManagedLabel } from "../labels";

let database: ReturnType<typeof postgres> | undefined;

function getSql(): ReturnType<typeof postgres> {
  if (!DATABASE_CONNECTION_STRING) {
    throw new Error("DATABASE_CONNECTION_STRING is not set");
  }
  return (database ??= postgres(DATABASE_CONNECTION_STRING, {
    ssl: databaseSsl ? "require" : false,
  }));
}

const databaseErrorSchema = z.object({ code: z.string() }).loose();

async function withDeadlockRetry<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (attempt >= 2 || databaseErrorSchema.safeParse(error).data?.code !== "40P01") throw error;
      // PostgreSQL rolled back the entire write, including its label-assignment triggers.
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
  }
}

type CardRow = {
  id: string;
  kind: Card["kind"];
  title: string;
  body: string;
  x: number;
  y: number;
  tags: string[];
  topics: string[];
  archived: boolean;
  created_at: Date;
  updated_at: Date;
};

function toCard(row: CardRow): Card {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    position: { x: row.x, y: row.y },
    tags: row.tags,
    topics: row.topics,
    links: parseMarkdown(row.body).links,
    archived: row.archived,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function findCard(
  id: string,
  sql: postgres.Sql | postgres.TransactionSql = getSql(),
): Promise<Card | null> {
  const [row] = await sql<CardRow[]>`SELECT * FROM cards WHERE id = ${id}`;
  return row ? toCard(row) : null;
}

export async function listCards(
  sql: postgres.Sql | postgres.TransactionSql = getSql(),
): Promise<Card[]> {
  const rows = await sql<CardRow[]>`SELECT * FROM cards ORDER BY created_at, id`;
  return rows.map(toCard);
}

export async function listLabels(
  sql: postgres.Sql | postgres.TransactionSql = getSql(),
): Promise<ManagedLabel[]> {
  const rows = await sql`
    SELECT label.*,
      (SELECT count(*)::integer FROM cards WHERE label.name = ANY(tags || topics)) AS "usageCount"
    FROM memory_labels label ORDER BY lower(label.name), label.id
  `;
  return managedLabelSchema.array().parse(rows);
}

export async function getBoardSnapshot(): Promise<{
  memories: Card[];
  vocabulary: ManagedLabel[];
}> {
  return getSql().begin("isolation level repeatable read read only", async (transaction) => ({
    memories: await listCards(transaction),
    vocabulary: await listLabels(transaction),
  }));
}

export async function createLabel(label: LabelInput): Promise<ManagedLabel> {
  const sql = getSql();
  const [row] = await sql`
    INSERT INTO memory_labels (name, kind, description)
    VALUES (${label.name}, ${label.kind}, ${label.description})
    RETURNING *, 0 AS "usageCount"
  `;
  return managedLabelSchema.parse(row);
}

export async function updateLabel(id: string, label: LabelInput): Promise<ManagedLabel | null> {
  const sql = getSql();
  const result = await withDeadlockRetry(
    () => sql`
    UPDATE memory_labels SET name = ${label.name}, kind = ${label.kind},
      description = ${label.description} WHERE id = ${id}
  `,
  );
  if (result.count === 0) return null;
  return (await listLabels()).find((label) => label.id === id) ?? null;
}

export async function deleteLabel(id: string): Promise<boolean> {
  const sql = getSql();
  return (await withDeadlockRetry(() => sql`DELETE FROM memory_labels WHERE id = ${id}`)).count > 0;
}

async function insertCardRow(
  sql: postgres.Sql | postgres.TransactionSql,
  card: CardInput,
): Promise<Card> {
  const [row] = await sql<CardRow[]>`
    INSERT INTO cards (id, kind, title, body, x, y, tags, topics, archived)
    VALUES (
      ${card.id}, ${card.kind}, ${card.title}, ${card.body}, ${card.position.x}, ${card.position.y},
      ${card.tags}, ${card.topics}, ${card.archived}
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING *
  `;

  const existing = row ? toCard(row) : await findCard(card.id, sql);
  if (!existing) throw new Error("Card disappeared while it was being created");
  return existing;
}

export async function insertCard(card: CardInput): Promise<Card> {
  const sql = getSql();
  return withDeadlockRetry(() => insertCardRow(sql, card));
}

export async function insertAutoPlacedCard(
  card: Omit<CardInput, "position">,
  computePosition: (existingCards: Card[]) => CardInput["position"],
): Promise<Card> {
  const sql = getSql();
  return withDeadlockRetry(() =>
    sql.begin(async (transaction) => {
      // Serialize auto-placement across concurrent callers so two inserts cannot
      // observe the same board snapshot and choose identical coordinates.
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended('cards:auto_placement', 0))`;
      const existingCards = await listCards(transaction);
      const input = cardInputSchema.parse({
        ...card,
        position: computePosition(existingCards),
      });
      return insertCardRow(transaction, input);
    }),
  );
}

export class CardValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CardValidationError";
  }
}

export type PartialCardChanges = Omit<CardChanges, "tags" | "topics"> & {
  tags?: string[];
  topics?: string[];
};

function buildCardUpdateValues(
  changes: CardChanges,
): Record<string, string | number | boolean | string[] | Date> {
  const values: Record<string, string | number | boolean | string[] | Date> = {};

  if (
    changes.kind !== undefined ||
    changes.title !== undefined ||
    changes.body !== undefined ||
    changes.tags !== undefined ||
    changes.topics !== undefined
  ) {
    values.updated_at = new Date();
  }

  if (changes.title !== undefined) values.title = changes.title;
  if (changes.kind !== undefined) values.kind = changes.kind;
  if (changes.body !== undefined) values.body = changes.body;
  if (changes.position !== undefined) {
    values.x = changes.position.x;
    values.y = changes.position.y;
  }
  if (changes.tags !== undefined) values.tags = changes.tags;
  if (changes.topics !== undefined) values.topics = changes.topics;
  if (changes.archived !== undefined) values.archived = changes.archived;

  return values;
}

async function updateCardRow(
  sql: postgres.Sql | postgres.TransactionSql,
  id: string,
  changes: CardChanges,
): Promise<Card | null> {
  const values = buildCardUpdateValues(changes);
  const [row] = await sql<CardRow[]>`
    UPDATE cards SET ${sql(values)} WHERE id = ${id} RETURNING *
  `;
  return row ? toCard(row) : null;
}

export async function updateCard(id: string, changes: CardChanges): Promise<Card | null> {
  const sql = getSql();
  return withDeadlockRetry(() => updateCardRow(sql, id, changes));
}

export async function patchCard(id: string, changes: PartialCardChanges): Promise<Card | null> {
  if ((changes.tags === undefined) === (changes.topics === undefined)) {
    const parsed = cardChangesSchema.safeParse(changes);
    if (!parsed.success) {
      throw new CardValidationError(parsed.error.issues[0]?.message ?? "Invalid card update.");
    }
    return updateCard(id, parsed.data);
  }

  const sql = getSql();
  return withDeadlockRetry(() =>
    sql.begin(async (transaction) => {
      const [existing] = await transaction<CardRow[]>`
        SELECT * FROM cards WHERE id = ${id} FOR UPDATE
      `;
      if (!existing) return null;

      const parsed = cardChangesSchema.safeParse({
        ...changes,
        tags: changes.tags ?? existing.tags,
        topics: changes.topics ?? existing.topics,
      });
      if (!parsed.success) {
        throw new CardValidationError(parsed.error.issues[0]?.message ?? "Invalid card update.");
      }

      return updateCardRow(transaction, id, parsed.data);
    }),
  );
}

export async function removeCard(id: string): Promise<boolean> {
  const sql = getSql();
  const result = await sql`DELETE FROM cards WHERE id = ${id}`;
  return result.count > 0;
}

class MissingCardInPositionBatch extends Error {}

export async function updateCardPositions(positions: CardPositionUpdate[]): Promise<Card[] | null> {
  const sql = getSql();

  try {
    return await sql.begin(async (transaction) => {
      const rows = await transaction<CardRow[]>`
        UPDATE cards AS card
        SET x = position.x, y = position.y
        FROM unnest(
          ${positions.map(({ id }) => id)}::uuid[],
          ${positions.map(({ position }) => position.x)}::double precision[],
          ${positions.map(({ position }) => position.y)}::double precision[]
        ) AS position(id, x, y)
        WHERE card.id = position.id
        RETURNING card.*
      `;

      if (rows.length !== positions.length) throw new MissingCardInPositionBatch();
      const cards = new Map(rows.map((row) => [row.id, toCard(row)]));
      return positions.map(({ id }) => cards.get(id)!);
    });
  } catch (error) {
    if (error instanceof MissingCardInPositionBatch) return null;
    throw error;
  }
}

export async function recordEnrichmentAttemptStarted(
  attempt: EnrichmentAttemptStarted,
): Promise<void> {
  const sql = getSql();
  await sql`
    INSERT INTO analytics_ai_enrichment_attempts (
      id, status, provider, model, prompt_version, input_character_count, existing_tag_count, title_source,
      exploration_session_id, exploration_run_id
    ) VALUES (
      ${attempt.id}, 'started', ${attempt.provider}, ${attempt.model}, ${attempt.promptVersion},
      ${attempt.inputCharacterCount}, ${attempt.existingTagCount}, ${attempt.titleSource ?? "generated"},
      ${attempt.explorationSessionId ?? null}, ${attempt.explorationRunId ?? null}
    )
    ON CONFLICT (id) DO NOTHING
  `;
}

export async function recordExplorationRunStarted(run: ExplorationRun): Promise<void> {
  await getSql()`INSERT INTO analytics_ai_exploration_runs
    (id, session_id, operation, status, provider, model, selected_card_count, question_character_count)
    VALUES (${run.id}, ${run.sessionId}, ${run.operation}, 'started', ${run.provider}, ${run.model}, ${run.selectedCardCount}, ${run.questionCharacterCount})
    ON CONFLICT (id) DO NOTHING`;
}

export async function recordExplorationRunCompleted(run: CompletedExplorationRun): Promise<void> {
  await getSql()`UPDATE analytics_ai_exploration_runs SET
    status = ${run.status}, latency_ms = ${run.latencyMs}, error_code = ${run.errorCode},
    candidate_count = ${run.metrics.candidateCount ?? null}, suggestion_count = ${run.metrics.suggestionCount ?? null},
    observation_count = ${run.metrics.observationCount ?? null}, idea_count = ${run.metrics.ideaCount ?? null},
    prompt_tokens = ${run.usage.promptTokens}, completion_tokens = ${run.usage.completionTokens},
    total_tokens = ${run.usage.totalTokens}, provider_cost = ${run.usage.providerCost}, completed_at = now()
    WHERE id = ${run.id}`;
}

export async function recordExplorationEvent(
  event: ExplorationEvent & { cardId?: string },
): Promise<void> {
  await getSql()`INSERT INTO analytics_ai_exploration_events
    (id, session_id, event, run_id, card_id, selected_card_count, selection_source, idea_index)
    SELECT ${crypto.randomUUID()}, ${event.sessionId}, ${event.event}, ${event.runId ?? null},
      ${event.cardId ?? null}, ${event.selectedCardCount ?? null}, ${event.selectionSource ?? null}, ${event.ideaIndex ?? null}
    WHERE ${event.runId ?? null}::uuid IS NULL OR EXISTS (
      SELECT 1 FROM analytics_ai_exploration_runs WHERE id = ${event.runId ?? null} AND session_id = ${event.sessionId}
    ) ON CONFLICT DO NOTHING`;
}

async function recordEnrichmentAttemptCompleted(
  attempt:
    | (EnrichmentAttemptSucceeded & { status: "succeeded" })
    | (EnrichmentAttemptFailed & { status: "failed" }),
): Promise<void> {
  const sql = getSql();
  const succeeded = attempt.status === "succeeded" ? attempt : null;
  const row = {
    status: attempt.status,
    provider: attempt.provider,
    model: attempt.model,
    prompt_version: attempt.promptVersion,
    title_source: attempt.titleSource ?? "generated",
    exploration_session_id: attempt.explorationSessionId ?? null,
    exploration_run_id: attempt.explorationRunId ?? null,
    error_code: attempt.status === "failed" ? attempt.errorCode : null,
    latency_ms: attempt.latencyMs,
    input_character_count: attempt.inputCharacterCount,
    existing_tag_count: attempt.existingTagCount,
    generated_title_fingerprint: succeeded?.generatedTitleFingerprint ?? null,
    generated_tag_fingerprints: succeeded?.generatedTagFingerprints ?? null,
    generated_tag_count: succeeded?.generatedTagCount ?? null,
    vocabulary_reuse_count: succeeded?.vocabularyReuseCount ?? null,
    prompt_tokens: attempt.usage.promptTokens,
    completion_tokens: attempt.usage.completionTokens,
    total_tokens: attempt.usage.totalTokens,
    provider_cost: attempt.usage.providerCost,
    // Object builders support query fragments at runtime, but Postgres.js types omit them.
    completed_at: sql`now()` as unknown as postgres.SerializableParameter,
  };
  await sql`
    INSERT INTO analytics_ai_enrichment_attempts ${sql({ id: attempt.id, ...row })}
    ON CONFLICT (id) DO UPDATE SET ${sql(row)}
  `;
}

export async function recordEnrichmentAttemptSucceeded(
  attempt: EnrichmentAttemptSucceeded,
): Promise<void> {
  await recordEnrichmentAttemptCompleted({ ...attempt, status: "succeeded" });
}

export async function recordEnrichmentAttemptFailed(
  attempt: EnrichmentAttemptFailed,
): Promise<void> {
  await recordEnrichmentAttemptCompleted({ ...attempt, status: "failed" });
}

type AttemptFingerprintRow = {
  id: string;
  status: "started" | "succeeded" | "failed";
  generated_title_fingerprint: string | null;
  generated_tag_fingerprints: string[] | null;
  generated_tag_count: number | null;
};

const REVIEW_ATTEMPT_RETRY_DELAYS_MS = [0, 25, 100, 250, 500] as const;

async function findCompletedAttempt(
  sql: ReturnType<typeof postgres>,
  attemptId: string,
): Promise<AttemptFingerprintRow | undefined> {
  let attempt: AttemptFingerprintRow | undefined;

  for (const delayMs of REVIEW_ATTEMPT_RETRY_DELAYS_MS) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    [attempt] = await sql<AttemptFingerprintRow[]>`
      SELECT id, status, generated_title_fingerprint, generated_tag_fingerprints,
        generated_tag_count
      FROM analytics_ai_enrichment_attempts
      WHERE id = ${attemptId}
    `;
    if (attempt && attempt.status !== "started") return attempt;
  }

  return attempt;
}

export async function recordEnrichmentReview(job: EnrichmentReviewJob): Promise<void> {
  const sql = getSql();
  const attempt = job.attemptId ? await findCompletedAttempt(sql, job.attemptId) : undefined;

  const comparesAiResult = job.resultSource !== "fallback";
  const titleExactMatch =
    comparesAiResult && attempt?.generated_title_fingerprint && job.finalTitleFingerprint
      ? attempt.generated_title_fingerprint === job.finalTitleFingerprint
      : null;
  const tagMetrics =
    comparesAiResult && attempt?.generated_tag_fingerprints && job.finalTagFingerprints
      ? compareTagFingerprints(attempt.generated_tag_fingerprints, job.finalTagFingerprints)
      : null;
  const generatedTagCount = comparesAiResult ? (attempt?.generated_tag_count ?? null) : null;

  await sql`
    INSERT INTO analytics_ai_enrichment_reviews (
      id, attempt_id, card_id, result_source, title_exact_match, generated_tag_count,
      final_tag_count, retained_tag_count, removed_tag_count, added_tag_count,
      review_duration_ms
    ) VALUES (
      ${job.id}, ${attempt?.id ?? null}, ${job.cardId}, ${job.resultSource}, ${titleExactMatch},
      ${generatedTagCount}, ${job.finalTagCount}, ${tagMetrics?.retainedTagCount ?? null},
      ${tagMetrics?.removedTagCount ?? null}, ${tagMetrics?.addedTagCount ?? null},
      ${job.reviewDurationMs}
    )
    ON CONFLICT (card_id) DO UPDATE SET
      attempt_id = EXCLUDED.attempt_id,
      result_source = EXCLUDED.result_source,
      title_exact_match = EXCLUDED.title_exact_match,
      generated_tag_count = EXCLUDED.generated_tag_count,
      final_tag_count = EXCLUDED.final_tag_count,
      retained_tag_count = EXCLUDED.retained_tag_count,
      removed_tag_count = EXCLUDED.removed_tag_count,
      added_tag_count = EXCLUDED.added_tag_count,
      review_duration_ms = EXCLUDED.review_duration_ms
  `;
}

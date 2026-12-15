import { DATABASE_CONNECTION_STRING } from "$app/env/private";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import * as z from "zod";
import { databaseSslConfig } from "./database-options.js";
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

type Queryable = {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
};

let pool: Pool | undefined;

function getPool(): Pool {
  if (!DATABASE_CONNECTION_STRING) {
    throw new Error("DATABASE_CONNECTION_STRING is not set");
  }
  if (!pool) {
    pool = new Pool({
      connectionString: DATABASE_CONNECTION_STRING,
      ssl: databaseSslConfig,
    });
    pool.on("error", (error) => {
      console.error("Unexpected PostgreSQL pool error", error);
    });
  }
  return pool;
}

async function withTransaction<T>(
  work: (client: PoolClient) => Promise<T>,
  beginSql = "BEGIN",
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query(beginSql);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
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

export async function findCard(id: string, db: Queryable = getPool()): Promise<Card | null> {
  const { rows } = await db.query<CardRow>("SELECT * FROM cards WHERE id = $1", [id]);
  const [row] = rows;
  return row ? toCard(row) : null;
}

export async function listCards(db: Queryable = getPool()): Promise<Card[]> {
  const { rows } = await db.query<CardRow>("SELECT * FROM cards ORDER BY created_at, id");
  return rows.map(toCard);
}

export async function listLabels(db: Queryable = getPool()): Promise<ManagedLabel[]> {
  const { rows } = await db.query(
    `SELECT label.*,
      (SELECT count(*)::integer FROM cards WHERE label.name = ANY(tags || topics)) AS "usageCount"
    FROM memory_labels label ORDER BY lower(label.name), label.id`,
  );
  return managedLabelSchema.array().parse(rows);
}

export async function getBoardSnapshot(): Promise<{
  memories: Card[];
  vocabulary: ManagedLabel[];
}> {
  return withTransaction(
    async (client) => ({
      memories: await listCards(client),
      vocabulary: await listLabels(client),
    }),
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
  );
}

export async function createLabel(label: LabelInput): Promise<ManagedLabel> {
  const { rows } = await getPool().query(
    `INSERT INTO memory_labels (name, kind, description)
    VALUES ($1, $2, $3)
    RETURNING *, 0 AS "usageCount"`,
    [label.name, label.kind, label.description],
  );
  return managedLabelSchema.parse(rows[0]);
}

export async function updateLabel(id: string, label: LabelInput): Promise<ManagedLabel | null> {
  const db = getPool();
  const result = await withDeadlockRetry(() =>
    db.query(`UPDATE memory_labels SET name = $1, kind = $2, description = $3 WHERE id = $4`, [
      label.name,
      label.kind,
      label.description,
      id,
    ]),
  );
  if ((result.rowCount ?? 0) === 0) return null;
  return (await listLabels()).find((entry) => entry.id === id) ?? null;
}

export async function deleteLabel(id: string): Promise<boolean> {
  const db = getPool();
  const result = await withDeadlockRetry(() =>
    db.query("DELETE FROM memory_labels WHERE id = $1", [id]),
  );
  return (result.rowCount ?? 0) > 0;
}

async function insertCardRow(db: Queryable, card: CardInput): Promise<Card> {
  const { rows } = await db.query<CardRow>(
    `INSERT INTO cards (id, kind, title, body, x, y, tags, topics, archived)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (id) DO NOTHING
    RETURNING *`,
    [
      card.id,
      card.kind,
      card.title,
      card.body,
      card.position.x,
      card.position.y,
      card.tags,
      card.topics,
      card.archived,
    ],
  );

  const [row] = rows;
  const existing = row ? toCard(row) : await findCard(card.id, db);
  if (!existing) throw new Error("Card disappeared while it was being created");
  return existing;
}

export async function insertCard(card: CardInput): Promise<Card> {
  const db = getPool();
  return withDeadlockRetry(() => insertCardRow(db, card));
}

export async function insertAutoPlacedCard(
  card: Omit<CardInput, "position">,
  computePosition: (existingCards: Card[]) => CardInput["position"],
): Promise<Card> {
  return withDeadlockRetry(() =>
    withTransaction(async (client) => {
      // Serialize auto-placement across concurrent callers so two inserts cannot
      // observe the same board snapshot and choose identical coordinates.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('cards:auto_placement', 0))",
      );
      const existingCards = await listCards(client);
      const input = cardInputSchema.parse({
        ...card,
        position: computePosition(existingCards),
      });
      return insertCardRow(client, input);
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
  db: Queryable,
  id: string,
  changes: CardChanges,
): Promise<Card | null> {
  const entries = Object.entries(buildCardUpdateValues(changes));
  const setClause = entries.map(([column], index) => `${column} = $${index + 1}`).join(", ");
  const params = [...entries.map(([, value]) => value), id];
  const { rows } = await db.query<CardRow>(
    `UPDATE cards SET ${setClause} WHERE id = $${params.length} RETURNING *`,
    params,
  );
  const [row] = rows;
  return row ? toCard(row) : null;
}

export async function updateCard(id: string, changes: CardChanges): Promise<Card | null> {
  const db = getPool();
  return withDeadlockRetry(() => updateCardRow(db, id, changes));
}

export async function patchCard(id: string, changes: PartialCardChanges): Promise<Card | null> {
  if ((changes.tags === undefined) === (changes.topics === undefined)) {
    const parsed = cardChangesSchema.safeParse(changes);
    if (!parsed.success) {
      throw new CardValidationError(parsed.error.issues[0]?.message ?? "Invalid card update.");
    }
    return updateCard(id, parsed.data);
  }

  return withDeadlockRetry(() =>
    withTransaction(async (client) => {
      const { rows } = await client.query<CardRow>("SELECT * FROM cards WHERE id = $1 FOR UPDATE", [
        id,
      ]);
      const [existing] = rows;
      if (!existing) return null;

      const parsed = cardChangesSchema.safeParse({
        ...changes,
        tags: changes.tags ?? existing.tags,
        topics: changes.topics ?? existing.topics,
      });
      if (!parsed.success) {
        throw new CardValidationError(parsed.error.issues[0]?.message ?? "Invalid card update.");
      }

      return updateCardRow(client, id, parsed.data);
    }),
  );
}

export async function removeCard(id: string): Promise<boolean> {
  const result = await getPool().query("DELETE FROM cards WHERE id = $1", [id]);
  return (result.rowCount ?? 0) > 0;
}

class MissingCardInPositionBatch extends Error {}

export async function updateCardPositions(positions: CardPositionUpdate[]): Promise<Card[] | null> {
  try {
    return await withTransaction(async (client) => {
      const { rows } = await client.query<CardRow>(
        `UPDATE cards AS card
        SET x = position.x, y = position.y
        FROM unnest(
          $1::uuid[],
          $2::double precision[],
          $3::double precision[]
        ) AS position(id, x, y)
        WHERE card.id = position.id
        RETURNING card.*`,
        [
          positions.map(({ id }) => id),
          positions.map(({ position }) => position.x),
          positions.map(({ position }) => position.y),
        ],
      );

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
  await getPool().query(
    `INSERT INTO analytics_ai_enrichment_attempts (
      id, status, provider, model, prompt_version, input_character_count, existing_tag_count, title_source,
      exploration_session_id, exploration_run_id
    ) VALUES ($1, 'started', $2, $3, $4, $5, $6, $7, $8, $9)
    ON CONFLICT (id) DO NOTHING`,
    [
      attempt.id,
      attempt.provider,
      attempt.model,
      attempt.promptVersion,
      attempt.inputCharacterCount,
      attempt.existingTagCount,
      attempt.titleSource ?? "generated",
      attempt.explorationSessionId ?? null,
      attempt.explorationRunId ?? null,
    ],
  );
}

export async function recordExplorationRunStarted(run: ExplorationRun): Promise<void> {
  await getPool().query(
    `INSERT INTO analytics_ai_exploration_runs
      (id, session_id, operation, status, provider, model, selected_card_count, question_character_count)
    VALUES ($1, $2, $3, 'started', $4, $5, $6, $7)
    ON CONFLICT (id) DO NOTHING`,
    [
      run.id,
      run.sessionId,
      run.operation,
      run.provider,
      run.model,
      run.selectedCardCount,
      run.questionCharacterCount,
    ],
  );
}

export async function recordExplorationRunCompleted(run: CompletedExplorationRun): Promise<void> {
  await getPool().query(
    `UPDATE analytics_ai_exploration_runs SET
      status = $1, latency_ms = $2, error_code = $3,
      candidate_count = $4, suggestion_count = $5,
      observation_count = $6, idea_count = $7,
      prompt_tokens = $8, completion_tokens = $9,
      total_tokens = $10, provider_cost = $11, completed_at = now()
    WHERE id = $12`,
    [
      run.status,
      run.latencyMs,
      run.errorCode,
      run.metrics.candidateCount ?? null,
      run.metrics.suggestionCount ?? null,
      run.metrics.observationCount ?? null,
      run.metrics.ideaCount ?? null,
      run.usage.promptTokens,
      run.usage.completionTokens,
      run.usage.totalTokens,
      run.usage.providerCost,
      run.id,
    ],
  );
}

export async function recordExplorationEvent(
  event: ExplorationEvent & { cardId?: string },
): Promise<void> {
  await getPool().query(
    `INSERT INTO analytics_ai_exploration_events
      (id, session_id, event, run_id, card_id, selected_card_count, selection_source, idea_index)
    SELECT $1, $2, $3, $4, $5, $6, $7, $8
    WHERE $4::uuid IS NULL OR EXISTS (
      SELECT 1 FROM analytics_ai_exploration_runs WHERE id = $4 AND session_id = $2
    ) ON CONFLICT DO NOTHING`,
    [
      crypto.randomUUID(),
      event.sessionId,
      event.event,
      event.runId ?? null,
      event.cardId ?? null,
      event.selectedCardCount ?? null,
      event.selectionSource ?? null,
      event.ideaIndex ?? null,
    ],
  );
}

async function recordEnrichmentAttemptCompleted(
  attempt:
    | (EnrichmentAttemptSucceeded & { status: "succeeded" })
    | (EnrichmentAttemptFailed & { status: "failed" }),
): Promise<void> {
  const succeeded = attempt.status === "succeeded" ? attempt : null;
  await getPool().query(
    `INSERT INTO analytics_ai_enrichment_attempts (
      id, status, provider, model, prompt_version, title_source,
      exploration_session_id, exploration_run_id, error_code, latency_ms,
      input_character_count, existing_tag_count, generated_title_fingerprint,
      generated_tag_fingerprints, generated_tag_count, vocabulary_reuse_count,
      prompt_tokens, completion_tokens, total_tokens, provider_cost, completed_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6,
      $7, $8, $9, $10,
      $11, $12, $13,
      $14, $15, $16,
      $17, $18, $19, $20, now()
    )
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      provider = EXCLUDED.provider,
      model = EXCLUDED.model,
      prompt_version = EXCLUDED.prompt_version,
      title_source = EXCLUDED.title_source,
      exploration_session_id = EXCLUDED.exploration_session_id,
      exploration_run_id = EXCLUDED.exploration_run_id,
      error_code = EXCLUDED.error_code,
      latency_ms = EXCLUDED.latency_ms,
      input_character_count = EXCLUDED.input_character_count,
      existing_tag_count = EXCLUDED.existing_tag_count,
      generated_title_fingerprint = EXCLUDED.generated_title_fingerprint,
      generated_tag_fingerprints = EXCLUDED.generated_tag_fingerprints,
      generated_tag_count = EXCLUDED.generated_tag_count,
      vocabulary_reuse_count = EXCLUDED.vocabulary_reuse_count,
      prompt_tokens = EXCLUDED.prompt_tokens,
      completion_tokens = EXCLUDED.completion_tokens,
      total_tokens = EXCLUDED.total_tokens,
      provider_cost = EXCLUDED.provider_cost,
      completed_at = EXCLUDED.completed_at`,
    [
      attempt.id,
      attempt.status,
      attempt.provider,
      attempt.model,
      attempt.promptVersion,
      attempt.titleSource ?? "generated",
      attempt.explorationSessionId ?? null,
      attempt.explorationRunId ?? null,
      attempt.status === "failed" ? attempt.errorCode : null,
      attempt.latencyMs,
      attempt.inputCharacterCount,
      attempt.existingTagCount,
      succeeded?.generatedTitleFingerprint ?? null,
      succeeded?.generatedTagFingerprints ?? null,
      succeeded?.generatedTagCount ?? null,
      succeeded?.vocabularyReuseCount ?? null,
      attempt.usage.promptTokens,
      attempt.usage.completionTokens,
      attempt.usage.totalTokens,
      attempt.usage.providerCost,
    ],
  );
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
  db: Queryable,
  attemptId: string,
): Promise<AttemptFingerprintRow | undefined> {
  let attempt: AttemptFingerprintRow | undefined;

  for (const delayMs of REVIEW_ATTEMPT_RETRY_DELAYS_MS) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const { rows } = await db.query<AttemptFingerprintRow>(
      `SELECT id, status, generated_title_fingerprint, generated_tag_fingerprints,
        generated_tag_count
      FROM analytics_ai_enrichment_attempts
      WHERE id = $1`,
      [attemptId],
    );
    [attempt] = rows;
    if (attempt && attempt.status !== "started") return attempt;
  }

  return attempt;
}

export async function recordEnrichmentReview(job: EnrichmentReviewJob): Promise<void> {
  const db = getPool();
  const attempt = job.attemptId ? await findCompletedAttempt(db, job.attemptId) : undefined;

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

  await db.query(
    `INSERT INTO analytics_ai_enrichment_reviews (
      id, attempt_id, card_id, result_source, title_exact_match, generated_tag_count,
      final_tag_count, retained_tag_count, removed_tag_count, added_tag_count,
      review_duration_ms
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT (card_id) DO UPDATE SET
      attempt_id = EXCLUDED.attempt_id,
      result_source = EXCLUDED.result_source,
      title_exact_match = EXCLUDED.title_exact_match,
      generated_tag_count = EXCLUDED.generated_tag_count,
      final_tag_count = EXCLUDED.final_tag_count,
      retained_tag_count = EXCLUDED.retained_tag_count,
      removed_tag_count = EXCLUDED.removed_tag_count,
      added_tag_count = EXCLUDED.added_tag_count,
      review_duration_ms = EXCLUDED.review_duration_ms`,
    [
      job.id,
      attempt?.id ?? null,
      job.cardId,
      job.resultSource,
      titleExactMatch,
      generatedTagCount,
      job.finalTagCount,
      tagMetrics?.retainedTagCount ?? null,
      tagMetrics?.removedTagCount ?? null,
      tagMetrics?.addedTagCount ?? null,
      job.reviewDurationMs,
    ],
  );
}

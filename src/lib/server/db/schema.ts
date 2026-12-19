import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { CaptureInput } from "../../card";

export const cards = sqliteTable(
  "cards",
  {
    id: text().notNull().primaryKey(),
    kind: text({ enum: ["memory", "idea", "note"] }).notNull(),
    title: text().notNull(),
    body: text().notNull(),
    x: real().notNull(),
    y: real().notNull(),
    archived: integer({ mode: "boolean" }).notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    check("card_kind", sql`${t.kind} in ('memory','idea','note')`),
    check("card_title", sql`trim(${t.title}) <> ''`),
  ],
);

const endpoint = (name: string) =>
  text(name)
    .notNull()
    .references(() => cards.id, { onDelete: "cascade" });

export const discoveries = sqliteTable(
  "relationship_discoveries",
  {
    seedId: endpoint("seed_id"),
    targetId: endpoint("target_id"),
    seedFingerprint: text("seed_fingerprint").notNull(),
    targetFingerprint: text("target_fingerprint").notNull(),
    method: text().notNull(),
    rank: integer().notNull(),
    score: real().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.seedId, t.targetId] }),
    uniqueIndex("discovery_order").on(t.seedId, t.rank),
    index("discovery_target").on(t.targetId),
    check("distinct_endpoints", sql`${t.seedId} <> ${t.targetId}`),
    check("positive_rank", sql`${t.rank} > 0`),
  ],
);

export const relationshipDecisions = ["confirmed", "rejected", "manual"] as const;
export const decisions = sqliteTable(
  "relationship_decisions",
  {
    firstId: endpoint("first_id"),
    secondId: endpoint("second_id"),
    decision: text({ enum: relationshipDecisions }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.firstId, t.secondId] }),
    index("decision_second").on(t.secondId),
    check("ordered_pair", sql`${t.firstId} < ${t.secondId}`),
    check("owner_decision", sql`${t.decision} in ('confirmed','rejected','manual')`),
  ],
);

export const judgmentKinds = ["shared_theme", "complement", "tension", "evolution"] as const;
export const judgments = sqliteTable(
  "relationship_judgments",
  {
    firstId: endpoint("first_id"),
    secondId: endpoint("second_id"),
    recipe: text().notNull(),
    fingerprint: text().notNull(),
    usefulness: real().notNull(),
    kind: text({ enum: judgmentKinds }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.firstId, t.secondId] }),
    index("judgment_second").on(t.secondId),
    check("judgment_pair", sql`${t.firstId} < ${t.secondId}`),
    check("judgment_probability", sql`${t.usefulness} between 0 and 1`),
  ],
);

// Deliberately independent of the cache: deleting cards cannot replenish the budget.
export const judgmentUsage = sqliteTable("relationship_judgment_usage", {
  day: text().primaryKey(),
  attempts: integer().notNull(),
});

export const labels = sqliteTable(
  "memory_labels",
  {
    id: text().notNull().primaryKey(),
    name: text().notNull(),
    nameKey: text("name_key").notNull().unique(),
    kind: text({ enum: ["tag", "topic"] }).notNull(),
    description: text().notNull(),
  },
  (t) => [
    check("label_kind", sql`${t.kind} in ('tag','topic')`),
    check("label_name", sql`length(${t.name}) between 1 and 40 and trim(${t.name}) = ${t.name}`),
    check("label_description", sql`length(${t.description}) <= 1000`),
  ],
);

export const assignments = sqliteTable(
  "card_labels",
  {
    cardId: text("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    labelId: text("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
    ordinal: integer().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cardId, t.labelId] }),
    uniqueIndex("card_label_order").on(t.cardId, t.ordinal),
    index("assigned_label").on(t.labelId),
    check("label_limit", sql`${t.ordinal} between 0 and 199`),
  ],
);

export const captures = sqliteTable(
  "memory_captures",
  {
    id: text().notNull().primaryKey(),
    fingerprint: text(),
    pending: text({ mode: "json" }).$type<CaptureInput>(),
    capturedAt: integer("captured_at").notNull(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: integer("next_attempt_at"),
  },
  (t) => [
    check(
      "receipt",
      sql`${t.pending} is null and ${t.nextAttemptAt} is null or json_valid(${t.pending}) and ${t.fingerprint} is not null`,
    ),
    index("captures_due")
      .on(t.nextAttemptAt, t.capturedAt, t.id)
      .where(sql`${t.nextAttemptAt} is not null`),
  ],
);

// Better Auth's built-in SQLite adapter uses ISO text for dates and integers for booleans.
const authDates = () => ({ createdAt: text().notNull(), updatedAt: text().notNull() });
export const users = sqliteTable("user", {
  id: text().notNull().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: integer({ mode: "boolean" }).notNull(),
  image: text(),
  ...authDates(),
});
const userId = () =>
  text("userId")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });
export const accounts = sqliteTable(
  "account",
  {
    id: text().notNull().primaryKey(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    userId: userId(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: text(),
    refreshTokenExpiresAt: text(),
    scope: text(),
    password: text(),
    ...authDates(),
  },
  (t) => [
    index("account_user").on(t.userId),
    uniqueIndex("provider_identity").on(t.providerId, t.accountId),
  ],
);
export const sessions = sqliteTable(
  "session",
  {
    id: text().notNull().primaryKey(),
    expiresAt: text().notNull(),
    token: text().notNull().unique(),
    ipAddress: text(),
    userAgent: text(),
    userId: userId(),
    ...authDates(),
  },
  (t) => [index("session_user").on(t.userId)],
);
export const verifications = sqliteTable(
  "verification",
  {
    id: text().notNull().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: text().notNull(),
    ...authDates(),
  },
  (t) => [index("verification_identifier").on(t.identifier)],
);

const metrics = () => ({
  id: text().notNull().primaryKey(),
  status: text({ enum: ["started", "succeeded", "failed"] }).notNull(),
  provider: text().notNull(),
  model: text().notNull(),
  promptVersion: text("prompt_version").notNull(),
  latencyMs: integer("latency_ms"),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  totalTokens: integer("total_tokens"),
  providerCost: real("provider_cost"),
  errorCode: text("error_code"),
  createdAt: integer("created_at").notNull(),
  completedAt: integer("completed_at"),
});
export const runs = sqliteTable(
  "analytics_ai_exploration_runs",
  {
    ...metrics(),
    sessionId: text("session_id").notNull(),
    operation: text().notNull(),
    selectedCardCount: integer("selected_card_count").notNull(),
    questionCharacterCount: integer("question_character_count").notNull(),
    candidateCount: integer("candidate_count"),
    suggestionCount: integer("suggestion_count"),
    observationCount: integer("observation_count"),
    ideaCount: integer("idea_count"),
  },
  (t) => [index("run_session").on(t.sessionId)],
);

const cardReference = () => text("card_id").references(() => cards.id, { onDelete: "set null" });
export const events = sqliteTable(
  "analytics_ai_exploration_events",
  {
    id: text().notNull().primaryKey(),
    sessionId: text("session_id").notNull(),
    event: text().notNull(),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    cardId: cardReference(),
    selectedCardCount: integer("selected_card_count"),
    selectionSource: text("selection_source"),
    ideaIndex: integer("idea_index"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("event_session").on(t.sessionId),
    uniqueIndex("saved_card")
      .on(t.cardId)
      .where(sql`${t.event} = 'idea_saved'`),
  ],
);

export const attempts = sqliteTable("analytics_ai_enrichment_attempts", {
  ...metrics(),
  inputCharacterCount: integer("input_character_count").notNull(),
  existingTagCount: integer("existing_tag_count").notNull(),
  titleSource: text("title_source").notNull(),
  explorationSessionId: text("exploration_session_id"),
  explorationRunId: text("exploration_run_id").references(() => runs.id, { onDelete: "set null" }),
  generatedTitleFingerprint: text("generated_title_fingerprint"),
  generatedTagFingerprints: text("generated_tag_fingerprints", { mode: "json" }).$type<string[]>(),
  generatedTagCount: integer("generated_tag_count"),
  vocabularyReuseCount: integer("vocabulary_reuse_count"),
});
export const reviews = sqliteTable("analytics_ai_enrichment_reviews", {
  id: text().notNull().primaryKey(),
  attemptId: text("attempt_id").references(() => attempts.id, { onDelete: "set null" }),
  cardId: cardReference().unique(),
  resultSource: text("result_source").notNull(),
  titleExactMatch: integer("title_exact_match", { mode: "boolean" }),
  generatedTagCount: integer("generated_tag_count"),
  finalTagCount: integer("final_tag_count").notNull(),
  retainedTagCount: integer("retained_tag_count"),
  removedTagCount: integer("removed_tag_count"),
  addedTagCount: integer("added_tag_count"),
  reviewDurationMs: integer("review_duration_ms"),
  createdAt: integer("created_at").notNull(),
});

export const themes = sqliteTable(
  "themes",
  {
    id: text().notNull().primaryKey(),
    title: text().notNull(),
    body: text().notNull(),
    status: text({ enum: ["proposed", "active", "hidden"] }).notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    proposedTitle: text("proposed_title"),
    proposedBody: text("proposed_body"),
    proposedCardIds: text("proposed_card_ids", { mode: "json" }).$type<string[]>(),
    proposedAt: integer("proposed_at"),
  },
  (t) => [
    check("theme_status", sql`${t.status} in ('proposed','active','hidden')`),
    check("theme_title", sql`trim(${t.title}) <> ''`),
    check(
      "theme_pending",
      sql`(${t.proposedAt} is null and ${t.proposedTitle} is null and ${t.proposedBody} is null and ${t.proposedCardIds} is null) or
    (${t.status} = 'active' and ${t.proposedAt} is not null and ${t.proposedTitle} is not null and ${t.proposedBody} is not null and ${t.proposedCardIds} is not null and json_valid(${t.proposedCardIds}))`,
    ),
  ],
);

export const themeCards = sqliteTable(
  "theme_cards",
  {
    themeId: text("theme_id")
      .notNull()
      .references(() => themes.id, { onDelete: "cascade" }),
    cardId: endpoint("card_id"),
    state: text({ enum: ["included", "excluded"] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.themeId, t.cardId] }),
    index("theme_card").on(t.cardId),
    check("theme_card_state", sql`${t.state} in ('included','excluded')`),
  ],
);

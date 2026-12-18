CREATE TABLE `account` (
	`id` text PRIMARY KEY,
	`accountId` text NOT NULL,
	`providerId` text NOT NULL,
	`userId` text NOT NULL,
	`accessToken` text,
	`refreshToken` text,
	`idToken` text,
	`accessTokenExpiresAt` text,
	`refreshTokenExpiresAt` text,
	`scope` text,
	`password` text,
	`createdAt` text NOT NULL,
	`updatedAt` text NOT NULL,
	CONSTRAINT `fk_account_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `card_labels` (
	`card_id` text NOT NULL,
	`label_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	CONSTRAINT `card_labels_pk` PRIMARY KEY(`card_id`, `label_id`),
	CONSTRAINT `fk_card_labels_card_id_cards_id_fk` FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_card_labels_label_id_memory_labels_id_fk` FOREIGN KEY (`label_id`) REFERENCES `memory_labels`(`id`) ON DELETE CASCADE,
	CONSTRAINT "label_limit" CHECK("ordinal" between 0 and 199)
);
--> statement-breakpoint
CREATE TABLE `analytics_ai_enrichment_attempts` (
	`id` text PRIMARY KEY,
	`status` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`prompt_version` text NOT NULL,
	`latency_ms` integer,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`total_tokens` integer,
	`provider_cost` real,
	`error_code` text,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	`input_character_count` integer NOT NULL,
	`existing_tag_count` integer NOT NULL,
	`title_source` text NOT NULL,
	`exploration_session_id` text,
	`exploration_run_id` text,
	`generated_title_fingerprint` text,
	`generated_tag_fingerprints` text,
	`generated_tag_count` integer,
	`vocabulary_reuse_count` integer,
	CONSTRAINT `fk_analytics_ai_enrichment_attempts_exploration_run_id_analytics_ai_exploration_runs_id_fk` FOREIGN KEY (`exploration_run_id`) REFERENCES `analytics_ai_exploration_runs`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `memory_captures` (
	`id` text PRIMARY KEY,
	`fingerprint` text,
	`pending` text,
	`captured_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	CONSTRAINT "receipt" CHECK("pending" is null and "next_attempt_at" is null or json_valid("pending") and "fingerprint" is not null)
);
--> statement-breakpoint
CREATE TABLE `cards` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`x` real NOT NULL,
	`y` real NOT NULL,
	`archived` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "card_kind" CHECK("kind" in ('memory','idea','note')),
	CONSTRAINT "card_title" CHECK(trim("title") <> '')
);
--> statement-breakpoint
CREATE TABLE `analytics_ai_exploration_events` (
	`id` text PRIMARY KEY,
	`session_id` text NOT NULL,
	`event` text NOT NULL,
	`run_id` text,
	`card_id` text,
	`selected_card_count` integer,
	`selection_source` text,
	`idea_index` integer,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_analytics_ai_exploration_events_run_id_analytics_ai_exploration_runs_id_fk` FOREIGN KEY (`run_id`) REFERENCES `analytics_ai_exploration_runs`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_analytics_ai_exploration_events_card_id_cards_id_fk` FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `memory_labels` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`name_key` text NOT NULL UNIQUE,
	`kind` text NOT NULL,
	`description` text NOT NULL,
	CONSTRAINT "label_kind" CHECK("kind" in ('tag','topic')),
	CONSTRAINT "label_name" CHECK(length("name") between 1 and 40 and trim("name") = "name"),
	CONSTRAINT "label_description" CHECK(length("description") <= 1000)
);
--> statement-breakpoint
CREATE TABLE `analytics_ai_enrichment_reviews` (
	`id` text PRIMARY KEY,
	`attempt_id` text,
	`card_id` text UNIQUE,
	`result_source` text NOT NULL,
	`title_exact_match` integer,
	`generated_tag_count` integer,
	`final_tag_count` integer NOT NULL,
	`retained_tag_count` integer,
	`removed_tag_count` integer,
	`added_tag_count` integer,
	`review_duration_ms` integer,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_analytics_ai_enrichment_reviews_attempt_id_analytics_ai_enrichment_attempts_id_fk` FOREIGN KEY (`attempt_id`) REFERENCES `analytics_ai_enrichment_attempts`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_analytics_ai_enrichment_reviews_card_id_cards_id_fk` FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `analytics_ai_exploration_runs` (
	`id` text PRIMARY KEY,
	`status` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`prompt_version` text NOT NULL,
	`latency_ms` integer,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`total_tokens` integer,
	`provider_cost` real,
	`error_code` text,
	`created_at` integer NOT NULL,
	`completed_at` integer,
	`session_id` text NOT NULL,
	`operation` text NOT NULL,
	`selected_card_count` integer NOT NULL,
	`question_character_count` integer NOT NULL,
	`candidate_count` integer,
	`suggestion_count` integer,
	`observation_count` integer,
	`idea_count` integer
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY,
	`expiresAt` text NOT NULL,
	`token` text NOT NULL UNIQUE,
	`ipAddress` text,
	`userAgent` text,
	`userId` text NOT NULL,
	`createdAt` text NOT NULL,
	`updatedAt` text NOT NULL,
	CONSTRAINT `fk_session_userId_user_id_fk` FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`email` text NOT NULL UNIQUE,
	`emailVerified` integer NOT NULL,
	`image` text,
	`createdAt` text NOT NULL,
	`updatedAt` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expiresAt` text NOT NULL,
	`createdAt` text NOT NULL,
	`updatedAt` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `account_user` ON `account` (`userId`);--> statement-breakpoint
CREATE UNIQUE INDEX `provider_identity` ON `account` (`providerId`,`accountId`);--> statement-breakpoint
CREATE UNIQUE INDEX `card_label_order` ON `card_labels` (`card_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `assigned_label` ON `card_labels` (`label_id`);--> statement-breakpoint
CREATE INDEX `captures_due` ON `memory_captures` (`next_attempt_at`,`captured_at`,`id`) WHERE "memory_captures"."next_attempt_at" is not null;--> statement-breakpoint
CREATE INDEX `event_session` ON `analytics_ai_exploration_events` (`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `saved_card` ON `analytics_ai_exploration_events` (`card_id`) WHERE "analytics_ai_exploration_events"."event" = 'idea_saved';--> statement-breakpoint
CREATE INDEX `run_session` ON `analytics_ai_exploration_runs` (`session_id`);--> statement-breakpoint
CREATE INDEX `session_user` ON `session` (`userId`);--> statement-breakpoint
CREATE INDEX `verification_identifier` ON `verification` (`identifier`);
CREATE TABLE `theme_cards` (
	`theme_id` text NOT NULL,
	`card_id` text NOT NULL,
	`state` text NOT NULL,
	CONSTRAINT `theme_cards_pk` PRIMARY KEY(`theme_id`, `card_id`),
	CONSTRAINT `fk_theme_cards_theme_id_themes_id_fk` FOREIGN KEY (`theme_id`) REFERENCES `themes`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_theme_cards_card_id_cards_id_fk` FOREIGN KEY (`card_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT "theme_card_state" CHECK("state" in ('included','excluded'))
);
--> statement-breakpoint
CREATE TABLE `themes` (
	`id` text PRIMARY KEY,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`proposed_title` text,
	`proposed_body` text,
	`proposed_card_ids` text,
	`proposed_at` integer,
	CONSTRAINT "theme_status" CHECK("status" in ('proposed','active','hidden')),
	CONSTRAINT "theme_title" CHECK(trim("title") <> ''),
	CONSTRAINT "theme_pending" CHECK(("proposed_at" is null and "proposed_title" is null and "proposed_body" is null and "proposed_card_ids" is null) or
    ("status" = 'active' and "proposed_at" is not null and "proposed_title" is not null and "proposed_body" is not null and "proposed_card_ids" is not null and json_valid("proposed_card_ids")))
);
--> statement-breakpoint
CREATE INDEX `theme_card` ON `theme_cards` (`card_id`);
CREATE TABLE `relationship_judgment_usage` (
	`day` text PRIMARY KEY,
	`attempts` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `relationship_judgments` (
	`first_id` text NOT NULL,
	`second_id` text NOT NULL,
	`recipe` text NOT NULL,
	`fingerprint` text NOT NULL,
	`usefulness` real NOT NULL,
	`kind` text NOT NULL,
	CONSTRAINT `relationship_judgments_pk` PRIMARY KEY(`first_id`, `second_id`),
	CONSTRAINT `fk_relationship_judgments_first_id_cards_id_fk` FOREIGN KEY (`first_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_relationship_judgments_second_id_cards_id_fk` FOREIGN KEY (`second_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT "judgment_pair" CHECK("first_id" < "second_id"),
	CONSTRAINT "judgment_probability" CHECK("usefulness" between 0 and 1)
);
--> statement-breakpoint
CREATE INDEX `judgment_second` ON `relationship_judgments` (`second_id`);
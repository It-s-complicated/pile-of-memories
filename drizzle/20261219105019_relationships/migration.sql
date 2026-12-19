CREATE TABLE `relationship_decisions` (
	`first_id` text NOT NULL,
	`second_id` text NOT NULL,
	`decision` text NOT NULL,
	CONSTRAINT `relationship_decisions_pk` PRIMARY KEY(`first_id`, `second_id`),
	CONSTRAINT `fk_relationship_decisions_first_id_cards_id_fk` FOREIGN KEY (`first_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_relationship_decisions_second_id_cards_id_fk` FOREIGN KEY (`second_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ordered_pair" CHECK("first_id" < "second_id"),
	CONSTRAINT "owner_decision" CHECK("decision" in ('confirmed','rejected','manual'))
);
--> statement-breakpoint
CREATE TABLE `relationship_discoveries` (
	`seed_id` text NOT NULL,
	`target_id` text NOT NULL,
	`seed_fingerprint` text NOT NULL,
	`target_fingerprint` text NOT NULL,
	`method` text NOT NULL,
	`rank` integer NOT NULL,
	`score` real NOT NULL,
	CONSTRAINT `relationship_discoveries_pk` PRIMARY KEY(`seed_id`, `target_id`),
	CONSTRAINT `fk_relationship_discoveries_seed_id_cards_id_fk` FOREIGN KEY (`seed_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_relationship_discoveries_target_id_cards_id_fk` FOREIGN KEY (`target_id`) REFERENCES `cards`(`id`) ON DELETE CASCADE,
	CONSTRAINT "distinct_endpoints" CHECK("seed_id" <> "target_id"),
	CONSTRAINT "positive_rank" CHECK("rank" > 0)
);
--> statement-breakpoint
CREATE INDEX `decision_second` ON `relationship_decisions` (`second_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `discovery_order` ON `relationship_discoveries` (`seed_id`,`rank`);--> statement-breakpoint
CREATE INDEX `discovery_target` ON `relationship_discoveries` (`target_id`);
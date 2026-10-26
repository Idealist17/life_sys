CREATE TABLE `agent_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`summary` text NOT NULL,
	`goal_ids` text NOT NULL,
	`refs` text NOT NULL,
	`machine_id` text NOT NULL,
	`client_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_notes_client_id_unique` ON `agent_notes` (`client_id`);--> statement-breakpoint
CREATE TABLE `decision_opinions` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`source_type` text NOT NULL,
	`source_name` text NOT NULL,
	`content` text NOT NULL,
	`machine_id` text,
	`client_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decision_opinions_client_id_unique` ON `decision_opinions` (`client_id`);--> statement-breakpoint
CREATE INDEX `decision_opinions_decision_idx` ON `decision_opinions` (`decision_id`);--> statement-breakpoint
CREATE TABLE `decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`context` text DEFAULT '' NOT NULL,
	`options` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`chosen` text,
	`rationale` text,
	`decided_at` text,
	`review_at` text,
	`outcome` text,
	`goal_ids` text NOT NULL,
	`machine_id` text NOT NULL,
	`client_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decisions_client_id_unique` ON `decisions` (`client_id`);--> statement-breakpoint
CREATE TABLE `docs` (
	`key` text PRIMARY KEY NOT NULL,
	`content` text NOT NULL,
	`machine_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`important` integer DEFAULT false NOT NULL,
	`urgent` integer DEFAULT false NOT NULL,
	`due_date` text,
	`manual_progress` real DEFAULT 0 NOT NULL,
	`kind` text,
	`weight` real DEFAULT 1 NOT NULL,
	`target_value` real,
	`current_value` real DEFAULT 0 NOT NULL,
	`unit` text,
	`target_count` integer,
	`period` text,
	`start_date` text,
	`end_date` text,
	`planned_date` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_machine_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `goals_parent_idx` ON `goals` (`parent_id`);--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`mood` integer NOT NULL,
	`energy` integer,
	`content` text DEFAULT '' NOT NULL,
	`tags` text NOT NULL,
	`machine_id` text NOT NULL,
	`client_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `journal_entries_client_id_unique` ON `journal_entries` (`client_id`);--> statement-breakpoint
CREATE INDEX `journal_entries_date_idx` ON `journal_entries` (`date`);--> statement-breakpoint
CREATE TABLE `log_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`goal_id` text,
	`content` text NOT NULL,
	`amount` real,
	`minutes` integer,
	`source` text NOT NULL,
	`machine_id` text NOT NULL,
	`refs` text NOT NULL,
	`client_id` text,
	`analysis_status` text NOT NULL,
	`analysis` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `log_entries_client_id_unique` ON `log_entries` (`client_id`);--> statement-breakpoint
CREATE INDEX `log_entries_date_idx` ON `log_entries` (`date`);--> statement-breakpoint
CREATE INDEX `log_entries_goal_idx` ON `log_entries` (`goal_id`);--> statement-breakpoint
CREATE INDEX `log_entries_analysis_idx` ON `log_entries` (`analysis_status`);--> statement-breakpoint
CREATE TABLE `machines` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`token_hash` text,
	`last_seen_at` text,
	`revoked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machines_name_unique` ON `machines` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `machines_token_hash_unique` ON `machines` (`token_hash`);--> statement-breakpoint
CREATE TABLE `progress_events` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`field` text NOT NULL,
	`before` text,
	`after` text,
	`reason` text NOT NULL,
	`source` text NOT NULL,
	`machine_id` text,
	`log_entry_id` text,
	`reverted_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `progress_events_goal_idx` ON `progress_events` (`goal_id`);--> statement-breakpoint
CREATE INDEX `progress_events_log_idx` ON `progress_events` (`log_entry_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);

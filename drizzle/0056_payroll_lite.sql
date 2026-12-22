CREATE TABLE `payroll_controls` (
	`account_id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `payroll_documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`worker_id` integer NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`draft` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`snapshot` text,
	`reference` text,
	`accrual_record_id` integer,
	`replaces_id` integer,
	`approval_fingerprint` text,
	`approved_by` integer,
	`approved_at` text,
	`created_by` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`worker_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`accrual_record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`replaces_id`) REFERENCES `payroll_documents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payroll_documents_reference_unique` ON `payroll_documents` (`reference`);--> statement-breakpoint
CREATE UNIQUE INDEX `payroll_documents_accrual_record_id_unique` ON `payroll_documents` (`accrual_record_id`);--> statement-breakpoint
CREATE INDEX `payroll_documents_worker_period_idx` ON `payroll_documents` (`worker_id`,`period_start`,`period_end`);--> statement-breakpoint
CREATE TABLE `payroll_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`document_id` integer,
	`record_id` integer,
	`action` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`actor_id` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `payroll_documents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `payroll_mappings` (
	`kind` text PRIMARY KEY NOT NULL,
	`expense_account_id` integer,
	`liability_account_id` integer NOT NULL,
	`payee_contact_id` integer,
	FOREIGN KEY (`expense_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`liability_account_id`) REFERENCES `payroll_controls`(`account_id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`payee_contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `payroll_obligations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`document_id` integer NOT NULL,
	`movement_id` integer NOT NULL,
	`account_id` integer NOT NULL,
	`kind` text NOT NULL,
	`payee_contact_id` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `payroll_documents`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`movement_id`) REFERENCES `ledger_movements`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`account_id`) REFERENCES `payroll_controls`(`account_id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`payee_contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payroll_obligations_movement_id_unique` ON `payroll_obligations` (`movement_id`);--> statement-breakpoint
CREATE INDEX `payroll_obligations_document_idx` ON `payroll_obligations` (`document_id`);--> statement-breakpoint
CREATE TABLE `payroll_payment_records` (
	`record_id` integer PRIMARY KEY NOT NULL,
	`payee_contact_id` integer NOT NULL,
	`operation_key` text NOT NULL,
	`fingerprint` text NOT NULL,
	FOREIGN KEY (`record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`payee_contact_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payroll_payment_records_operation_key_unique` ON `payroll_payment_records` (`operation_key`);--> statement-breakpoint
CREATE INDEX `payroll_payment_payee_idx` ON `payroll_payment_records` (`payee_contact_id`);
CREATE TABLE `customer_advance_entries` (
	`record_id` integer PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`advance_record_id` integer,
	`quote_id` integer,
	`invoice_id` integer,
	`control_movement_id` integer NOT NULL,
	`request_id` text NOT NULL,
	`request` text NOT NULL,
	`method` text,
	FOREIGN KEY (`record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`advance_record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`quote_id`) REFERENCES `quotations`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`control_movement_id`) REFERENCES `ledger_movements`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `customer_advance_entries_request_id_unique` ON `customer_advance_entries` (`request_id`);--> statement-breakpoint
CREATE INDEX `customer_advance_quote_idx` ON `customer_advance_entries` (`quote_id`);--> statement-breakpoint
CREATE INDEX `customer_advance_source_idx` ON `customer_advance_entries` (`advance_record_id`);--> statement-breakpoint
CREATE INDEX `customer_advance_invoice_idx` ON `customer_advance_entries` (`invoice_id`);--> statement-breakpoint
CREATE TABLE `payment_receipts` (
	`record_id` integer PRIMARY KEY NOT NULL,
	`receipt_number` text NOT NULL,
	`issue_date` text NOT NULL,
	`issued_by` integer,
	`snapshot` text NOT NULL,
	FOREIGN KEY (`record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`issued_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_receipts_receipt_number_unique` ON `payment_receipts` (`receipt_number`);--> statement-breakpoint
ALTER TABLE `quotations` ADD `deposit_terms` text;
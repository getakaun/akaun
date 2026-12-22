CREATE TABLE `payroll_items` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`required_review` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`expense_account_id` integer,
	`remittance_key` text,
	FOREIGN KEY (`expense_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`remittance_key`) REFERENCES `payroll_mappings`(`kind`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
ALTER TABLE `payroll_mappings` ADD `label` text DEFAULT '' NOT NULL;
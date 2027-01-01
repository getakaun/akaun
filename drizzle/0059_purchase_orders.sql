CREATE TABLE `purchase_bill_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` integer NOT NULL,
	`record_id` integer,
	`invoice_number` text NOT NULL,
	`invoice_key` text NOT NULL,
	`lines` text NOT NULL,
	`clearance` text,
	FOREIGN KEY (`order_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_bill_links_record_id_unique` ON `purchase_bill_links` (`record_id`);--> statement-breakpoint
CREATE INDEX `purchase_bills_order_idx` ON `purchase_bill_links` (`order_id`);--> statement-breakpoint
CREATE TABLE `purchase_evidence` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` integer NOT NULL,
	`shipment` text NOT NULL,
	`kind` text NOT NULL,
	`filename` text NOT NULL,
	`storage_key` text NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_evidence_storage_key_unique` ON `purchase_evidence` (`storage_key`);--> statement-breakpoint
CREATE INDEX `purchase_evidence_order_idx` ON `purchase_evidence` (`order_id`);--> statement-breakpoint
CREATE TABLE `purchase_order_revisions` (
	`order_id` integer NOT NULL,
	`revision` integer NOT NULL,
	`number` text NOT NULL,
	`document` text NOT NULL,
	`pdf` blob NOT NULL,
	`reason` text,
	`issued_at` text DEFAULT (datetime('now')) NOT NULL,
	`sent_at` text,
	PRIMARY KEY(`order_id`, `revision`),
	FOREIGN KEY (`order_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_order_revisions_number_unique` ON `purchase_order_revisions` (`number`);--> statement-breakpoint
CREATE TABLE `purchase_orders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`supplier_id` integer NOT NULL,
	`number` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`issued_revision` integer,
	`draft` text,
	`amendment_reason` text,
	`close_reason` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`supplier_id`) REFERENCES `contacts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_orders_number_unique` ON `purchase_orders` (`number`);--> statement-breakpoint
CREATE INDEX `purchase_orders_supplier_idx` ON `purchase_orders` (`supplier_id`);--> statement-breakpoint
CREATE TABLE `purchase_receipts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` integer NOT NULL,
	`revision` integer NOT NULL,
	`date` text NOT NULL,
	`shipment` text NOT NULL,
	`notes` text NOT NULL,
	`lines` text NOT NULL,
	`reversed_at` text,
	`reversal_reason` text,
	FOREIGN KEY (`order_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `purchase_receipts_order_idx` ON `purchase_receipts` (`order_id`);--> statement-breakpoint
CREATE TABLE `purchase_shipment_charges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`order_id` integer NOT NULL,
	`record_id` integer,
	`shipment` text NOT NULL,
	`kind` text NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `purchase_orders`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`record_id`) REFERENCES `ledger_records`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `purchase_shipment_charges_record_id_unique` ON `purchase_shipment_charges` (`record_id`);--> statement-breakpoint
CREATE INDEX `purchase_shipment_charges_order_idx` ON `purchase_shipment_charges` (`order_id`);
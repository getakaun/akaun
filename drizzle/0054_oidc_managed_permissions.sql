CREATE TABLE `oidc_access_groups` (
	`user_id` integer NOT NULL,
	`group_id` integer NOT NULL,
	PRIMARY KEY(`user_id`, `group_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `oidc_access_groups_group_idx` ON `oidc_access_groups` (`group_id`);--> statement-breakpoint
ALTER TABLE `users` ADD `oidc_access_issuer` text;
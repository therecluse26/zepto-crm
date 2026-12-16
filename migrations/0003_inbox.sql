-- The shared email inbox. See docs/plans/email-inbox.md.
-- An inbox email without a person belongs to its conversation, so it leaves the index of "Unmatched email".
CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`subject` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`assigneeId` text,
	`personId` text,
	`contactEmail` text NOT NULL,
	`contactName` text DEFAULT '' NOT NULL,
	`replyToken` text NOT NULL,
	`unread` integer DEFAULT 1 NOT NULL,
	`lastMessageAt` integer NOT NULL,
	`lastDirection` text NOT NULL,
	`preview` text DEFAULT '' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_token` ON `conversations` (`replyToken`);--> statement-breakpoint
CREATE INDEX `conversations_inbox` ON `conversations` (`status`,`lastMessageAt`,`id`);--> statement-breakpoint
CREATE INDEX `conversations_person` ON `conversations` (`personId`) WHERE personId IS NOT NULL;--> statement-breakpoint
DROP INDEX `activity_unmatched`;--> statement-breakpoint
ALTER TABLE `activity` ADD `conversationId` text;--> statement-breakpoint
CREATE INDEX `activity_conversation` ON `activity` (`conversationId`,`occurredAt`) WHERE conversationId IS NOT NULL;--> statement-breakpoint
CREATE INDEX `activity_unmatched` ON `activity` (`occurredAt`) WHERE kind = 'email' AND personId IS NULL AND companyId IS NULL AND dealId IS NULL AND conversationId IS NULL;
DROP INDEX `activity_conversation`;--> statement-breakpoint
CREATE INDEX `activity_conversation` ON `activity` (`conversationId`) WHERE conversationId IS NOT NULL;
CREATE TABLE `activity` (
	`pk` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`occurredAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`actorId` text,
	`personId` text,
	`companyId` text,
	`dealId` text,
	`title` text,
	`body` text,
	`data` text,
	`externalId` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `activity_id` ON `activity` (`id`) WHERE kind IN ('note', 'call', 'meeting', 'email');--> statement-breakpoint
CREATE INDEX `activity_person` ON `activity` (`personId`,`occurredAt`) WHERE personId IS NOT NULL;--> statement-breakpoint
CREATE INDEX `activity_company` ON `activity` (`companyId`,`occurredAt`) WHERE companyId IS NOT NULL;--> statement-breakpoint
CREATE INDEX `activity_deal` ON `activity` (`dealId`,`occurredAt`) WHERE dealId IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `activity_external` ON `activity` (`externalId`) WHERE externalId IS NOT NULL;--> statement-breakpoint
CREATE INDEX `activity_unmatched` ON `activity` (`occurredAt`) WHERE kind = 'email' AND personId IS NULL AND companyId IS NULL AND dealId IS NULL;--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`name` text NOT NULL,
	`hash` text NOT NULL,
	`scope` text DEFAULT 'full' NOT NULL,
	`createdAt` integer NOT NULL,
	`lastUsedDay` text,
	`revokedAt` integer
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `companies` (
	`pk` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`nameNorm` text NOT NULL,
	`domain` text,
	`phone` text,
	`address` text,
	`ownerId` text,
	`custom` text DEFAULT '{}' NOT NULL,
	`tagIds` text DEFAULT '[]' NOT NULL,
	`importId` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `companies_id` ON `companies` (`id`);--> statement-breakpoint
CREATE INDEX `companies_name` ON `companies` (`nameNorm`,`id`);--> statement-breakpoint
CREATE INDEX `companies_domain` ON `companies` (`domain`) WHERE domain IS NOT NULL;--> statement-breakpoint
CREATE TABLE `deal_people` (
	`dealId` text NOT NULL,
	`personId` text NOT NULL,
	PRIMARY KEY(`dealId`, `personId`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX `deal_people_person` ON `deal_people` (`personId`,`dealId`);--> statement-breakpoint
CREATE TABLE `deals` (
	`pk` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`pipelineId` text NOT NULL,
	`stageId` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	`ownerId` text,
	`companyId` text,
	`expectedCloseDate` text,
	`outcomeReason` text,
	`closedAt` integer,
	`position` real NOT NULL,
	`stageEnteredAt` integer NOT NULL,
	`custom` text DEFAULT '{}' NOT NULL,
	`tagIds` text DEFAULT '[]' NOT NULL,
	`importId` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `deals_id` ON `deals` (`id`);--> statement-breakpoint
CREATE INDEX `deals_board` ON `deals` (`pipelineId`,`status`,`stageId`,`position`);--> statement-breakpoint
CREATE INDEX `deals_owner` ON `deals` (`ownerId`,`status`,`id`) WHERE ownerId IS NOT NULL;--> statement-breakpoint
CREATE INDEX `deals_company` ON `deals` (`companyId`,`id`) WHERE companyId IS NOT NULL;--> statement-breakpoint
CREATE TABLE `field_defs` (
	`id` text PRIMARY KEY NOT NULL,
	`entity` text NOT NULL,
	`label` text NOT NULL,
	`type` text NOT NULL,
	`options` text,
	`position` real NOT NULL,
	`archivedAt` integer,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `imports` (
	`id` text PRIMARY KEY NOT NULL,
	`entity` text NOT NULL,
	`userId` text NOT NULL,
	`status` text NOT NULL,
	`fileName` text NOT NULL,
	`totalRows` integer NOT NULL,
	`nextRow` integer DEFAULT 0 NOT NULL,
	`options` text NOT NULL,
	`counts` text NOT NULL,
	`errors` text DEFAULT '[]' NOT NULL,
	`writesDay` text,
	`writesToday` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `inbound_hooks` (
	`id` text PRIMARY KEY NOT NULL,
	`adapter` text NOT NULL,
	`name` text NOT NULL,
	`secret` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `lead_forms` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`keyHash` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`ownerId` text,
	`tagIds` text DEFAULT '[]' NOT NULL,
	`dailyCap` integer DEFAULT 200 NOT NULL,
	`day` text,
	`dayCount` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `people` (
	`pk` integer PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`firstName` text DEFAULT '' NOT NULL,
	`lastName` text DEFAULT '' NOT NULL,
	`sortName` text NOT NULL,
	`email` text,
	`phone` text,
	`title` text,
	`companyId` text,
	`ownerId` text,
	`custom` text DEFAULT '{}' NOT NULL,
	`tagIds` text DEFAULT '[]' NOT NULL,
	`importId` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `people_id` ON `people` (`id`);--> statement-breakpoint
CREATE INDEX `people_name` ON `people` (`sortName`,`id`);--> statement-breakpoint
CREATE INDEX `people_email` ON `people` (`email`) WHERE email IS NOT NULL;--> statement-breakpoint
CREATE INDEX `people_company` ON `people` (`companyId`,`id`) WHERE companyId IS NOT NULL;--> statement-breakpoint
CREATE TABLE `person_emails` (
	`email` text PRIMARY KEY NOT NULL,
	`personId` text NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `pipelines` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`position` real NOT NULL,
	`archivedAt` integer,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `record_tags` (
	`tagId` text NOT NULL,
	`entity` text NOT NULL,
	`recordId` text NOT NULL,
	PRIMARY KEY(`tagId`, `entity`, `recordId`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `saved_views` (
	`id` text PRIMARY KEY NOT NULL,
	`entity` text NOT NULL,
	`name` text NOT NULL,
	`ownerId` text NOT NULL,
	`shared` integer DEFAULT 0 NOT NULL,
	`config` text NOT NULL,
	`position` real NOT NULL,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `stages` (
	`id` text PRIMARY KEY NOT NULL,
	`pipelineId` text NOT NULL,
	`name` text NOT NULL,
	`position` real NOT NULL,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `stats_daily` (
	`day` text NOT NULL,
	`userId` text NOT NULL,
	`metric` text NOT NULL,
	`value` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `userId`, `metric`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `tags` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`color` text NOT NULL,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`notes` text,
	`dueDate` text,
	`doneAt` integer,
	`ownerId` text NOT NULL,
	`entity` text,
	`recordId` text,
	`createdBy` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX `tasks_open` ON `tasks` (`dueDate`,`id`) WHERE doneAt IS NULL;--> statement-breakpoint
CREATE INDEX `tasks_record` ON `tasks` (`recordId`,`id`) WHERE recordId IS NOT NULL;--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`createdAt` integer NOT NULL,
	`lastSeenDay` text
) WITHOUT ROWID;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `webhook_retries` (
	`id` text PRIMARY KEY NOT NULL,
	`webhookId` text NOT NULL,
	`payload` text NOT NULL,
	`attempt` integer NOT NULL,
	`nextAt` integer NOT NULL,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX `webhook_retries_next` ON `webhook_retries` (`nextAt`);--> statement-breakpoint
CREATE TABLE `webhooks_out` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`secret` text NOT NULL,
	`events` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`failureCount` integer DEFAULT 0 NOT NULL,
	`lastError` text,
	`createdAt` integer NOT NULL
) WITHOUT ROWID;

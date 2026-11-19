-- `people.email` is the primary address of a person and is now unique.
-- `person_emails` holds only the extra addresses, so it does not repeat the primary address.
DELETE FROM person_emails WHERE email IN (SELECT email FROM people WHERE email IS NOT NULL);--> statement-breakpoint
DROP INDEX `people_email`;--> statement-breakpoint
CREATE UNIQUE INDEX `people_email` ON `people` (`email`) WHERE email IS NOT NULL;--> statement-breakpoint
CREATE INDEX `deals_closed` ON `deals` (`pipelineId`,`closedAt`) WHERE closedAt IS NOT NULL;--> statement-breakpoint
CREATE INDEX `person_emails_person` ON `person_emails` (`personId`);
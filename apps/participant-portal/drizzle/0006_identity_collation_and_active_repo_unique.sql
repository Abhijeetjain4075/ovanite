ALTER TABLE `users` MODIFY COLUMN `openId` varchar(64) COLLATE utf8mb4_bin NOT NULL;
--> statement-breakpoint
ALTER TABLE `submissions`
  ADD COLUMN `activeRepositoryKey` varchar(512) GENERATED ALWAYS AS (CASE WHEN `status` = 'withdrawn' THEN NULL ELSE `repositoryKey` END) STORED,
  DROP INDEX `submissions_repository_key_uq`,
  ADD UNIQUE INDEX `submissions_active_repository_key_uq` (`activeRepositoryKey`);

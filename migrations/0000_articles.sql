CREATE TABLE `articles` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`organization` text NOT NULL,
	`author_id` text NOT NULL,
	`author_name` text DEFAULT '' NOT NULL,
	`author_avatar_url` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`likes_count` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT "articles_id_not_empty" CHECK(length("articles"."id") > 0),
	CONSTRAINT "articles_title_not_empty" CHECK(length(trim("articles"."title")) > 0),
	CONSTRAINT "articles_author_id_not_empty" CHECK(length("articles"."author_id") > 0),
	CONSTRAINT "articles_organization_valid" CHECK("articles"."organization" IN ('jisou', 'jissen')),
	CONSTRAINT "articles_likes_count_valid" CHECK(typeof("articles"."likes_count") = 'integer' AND "articles"."likes_count" >= 0),
	CONSTRAINT "articles_tags_array" CHECK(json_valid("articles"."tags") AND json_type("articles"."tags") = 'array')
);
--> statement-breakpoint
CREATE INDEX `articles_created_idx` ON `articles` ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `articles_org_created_idx` ON `articles` (`organization`,"created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `articles_likes_idx` ON `articles` ("likes_count" desc,"created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `articles_org_likes_idx` ON `articles` (`organization`,"likes_count" desc,"created_at" desc,"id" desc);
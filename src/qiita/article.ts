import type { articles } from "../db/schema";

export type Article = typeof articles.$inferSelect;
export type Organization = Article["organization"];

function invalid(field: string): never {
  throw new Error(`Invalid Qiita article: ${field}`);
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    invalid(field);
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") invalid(field);
  return value;
}

function httpsUrl(value: unknown): URL | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

function createdAt(value: unknown): string {
  const input = text(value, "created_at");
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      input,
    )
  ) {
    invalid("created_at");
  }
  const timestamp = Date.parse(input);
  const day = Date.parse(`${input.slice(0, 10)}T00:00:00Z`);
  if (
    !Number.isFinite(timestamp) ||
    !Number.isFinite(day) ||
    new Date(day).toISOString().slice(0, 10) !== input.slice(0, 10) ||
    Number(input.slice(11, 13)) > 23
  )
    invalid("created_at");
  return new Date(timestamp).toISOString();
}

export function parseArticle(
  value: unknown,
  organization: Organization,
): Article {
  const item = object(value, "item");
  const user = object(item.user, "user");
  const id = text(item.id, "id");
  const url = httpsUrl(item.url);
  if (
    !url ||
    url.hostname !== "qiita.com" ||
    url.port !== "" ||
    url.pathname.split("/").length !== 4 ||
    !url.pathname.split("/")[1] ||
    !url.pathname.endsWith(`/items/${id}`)
  )
    invalid("url");
  if (item.private !== false) invalid("private");
  if (item.organization_url_name !== organization)
    invalid("organization_url_name");
  if (
    typeof item.likes_count !== "number" ||
    !Number.isSafeInteger(item.likes_count) ||
    item.likes_count < 0
  )
    invalid("likes_count");
  if (!Array.isArray(item.tags)) invalid("tags");
  if (user.name != null && typeof user.name !== "string") invalid("user.name");

  return {
    id,
    title: text(item.title, "title"),
    url: url.href,
    organization,
    authorId: text(user.id, "user.id"),
    authorName:
      typeof user.name === "string" && user.name.trim() !== "" ? user.name : "",
    authorAvatarUrl: httpsUrl(user.profile_image_url)?.href ?? "",
    tags: item.tags.map((tag) =>
      text(object(tag, "tags[]").name, "tags[].name"),
    ),
    likesCount: item.likes_count,
    createdAt: createdAt(item.created_at),
  };
}

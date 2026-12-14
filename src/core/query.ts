import type { Platform } from "../schema/ad.js";
import {
  type ActiveFilter,
  type MediaFilter,
  type SearchQuery,
  SearchQuerySchema,
} from "../schema/query.js";
import { AdscopeError } from "./provider.js";

export interface QueryInput {
  query: string;
  /** ISO-2 code or "ALL". Left out: US, or every country on TikTok, which doesn't cover the US. */
  country?: string;
  active?: ActiveFilter;
  /** "30d", "4w", "6m", "1y" or YYYY-MM-DD. */
  since?: string;
  until?: string;
  media?: MediaFilter[];
  advertiserId?: string;
  /** Per platform. */
  limit?: number;
  includeRaw?: boolean;
}

export function buildQuery(input: QueryInput, platform: Platform, now = new Date()): SearchQuery {
  const country = (input.country ?? (platform === "tiktok" ? "ALL" : "US")).toUpperCase();
  if (!/^([A-Z]{2}|ALL)$/.test(country)) {
    throw new AdscopeError("BAD_INPUT", `"${input.country}" isn't a two-letter country code.`);
  }
  const since = input.since === undefined ? undefined : parseDay(input.since, now);
  const until = input.until === undefined ? undefined : parseDay(input.until, now);
  if (since && until && since > until) {
    throw new AdscopeError("BAD_INPUT", `The start date ${since} is after the end date ${until}.`);
  }
  const parsed = SearchQuerySchema.safeParse({
    query: input.query.trim(),
    platform,
    country,
    active: input.active,
    since,
    until,
    media: input.media?.length ? input.media : undefined,
    advertiserId: input.advertiserId,
    limit: input.limit,
    includeRaw: input.includeRaw,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AdscopeError("BAD_INPUT", `${issue?.path.join(".")}: ${issue?.message}`);
  }
  return parsed.data;
}

/** Turns "30d" or "2026-11-01" into YYYY-MM-DD (UTC). */
export function parseDay(value: string, now = new Date()): string {
  const text = value.trim().toLowerCase();
  const relative = /^(\d{1,4})([dwmy])$/.exec(text);
  if (relative) {
    const amount = Number(relative[1]);
    const date = new Date(now);
    if (relative[2] === "d") date.setUTCDate(date.getUTCDate() - amount);
    if (relative[2] === "w") date.setUTCDate(date.getUTCDate() - amount * 7);
    if (relative[2] === "m") date.setUTCMonth(date.getUTCMonth() - amount);
    if (relative[2] === "y") date.setUTCFullYear(date.getUTCFullYear() - amount);
    return date.toISOString().slice(0, 10);
  }
  const date = new Date(`${text}T00:00:00Z`);
  // The comparison refuses days that roll over, such as 2026-02-31.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(date.getTime())) {
    if (date.toISOString().startsWith(text)) return text;
  }
  throw new AdscopeError("BAD_INPUT", `"${value}" isn't a date. Use 30d, 4w or 2026-11-01.`);
}

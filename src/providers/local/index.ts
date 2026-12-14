import type { z } from "zod";
import {
  BlockedError,
  NotFoundError,
  type Provider,
  type RunCtx,
  SchemaDriftError,
} from "../../core/provider.js";
import { type Ad, AdSchema, type Platform } from "../../schema/ad.js";
import {
  HARD_LOCAL_LIMIT_PER_PLATFORM,
  type SearchQuery,
  SearchQuerySchema,
} from "../../schema/query.js";
import * as google from "./google.js";
import * as linkedin from "./linkedin.js";
import * as meta from "./meta.js";
import * as tiktok from "./tiktok.js";

const libraries = { meta, google, linkedin };
type Page = { ads: Ad[]; cursor?: string };

function retryDelay(value: string | null) {
  if (!value) return;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

function wall(response: Response, text: string) {
  const location = response.headers.get("location") || response.url;
  if ([401, 403, 429, 999].includes(response.status)) return true;
  if (
    /\/(?:sorry|authwall|login(?:\.php)?|checkpoint|captcha|uas\/login)(?:[/?#]|$)|accounts\.google\.com/i.test(
      location,
    )
  )
    return true;
  // Match challenge pages, never ordinary mentions in ad copy or a guest sign-in link.
  return /<title[^>]*>[^<]*(?:log ?in|sign ?in|captcha|checkpoint|security check|authwall|unusual traffic)|<form[^>]+(?:\/login|checkpoint|captcha|\/sorry)|(?:class|id)=["'](?:g-recaptcha|login_form|captcha|authwall)|our systems have detected unusual traffic|^\s*(?:captcha|login required|checkpoint)\b/i.test(
    text,
  );
}

type AdFields = Omit<Ad, "source" | "firstSeenAt" | "lastSeenAt" | "platform" | "raw">;

// Each operation has its own progress, including when several platforms run concurrently.
// The runner can supply its governed transport via fetchImpl.
export class LocalClient {
  status?: number;
  private cursor?: string;
  private count = 0;
  private pages = 0;

  constructor(
    readonly platform: Platform,
    private ctx: RunCtx,
    private includeRaw = false,
    cursor?: string,
  ) {
    this.cursor = cursor;
  }

  blocked(message: string, retryAfterMs?: number): never {
    throw new BlockedError({
      platform: this.platform,
      message,
      status: this.status,
      afterCount: this.count,
      afterPages: this.pages,
      resumeCursor: this.cursor,
      retryAfterMs,
    });
  }

  drift(part: string): never {
    throw new SchemaDriftError(this.platform, `Unrecognized ${this.platform} ${part} response.`);
  }

  parse<T extends z.ZodTypeAny>(schema: T, data: unknown, part: string): z.output<T> {
    const result = schema.safeParse(data);
    if (!result.success) this.drift(part);
    return result.data;
  }

  json(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      this.drift("JSON");
    }
  }

  async request(url: string, init: RequestInit = {}) {
    this.ctx.signal?.throwIfAborted();
    let response: Response;
    try {
      response = await (this.ctx.fetchImpl ?? fetch)(url, {
        ...init,
        redirect: "manual",
        signal: this.ctx.signal ?? AbortSignal.timeout(20000),
      });
    } catch (error) {
      // A governed fetch may detect the block before returning a Response.
      if (!(error instanceof BlockedError)) throw error;
      this.status = error.status;
      this.blocked(error.message, error.retryAfterMs);
    }
    this.status = response.status;
    const body = await response.text();
    if (wall(response, body))
      this.blocked(
        `${this.platform} denied the public request (HTTP ${response.status}).`,
        retryDelay(response.headers.get("retry-after")),
      );
    if (response.status === 404) throw new NotFoundError(this.platform, "Library entry not found.");
    if (!response.ok) throw new Error(`${this.platform} returned HTTP ${response.status}`);
    return body;
  }

  ad(fields: AdFields, raw: unknown): Ad {
    const now = new Date().toISOString();
    const result = AdSchema.safeParse({
      ...fields,
      platform: this.platform,
      firstSeenAt: now,
      lastSeenAt: now,
      source: { provider: "local", schemaVersion: 1, fetchedAt: now },
      ...(this.includeRaw ? { raw } : {}),
    });
    if (!result.success) this.drift("ad");
    return result.data;
  }

  async *paginate(
    query: SearchQuery,
    load: (cursor: string | undefined, remaining: number) => Promise<Page>,
    maxPages = HARD_LOCAL_LIMIT_PER_PLATFORM,
  ) {
    const limit = Math.min(query.limit, HARD_LOCAL_LIMIT_PER_PLATFORM);
    const seen = new Set<string>();
    const cursors = new Set<string>();
    // A local page limit leaves the last cursor available without triggering paid fallback.
    while (this.count < limit && this.pages < maxPages) {
      if (this.cursor) cursors.add(this.cursor);
      const page = await load(this.cursor, limit - this.count);
      this.pages++;
      for (const ad of page.ads) {
        this.ctx.signal?.throwIfAborted();
        if (seen.has(ad.id)) continue;
        if (query.active !== "all" && ad.status !== "unknown" && ad.status !== query.active)
          continue;
        if (
          query.media?.length &&
          !ad.creatives.some((c) =>
            query.media?.some((m) => m === c.type || c.media.some((asset) => asset.kind === m)),
          )
        )
          continue;
        seen.add(ad.id);
        this.count++;
        yield ad;
        if (this.count >= limit) break;
      }
      if (page.cursor && cursors.has(page.cursor)) this.drift("repeated cursor");
      this.cursor = page.cursor;
      this.ctx.onCursor?.(this.platform, this.cursor, this.count);
      if (!this.cursor || this.count >= limit) return;
    }
  }
}

export function createLocalProvider(): Provider {
  return {
    id: "local",
    supports(platform) {
      return { ...(platform === "tiktok" ? tiktok : libraries[platform]).support };
    },
    async *searchAds(query, ctx) {
      if (query.platform === "tiktok") tiktok.unavailable();
      yield* libraries[query.platform].search(
        query,
        new LocalClient(query.platform, ctx, query.includeRaw, query.cursor),
      );
    },
    async getAd(ref, ctx) {
      if (ref.platform === "tiktok") tiktok.unavailable();
      return libraries[ref.platform].get(ref, new LocalClient(ref.platform, ctx, ref.includeRaw));
    },
    async *findAdvertisers(name, platform, ctx) {
      if (platform === "tiktok") tiktok.unavailable();
      yield* await libraries[platform].advertisers(name, new LocalClient(platform, ctx));
    },
    async doctor(platform, ctx) {
      if (platform === "tiktok") return tiktok.doctor();
      const start = Date.now();
      const client = new LocalClient(platform, { ...ctx, onCursor: undefined });
      let reachable = false;
      let detail: string;
      try {
        // Check the actual public data endpoint. A landing page may work while the API is blocked.
        const query = SearchQuerySchema.parse({ platform, query: "nike", limit: 1 });
        const result = await libraries[platform].search(query, client).next();
        reachable = true;
        detail = result.done
          ? "Public search returned no matches."
          : "Public search returned a valid ad.";
      } catch (error) {
        ctx.signal?.throwIfAborted();
        detail = error instanceof Error ? error.message : "Public search failed.";
      }
      return { platform, reachable, detail, status: client.status, latencyMs: Date.now() - start };
    },
  };
}

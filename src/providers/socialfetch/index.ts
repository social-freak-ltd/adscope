import { pickAdvertiser } from "../../core/advertisers.js";
import { sleep } from "../../core/governor.js";
import { createHttpFetch } from "../../core/http.js";
import {
  AdscopeError,
  AuthError,
  type DoctorCheckResult,
  NotFoundError,
  type Provider,
  type RunCtx,
} from "../../core/provider.js";
import type { Ad, Advertiser, Platform } from "../../schema/ad.js";
import type { AdRef, MediaFilter, SearchQuery } from "../../schema/query.js";
import {
  type GoogleAdvertiser,
  type MetaCompany,
  fromGoogleAd,
  fromGoogleAdvertiser,
  fromLinkedInAd,
  fromMetaAd,
  fromMetaCompany,
  fromTikTokAd,
  linkedInAdvertiser,
} from "./map.js";

export const API_ORIGIN = "https://api.socialfetch.dev";
const RETRY_DELAY_MS = 1500;
/** Libraries without an "active" filter are filtered here, so a narrow search can't read on. */
const MAX_SCANNED_PER_WANTED_AD = 4;
const MAX_EMPTY_PAGES = 3;

/** From the public API reference: the countries TikTok's library covers. */
const TIKTOK_COUNTRIES = new Set(
  "AT BE BG BR CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK TR".split(
    " ",
  ),
);
/** The first day LinkedIn's library covers. Its date filter needs both ends. */
const LINKEDIN_FIRST_DAY = "2023-06-01";

type Params = Record<string, string | undefined>;
type Json = Record<string, unknown>;

interface Page {
  ads: unknown[];
  next?: string;
}

/** Reads the same four libraries through the public Social Fetch API, which costs credits. */
export function createSocialFetchProvider(
  options: { origin?: string; retryDelayMs?: number } = {},
): Provider {
  const api = (path: string, params: Params, ctx: RunCtx, platform?: Platform) =>
    callApi(options, path, params, ctx, platform);

  async function* searchAds(query: SearchQuery, ctx: RunCtx): AsyncGenerator<Ad> {
    const readPage = await planSearch(query, ctx, api);
    if (!readPage) return;
    const toAd = mapper(query.platform, {
      fetchedAt: new Date().toISOString(),
      includeRaw: query.includeRaw,
      requestedStatus: query.active,
    });

    let cursor = query.cursor;
    let sent = 0;
    let scanned = 0;
    let emptyPages = 0;
    while (true) {
      const page = await readPage(cursor);
      const ads = page.ads.map(toAd).filter((ad) => matches(ad, query));
      scanned += page.ads.length;
      emptyPages = ads.length === 0 ? emptyPages + 1 : 0;
      for (const ad of ads) {
        yield ad;
        sent++;
        if (sent >= query.limit) return;
      }
      ctx.onCursor?.(query.platform, page.next, sent);
      if (!page.next || page.next === cursor) return;
      if (emptyPages >= MAX_EMPTY_PAGES) return;
      if (scanned >= query.limit * MAX_SCANNED_PER_WANTED_AD) return;
      cursor = page.next;
    }
  }

  async function getAd(ref: AdRef, ctx: RunCtx): Promise<Ad> {
    const path = AD_PATHS[ref.platform];
    const url = ref.platform === "google" ? googleAdUrl(ref) : ref.url;
    const params = url ? { url } : { adId: ref.id };
    const data = await api(path, params, ctx, ref.platform);
    if (data.lookupStatus === "not_found" || !data.ad) {
      throw new NotFoundError(ref.platform, `No ad ${ref.id} in this library.`);
    }
    return mapper(ref.platform, {
      fetchedAt: new Date().toISOString(),
      includeRaw: ref.includeRaw,
    })(data.ad);
  }

  async function* findAdvertisers(
    name: string,
    platform: Platform,
    ctx: RunCtx,
  ): AsyncGenerator<Advertiser> {
    switch (platform) {
      case "meta": {
        const path = "/v1/facebook/ad-library/companies/search";
        const data = await api(path, { query: name }, ctx, platform);
        yield* list<MetaCompany>(data.companies).map(fromMetaCompany);
        return;
      }
      case "google": {
        const path = "/v1/google/ad-library/advertisers/search";
        const data = await api(path, { query: name }, ctx, platform);
        yield* list<GoogleAdvertiser>(data.advertisers).map(fromGoogleAdvertiser);
        return;
      }
      case "linkedin": {
        // There is no company search for this library, so the names come from a page of ads.
        const path = "/v1/linkedin/ad-library/ads/search";
        const data = await api(path, { company: name }, ctx, platform);
        const seen = new Set<string>();
        for (const item of list(data.ads)) {
          const advertiser = linkedInAdvertiser(item);
          if (seen.has(advertiser.id)) continue;
          seen.add(advertiser.id);
          yield { ...advertiser, platform };
        }
        return;
      }
      case "tiktok": {
        const path = "/v1/tiktok/ad-library/ads/search";
        const params = { advertiserName: name, country: "ALL", status: "all" };
        const data = await api(path, params, ctx, platform);
        for (const match of list<{ name?: string; businessId?: string }>(data.advertiserMatches)) {
          if (match.name && match.businessId) {
            yield { id: match.businessId, name: match.name, platform };
          }
        }
      }
    }
  }

  return {
    id: "socialfetch",
    supports: () => ({
      level: "yes",
      reason: "Read through the Social Fetch API. Needs an API key and uses credits.",
    }),
    searchAds,
    getAd,
    findAdvertisers,
    async doctor(platform, ctx): Promise<DoctorCheckResult> {
      const startedAt = Date.now();
      const done = (reachable: boolean, detail: string) => ({
        platform,
        reachable,
        latencyMs: Date.now() - startedAt,
        detail,
      });
      try {
        // The balance endpoint is free, so a health check never costs a credit.
        const data = await api("/v1/balance", {}, ctx);
        return done(true, `Social Fetch API reachable, ${data.balance} credits left`);
      } catch (error) {
        return done(false, error instanceof Error ? error.message : String(error));
      }
    },
  };
}

type Api = (path: string, params: Params, ctx: RunCtx, platform?: Platform) => Promise<Json>;
type ReadPage = (cursor: string | undefined) => Promise<Page>;

/** Chooses the endpoint and filters for a search. Undefined when no advertiser matches. */
async function planSearch(
  query: SearchQuery,
  ctx: RunCtx,
  api: Api,
): Promise<ReadPage | undefined> {
  const { platform, advertiserId, since: startDate, until: endDate } = query;
  const anyCountry = query.country === "ALL";
  const country = anyCountry ? undefined : query.country;
  // The API takes one media type. With several, the ads are filtered after they arrive.
  const media = query.media?.length === 1 ? query.media[0] : undefined;
  const pages =
    (path: string, params: Params): ReadPage =>
    async (cursor) => {
      const data = await api(path, { ...params, cursor }, ctx, platform);
      const page = (data.page ?? {}) as { hasMore?: boolean; nextCursor?: string | null };
      return {
        ads: list(data.ads),
        next: page.hasMore && page.nextCursor ? page.nextCursor : undefined,
      };
    };

  switch (platform) {
    case "meta": {
      const mediaType: Partial<Record<MediaFilter, string>> = { text: "none" };
      const filters = {
        country: query.country,
        status: query.active,
        mediaType: media && (mediaType[media] ?? media),
        startDate,
        endDate,
      };
      return advertiserId
        ? pages("/v1/facebook/ad-library/companies/ads", { pageId: advertiserId, ...filters })
        : pages("/v1/facebook/ad-library/ads/search", { query: query.query, ...filters });
    }

    case "google": {
      const path = "/v1/google/ad-library/companies/ads";
      const filters = { region: country, format: media, startDate, endDate };
      if (advertiserId) return pages(path, { advertiserId, ...filters });
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(query.query)) {
        return pages(path, { domain: query.query, ...filters });
      }
      // Google lists ads by advertiser, not by keyword, so the name is looked up first.
      const data = await api(
        "/v1/google/ad-library/advertisers/search",
        { query: query.query, region: country },
        ctx,
        platform,
      );
      const found = list<GoogleAdvertiser>(data.advertisers).map(fromGoogleAdvertiser);
      const best = pickAdvertiser(query.query, found);
      return best && pages(path, { advertiserId: best.id, ...filters });
    }

    case "linkedin": {
      const dated = startDate !== undefined || endDate !== undefined;
      const isCompanyId = advertiserId !== undefined && /^\d+$/.test(advertiserId);
      return pages("/v1/linkedin/ad-library/ads/search", {
        companyId: isCompanyId ? advertiserId : undefined,
        company: advertiserId && !isCompanyId ? query.query : undefined,
        keyword: advertiserId ? undefined : query.query,
        countries: country,
        startDate: dated ? (startDate ?? LINKEDIN_FIRST_DAY) : undefined,
        endDate: dated ? (endDate ?? today()) : undefined,
      });
    }

    case "tiktok": {
      if (country && !TIKTOK_COUNTRIES.has(country)) {
        throw new AdscopeError(
          "UNSUPPORTED_COUNTRY",
          `TikTok's Ad Library doesn't cover ${country}. Use -c ALL, or a European country such as -c GB.`,
          platform,
        );
      }
      const dated = startDate !== undefined || endDate !== undefined;
      const last = endDate ?? today();
      return pages("/v1/tiktok/ad-library/ads/search", {
        query: advertiserId ? undefined : query.query,
        advertiserName: advertiserId ? query.query : undefined,
        advertiserBusinessId: advertiserId,
        country: query.country,
        status: query.active,
        format: media,
        startDate: dated ? (startDate ?? yearBefore(last)) : undefined,
        endDate: dated ? last : undefined,
      });
    }
  }
}

interface MapOptions {
  fetchedAt: string;
  includeRaw: boolean;
  requestedStatus?: SearchQuery["active"];
}

function mapper(platform: Platform, options: MapOptions): (input: unknown) => Ad {
  const map = {
    meta: fromMetaAd,
    google: fromGoogleAd,
    linkedin: fromLinkedInAd,
    tiktok: fromTikTokAd,
  }[platform] as (input: unknown, options: MapOptions) => Ad;
  return (input) => {
    try {
      return map(input, options);
    } catch {
      throw new AdscopeError("CLOUD_BAD_RESPONSE", "The API sent an ad without an id.", platform);
    }
  };
}

/** Applies the filters the API can't. An unknown status or type is kept, not guessed at. */
function matches(ad: Ad, query: SearchQuery): boolean {
  if (query.active !== "all" && ad.status !== "unknown" && ad.status !== query.active) return false;
  if (!query.media || query.media.length < 2 || ad.creatives.length === 0) return true;
  const wanted = new Set<string>(query.media);
  return ad.creatives.some(
    (creative) =>
      creative.type === "unknown" ||
      wanted.has(creative.type) ||
      creative.media.some((item) => wanted.has(item.kind)),
  );
}

async function callApi(
  options: { origin?: string; retryDelayMs?: number },
  path: string,
  params: Params,
  ctx: RunCtx,
  platform: Platform | undefined,
): Promise<Json> {
  if (!ctx.apiKey) {
    throw new AuthError("This needs a Social Fetch API key. Set SOCIALFETCH_API_KEY.");
  }
  const url = new URL(path, options.origin ?? API_ORIGIN);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") url.searchParams.set(name, value);
  }
  const send = ctx.fetchImpl ?? createHttpFetch({ proxyUrl: ctx.proxyUrl });
  const request = () =>
    send(url.href, {
      headers: { "x-api-key": ctx.apiKey ?? "", accept: "application/json" },
      // The key must not follow a redirect to another host.
      redirect: "error",
      signal: ctx.signal,
    });

  let response = await request();
  if (response.status === 503 || response.status === 429) {
    // The API documents these as safe to retry. Once is enough for a command line.
    await sleep(options.retryDelayMs ?? RETRY_DELAY_MS, ctx.signal);
    response = await request();
  }

  const body = (await response.json().catch(() => undefined)) as
    | { data?: Json; meta?: { creditsCharged?: number }; error?: Json }
    | undefined;
  if (!response.ok) throw apiError(response.status, body?.error, platform);
  if (!body?.data) {
    throw new AdscopeError("CLOUD_BAD_RESPONSE", "The API sent an unreadable answer.", platform);
  }
  const credits = body.meta?.creditsCharged;
  if (typeof credits === "number" && credits > 0) ctx.onCredits?.(credits);
  return body.data;
}

function apiError(status: number, error: Json | undefined, platform?: Platform): AdscopeError {
  const detail = typeof error?.message === "string" ? error.message : `HTTP ${status}`;
  const id = typeof error?.requestId === "string" ? ` (request ${error.requestId})` : "";
  switch (status) {
    case 400:
      return new AdscopeError("BAD_REQUEST", `${detail}${id}`, platform);
    case 401:
      return new AuthError(`Social Fetch didn't accept the API key: ${detail}`);
    case 402:
      return new AdscopeError("INSUFFICIENT_CREDITS", `${detail}${id}`, platform);
    default:
      return new AdscopeError("CLOUD_UNAVAILABLE", `Social Fetch: ${detail}${id}`, platform);
  }
}

const AD_PATHS: Record<Platform, string> = {
  meta: "/v1/facebook/ad-library/ads",
  google: "/v1/google/ad-library/ads",
  linkedin: "/v1/linkedin/ad-library/ads",
  tiktok: "/v1/tiktok/ad-library/ads",
};

function googleAdUrl(ref: AdRef): string {
  if (ref.url) return ref.url;
  if (!ref.advertiserId) {
    throw new AdscopeError(
      "URL_NEEDED",
      "Google ads are found by link. Paste the ad's adstransparency.google.com address.",
      "google",
    );
  }
  return `https://adstransparency.google.com/advertiser/${ref.advertiserId}/creative/${ref.id}`;
}

function list<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? value : [];
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function yearBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  return date.toISOString().slice(0, 10);
}

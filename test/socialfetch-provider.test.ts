import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { buildQuery } from "../src/core/query.js";
import { createSocialFetchProvider } from "../src/providers/socialfetch/index.js";
import { parseRange, statusFromLastShown } from "../src/providers/socialfetch/map.js";
import { AdSchema, type Platform } from "../src/schema/ad.js";
import { collect, fakeApi } from "./helpers.js";

const fixture = async (name: string) =>
  JSON.parse(
    await readFile(new URL(`./fixtures/socialfetch/${name}.json`, import.meta.url), "utf8"),
  );
const provider = createSocialFetchProvider({ retryDelayMs: 0 });
const page = (ads: unknown[], nextCursor: string | null = null) => ({
  data: { ads, page: { nextCursor, hasMore: nextCursor !== null } },
  meta: { requestId: "req_1", creditsCharged: 3, version: "v1" },
});

describe("mapping to Ad v1", () => {
  const search = async (platform: Platform, extra = {}) => {
    const body = await fixture(platform);
    const { fetchImpl } = fakeApi(() => body);
    const query = buildQuery(
      { query: "brand", advertiserId: "1", active: "all", ...extra },
      platform,
    );
    const ads = await collect(provider.searchAds(query, { apiKey: "sfk_test", fetchImpl }));
    for (const ad of ads) expect(AdSchema.parse(ad)).toEqual(ad);
    return ads;
  };

  it("maps Meta, with EU reach, targeting and spend", async () => {
    const [ad, carousel] = await search("meta");
    expect(ad).toMatchObject({
      id: "1001",
      status: "active",
      advertiser: { id: "2001", name: "Example Shoes" },
      creatives: [
        {
          type: "video",
          headline: "Run further",
          cta: "Shop now",
          media: [{ kind: "video", url: "https://cdn.example/hd.mp4" }],
        },
      ],
      targeting: {
        countries: ["France", "Spain"],
        ageMin: 18,
        ageMax: 65,
        genders: ["women"],
        platforms: ["facebook", "instagram"],
      },
      reach: { lower: 12000, upper: 12000, region: "EU" },
      spend: { lower: 100, upper: 499, currency: "EUR" },
      source: { provider: "socialfetch", schemaVersion: 1 },
    });
    expect(ad).not.toHaveProperty("endedAt");
    expect(ad).not.toHaveProperty("raw");
    expect(carousel?.status).toBe("inactive");
    expect(carousel?.endedAt).toBe("2026-11-30T00:00:00.000Z");
    expect(carousel?.creatives).toMatchObject([{ type: "carousel", headline: "Card one" }]);
    expect(carousel?.creatives[0]?.media).toHaveLength(2);
    expect(carousel).not.toHaveProperty("spend");
    expect(carousel).not.toHaveProperty("reach");
  });

  it("maps Google, and doesn't pass impressions off as reach", async () => {
    const [ad] = await search("google");
    expect(ad).toMatchObject({
      id: "CR1001",
      platform: "google",
      advertiser: { id: "AR2001", name: "Example Shoes Inc." },
      status: "inactive",
      endedAt: "2026-05-04T17:59:12.000Z",
      creatives: [{ type: "image", landingUrl: "https://shoes.example/run" }],
      targeting: { countries: ["CA"] },
    });
    expect(ad).not.toHaveProperty("reach");
  });

  it("maps LinkedIn", async () => {
    const [ad] = await search("linkedin");
    expect(ad).toMatchObject({
      id: "3001",
      advertiser: { id: "3185", name: "Example Software" },
      creatives: [{ type: "image", headline: "Read the guide" }],
      targeting: { countries: ["Portugal", "Spain"] },
    });
  });

  it("maps TikTok, with reach as a range", async () => {
    const [ad] = await search("tiktok");
    expect(ad).toMatchObject({
      id: "4001",
      advertiser: { id: "Example Drinks", name: "Example Drinks" },
      creatives: [
        {
          type: "video",
          media: [{ url: "https://cdn.example/720.mp4", width: 720, height: 1280 }],
        },
      ],
      reach: { lower: 1000, upper: 10000 },
    });
  });

  it("keeps the raw record only when asked", async () => {
    const [ad] = await search("linkedin", { includeRaw: true });
    expect(ad?.raw).toMatchObject({ impressions: { total: "5k-10k" } });
  });
});

describe("requests", () => {
  const ask = async (platform: Platform, input: Partial<Parameters<typeof buildQuery>[0]> = {}) => {
    const api = fakeApi(() => page([]));
    const query = buildQuery({ query: "nike", ...input }, platform);
    const ctx = { apiKey: "sfk_test", fetchImpl: api.fetchImpl };
    await collect(provider.searchAds(query, ctx));
    const [call] = api.calls;
    return { path: call?.url.pathname, params: Object.fromEntries(call?.url.searchParams ?? []) };
  };

  it("calls the public API with the key in x-api-key", async () => {
    const { calls, fetchImpl } = fakeApi(() => page([]));
    const query = buildQuery({ query: "nike" }, "meta");
    await collect(provider.searchAds(query, { apiKey: "sfk_test", fetchImpl }));
    expect(calls[0]?.url.origin).toBe("https://api.socialfetch.dev");
    expect(calls[0]?.headers.get("x-api-key")).toBe("sfk_test");
    expect(calls[0]?.url.href).not.toContain("sfk_test");
  });

  it("builds Meta searches", async () => {
    expect(await ask("meta", { media: ["text"], since: "2026-11-01" })).toEqual({
      path: "/v1/facebook/ad-library/ads/search",
      params: {
        query: "nike",
        country: "US",
        status: "active",
        mediaType: "none",
        startDate: "2026-11-01",
      },
    });
    expect(await ask("meta", { advertiserId: "15087023444" })).toEqual({
      path: "/v1/facebook/ad-library/companies/ads",
      params: { pageId: "15087023444", country: "US", status: "active" },
    });
  });

  it("builds LinkedIn searches, with both ends of a date range", async () => {
    const { path, params } = await ask("linkedin", { since: "2026-11-01" });
    expect(path).toBe("/v1/linkedin/ad-library/ads/search");
    expect(params).toMatchObject({ keyword: "nike", countries: "US", startDate: "2026-11-01" });
    expect(params.endDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await ask("linkedin", { advertiserId: "2029" })).params).toMatchObject({
      companyId: "2029",
    });
  });

  it("builds TikTok searches, and explains countries it doesn't cover", async () => {
    expect(await ask("tiktok")).toEqual({
      path: "/v1/tiktok/ad-library/ads/search",
      params: { query: "nike", country: "ALL", status: "active" },
    });
    await expect(ask("tiktok", { country: "US" })).rejects.toThrow(/doesn't cover US/);
  });

  it("looks a Google name up first, then lists the best match", async () => {
    const { calls, fetchImpl } = fakeApi([
      {
        data: {
          advertisers: [
            { name: "Nikean Ltd", advertiserId: "AR1", adsEstimate: 9000 },
            { name: "Nike, Inc.", advertiserId: "AR2", adsEstimate: 500 },
            { name: "Nike Inc", advertiserId: "AR3", adsEstimate: 20 },
          ],
        },
        meta: { creditsCharged: 3 },
      },
      page([]),
    ]);
    const query = buildQuery({ query: "nike inc" }, "google");
    await collect(provider.searchAds(query, { apiKey: "k", fetchImpl }));
    expect(calls.map((call) => call.url.pathname)).toEqual([
      "/v1/google/ad-library/advertisers/search",
      "/v1/google/ad-library/companies/ads",
    ]);
    expect(calls[1]?.url.searchParams.get("advertiserId")).toBe("AR2");
  });

  it("finds advertisers in each library", async () => {
    const answers: Record<string, unknown> = {
      "/v1/facebook/ad-library/companies/search": {
        companies: [
          { pageId: "1", name: "Nike", verification: "BLUE_VERIFIED", pageAlias: "nike" },
        ],
      },
      "/v1/google/ad-library/advertisers/search": {
        advertisers: [{ advertiserId: "AR1", name: "Nike", region: "US", adsEstimate: null }],
      },
      "/v1/linkedin/ad-library/ads/search": {
        ads: [1, 2].map(() => ({
          id: "1",
          advertiser: { name: "Nike", pageUrl: "https://www.linkedin.com/company/2029" },
        })),
      },
      "/v1/tiktok/ad-library/ads/search": {
        advertiserMatches: [{ name: "Nike", businessId: "7" }],
      },
    };
    const { fetchImpl } = fakeApi((url) => ({ data: answers[url.pathname], meta: {} }));
    const find = (platform: Platform) =>
      collect(provider.findAdvertisers("nike", platform, { apiKey: "k", fetchImpl }));
    expect(await find("meta")).toMatchObject([{ id: "1", verified: true }]);
    const [google] = await find("google");
    expect(google).toMatchObject({ id: "AR1", country: "US" });
    expect(google?.adCount).toBeUndefined();
    expect(await find("linkedin")).toMatchObject([{ id: "2029", name: "Nike" }]);
    expect(await find("tiktok")).toMatchObject([{ id: "7", name: "Nike" }]);
  });

  it("gets one ad, by link or id, and says when there isn't one", async () => {
    const { calls, fetchImpl } = fakeApi(() => ({
      data: { lookupStatus: "found", ad: { id: "3001" } },
      meta: { creditsCharged: 3 },
    }));
    const ctx = { apiKey: "k", fetchImpl };
    const ad = await provider.getAd({ id: "3001", platform: "linkedin", includeRaw: false }, ctx);
    expect(AdSchema.parse(ad).id).toBe("3001");
    expect(calls[0]?.url.search).toBe("?adId=3001");

    const missing = fakeApi(() => ({ data: { lookupStatus: "not_found", ad: null }, meta: {} }));
    await expect(
      provider.getAd(
        { id: "1", platform: "meta", includeRaw: false },
        { apiKey: "k", fetchImpl: missing.fetchImpl },
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      provider.getAd({ id: "CR1", platform: "google", includeRaw: false }, ctx),
    ).rejects.toMatchObject({ code: "URL_NEEDED" });
  });
});

describe("pages and credits", () => {
  const meta = (id: string) => ({ id, page: { id: "1", name: "Nike" }, isActive: true });

  it("follows cursors, reports each one and adds up the credits", async () => {
    const { calls, fetchImpl } = fakeApi([page([meta("1")], "c1"), page([meta("2")])]);
    const credits: number[] = [];
    const cursors: (string | undefined)[] = [];
    const ads = await collect(
      provider.searchAds(buildQuery({ query: "nike" }, "meta"), {
        apiKey: "k",
        fetchImpl,
        onCredits: (count) => credits.push(count),
        onCursor: (_platform, cursor) => cursors.push(cursor),
      }),
    );
    expect(ads.map((ad) => ad.id)).toEqual(["1", "2"]);
    expect(calls[1]?.url.searchParams.get("cursor")).toBe("c1");
    expect(credits).toEqual([3, 3]);
    expect(cursors).toEqual(["c1", undefined]);
  });

  it("doesn't pay for a page it doesn't need", async () => {
    const { calls, fetchImpl } = fakeApi(() => page([meta("1"), meta("2"), meta("3")], "next"));
    const query = buildQuery({ query: "nike", limit: 2 }, "meta");
    expect(await collect(provider.searchAds(query, { apiKey: "k", fetchImpl }))).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });

  it("stops paying when a filter matches nothing", async () => {
    const old = { id: "1", duration: { endedAt: "2024-01-01T00:00:00.000Z" } };
    const { calls, fetchImpl } = fakeApi((_url, call) => page([old], `c${call}`));
    const query = buildQuery({ query: "nike" }, "linkedin");
    expect(await collect(provider.searchAds(query, { apiKey: "k", fetchImpl }))).toEqual([]);
    expect(calls).toHaveLength(3);
  });
});

describe("errors", () => {
  const fail = (status: number, code: string) => {
    const error = { code, message: `${code} happened`, requestId: "req_9" };
    const api = fakeApi(
      () => ({ error }),
      () => status,
    );
    const query = buildQuery({ query: "nike" }, "meta");
    return {
      calls: api.calls,
      run: collect(provider.searchAds(query, { apiKey: "k", fetchImpl: api.fetchImpl })),
    };
  };

  it.each([
    [400, "bad_request", "BAD_REQUEST", 1],
    [401, "unauthorized", "AUTH_REQUIRED", 1],
    [402, "insufficient_credits", "INSUFFICIENT_CREDITS", 1],
    [502, "lookup_failed", "CLOUD_UNAVAILABLE", 1],
    [503, "temporarily_unavailable", "CLOUD_UNAVAILABLE", 2],
  ])("turns HTTP %i into a clear error", async (status, code, expected, calls) => {
    const attempt = fail(status, code);
    await expect(attempt.run).rejects.toMatchObject({ code: expected });
    expect(attempt.calls).toHaveLength(calls);
  });

  it("makes no request without a key", async () => {
    const { calls, fetchImpl } = fakeApi(() => page([]));
    const query = buildQuery({ query: "nike" }, "meta");
    await expect(collect(provider.searchAds(query, { fetchImpl }))).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    });
    expect(calls).toHaveLength(0);
  });

  it("checks its health with the free balance endpoint", async () => {
    const { calls, fetchImpl } = fakeApi(() => ({ data: { balance: 42 }, meta: {} }));
    const result = await provider.doctor?.("meta", { apiKey: "k", fetchImpl });
    expect(result).toMatchObject({ reachable: true, detail: expect.stringContaining("42") });
    expect(calls[0]?.url.pathname).toBe("/v1/balance");
  });
});

it.each([
  ["5K-10K", { lower: 5000, upper: 10000 }],
  ["$100 - $499", { lower: 100, upper: 499 }],
  ["1,000-1.5M", { lower: 1000, upper: 1500000 }],
  ["< 1k", { upper: 1000 }],
  ["1M+", { lower: 1000000 }],
  ["unknown", undefined],
  [null, undefined],
])("reads the range %s", (text, range) => {
  expect(parseRange(text)).toEqual(range);
});

it("only calls an ad active or inactive when the date settles it", () => {
  const now = "2026-12-14T00:00:00Z";
  expect(statusFromLastShown("2026-12-13T00:00:00Z", now)).toBe("active");
  expect(statusFromLastShown("2026-12-09T00:00:00Z", now)).toBe("unknown");
  expect(statusFromLastShown("2026-11-01T00:00:00Z", now)).toBe("inactive");
  expect(statusFromLastShown(null, now)).toBe("unknown");
});

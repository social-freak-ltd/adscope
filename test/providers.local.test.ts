import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  BlockedError,
  NeedsCloudError,
  NotFoundError,
  type RunCtx,
  SchemaDriftError,
} from "../src/core/provider.js";
import { createLocalProvider } from "../src/providers/local/index.js";
import { AdSchema, AdvertiserSchema, type Platform } from "../src/schema/ad.js";
import { type SearchQuery, SearchQuerySchema } from "../src/schema/query.js";

// Trimmed public responses from 2026-12-14. IDs, copy, media and tokens are placeholders.
const fixture = (path: string) =>
  readFileSync(new URL(`./fixtures/${path}`, import.meta.url), "utf8");
const meta = fixture("meta/search.json");
const google = fixture("google/search.json");
const suggestions = fixture("google/advertisers.json");
const linkedin = fixture("linkedin/search.html");
const provider = createLocalProvider();
function offline(...answers: (string | Response)[]) {
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    const next = answers.shift();
    if (next === undefined) throw new Error("Unexpected extra request");
    return typeof next === "string" ? new Response(next) : next;
  });
  return { fetchImpl, onCursor: vi.fn(), onCredits: vi.fn() };
}
async function collect<T>(items: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const item of items) result.push(item);
  return result;
}
function search(platform: Platform, ctx: RunCtx, options: Partial<SearchQuery> = {}) {
  return collect(
    provider.searchAds(
      SearchQuerySchema.parse({ platform, query: "Example Studio", ...options }),
      ctx,
    ),
  );
}
const throttled = () => new Response("", { status: 429, headers: { "retry-after": "13" } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
function variables(init?: RequestInit) {
  return JSON.parse(new URLSearchParams(String(init?.body)).get("variables") ?? "{}");
}

describe("Meta logged-out GraphQL", () => {
  it("maps collated results, drops duplicates and checkpoints completed pages", async () => {
    const last = JSON.parse(meta);
    const connection = last.data.ad_library_main.search_results_connection;
    const rows = connection.edges[0].node.collated_results;
    rows.push({ ...rows[0], ad_archive_id: "102" });
    connection.page_info.has_next_page = false;
    const ctx = offline(meta, JSON.stringify(last));
    const ads = await search("meta", ctx, { cursor: "resume", country: "GB" });
    expect(ads.map((a) => a.id)).toEqual(["101", "102"]);
    expect(AdSchema.parse(ads[0])).toMatchObject({
      platform: "meta",
      status: "active",
      advertiser: { id: "501", name: "Example Studio" },
      creatives: [
        {
          type: "image",
          headline: "New colours",
          body: "Explore the collection",
          cta: "Visit",
          media: [{ kind: "image", url: "https://example.com/one.jpg" }],
        },
      ],
      source: { provider: "local", schemaVersion: 1 },
    });
    expect(ads[0]).not.toHaveProperty("raw");
    expect(ads[0]?.endedAt).toBeUndefined();
    expect(ctx.onCursor.mock.calls).toEqual([
      ["meta", "more-meta", 1],
      ["meta", undefined, 2],
    ]);
    const [first, second] = ctx.fetchImpl.mock.calls;
    expect(first?.[0]).toBe("https://www.facebook.com/api/graphql/");
    expect(variables(first?.[1])).toMatchObject({
      cursor: "resume",
      countries: ["GB"],
      queryString: "Example Studio",
    });
    expect(variables(second?.[1]).cursor).toBe("more-meta");
  });
  it("reads deferred detail records without attaching unrelated payloads", async () => {
    const ctx = offline(`for (;;);{"data":{"viewer":{}}}\n${fixture("meta/detail.json")}`);
    const ad = await provider.getAd({ platform: "meta", id: "101", includeRaw: true }, ctx);
    expect(ad.raw).toMatchObject({ ad_archive_id: "101" });
    expect(ad.raw).not.toHaveProperty("viewer");
    expect(variables(ctx.fetchImpl.mock.calls[0]?.[1]).deeplinkAdID).toBe("101");
  });
  it("stops at the first rate limit with the last completed cursor", async () => {
    const ctx = offline(meta, throttled());
    await expect(search("meta", ctx)).rejects.toMatchObject({
      code: "BLOCKED",
      platform: "meta",
      afterCount: 1,
      afterPages: 1,
      status: 429,
      retryAfterMs: 13000,
      resumeCursor: "more-meta",
    });
    expect(ctx.fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("does not treat empty search results as schema drift", async () => {
    const ctx = offline(
      '{"data":{"ad_library_main":{"search_results_connection":{"edges":[],"page_info":{"has_next_page":false}}}}}',
    );
    expect(await search("meta", ctx)).toEqual([]);
    expect(ctx.onCursor).toHaveBeenCalledWith("meta", undefined, 0);
  });
  it.each([
    "<title>Log in to Facebook</title>",
    '{"errors":[{"message":"checkpoint required"}]}',
    '{"data":{"xfb_ad_library_is_captcha_required":true}}',
  ])("reports a soft block for %s", async (body) => {
    await expect(search("meta", offline(body))).rejects.toBeInstanceOf(BlockedError);
  });
  it("rejects an invalid row instead of silently truncating the page", async () => {
    await expect(
      search("meta", offline(meta.replace("ad_archive_id", "changed"))),
    ).rejects.toBeInstanceOf(SchemaDriftError);
  });
  it("limits one local run to 200 unique ads", async () => {
    const page = JSON.parse(meta);
    const rows = page.data.ad_library_main.search_results_connection.edges[0].node.collated_results;
    for (let i = 0; i < 205; i++) rows.push({ ...rows[0], ad_archive_id: String(1000 + i) });
    const ctx = offline(JSON.stringify(page));
    expect(await search("meta", ctx, { limit: 999 })).toHaveLength(200);
    expect(ctx.fetchImpl).toHaveBeenCalledOnce();
  });
});

describe("Google Transparency Center", () => {
  it("resolves advertiser names before searching creatives and paging", async () => {
    const ctx = offline(suggestions, google, "{}");
    const [ad] = await search("google", ctx, { since: "2026-10-01", country: "GB" });
    expect(AdSchema.parse(ad)).toMatchObject({
      id: "CR101",
      status: "unknown",
      platform: "google",
      advertiser: { id: "AR501", name: "Example Studio" },
      creatives: [{ type: "text", media: [{ url: "https://example.com/one.jpg", kind: "image" }] }],
    });
    expect(ctx.fetchImpl.mock.calls[0]?.[0]).toContain("SearchSuggestions");
    expect(ctx.fetchImpl.mock.calls[1]?.[0]).toContain("SearchCreatives");
    expect(JSON.parse(String(ctx.fetchImpl.mock.calls[1]?.[1]?.body))[3]).toMatchObject({
      6: 20261001,
      8: [2826],
      13: { 1: ["AR501"] },
    });
    expect(JSON.parse(String(ctx.fetchImpl.mock.calls[2]?.[1]?.body))[4]).toBe("more-google");
    expect(ctx.onCursor).toHaveBeenCalledWith("google", "more-google", 1);
  });
  it("uses an explicit advertiser without a suggestion request", async () => {
    const ctx = offline(google);
    const [ad] = await search("google", ctx, { advertiserId: "AR501", limit: 1, includeRaw: true });
    expect(ctx.fetchImpl).toHaveBeenCalledOnce();
    expect(ad?.raw).toHaveProperty("2", "CR101");
  });
  it("looks up the creative using both IDs from a library URL", async () => {
    const ctx = offline(fixture("google/detail.json"));
    const ad = await provider.getAd(
      {
        platform: "google",
        id: "CR101",
        url: "https://adstransparency.google.com/advertiser/AR501/creative/CR101",
        includeRaw: false,
      },
      ctx,
    );
    expect(ctx.fetchImpl.mock.calls[0]?.[0]).toContain("LookupService/GetCreativeById");
    expect(ad.advertiser.name).toBe("Example Studio");
    expect(ad.creatives[0]?.media).toHaveLength(1);
    expect(ad.startedAt).toBeUndefined();
  });
  it("stops on a /sorry redirect from the creative RPC", async () => {
    const ctx = offline(suggestions, redirect("https://www.google.com/sorry/index?continue=test"));
    await expect(search("google", ctx)).rejects.toMatchObject({
      code: "BLOCKED",
      platform: "google",
      status: 302,
    });
    expect(ctx.fetchImpl.mock.calls[1]?.[1]?.redirect).toBe("manual");
    expect(ctx.fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("does not issue an unfiltered search on zero suggestions", async () => {
    const ctx = offline("{}");
    expect(await search("google", ctx)).toEqual([]);
    expect(ctx.fetchImpl).toHaveBeenCalledOnce();
  });
});

describe("LinkedIn guest HTML", () => {
  it("decodes entities, excludes logos, and follows the fragment token", async () => {
    const ctx = offline(
      linkedin,
      linkedin
        .replaceAll("/detail/101", "/detail/102")
        .replace('"isLastPage":false', '"isLastPage":true'),
    );
    const ads = await search("linkedin", ctx);
    expect(ads.map((a) => a.id)).toEqual(["101", "102"]);
    expect(AdSchema.parse(ads[0])).toMatchObject({
      advertiser: { name: "Example Studio" },
      creatives: [
        {
          type: "image",
          headline: "Colours & styles",
          body: "New collection & more",
          media: [{ url: "https://example.com/image.jpg" }],
        },
      ],
    });
    const url = new URL(String(ctx.fetchImpl.mock.calls[1]?.[0]));
    expect(url.pathname).toBe("/ad-library/searchPaginationFragment");
    expect(url.searchParams.get("paginationToken")).toBe("more-linkedin");
    expect(ctx.onCursor).toHaveBeenLastCalledWith("linkedin", undefined, 2);
  });
  it("extracts company identity and CTA from detail HTML", async () => {
    const ad = await provider.getAd(
      { platform: "linkedin", id: "101", includeRaw: false },
      offline(fixture("linkedin/detail.html")),
    );
    expect(ad.advertiser).toMatchObject({
      id: "501",
      name: "Example Studio",
      pageUrl: "https://www.linkedin.com/company/501",
    });
    expect(ad.creatives[0]?.cta).toBe("Learn more");
  });
  it("never requests page 17 and records a resumable local pause", async () => {
    const ctx = offline(
      ...Array.from({ length: 16 }, (_, i) =>
        linkedin
          .replace("more-linkedin", `page-${i + 2}`)
          .replaceAll("/detail/101", `/detail/${i + 1}`),
      ),
    );
    expect(await search("linkedin", ctx)).toHaveLength(16);
    expect(ctx.onCursor).toHaveBeenLastCalledWith("linkedin", "page-17", 16);
    expect(ctx.fetchImpl).toHaveBeenCalledTimes(16);
  });
  it("preserves progress when the injected transport reports a block", async () => {
    const ctx = offline();
    ctx.fetchImpl.mockResolvedValueOnce(new Response(linkedin)).mockRejectedValueOnce(
      new BlockedError({
        platform: "linkedin",
        status: 429,
        afterCount: 0,
        message: "Throttled",
        retryAfterMs: 7000,
      }),
    );
    await expect(search("linkedin", ctx)).rejects.toMatchObject({
      code: "BLOCKED",
      afterCount: 1,
      afterPages: 1,
      resumeCursor: "more-linkedin",
      status: 429,
      retryAfterMs: 7000,
    });
  });
  it("rejects repeated tokens instead of looping", async () => {
    const ctx = offline(linkedin, linkedin);
    await expect(search("linkedin", ctx)).rejects.toBeInstanceOf(SchemaDriftError);
    expect(ctx.fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("excludes substring matches for a selected advertiser", async () => {
    const ctx = offline(linkedin.replace('"isLastPage":false', '"isLastPage":true'));
    expect(await search("linkedin", ctx, { advertiserId: "Example" })).toEqual([]);
    expect(String(ctx.fetchImpl.mock.calls[0]?.[0])).toContain("accountOwner=Example");
  });
  it("detects an authwall redirect", async () => {
    await expect(
      search("linkedin", offline(redirect("/authwall?trk=guest"))),
    ).rejects.toBeInstanceOf(BlockedError);
  });
  it("distinguishes a missing ad from a changed page", async () => {
    await expect(
      provider.getAd(
        { platform: "linkedin", id: "101", includeRaw: false },
        offline(new Response(null, { status: 404 })),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe.each(["meta", "google", "linkedin"] as const)("%s local provider", (platform) => {
  it("stops on the first HTTP 429", async () => {
    const ctx = offline(throttled());
    await expect(search(platform, ctx)).rejects.toBeInstanceOf(BlockedError);
    expect(ctx.fetchImpl).toHaveBeenCalledOnce();
  });
  it("distinguishes unfamiliar pages from access blocks", async () => {
    await expect(search(platform, offline("<html>redesigned</html>"))).rejects.toBeInstanceOf(
      SchemaDriftError,
    );
  });
  it("returns public advertisers", async () => {
    const ctx = offline(
      platform === "linkedin" ? linkedin : fixture(`${platform}/advertisers.json`),
    );
    const rows = await collect(provider.findAdvertisers("Example Studio", platform, ctx));
    expect(rows).toHaveLength(1);
    expect(AdvertiserSchema.parse(rows[0])).toMatchObject({ name: "Example Studio", platform });
  });
  it("probes the data endpoint without spending credits or saving checkpoints", async () => {
    const ctx =
      platform === "google"
        ? offline(suggestions, google)
        : offline(platform === "meta" ? meta : linkedin);
    expect(await provider.doctor?.(platform, ctx)).toMatchObject({
      platform,
      reachable: true,
      status: 200,
      latencyMs: expect.any(Number),
    });
    expect(ctx.onCredits).not.toHaveBeenCalled();
    expect(ctx.onCursor).not.toHaveBeenCalled();
    expect(await provider.doctor?.(platform, offline(throttled()))).toMatchObject({
      platform,
      reachable: false,
      status: 429,
    });
  });
  it("honors cancellation before fetching", async () => {
    const ctx = offline();
    await expect(search(platform, { ...ctx, signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(ctx.fetchImpl).not.toHaveBeenCalled();
  });
});

it("TikTok is cloud-only and never touches the network, even with a key", async () => {
  const ctx = { ...offline(), apiKey: "unused" };
  const reason =
    "TikTok Ad Library requires a captcha challenge before returning results (since Nov 2026). adscope does not solve captchas.";
  expect(provider.id).toBe("local");
  expect(provider.supports("tiktok")).toEqual({ level: "cloud-only", reason });
  await expect(search("tiktok", ctx)).rejects.toBeInstanceOf(NeedsCloudError);
  await expect(
    provider.getAd({ platform: "tiktok", id: "1", includeRaw: false }, ctx),
  ).rejects.toBeInstanceOf(NeedsCloudError);
  await expect(collect(provider.findAdvertisers("Example", "tiktok", ctx))).rejects.toBeInstanceOf(
    NeedsCloudError,
  );
  expect(await provider.doctor?.("tiktok", ctx)).toEqual({
    platform: "tiktok",
    reachable: false,
    latencyMs: 0,
    detail: reason,
  });
  expect(ctx.fetchImpl).not.toHaveBeenCalled();
});

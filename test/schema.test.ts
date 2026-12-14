import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { detect, toAdRef } from "../src/core/detect.js";
import { formatAds, resolveFormat, resolveOutPath } from "../src/core/output.js";
import { buildQuery, parseDay } from "../src/core/query.js";
import { VERSION } from "../src/core/version.js";
import { AdSchema } from "../src/schema/ad.js";
import { makeAd } from "./helpers.js";

const now = new Date("2026-12-14T12:00:00Z");

it("keeps the version in step with package.json", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  expect(VERSION).toBe(manifest.version);
});

describe("Ad v1", () => {
  it("leaves missing numbers out", () => {
    const ad = makeAd("1");
    expect(ad.reach).toBeUndefined();
    expect(ad.spend).toBeUndefined();
  });

  it("refuses another schema version", () => {
    const ad = makeAd("1");
    const next = { ...ad, source: { ...ad.source, schemaVersion: 2 } };
    expect(AdSchema.safeParse(next).success).toBe(false);
  });
});

describe("queries", () => {
  it("fills in the defaults", () => {
    expect(buildQuery({ query: " nike " }, "meta", now)).toMatchObject({
      query: "nike",
      country: "US",
      active: "active",
      limit: 50,
    });
  });

  it("uses every country for TikTok, which doesn't cover the US", () => {
    expect(buildQuery({ query: "nike" }, "tiktok").country).toBe("ALL");
    expect(buildQuery({ query: "nike", country: "gb" }, "tiktok").country).toBe("GB");
  });

  it.each([
    ["30d", "2026-11-14"],
    ["4w", "2026-11-16"],
    ["1y", "2025-12-14"],
    ["2026-11-01", "2026-11-01"],
  ])("reads the date %s", (input, day) => {
    expect(parseDay(input, now)).toBe(day);
  });

  it("refuses dates and countries that don't exist", () => {
    for (const bad of ["2026-02-31", "last week", "30"]) expect(() => parseDay(bad)).toThrow();
    expect(() => buildQuery({ query: "x", country: "USA" }, "meta")).toThrow(/country/);
    expect(() =>
      buildQuery({ query: "x", since: "2026-12-01", until: "2026-11-01" }, "meta"),
    ).toThrow(/after/);
  });
});

describe("detect", () => {
  it.each([
    ["https://www.facebook.com/ads/library/?id=902134546059754", "meta", "ad", "902134546059754"],
    ["facebook.com/ads/library/?view_all_page_id=15087023444", "meta", "advertiser", "15087023444"],
    ["https://www.linkedin.com/ad-library/detail/664291126", "linkedin", "ad", "664291126"],
    ["https://www.linkedin.com/company/nike/", "linkedin", "advertiser", "nike"],
    [
      "https://library.tiktok.com/ads/detail/?ad_id=1872975048695249",
      "tiktok",
      "ad",
      "1872975048695249",
    ],
    [
      "https://adstransparency.google.com/advertiser/AR016140?region=US",
      "google",
      "advertiser",
      "AR016140",
    ],
    ["CR08567627846124568577", "google", "ad", "CR08567627846124568577"],
  ])("reads %s", (input, platform, kind, id) => {
    expect(detect(input)).toMatchObject({ platform, kind, id });
  });

  it("keeps the advertiser from a Google ad link", () => {
    const url = "https://adstransparency.google.com/advertiser/AR01614014/creative/CR08567627";
    expect(toAdRef(url)).toMatchObject({ id: "CR08567627", advertiserId: "AR01614014", url });
  });

  it("doesn't trust lookalike hosts or guess from a bare number", () => {
    expect(detect("https://facebook.com.evil.example/ads/library/?id=123456")).toBeUndefined();
    expect(detect("nike")).toBeUndefined();
    expect(() => toAdRef("902134546059754")).toThrow(/which library/);
    expect(toAdRef("902134546059754", "meta")).toMatchObject({ platform: "meta" });
  });
});

describe("output", () => {
  const hostile = makeAd("1", "meta", {
    advertiser: { id: "1", name: 'Nike, "Inc"' },
    creatives: [
      { type: "image", headline: "=HYPERLINK(1)", body: "Line one\nline \u001b[31mtwo", media: [] },
    ],
  });

  it("gives people a table and pipes JSONL, unless told otherwise", () => {
    expect(resolveFormat({ isTty: true })).toBe("table");
    expect(resolveFormat({ isTty: false })).toBe("jsonl");
    expect(resolveFormat({ isTty: true, out: "ads.csv" })).toBe("csv");
    expect(resolveFormat({ isTty: true, out: "ads/" })).toBe("jsonl");
    expect(resolveFormat({ isTty: true, out: "ads.csv", format: "md" })).toBe("md");
  });

  it("names files after the search", async () => {
    const path = await resolveOutPath("no-such-folder/", "search nike", "jsonl", now);
    expect(path.replaceAll("\\", "/")).toBe("no-such-folder/search-nike-2026-12-14.jsonl");
    expect(await resolveOutPath("mine.csv", "search nike", "csv", now)).toBe("mine.csv");
  });

  it("writes one valid ad per JSONL line", () => {
    const lines = formatAds([hostile, makeAd("2")], "jsonl")
      .trimEnd()
      .split("\n");
    expect(lines.map((line) => AdSchema.parse(JSON.parse(line)).id)).toEqual(["1", "2"]);
  });

  it("quotes CSV and disarms formulas", () => {
    const row = formatAds([hostile], "csv").split("\r\n").slice(1).join("\n");
    expect(row).toContain('"Nike, ""Inc"""');
    expect(row).toContain("'=HYPERLINK(1)");
  });

  it("keeps escape codes in ad copy out of the terminal", () => {
    const quiet = makeAd("1", "meta", { advertiser: { id: "1", name: "\u001b[2JNike" } });
    expect(formatAds([quiet], "table")).not.toContain("\u001b");
    expect(formatAds([hostile], "md")).not.toContain("\u001b");
  });

  it("fits the terminal without cutting the link", () => {
    const long = makeAd("1", "meta", {
      creatives: [{ type: "text", headline: "word ".repeat(40), media: [] }],
    });
    const [, row] = formatAds([long], "table", { columns: 100 }).split("\n");
    expect(row?.length).toBeLessThanOrEqual(100);
    expect(row).toContain(long.libraryUrl);
    expect(row).toContain("…");
  });
});

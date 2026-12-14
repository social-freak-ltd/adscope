import { toAdRef } from "./core/detect.js";
import type { QueryInput } from "./core/query.js";
import {
  type RunResult,
  type RunSettings,
  createJobs,
  runFindAdvertisers,
  runGetAd,
  runSearch,
} from "./core/run.js";
import type { Ad, Advertiser, Platform } from "./schema/ad.js";
import { type AdRef, DEFAULT_LOCAL_PLATFORMS } from "./schema/query.js";

export type SearchAdsOptions = QueryInput &
  RunSettings & {
    /** Default: meta, google and linkedin. */
    platforms?: readonly Platform[];
    /** Called for each ad as it arrives. */
    onAd?: (ad: Ad) => void;
  };

/**
 * Searches one or more ad libraries. A library that blocks or fails doesn't throw: its entry in
 * `platforms` holds the error, beside the ads the others returned.
 */
export async function searchAds(options: SearchAdsOptions): Promise<RunResult> {
  const { platforms = DEFAULT_LOCAL_PLATFORMS, onAd, ...settings } = options;
  return runSearch({ jobs: createJobs(options, platforms, options.provider), settings, onAd });
}

/** Reads one ad, from its library link or a reference. Throws if it can't be read. */
export async function getAd(ad: string | AdRef, settings: RunSettings = {}): Promise<Ad> {
  const result = await runGetAd(typeof ad === "string" ? toAdRef(ad) : ad, settings);
  return result.ad;
}

/** Finds advertisers by name. Errors are reported per library, as in `searchAds`. */
export async function findAdvertisers(
  name: string,
  options: RunSettings & { platforms?: readonly Platform[] } = {},
): Promise<{ advertisers: Advertiser[]; platforms: RunResult["platforms"]; creditsUsed: number }> {
  return runFindAdvertisers(name, options.platforms ?? DEFAULT_LOCAL_PLATFORMS, options);
}

export { diffAds } from "./core/diff.js";
export type { AdDiff, ChangedAd, DiffOptions, FieldChange } from "./core/diff.js";
export type { QueryInput } from "./core/query.js";
export type { PlatformOutcome, RunResult, RunSettings } from "./core/run.js";
export { detect, toAdRef } from "./core/detect.js";
export type { Detected } from "./core/detect.js";
export { Governor } from "./core/governor.js";
export { loadLocalProvider } from "./core/load-local.js";
export { createSocialFetchProvider } from "./providers/socialfetch/index.js";
export { createMcpServer } from "./mcp/server.js";
export * from "./core/provider.js";
export * from "./schema/ad.js";
export * from "./schema/query.js";

import type { Platform } from "../schema/ad.js";
import type { AdRef } from "../schema/query.js";
import { AdscopeError } from "./provider.js";

export interface Detected {
  platform: Platform;
  kind: "ad" | "advertiser";
  id: string;
  advertiserId?: string;
  url?: string;
}

/** Reads an ad library link, or a Google id, which names its own library. */
export function detect(input: string): Detected | undefined {
  const value = input.trim();
  if (/^CR\d{6,}$/.test(value)) return { platform: "google", kind: "ad", id: value };
  if (/^AR\d{6,}$/.test(value)) return { platform: "google", kind: "advertiser", id: value };

  const url = parseLink(value);
  if (!url) return undefined;
  const { hostname, pathname, searchParams } = url;
  const found = (platform: Platform, kind: Detected["kind"], id: string): Detected => ({
    platform,
    kind,
    id,
    url: url.href,
  });

  if (onDomain(hostname, "facebook.com") && pathname.startsWith("/ads/library")) {
    const adId = digits(searchParams.get("id"));
    if (adId) return found("meta", "ad", adId);
    const pageId = digits(searchParams.get("view_all_page_id"));
    if (pageId) return found("meta", "advertiser", pageId);
  }

  if (hostname === "adstransparency.google.com") {
    const match = /^\/advertiser\/(AR\d+)(?:\/creative\/(CR\d+))?/.exec(pathname);
    const advertiserId = match?.[1];
    const creativeId = match?.[2];
    if (advertiserId && creativeId) {
      return { ...found("google", "ad", creativeId), advertiserId };
    }
    if (advertiserId) return found("google", "advertiser", advertiserId);
  }

  if (onDomain(hostname, "linkedin.com")) {
    const adId = /^\/ad-library\/detail\/(\d+)/.exec(pathname)?.[1];
    if (adId) return found("linkedin", "ad", adId);
    const companyId = digits(searchParams.get("companyIds"));
    if (pathname.startsWith("/ad-library/search") && companyId) {
      return found("linkedin", "advertiser", companyId);
    }
    const company = /^\/company\/([^/]+)/.exec(pathname)?.[1];
    if (company) return found("linkedin", "advertiser", company);
  }

  if (hostname === "library.tiktok.com") {
    const adId = digits(searchParams.get("ad_id"));
    if (adId) return found("tiktok", "ad", adId);
  }
  if (hostname === "ads.tiktok.com") {
    const adId = /\/topads\/(\d+)/.exec(pathname)?.[1];
    if (adId) return found("tiktok", "ad", adId);
  }
  return undefined;
}

/** Turns a link or an id into an ad reference. A bare number needs the platform named. */
export function toAdRef(input: string, platform?: Platform, includeRaw = false): AdRef {
  const value = input.trim();
  const detected = detect(value);
  if (detected?.kind === "ad") {
    const { id, advertiserId, url } = detected;
    return { id, platform: detected.platform, advertiserId, url, includeRaw };
  }
  if (detected) {
    throw new AdscopeError(
      "NOT_AN_AD",
      "That is an advertiser, not one ad. Use `adscope advertiser` to list its ads.",
    );
  }
  if (!/^\d+$/.test(value)) {
    throw new AdscopeError(
      "UNKNOWN_AD",
      "That isn't an ad adscope recognises. Paste a link from the Meta, Google, LinkedIn or TikTok ad library.",
    );
  }
  if (!platform) {
    throw new AdscopeError(
      "PLATFORM_NEEDED",
      "A number on its own doesn't say which library it's from. Add -p meta, linkedin or tiktok, or paste the ad's link.",
    );
  }
  return { id: value, platform, includeRaw };
}

function onDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

/** Accepts links with or without https://, but not plain text that happens to parse. */
function parseLink(value: string): URL | undefined {
  if (!/^(https?:\/\/|[\w-]+(\.[\w-]+)+\/)/i.test(value)) return undefined;
  try {
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return undefined;
  }
}

function digits(value: string | null): string | undefined {
  return value && /^\d+$/.test(value) ? value : undefined;
}

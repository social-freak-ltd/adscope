import type { Ad, Platform } from "../schema/ad.js";
import { adKey } from "./run.js";

export interface FieldChange {
  field: string;
  before?: string;
  after?: string;
}

export interface ChangedAd {
  ad: Ad;
  changes: FieldChange[];
}

export interface AdDiff {
  new: Ad[];
  stopped: Ad[];
  changed: ChangedAd[];
  unchanged: number;
  /** Missing from the new snapshot of a platform that didn't finish, so nobody knows. */
  unknown: Ad[];
}

export interface DiffOptions {
  /** Platforms the new snapshot doesn't fully cover. A missing ad there hasn't "stopped". */
  incomplete?: readonly Platform[];
}

/** Compares two snapshots by platform and ad id. */
export function diffAds(before: Ad[], after: Ad[], options: DiffOptions = {}): AdDiff {
  const old = new Map(before.map((ad) => [adKey(ad), ad]));
  const current = new Map(after.map((ad) => [adKey(ad), ad]));
  const incomplete = new Set(options.incomplete);
  const diff: AdDiff = { new: [], stopped: [], changed: [], unchanged: 0, unknown: [] };

  for (const [key, ad] of current) {
    const previous = old.get(key);
    if (!previous) {
      diff.new.push(ad);
      continue;
    }
    if (previous.status !== "inactive" && ad.status === "inactive") {
      diff.stopped.push(ad);
      continue;
    }
    const changes = compare(previous, ad);
    if (changes.length > 0) diff.changed.push({ ad, changes });
    else diff.unchanged++;
  }

  for (const [key, ad] of old) {
    if (current.has(key) || ad.status === "inactive") continue;
    (incomplete.has(ad.platform) ? diff.unknown : diff.stopped).push(ad);
  }
  return diff;
}

/**
 * Compares what a viewer would see. Media is compared by type and number, because the libraries
 * sign their media links afresh on every read.
 */
function compare(before: Ad, after: Ad): FieldChange[] {
  const old = visibleFields(before);
  const current = visibleFields(after);
  return Object.keys(current).flatMap((field) =>
    old[field] === current[field]
      ? []
      : [{ field, before: old[field] || undefined, after: current[field] || undefined }],
  );
}

function visibleFields(ad: Ad): Record<string, string> {
  const each = (pick: (creative: Ad["creatives"][number]) => string | undefined) =>
    ad.creatives
      .map((creative) => pick(creative)?.trim() ?? "")
      .filter(Boolean)
      .join(" | ");
  return {
    status: ad.status,
    advertiser: ad.advertiser.name,
    headline: each((creative) => creative.headline),
    body: each((creative) => creative.body),
    cta: each((creative) => creative.cta),
    landingUrl: each((creative) => creative.landingUrl),
    media: each((creative) => `${creative.type} x${creative.media.length}`),
  };
}

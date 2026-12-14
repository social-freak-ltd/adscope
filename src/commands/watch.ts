import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { defineCommand } from "citty";
import { type AdDiff, diffAds } from "../core/diff.js";
import { sleep } from "../core/governor.js";
import {
  formatAds,
  formatDiff,
  readSnapshot,
  resolveFormat,
  slugify,
  writeOutput,
} from "../core/output.js";
import { AdscopeError } from "../core/provider.js";
import type { QueryInput } from "../core/query.js";
import { type RunResult, type RunSettings, adKey, runSearch } from "../core/run.js";
import type { Ad, Platform } from "../schema/ad.js";
import { HARD_LOCAL_LIMIT_PER_PLATFORM } from "../schema/query.js";
import { advertiserJobs } from "./advertiser.js";
import {
  type Args,
  filterArgs,
  globalArgs,
  outputArgs,
  platformArg,
  print,
  readFilters,
  readFormat,
  readPlatforms,
  readSettings,
  reportOutcomes,
  usageError,
  warn,
  withInterrupt,
} from "./shared.js";

const HOUR_MS = 60 * 60 * 1000;
/** The longest wait a timer can hold is about 24 days, so longer ones belong in a scheduler. */
const MAX_INTERVAL_MS = 14 * 24 * HOUR_MS;

export const watchCommand = defineCommand({
  meta: { name: "watch", description: "Save an advertiser's ads and show what changed since" },
  args: {
    advertisers: {
      type: "positional",
      description: "One or more names, library links or ids. Quote names with spaces",
      required: false,
    },
    dir: { type: "string", description: "Where to keep snapshots", default: "./ads" },
    every: { type: "string", description: "Repeat, such as 6h or 1d", valueHint: "time" },
    ...platformArg,
    ...filterArgs,
    format: outputArgs.format,
    ...globalArgs,
  },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const advertisers = args._.map((name) => name.trim()).filter(Boolean);
    if (advertisers.length === 0) {
      throw usageError("Say who to watch, such as `adscope watch nike adidas`.");
    }
    const every = typeof args.every === "string" ? parseInterval(args.every) : undefined;
    const settings = readSettings(args);
    const filters = readFilters(args);
    const format = resolveFormat({
      format: readFormat(args),
      isTty: process.stdout.isTTY === true,
    });

    await withInterrupt(async (signal) => {
      while (true) {
        for (const advertiser of advertisers) {
          const { diff, path, result } = await watchOnce({
            advertiser,
            dir: String(args.dir),
            filters,
            platforms: readPlatforms(args),
            settings: { ...settings, signal },
          });
          if (diff) print(formatDiff(diff, format, `${advertiser}: what changed`));
          else if (path) warn(`First snapshot of ${advertiser}. Run this again later to compare.`);
          reportOutcomes(args, { ...result, total: result.ads.length, savedTo: path });
          if (signal.aborted) return;
        }
        if (every === undefined) return;
        warn(`Next check at ${new Date(Date.now() + every).toLocaleString()}. Ctrl+C to stop.`);
        try {
          await sleep(every, signal);
        } catch {
          // Stopping between checks is the normal way to end a watch.
          return;
        }
      }
    });
  },
});

export interface WatchInput {
  advertiser: string;
  dir: string;
  filters: Omit<QueryInput, "query">;
  platforms?: Platform[];
  settings: RunSettings;
  now?: Date;
}

/** Takes one snapshot and compares it with the last. Writes nothing if every library failed. */
export async function watchOnce(
  input: WatchInput,
): Promise<{ result: RunResult; diff?: AdDiff; path?: string }> {
  const { settings, advertiser } = input;
  const filters = { ...input.filters, limit: input.filters.limit ?? HARD_LOCAL_LIMIT_PER_PLATFORM };
  const jobs = advertiserJobs(advertiser, filters, input.platforms, settings.provider);
  const result = await runSearch({ jobs, settings });
  if (result.platforms.every((outcome) => outcome.status !== "done") && result.ads.length === 0) {
    return { result };
  }

  const folder = join(input.dir, slugify(advertiser));
  const previousPath = await latestSnapshot(folder);
  const previous = previousPath ? await readSnapshot(previousPath) : undefined;
  // A library that stopped early, or hit the limit, hasn't shown everything it has.
  const covered = new Set(
    result.platforms.flatMap(({ platform, status, count }, index) =>
      status === "done" && count < (jobs[index]?.query.limit ?? 0) ? [platform] : [],
    ),
  );
  const incomplete = (["meta", "google", "linkedin", "tiktok"] as const).filter(
    (platform) => !covered.has(platform),
  );
  const snapshot = previous ? carryOver(previous, result.ads, incomplete) : result.ads;

  const stamp = (input.now ?? new Date())
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "-");
  const path = join(folder, `${stamp}.jsonl`);
  await writeOutput(path, formatAds(snapshot, "jsonl"));
  if (!previous) return { result, path };

  const diff = diffAds(previous, result.ads, { incomplete });
  if (diff.new.length + diff.stopped.length + diff.changed.length > 0) {
    const title = `${advertiser}: what changed`;
    await writeOutput(join(folder, `${stamp}.changes.md`), formatDiff(diff, "md", title));
  }
  return { result, diff, path };
}

/**
 * Keeps the day each ad was first seen, and keeps ads a library didn't get round to showing, so
 * they aren't reported as new next time.
 */
function carryOver(previous: Ad[], current: Ad[], incomplete: readonly Platform[]): Ad[] {
  const old = new Map(previous.map((ad) => [adKey(ad), ad]));
  const seen = new Set(current.map(adKey));
  const missing = previous.filter((ad) => !seen.has(adKey(ad)) && incomplete.includes(ad.platform));
  const dated = current.map((ad) => {
    const firstSeenAt = old.get(adKey(ad))?.firstSeenAt;
    return firstSeenAt ? { ...ad, firstSeenAt } : ad;
  });
  return [...dated, ...missing];
}

/** Snapshot names start with the date, so the last one in order is the newest. */
async function latestSnapshot(folder: string): Promise<string | undefined> {
  const names = await readdir(folder).catch(() => [] as string[]);
  const newest = names
    .filter((name) => /^\d{4}-\d{2}-\d{2}T.*\.jsonl$/.test(name))
    .sort()
    .at(-1);
  return newest && join(folder, newest);
}

export function parseInterval(value: string): number {
  const match = /^(\d{1,4})\s*([hdw])$/i.exec(value.trim());
  const unit = { h: HOUR_MS, d: 24 * HOUR_MS, w: 7 * 24 * HOUR_MS }[
    match?.[2]?.toLowerCase() ?? ""
  ];
  const interval = Number(match?.[1]) * (unit ?? Number.NaN);
  if (interval >= HOUR_MS && interval <= MAX_INTERVAL_MS) return interval;
  throw new AdscopeError("USAGE", "--every takes a time from 1h to 2w, such as 6h or 1d.");
}

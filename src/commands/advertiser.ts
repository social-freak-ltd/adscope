import { defineCommand } from "citty";
import type { PlatformJob } from "../core/checkpoint.js";
import { detect } from "../core/detect.js";
import { PLATFORM_NAMES } from "../core/platform-names.js";
import type { QueryInput } from "../core/query.js";
import { createJobs } from "../core/run.js";
import type { Platform, ProviderId } from "../schema/ad.js";
import { DEFAULT_LOCAL_PLATFORMS } from "../schema/query.js";
import {
  type Args,
  executeRun,
  filterArgs,
  globalArgs,
  noteLocalLimit,
  outputArgs,
  platformArg,
  readFilters,
  readPlatforms,
  readSettings,
  readText,
  usageError,
  warn,
} from "./shared.js";

export const advertiserCommand = defineCommand({
  meta: { name: "advertiser", description: "Find one advertiser in each library and list its ads" },
  args: {
    advertiser: { type: "positional", description: "Name, library link or id", required: false },
    ...platformArg,
    ...filterArgs,
    ...outputArgs,
    ...globalArgs,
  },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const text = readText(args, "which advertiser, such as `adscope advertiser nike`");
    const settings = readSettings(args);
    noteLocalLimit(args, settings);
    const jobs = advertiserJobs(text, readFilters(args), readPlatforms(args), settings.provider);
    await executeRun({ args, settings, label: `advertiser ${text}`, jobs });

    // A name can match the wrong company, so say which one each library gave.
    if (args["json-errors"] === true) return;
    for (const { platform, advertiserName, status, query } of jobs) {
      if (!advertiserName) continue;
      if (query.advertiserId) {
        warn(`${PLATFORM_NAMES[platform]}: showing ${query.query} (${query.advertiserId})`);
      } else if (status === "done") {
        warn(`${PLATFORM_NAMES[platform]}: no advertiser called "${advertiserName}"`);
      }
    }
  },
});

/** A link or id names one library. A name is looked up in each of them. */
export function advertiserJobs(
  text: string,
  filters: Omit<QueryInput, "query">,
  platforms: Platform[] | undefined,
  provider?: ProviderId,
): PlatformJob[] {
  const detected = detect(text);
  if (detected) {
    const advertiserId = detected.kind === "advertiser" ? detected.id : detected.advertiserId;
    if (!advertiserId) throw usageError("That link is one ad. Use `adscope ad` to read it.");
    if (platforms && !platforms.includes(detected.platform)) {
      throw usageError(`That advertiser is on ${PLATFORM_NAMES[detected.platform]}.`);
    }
    return createJobs(
      { query: advertiserId, advertiserId, ...filters },
      [detected.platform],
      provider,
    );
  }
  if (/^\d{5,}$/.test(text)) {
    if (platforms?.length !== 1) {
      throw usageError(
        "An id on its own doesn't say which library it's from. Add one -p platform.",
      );
    }
    return createJobs({ query: text, advertiserId: text, ...filters }, platforms, provider);
  }
  return createJobs(
    { query: text, advertiserName: text, ...filters },
    platforms ?? DEFAULT_LOCAL_PLATFORMS,
    provider,
  );
}

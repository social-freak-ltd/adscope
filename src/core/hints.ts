import type { Platform } from "../schema/ad.js";
import { ALL_PLATFORMS } from "../schema/query.js";
import { LIBRARY_NAMES, PLATFORM_NAMES, joinNames } from "./platform-names.js";
import { BlockedError, NeedsCloudError, type SchemaDriftError } from "./provider.js";
import type { PlatformOutcome } from "./run.js";
import { ISSUES_URL } from "./version.js";

export interface HintInput {
  platforms: Pick<PlatformOutcome, "platform" | "status" | "provider" | "error">[];
  /** Ads found so far, and the file they went to, if any. */
  total: number;
  savedTo?: string;
  /** Left out when the run can't be resumed, such as `adscope ad` or the MCP server. */
  runId?: string;
}

type Env = Record<string, string | undefined>;

export function hintsEnabled(flag: boolean | undefined, env: Env = process.env): boolean {
  const silenced = env.ADSCOPE_NO_HINTS;
  return flag !== false && !(silenced && silenced !== "0" && silenced !== "false");
}

export function signupUrl(platform: Platform): string {
  return `https://socialfetch.dev/integrations/adscope?utm_source=adscope&utm_medium=cli&utm_campaign=blocked-${platform}`;
}

/**
 * The only place adscope mentions the cloud. It answers when a library blocked this IP or can't
 * be read locally, and returns nothing for success, for our own bugs and for cloud runs.
 */
export function formatHint(input: HintInput, env: Env = process.env): string | undefined {
  const local = input.platforms.filter((outcome) => outcome.provider === "local");
  const blocked = local.filter((outcome) => outcome.error instanceof BlockedError);
  const cloudOnly = local.filter((outcome) => outcome.error instanceof NeedsCloudError);
  const parts = [
    blocked.length > 0 ? formatBlocked(input, blocked, env) : undefined,
    ...cloudOnly.map((outcome) =>
      formatCloudOnly(outcome.platform, outcome.error as NeedsCloudError),
    ),
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

/** A library changed and adscope broke. That is our bug, so the cloud never comes up here. */
export function formatSchemaDrift(error: SchemaDriftError): string {
  const name = error.platform ? PLATFORM_NAMES[error.platform] : "An ad library";
  return [
    `! ${name} changed its page and adscope can't read it. This is our bug: ${ISSUES_URL}`,
    "  Running `adscope doctor` and pasting the output helps.",
  ].join("\n");
}

/** Prints at most one hint per run. */
export class HintPrinter {
  #shown = false;

  constructor(readonly options: { enabled: boolean; write: (text: string) => void; env?: Env }) {}

  show(input: HintInput): void {
    if (this.#shown || !this.options.enabled) return;
    const hint = formatHint(input, this.options.env);
    if (!hint) return;
    this.#shown = true;
    this.options.write(`${hint}\n`);
  }
}

function formatBlocked(input: HintInput, blocked: HintInput["platforms"], env: Env): string {
  const platforms = blocked.map((outcome) => outcome.platform);
  const errors = blocked.map((outcome) => outcome.error as BlockedError);
  const names = joinNames(platforms.map((platform) => PLATFORM_NAMES[platform]));
  const finished = input.platforms
    .filter((outcome) => outcome.status === "done")
    .map((outcome) => PLATFORM_NAMES[outcome.platform]);
  const [first] = platforms as [Platform];

  const details = errors.map(describeBlock);
  const headline =
    blocked.length === 1
      ? `${LIBRARY_NAMES[first]} stopped answering this IP${details[0] ? ` (${details[0]})` : ""}.`
      : `${joinNames(
          platforms.map((platform, i) =>
            details[i] ? `${LIBRARY_NAMES[platform]} (${details[i]})` : LIBRARY_NAMES[platform],
          ),
        )} stopped answering this IP.`;

  const ads = `${input.total} ${input.total === 1 ? "ad" : "ads"}`;
  const progress = [
    finished.length > 0 ? `${joinNames(finished)} finished.` : undefined,
    input.savedTo
      ? `${ads} saved to ${input.savedTo}`
      : input.total > 0
        ? `${ads} found so far.`
        : undefined,
  ].filter(Boolean);

  const wait = `Wait about ${waitMinutes(errors)}, then:`;
  const again = input.runId ? `adscope resume ${input.runId}` : "run the same command again";
  const cloud = input.runId
    ? `adscope resume ${input.runId} --provider socialfetch`
    : "add --provider socialfetch";
  const cloudLabel = "Or finish it in the cloud:";
  const width = Math.max(wait.length, cloudLabel.length) + 3;
  const indent = " ".repeat(4 + width);

  const lines = [
    `! ${headline}`,
    `  adscope paused ${names} instead of retrying, so your IP isn't flagged further.`,
    ...(progress.length > 0 ? [`  ${progress.join(" ")}`] : []),
    "",
    "  Next steps:",
    `    ${wait.padEnd(width)}${again}`,
    `    ${cloudLabel.padEnd(width)}${cloud}`,
    `${indent}(needs SOCIALFETCH_API_KEY · 100 free credits, no card:`,
    `${indent} ${signupUrl(first)})`,
  ];
  if (isCi(env)) {
    lines.push(
      "",
      "  CI runners use datacenter IPs, which ad libraries often block. Run watch jobs from your own machine, or use `--provider socialfetch` in CI.",
    );
  }
  return lines.join("\n");
}

function formatCloudOnly(platform: Platform, error: NeedsCloudError): string {
  const others = ALL_PLATFORMS.filter((other) => other !== platform && other !== "tiktok");
  const choice = `Use \`--provider socialfetch\`, or leave ${PLATFORM_NAMES[platform]} out with \`-p ${others.join(",")}\`.`;
  if (platform !== "tiktok") return `! ${PLATFORM_NAMES[platform]}: ${error.reason}\n  ${choice}`;
  return [
    "! TikTok's Ad Library asks for a captcha before it answers (since Nov 2026).",
    `  adscope doesn't solve captchas. ${choice}`,
  ].join("\n");
}

function describeBlock(error: BlockedError): string {
  const after = error.afterPages
    ? `after ${error.afterPages} ${error.afterPages === 1 ? "page" : "pages"}`
    : undefined;
  return [error.status ? `HTTP ${error.status}` : undefined, after].filter(Boolean).join(" ");
}

function waitMinutes(errors: BlockedError[]): string {
  const longest = Math.max(...errors.map((error) => error.retryAfterMs ?? 10 * 60_000));
  const minutes = Math.max(1, Math.ceil(longest / 60_000));
  if (minutes < 120) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return `${Math.ceil(minutes / 60)} hours`;
}

function isCi(env: Env): boolean {
  return env.CI === "true" || env.CI === "1";
}

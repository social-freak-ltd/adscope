import type { ArgsDef } from "citty";
import { z } from "zod";
import { type Checkpoint, CheckpointStore, type PlatformJob } from "../core/checkpoint.js";
import { HintPrinter, formatHint, formatSchemaDrift, hintsEnabled } from "../core/hints.js";
import { resolveProxyUrl } from "../core/http.js";
import {
  formatAds,
  resolveFormat,
  resolveOutPath,
  toJsonLine,
  writeOutput,
} from "../core/output.js";
import { PLATFORM_NAMES } from "../core/platform-names.js";
import { AdscopeError, BlockedError, NeedsCloudError, SchemaDriftError } from "../core/provider.js";
import type { QueryInput } from "../core/query.js";
import { type PlatformOutcome, type RunSettings, checkSettings, runSearch } from "../core/run.js";
import type { Ad, Platform, ProviderId } from "../schema/ad.js";
import {
  type ActiveFilter,
  DEFAULT_LOCAL_PLATFORMS,
  HARD_LOCAL_LIMIT_PER_PLATFORM,
  type MediaFilter,
  type OutputFormat,
  OutputFormatSchema,
} from "../schema/query.js";

/** 0 finished, 1 something failed, 2 wrong usage, 3 paused by a block, 130 stopped by Ctrl+C. */
export const EXIT = { ok: 0, failed: 1, usage: 2, paused: 3, interrupted: 130 } as const;

export const globalArgs = {
  provider: {
    type: "string",
    description: "Where to read from: local or socialfetch (uses credits). Default: local",
    valueHint: "local|socialfetch",
  },
  fallback: {
    type: "string",
    description: "Continue in the cloud after a block (uses credits). Off unless you pass it",
    valueHint: "socialfetch",
  },
  "api-key": {
    type: "string",
    description: "Social Fetch API key. Default: SOCIALFETCH_API_KEY",
    valueHint: "key",
  },
  proxy: { type: "string", description: "Proxy address. Default: HTTPS_PROXY", valueHint: "url" },
  hints: { type: "boolean", description: "Don't print next steps after a block", default: true },
  verbose: { type: "boolean", description: "Print every request to stderr" },
  "json-errors": { type: "boolean", description: "Print errors to stderr as JSON lines" },
} satisfies ArgsDef;

export const platformArg = {
  platform: {
    type: "string",
    alias: "p",
    description: "Comma-separated: meta, google, linkedin, tiktok. Default: meta,google,linkedin",
    valueHint: "list",
  },
} satisfies ArgsDef;

export const outputArgs = {
  format: {
    type: "string",
    alias: "f",
    description: "table, json, jsonl, csv or md. Default: table, or jsonl when piped",
    valueHint: "format",
  },
  out: { type: "string", alias: "o", description: "Write to a file or folder", valueHint: "path" },
} satisfies ArgsDef;

export const filterArgs = {
  country: {
    type: "string",
    alias: "c",
    description: "Two-letter country code, or ALL. Default: US",
    valueHint: "code",
  },
  active: { type: "boolean", description: "Only ads running now (default)" },
  inactive: { type: "boolean", description: "Only ads that have stopped" },
  all: { type: "boolean", description: "Running and stopped ads" },
  since: { type: "string", description: "From this date: 30d or 2026-11-01", valueHint: "date" },
  until: { type: "string", description: "Up to this date", valueHint: "date" },
  media: { type: "string", description: "image, video, text", valueHint: "list" },
  limit: {
    type: "string",
    alias: "n",
    description: "Ads per platform. Default: 50. Local runs stop at 200",
    valueHint: "number",
  },
  raw: { type: "boolean", description: "Keep the library's own record in each ad" },
} satisfies ArgsDef;

/** Parsed arguments, read loosely: citty's types don't cover arguments that were left out. */
export type Args = Record<string, unknown> & { _: string[] };

export function usageError(message: string): AdscopeError {
  return new AdscopeError("USAGE", message);
}

function option(args: Args, name: string): string | undefined {
  const value = args[name];
  if (value === undefined) return undefined;
  if (Array.isArray(value)) throw usageError(`--${name} was given more than once.`);
  if (value === "" || typeof value !== "string") throw usageError(`--${name} needs a value.`);
  return value;
}

function choice<T extends string>(args: Args, name: string, allowed: readonly T[]): T | undefined {
  const value = option(args, name);
  if (value === undefined) return undefined;
  const found = allowed.find((candidate) => candidate === value.toLowerCase());
  if (!found) throw usageError(`--${name} takes ${allowed.join(", ")}, not "${value}".`);
  return found;
}

function choices<T extends string>(args: Args, name: string, allowed: readonly T[]) {
  const value = option(args, name);
  if (value === undefined) return undefined;
  const names = value.split(",").map((part) => part.trim().toLowerCase());
  return [...new Set(names.filter(Boolean))].map((part) => {
    const found = allowed.find((candidate) => candidate === part);
    if (!found) throw usageError(`--${name} takes ${allowed.join(", ")}, not "${part}".`);
    return found;
  });
}

const PLATFORMS = ["meta", "google", "linkedin", "tiktok"] as const satisfies Platform[];

export function readPlatforms(args: Args): Platform[] | undefined {
  const platforms = choices(args, "platform", PLATFORMS);
  if (platforms?.length === 0) throw usageError("--platform needs at least one platform.");
  return platforms;
}

export function platformsOrDefault(args: Args): Platform[] {
  return readPlatforms(args) ?? [...DEFAULT_LOCAL_PLATFORMS];
}

export function readFormat(args: Args): OutputFormat | undefined {
  return choice(args, "format", OutputFormatSchema.options);
}

export function readOut(args: Args): string | undefined {
  return option(args, "out");
}

export function readLimit(args: Args): number | undefined {
  const value = option(args, "limit");
  if (value === undefined) return undefined;
  const limit = z.coerce.number().int().min(1).max(1000).safeParse(value);
  if (!limit.success) throw usageError(`--limit takes a number from 1 to 1000, not "${value}".`);
  return limit.data;
}

export function readFilters(args: Args): Omit<QueryInput, "query"> {
  const states = (["active", "inactive", "all"] as const).filter((name) => args[name] === true);
  if (states.length > 1) throw usageError("Choose one of --active, --inactive and --all.");
  return {
    country: option(args, "country"),
    active: states[0] satisfies ActiveFilter | undefined,
    since: option(args, "since"),
    until: option(args, "until"),
    media: choices(args, "media", ["image", "video", "text"] as const satisfies MediaFilter[]),
    limit: readLimit(args),
    includeRaw: args.raw === true,
  };
}

/** A key in the environment is read, but only `--provider` or `--fallback` makes it count. */
export function readSettings(args: Args, env: NodeJS.ProcessEnv = process.env): RunSettings {
  const verbose = args.verbose === true;
  const settings: RunSettings = {
    provider: choice(args, "provider", ["local", "socialfetch"] as const satisfies ProviderId[]),
    fallback: choice(args, "fallback", ["socialfetch"] as const),
    apiKey: option(args, "api-key") ?? (env.SOCIALFETCH_API_KEY || undefined),
    proxyUrl: resolveProxyUrl(option(args, "proxy"), env),
    verbose,
    log: verbose ? (line) => warn(line) : undefined,
  };
  checkSettings(settings);
  return settings;
}

/** The words after the command, such as `search running shoes`. */
export function readText(args: Args, what: string): string {
  const text = args._.join(" ").trim();
  if (!text) throw usageError(`Say ${what}.`);
  return text;
}

/** Ad data goes to stdout. Everything said to a person goes to stderr, so pipes stay clean. */
export function print(text: string): void {
  process.stdout.write(text);
}

export function warn(text: string): void {
  process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
}

/** Runs `task` with a signal that the first Ctrl+C aborts. A second one quits at once. */
export async function withInterrupt<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const stop = () => {
    process.off("SIGINT", stop);
    controller.abort(new AdscopeError("INTERRUPTED", "Stopped."));
  };
  process.on("SIGINT", stop);
  try {
    return await task(controller.signal);
  } finally {
    process.off("SIGINT", stop);
  }
}

export interface ExecuteInput {
  args: Args;
  settings: RunSettings;
  label: string;
  jobs: PlatformJob[];
  /** The saved run that is being resumed. */
  resumed?: Checkpoint;
}

/** Runs a search, prints or writes the ads, and explains anything that didn't finish. */
export async function executeRun(input: ExecuteInput): Promise<void> {
  const { args, label, resumed } = input;
  const store = new CheckpointStore();
  const asked = { format: readFormat(args), out: readOut(args) };
  const out = asked.out ?? resumed?.output.path;
  const format = resolveFormat({
    format: asked.format ?? resumed?.output.format,
    out,
    isTty: process.stdout.isTTY === true,
  });
  const path = out && (await resolveOutPath(out, label, format));
  const output = { format: asked.format ?? resumed?.output.format, path };

  // Saving is a convenience. A read-only folder mustn't stop the search.
  const state =
    resumed ??
    (await store.create({ label, platforms: input.jobs, output }).catch(() => undefined));
  if (state) state.output = output;

  const streams = !path && format === "jsonl";
  const fresh: Ad[] = [];
  const result = await withInterrupt((signal) =>
    runSearch({
      jobs: state?.platforms ?? input.jobs,
      settings: { ...input.settings, signal },
      checkpoint: state && { store, state },
      onAd: (ad) => {
        fresh.push(ad);
        if (streams) print(toJsonLine(ad));
      },
    }),
  );

  // A file gets the whole run. The screen gets what is new, since the rest was already shown.
  if (path) {
    await writeOutput(path, formatAds(result.ads, format, { title: label }));
  } else if (!streams && (fresh.length > 0 || format !== "table")) {
    print(formatAds(fresh, format, { title: label, columns: process.stdout.columns }));
  }

  reportOutcomes(args, {
    platforms: result.platforms,
    total: result.ads.length,
    savedTo: path,
    runId: result.runId,
    creditsUsed: result.creditsUsed,
  });
}

export interface Report {
  platforms: PlatformOutcome[];
  total: number;
  savedTo?: string;
  runId?: string;
  creditsUsed: number;
}

/** Writes what happened to stderr and sets the exit code. */
export function reportOutcomes(args: Args, report: Report): void {
  const unfinished = report.platforms.filter((outcome) => outcome.error);
  const enabled = hintsEnabled(args.hints as boolean | undefined);

  if (args["json-errors"] === true) {
    let hint = enabled ? formatHint(report) : undefined;
    for (const { error, platform } of unfinished) {
      const blocked = error instanceof BlockedError || error instanceof NeedsCloudError;
      warn(toJsonLine({ error: describeError(error, platform), hint: blocked ? hint : undefined }));
      if (blocked) hint = undefined;
    }
    if (report.creditsUsed > 0) warn(toJsonLine({ creditsUsed: report.creditsUsed }));
  } else {
    const printer = new HintPrinter({ enabled, write: warn });
    for (const { error, platform, status, provider } of unfinished) {
      if (error instanceof SchemaDriftError) warn(formatSchemaDrift(error));
      else if (status === "failed") warn(`! ${PLATFORM_NAMES[platform]}: ${error?.message}`);
      else if (!enabled || provider !== "local" || !isBlock(error)) {
        warn(`! ${PLATFORM_NAMES[platform]}: ${plainReason(error)}`);
      }
    }
    const interrupted = unfinished.some(({ error }) => codeOf(error) === "INTERRUPTED");
    const hintSaysSaved =
      enabled && unfinished.some((o) => o.provider === "local" && o.error instanceof BlockedError);
    if (report.savedTo && !hintSaysSaved) warn(`${count(report.total)} saved to ${report.savedTo}`);
    if (report.total === 0 && unfinished.length === 0) warn("No ads found.");
    if (report.runId && (interrupted || !enabled) && unfinished.length > 0) {
      warn(`Carry on with: adscope resume ${report.runId}`);
    }
    printer.show(report);
    if (report.creditsUsed > 0) {
      warn(
        `Used ${report.creditsUsed} Social Fetch ${report.creditsUsed === 1 ? "credit" : "credits"}.`,
      );
    }
  }
  process.exitCode = exitCodeFor(report.platforms);
}

export function exitCodeFor(platforms: PlatformOutcome[]): number {
  if (platforms.some(({ error }) => codeOf(error) === "INTERRUPTED")) return EXIT.interrupted;
  if (platforms.some(({ status }) => status === "failed")) return EXIT.failed;
  return platforms.some(({ status }) => status === "paused") ? EXIT.paused : EXIT.ok;
}

/** Prints an error that ended the command, and sets the exit code. */
export function reportError(error: unknown, args: Pick<Args, string>): void {
  const enabled = hintsEnabled(args.hints as boolean | undefined);
  const platform = error instanceof AdscopeError ? error.platform : undefined;
  const isLocalBlock = platform !== undefined && isBlock(error);
  const hintInput = isLocalBlock && {
    platforms: [
      { platform, status: "paused" as const, provider: "local" as const, error: error as Error },
    ],
    total: 0,
  };

  if (args["json-errors"] === true) {
    const hint = enabled && hintInput ? formatHint(hintInput) : undefined;
    warn(toJsonLine({ error: describeError(error, platform), hint }));
  } else if (error instanceof SchemaDriftError) {
    warn(formatSchemaDrift(error));
  } else if (enabled && hintInput) {
    new HintPrinter({ enabled, write: warn }).show(hintInput);
  } else {
    const name = platform ? `${PLATFORM_NAMES[platform]}: ` : "";
    warn(`! ${name}${isLocalBlock ? plainReason(error) : messageOf(error)}`);
    if (args.verbose === true && error instanceof Error && error.stack) warn(error.stack);
  }
  const code = codeOf(error);
  process.exitCode =
    code === "USAGE" || code === "BAD_INPUT"
      ? EXIT.usage
      : code === "INTERRUPTED"
        ? EXIT.interrupted
        : isLocalBlock
          ? EXIT.paused
          : EXIT.failed;
}

export function noteLocalLimit(args: Args, settings: RunSettings): void {
  const limit = readLimit(args);
  if (settings.provider === "socialfetch" || args["json-errors"] === true) return;
  if (limit !== undefined && limit > HARD_LOCAL_LIMIT_PER_PLATFORM) {
    warn(`Local runs stop at ${HARD_LOCAL_LIMIT_PER_PLATFORM} ads per platform.`);
  }
}

function isBlock(error: unknown): boolean {
  return error instanceof BlockedError || error instanceof NeedsCloudError;
}

/** The fact without the advice, for `--no-hints`. */
function plainReason(error: unknown): string {
  if (error instanceof BlockedError) {
    return `stopped answering${error.status ? ` (HTTP ${error.status})` : ""}. ${error.message}`;
  }
  if (error instanceof NeedsCloudError) return "can't be read from this computer.";
  return messageOf(error);
}

function describeError(error: unknown, platform: Platform | undefined) {
  return { code: codeOf(error) ?? "ERROR", message: messageOf(error), platform };
}

function codeOf(error: unknown): string | undefined {
  return error instanceof AdscopeError ? error.code : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function count(total: number): string {
  return `${total} ${total === 1 ? "ad" : "ads"}`;
}

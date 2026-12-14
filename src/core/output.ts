import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { type Ad, AdSchema } from "../schema/ad.js";
import type { OutputFormat } from "../schema/query.js";
import type { AdDiff } from "./diff.js";
import { PLATFORM_NAMES } from "./platform-names.js";
import { AdscopeError } from "./provider.js";

const FORMAT_BY_EXTENSION: Record<string, OutputFormat> = {
  ".json": "json",
  ".jsonl": "jsonl",
  ".ndjson": "jsonl",
  ".csv": "csv",
  ".md": "md",
};

/** An explicit format, then the file's extension, then a table for people and JSONL for pipes. */
export function resolveFormat(input: {
  format?: OutputFormat;
  out?: string;
  isTty: boolean;
}): OutputFormat {
  if (input.format) return input.format;
  if (input.out) return FORMAT_BY_EXTENSION[extname(input.out).toLowerCase()] ?? "jsonl";
  return input.isTty ? "table" : "jsonl";
}

/** `--out` takes a file or a folder. A folder gets a dated file named after the run. */
export async function resolveOutPath(
  out: string,
  label: string,
  format: OutputFormat,
  now = new Date(),
): Promise<string> {
  const isFolder =
    /[\\/]$/.test(out) ||
    (await stat(out).then(
      (found) => found.isDirectory(),
      () => extname(out) === "",
    ));
  if (!isFolder) return out;
  const extension = format === "table" ? "txt" : format;
  return join(out, `${slugify(label)}-${now.toISOString().slice(0, 10)}.${extension}`);
}

export async function writeOutput(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{Mark}+/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 80) || "ads";
}

export function formatAds(
  ads: Ad[],
  format: OutputFormat,
  options: { columns?: number; title?: string } = {},
): string {
  switch (format) {
    case "json":
      return `${JSON.stringify(ads, null, 2)}\n`;
    case "jsonl":
      return ads.map(toJsonLine).join("");
    case "csv":
      return formatCsv(ads);
    case "md":
      return formatMarkdown(ads, options.title);
    case "table":
      return formatTable(
        ["PLATFORM", "ADVERTISER", "STATUS", "STARTED", "HEADLINE", "LINK"],
        ads.map((ad) => [
          PLATFORM_NAMES[ad.platform],
          ad.advertiser.name,
          ad.status,
          day(ad.startedAt),
          summary(ad),
          ad.libraryUrl,
        ]),
        { columns: options.columns, flexible: [1, 4] },
      );
  }
}

export function toJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/** Pads columns, and shortens only the `flexible` ones when the terminal is too narrow. */
export function formatTable(
  header: string[],
  rows: string[][],
  options: { columns?: number; flexible?: number[] } = {},
): string {
  const gap = 2;
  const cells = [header, ...rows.map((row) => row.map(oneLine))];
  const widths = header.map((_, column) =>
    Math.max(...cells.map((row) => length(row[column] ?? ""))),
  );
  const flexible = options.flexible ?? [];
  const available = options.columns ?? 160;
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * (header.length - 1);
  let excess = total - available;
  // Takes from the widest flexible column first, and leaves each one readable.
  while (excess > 0) {
    const widest = flexible.reduce<number | undefined>(
      (best, column) =>
        (widths[column] ?? 0) > 16 &&
        (widths[column] ?? 0) > (best === undefined ? 0 : (widths[best] ?? 0))
          ? column
          : best,
      undefined,
    );
    if (widest === undefined) break;
    widths[widest] = (widths[widest] ?? 0) - 1;
    excess--;
  }
  return cells
    .map((row) =>
      header
        .map((_, column) => {
          const width = widths[column] ?? 0;
          const text = truncate(row[column] ?? "", width);
          return text + " ".repeat(Math.max(0, width - length(text)));
        })
        .join(" ".repeat(gap))
        .trimEnd(),
    )
    .join("\n")
    .concat("\n");
}

const CSV_COLUMNS: [string, (ad: Ad) => string | number | undefined][] = [
  ["id", (ad) => ad.id],
  ["platform", (ad) => ad.platform],
  ["advertiser_id", (ad) => ad.advertiser.id],
  ["advertiser_name", (ad) => ad.advertiser.name],
  ["status", (ad) => ad.status],
  ["started_at", (ad) => ad.startedAt],
  ["ended_at", (ad) => ad.endedAt],
  ["first_seen_at", (ad) => ad.firstSeenAt],
  ["last_seen_at", (ad) => ad.lastSeenAt],
  ["creative_type", (ad) => ad.creatives[0]?.type],
  ["headline", (ad) => ad.creatives[0]?.headline],
  ["body", (ad) => ad.creatives[0]?.body],
  ["cta", (ad) => ad.creatives[0]?.cta],
  ["landing_url", (ad) => ad.creatives[0]?.landingUrl],
  ["media_url", (ad) => ad.creatives[0]?.media[0]?.url],
  ["countries", (ad) => ad.targeting?.countries.join(";")],
  ["reach_lower", (ad) => ad.reach?.lower],
  ["reach_upper", (ad) => ad.reach?.upper],
  ["spend_lower", (ad) => ad.spend?.lower],
  ["spend_upper", (ad) => ad.spend?.upper],
  ["spend_currency", (ad) => ad.spend?.currency],
  ["library_url", (ad) => ad.libraryUrl],
];

function formatCsv(ads: Ad[]): string {
  const rows = [
    CSV_COLUMNS.map(([name]) => name),
    ...ads.map((ad) => CSV_COLUMNS.map(([, read]) => csvCell(read(ad)))),
  ];
  return rows.map((row) => `${row.join(",")}\r\n`).join("");
}

/** Ad copy is written by strangers, so text a spreadsheet would run as a formula is quoted. */
function csvCell(value: string | number | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function formatMarkdown(ads: Ad[], title = "Ads"): string {
  const byAdvertiser = new Map<string, Ad[]>();
  for (const ad of ads) {
    const group = byAdvertiser.get(ad.advertiser.name) ?? [];
    group.push(ad);
    byAdvertiser.set(ad.advertiser.name, group);
  }
  const sections = [...byAdvertiser].map(([advertiser, group]) =>
    [`## ${markdownText(advertiser)}`, ...group.map(markdownAd)].join("\n\n"),
  );
  const count = `${ads.length} ${ads.length === 1 ? "ad" : "ads"}`;
  return `${[`# ${markdownText(title)}`, `${count}.`, ...sections].join("\n\n")}\n`;
}

function markdownAd(ad: Ad): string {
  const dates = [
    ad.startedAt ? `started ${day(ad.startedAt)}` : undefined,
    ad.endedAt ? `ended ${day(ad.endedAt)}` : undefined,
  ];
  const facts = [PLATFORM_NAMES[ad.platform], ad.status, ...dates].filter(Boolean).join(" · ");
  const blocks = [`### ${markdownText(summary(ad) || ad.id)}`, facts];
  for (const creative of ad.creatives) {
    if (creative.body) {
      const lines = printable(creative.body).trim().split(/\r?\n/);
      blocks.push(lines.map((line) => `> ${markdownText(line)}`.trimEnd()).join("\n"));
    }
    const links = [
      creative.cta ? `- Button: ${markdownText(creative.cta)}` : undefined,
      creative.landingUrl ? `- Landing page: ${markdownLink(creative.landingUrl)}` : undefined,
      ...creative.media.map((item) => `- ${item.kind}: ${markdownLink(item.url)}`),
    ].filter(Boolean);
    if (links.length > 0) blocks.push(links.join("\n"));
  }
  blocks.push(`[See it in the ad library](${ad.libraryUrl})`);
  return blocks.join("\n\n");
}

export function formatDiff(diff: AdDiff, format: OutputFormat, title = "What changed"): string {
  if (format === "json") return `${JSON.stringify(diff, null, 2)}\n`;
  const entries = [
    ...diff.new.map((ad) => ({ change: "new" as const, ad, changes: [] })),
    ...diff.stopped.map((ad) => ({ change: "stopped" as const, ad, changes: [] })),
    ...diff.changed.map(({ ad, changes }) => ({ change: "changed" as const, ad, changes })),
  ];
  const fields = (changes: { field: string }[]) => changes.map(({ field }) => field).join(", ");

  if (format === "jsonl") return entries.map(toJsonLine).join("");
  if (format === "csv") {
    const rows = entries.map(({ change, ad, changes }) =>
      [change, ad.platform, ad.id, ad.advertiser.name, fields(changes), summary(ad), ad.libraryUrl]
        .map(csvCell)
        .join(","),
    );
    return [
      "change,platform,id,advertiser_name,changed_fields,headline,library_url",
      ...rows,
      "",
    ].join("\r\n");
  }

  const totals = [
    `${diff.new.length} new`,
    `${diff.stopped.length} stopped`,
    `${diff.changed.length} changed`,
    `${diff.unchanged} unchanged`,
    ...(diff.unknown.length > 0 ? [`${diff.unknown.length} not checked`] : []),
  ].join(", ");

  if (format === "table") {
    if (entries.length === 0) return `${totals}\n`;
    const table = formatTable(
      ["CHANGE", "PLATFORM", "ADVERTISER", "WHAT", "HEADLINE", "LINK"],
      entries.map(({ change, ad, changes }) => [
        change,
        PLATFORM_NAMES[ad.platform],
        ad.advertiser.name,
        fields(changes),
        summary(ad),
        ad.libraryUrl,
      ]),
      { columns: process.stdout.columns, flexible: [2, 4] },
    );
    return `${table}\n${totals}\n`;
  }

  const line = (ad: Ad) =>
    `- **${markdownText(ad.advertiser.name)}** (${PLATFORM_NAMES[ad.platform]}): [${markdownText(summary(ad) || ad.id)}](${ad.libraryUrl})`;
  const section = (name: string, lines: string[]) =>
    lines.length > 0 ? [`## ${name}\n\n${lines.join("\n")}`] : [];
  return `${[
    `# ${markdownText(title)}`,
    `${totals}.`,
    ...section("New", diff.new.map(line)),
    ...section("Stopped", diff.stopped.map(line)),
    ...section(
      "Changed",
      diff.changed.map(({ ad, changes }) =>
        [
          line(ad),
          ...changes.map(
            ({ field, before, after }) =>
              `  - ${field}: ${markdownText(oneLine(before ?? "(none)"))} → ${markdownText(oneLine(after ?? "(none)"))}`,
          ),
        ].join("\n"),
      ),
    ),
    ...section("Not checked (the library didn't finish)", diff.unknown.map(line)),
  ].join("\n\n")}\n`;
}

/** Reads ads saved by adscope: JSONL, or a JSON array. */
export async function readSnapshot(path: string): Promise<Ad[]> {
  const text = await readFile(path, "utf8").catch(() => {
    throw new AdscopeError("FILE_NOT_FOUND", `Couldn't read ${path}.`);
  });
  const content = text.replace(/^﻿/, "").trim();
  if (content === "") return [];
  const bad = (where: string) =>
    new AdscopeError("BAD_SNAPSHOT", `${path} isn't an adscope snapshot (${where}).`);
  if (content.startsWith("[")) {
    const parsed = AdSchema.array().safeParse(tryJson(content));
    if (!parsed.success) throw bad("the JSON doesn't hold a list of ads");
    return parsed.data;
  }
  return content.split(/\r?\n/).flatMap((line, index) => {
    if (line.trim() === "") return [];
    const parsed = AdSchema.safeParse(tryJson(line));
    if (!parsed.success) throw bad(`line ${index + 1} isn't an ad`);
    return [parsed.data];
  });
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The first line that says what the ad is about. */
function summary(ad: Ad): string {
  for (const creative of ad.creatives) {
    const text = creative.headline?.trim() || creative.body?.trim();
    if (text) return truncate(oneLine(text.split(/\r?\n/)[0] ?? ""), 120);
  }
  return "";
}

function day(value: string | undefined): string {
  return value?.slice(0, 10) ?? "";
}

/** Removes control characters, so ad copy can't send escape codes to the terminal. */
function printable(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are the target
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‪-‮⁦-⁩]/g, "");
}

function oneLine(text: string): string {
  return printable(text).replace(/\s+/g, " ").trim();
}

function length(text: string): number {
  return [...text].length;
}

function truncate(text: string, width: number): string {
  const characters = [...text];
  return characters.length <= width
    ? text
    : `${characters.slice(0, Math.max(0, width - 1)).join("")}…`;
}

function markdownText(text: string): string {
  return oneLine(text).replace(/[\\`*_[\]<>#|]/g, "\\$&");
}

function markdownLink(url: string): string {
  return /^https?:\/\/[^\s<>]+$/i.test(url) ? `<${url}>` : markdownText(url);
}

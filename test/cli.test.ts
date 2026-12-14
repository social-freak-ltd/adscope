import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, runCli, splitCommand } from "../src/commands/main.js";
import { type Args, readSettings } from "../src/commands/shared.js";
import { formatAds } from "../src/core/output.js";
import { makeAd } from "./helpers.js";

let out = "";
let err = "";
let home: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  out = "";
  err = "";
  home = process.cwd();
  process.chdir(await mkdtemp(join(tmpdir(), "adscope-")));
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    out += text;
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    err += text;
    return true;
  });
  // No test may reach the network, so anything unexpected fails here.
  fetchMock = vi.fn(async () => {
    throw new Error("unexpected request");
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("SOCIALFETCH_API_KEY", "");
  vi.stubEnv("HTTPS_PROXY", "");
  vi.stubEnv("https_proxy", "");
  vi.stubEnv("ADSCOPE_NO_HINTS", "");
  vi.stubEnv("CI", "");
});

afterEach(() => {
  process.chdir(home);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const answer = (ads: unknown[], credits = 3) =>
  new Response(
    JSON.stringify({
      data: { ads, page: { hasMore: false, nextCursor: null } },
      meta: { creditsCharged: credits },
    }),
  );
const metaAd = { id: "1", page: { id: "2", name: "Nike" }, isActive: true };
const cloud = ["--provider", "socialfetch", "--api-key", "sfk_test"];

it("has the nine commands", () => {
  expect(Object.keys(commands)).toEqual([
    "search",
    "advertiser",
    "ad",
    "watch",
    "diff",
    "resume",
    "doctor",
    "platforms",
    "mcp",
  ]);
});

it("prints help and the version", async () => {
  await runCli([]);
  for (const name of Object.keys(commands)) expect(out).toContain(name);
  out = "";
  await runCli(["--version"]);
  expect(out).toBe("0.1.0\n");
  out = "";
  await runCli(["search", "--help"]);
  expect(out).toContain("--no-hints");
  expect(out).toContain("--fallback");
});

describe("arguments", () => {
  it("accepts global flags before the command", () => {
    expect(splitCommand(["--provider", "socialfetch", "--no-hints", "search", "nike"])).toEqual({
      name: "search",
      rest: ["--provider", "socialfetch", "--no-hints", "nike"],
    });
  });

  it.each([
    [["serach", "nike"], /no command "serach"/],
    [["search"], /what to search for/],
    [["search", "nike", "--limt", "5"], /no option --limt/],
    [["search", "nike", "-p", "myspace"], /--platform takes/],
    [["search", "nike", "-n", "lots"], /--limit takes/],
    [["search", "nike", "--active", "--all"], /Choose one/],
    [["search", "nike", "--since", "whenever"], /isn't a date/],
    [["search", "nike", "--fallback", "local"], /--fallback takes socialfetch/],
    [["search", "nike", "-p", "meta", "-p", "google"], /more than once/],
    [["diff", "one.jsonl"], /two files/],
    [["watch"], /who to watch/],
  ])("explains %j", async (argv, message) => {
    await runCli(argv);
    expect(err).toMatch(message);
    expect(process.exitCode).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads a key from the environment without acting on it", () => {
    const args = { _: [] } as Args;
    const settings = readSettings(args, { SOCIALFETCH_API_KEY: "sfk_env" });
    expect(settings).toMatchObject({ apiKey: "sfk_env" });
    expect(settings.provider).toBeUndefined();
    expect(settings.fallback).toBeUndefined();
  });
});

describe("search", () => {
  it("prints JSONL to a pipe and the credits to stderr", async () => {
    fetchMock.mockImplementation(async () => answer([metaAd]));
    await runCli(["search", "nike", "-p", "meta", ...cloud]);
    expect(
      out
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line).id),
    ).toEqual(["1"]);
    expect(err).toBe("Used 3 Social Fetch credits.\n");
    expect(process.exitCode).toBe(0);
    expect(await readdir(".adscope/runs")).toHaveLength(1);
  });

  it("writes a file named after the search", async () => {
    fetchMock.mockImplementation(async () => answer([metaAd]));
    await runCli(["search", "nike", "-p", "meta", "-o", "ads/", ...cloud]);
    expect(out).toBe("");
    expect(err).toMatch(/1 ad saved to ads.search-nike-\d{4}-\d{2}-\d{2}\.jsonl/);
    expect(await readdir("ads")).toHaveLength(1);
  });

  it("needs a key when the cloud is asked for", async () => {
    await runCli(["search", "nike", "--provider", "socialfetch"]);
    expect(err).toContain("SOCIALFETCH_API_KEY");
    expect(process.exitCode).toBe(1);
  });

  it("writes errors as JSON when asked", async () => {
    const body = { error: { code: "insufficient_credits", message: "Out of credits." } };
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status: 402 }));
    await runCli(["search", "nike", "-p", "meta", "--json-errors", ...cloud]);
    expect(JSON.parse(err)).toEqual({
      error: { code: "INSUFFICIENT_CREDITS", message: "Out of credits.", platform: "meta" },
    });
    expect(process.exitCode).toBe(1);
  });
});

it("diff compares two files and ad reads one ad", async () => {
  await writeFile("old.jsonl", formatAds([makeAd("1")], "jsonl"));
  await writeFile("new.jsonl", formatAds([makeAd("2")], "jsonl"));
  await runCli(["diff", "old.jsonl", "new.jsonl", "-f", "md"]);
  expect(out).toContain("1 new, 1 stopped");

  out = "";
  const body = { data: { lookupStatus: "found", ad: metaAd }, meta: { creditsCharged: 3 } };
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(body)));
  await runCli(["ad", "https://www.facebook.com/ads/library/?id=1", "-f", "json", ...cloud]);
  expect(JSON.parse(out)).toMatchObject([{ id: "1", platform: "meta" }]);
});

it("resume says when there is nothing to resume", async () => {
  await runCli(["resume"]);
  expect(err).toContain("no paused runs");
  err = "";
  await runCli(["resume", "abcd"]);
  expect(err).toContain('no saved run "abcd"');
});

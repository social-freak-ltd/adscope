import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CheckpointStore } from "../src/core/checkpoint.js";
import {
  AdscopeError,
  BlockedError,
  NeedsCloudError,
  type Provider,
  SchemaDriftError,
} from "../src/core/provider.js";
import { type RunSettings, createJobs, runSearch } from "../src/core/run.js";
import type { Ad, Platform } from "../src/schema/ad.js";
import type { SearchQuery } from "../src/schema/query.js";
import { fastGovernor, makeAd, makeProvider } from "./helpers.js";

const block = (platform: Platform, resumeCursor?: string) =>
  new BlockedError({ platform, message: "HTTP 429", status: 429, afterCount: 1, resumeCursor });

/** Yields one page of ads, hands over a cursor, then is blocked. */
const blockedAfter = (ids: string[], cursor?: string): Provider["searchAds"] =>
  async function* ({ platform }, ctx) {
    for (const id of ids) yield makeAd(id, platform);
    ctx.onCursor?.(platform, cursor, ids.length);
    throw block(platform);
  };

function cloud(pages: (query: SearchQuery) => Ad[]) {
  const queries: SearchQuery[] = [];
  const provider = makeProvider("socialfetch", {
    async *searchAds(query, ctx) {
      queries.push(query);
      ctx.onCredits?.(3);
      yield* pages(query);
    },
  });
  return { provider, queries };
}

const run = (
  platforms: Platform[],
  settings: RunSettings,
  input: Partial<Parameters<typeof createJobs>[0]> = {},
) =>
  runSearch({
    jobs: createJobs({ query: "nike", ...input }, platforms, settings.provider),
    settings: { governor: fastGovernor(), ...settings },
  });

describe("spending credits", () => {
  const local = makeProvider("local", { searchAds: blockedAfter(["1"], "c1") });

  it("never moves to the cloud just because there is a key", async () => {
    const { provider, queries } = cloud(() => [makeAd("2")]);
    const result = await run(["meta"], {
      apiKey: "sfk_test",
      providers: { local, socialfetch: provider },
    });
    expect(queries).toEqual([]);
    expect(result.creditsUsed).toBe(0);
    expect(result.platforms[0]).toMatchObject({ status: "paused", provider: "local", count: 1 });
    expect(result.platforms[0]?.error).toBeInstanceOf(BlockedError);
  });

  it("moves to the cloud on a block when asked, and counts the credits", async () => {
    const { provider, queries } = cloud(() => [makeAd("2")]);
    const result = await run(["meta"], {
      apiKey: "sfk_test",
      fallback: "socialfetch",
      providers: { local, socialfetch: provider },
    });
    expect(queries).toHaveLength(1);
    expect(result.creditsUsed).toBe(3);
    expect(result.ads.map((ad) => ad.id)).toEqual(["1", "2"]);
    expect(result.platforms[0]).toMatchObject({
      status: "done",
      provider: "socialfetch",
      count: 2,
    });
  });

  it("doesn't hide our own bug behind the cloud", async () => {
    const { provider, queries } = cloud(() => []);
    const broken = makeProvider("local", {
      // biome-ignore lint/correctness/useYield: it fails before the first ad
      async *searchAds() {
        throw new SchemaDriftError("meta", "changed");
      },
    });
    const result = await run(["meta"], {
      apiKey: "sfk_test",
      fallback: "socialfetch",
      providers: { local: broken, socialfetch: provider },
    });
    expect(queries).toEqual([]);
    expect(result.platforms[0]?.status).toBe("failed");
  });

  it("fails before any request when the cloud is asked for without a key", async () => {
    await expect(run(["meta"], { fallback: "socialfetch", providers: { local } })).rejects.toThrow(
      /API key/,
    );
    await expect(run(["meta"], { provider: "socialfetch" })).rejects.toThrow(/API key/);
  });

  it("keeps the key away from the local provider", async () => {
    const keys: unknown[] = [];
    const spy = makeProvider("local", {
      // biome-ignore lint/correctness/useYield: it only records what it was asked
      async *searchAds(_query, ctx) {
        keys.push(ctx.apiKey);
      },
    });
    await run(["meta"], { apiKey: "sfk_test", providers: { local: spy } });
    expect(keys).toEqual([undefined]);
  });
});

describe("changing provider mid-run", () => {
  const move = async (platform: Platform, pages: (query: SearchQuery) => Ad[]) => {
    const { provider, queries } = cloud(pages);
    const local = makeProvider("local", { searchAds: blockedAfter(["1", "2"], "c1") });
    const result = await run(
      [platform],
      { apiKey: "k", fallback: "socialfetch", providers: { local, socialfetch: provider } },
      { limit: 4 },
    );
    return { result, queries };
  };

  it("carries Meta's cursor over", async () => {
    const { queries } = await move("meta", () => [makeAd("3")]);
    expect(queries[0]).toMatchObject({ cursor: "c1", limit: 2 });
  });

  it("starts other platforms again and drops what it already has", async () => {
    const ids = ["1", "2", "3", "4", "5"];
    const { result, queries } = await move("linkedin", () =>
      ids.map((id) => makeAd(id, "linkedin")),
    );
    expect(queries[0]).toMatchObject({ limit: 4 });
    expect(queries[0]?.cursor).toBeUndefined();
    expect(result.ads.map((ad) => ad.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("starts Meta again if the cloud refuses the cursor", async () => {
    const { result, queries } = await move("meta", (query) => {
      if (query.cursor) throw new AdscopeError("BAD_REQUEST", "invalid cursor", "meta");
      return ["1", "2", "3"].map((id) => makeAd(id));
    });
    expect(queries.map((query) => query.cursor)).toEqual(["c1", undefined]);
    expect(result.ads.map((ad) => ad.id)).toEqual(["1", "2", "3"]);
  });
});

describe("several platforms", () => {
  it("lets the others finish when one is blocked", async () => {
    const local = makeProvider("local", {
      supports: (platform) =>
        platform === "tiktok"
          ? { level: "cloud-only", reason: "captcha" }
          : { level: "yes", reason: "" },
      async *searchAds(query) {
        if (query.platform === "linkedin") throw block("linkedin");
        yield makeAd("1", query.platform);
      },
    });
    const result = await run(["meta", "google", "linkedin", "tiktok"], { providers: { local } });
    expect(result.platforms.map((outcome) => outcome.status)).toEqual([
      "done",
      "done",
      "paused",
      "paused",
    ]);
    expect(result.platforms[3]?.error).toBeInstanceOf(NeedsCloudError);
    expect(result.ads).toHaveLength(2);
  });

  it("stops at 200 ads per platform locally", () => {
    const [local] = createJobs({ query: "x", limit: 500 }, ["meta"]);
    const [remote] = createJobs({ query: "x", limit: 500 }, ["meta"], "socialfetch");
    expect(local?.query.limit).toBe(200);
    expect(remote?.query.limit).toBe(500);
  });

  it("lists the ads of the advertiser that fits the name best", async () => {
    const seen: SearchQuery[] = [];
    const local = makeProvider("local", {
      async *findAdvertisers() {
        yield { id: "9", name: "Nike Fans", adCount: 900 };
        yield { id: "7", name: "Nike", adCount: 3 };
      },
      // biome-ignore lint/correctness/useYield: it only records what it was asked
      async *searchAds(query) {
        seen.push(query);
      },
    });
    const result = await run(["meta"], { providers: { local } }, { advertiserName: "nike" });
    expect(seen[0]).toMatchObject({ query: "Nike", advertiserId: "7" });
    expect(result.platforms[0]?.advertiser?.id).toBe("7");
  });
});

describe("checkpoints", () => {
  const newStore = async () => new CheckpointStore(await mkdtemp(join(tmpdir(), "adscope-")));

  it("saves a blocked run and carries it on from the same page", async () => {
    const store = await newStore();
    const jobs = createJobs({ query: "nike", limit: 10 }, ["meta", "linkedin"]);
    const state = await store.create({ label: "search nike", platforms: jobs });
    const local = makeProvider("local", {
      async *searchAds(query, ctx) {
        if (query.platform === "meta") yield makeAd("m1");
        else yield* blockedAfter(["l1"], "page2")(query, ctx);
      },
    });
    const settings = () => ({ governor: fastGovernor(), providers: { local } });
    const first = await runSearch({
      jobs: state.platforms,
      settings: settings(),
      checkpoint: { store, state },
    });
    expect(first.runId).toBe(state.id);

    const saved = await store.load(state.id);
    expect(saved.platforms).toMatchObject([
      { platform: "meta", status: "done", count: 1 },
      { platform: "linkedin", status: "paused", cursor: "page2", count: 1 },
    ]);

    const queries: SearchQuery[] = [];
    const healthy = makeProvider("local", {
      async *searchAds(query) {
        queries.push(query);
        yield makeAd("l1", "linkedin");
        yield makeAd("l2", "linkedin");
      },
    });
    const fresh: string[] = [];
    const second = await runSearch({
      jobs: saved.platforms,
      settings: { ...settings(), providers: { local: healthy } },
      checkpoint: { store, state: saved },
      onAd: (ad) => fresh.push(ad.id),
    });
    expect(queries).toMatchObject([{ platform: "linkedin", cursor: "page2", limit: 9 }]);
    expect(fresh).toEqual(["l2"]);
    expect(second.ads.map((ad) => ad.id).sort()).toEqual(["l1", "l2", "m1"]);
    expect(second.platforms.every((outcome) => outcome.status === "done")).toBe(true);
    expect((await store.load(state.id)).ads).toEqual([]);
  });

  it("marks an interrupted run as paused", async () => {
    const controller = new AbortController();
    const local = makeProvider("local", {
      async *searchAds(_query, ctx) {
        yield makeAd("1");
        controller.abort(new Error("ctrl+c"));
        ctx.signal?.throwIfAborted();
      },
    });
    const result = await run(["meta"], { providers: { local }, signal: controller.signal });
    expect(result.platforms[0]).toMatchObject({ status: "paused", error: { code: "INTERRUPTED" } });
  });

  it("lists runs, skips damaged files and never leaves its folder", async () => {
    const store = await newStore();
    const state = await store.create({ label: "a", platforms: [] });
    await writeFile(join(store.dir, "ffff.json"), "{");
    expect((await store.list()).map((run) => run.id)).toEqual([state.id]);
    await expect(store.load("ffff")).rejects.toMatchObject({ code: "RUN_UNREADABLE" });
    await expect(store.load("0000000000")).rejects.toMatchObject({ code: "RUN_NOT_FOUND" });
    await expect(store.load("../../package")).rejects.toMatchObject({ code: "RUN_NOT_FOUND" });
  });

  it("doesn't write the API key to disk", async () => {
    const store = await newStore();
    const { provider } = cloud(() => [makeAd("1")]);
    const jobs = createJobs({ query: "nike" }, ["meta"], "socialfetch");
    const state = await store.create({ label: "a", platforms: jobs });
    await runSearch({
      jobs,
      settings: {
        provider: "socialfetch",
        apiKey: "sfk_secret",
        providers: { socialfetch: provider },
      },
      checkpoint: { store, state },
    });
    const text = await readFile(join(store.dir, `${state.id}.json`), "utf8");
    expect(text).not.toContain("sfk_secret");
  });
});

import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseInterval, watchOnce } from "../src/commands/watch.js";
import { diffAds } from "../src/core/diff.js";
import { formatAds, formatDiff, readSnapshot } from "../src/core/output.js";
import { BlockedError, type Provider } from "../src/core/provider.js";
import type { Ad } from "../src/schema/ad.js";
import { fastGovernor, makeAd, makeProvider } from "./helpers.js";

const creative = (fields: Partial<Ad["creatives"][number]>) => ({
  creatives: [{ type: "image" as const, media: [], ...fields }],
});

describe("diffAds", () => {
  it("sorts ads into new, stopped, changed and unchanged", () => {
    const before = [
      makeAd("same"),
      makeAd("gone"),
      makeAd("edited", "meta", creative({ headline: "Old" })),
      makeAd("ended"),
    ];
    const after = [
      makeAd("same"),
      makeAd("edited", "meta", creative({ headline: "New" })),
      makeAd("ended", "meta", { status: "inactive" }),
      makeAd("fresh"),
    ];
    const diff = diffAds(before, after);
    expect(diff.new.map((ad) => ad.id)).toEqual(["fresh"]);
    expect(diff.stopped.map((ad) => ad.id)).toEqual(["ended", "gone"]);
    expect(diff.changed).toMatchObject([
      { ad: { id: "edited" }, changes: [{ field: "headline", before: "Old", after: "New" }] },
    ]);
    expect(diff.unchanged).toBe(1);
  });

  it("tells ads apart by platform as well as id", () => {
    expect(diffAds([makeAd("1", "meta")], [makeAd("1", "google")])).toMatchObject({
      new: [{ platform: "google" }],
      stopped: [{ platform: "meta" }],
    });
  });

  it("ignores freshly signed media links and the time of the read", () => {
    const withMedia = (url: string, lastSeenAt: string) =>
      makeAd("1", "meta", { lastSeenAt, ...creative({ media: [{ url, kind: "image" }] }) });
    const diff = diffAds(
      [withMedia("https://cdn.example/a.jpg?sig=1", "2026-12-01T00:00:00Z")],
      [withMedia("https://cdn.example/a.jpg?sig=2", "2026-12-08T00:00:00Z")],
    );
    expect(diff.unchanged).toBe(1);
  });

  it("doesn't call an ad stopped when its platform didn't finish", () => {
    const before = [makeAd("1", "linkedin"), makeAd("2", "meta")];
    const diff = diffAds(before, [], { incomplete: ["linkedin"] });
    expect(diff.unknown.map((ad) => ad.id)).toEqual(["1"]);
    expect(diff.stopped.map((ad) => ad.id)).toEqual(["2"]);
  });

  it("doesn't report an ad that had already ended as stopped", () => {
    expect(diffAds([makeAd("1", "meta", { status: "inactive" })], []).stopped).toEqual([]);
  });
});

describe("files", () => {
  const save = async (text: string) => {
    const path = join(await mkdtemp(join(tmpdir(), "adscope-")), "ads.jsonl");
    await writeFile(path, text);
    return path;
  };

  it("reads back what it wrote, as JSONL and as JSON", async () => {
    const ads = [makeAd("1"), makeAd("2", "google")];
    expect(await readSnapshot(await save(formatAds(ads, "jsonl")))).toEqual(ads);
    expect(await readSnapshot(await save(formatAds(ads, "json")))).toEqual(ads);
  });

  it("names the line that isn't an ad, without repeating it", async () => {
    const path = await save(`${JSON.stringify(makeAd("1"))}\nsecret=hunter2\n`);
    await expect(readSnapshot(path)).rejects.toThrow(/line 2 isn't an ad/);
    await expect(readSnapshot(path)).rejects.not.toThrow(/hunter2/);
  });

  it("writes a readable report", () => {
    const diff = diffAds([makeAd("gone")], [makeAd("fresh")]);
    const text = formatDiff(diff, "md");
    expect(text).toContain("1 new, 1 stopped, 0 changed, 0 unchanged.");
    expect(text).toContain("[Ad fresh](https://example.com/meta/fresh)");
  });
});

describe("watch", () => {
  const run = async (dir: string, searchAds: Provider["searchAds"], day: number) =>
    watchOnce({
      advertiser: "Nike",
      dir,
      filters: {},
      platforms: ["meta"],
      now: new Date(Date.UTC(2026, 11, day)),
      settings: {
        governor: fastGovernor(),
        providers: {
          local: makeProvider("local", {
            async *findAdvertisers() {
              yield { id: "1", name: "Nike" };
            },
            searchAds,
          }),
        },
      },
    });
  const yields = (...ads: Ad[]) =>
    async function* () {
      yield* ads;
    };

  it("compares with the last snapshot and keeps the day an ad was first seen", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adscope-"));
    const first = await run(dir, yields(makeAd("a"), makeAd("b")), 1);
    expect(first.diff).toBeUndefined();

    const later = { firstSeenAt: "2026-12-08T00:00:00.000Z" };
    const second = await run(dir, yields(makeAd("a", "meta", later), makeAd("c")), 8);
    expect(second.diff?.new.map((ad) => ad.id)).toEqual(["c"]);
    expect(second.diff?.stopped.map((ad) => ad.id)).toEqual(["b"]);

    const saved = await readSnapshot(second.path ?? "");
    expect(saved[0]?.firstSeenAt).toBe("2026-12-01T00:00:00.000Z");
    const files = await readdir(join(dir, "nike"));
    expect(files).toContain("2026-12-08T00-00-00Z.changes.md");
    expect(await readFile(join(dir, "nike", "2026-12-08T00-00-00Z.changes.md"), "utf8")).toContain(
      "Nike: what changed",
    );
  });

  it("carries ads over a block, so they aren't new again next time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "adscope-"));
    await run(dir, yields(makeAd("a"), makeAd("b")), 1);
    const blocked = await run(
      dir,
      async function* () {
        yield makeAd("a");
        throw new BlockedError({ platform: "meta", message: "429", afterCount: 1 });
      },
      2,
    );
    expect(blocked.diff).toMatchObject({ stopped: [], unknown: [{ id: "b" }] });
    const third = await run(dir, yields(makeAd("a"), makeAd("b")), 3);
    expect(third.diff).toMatchObject({ new: [], stopped: [], unchanged: 2 });
  });

  it("repeats hourly at most", () => {
    expect(parseInterval("6h")).toBe(21_600_000);
    expect(parseInterval("1d")).toBe(86_400_000);
    for (const bad of ["5m", "0h", "x", "60d"]) expect(() => parseInterval(bad)).toThrow(/--every/);
  });
});

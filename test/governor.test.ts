import { describe, expect, it } from "vitest";
import { Governor, looksBlocked, retryAfterMs } from "../src/core/governor.js";
import { BlockedError } from "../src/core/provider.js";
import { fakeClock } from "./helpers.js";

const META = "https://www.facebook.com/api/graphql/";
const GOOGLE = "https://adstransparency.google.com/anji/_/rpc/SearchService";
const LINKEDIN = "https://www.linkedin.com/ad-library/search";

function setup(answer: (url: string) => Response | Promise<Response> = () => new Response("ok")) {
  const clock = fakeClock();
  const governor = new Governor(clock);
  const starts: { url: string; at: number }[] = [];
  const paced = governor.wrap((async (input: string) => {
    starts.push({ url: input, at: clock.time });
    return answer(input);
  }) as typeof fetch);
  return { clock, governor, starts, paced };
}

describe("pace", () => {
  it.each([
    ["Meta", META, 2000],
    ["Google", GOOGLE, 1000],
    ["LinkedIn", LINKEDIN, 3000],
  ])("spaces %s requests out", async (_name, url, interval) => {
    const { paced, starts } = setup();
    await Promise.all([paced(url), paced(url), paced(url)]);
    const gaps = starts.slice(1).map((start, i) => start.at - (starts[i]?.at ?? 0));
    expect(gaps).toEqual([interval, interval]);
  });

  it("shares one queue between the hosts of one library", async () => {
    const { paced, starts } = setup();
    await Promise.all([paced(META), paced("https://graph.facebook.com/x")]);
    expect((starts[1]?.at ?? 0) - (starts[0]?.at ?? 0)).toBe(2000);
  });

  it("doesn't treat a lookalike domain as the library", async () => {
    const { paced, starts } = setup();
    await Promise.all([paced(META), paced("https://notfacebook.com/x")]);
    expect(starts[0]?.at).toBe(starts[1]?.at);
  });

  it("keeps one request in flight per library", async () => {
    let inFlight = 0;
    let most = 0;
    const { paced } = setup(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return new Response("ok");
    });
    await Promise.all([paced(META), paced(META), paced(META)]);
    expect(most).toBe(1);
  });

  it("goes on after a request fails or is cancelled", async () => {
    let calls = 0;
    const { paced } = setup(() => {
      calls++;
      if (calls === 1) throw new Error("network down");
      return new Response("ok");
    });
    const cancelled = AbortSignal.abort(new Error("cancelled"));
    const results = await Promise.allSettled([
      paced(META),
      paced(META, { signal: cancelled }),
      paced(META),
    ]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "fulfilled"]);
    expect(calls).toBe(2);
  });
});

describe("stopping at the first block", () => {
  it("returns the 429, then refuses queued and new requests without sending them", async () => {
    const { paced, starts } = setup(() => new Response("slow down", { status: 429 }));
    const results = await Promise.allSettled([paced(LINKEDIN), paced(LINKEDIN), paced(LINKEDIN)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected", "rejected"]);
    await expect(paced(LINKEDIN)).rejects.toBeInstanceOf(BlockedError);
    expect(starts).toHaveLength(1);
  });

  it("leaves the other libraries alone", async () => {
    const { paced } = setup((url) =>
      url === LINKEDIN ? new Response("", { status: 429 }) : new Response("ok"),
    );
    await paced(LINKEDIN);
    expect((await paced(META)).status).toBe(200);
  });

  it("asks again once the library's own Retry-After has passed", async () => {
    let blocked = true;
    const { paced, clock, governor } = setup(() =>
      blocked
        ? new Response("", { status: 429, headers: { "retry-after": "60" } })
        : new Response(),
    );
    await paced(LINKEDIN);
    expect(governor.blockedForMs("linkedin")).toBe(60_000);
    blocked = false;
    clock.time += 60_000;
    expect((await paced(LINKEDIN)).status).toBe(200);
  });

  it("can be told about blocks that a status code doesn't show", async () => {
    const { paced, governor, starts } = setup();
    governor.block("meta");
    await expect(paced(META)).rejects.toMatchObject({ code: "BLOCKED", platform: "meta" });
    expect(starts).toHaveLength(0);
  });
});

describe("looksBlocked", () => {
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

  it.each([
    [GOOGLE, "https://www.google.com/sorry/index?continue=x"],
    [LINKEDIN, "https://www.linkedin.com/authwall?trk=x"],
    [META, "/login/?next=x"],
  ])("sees a wall behind %s", (url, location) => {
    expect(looksBlocked(new URL(url), redirect(location))).toBe(true);
  });

  it("ignores ordinary redirects and errors", () => {
    expect(looksBlocked(new URL(LINKEDIN), redirect("/ad-library/home"))).toBe(false);
    expect(looksBlocked(new URL(GOOGLE), new Response("", { status: 500 }))).toBe(false);
  });
});

it("reads Retry-After as seconds or a date", () => {
  const now = Date.parse("2026-12-14T10:00:00Z");
  const read = (value: string) => retryAfterMs(new Headers({ "retry-after": value }), now);
  expect(read("120")).toBe(120_000);
  expect(read("Mon, 14 Dec 2026 10:01:00 GMT")).toBe(60_000);
  expect(read("Mon, 14 Dec 2026 09:00:00 GMT")).toBeUndefined();
  expect(read("soon")).toBeUndefined();
});

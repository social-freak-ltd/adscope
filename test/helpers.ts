import { Governor } from "../src/core/governor.js";
import type { Provider } from "../src/core/provider.js";
import type { Ad, Platform, ProviderId } from "../src/schema/ad.js";
import { AdSchema } from "../src/schema/ad.js";

export function makeAd(id: string, platform: Platform = "meta", overrides: Partial<Ad> = {}): Ad {
  return AdSchema.parse({
    id,
    platform,
    libraryUrl: `https://example.com/${platform}/${id}`,
    advertiser: { id: "1", name: "Nike" },
    status: "active",
    firstSeenAt: "2026-12-01T00:00:00.000Z",
    lastSeenAt: "2026-12-01T00:00:00.000Z",
    creatives: [{ type: "image", headline: `Ad ${id}`, media: [] }],
    source: { provider: "local", fetchedAt: "2026-12-01T00:00:00.000Z", schemaVersion: 1 },
    ...overrides,
  });
}

export function makeProvider(id: ProviderId, overrides: Partial<Provider> = {}): Provider {
  return {
    id,
    supports: () => ({ level: "yes", reason: "works" }),
    async *searchAds() {},
    getAd: async (ref) => makeAd(ref.id, ref.platform),
    async *findAdvertisers() {},
    ...overrides,
  };
}

/** A clock that only moves when something sleeps, so pacing tests take no time. */
export function fakeClock() {
  const clock = {
    time: 1_000_000,
    now: () => clock.time,
    sleep: async (ms: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      clock.time += ms;
    },
  };
  return clock;
}

export function fastGovernor(): Governor {
  return new Governor(fakeClock());
}

export interface RecordedCall {
  url: URL;
  headers: Headers;
}

/** A fetch that answers from a queue, or from a function, and records what it was asked. */
export function fakeApi(
  answer: ((url: URL, call: number) => unknown) | unknown[],
  status: (call: number) => number = () => 200,
) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const call = calls.length;
    calls.push({ url, headers: new Headers(init?.headers) });
    const body = Array.isArray(answer) ? answer[call] : answer(url, call);
    return new Response(JSON.stringify(body), {
      status: status(call),
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const item of items) all.push(item);
  return all;
}

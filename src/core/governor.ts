import type { Platform } from "../schema/ad.js";
import { AdscopeError, BlockedError } from "./provider.js";

export interface HostRule {
  /** Bucket name. Hosts that share a key share one queue and one pace. */
  key: string;
  platform?: Platform;
  minIntervalMs: number;
  matches: (hostname: string) => boolean;
}

const onDomain = (domain: string) => (hostname: string) =>
  hostname === domain || hostname.endsWith(`.${domain}`);

/** Polite default pace for each ad library, with one request in flight at a time. */
export const DEFAULT_RULES: readonly HostRule[] = [
  { key: "meta", platform: "meta", minIntervalMs: 2000, matches: onDomain("facebook.com") },
  { key: "google", platform: "google", minIntervalMs: 1000, matches: onDomain("google.com") },
  { key: "linkedin", platform: "linkedin", minIntervalMs: 3000, matches: onDomain("linkedin.com") },
  { key: "tiktok", platform: "tiktok", minIntervalMs: 3000, matches: onDomain("tiktok.com") },
];

const OTHER_HOST_INTERVAL_MS = 1000;
/** How long a blocked library stays off-limits when it didn't say how long to wait. */
export const DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;

export interface GovernorOptions {
  rules?: readonly HostRule[];
  cooldownMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** A token bucket that holds one token, refilled at `nextStartAt`, plus the queue for it. */
interface Bucket {
  nextStartAt: number;
  tail: Promise<void>;
}

/**
 * Paces requests per ad library and stops at the first sign of a block.
 *
 * The response that shows the block is still returned, so the provider can describe it. Every
 * later request to that library, queued or new, fails without touching the network until the
 * cooldown ends. There are no retries: hammering a blocked IP only gets it flagged for longer.
 */
export class Governor {
  readonly #rules: readonly HostRule[];
  readonly #cooldownMs: number;
  readonly #now: () => number;
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly #buckets = new Map<string, Bucket>();
  readonly #blockedUntil = new Map<Platform, number>();

  constructor(options: GovernorOptions = {}) {
    this.#rules = options.rules ?? DEFAULT_RULES;
    this.#cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? sleep;
  }

  /** Wraps a fetch function so every call waits its turn. */
  wrap(fetchImpl: typeof fetch): typeof fetch {
    return (input, init) => {
      const url = requestUrl(input);
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      return this.#schedule(url, signal, async (platform) => {
        const response = await fetchImpl(input, init);
        if (platform && looksBlocked(url, response)) {
          this.block(platform, retryAfterMs(response.headers, this.#now()));
        }
        return response;
      });
    };
  }

  /** Marks a library as blocked, for blocks that only the provider can recognise. */
  block(platform: Platform, retryAfter?: number): void {
    const until = this.#now() + (retryAfter ?? this.#cooldownMs);
    this.#blockedUntil.set(platform, Math.max(until, this.#blockedUntil.get(platform) ?? 0));
  }

  /** Milliseconds until the library may be asked again, or 0 when it isn't blocked. */
  blockedForMs(platform: Platform): number {
    return Math.max(0, (this.#blockedUntil.get(platform) ?? 0) - this.#now());
  }

  async #schedule<T>(
    url: URL,
    signal: AbortSignal | undefined,
    run: (platform: Platform | undefined) => Promise<T>,
  ): Promise<T> {
    const rule = this.#rules.find((candidate) => candidate.matches(url.hostname));
    const key = rule?.key ?? url.hostname;
    const bucket = this.#buckets.get(key) ?? { nextStartAt: 0, tail: Promise.resolve() };
    this.#buckets.set(key, bucket);

    const previous = bucket.tail;
    let release: () => void = () => {};
    bucket.tail = new Promise<void>((resolve) => {
      release = resolve;
    });

    // The turn is given up however it ends, so one failure can't jam the queue.
    try {
      await previous;
      signal?.throwIfAborted();
      this.#assertNotBlocked(rule?.platform);
      const wait = bucket.nextStartAt - this.#now();
      if (wait > 0) await this.#sleep(wait, signal);
      this.#assertNotBlocked(rule?.platform);
      bucket.nextStartAt = this.#now() + (rule?.minIntervalMs ?? OTHER_HOST_INTERVAL_MS);
      return await run(rule?.platform);
    } finally {
      release();
    }
  }

  #assertNotBlocked(platform: Platform | undefined): void {
    if (!platform) return;
    const remaining = this.blockedForMs(platform);
    if (remaining <= 0) return;
    throw new BlockedError({
      platform,
      message: "This library blocked an earlier request, so adscope isn't asking it again yet.",
      afterCount: 0,
      retryAfterMs: remaining,
    });
  }
}

let shared: Governor | undefined;
/** One governor per process, so a long-lived MCP server keeps its pace between tool calls. */
export function sharedGovernor(): Governor {
  shared ??= new Governor();
  return shared;
}

/** True for answers that mean "go away": 429, LinkedIn's 999, Google's /sorry and login walls. */
export function looksBlocked(requested: URL, response: Response): boolean {
  if (response.status === 429 || response.status === 999) return true;
  return [response.url, response.headers.get("location")].some((value) => {
    const landed = value ? toUrl(value, requested) : undefined;
    if (!landed || landed.pathname === requested.pathname) return false;
    const { hostname, pathname } = landed;
    if (onDomain("google.com")(hostname)) return /^\/sorry(\/|$)/.test(pathname);
    if (onDomain("linkedin.com")(hostname)) {
      return /^\/(authwall|login|uas\/login|checkpoint)(\/|$)/.test(pathname);
    }
    if (onDomain("facebook.com")(hostname)) {
      return /^\/(login|checkpoint)(\/|\.php|$)/.test(pathname);
    }
    return false;
  });
}

/** Reads Retry-After, which is either a number of seconds or a date. */
export function retryAfterMs(headers: Headers, now = Date.now()): number | undefined {
  const value = headers.get("retry-after");
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : undefined;
  const at = Date.parse(value);
  return Number.isNaN(at) || at <= now ? undefined : at - now;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function requestUrl(input: Parameters<typeof fetch>[0]): URL {
  const value = input instanceof Request ? input.url : String(input);
  const url = toUrl(value);
  if (!url) throw new AdscopeError("BAD_URL", `Not a valid URL: ${value}`);
  return url;
}

function toUrl(value: string, base?: URL): URL | undefined {
  try {
    return new URL(value, base);
  } catch {
    return undefined;
  }
}

import { createSocialFetchProvider } from "../providers/socialfetch/index.js";
import type { Ad, Advertiser, Platform, ProviderId } from "../schema/ad.js";
import { type AdRef, HARD_LOCAL_LIMIT_PER_PLATFORM } from "../schema/query.js";
import { pickAdvertiser } from "./advertisers.js";
import type { Checkpoint, CheckpointStore, PlatformJob } from "./checkpoint.js";
import { type Governor, sharedGovernor } from "./governor.js";
import { createHttpFetch } from "./http.js";
import { loadLocalProvider } from "./load-local.js";
import {
  AdscopeError,
  AuthError,
  BlockedError,
  NeedsCloudError,
  type Provider,
  type RunCtx,
} from "./provider.js";
import { type QueryInput, buildQuery } from "./query.js";

/** The cloud reads a library on our behalf, so it gets longer to answer than a page does. */
const CLOUD_TIMEOUT_MS = 90_000;
const MAX_ADVERTISERS_PER_PLATFORM = 10;

export interface RunSettings {
  /** Where to read from. Default: local. */
  provider?: ProviderId;
  /**
   * Continue in the cloud when a library blocks this IP or can't be read locally. This spends
   * credits, so it only happens when it is asked for. An API key on its own is not consent.
   */
  fallback?: "socialfetch";
  apiKey?: string;
  proxyUrl?: string;
  signal?: AbortSignal;
  verbose?: boolean;
  /** Receives one line per request. */
  log?: (line: string) => void;
  /** Replaces the network, for offline tests. */
  fetchImpl?: typeof fetch;
  /** Replaces the built-in providers. */
  providers?: Partial<Record<ProviderId, Provider>>;
  governor?: Governor;
}

export interface PlatformOutcome {
  platform: Platform;
  /** paused: blocked, cloud-only or interrupted, so it can be resumed. failed: something broke. */
  status: "done" | "paused" | "failed";
  provider: ProviderId;
  /** Ads from this platform, including those saved by earlier runs. */
  count: number;
  error?: Error;
  /** The advertiser whose ads were listed, when the run looked one up by name. */
  advertiser?: Advertiser;
}

export interface RunResult {
  /** Everything found, including ads saved before a resume. */
  ads: Ad[];
  platforms: PlatformOutcome[];
  creditsUsed: number;
  /** Set when the run was saved and can be named in `adscope resume`. */
  runId?: string;
}

export interface RunInput {
  jobs: PlatformJob[];
  settings: RunSettings;
  /** Called once for every new ad, as it arrives. */
  onAd?: (ad: Ad) => void;
  /** Saves progress after each page. The checkpoint's jobs are the ones that run. */
  checkpoint?: { store: CheckpointStore; state: Checkpoint };
}

/** Fails before the first request when the cloud was asked for and there is no key for it. */
export function checkSettings(settings: RunSettings): void {
  const mayUseCloud = settings.provider === "socialfetch" || settings.fallback === "socialfetch";
  if (mayUseCloud && !settings.apiKey) {
    throw new AuthError(
      "Reading from the cloud needs a Social Fetch API key. Set SOCIALFETCH_API_KEY or pass --api-key.",
    );
  }
}

export function adKey(ad: Pick<Ad, "platform" | "id">): string {
  return `${ad.platform}:${ad.id}`;
}

/** One job per platform. Local runs stop at 200 ads per platform, whatever was asked for. */
export function createJobs(
  input: QueryInput & { advertiserName?: string },
  platforms: readonly Platform[],
  provider: ProviderId = "local",
): PlatformJob[] {
  return [...new Set(platforms)].map((platform) => {
    const query = buildQuery(input, platform);
    if (provider === "local") query.limit = Math.min(query.limit, HARD_LOCAL_LIMIT_PER_PLATFORM);
    return { platform, status: "pending", query, advertiserName: input.advertiserName, count: 0 };
  });
}

/** Runs every unfinished job, one library each, side by side. */
export async function runSearch(input: RunInput): Promise<RunResult> {
  const session = new Session(input.settings);
  const ads: Ad[] = input.checkpoint?.state.ads ?? [];
  const seen = new Set(ads.map(adKey));
  const saver = new Saver(input.checkpoint);

  const platforms = await Promise.all(
    input.jobs.map((job): Promise<PlatformOutcome> | PlatformOutcome => {
      if (job.status === "done") {
        return {
          platform: job.platform,
          status: "done",
          provider: session.first,
          count: job.count,
        };
      }
      const onAd = (ad: Ad) => {
        const key = adKey(ad);
        if (seen.has(key)) return;
        seen.add(key);
        ads.push(ad);
        job.count++;
        input.onAd?.(ad);
      };
      return runJob(job, session, onAd, () => saver.save());
    }),
  );

  const finished = platforms.every((outcome) => outcome.status === "done");
  const runId = await saver.finish(finished);
  return { ads, platforms, creditsUsed: session.creditsUsed, runId };
}

export async function runGetAd(
  ref: AdRef,
  settings: RunSettings,
): Promise<{ ad: Ad; provider: ProviderId; creditsUsed: number }> {
  const session = new Session(settings);
  const { value, provider } = await session.attempt(ref.platform, (source, ctx) =>
    source.getAd(ref, ctx),
  );
  return { ad: value, provider, creditsUsed: session.creditsUsed };
}

export async function runFindAdvertisers(
  name: string,
  platforms: readonly Platform[],
  settings: RunSettings,
): Promise<{ advertisers: Advertiser[]; platforms: PlatformOutcome[]; creditsUsed: number }> {
  const session = new Session(settings);
  const advertisers: Advertiser[] = [];
  const outcomes = await Promise.all(
    [...new Set(platforms)].map(async (platform): Promise<PlatformOutcome> => {
      try {
        const { value, provider } = await session.attempt(platform, (source, ctx) =>
          listAdvertisers(source, name, platform, ctx),
        );
        advertisers.push(...value);
        return { platform, status: "done", provider, count: value.length };
      } catch (error) {
        return failure(platform, session, 0, error);
      }
    }),
  );
  return { advertisers, platforms: outcomes, creditsUsed: session.creditsUsed };
}

async function runJob(
  job: PlatformJob,
  session: Session,
  onAd: (ad: Ad) => void,
  save: () => void,
): Promise<PlatformOutcome> {
  let advertiser: Advertiser | undefined;
  try {
    const { provider } = await session.attempt(job.platform, async (source, ctx) => {
      if (job.advertiserName && !job.query.advertiserId) {
        const matches = await listAdvertisers(source, job.advertiserName, job.platform, ctx);
        advertiser = pickAdvertiser(job.advertiserName, matches);
        if (!advertiser) return;
        job.query = { ...job.query, query: advertiser.name, advertiserId: advertiser.id };
      }
      await collect(job, source, ctx, onAd, save);
    });
    job.status = "done";
    job.cursor = undefined;
    job.cursorProvider = undefined;
    return { platform: job.platform, status: "done", provider, count: job.count, advertiser };
  } catch (error) {
    const outcome = failure(job.platform, session, job.count, error);
    job.status = outcome.status;
    return { ...outcome, advertiser };
  }
}

async function collect(
  job: PlatformJob,
  source: Provider,
  ctx: RunCtx,
  onAd: (ad: Ad) => void,
  save: () => void,
): Promise<void> {
  const { limit } = job.query;
  if (job.count >= limit) return;

  // Meta's cursor means the same thing to both providers. Elsewhere a change of provider starts
  // again from the first page, and the ads already seen are dropped.
  const changedProvider = job.cursorProvider !== undefined && job.cursorProvider !== source.id;
  const cursor = changedProvider && job.platform !== "meta" ? undefined : job.cursor;
  const before = job.count;

  const read = async (from: string | undefined) => {
    // When starting over, duplicates use up part of the provider's limit, so it gets all of it.
    const query = { ...job.query, cursor: from, limit: from ? limit - job.count : limit };
    const pageCtx: RunCtx = {
      ...ctx,
      onCursor: (_platform, next) => {
        job.cursor = next;
        job.cursorProvider = next ? source.id : undefined;
        save();
      },
    };
    for await (const ad of source.searchAds(query, pageCtx)) {
      onAd(ad);
      if (job.count >= limit) break;
    }
  };

  try {
    await read(cursor);
  } catch (error) {
    const refusedCursor =
      error instanceof AdscopeError && error.code === "BAD_REQUEST" && cursor && changedProvider;
    if (refusedCursor && job.count === before) return await read(undefined);
    if (error instanceof BlockedError && error.resumeCursor) {
      job.cursor = error.resumeCursor;
      job.cursorProvider = source.id;
    }
    throw error;
  }
}

async function listAdvertisers(
  source: Provider,
  name: string,
  platform: Platform,
  ctx: RunCtx,
): Promise<Advertiser[]> {
  const found: Advertiser[] = [];
  for await (const advertiser of source.findAdvertisers(name, platform, ctx)) {
    found.push({ ...advertiser, platform });
    if (found.length >= MAX_ADVERTISERS_PER_PLATFORM) break;
  }
  return found;
}

function failure(
  platform: Platform,
  session: Session,
  count: number,
  error: unknown,
): PlatformOutcome {
  const aborted = session.settings.signal?.aborted ?? false;
  const resumable = aborted || error instanceof BlockedError || error instanceof NeedsCloudError;
  return {
    platform,
    status: resumable ? "paused" : "failed",
    provider: session.lastProvider(platform),
    count,
    error: aborted
      ? new AdscopeError("INTERRUPTED", "Stopped before it finished.", platform)
      : error instanceof Error
        ? error
        : new Error(String(error)),
  };
}

/** What one run shares between platforms: providers, paced fetches and the credit count. */
class Session {
  readonly first: ProviderId;
  creditsUsed = 0;
  readonly #governor: Governor;
  readonly #providers = new Map<ProviderId, Promise<Provider>>();
  readonly #contexts = new Map<ProviderId, RunCtx>();
  readonly #last = new Map<Platform, ProviderId>();

  constructor(readonly settings: RunSettings) {
    this.first = settings.provider ?? "local";
    this.#governor = settings.governor ?? sharedGovernor();
    checkSettings(settings);
  }

  lastProvider(platform: Platform): ProviderId {
    return this.#last.get(platform) ?? this.first;
  }

  /** Runs `task` locally or in the cloud, moving to the cloud only with `fallback` set. */
  async attempt<T>(
    platform: Platform,
    task: (provider: Provider, ctx: RunCtx) => Promise<T>,
  ): Promise<{ value: T; provider: ProviderId }> {
    const run = async (id: ProviderId) => {
      this.#last.set(platform, id);
      const provider = await this.#provider(id);
      const support = provider.supports(platform);
      if (id === "local" && support.level === "cloud-only") {
        throw new NeedsCloudError(platform, support.reason);
      }
      return { value: await task(provider, this.#context(id)), provider: id };
    };

    try {
      return await run(this.first);
    } catch (error) {
      const blocked = error instanceof BlockedError;
      if (blocked && this.first === "local") this.#governor.block(platform, error.retryAfterMs);
      const canMove = blocked || error instanceof NeedsCloudError;
      if (!canMove || this.first !== "local" || this.settings.fallback !== "socialfetch") {
        throw error;
      }
      return await run("socialfetch");
    }
  }

  #provider(id: ProviderId): Promise<Provider> {
    const loading =
      this.#providers.get(id) ??
      (async () => {
        const injected = this.settings.providers?.[id];
        if (injected) return injected;
        return id === "local" ? loadLocalProvider() : createSocialFetchProvider();
      })();
    this.#providers.set(id, loading);
    return loading;
  }

  #context(id: ProviderId): RunCtx {
    const existing = this.#contexts.get(id);
    if (existing) return existing;
    const { signal, proxyUrl, verbose, fetchImpl, apiKey, log } = this.settings;
    const base = { signal, proxyUrl, verbose };
    const network = { proxyUrl, fetchImpl, log };
    // The ad libraries never see the API key, and the cloud needs no pacing from us.
    const context: RunCtx =
      id === "local"
        ? { ...base, fetchImpl: this.#governor.wrap(createHttpFetch(network)) }
        : {
            ...base,
            apiKey,
            fetchImpl: createHttpFetch({ ...network, timeoutMs: CLOUD_TIMEOUT_MS }),
            onCredits: (credits) => {
              this.creditsUsed += credits;
            },
          };
    this.#contexts.set(id, context);
    return context;
  }
}

/** Saves one write at a time. A run goes on without a checkpoint if the disk refuses it. */
class Saver {
  #queue: Promise<void> = Promise.resolve();
  #broken = false;

  constructor(readonly target: RunInput["checkpoint"]) {}

  save(): void {
    const { target } = this;
    if (!target || this.#broken) return;
    this.#queue = this.#queue
      .then(() => target.store.save(target.state))
      .catch(() => {
        this.#broken = true;
      });
  }

  async finish(finished: boolean): Promise<string | undefined> {
    if (!this.target) return undefined;
    await this.#queue;
    const { state } = this.target;
    const ads = state.ads;
    // A finished run has nothing to resume, so it keeps the record and drops the copy.
    if (finished) this.target.state.ads = [];
    this.save();
    await this.#queue;
    state.ads = ads;
    return this.#broken ? undefined : state.id;
  }
}

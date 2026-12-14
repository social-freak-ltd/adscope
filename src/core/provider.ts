import type { Ad, Advertiser, Platform, ProviderId } from "../schema/ad.js";
import type { AdRef, SearchQuery } from "../schema/query.js";

export type SupportLevel = "yes" | "limited" | "cloud-only";

export interface SupportInfo {
  level: SupportLevel;
  reason: string;
  /** Approximate max pages/items before local IP limits commonly trigger, if applicable. */
  localNote?: string;
}

export interface RunCtx {
  signal?: AbortSignal;
  proxyUrl?: string;
  apiKey?: string;
  verbose?: boolean;
  /** Optional cursor callback so the core runner can persist checkpoints per page. */
  onCursor?: (platform: Platform, cursor: string | undefined, fetchedSoFar: number) => void;
  /** Optional credit counter callback (cloud provider only). */
  onCredits?: (credits: number) => void;
  /** Optional injected fetch function for offline fixture tests. */
  fetchImpl?: typeof fetch;
}

export interface DoctorCheckResult {
  platform: Platform;
  reachable: boolean;
  status?: number;
  latencyMs: number;
  detail: string;
}

export interface Provider {
  readonly id: ProviderId;
  supports(platform: Platform): SupportInfo;
  searchAds(query: SearchQuery, ctx: RunCtx): AsyncIterable<Ad>;
  getAd(ref: AdRef, ctx: RunCtx): Promise<Ad>;
  findAdvertisers(name: string, platform: Platform, ctx: RunCtx): AsyncIterable<Advertiser>;
  doctor?(platform: Platform, ctx: RunCtx): Promise<DoctorCheckResult>;
}

export class AdscopeError extends Error {
  readonly code: string;
  readonly platform?: Platform;

  constructor(code: string, message: string, platform?: Platform) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.platform = platform;
  }
}

export class BlockedError extends AdscopeError {
  readonly status?: number;
  readonly afterCount: number;
  readonly afterPages?: number;
  readonly retryAfterMs?: number;
  readonly resumeCursor?: string;

  constructor(input: {
    platform: Platform;
    message: string;
    status?: number;
    afterCount: number;
    afterPages?: number;
    retryAfterMs?: number;
    resumeCursor?: string;
  }) {
    super("BLOCKED", input.message, input.platform);
    this.status = input.status;
    this.afterCount = input.afterCount;
    this.afterPages = input.afterPages;
    this.retryAfterMs = input.retryAfterMs;
    this.resumeCursor = input.resumeCursor;
  }
}

export class NeedsCloudError extends AdscopeError {
  readonly reason: string;

  constructor(platform: Platform, reason: string) {
    super("NEEDS_CLOUD", reason, platform);
    this.reason = reason;
  }
}

export class NotFoundError extends AdscopeError {
  constructor(platform: Platform, message: string) {
    super("NOT_FOUND", message, platform);
  }
}

export class SchemaDriftError extends AdscopeError {
  constructor(platform: Platform, message: string) {
    super("SCHEMA_DRIFT", message, platform);
  }
}

export class AuthError extends AdscopeError {
  constructor(message: string) {
    super("AUTH_REQUIRED", message);
  }
}

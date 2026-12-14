import { describe, expect, it } from "vitest";
import {
  type HintInput,
  HintPrinter,
  formatHint,
  formatSchemaDrift,
  hintsEnabled,
} from "../src/core/hints.js";
import {
  AdscopeError,
  BlockedError,
  NeedsCloudError,
  SchemaDriftError,
} from "../src/core/provider.js";

const done = (platform: "meta" | "google") =>
  ({ platform, status: "done", provider: "local" }) as const;
const linkedInBlock = {
  platform: "linkedin",
  status: "paused",
  provider: "local",
  error: new BlockedError({
    platform: "linkedin",
    message: "HTTP 429",
    status: 429,
    afterCount: 112,
    afterPages: 16,
  }),
} as const;
const tiktokWall = {
  platform: "tiktok",
  status: "paused",
  provider: "local",
  error: new NeedsCloudError("tiktok", "captcha"),
} as const;
const drift = {
  platform: "meta",
  status: "failed",
  provider: "local",
  error: new SchemaDriftError("meta", "no edges"),
} as const;

const blockedRun: HintInput = {
  platforms: [done("meta"), done("google"), linkedInBlock],
  total: 112,
  savedTo: "./ads/search-nike-2026-12-14.jsonl",
  runId: "7f3a",
};

describe("the block message", () => {
  it("matches the agreed text exactly", () => {
    expect(formatHint(blockedRun, {})).toBe(
      `! LinkedIn Ad Library stopped answering this IP (HTTP 429 after 16 pages).
  adscope paused LinkedIn instead of retrying, so your IP isn't flagged further.
  Meta and Google finished. 112 ads saved to ./ads/search-nike-2026-12-14.jsonl

  Next steps:
    Wait about 10 minutes, then:   adscope resume 7f3a
    Or finish it in the cloud:     adscope resume 7f3a --provider socialfetch
                                   (needs SOCIALFETCH_API_KEY · 100 free credits, no card:
                                    https://socialfetch.dev/integrations/adscope?utm_source=adscope&utm_medium=cli&utm_campaign=blocked-linkedin)`,
    );
  });

  it("adds the runner note only in CI", () => {
    const note = "CI runners use datacenter IPs, which ad libraries often block.";
    expect(formatHint(blockedRun, { CI: "true" })).toContain(note);
    expect(formatHint(blockedRun, {})).not.toContain(note);
  });

  it("doesn't count pages when the first request was blocked", () => {
    const error = new BlockedError({
      platform: "linkedin",
      message: "HTTP 429",
      status: 429,
      afterCount: 0,
      afterPages: 0,
    });
    const hint = formatHint({ platforms: [{ ...linkedInBlock, error }], total: 0 }, {});
    expect(hint).toContain("stopped answering this IP (HTTP 429).");
  });

  it("uses the library's own waiting time", () => {
    const error = new BlockedError({
      platform: "google",
      message: "sorry",
      afterCount: 0,
      retryAfterMs: 61_000,
    });
    const hint = formatHint({
      platforms: [{ platform: "google", status: "paused", provider: "local", error }],
      total: 0,
    });
    expect(hint).toContain("stopped answering this IP.");
    expect(hint).toContain("Wait about 2 minutes, then:");
    expect(hint).not.toContain("adscope resume");
  });
});

it("explains TikTok's captcha without a block message", () => {
  const hint = formatHint({ platforms: [done("meta"), tiktokWall], total: 3 }, { CI: "true" });
  expect(hint).toBe(
    `! TikTok's Ad Library asks for a captcha before it answers (since Nov 2026).
  adscope doesn't solve captchas. Use \`--provider socialfetch\`, or leave TikTok out with \`-p meta,google,linkedin\`.`,
  );
});

describe("when nothing is said about the cloud", () => {
  const everyText = (input: HintInput) => formatHint(input, { CI: "true" });

  it("stays quiet on success", () => {
    expect(everyText({ platforms: [done("meta")], total: 50 })).toBeUndefined();
  });

  it("stays quiet for our own bugs, and reports them as ours", () => {
    expect(everyText({ platforms: [drift], total: 0 })).toBeUndefined();
    const text = formatSchemaDrift(drift.error);
    expect(text).toContain("Meta changed its page and adscope can't read it. This is our bug:");
    expect(text).toContain("https://github.com/social-freak-ltd/adscope/issues");
    expect(text).toContain("adscope doctor");
    expect(text).not.toMatch(/cloud|socialfetch|credit|api.?key/i);
  });

  it("stays quiet for ordinary errors and for runs already in the cloud", () => {
    const error = new AdscopeError("NETWORK", "down", "meta");
    const network = { platform: "meta", status: "failed", provider: "local", error } as const;
    expect(everyText({ platforms: [network], total: 0 })).toBeUndefined();
    expect(
      everyText({ platforms: [{ ...linkedInBlock, provider: "socialfetch" }], total: 0 }),
    ).toBeUndefined();
  });
});

describe("HintPrinter", () => {
  const printer = (enabled: boolean) => {
    const written: string[] = [];
    return {
      written,
      hints: new HintPrinter({ enabled, env: {}, write: (text) => written.push(text) }),
    };
  };

  it("prints once per run, however many platforms are blocked", () => {
    const { written, hints } = printer(true);
    hints.show(blockedRun);
    hints.show({ ...blockedRun, platforms: [tiktokWall] });
    expect(written).toHaveLength(1);
  });

  it("prints nothing when silenced", () => {
    const { written, hints } = printer(false);
    hints.show(blockedRun);
    expect(written).toEqual([]);
  });

  it("is silenced by the flag or the variable", () => {
    expect(hintsEnabled(undefined, {})).toBe(true);
    expect(hintsEnabled(true, { ADSCOPE_NO_HINTS: "1" })).toBe(false);
    expect(hintsEnabled(false, {})).toBe(false);
    expect(hintsEnabled(true, { ADSCOPE_NO_HINTS: "0" })).toBe(true);
  });
});

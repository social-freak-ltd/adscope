import { platform as osPlatform, release } from "node:os";
import { defineCommand } from "citty";
import { sharedGovernor } from "../core/governor.js";
import { createHttpFetch } from "../core/http.js";
import { loadLocalProvider } from "../core/load-local.js";
import { formatTable, resolveFormat } from "../core/output.js";
import { LIBRARY_NAMES } from "../core/platform-names.js";
import type { DoctorCheckResult, Provider, RunCtx } from "../core/provider.js";
import { buildQuery } from "../core/query.js";
import type { RunSettings } from "../core/run.js";
import { VERSION } from "../core/version.js";
import { createSocialFetchProvider } from "../providers/socialfetch/index.js";
import type { Platform } from "../schema/ad.js";
import { ALL_PLATFORMS } from "../schema/query.js";
import {
  type Args,
  EXIT,
  globalArgs,
  outputArgs,
  platformArg,
  print,
  readFormat,
  readPlatforms,
  readSettings,
  withInterrupt,
} from "./shared.js";

export const doctorCommand = defineCommand({
  meta: { name: "doctor", description: "Check which libraries this connection can reach now" },
  args: { ...platformArg, format: outputArgs.format, ...globalArgs },
  async run({ args: parsed }) {
    const args = parsed as unknown as Args;
    const settings = readSettings(args);
    const platforms = readPlatforms(args) ?? [...ALL_PLATFORMS];
    const provider =
      settings.provider === "socialfetch" ? createSocialFetchProvider() : await loadLocalProvider();
    const results = await withInterrupt((signal) =>
      checkPlatforms(provider, platforms, { ...settings, signal }),
    );

    const environment = {
      adscope: VERSION,
      node: process.version,
      system: `${osPlatform()} ${release()}`,
      provider: provider.id,
      proxy: settings.proxyUrl !== undefined,
      ci: Boolean(process.env.CI),
    };
    const format = resolveFormat({ format: readFormat(args), isTty: true });
    if (format === "json" || format === "jsonl") {
      const indent = format === "json" ? 2 : undefined;
      print(`${JSON.stringify({ ...environment, platforms: results }, null, indent)}\n`);
    } else {
      const facts = [
        `adscope ${environment.adscope}`,
        `Node ${environment.node}`,
        environment.system,
        `provider ${environment.provider}`,
        environment.proxy ? "proxy on" : "no proxy",
        ...(environment.ci ? ["CI"] : []),
      ];
      print(`${facts.join(" · ")}\n\n`);
      print(
        formatTable(
          ["LIBRARY", "REACHABLE", "STATUS", "TIME", "DETAIL"],
          results.map((result) => [
            LIBRARY_NAMES[result.platform],
            result.reachable ? "yes" : "no",
            result.status === undefined ? "" : String(result.status),
            `${Math.round(result.latencyMs)} ms`,
            result.detail,
          ]),
        ),
      );
    }
    if (results.every((result) => !result.reachable)) process.exitCode = EXIT.failed;
  },
});

/** Asks each library once. A library that fails is a result here, not an error. */
export async function checkPlatforms(
  provider: Provider,
  platforms: Platform[],
  settings: RunSettings,
): Promise<DoctorCheckResult[]> {
  const http = createHttpFetch(settings);
  const isLocal = provider.id === "local";
  const ctx: RunCtx = {
    signal: settings.signal,
    proxyUrl: settings.proxyUrl,
    verbose: settings.verbose,
    apiKey: isLocal ? undefined : settings.apiKey,
    fetchImpl: isLocal ? (settings.governor ?? sharedGovernor()).wrap(http) : http,
  };
  return Promise.all(
    platforms.map(async (platform) => {
      const startedAt = Date.now();
      const result = (reachable: boolean, detail: string, status?: number) => ({
        platform,
        reachable,
        status,
        latencyMs: Date.now() - startedAt,
        detail,
      });
      try {
        const support = provider.supports(platform);
        if (support.level === "cloud-only") return result(false, support.reason);
        if (provider.doctor) return await provider.doctor(platform, ctx);
        const query = { ...buildQuery({ query: "nike" }, platform), limit: 1 };
        for await (const _ad of provider.searchAds(query, ctx)) return result(true, "search works");
        return result(true, "answered, but found no ads");
      } catch (error) {
        const status =
          error && typeof error === "object" && "status" in error ? error.status : undefined;
        return result(
          false,
          error instanceof Error ? error.message : String(error),
          typeof status === "number" ? status : undefined,
        );
      }
    }),
  );
}

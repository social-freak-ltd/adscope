import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { toAdRef } from "../core/detect.js";
import { diffAds } from "../core/diff.js";
import { formatHint, formatSchemaDrift, hintsEnabled } from "../core/hints.js";
import { readSnapshot } from "../core/output.js";
import { AdscopeError, BlockedError, NeedsCloudError, SchemaDriftError } from "../core/provider.js";
import {
  type PlatformOutcome,
  type RunSettings,
  checkSettings,
  createJobs,
  runFindAdvertisers,
  runGetAd,
  runSearch,
} from "../core/run.js";
import { VERSION } from "../core/version.js";
import { PlatformSchema } from "../schema/ad.js";
import {
  ActiveFilterSchema,
  DEFAULT_LOCAL_PLATFORMS,
  HARD_LOCAL_LIMIT_PER_PLATFORM,
  MediaFilterSchema,
} from "../schema/query.js";

const DEFAULT_LIMIT = 20;

const platforms = z
  .array(PlatformSchema)
  .min(1)
  .default([...DEFAULT_LOCAL_PLATFORMS])
  .describe("Libraries to read. TikTok can't be read locally.");

/**
 * The MCP server. Tools have no option to use the cloud: that spends the user's credits, so only
 * the user can turn it on, with `--provider` or `--fallback` when the server starts.
 */
export function createMcpServer(
  settings: RunSettings = {},
  options: { hints?: boolean } = {},
): McpServer {
  checkSettings(settings);
  const server = new McpServer({ name: "adscope", version: VERSION });
  const showHints = hintsEnabled(options.hints);
  const readOnly = { readOnlyHint: true, openWorldHint: true };

  const describe = (outcomes: PlatformOutcome[], total: number) => ({
    platforms: outcomes.map(({ platform, status, provider, count, error, advertiser }) => ({
      platform,
      status,
      provider,
      count,
      advertiser,
      error: error && explain(error),
    })),
    hint: showHints ? formatHint({ platforms: outcomes, total }) : undefined,
  });

  const fail = (error: unknown): CallToolResult => {
    const platform = error instanceof AdscopeError ? error.platform : undefined;
    const blocked = error instanceof BlockedError || error instanceof NeedsCloudError;
    const hint =
      showHints && blocked && platform
        ? formatHint({
            platforms: [{ platform, status: "paused", provider: "local", error }],
            total: 0,
          })
        : undefined;
    return { ...reply({ error: explain(error), hint }), isError: true };
  };

  server.registerTool(
    "search_ads",
    {
      title: "Search ads",
      description:
        "Search public ad libraries by keyword or advertiser name. Returns each ad's copy, media, dates, status and library link. To list one company's ads, call find_advertiser first and pass its id as advertiser_id with a single platform.",
      inputSchema: {
        query: z.string().min(1).describe("Keyword or advertiser name"),
        platforms,
        country: z
          .string()
          .optional()
          .describe("Two-letter country code or ALL. Default: US, or ALL for TikTok"),
        active: ActiveFilterSchema.default("active"),
        since: z.string().optional().describe("30d or YYYY-MM-DD"),
        until: z.string().optional().describe("YYYY-MM-DD"),
        media: z.array(MediaFilterSchema).optional(),
        advertiser_id: z.string().optional().describe("From find_advertiser. Needs one platform"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(HARD_LOCAL_LIMIT_PER_PLATFORM)
          .default(DEFAULT_LIMIT)
          .describe("Ads per platform"),
      },
      annotations: readOnly,
    },
    async (input, { signal }) => {
      try {
        if (input.advertiser_id && input.platforms.length !== 1) {
          throw new AdscopeError(
            "BAD_INPUT",
            "advertiser_id belongs to one platform. Pass just that one.",
          );
        }
        const { advertiser_id: advertiserId, platforms: wanted, ...filters } = input;
        const jobs = createJobs({ ...filters, advertiserId }, wanted, settings.provider);
        const result = await runSearch({ jobs, settings: { ...settings, signal } });
        return {
          ...reply({
            count: result.ads.length,
            ...describe(result.platforms, result.ads.length),
            creditsUsed: result.creditsUsed,
            ads: result.ads,
          }),
          isError: result.platforms.every(
            (outcome) => outcome.status !== "done" && outcome.count === 0,
          ),
        };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "get_ad",
    {
      title: "Get one ad",
      description:
        "Get one ad in full from its ad library link. An id works too when platform is given.",
      inputSchema: {
        ad: z.string().min(1).describe("Ad library link, or an ad id"),
        platform: PlatformSchema.optional().describe("Needed for an id without a link"),
      },
      annotations: readOnly,
    },
    async ({ ad, platform }, { signal }) => {
      try {
        return reply(await runGetAd(toAdRef(ad, platform), { ...settings, signal }));
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "find_advertiser",
    {
      title: "Find an advertiser",
      description:
        "Find a company in the ad libraries by name. Returns the ids that search_ads takes as advertiser_id.",
      inputSchema: { name: z.string().min(1).describe("Company or brand name"), platforms },
      annotations: readOnly,
    },
    async ({ name, platforms: wanted }, { signal }) => {
      try {
        const result = await runFindAdvertisers(name, wanted, { ...settings, signal });
        return {
          ...reply({
            advertisers: result.advertisers,
            ...describe(result.platforms, 0),
            creditsUsed: result.creditsUsed,
          }),
          isError: result.platforms.every((outcome) => outcome.status !== "done"),
        };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "diff_ads",
    {
      title: "Compare two snapshots",
      description:
        "Compare two files saved by `adscope search -o` or `adscope watch`. Returns the ads that are new, stopped or changed.",
      inputSchema: {
        old_path: z.string().min(1).describe("The earlier JSONL or JSON file"),
        new_path: z.string().min(1).describe("The later JSONL or JSON file"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ old_path, new_path }) => {
      try {
        return reply(diffAds(await readSnapshot(old_path), await readSnapshot(new_path)));
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}

/** Serves over stdio until the client disconnects. Nothing else may write to stdout. */
export async function startMcpServer(
  settings: RunSettings,
  options: { hints?: boolean } = {},
): Promise<void> {
  await createMcpServer(settings, options).connect(new StdioServerTransport());
}

function reply(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function explain(error: unknown): { code: string; message: string } {
  return {
    code: error instanceof AdscopeError ? error.code : "ERROR",
    message:
      error instanceof SchemaDriftError
        ? formatSchemaDrift(error)
        : error instanceof Error
          ? error.message
          : String(error),
  };
}

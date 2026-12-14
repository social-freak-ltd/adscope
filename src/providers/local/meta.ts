import { z } from "zod";
import { NotFoundError, type SupportInfo } from "../../core/provider.js";
import type { Advertiser, Creative, MediaItem } from "../../schema/ad.js";
import type { AdRef, SearchQuery } from "../../schema/query.js";
import type { LocalClient } from "./index.js";

export const support: SupportInfo = {
  level: "yes",
  reason: "Public, logged-out Meta Ad Library search.",
};

// Public persisted queries used by the logged-out library. Refresh these if Meta changes its queries.
const documents = {
  AdLibrarySearchPaginationQuery: "29979977288356189",
  AdLibraryFoundationRootQuery: "29060726246915927",
  useAdLibraryTypeaheadSuggestionDataSourceQuery: "9755915494515334",
};

const envelope = z.object({
  data: z
    .object({
      xfb_ad_library_is_captcha_required: z.boolean().nullish(),
      ad_library_main: z.record(z.unknown()).nullish(),
    })
    .nullish(),
  errors: z
    .array(
      z.object({
        message: z.string().optional(),
        code: z.number().optional(),
        requires_reauth: z.boolean().nullish(),
      }),
    )
    .optional(),
});

async function graphql(
  client: LocalClient,
  operation: keyof typeof documents,
  variables: object,
  field: string,
) {
  const body = new URLSearchParams({
    doc_id: documents[operation],
    variables: JSON.stringify(variables),
    fb_api_req_friendly_name: operation,
    fb_api_caller_class: "RelayModern",
    server_timestamps: "true",
    __a: "1",
  });
  const response = await client.request("https://www.facebook.com/api/graphql/", {
    method: "POST",
    headers: { "x-fb-friendly-name": operation },
    body,
  });
  // Relay streams deferred fragments as separate JSON documents. Only retain the requested branch.
  let found: unknown;
  const payload = response
    .trim()
    .replace(/^for \(;;\);/, "")
    .trim();
  const records = payload.split(/\r?\n(?=\{)/);
  for (const line of records) {
    if (!line.trim()) continue;
    const { data, errors } = client.parse(envelope, client.json(line), operation);
    if (
      data?.xfb_ad_library_is_captcha_required ||
      errors?.some(
        (e) =>
          e.requires_reauth ||
          [4, 17, 613].includes(e.code ?? -1) ||
          /log ?in|checkpoint|captcha|rate limit|temporarily blocked/i.test(e.message ?? ""),
      )
    )
      client.blocked("Meta restricted logged-out access.");
    if (data?.ad_library_main && field in data.ad_library_main) found = data.ad_library_main[field];
  }
  if (found === undefined) client.drift(field);
  return found;
}

const text = z.string().nullish();
const asset = z.object({
  original_image_url: text,
  resized_image_url: text,
  video_hd_url: text,
  video_sd_url: text,
});
const card = asset.extend({
  title: text,
  body: z.union([z.string(), z.object({ text })]).nullish(),
  cta_text: text,
  link_url: text,
  images: z.array(asset).nullish(),
  videos: z.array(asset).nullish(),
});
const rowSchema = z.object({
  ad_archive_id: z.string().min(1),
  page_id: text,
  page_name: text,
  is_active: z.boolean().nullish(),
  start_date: z.number().min(0).max(8640000000000).nullish(),
  end_date: z.number().min(0).max(8640000000000).nullish(),
  publisher_platform: z.array(z.string()).nullish(),
  snapshot: card
    .extend({
      page_id: text,
      page_name: text,
      page_profile_uri: text,
      cards: z.array(card).nullish(),
    })
    .nullish(),
});

function creative(item: z.infer<typeof card>, parent: z.infer<typeof card>): Creative {
  const media: MediaItem[] = [];
  for (const a of [item, ...(item.images ?? []), ...(item.videos ?? [])]) {
    const video = a.video_hd_url || a.video_sd_url;
    const url = video || a.original_image_url || a.resized_image_url;
    if (url && /^https?:\/\//i.test(url)) media.push({ kind: video ? "video" : "image", url });
  }
  const body = item.body ?? parent.body;
  return {
    type: media[0]?.kind === "video" ? "video" : media.length ? "image" : "text",
    media,
    headline: item.title ?? parent.title ?? undefined,
    body: typeof body === "string" ? body : (body?.text ?? undefined),
    landingUrl: item.link_url ?? parent.link_url ?? undefined,
    cta: item.cta_text ?? parent.cta_text ?? undefined,
  };
}

function mapAd(client: LocalClient, raw: unknown) {
  const row = client.parse(rowSchema, raw, "ad");
  const snap = row.snapshot;
  const id = row.page_id || snap?.page_id;
  const name = row.page_name || snap?.page_name;
  if (!id || !name) return client.drift("advertiser");
  const cards = snap?.cards;
  return client.ad(
    {
      id: row.ad_archive_id,
      libraryUrl: `https://www.facebook.com/ads/library/?id=${encodeURIComponent(row.ad_archive_id)}`,
      advertiser: { id, name, pageUrl: snap?.page_profile_uri ?? undefined },
      status: row.is_active == null ? "unknown" : row.is_active ? "active" : "inactive",
      startedAt: row.start_date ? new Date(row.start_date * 1000).toISOString() : undefined,
      endedAt:
        row.is_active === false && row.end_date
          ? new Date(row.end_date * 1000).toISOString()
          : undefined,
      creatives: snap ? (cards?.length ? cards : [snap]).map((c) => creative(c, snap)) : [],
      targeting: row.publisher_platform?.length
        ? { platforms: row.publisher_platform, countries: [] }
        : undefined,
    },
    raw,
  );
}

const base = {
  adType: "ALL",
  bylines: [],
  contentLanguages: [],
  excludedIDs: [],
  isTargetedCountry: false,
  location: null,
  publisherPlatforms: [],
  regions: [],
  sessionID: "",
  sortData: null,
  source: null,
  v: "",
  collationToken: null,
};
const connection = z.object({
  edges: z.array(z.object({ node: z.object({ collated_results: z.array(z.unknown()) }) })),
  page_info: z.object({ has_next_page: z.boolean(), end_cursor: text }),
});

export async function* search(q: SearchQuery, client: LocalClient) {
  yield* client.paginate(q, async (cursor, remaining) => {
    const data = await graphql(
      client,
      "AdLibrarySearchPaginationQuery",
      {
        ...base,
        activeStatus: q.active.toUpperCase(),
        countries: [q.country],
        first: Math.min(remaining, 30),
        cursor,
        queryString: q.advertiserId ? "" : q.query,
        searchType: q.advertiserId ? "PAGE" : "KEYWORD_UNORDERED",
        pageIDs: q.advertiserId ? [q.advertiserId] : [],
        viewAllPageID: q.advertiserId ?? "0",
        mediaType:
          q.media?.length === 1 && q.media[0] !== "text" ? q.media[0]?.toUpperCase() : "ALL",
        startDate: q.since || q.until ? { min: q.since, max: q.until } : null,
      },
      "search_results_connection",
    );
    const { edges, page_info: info } = client.parse(connection, data, "search");
    if (info.has_next_page && !info.end_cursor) client.drift("pagination");
    return {
      ads: edges.flatMap((edge) => edge.node.collated_results.map((row) => mapAd(client, row))),
      cursor: info.has_next_page ? (info.end_cursor ?? undefined) : undefined,
    };
  });
}

export async function get(ref: AdRef, client: LocalClient) {
  const data = await graphql(
    client,
    "AdLibraryFoundationRootQuery",
    {
      ...base,
      activeStatus: "ALL",
      country: "ALL",
      countries: ["ALL"],
      first: 1,
      count: 1,
      queryString: "",
      pageIDs: [],
      viewAllPageID: "0",
      searchType: "KEYWORD_UNORDERED",
      mediaType: "ALL",
      startDate: null,
      deeplinkAdID: ref.id,
      hasDeeplinkAdID: true,
      isLandingPage: false,
      fetchPageInfo: false,
      fetchSharedDisclaimers: false,
      isAboutTab: false,
      isAudienceTab: false,
    },
    "deeplink_ad_archive_result",
  );
  if (data === null) throw new NotFoundError("meta", "Meta ad not found.");
  const result = client.parse(
    z.object({ deeplink_ad_archive: z.record(z.unknown()).nullable() }),
    data,
    "detail",
  );
  if (!result.deeplink_ad_archive) throw new NotFoundError("meta", "Meta ad not found.");
  const ad = mapAd(client, result.deeplink_ad_archive);
  if (ad.id !== ref.id) client.drift("detail ID");
  return ad;
}

export async function advertisers(name: string, client: LocalClient): Promise<Advertiser[]> {
  const data = await graphql(
    client,
    "useAdLibraryTypeaheadSuggestionDataSourceQuery",
    { queryString: name, country: "US", adType: "ALL", isMobile: false },
    "typeahead_suggestions",
  );
  const pages = client.parse(
    z.object({
      page_results: z.array(
        z.object({
          page_id: z.string().min(1),
          name: z.string().min(1),
          verification: text,
          country: text,
        }),
      ),
    }),
    data,
    "advertisers",
  );
  return pages.page_results.map((p) => ({
    platform: "meta",
    id: p.page_id,
    name: p.name,
    country: p.country ?? undefined,
    pageUrl: `https://www.facebook.com/${encodeURIComponent(p.page_id)}`,
    verified: p.verification ? p.verification === "BLUE_VERIFIED" : undefined,
  }));
}

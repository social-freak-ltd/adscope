import { z } from "zod";
import { NotFoundError, type SupportInfo } from "../../core/provider.js";
import type { Advertiser, Creative, MediaItem } from "../../schema/ad.js";
import type { AdRef, SearchQuery } from "../../schema/query.js";
import type { LocalClient } from "./index.js";

const library = "https://www.linkedin.com/ad-library/";
const maxPages = 16;
export const support: SupportInfo = {
  level: "limited",
  reason: "LinkedIn publishes guest ad previews and details, usually without delivery status.",
  localNote: "Stops after 16 search pages per run, or sooner if LinkedIn limits access.",
};

const entities: Record<string, string> = {
  amp: "&",
  apos: "'",
  quot: '"',
  lt: "<",
  gt: ">",
  nbsp: " ",
  hellip: "…",
  rsquo: "’",
};
function decode(s: string) {
  return s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (original, key: string) => {
    if (!key.startsWith("#")) return entities[key] ?? original;
    const n =
      key[1]?.toLowerCase() === "x" ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : original;
  });
}

function text(s?: string) {
  return s
    ? decode(
        s
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
      ) || undefined
    : undefined;
}

function advertiser(html: string, client: LocalClient) {
  const profile = html.match(
    /href=["'](?:https:\/\/www\.linkedin\.com)?\/(company|school|showcase|in)\/([^"'/?#]+)/i,
  );
  const name =
    text(
      html.match(
        /data-tracking-control-name="ad_library_(?:ad_preview_advertiser|about_ad_advertiser)"[^>]*>([\s\S]*?)<\/a>/,
      )?.[1],
    ) ??
    text(html.match(/aria-label="([^"]+), [^,"]+, View details"/i)?.[1]) ??
    text(html.match(/<div class="block text-md [^"]*font-bold[^"]*"[^>]*>([^<]*)<\/div>/)?.[1]);
  if (!name) return client.drift("advertiser");
  // Guest previews typically expose only a name. LinkedIn accepts it as accountOwner.
  return {
    id: profile?.[2] ?? name,
    name,
    pageUrl: profile ? `https://www.linkedin.com/${profile[1]}/${profile[2]}` : undefined,
  };
}

function creative(html: string): Creative {
  const body = text(
    html.match(/<p[^>]+class="[^"]*commentary__content[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1],
  );
  const headline = text(html.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1]);
  const cta = text(
    html.match(
      /data-tracking-control-name="ad_library_ad_detail_cta"[^>]*>([\s\S]*?)<\/button>/i,
    )?.[1],
  );
  const media: MediaItem[] = [];
  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    if (!tag.includes("ad-preview__dynamic-dimensions-image")) continue;
    const url = tag.match(/(?:data-delayed-url|src)=["'](https?:\/\/[^"']+)/i)?.[1];
    if (url) media.push({ url: decode(url), kind: "image" });
  }
  const format = html.match(/data-creative-type="([^"]+)"/)?.[1] ?? "";
  const type = format.includes("VIDEO")
    ? "video"
    : format.includes("CAROUSEL")
      ? "carousel"
      : media.length
        ? "image"
        : body || headline
          ? "text"
          : "unknown";
  return { type, body, headline, cta, media };
}

function mapAd(html: string, id: string, client: LocalClient) {
  const variants = html.split(/<div class="ad-preview-variant\b[^"]*"/).slice(1);
  return client.ad(
    {
      id,
      libraryUrl: `${library}detail/${encodeURIComponent(id)}`,
      advertiser: advertiser(html, client),
      status: "unknown",
      creatives: (variants.length ? variants : [html]).map(creative),
    },
    html,
  );
}

async function load(client: LocalClient, params: URLSearchParams, cursor?: string) {
  const path = cursor ? "searchPaginationFragment" : "search";
  if (cursor) params.set("paginationToken", cursor);
  const html = await client.request(`${library}${path}?${params}`, {
    headers: { "accept-language": "en-US,en;q=0.9" },
  });
  const metadata = html.match(
    /<code\b[^>]*id="paginationMetadata"[^>]*>\s*<!--([\s\S]*?)-->/i,
  )?.[1];
  const items = html.split(/(?=<li\b[^>]*class="search-result-item\b)/i).slice(1);
  if (
    !items.length &&
    !/no[- ](?:search[- ])?results|no ads (?:found|match)/i.test(html) &&
    !metadata
  )
    client.drift("search");
  const ads = items.map((item) => {
    const fragment = item.slice(0, item.lastIndexOf("</li>") + 5);
    const id = fragment.match(/\/ad-library\/detail\/(\d+)/)?.[1];
    if (!id) return client.drift("ad link");
    return mapAd(fragment, id, client);
  });
  if (!metadata) return { ads };
  const page = client.parse(
    z.object({ isLastPage: z.boolean(), paginationToken: z.string().nullish() }),
    client.json(metadata),
    "pagination",
  );
  if (!page.isLastPage && !page.paginationToken) client.drift("pagination token");
  return { ads, cursor: page.isLastPage ? undefined : (page.paginationToken ?? undefined) };
}

export async function* search(q: SearchQuery, client: LocalClient) {
  const params = new URLSearchParams({ countries: q.country });
  if (q.advertiserId) params.set("accountOwner", q.advertiserId);
  else params.set("keyword", q.query);
  if (q.since || q.until) params.set("dateOption", "custom-date-range");
  if (q.since) params.set("startdate", q.since);
  if (q.until) params.set("enddate", q.until);
  yield* client.paginate(
    q,
    async (cursor) => {
      const page = await load(client, params, cursor);
      // accountOwner performs a substring search, even for a chosen advertiser.
      const selected = q.advertiserId?.toLowerCase();
      if (selected)
        page.ads = page.ads.filter(
          ({ advertiser }) =>
            advertiser.id.toLowerCase() === selected || advertiser.name.toLowerCase() === selected,
        );
      return page;
    },
    maxPages,
  );
}

export async function get(ref: AdRef, client: LocalClient) {
  const html = await client.request(`${library}detail/${encodeURIComponent(ref.id)}`, {
    headers: { "accept-language": "en-US,en;q=0.9" },
  });
  if (/ad (?:is no longer available|not found)/i.test(html))
    throw new NotFoundError("linkedin", "LinkedIn ad not found.");
  const start = html.indexOf('<div class="ad-preview');
  if (start < 0) return client.drift("detail");
  return mapAd(html.slice(start).split("</main>")[0] ?? "", ref.id, client);
}

export async function advertisers(name: string, client: LocalClient): Promise<Advertiser[]> {
  const { ads } = await load(client, new URLSearchParams({ accountOwner: name, countries: "ALL" }));
  const unique = new Map<string, Advertiser>();
  for (const { advertiser } of ads)
    unique.set(advertiser.id, { ...advertiser, platform: "linkedin" });
  return [...unique.values()];
}

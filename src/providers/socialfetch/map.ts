import type { Ad, AdStatus, Advertiser, Creative, MediaItem, Platform } from "../../schema/ad.js";
import type { ActiveFilter } from "../../schema/query.js";

// The response shapes below follow the public API reference. The API sends null for a missing
// value, and adscope leaves the field out: a missing number is never turned into a zero.
type Maybe<T> = T | null | undefined;

export interface MapOptions {
  fetchedAt: string;
  includeRaw?: boolean;
  /** The status the API was asked to filter by, for libraries whose ads don't state one. */
  requestedStatus?: ActiveFilter;
}

interface MetaAd {
  id: string;
  url?: Maybe<string>;
  page?: Maybe<{ id?: Maybe<string>; name?: Maybe<string>; url?: Maybe<string> }>;
  isActive?: Maybe<boolean>;
  publisherPlatforms?: Maybe<string[]>;
  startedAt?: Maybe<string>;
  endedAt?: Maybe<string>;
  countries?: Maybe<string[]>;
  spend?: Maybe<{ amount?: Maybe<string>; currency?: Maybe<string> }>;
  creative?: Maybe<{
    bodyText?: Maybe<string>;
    title?: Maybe<string>;
    linkUrl?: Maybe<string>;
    callToAction?: Maybe<string>;
    displayFormat?: Maybe<string>;
    images?: Maybe<
      { url?: Maybe<string>; resizedUrl?: Maybe<string>; width?: number; height?: number }[]
    >;
    videos?: Maybe<{ hdUrl?: Maybe<string>; sdUrl?: Maybe<string> }[]>;
    cards?: Maybe<MetaCard[]>;
  }>;
  euTransparency?: Maybe<{
    totalReach?: Maybe<number>;
    ageRange?: Maybe<{ min?: Maybe<number>; max?: Maybe<number> }>;
    gender?: Maybe<string>;
    locations?: Maybe<{ name?: Maybe<string>; isExcluded?: Maybe<boolean> }[]>;
  }>;
}

interface MetaCard {
  title?: Maybe<string>;
  body?: Maybe<string>;
  linkUrl?: Maybe<string>;
  imageUrl?: Maybe<string>;
  videoUrl?: Maybe<string>;
}

export interface MetaCompany {
  pageId: string;
  name: string;
  verification?: Maybe<string>;
  country?: Maybe<string>;
  pageAlias?: Maybe<string>;
}

interface GoogleAd {
  advertiserId?: Maybe<string>;
  creativeId: string;
  advertiserName?: Maybe<string>;
  domain?: Maybe<string>;
  format?: Maybe<string>;
  adUrl?: Maybe<string>;
  url?: Maybe<string>;
  imageUrl?: Maybe<string>;
  firstShown?: Maybe<string>;
  lastShown?: Maybe<string>;
  creativeRegions?: Maybe<{ regionCode?: Maybe<string>; regionName?: Maybe<string> }[]>;
  targeting?: Maybe<{
    age?: Maybe<{ included?: Maybe<string[]> }>;
    gender?: Maybe<{ included?: Maybe<string[]> }>;
  }>;
  variations?: Maybe<
    {
      destinationUrl?: Maybe<string>;
      headline?: Maybe<string>;
      description?: Maybe<string>;
      allText?: Maybe<string>;
      imageUrl?: Maybe<string>;
      images?: Maybe<string[]>;
      youtubeUrl?: Maybe<string>;
    }[]
  >;
}

export interface GoogleAdvertiser {
  advertiserId: string;
  name: string;
  region?: Maybe<string>;
  adsEstimate?: Maybe<number>;
}

interface LinkedInAd {
  id: string;
  url?: Maybe<string>;
  description?: Maybe<string>;
  headline?: Maybe<string>;
  adType?: Maybe<string>;
  creativeType?: Maybe<string>;
  poster?: Maybe<string>;
  advertiser?: Maybe<{ name?: Maybe<string>; pageUrl?: Maybe<string> }>;
  targeting?: Maybe<{ location?: Maybe<string> }>;
  creative?: Maybe<{
    imageUrl?: Maybe<string>;
    videoUrl?: Maybe<string>;
    carouselImageUrls?: Maybe<string[]>;
    cta?: Maybe<string>;
    destinationUrl?: Maybe<string>;
  }>;
  duration?: Maybe<{ startedAt?: Maybe<string>; endedAt?: Maybe<string> }>;
}

interface TikTokVideo {
  width?: Maybe<number>;
  height?: Maybe<number>;
  urls?: Maybe<Record<string, Maybe<string>>>;
}

interface TikTokAd {
  id: string;
  title?: Maybe<string>;
  brandName?: Maybe<string>;
  advertiserBusinessId?: Maybe<string>;
  url?: Maybe<string>;
  firstShownAt?: Maybe<string>;
  lastShownAt?: Maybe<string>;
  estimatedAudience?: Maybe<string>;
  format?: Maybe<string>;
  video?: Maybe<TikTokVideo>;
  videos?: Maybe<TikTokVideo[]>;
  imageUrls?: Maybe<string[]>;
  landingPageUrl?: Maybe<string>;
  countries?: Maybe<string[]>;
  targeting?: Maybe<{
    countries?: Maybe<
      { country?: Maybe<string>; ageRanges?: Maybe<string[]>; genders?: Maybe<string[]> }[]
    >;
  }>;
}

export function fromMetaAd(ad: MetaAd, options: MapOptions): Ad {
  const status: AdStatus =
    ad.isActive === true ? "active" : ad.isActive === false ? "inactive" : "unknown";
  const eu = ad.euTransparency;
  const locations = (eu?.locations ?? [])
    .filter((location) => !location.isExcluded)
    .map((location) => location.name);
  const reach = number(eu?.totalReach);
  const spend = parseRange(ad.spend?.amount);

  return build("meta", ad, options, {
    id: ad.id,
    libraryUrl:
      link(ad.url) ?? `https://www.facebook.com/ads/library/?id=${encodeURIComponent(ad.id)}`,
    advertiser: advertiserOf(ad.page?.id, ad.page?.name, ad.page?.url),
    status,
    startedAt: text(ad.startedAt),
    // Meta also sends an end date for running ads: the last day it has data for.
    endedAt: status === "active" ? undefined : text(ad.endedAt),
    creatives: metaCreatives(ad.creative),
    targeting: targeting({
      countries: [...(ad.countries ?? []), ...locations],
      ageMin: number(eu?.ageRange?.min),
      ageMax: number(eu?.ageRange?.max),
      genders: text(eu?.gender) ? [(eu?.gender ?? "").toLowerCase()] : undefined,
      platforms: ad.publisherPlatforms?.map((name) => name.toLowerCase()),
    }),
    reach: reach === undefined ? undefined : { lower: reach, upper: reach, region: "EU" },
    spend: spend && { ...spend, currency: text(ad.spend?.currency) },
  });
}

function metaCreatives(creative: MetaAd["creative"]): Creative[] {
  if (!creative) return [];
  const shared = {
    headline: text(creative.title),
    body: text(creative.bodyText),
    cta: text(creative.callToAction),
    landingUrl: text(creative.linkUrl),
  };
  const cardMedia = (card: MetaCard) =>
    media([
      ["video", card.videoUrl],
      ["image", card.videoUrl ? undefined : card.imageUrl],
    ]);
  const cards = creative.cards ?? [];
  const isCarousel = /carousel/i.test(creative.displayFormat ?? "");

  if (cards.length > 0 && !isCarousel) {
    // Outside a carousel, the cards are separate versions of the same ad.
    return cards.map((card) => {
      const items = cardMedia(card);
      return {
        type: typeOf(items),
        headline: text(card.title) ?? shared.headline,
        body: text(card.body) ?? shared.body,
        cta: shared.cta,
        landingUrl: text(card.linkUrl) ?? shared.landingUrl,
        media: items,
      };
    });
  }

  const items = [
    ...(creative.videos ?? []).flatMap((video) => media([["video", video.hdUrl ?? video.sdUrl]])),
    ...(creative.images ?? []).flatMap((image) =>
      media([["image", image.url ?? image.resizedUrl, image.width, image.height]]),
    ),
    ...cards.flatMap(cardMedia),
  ];
  const firstCard = cards[0];
  return [
    {
      type: isCarousel ? "carousel" : typeOf(items, Boolean(shared.headline ?? shared.body)),
      headline: shared.headline ?? text(firstCard?.title),
      body: shared.body ?? text(firstCard?.body),
      cta: shared.cta,
      landingUrl: shared.landingUrl ?? text(firstCard?.linkUrl),
      media: items,
    },
  ];
}

export function fromMetaCompany(company: MetaCompany): Advertiser {
  const verification = text(company.verification);
  return {
    id: company.pageId,
    name: company.name || company.pageId,
    platform: "meta",
    pageUrl: `https://www.facebook.com/${company.pageAlias || company.pageId}`,
    verified:
      verification === undefined ? undefined : /^(blue_|gray_)?verified$/i.test(verification),
    country: text(company.country),
  };
}

// Google reports impressions, not people reached, so its numbers stay in `raw`.
export function fromGoogleAd(ad: GoogleAd, options: MapOptions): Ad {
  const id = ad.creativeId;
  const status = statusFromLastShown(ad.lastShown, options.fetchedAt);
  const format = ad.format?.toLowerCase();
  const creatives = (ad.variations ?? []).map((variation): Creative => {
    const images = variation.images?.length ? variation.images : [variation.imageUrl];
    const items = media([
      ["video", variation.youtubeUrl],
      ...images.map((url): MediaInput => ["image", url]),
    ]);
    return {
      type: format === "image" || format === "video" || format === "text" ? format : typeOf(items),
      headline: text(variation.headline),
      body: text(variation.description) ?? text(variation.allText),
      landingUrl: text(variation.destinationUrl),
      media: items,
    };
  });
  if (creatives.length === 0 && ad.imageUrl) {
    const items = media([["image", ad.imageUrl]]);
    const type = format === "video" || format === "text" ? format : "image";
    creatives.push({ type, media: items });
  }
  const ages = ageBounds(ad.targeting?.age?.included);
  const genders = ad.targeting?.gender?.included?.map((gender) => gender.toLowerCase());

  return build("google", ad, options, {
    id,
    libraryUrl:
      link(ad.adUrl) ??
      link(ad.url) ??
      `https://adstransparency.google.com/advertiser/${ad.advertiserId}/creative/${id}`,
    advertiser: advertiserOf(ad.advertiserId, ad.advertiserName ?? ad.domain),
    status,
    startedAt: text(ad.firstShown),
    endedAt: status === "inactive" ? text(ad.lastShown) : undefined,
    creatives,
    targeting: targeting({
      countries: (ad.creativeRegions ?? []).map((region) => region.regionCode ?? region.regionName),
      ...ages,
      genders: genders?.length ? genders : undefined,
    }),
  });
}

export function fromGoogleAdvertiser(advertiser: GoogleAdvertiser): Advertiser {
  return {
    id: advertiser.advertiserId,
    name: advertiser.name || advertiser.advertiserId,
    platform: "google",
    pageUrl: `https://adstransparency.google.com/advertiser/${advertiser.advertiserId}`,
    country: text(advertiser.region),
    adCount: number(advertiser.adsEstimate),
  };
}

export function fromLinkedInAd(ad: LinkedInAd, options: MapOptions): Ad {
  const status = statusFromLastShown(ad.duration?.endedAt, options.fetchedAt);
  const creative = ad.creative;
  const carousel = creative?.carouselImageUrls ?? [];
  const items = media([
    ["video", creative?.videoUrl],
    ...(carousel.length > 0 ? carousel : [creative?.imageUrl]).map(
      (url): MediaInput => ["image", url],
    ),
  ]);
  const kind = `${ad.adType ?? ""} ${ad.creativeType ?? ""}`.toLowerCase();
  const type = kind.includes("carousel")
    ? "carousel"
    : kind.includes("video")
      ? "video"
      : typeOf(items, /text/.test(kind));

  return build("linkedin", ad, options, {
    id: ad.id,
    libraryUrl: link(ad.url) ?? `https://www.linkedin.com/ad-library/detail/${ad.id}`,
    advertiser: linkedInAdvertiser(ad),
    status,
    startedAt: text(ad.duration?.startedAt),
    endedAt: status === "inactive" ? text(ad.duration?.endedAt) : undefined,
    creatives: [
      {
        type,
        headline: text(ad.headline),
        body: text(ad.description),
        cta: text(creative?.cta),
        landingUrl: text(creative?.destinationUrl),
        media: items,
      },
    ],
    targeting: targeting({ countries: includedLocations(ad.targeting?.location) }),
  });
}

/** The company id from its page link, which is what the search accepts. The name if there's none. */
export function linkedInAdvertiser(input: unknown): Ad["advertiser"] {
  const ad = input as LinkedInAd;
  const pageUrl = text(ad.advertiser?.pageUrl);
  const id = pageUrl && /\/company\/([^/?#]+)/.exec(pageUrl)?.[1];
  return advertiserOf(id, ad.advertiser?.name ?? ad.poster, pageUrl);
}

export function fromTikTokAd(ad: TikTokAd, options: MapOptions): Ad {
  // TikTok filters by status but its ads don't state one, so a filtered search settles it.
  const requested = options.requestedStatus;
  const status: AdStatus =
    requested === "active" || requested === "inactive"
      ? requested
      : statusFromLastShown(ad.lastShownAt, options.fetchedAt);
  const videos = ad.videos?.length ? ad.videos : ad.video ? [ad.video] : [];
  const items = media([
    ...videos.map((video): MediaInput => {
      const { p1080, p720, p540, p480, p360 } = video.urls ?? {};
      return ["video", p1080 ?? p720 ?? p540 ?? p480 ?? p360, video.width, video.height];
    }),
    ...(ad.imageUrls ?? []).map((url): MediaInput => ["image", url]),
  ]);
  const type =
    ad.format === "video"
      ? "video"
      : (ad.imageUrls?.length ?? 0) > 1
        ? "carousel"
        : typeOf(items, Boolean(ad.title) && ad.format !== "images");
  const targeted = ad.targeting?.countries ?? [];
  const genders = [...new Set(targeted.flatMap((country) => country.genders ?? []))];

  return build("tiktok", ad, options, {
    id: ad.id,
    libraryUrl:
      link(ad.url) ?? `https://library.tiktok.com/ads/detail/?ad_id=${encodeURIComponent(ad.id)}`,
    advertiser: advertiserOf(ad.advertiserBusinessId, ad.brandName),
    status,
    startedAt: text(ad.firstShownAt),
    endedAt: status === "inactive" ? text(ad.lastShownAt) : undefined,
    creatives: [{ type, body: text(ad.title), landingUrl: text(ad.landingPageUrl), media: items }],
    targeting: targeting({
      countries: targeted.length ? targeted.map((item) => item.country) : (ad.countries ?? []),
      ...ageBounds(targeted.flatMap((country) => country.ageRanges ?? [])),
      genders: genders.length ? genders : undefined,
    }),
    reach: parseRange(ad.estimatedAudience),
  });
}

/**
 * Google, LinkedIn and TikTok say when an ad was last shown, not whether it is running. They
 * report a day or two late, so anything in between stays unknown.
 */
export function statusFromLastShown(lastShown: Maybe<string>, now: string): AdStatus {
  const shown = lastShown ? Date.parse(lastShown) : Number.NaN;
  if (Number.isNaN(shown)) return "unknown";
  const days = (Date.parse(now) - shown) / 86_400_000;
  if (days <= 3) return "active";
  return days > 7 ? "inactive" : "unknown";
}

/** Reads bands such as "5K-10K", "$100 - $499", "<1k" and "1M+". */
export function parseRange(value: Maybe<string>): { lower?: number; upper?: number } | undefined {
  if (!value) return undefined;
  const numbers = [...value.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([kmb])?/gi)].map((match) => {
    const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase() ?? ""] ?? 1;
    return Math.round(Number((match[1] ?? "").replaceAll(",", "")) * scale);
  });
  const [first, second] = numbers;
  if (first === undefined || numbers.length > 2) return undefined;
  if (second !== undefined) return { lower: first, upper: second };
  if (/^\s*(<|less than|under|up to)/i.test(value)) return { upper: first };
  if (/(\+|^\s*>|^\s*(more than|over))/i.test(value)) return { lower: first };
  return { lower: first, upper: first };
}

type Fields = Pick<Ad, "id" | "libraryUrl" | "advertiser" | "status" | "creatives"> &
  Partial<Pick<Ad, "startedAt" | "endedAt" | "targeting" | "reach" | "spend">>;

function build(platform: Platform, raw: unknown, options: MapOptions, fields: Fields): Ad {
  if (!fields.id) throw new TypeError("ad without an id");
  const ad: Ad = {
    ...fields,
    platform,
    firstSeenAt: options.fetchedAt,
    lastSeenAt: options.fetchedAt,
    source: { provider: "socialfetch", fetchedAt: options.fetchedAt, schemaVersion: 1 },
  };
  if (options.includeRaw) ad.raw = raw;
  return withoutUndefined(ad);
}

/** Drops empty fields at every level, so the JSON and the object agree on what is missing. */
function withoutUndefined<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutUndefined) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, key === "raw" ? item : withoutUndefined(item)]),
  ) as T;
}

/** The schema needs an id and a name. When the library gives only one, it stands in for both. */
function advertiserOf(
  id: Maybe<string>,
  name: Maybe<string>,
  pageUrl?: Maybe<string>,
): Ad["advertiser"] {
  const known = text(id) ?? text(name) ?? "unknown";
  return { id: known, name: text(name) ?? known, pageUrl: text(pageUrl) };
}

function targeting(input: {
  countries: Maybe<string>[];
  ageMin?: number;
  ageMax?: number;
  genders?: string[];
  platforms?: string[];
}): Ad["targeting"] {
  const countries = [...new Set(input.countries.map(text).filter((name) => name !== undefined))];
  const platforms = input.platforms?.length ? input.platforms : undefined;
  const { ageMin, ageMax, genders } = input;
  if (countries.length === 0 && [ageMin, ageMax, genders, platforms].every((v) => v === undefined))
    return undefined;
  return { countries, ageMin, ageMax, genders, platforms };
}

/** "18-24" and "55+" become the youngest and oldest age. No upper age when a band is open. */
function ageBounds(ranges: Maybe<string[]>): { ageMin?: number; ageMax?: number } {
  const bands = (ranges ?? []).flatMap((range) => {
    const match = /^(\d+)\s*(?:-\s*(\d+)|\+)?$/.exec(range.trim());
    return match ? [{ min: Number(match[1]), max: match[2] ? Number(match[2]) : undefined }] : [];
  });
  if (bands.length === 0) return {};
  const isOpen = bands.some((band) => band.max === undefined);
  return {
    ageMin: Math.min(...bands.map((band) => band.min)),
    ageMax: isOpen ? undefined : Math.max(...bands.map((band) => band.max ?? 0)),
  };
}

/** LinkedIn writes "Targeting includes Portugal, Spain". Exclusions aren't countries targeted. */
function includedLocations(value: Maybe<string>): string[] {
  const names = /^targeting includes (.+)$/i.exec(value?.trim() ?? "")?.[1];
  return names ? names.split(/,\s*|\s+and\s+/).filter(Boolean) : [];
}

type MediaInput = [MediaItem["kind"], Maybe<string>, Maybe<number>?, Maybe<number>?];

function media(items: MediaInput[]): MediaItem[] {
  return items.flatMap(([kind, value, width, height]) => {
    const url = link(value);
    return url ? [{ url, kind, width: size(width), height: size(height) }] : [];
  });
}

function typeOf(items: MediaItem[], hasText = false): Creative["type"] {
  if (items.some((item) => item.kind === "video")) return "video";
  if (items.some((item) => item.kind === "image")) return "image";
  return hasText ? "text" : "unknown";
}

function text(value: Maybe<string>): string | undefined {
  return value?.trim() ? value : undefined;
}

function number(value: Maybe<number>): number | undefined {
  return typeof value === "number" && value >= 0 ? value : undefined;
}

function size(value: Maybe<number>): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function link(value: Maybe<string>): string | undefined {
  return value && /^https?:\/\//i.test(value) && URL.canParse(value) ? value : undefined;
}

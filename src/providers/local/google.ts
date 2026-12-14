import { z } from "zod";
import { AdscopeError, NotFoundError, type SupportInfo } from "../../core/provider.js";
import type { Advertiser, Creative, MediaItem } from "../../schema/ad.js";
import type { AdRef, SearchQuery } from "../../schema/query.js";
import type { LocalClient } from "./index.js";

export const support: SupportInfo = {
  level: "yes",
  reason:
    "Google Ads Transparency Center supports advertiser and domain searches. Activity dates do not establish current status.",
};
const origin = "https://adstransparency.google.com";

// Country criteria published by the Transparency Center in tfaaReportAppInfo.
// Keep a local index to avoid fetching the entire landing page on every search.
const regions = new Map(
  `AD2020 AE2784 AF2004 AG2028 AL2008 AM2051 AO2024 AQ2010 AR2032 AS2016 AT2040 AU2036
AZ2031 BA2070 BB2052 BD2050 BE2056 BF2854 BG2100 BH2048 BI2108 BJ2204 BN2096 BO2068
BQ2535 BR2076 BS2044 BT2064 BW2072 BY2112 BZ2084 CA2124 CC2166 CD2180 CF2140 CG2178
CH2756 CI2384 CK2184 CL2152 CM2120 CN2156 CO2170 CR2188 CV2132 CW2531 CX2162 CY2196
CZ2203 DE2276 DJ2262 DK2208 DM2212 DO2214 DZ2012 EC2218 EE2233 EG2818 ER2232 ES2724
ET2231 FI2246 FJ2242 FM2583 FR2250 GA2266 GB2826 GD2308 GE2268 GG2831 GH2288 GM2270
GN2324 GQ2226 GR2300 GS2239 GT2320 GU2316 GW2624 GY2328 HM2334 HN2340 HR2191 HT2332
HU2348 ID2360 IE2372 IL2376 IM2833 IN2356 IQ2368 IS2352 IT2380 JE2832 JM2388 JO2400
JP2392 KE2404 KG2417 KH2116 KI2296 KM2174 KN2659 KR2410 KW2414 KZ2398 LA2418 LB2422
LC2662 LI2438 LK2144 LR2430 LS2426 LT2440 LU2442 LV2428 LY2434 MA2504 MC2492 MD2498
ME2499 MF2663 MG2450 MH2584 MK2807 ML2466 MM2104 MN2496 MP2580 MR2478 MT2470 MU2480
MV2462 MW2454 MX2484 MY2458 MZ2508 NA2516 NC2540 NE2562 NF2574 NG2566 NI2558 NL2528
NO2578 NP2524 NR2520 NU2570 NZ2554 OM2512 PA2591 PE2604 PF2258 PG2598 PH2608 PK2586
PL2616 PM2666 PN2612 PT2620 PW2585 PY2600 QA2634 RO2642 RS2688 RW2646 SA2682 SB2090
SC2690 SD2736 SE2752 SG2702 SH2654 SI2705 SK2703 SL2694 SM2674 SN2686 SO2706 SR2740
SS2728 ST2678 SV2222 SX2534 SZ2748 TD2148 TF2260 TG2768 TH2764 TJ2762 TK2772 TL2626
TM2795 TN2788 TO2776 TR2792 TT2780 TV2798 TZ2834 UA2804 UG2800 UM2581 US2840 UY2858
UZ2860 VA2336 VC2670 VE2862 VN2704 VU2548 WF2876 WS2882 YE2887 ZA2710 ZM2894 ZW2716`
    .split(/\s+/)
    .map((pair) => [pair.slice(0, 2), Number(pair.slice(2))]),
);
function geo(country: string) {
  if (country === "ALL") return undefined;
  const id = regions.get(country.toUpperCase());
  if (!id)
    throw new AdscopeError(
      "UNSUPPORTED_COUNTRY",
      `Unsupported Google region: ${country}`,
      "google",
    );
  return [id];
}

async function rpc(client: LocalClient, method: string, payload: object) {
  const body = await client.request(`${origin}/anji/_/rpc/${method}?authuser=0`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return client.json(body);
}

// The public RPC serializes protobuf field numbers. An empty message represents no matches.
const str = z.string().min(1);
const suggestion = z.object({ 1: str, 2: str, 3: str.optional(), 5: z.boolean().optional() });
const advertiserUrl = (id: string) => `${origin}/advertiser/${encodeURIComponent(id)}`;

export async function advertisers(
  name: string,
  client: LocalClient,
  country = "ALL",
): Promise<Advertiser[]> {
  const response = await rpc(client, "SearchService/SearchSuggestions", {
    1: name,
    2: 10,
    4: geo(country),
  });
  const data = client.parse(
    z
      .object({
        1: z
          .array(z.union([z.object({ 1: suggestion }), z.object({ 2: z.object({ 1: str }) })]))
          .optional(),
        3: z.string().optional(),
      })
      .strict(),
    response,
    "advertisers",
  );
  return (data[1] ?? []).flatMap((item) => {
    if (!("1" in item)) return [];
    const a = item[1];
    return [
      {
        platform: "google" as const,
        id: a[2],
        name: a[1],
        country: a[3],
        verified: a[5] === true ? false : undefined,
        pageUrl: advertiserUrl(a[2]),
      },
    ];
  });
}

const count = z
  .union([z.string().regex(/^\d+$/), z.number().int().nonnegative()])
  .transform(Number);
const timestamp = z.object({ 1: count.refine((value) => value <= 8640000000000) });
const variation = z.object({
  3: z.object({ 2: z.string().optional() }).optional(),
  9: z.array(z.object({ 1: str })).optional(),
});
const preview = z.object({
  1: str,
  2: str,
  3: variation.optional(),
  4: z.number().optional(),
  6: timestamp.optional(),
  7: timestamp.optional(),
  8: count.optional(),
  9: count.optional(),
  12: str,
  16: z.boolean().optional(),
});
const detail = z.object({
  1: str,
  2: str,
  3: timestamp.optional(),
  4: timestamp.optional(),
  5: z.array(variation).optional(),
  7: z.array(str).optional(),
  8: z.number().optional(),
  9: count.optional(),
  10: count.optional(),
  22: z.object({ 1: str.optional() }).optional(),
});
const formats = { text: 1, image: 2, video: 3 };

function creative(format: number | undefined, v?: z.infer<typeof variation>): Creative {
  const media: MediaItem[] = [];
  // Only expose actual images. Do not run scripts or fetch third-party preview frames.
  for (const match of v?.[3]?.[2]?.matchAll(/<img\b[^>]*\bsrc=["'](https?:\/\/[^"']+)["']/gi) ??
    []) {
    if (match[1]) media.push({ url: match[1].replaceAll("&amp;", "&"), kind: "image" });
  }
  return {
    type: format === 1 ? "text" : format === 2 ? "image" : format === 3 ? "video" : "unknown",
    media,
    landingUrl: v?.[9]?.[0]?.[1],
  };
}

function mapPreview(
  client: LocalClient,
  p: z.infer<typeof preview>,
  raw: unknown,
  variants?: z.infer<typeof variation>[],
  countries?: string[],
) {
  const pageUrl = advertiserUrl(p[1]);
  return client.ad(
    {
      id: p[2],
      libraryUrl: `${pageUrl}/creative/${encodeURIComponent(p[2])}`,
      advertiser: {
        id: p[1],
        name: p[12],
        pageUrl,
        verified: p[16] === undefined ? undefined : !p[16],
      },
      status: "unknown",
      startedAt: p[6] ? new Date(p[6][1] * 1000).toISOString() : undefined,
      endedAt: p[7] ? new Date(p[7][1] * 1000).toISOString() : undefined,
      creatives: (variants?.length ? variants : [p[3]]).map((v) => creative(p[4], v)),
      reach: p[8] !== undefined || p[9] !== undefined ? { lower: p[8], upper: p[9] } : undefined,
      targeting: countries?.length ? { countries } : undefined,
    },
    raw,
  );
}

export async function* search(q: SearchQuery, client: LocalClient) {
  const domain = /^(?:[\w-]+\.)+[a-z]{2,}$/i.test(q.query) ? q.query : undefined;
  const id = q.advertiserId ?? (/^AR\d+$/.test(q.query) ? q.query : undefined);
  const ids = id
    ? [id]
    : domain
      ? []
      : (await advertisers(q.query, client, q.country)).map((a) => a.id);
  if (!ids.length && !domain) return;
  const filters = {
    13: ids.length ? { 1: ids } : undefined,
    12: !ids.length && domain ? { 1: domain } : undefined,
    8: geo(q.country),
    4: q.media?.length === 1 && q.media[0] ? formats[q.media[0]] : undefined,
    6: q.since ? Number(q.since.replaceAll("-", "")) : undefined,
    7: q.until ? Number(q.until.replaceAll("-", "")) : undefined,
  };
  yield* client.paginate(q, async (cursor, remaining) => {
    const response = await rpc(client, "SearchService/SearchCreatives", {
      2: Math.min(remaining, 40),
      3: filters,
      4: cursor,
      7: { 1: 1 },
    });
    const page = client.parse(
      z
        .object({
          1: z.array(z.unknown()).optional(),
          2: str.optional(),
          3: z.unknown().optional(),
          4: z.unknown().optional(),
          5: z.unknown().optional(),
        })
        .strict(),
      response,
      "search",
    );
    return {
      ads: (page[1] ?? []).map((raw) =>
        mapPreview(client, client.parse(preview, raw, "preview"), raw),
      ),
      cursor: page[2],
    };
  });
}

export async function get(ref: AdRef, client: LocalClient) {
  const id = ref.advertiserId ?? ref.url?.match(/\/advertiser\/(AR\d+)/)?.[1];
  if (!id)
    throw new AdscopeError(
      "ADVERTISER_REQUIRED",
      "Google requires the advertiser ID. Use the full Transparency Center ad URL.",
      "google",
    );
  const raw = await rpc(client, "LookupService/GetCreativeById", { 1: id, 2: ref.id, 5: { 1: 1 } });
  const data = client.parse(
    z.object({ 1: z.record(z.unknown()).nullish() }).strict(),
    raw,
    "detail",
  );
  if (!data[1]) throw new NotFoundError("google", "Google creative not found.");
  const ad = client.parse(detail, data[1], "creative");
  if (ad[1] !== id || ad[2] !== ref.id) client.drift("detail ID");
  let name = ad[22]?.[1];
  if (!name) {
    const advertiser = await rpc(client, "LookupService/GetAdvertiserById", { 1: id, 3: { 1: 1 } });
    name = client.parse(z.object({ 1: z.object({ 2: str }) }), advertiser, "advertiser")[1][2];
  }
  // The detail RPC uses different field numbers from the search preview.
  return mapPreview(
    client,
    { 1: id, 2: ad[2], 4: ad[8], 6: ad[3], 7: ad[4], 8: ad[9], 9: ad[10], 12: name },
    data[1],
    ad[5],
    ad[7],
  );
}

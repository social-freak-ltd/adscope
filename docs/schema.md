# Ad v1 schema

Every provider and every library returns the same shape. The source of truth is the zod schema in [`src/schema/ad.ts`](../src/schema/ad.ts). The build exports it as JSON Schema, which you can load from the package:

```ts
import schema from "adscope/schema" with { type: "json" };
```

## Rules

- **Missing means unknown.** A field the library doesn't publish is left out. adscope never invents zeros, empty ranges or default dates.
- **Ranges are ranges.** Libraries publish reach and spend as bands. adscope keeps the lower and upper bound as given; it doesn't average them.
- **Dates** are ISO 8601 strings. `firstSeenAt`, `lastSeenAt` and `source.fetchedAt` are full date-times. `startedAt` and `endedAt` are whatever precision the library publishes, often a date only.
- **`schemaVersion`** is `1`. A breaking change to this shape bumps it, and gets a major version of adscope.

## Ad

| Field | Type | Notes |
|---|---|---|
| `id` | string | The library's own ad id. Unique within a platform. |
| `platform` | `"meta"` \| `"google"` \| `"linkedin"` \| `"tiktok"` | |
| `libraryUrl` | URL | The ad's public page in the library. Give this to people so they can check the ad. |
| `advertiser.id` | string | The library's advertiser id (Meta page id, Google advertiser id, and so on). |
| `advertiser.name` | string | |
| `advertiser.pageUrl` | string, optional | |
| `advertiser.verified` | boolean, optional | Only when the library shows a verification state. |
| `status` | `"active"` \| `"inactive"` \| `"unknown"` | |
| `startedAt` | string, optional | When the library says the ad started running. |
| `endedAt` | string, optional | When the library says it stopped. Absent for active ads. |
| `firstSeenAt` | date-time | When adscope first saw this ad. For a one-off search, the fetch time. `watch` keeps the earliest value across snapshots. |
| `lastSeenAt` | date-time | When adscope last saw this ad. |
| `creatives` | Creative[] | Can be empty when the library shows no creative. |
| `targeting` | Targeting, optional | |
| `reach` | ReachRange, optional | Mostly EU ads, published under the Digital Services Act. |
| `spend` | SpendRange, optional | Mostly political and social-issue ads. |
| `source` | Source | Where and when this row came from. |
| `raw` | unknown, optional | The library's own payload, only with raw output requested. Not stable between versions. |

## Creative

| Field | Type | Notes |
|---|---|---|
| `type` | `"image"` \| `"video"` \| `"text"` \| `"carousel"` \| `"unknown"` | |
| `headline` | string, optional | |
| `body` | string, optional | The main ad text. |
| `cta` | string, optional | The call-to-action label, as shown. |
| `landingUrl` | string, optional | Where the ad links. |
| `media` | MediaItem[] | Images, videos or other files. Can be empty. |

### MediaItem

| Field | Type | Notes |
|---|---|---|
| `url` | URL | Library media URLs often expire after a few hours or days. Download what you want to keep. |
| `kind` | `"image"` \| `"video"` \| `"other"` | |
| `width` | integer, optional | |
| `height` | integer, optional | |

## Targeting

| Field | Type | Notes |
|---|---|---|
| `countries` | string[] | ISO-2 codes where the library shows the ad ran. |
| `ageMin` / `ageMax` | integer, optional | |
| `genders` | string[], optional | |
| `platforms` | string[], optional | Placements, for example `facebook`, `instagram`, `youtube`. |

## ReachRange

| Field | Type |
|---|---|
| `lower` | number, optional |
| `upper` | number, optional |
| `region` | string, optional |

## SpendRange

| Field | Type |
|---|---|
| `lower` | number, optional |
| `upper` | number, optional |
| `currency` | string, optional |

## Source

| Field | Type | Notes |
|---|---|---|
| `provider` | `"local"` \| `"socialfetch"` | Which provider fetched this row. |
| `fetchedAt` | date-time | |
| `schemaVersion` | `1` | |

## Advertiser

`adscope advertiser` and the `find_advertiser` MCP tool return advertisers in this shape:

| Field | Type | Notes |
|---|---|---|
| `id` | string | |
| `name` | string | |
| `platform` | platform, optional | |
| `pageUrl` | string, optional | |
| `verified` | boolean, optional | |
| `country` | string, optional | |
| `adCount` | integer, optional | Only when the library publishes a count. |

## Example

```json
{
  "id": "1234567890",
  "platform": "meta",
  "libraryUrl": "https://www.facebook.com/ads/library/?id=1234567890",
  "advertiser": { "id": "100000000000001", "name": "Example Running Co." },
  "status": "active",
  "startedAt": "2026-11-28",
  "firstSeenAt": "2026-12-14T09:12:03.000Z",
  "lastSeenAt": "2026-12-14T09:12:03.000Z",
  "creatives": [
    {
      "type": "video",
      "headline": "Built for winter miles",
      "body": "Grip that holds on wet roads.",
      "cta": "Shop now",
      "landingUrl": "https://example.com/winter",
      "media": [{ "url": "https://example.com/video.mp4", "kind": "video" }]
    }
  ],
  "targeting": { "countries": ["US"], "platforms": ["facebook", "instagram"] },
  "source": { "provider": "local", "fetchedAt": "2026-12-14T09:12:03.000Z", "schemaVersion": 1 }
}
```

This example is illustrative. The advertiser and ad are fictional.

# Providers

adscope has two providers behind one interface ([`src/core/provider.ts`](../src/core/provider.ts)). Both return [Ad v1](schema.md).

| Provider | Flag | Needs a key | Spends credits | Libraries |
|---|---|---|---|---|
| `local` | default | No | No | Meta, Google, LinkedIn. TikTok answers with a "needs cloud" error. |
| `socialfetch` | `--provider socialfetch` | `SOCIALFETCH_API_KEY` | Yes, only when chosen | Meta, Google, LinkedIn, TikTok |

## The local provider

The local provider reads the same public, logged-out pages and data calls that each library's own website makes in your browser. It sends no cookies and no login, and it never solves captchas.

### Meta Ad Library

- Reads the logged-out data the Ad Library page itself loads. No cookie, no token, no Meta developer account.
- Covers all ad categories the public library shows, not only the political and EU ads that Meta's official Ad Library API returns.
- Pace: 1 request every 2 seconds. A page usually takes 2 to 3 seconds.
- Pagination uses Meta's own cursor, which is the same cursor the cloud provider uses. A Meta search can move from local to cloud mid-run with no duplicates.

### Google Ads Transparency Center

- Reads the public data calls the Transparency Center site makes: advertiser search, an advertiser's creatives and single ads.
- Pace: 1 request per second.
- Works directly from a home IP. After a burst, Google may redirect to its `/sorry` page (a "unusual traffic" check). adscope treats that as a block and stops Google for the run.

### LinkedIn Ad Library

- Reads the public LinkedIn Ad Library search and ad detail pages, with no login.
- Pace: 1 request every 3 seconds.
- Measured in December 2026: about 16 pages from one IP, then HTTP 429. adscope caps LinkedIn at 16 pages per run and stops at the first 429.

### TikTok Ad Library

- TikTok has shown a captcha before the library answers since November 2026.
- adscope does not solve captchas, so the local provider returns a `NeedsCloudError` for TikTok straight away, without sending a request.
- Use `--provider socialfetch`, or leave TikTok out with `-p meta,google,linkedin`.

### Good manners (the governor)

- One request in flight per library host, paced as above.
- A hard local cap of 200 ads per library per run.
- **Stop on the first block.** An HTTP 429, a Google `/sorry` redirect, a captcha or a login wall stops that library for the run. adscope keeps what it already has and does not retry in a loop. The other libraries carry on.
- Proxies: `--proxy <url>` or `HTTPS_PROXY` is respected. adscope has no proxy rotation and won't get one.

### Errors

| Error | Meaning | What to do |
|---|---|---|
| `BlockedError` | The library stopped answering this IP (429, `/sorry`, captcha, login wall). | Wait, then `adscope resume <run-id>`. Or finish in the cloud. |
| `NeedsCloudError` | This library can't be read locally (TikTok). | `--provider socialfetch`, or leave it out. |
| `NotFoundError` | The ad or advertiser isn't in the library. | Check the id or URL. |
| `SchemaDriftError` | The library changed its page and adscope can't read it. | This is our bug. Run `adscope doctor` and [file an issue](https://github.com/social-freak-ltd/adscope/issues/new?template=library-changed.yml). |
| `AuthError` | The cloud provider was chosen without a valid key. | Set `SOCIALFETCH_API_KEY` or pass `--api-key`. |

With `--json-errors`, errors are printed as JSON. A block carries a `hint` field in place of the printed next steps; `--no-hints` drops it.

## Checkpoints and `resume`

Each run writes `.adscope/runs/<id>.json` in the working folder: the query, the cursor for each library, and how many ads it has fetched. When a library blocks, the run id is printed with the next steps.

- `adscope resume <id>` continues from the saved cursors with the local provider.
- `adscope resume <id> --provider socialfetch` continues the same run in the cloud.
- Meta continues from the exact cursor. Google and LinkedIn restart the page they stopped on, and adscope drops duplicates by ad `id`.

`.adscope/` holds only run state. Add it to `.gitignore` if you run adscope inside a repo.

## The Social Fetch provider

The `socialfetch` provider calls the public [Social Fetch API](https://www.socialfetch.dev/docs?utm_source=adscope&utm_medium=docs) at `api.socialfetch.dev` with your key in the `x-api-key` header and a `User-Agent` of `adscope/<version> (+https://github.com/social-freak-ltd/adscope)`.

It is used only when you ask:

- `--provider socialfetch` runs the whole command in the cloud.
- `--fallback socialfetch` runs locally and switches to the cloud only for a library that blocked, from the same point.
- Having `SOCIALFETCH_API_KEY` set is not consent. Without one of the two flags, adscope never calls the API.

At the end of a run that used the cloud, adscope prints the credits it used.

Endpoints it maps:

| Library | Social Fetch operations |
|---|---|
| Meta | `facebook.adLibrary.ads.search`, `facebook.adLibrary.ad.get`, `facebook.adLibrary.companies.search`, `facebook.company.ads.list` |
| Google | `google.adLibrary.advertisers.search`, `google.adLibrary.ad.get`, `google.company.ads.list` |
| LinkedIn | `linkedin.adLibrary.ads.search.list`, `linkedin.adLibrary.ad.get` |
| TikTok | `tiktok.adLibrary.ads.search.get`, `tiktok.adLibrary.ad.get` |

Responses come back as `{ data, meta }` and are mapped to Ad v1 with `source.provider: "socialfetch"`.

## Checking your connection: `adscope doctor`

`adscope doctor` sends one small request to each library and reports whether it answered, the HTTP status and how long it took. It's the first thing to run when results look empty, and the output to paste into a bug report. It never calls the cloud provider unless you pass `--provider socialfetch`.

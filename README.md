# adscope

Search Meta, Google, LinkedIn and TikTok ad libraries from your terminal or your AI agent. Free, local, no API key.

```sh
npx adscope search "nike"
```

One command, one normalised JSON shape for every library, and an MCP server so Claude, Cursor and Codex can call it too. adscope runs on your machine and talks to the public ad libraries directly. It sends nothing anywhere else.

![adscope demo](assets/demo.gif)

## What works free locally vs. cloud-only

Be clear about this before you rely on it. These are the limits we measured from a home internet connection. Run `adscope doctor` to check them from yours.

| Library | Free locally? | What to expect | Cloud (`--provider socialfetch`) |
|---|---|---|---|
| **Meta Ad Library** | Yes, no login | Reads the same logged-out page data the library's own website uses. No cookie, no token. About 2 to 3 s per page. | Yes |
| **Google Ads Transparency Center** | Yes, until a burst | Works direct. After a burst of requests Google may answer with its `/sorry` page; adscope stops there. | Yes |
| **LinkedIn Ad Library** | Yes, about 16 pages | Measured in Dec 2026: roughly 16 pages from one IP, then HTTP 429. adscope stops at the first 429. | Yes |
| **TikTok Ad Library** | **No, cloud-only** | TikTok has put the library behind a captcha since November 2026. adscope does not solve captchas. | Yes |
| Any library from **CI or a server** | Often no | Datacenter IPs (GitHub Actions, cloud VMs) get blocked far sooner than home IPs. | Yes |

`adscope platforms` prints this table for your installed version.

## Install

Requires Node.js 20 or newer.

```sh
npx adscope --help        # run without installing
npm install -g adscope    # or install the binary
```

## Quickstart

```sh
# Search Meta, Google and LinkedIn (the default) for active ads in the US
npx adscope search "nike"

# Pick libraries, country and format
adscope search "notion" -p meta,linkedin -c GB -n 20 -f json

# Every ad from one advertiser, in every library
adscope advertiser "Allbirds"

# One ad in full; the platform is read from the URL
adscope ad "https://www.facebook.com/ads/library/?id=1234567890"

# Check which libraries this IP can reach right now
adscope doctor

# Snapshot an advertiser and report new, stopped and changed ads
adscope watch "Allbirds" "On Running" --dir ./ads

# Compare two snapshots
adscope diff ./ads/old.jsonl ./ads/new.jsonl -f md

# Start the MCP server (stdio) for an AI agent
adscope mcp

# Add the agent skill to Claude Code, Cursor or Codex
npx skills add social-freak-ltd/adscope
```

A terminal gets a compact table. A pipe gets JSONL, one ad per line, so `adscope search nike | jq .advertiser.name` works.

## Commands

```
adscope search <query>            keyword or advertiser name, across libraries
  -p, --platform meta,google,linkedin,tiktok   (default: meta,google,linkedin)
  -c, --country US                (ISO-2; "ALL" where the library allows it)
      --active | --inactive | --all            (default: --active)
      --since 30d | 2026-11-01    --until <date>
      --media image,video,text
  -n, --limit 50                  (per platform; hard local cap 200 per platform per run)
  -f, --format table|json|jsonl|csv|md         (default: table on a TTY, jsonl when piped)
  -o, --out <file|dir>

adscope advertiser <name|url|id>  find one advertiser in every library, then list its ads
adscope ad <library-url|id>       one ad in full; platform detected from the URL
adscope watch <advertiser...> --dir ./ads [--every 1d]   snapshot + diff (new / stopped / changed)
adscope diff <old.jsonl> <new.jsonl> [-f md]             what changed, as a readable list
adscope resume <run-id>           carry on a run that was paused by a block
adscope doctor                    check which libraries this IP can reach right now
adscope platforms                 local support vs cloud support, with reasons
adscope mcp                       stdio MCP server

Global:
  --provider local|socialfetch    (default: local)
  --fallback socialfetch          (opt-in: on a block, continue in the cloud. Never automatic.)
  --api-key <key> | env SOCIALFETCH_API_KEY
  --proxy <url> | env HTTPS_PROXY (respected; no rotation built in)
  --no-hints | env ADSCOPE_NO_HINTS=1
  --verbose, --json-errors
```

Output formats: `table`, `json`, `jsonl`, `csv` (flattens the first creative) and `md` (a readable swipe file, see [examples/swipe-file.md](examples/swipe-file.md)).

## How adscope behaves when a library blocks you

adscope is polite by default, because your home IP is the thing at risk.

- **One request in flight per library**, with a slow pace: Meta 1 request every 2 s, Google 1 per second, LinkedIn 1 every 3 s.
- **It stops on the first block.** On the first HTTP 429, Google `/sorry` redirect, captcha or login wall, adscope stops that library, keeps the results it already has, and saves a checkpoint in `.adscope/runs/<id>.json`. It does not retry in a loop.
- **The other libraries finish.** A LinkedIn block doesn't cancel Meta or Google.
- **You decide what happens next.** Wait and run `adscope resume <run-id>`, or finish the run in the cloud (below).

If a library changes its page and adscope can't read it any more, that's our bug, not a limit. adscope says so, with a link to file an issue. See [docs/faq.md](docs/faq.md).

## MCP server

`adscope mcp` starts a stdio MCP server with four tools: `search_ads`, `get_ad`, `find_advertiser` and `diff_ads`.

Claude Desktop (`claude_desktop_config.json`) or Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "adscope": {
      "command": "npx",
      "args": ["-y", "adscope", "mcp"]
    }
  }
}
```

Claude Code:

```sh
claude mcp add adscope -- npx -y adscope mcp
```

Ready-made files: [examples/claude-desktop.json](examples/claude-desktop.json), [examples/cursor-mcp.json](examples/cursor-mcp.json).

## Agent skill

```sh
npx skills add social-freak-ltd/adscope
```

The skill ([skills/adscope/SKILL.md](skills/adscope/SKILL.md)) tells coding agents when to reach for adscope, which command fits which question, and how to handle a block without hammering the library.

## Optional: the Social Fetch cloud provider

adscope is maintained by [Social Fetch](https://www.socialfetch.dev/?utm_source=adscope&utm_medium=readme), which runs the same four ad libraries as a hosted API. You never need it for Meta, Google or LinkedIn at hobby scale. It helps when:

- you want TikTok ads,
- you hit LinkedIn's or Google's limit and want the run finished now,
- you run `watch` on a schedule from CI or a server, where datacenter IPs get blocked.

```sh
export SOCIALFETCH_API_KEY=sfk_...

# Use the cloud for this run
adscope search "nike" -p tiktok --provider socialfetch

# Run locally; only if a library blocks you, carry on in the cloud from the same point
adscope search "nike" --fallback socialfetch

# Finish a paused run in the cloud
adscope resume 7f3a --provider socialfetch
```

The rules, plainly:

- **adscope never spends a credit unless you ask for it** with `--provider socialfetch` or `--fallback socialfetch` on that command. A key in your environment is not consent.
- `--fallback` only switches after a block. It is never automatic.
- When a run used the cloud, adscope prints the credits it used at the end.
- **Zero telemetry.** No analytics, no phoning home, no update checks. The only network calls go to the ad libraries, or to `api.socialfetch.dev` when you chose the cloud provider.

## Library use

```ts
import { searchAds } from "adscope";
```

Types ship with the package. Every result is an Ad v1 object, described in [docs/schema.md](docs/schema.md). The JSON Schema is exported as `adscope/schema`.

## Docs

- [docs/schema.md](docs/schema.md): the Ad v1 shape, field by field
- [docs/providers.md](docs/providers.md): how each library is read, rate limits, checkpoints and the cloud provider
- [docs/faq.md](docs/faq.md): legality, TikTok, blocks, telemetry
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md)

## License

MIT. See [LICENSE](LICENSE).

---

Built and maintained by Social Fetch.

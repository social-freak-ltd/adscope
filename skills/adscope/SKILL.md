---
name: adscope
description: >-
  Search public ad libraries (Meta Ad Library, Google Ads Transparency Center,
  LinkedIn Ad Library, TikTok Ad Library) with the adscope CLI or MCP server.
  Use when the user asks what ads a company or competitor is running, wants a
  swipe file of ad creatives, wants to track which ads an advertiser started or
  stopped, or asks about ad copy, landing pages or ad-library data. Runs
  locally with no API key for Meta, Google and LinkedIn.
---

# adscope

adscope reads public ad libraries and returns one normalised JSON shape (Ad v1) for all of them. It runs on the user's machine. Meta, Google and LinkedIn work locally with no key. TikTok needs the optional Social Fetch cloud provider.

## When to use it

Reach for adscope when the user wants to know:

- what ads a brand or competitor is running now, or ran recently
- the copy, headlines, calls to action or landing pages in those ads
- which ads an advertiser started or stopped since last week
- whether an advertiser appears in Meta, Google, LinkedIn or TikTok's library at all
- a readable swipe file of ads for a keyword

Don't use it for organic posts, follower counts or ad performance (clicks, conversions). Ad libraries don't publish those. They publish reach ranges only for EU ads, and spend ranges only for political and social-issue ads.

## Pick the command

| The user wants | Run |
|---|---|
| Ads for a keyword or brand | `npx adscope search "<query>" -f json` |
| Every ad from one advertiser | `npx adscope advertiser "<name or url>" -f json` |
| One ad in full, from a library URL | `npx adscope ad "<url>" -f json` |
| A readable report to paste or save | add `-f md -o report.md` |
| What changed for an advertiser over time | `npx adscope watch "<advertiser>" --dir ./ads` |
| Compare two saved snapshots | `npx adscope diff old.jsonl new.jsonl -f md` |
| Why a library returns nothing | `npx adscope doctor` |
| Which libraries work locally | `npx adscope platforms` |

Useful flags for `search`:

- `-p meta,google,linkedin,tiktok` picks libraries. The default is `meta,google,linkedin`.
- `-c US` sets the country (ISO-2). `ALL` works where the library allows it.
- `--active` (default), `--inactive` or `--all`.
- `--since 30d` or `--since 2026-11-01`, and `--until <date>`.
- `--media image,video,text`.
- `-n 50` per library. Keep it small; the local cap is 200 per library per run.

Always pass `-f json` or `-f jsonl` when you'll read the output yourself. The default on a terminal is a table meant for people.

## Reading results

Each ad has `id`, `platform`, `libraryUrl`, `advertiser {id, name}`, `status`, optional `startedAt` / `endedAt`, and `creatives[]` with `headline`, `body`, `cta`, `landingUrl` and `media[]`. Fields the library doesn't publish are missing, never zero. Don't fill them in, and don't treat a missing `spend` as "no spend". Always give the user the `libraryUrl` so they can check the ad themselves.

## When a library blocks

adscope stops a library on its first block (HTTP 429, Google's `/sorry` page, a captcha or a login wall) and keeps going with the others. It saves a checkpoint and prints a run id.

Do this:

1. Report the results you did get, and say plainly which library stopped and why.
2. Tell the user the two options adscope printed: wait about 10 minutes and run `adscope resume <run-id>`, or finish in the cloud with `adscope resume <run-id> --provider socialfetch`.
3. Let the user choose.

Don't do this:

- Don't rerun the same command in a loop or with a shorter delay. That gets the user's IP flagged.
- Don't add `--provider socialfetch` or `--fallback socialfetch` yourself. Those spend the user's Social Fetch credits. Use them only when the user asked for the cloud on this task, even if `SOCIALFETCH_API_KEY` is set.
- Don't suggest proxies or captcha solvers to get around a block.

TikTok asks for a captcha locally, so `-p tiktok` without `--provider socialfetch` fails at once with a clear message. Leave TikTok out unless the user wants the cloud.

If adscope reports that a library changed its page (schema drift), that's a bug in adscope, not a block. Suggest running `adscope doctor` and filing an issue at https://github.com/social-freak-ltd/adscope/issues with the output.

In scripts, use `--json-errors` to get errors as JSON. A block then carries a `hint` field instead of the printed message. Add `--no-hints` to drop it.

## Running from CI

Ad libraries block datacenter IPs (GitHub Actions, cloud VMs) much sooner than home IPs. For a scheduled job in CI, the honest options are running it from the user's own machine, or `--provider socialfetch` with `SOCIALFETCH_API_KEY` stored as a secret. See `examples/weekly-competitor-ads.github-action.yml` in the repo.

## MCP

If the adscope MCP server is connected (`npx -y adscope mcp`), prefer its tools over the shell:

- `search_ads`: search one or more libraries
- `get_ad`: one ad by library URL or id
- `find_advertiser`: find an advertiser in each library
- `diff_ads`: compare two sets of ads

The same rules apply: no cloud provider unless the user asked, and no retrying after a block.

## Privacy

adscope sends no telemetry. Its only network calls go to the ad libraries, or to `api.socialfetch.dev` when the cloud provider was chosen.

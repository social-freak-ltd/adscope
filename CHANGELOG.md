# Changelog

All notable changes to adscope are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and adscope uses [semantic versioning](https://semver.org/). A breaking change to the Ad v1 output shape is a major version.

## [Unreleased]

## [0.1.0]

First release.

### Added

- `adscope search` across the Meta Ad Library, Google Ads Transparency Center and LinkedIn Ad Library, with no API key.
- `adscope advertiser`, `adscope ad`, `adscope watch`, `adscope diff`, `adscope resume`, `adscope doctor` and `adscope platforms`.
- `adscope mcp`: a stdio MCP server with `search_ads`, `get_ad`, `find_advertiser` and `diff_ads`.
- One output shape for every library (Ad v1), exported as JSON Schema at `adscope/schema`.
- Output as table, JSON, JSONL, CSV or a Markdown swipe file.
- Stop-on-first-block governor with paced requests per library, and checkpoints for `resume`.
- Optional Social Fetch cloud provider (`--provider socialfetch`, `--fallback socialfetch`), including TikTok. Never used unless asked for on the command.
- Agent skill: `npx skills add social-freak-ltd/adscope`.

[Unreleased]: https://github.com/social-freak-ltd/adscope/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/social-freak-ltd/adscope/releases/tag/v0.1.0

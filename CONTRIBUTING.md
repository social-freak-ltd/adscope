# Contributing to adscope

Thanks for helping. Bug reports, library fixes and small, focused pull requests are all welcome.

## Set up

Requires Node.js 20 or newer.

```sh
git clone https://github.com/social-freak-ltd/adscope.git
cd adscope
npm ci
npm run lint        # Biome format and lint
npm run typecheck   # tsc
npm test            # Vitest, offline against fixtures
npm run build       # tsup
```

Run the CLI from source with `npx tsx src/cli.ts search "nike"`.

## Ground rules

- **Tests never touch the network.** Every provider test runs against recorded fixtures in `test/fixtures/`. CI is offline, and a test that needs a live library will be rejected.
- **Record fixtures yourself, from public pages.** Capture a logged-out response from the library's own public page, trim it to what the test needs, and remove anything that isn't public ad data. Never commit cookies, tokens, API keys or responses captured while logged in.
- **Write the mapping yourself.** Don't paste code from other scrapers or closed-source tools into adscope. It's MIT, and we need to know every line can be.
- **Keep the manners.** Changes must keep the stop-on-first-block rule and the per-library pace in `src/core/governor.ts`. We won't merge retry loops after a block, proxy rotation, captcha solving or login support.
- **Missing stays missing.** If a library doesn't publish a field, leave it `undefined`. Don't add zeros or guesses.
- **No telemetry, ever.** No analytics, crash reporting or update checks.
- **One kind of change per pull request**: a fix, a feature, a refactor or a dependency bump.

## When a library changes its page

This is the most common and most useful contribution.

1. Run `adscope doctor` and the failing command with `--verbose`.
2. Record a fresh fixture of the new response.
3. Update the provider in `src/providers/local/` and its test.
4. Open a pull request that links the "Library changed" issue.

## Adding a library

Open an issue first. A new library needs a public, logged-out source that works from a home connection, and a clear line on what works locally and what doesn't, for the table in the README.

## Pull requests

- Describe what changed and why, and how you tested it.
- Add a line to `CHANGELOG.md` under "Unreleased" for anything users will notice.
- CI must pass: Biome, `tsc`, Vitest and the build.

By contributing, you agree your contribution is licensed under the MIT License, and you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

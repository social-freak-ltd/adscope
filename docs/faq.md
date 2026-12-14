# FAQ

## Is this legal?

This isn't legal advice, and the answer depends on where you are and what you do with the data. Here is what adscope does, so you can judge.

- **Ad libraries exist to be read.** Meta, Google, LinkedIn and TikTok publish their ad libraries so the public can see who is advertising and what they say. In the EU the Digital Services Act requires large platforms to keep them. adscope reads what these public pages show to anyone with a browser.
- **No login, no bypass.** adscope sends no cookies, uses no account, doesn't solve captchas and doesn't rotate proxies. When a library says stop (a 429, a `/sorry` page, a captcha, a login wall), adscope stops.
- **Small and slow by default.** One request at a time per library, a few seconds apart, and at most 200 ads per library per run.
- **Each site has its own terms.** Some restrict automated access. You're responsible for how you use adscope and the data, including copyright in ad creatives and privacy law if ads name people. If that matters for your use, ask a lawyer.

## Why is TikTok cloud-only?

Since November 2026 TikTok's Ad Library shows a captcha before it returns results. adscope doesn't solve captchas, and won't: it would mean working around a check the site put there on purpose, and it would get your IP flagged.

So locally, `-p tiktok` fails straight away with a clear message and no request. If you need TikTok ads, `--provider socialfetch` reads them through the Social Fetch API. Otherwise leave TikTok out with `-p meta,google,linkedin`.

A `--browser` mode, where a real browser opens and you solve the captcha yourself once, is planned for v1.1.

## Why does adscope stop on the first block instead of retrying?

Because the IP at risk is yours. When a library returns a 429 or a `/sorry` page, it has noticed you. Retrying in a loop turns a short pause into a longer block, and can get your home IP flagged for days, which affects your normal browsing too.

So adscope stops that library, keeps everything it already fetched, saves a checkpoint, and lets the other libraries finish. Then you choose: wait about 10 minutes and run `adscope resume <run-id>`, or finish the run in the cloud with `--provider socialfetch`.

## Does it send telemetry?

No. adscope has no analytics, no crash reporting, no update check and no phoning home. Its only network calls go to the ad libraries you asked for, or to `api.socialfetch.dev` when you chose `--provider socialfetch` or `--fallback socialfetch`. You can check this in [`src/core/http.ts`](../src/core/http.ts), where every request goes through.

## Will it spend my Social Fetch credits by itself?

No. adscope never calls the Social Fetch API unless the command you ran includes `--provider socialfetch` or `--fallback socialfetch`. A `SOCIALFETCH_API_KEY` in your environment is not enough. After a run that used the cloud, adscope prints the credits it used.

## Why does my GitHub Actions job get blocked?

CI runners and cloud servers use datacenter IP ranges, which ad libraries block much sooner than home connections. A `watch` job that works on your laptop often fails in GitHub Actions on the first request.

Your options: run the job from your own machine (cron, launchd or Task Scheduler), or use `--provider socialfetch` in CI, as in [examples/weekly-competitor-ads.github-action.yml](../examples/weekly-competitor-ads.github-action.yml). When adscope detects `CI=true` after a block, it says this in the message.

## Why not use Meta's official Ad Library API?

Meta's official API returns political and social-issue ads, plus ads shown in the EU, and needs a developer account with ID verification. The public Ad Library website shows every active ad in every country without a login. adscope reads the website's own data, so you get the same view a browser gets.

## A library returns nothing. Is it blocked or broken?

Run `adscope doctor`. It tries each library once and shows the HTTP status. A 429, `/sorry` or captcha means a block: wait and try later. A normal answer with no ads usually means the query or country has no matches. If adscope reports that a library changed its page, that's our bug: [file a "library changed" issue](https://github.com/social-freak-ltd/adscope/issues/new?template=library-changed.yml) with the doctor output.

## How fresh is the data?

As fresh as the library. adscope fetches live on every run and caches nothing between runs, except the checkpoint `resume` needs and the snapshots `watch` writes to your `--dir`.

## Is there a Python version?

Planned for v1.1 as a real port (`pip install adscope`). Until then, pipe JSONL from the CLI into Python.

## Who maintains it?

Social Fetch. We use adscope ourselves to watch ads in our market, and we run `adscope doctor` from a home connection every day so library changes get fixed quickly.

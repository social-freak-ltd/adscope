# Security policy

## Supported versions

Security fixes go into the latest released version of adscope.

## Reporting a vulnerability

Please don't open a public issue for a security problem.

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. If you can't use GitHub, email support@socialfetch.dev with "adscope security" in the subject.

Please include the adscope version, what an attacker could do, and steps to reproduce. We'll acknowledge your report within 3 working days and keep you updated until it's fixed. We're happy to credit you in the release notes if you'd like.

## Scope

In scope: the adscope CLI, MCP server and library in this repository. Examples include leaking a `SOCIALFETCH_API_KEY` into output, logs or checkpoint files; calling the cloud provider without `--provider socialfetch` or `--fallback socialfetch`; writing outside the folders you chose; and unsafe handling of data returned by a library.

Out of scope: the ad libraries themselves, and the Social Fetch API (report those to the service concerned; for Social Fetch, see https://www.socialfetch.dev/security).

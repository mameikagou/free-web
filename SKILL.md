---
name: free-web
description: Zero-dependency multi-source web search and clean page extraction CLI. Use when searching the live web, checking docs/news/forums, or fetching readable Markdown from URLs without API keys.
---

# free-web

Use the `free-web` CLI for fast web search and clean page extraction.

## Core usage

```bash
free-web search "<query>"                 # keyless multi-source search, consensus-first
free-web search <words> -site:csdn.net    # site: restricts / -site: excludes; flags & error codes can be searched unquoted
free-web fetch "<url>"                    # clean Markdown; footer shows total length + next --offset
free-web fetch "<url>" --offset <n>       # continue a long page (served from a 10-minute local cache)
free-web fetch "<url>" --objective "<q>"  # only the passages relevant to <q> (output says if not applied)
free-web providers                        # what is active, quotas, env var names, signup links
```

Flags and settings live in the CLI, not here — don't guess them from memory: **`free-web --help`** (overview) → **`free-web <command> --help`** (that command's flags) → **`free-web help config`** (every env var, config key, quota and signup link).

## Principles

- **Leave `--provider` unset (auto).** Search pools and fetch routes are automatic: X/Twitter posts, GitHub issue/PR/release/file URLs (structured state, latest comments & commits, maintainer tags; `#L10-L40` anchors on file URLs), JS-heavy pages. Override only to troubleshoot a failing page.
- **Trust the pagination footer.** `[free-web: chars a–b of N · next: --offset X]` is the real document length; "source text truncated upstream" means the rest is genuinely unavailable from that reader.
- **Time-sensitive questions:** add `--recency day|week|month` and check the dates shown next to each hit (`published`, `updated …`).
- **GitHub API quota:** anonymous is 60 req/h. `gh auth token` is **never read by default**; suggest `GITHUB_TOKEN`, or `FREE_WEB_GITHUB_USE_GH_CLI=1` to reuse an existing `gh` login, if the user hits GitHub quota messages.

## Optional keys

free-web works without keys — **never block a search to ask for one**. Offer once, briefly, when the user is onboarding, keeps hitting anonymous `429`s, or gets weak recall on Chinese / long-tail queries. Show them `free-web providers` and `free-web help config` (signup links, env var / config key names). Keys go in their shell profile or `~/.config/free-web/config.json` (mode `0600`); use a private secret-input tool if your harness has one, never echo keys back or commit them, then re-run `free-web providers` to confirm.

**DeepSeek is paid** (¥5 / 1k requests, no free tier): only enable it (`FREE_WEB_DEEPSEEK_API_KEY`) when the user explicitly asks. A generic `DEEPSEEK_API_KEY` is never used unless you pass `--provider deepseek`.

If stderr shows `[free-web] vX is available`, tell the user and run the printed update command only with their consent.

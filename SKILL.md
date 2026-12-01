---
name: oh-my-search
description: Zero-dependency multi-source web search and clean page extraction CLI & MCP toolkit (`oh-my-search` / `oms`). Use when searching the live web, checking docs/news/forums, or fetching readable Markdown from URLs without API keys.
---

# oh-my-search

Use `oh-my-search` (short alias: `oms`; legacy alias: `free-web`) for fast multi-source web search and clean page extraction.

## Core usage

```bash
oms search "<query>"                 # keyless multi-source search, consensus-first
oms search <words> -site:csdn.net    # site: restricts / -site: excludes; flags & error codes work unquoted
oms fetch "<url>"                    # clean Markdown; footer shows total length + next --offset
oms fetch "<url>" --offset <n>       # continue a long page (served from a 10-minute local cache)
oms fetch "<url>" --objective "<q>"  # relevant passages only (remote or local zero-dep BM25; output says if not applied)
oms providers                        # active providers, quotas, env var names, signup links
oms update --check                   # check for newer releases on GitHub
```

Flags and settings live in the CLI, not here — don't guess them from memory: **`oms --help`** (overview) → **`oms <command> --help`** (that command's flags) → **`oms help config`** (every env var, config key, quota and signup link). For MCP clients, use the decoupled **`oh-my-search-mcp`** (`@oh-my-search/mcp`) stdio server.

## Principles

- **Leave `--provider` unset (auto).** Search pools and fetch routes are automatic: X/Twitter posts (`fxtwitter`), GitHub issue/PR/release/file URLs (structured state, latest comments & commits, `#L10-L40` anchors, `ETag 304` reuse), JS-heavy pages. Override only to troubleshoot a failing page.
- **Trust the pagination footer.** `[oh-my-search: chars a–b of N · next: --offset X]` is the real document length; "source text truncated upstream" means the rest is genuinely unavailable from that reader.
- **Time-sensitive questions:** add `--recency day|week|month` (buckets in-window dates first) and check dates shown next to each hit (`published`, `updated …`).
- **GitHub API quota:** anonymous is 60 req/h (`ETag 304` hits cost 0 quota). `gh auth token` is **never read by default**; suggest `GITHUB_TOKEN`, or `OMS_GITHUB_USE_GH_CLI=1` to reuse an existing `gh` login, if the user hits GitHub quota messages.

## Optional keys

`oh-my-search` works without keys — **never block a search to ask for one**. Offer once, briefly, when the user is onboarding, keeps hitting anonymous `429`s, or gets weak recall on Chinese / long-tail queries. Show them `oms providers` and `oms help config` (signup links, env var / config key names). Keys go in their shell profile or `~/.config/oh-my-search/config.json` (mode `0600`; legacy `~/.config/free-web/config.json` also works); use a private secret-input tool if your harness has one, never echo keys back or commit them, then re-run `oms providers` to confirm.

**DeepSeek is paid** (¥5 / 1k requests, no free tier): only enable it (`OMS_DEEPSEEK_API_KEY`) when the user explicitly asks. A generic `DEEPSEEK_API_KEY` is never used unless you pass `--provider deepseek`.

If stderr shows `[oh-my-search] vX is available`, tell the user and run `oms update` only with their consent.

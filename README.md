# free-web

[简体中文](./README.zh-CN.md)

A minimal, **zero-dependency** Node.js CLI & library that aggregates free web search and page extraction channels in parallel.

- **Zero dependencies** — pure Node.js ESM (`node >= 20`, no `node_modules`).
- **Works out of the box** — no API keys, no accounts, no setup needed.
- **Token providers stay OFF by default** — optional free-tier APIs (`tavily`, `baidu`) only activate when you set their token. The paid `deepseek` tools API never joins by default unless you give free-web its own key.
- **Consensus-first merging + soft quorum** — fires providers concurrently, ranks cross-confirmed URLs first, and never hangs on one slow upstream.
- **Built for both humans and AI agents** — compact Markdown by default, `--json` for scripts, plus a drop-in [`SKILL.md`](./SKILL.md).

## Quick Start

Run directly without cloning or installing:

```bash
npx github:mameikagou/free-web search "Node.js 24 LTS features"
```

Or install globally:

```bash
npm i -g github:mameikagou/free-web

free-web search "Claude Opus pricing"
free-web fetch "https://nodejs.org/en/about/previous-releases" --objective "Node 24 LTS dates"
free-web providers
```

Or clone and run straight with `node` (zero `npm install` needed):

```bash
git clone https://github.com/mameikagou/free-web.git
node free-web/bin/free-web.mjs search "TypeScript 5.8 release notes"
```

## Providers

| Provider | Default | Auth Needed | Capabilities | Notes |
| --- | --- | --- | --- | --- |
| **`keenable`** | **ON** | None | Search + Fetch | Free `/v1/search/public` & `/v1/fetch/public` (~400–800ms, 1,000 req/h/IP). Optional `KEENABLE_API_KEY` upgrades to 100k/mo free tier. |
| **`parallel`** | **ON** | None | Search + Fetch | Free public MCP (`mcp.parallel.ai/mcp` with `search.parallel.ai/mcp` fallback). Auto 10m cooldown on anonymous `429`. Optional `PARALLEL_API_KEY` switches to native REST API. |
| **`exa`** | **ON** | None | Search | Free public MCP (`web_search_exa`). Strong on docs, GitHub, and Chinese tech/WeChat/Zhihu/Linux.do/V2EX pages. |
| **`ddg`** | Fallback | None | Search | DuckDuckGo HTML fallback — only invoked automatically if all primary sources fail, or via `--provider ddg`. |
| **`v2ex`** | On-demand | None | Search | Keyless SOV2EX search for V2EX topics & reply highlights (auto-routed on `site:v2ex.com` / `--domain v2ex.com`, or `--provider v2ex`). |
| **`hn`** | On-demand | None | Search | Keyless Hacker News Algolia search for stories & comments (auto-routed on `site:news.ycombinator.com`, or `--provider hn`). |
| **`github`** | On-demand / Auto-fetch | None | Search + Fetch | Keyless repo & issue/PR search (auto-routed on `site:github.com[/owner/repo]`); `fetch` on issue/PR/release/file URLs returns structured state, latest comments & commits (anonymous REST: 60 req/h; `GITHUB_TOKEN` → 5,000/h). |
| **`arxiv`** | On-demand | None | Search | Keyless arXiv paper search with authors & PDF links (auto-routed on `site:arxiv.org`, or `--provider arxiv`). |
| **`wikipedia`** | On-demand | None | Search | Keyless Wikipedia search with auto EN/ZH detection (auto-routed on `site:wikipedia.org`, or `--provider wiki`). |
| **`fxtwitter`** | Auto-fetch | None | Fetch | Keyless X/Twitter post reader (auto-used by `fetch` on `x.com` / `twitter.com` status URLs). |
| **`jina`** | Fetch fallback | None | Fetch | Keyless `r.jina.ai` Markdown reader fallback in the `fetch` chain (optional `JINA_API_KEY` lifts 20 RPM cap). |
| **`tavily`** | **OFF** | `TAVILY_API_KEY` | Search + Fetch | Auto-joins default pool once token is set (1,000 free credits/mo). |
| **`baidu`** | **OFF** | `BAIDU_API_KEY` | Search | Baidu Qianfan v2 AI Search — auto-joins default pool once token is set (1,500 free req/mo, strong on Chinese forums & Tieba). |
| **`searxng`** | **OFF** | `SEARXNG_ENDPOINT` | Search | Self-hosted SearXNG JSON API — auto-joins default pool once endpoint is configured (optional Bearer or Basic auth). |
| **`deepseek`** | **OFF (paid)** | `FREE_WEB_DEEPSEEK_API_KEY` | Search + Fetch | DeepSeek tools API, **¥5 / 1k requests, no free tier**. A generic `DEEPSEEK_API_KEY` only enables explicit `--provider deepseek`; the dedicated key (or `deepseekApiKey` in config) adds it to the default pool and fetch fallback. |

Check what is currently active on your machine:

```bash
free-web providers
```

## Usage

> The complete, always-current list of flags and environment variables lives in `free-web --help` → `free-web <command> --help` → `free-web help config` (all env vars / config keys); provider status, quotas and signup links in `free-web providers`. This README only covers the essentials.

```bash
# Search: keyless multi-source pool, consensus-first ranking
free-web search "NVIDIA Q3 FY27 earnings"
free-web search "site:v2ex.com Claude Code"            # site: auto-routes to vertical indexes
free-web search vite hmr not working -site:csdn.net    # -site: excludes; CLI flags/error codes can be searched unquoted
free-web search "CVE advisory" --recency week --json

# Fetch: clean Markdown, routing is automatic (leave --provider unset)
free-web fetch "https://example.com/long-article"                  # footer shows total length + next --offset
free-web fetch "https://example.com/long-article" --offset 12000   # served from the 10-minute local cache
free-web fetch "https://github.com/owner/repo/pull/123"            # state, latest comments/commits, maintainer tags
free-web fetch "https://github.com/owner/repo/blob/main/src/x.ts#L10-L40"
free-web fetch "https://docs.example.com/api" --objective "rate limits and auth headers"
```

Principles:

- **Default to `auto`.** Search pools and fetch routes (X/Twitter posts, GitHub issues/PRs/releases/files, JS-heavy pages) are picked automatically; `--provider` is for troubleshooting.
- **Pagination is honest.** The fetch footer (and `--json` fields `totalChars` / `offset` / `nextOffset` / `hasMore` / `upstreamTruncated`) tells you exactly how much text exists and where to continue.
- **Update hint.** At most once a day a detached background check reads the latest `package.json` from GitHub; when a newer version exists, one line on stderr tells you how to update. It never blocks a command; disable with `FREE_WEB_NO_UPDATE_CHECK=1`.
- **Keys are optional.** Everything works keyless. Add free-tier keys (env vars or `~/.config/free-web/config.json`, mode `0600`) only to lift rate limits or add sources — `free-web providers` lists the env var names and signup pages.
- **GitHub credentials are never read implicitly.** Set `GITHUB_TOKEN` for 5,000 req/h, or `FREE_WEB_GITHUB_USE_GH_CLI=1` to reuse an existing `gh auth login` (off by default; `gh auth token` is not invoked otherwise).

> Tip for AI agents: [`SKILL.md`](./SKILL.md) includes onboarding guidance for optional free-tier keys.

### Proxy Support

If `HTTP_PROXY` / `HTTPS_PROXY` is set in your shell on Node `>= 22.16` (including Node 24), the CLI automatically enables Node's native `NODE_USE_ENV_PROXY=1` — no extra proxy package needed.

### Programmatic API

```js
import { search, fetchPage, getProviderStatuses } from "free-web";

const res = await search("WebAssembly component model", { num: 6, recency: "month" });
console.log(res.providers, res.hits);

const page = await fetchPage(res.hits[0].url, { maxChars: 6000 });
console.log(page.title, page.source, page.content, page.totalChars, page.nextOffset);
// next window (served from cache): fetchPage(url, { maxChars: 6000, offset: page.nextOffset })
```

## Architecture

Intentionally small, zero runtime dependencies:

```text
bin/free-web.mjs         CLI (per-subcommand arg parsing, Markdown/JSON output, proxy bootstrap)
integrations/pi/         Pi extension (web_search / fetch_content) — symlink into your Pi extensions dir
src/
├── index.mjs            search(), fetchPage(), provider resolution, hit post-processing
├── cache.mjs            10-minute two-tier page cache (memory LRU + 0600 files, atomic writes)
├── content.mjs          Windowing/pagination, GitHub line anchors, page footer
├── cli-args.mjs         Lenient search / strict fetch argument parsing
├── query.mjs            site: / -site: directives, vertical routing
├── config.mjs           Env + ~/.config/free-web/config.json + opt-in gating
├── http.mjs / html.mjs  Safe fetch, HTML→Markdown, snippet cleaning
├── merge.mjs            Soft-quorum runner + consensus-first dedup merger
├── update-check.mjs     Non-blocking daily "new version" hint
└── providers/           One small adapter per source (incl. github-fetch.mjs for structured GitHub reads)
```

## Development

```bash
npm test
```

## License

[MIT](./LICENSE)

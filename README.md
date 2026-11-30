# free-web

[简体中文](./README.zh-CN.md)

A minimal, **zero-dependency** Node.js CLI & library that aggregates free web search and page extraction channels in parallel.

- **Zero dependencies** — pure Node.js ESM (`node >= 20`, no `node_modules`).
- **Works out of the box** — no API keys, no accounts, no setup needed.
- **Token providers stay OFF by default** — optional free-tier APIs (`tavily`, `baidu`) only activate when you set their token.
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
| **`github`** | On-demand | None | Search | Keyless GitHub repo & issue/PR search (auto-routed on `site:github.com` & `site:github.com/owner/repo`; optional `GITHUB_TOKEN` lifts 10 -> 30 req/min). |
| **`arxiv`** | On-demand | None | Search | Keyless arXiv paper search with authors & PDF links (auto-routed on `site:arxiv.org`, or `--provider arxiv`). |
| **`wikipedia`** | On-demand | None | Search | Keyless Wikipedia search with auto EN/ZH detection (auto-routed on `site:wikipedia.org`, or `--provider wiki`). |
| **`fxtwitter`** | Auto-fetch | None | Fetch | Keyless X/Twitter post reader (auto-used by `fetch` on `x.com` / `twitter.com` status URLs). |
| **`jina`** | Fetch fallback | None | Fetch | Keyless `r.jina.ai` Markdown reader fallback in the `fetch` chain (optional `JINA_API_KEY` lifts 20 RPM cap). |
| **`tavily`** | **OFF** | `TAVILY_API_KEY` | Search + Fetch | Auto-joins default pool once token is set (1,000 free credits/mo). |
| **`baidu`** | **OFF** | `BAIDU_API_KEY` | Search | Baidu Qianfan v2 AI Search — auto-joins default pool once token is set (1,500 free req/mo, strong on Chinese forums & Tieba). |
| **`searxng`** | **OFF** | `SEARXNG_ENDPOINT` | Search | Self-hosted SearXNG JSON API — auto-joins default pool once endpoint is configured (optional Bearer or Basic auth). |

Check what is currently active on your machine:

```bash
free-web providers
```

## Usage

### Search

```bash
# Default: all keyless general sources (+ any configured token sources)
free-web search "NVIDIA Q3 FY27 earnings"

# Force strictly keyless providers even if tokens are configured
free-web search "rust async traits" --provider free

# Inline site: auto-routes to dedicated vertical indexes (HN / V2EX) in ~0.3s
free-web search "site:news.ycombinator.com antigravity"
free-web search "site:v2ex.com Claude Code"

# Domain & recency filters + JSON output
free-web search "CVE advisory" --domain github.com,nvd.nist.gov --recency week -n 8 --json
```

### Fetch

```bash
# Auto chain: local HTML-to-Markdown -> Keenable fetch -> Parallel fetch (-> Tavily if keyed)
free-web fetch "https://example.com/article"

# Targeted extraction (great for long docs & saving agent context)
free-web fetch "https://docs.example.com/api" --objective "rate limits and auth headers" --max-chars 8000
```

### Optional Configuration (Tokens)

Leave everything unconfigured for pure keyless mode. Whenever you want to enable optional free-tier providers or lift keyless rate limits, grab free keys from any of the consoles below:

| Provider | Free Tier | Best For | Signup Page | Env Var / `config.json` Key |
| --- | --- | --- | --- | --- |
| **Tavily** | 1,000 credits/mo | Extra search recall + JS-heavy page fetch | https://app.tavily.com/home | `TAVILY_API_KEY` / `tavilyApiKey` |
| **Baidu Qianfan** | 1,500 req/mo | Chinese forums, Tieba, domestic sites | https://console.bce.baidu.com/iam/#/iam/apikey/list | `BAIDU_API_KEY` / `baiduApiKey` |
| **Keenable** | 100,000 req/mo | Lifts shared 1,000/h/IP limit | https://app.keenable.ai/console | `KEENABLE_API_KEY` / `keenableApiKey` |
| **Parallel** | 5,000 req/mo | Lifts anonymous MCP `429` cooldowns | https://platform.parallel.ai/ | `PARALLEL_API_KEY` / `parallelApiKey` |

> Tip for AI agents: [`SKILL.md`](./SKILL.md) includes agent onboarding guidance so your agent can point you to these free-tier pages when setting up `free-web`, hitting anonymous `429` limits, or needing deeper Chinese/long-tail recall.

Either export env vars:

```bash
export TAVILY_API_KEY="tvly-..."
export BAIDU_API_KEY="bce-v3/..."
export KEENABLE_API_KEY="..."
export PARALLEL_API_KEY="..."
```

or create `~/.config/free-web/config.json`:

```json
{
  "tavilyApiKey": "tvly-...",
  "baiduApiKey": "bce-v3/...",
  "keenableApiKey": "",
  "parallelApiKey": ""
}
```

### Proxy Support

If `HTTP_PROXY` / `HTTPS_PROXY` is set in your shell on Node `>= 22.16` (including Node 24), the CLI automatically enables Node's native `NODE_USE_ENV_PROXY=1` — no extra proxy package needed.

### Programmatic API

```js
import { search, fetchPage, getProviderStatuses } from "free-web";

const res = await search("WebAssembly component model", { num: 6, recency: "month" });
console.log(res.providers, res.hits);

const page = await fetchPage(res.hits[0].url, { maxChars: 6000 });
console.log(page.title, page.source, page.content);
```

## Architecture

Intentionally small (~10 files, zero runtime dependencies):

```text
bin/free-web.mjs         CLI parser, proxy bootstrap, Markdown/JSON formatting
src/
├── index.mjs            Orchestration: search(), fetchPage(), provider resolution
├── config.mjs           Env + ~/.config/free-web/config.json + opt-in gating
├── http.mjs             Safe fetch wrapper, SSE/JSON-RPC parser, URL normalization
├── html.mjs             Zero-dep HTML-to-Markdown extractor + DDG parser
├── merge.mjs            Soft-quorum concurrent runner + consensus-first dedup merger
└── providers/
    ├── keenable.mjs     Keyless REST (+ optional key upgrade)
    ├── parallel.mjs     Keyless MCP (+ session cache & 429 cooldown + optional key)
    ├── exa.mjs          Keyless MCP
    ├── ddg.mjs          Keyless HTML fallback
    ├── sov2ex.mjs       Keyless V2EX search
    ├── tavily.mjs       Opt-in token REST
    └── baidu.mjs        Opt-in token Qianfan v2 REST
```

## Development

```bash
npm test
```

## License

[MIT](./LICENSE)

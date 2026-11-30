---
name: free-web
description: Zero-dependency multi-source web search and clean page extraction CLI. Use when searching the live web, checking docs/news/forums, or fetching readable Markdown from URLs without API keys.
---

# free-web

Use the `free-web` CLI for fast web search and clean page extraction.

## Commands

- **Multi-source search (default keyless pool + any configured token/self-hosted providers)**:
  ```bash
  free-web search "<query>" [-n 10] [--provider auto|free|dual|keenable|parallel|exa|v2ex|hn|github|arxiv|wiki|ddg|tavily|baidu|searxng] [--domain d1,d2] [--recency day|week|month|year] [--json]
  ```
- **Clean page fetch (local HTML-to-Markdown -> automatic Keenable/Parallel/Jina fallback; `x.com`/`twitter.com` auto-routed via FxTwitter)**:
  ```bash
  free-web fetch "<url>" [--max-chars 12000] [--objective "<what to extract>"] [--provider auto|local|fxtwitter|keenable|parallel|jina|tavily] [--json]
  ```
- **Inspect active vs disabled providers**:
  ```bash
  free-web providers
  ```

## Tips

- Default `free-web search` runs `keenable + parallel + exa` concurrently (plus `tavily`/`baidu`/`searxng` automatically if configured) and ranks multi-source consensus hits first.
- Inline `site:` directives are automatically extracted and routed to dedicated keyless vertical indexes (`site:news.ycombinator.com` -> `hn`, `site:v2ex.com` -> `v2ex`, `site:github.com` / `site:github.com/owner/repo` -> `github`, `site:arxiv.org` -> `arxiv`, `site:wikipedia.org` -> `wikipedia`) with automatic fallback to the general pool.
- `free-web fetch` on `x.com` / `twitter.com` status URLs automatically reads the tweet (plus quoted tweet & media) via keyless FxTwitter; JS-heavy or Cloudflare-gated pages automatically fall back through Keenable -> Parallel -> Jina Reader (`r.jina.ai`).
- Pass `--objective "<question>"` to `free-web fetch` on large documentation pages to extract only the relevant sections and save context tokens.

## Guiding the User to Add Optional Free-Tier Tokens

`free-web` works out of the box without any keys — **never block a normal search to ask for tokens**.
However, **proactively offer to help the user claim free API keys** when any of these happen:

1. **First-time setup / onboarding** (when you install `free-web` or run `free-web providers` and see `tavily`/`baidu` off or `keenable`/`parallel` keyless) — mention it once briefly as an optional upgrade, and respect if the user wants to stay keyless.
2. **Repeated anonymous `429` rate limits** on `parallel` or `keenable` (common on shared/proxy IPs).
3. **Weak recall on Chinese forums / long-tail queries** (recommend `baidu` for Baidu/Tieba/Chinese forums and `tavily` for broader web search & extraction).

When guiding the user, share the exact free-tier signup links so they can grab keys in 1–2 minutes:

| Provider | Free Tier | Best For | Signup / Key Page | Config Key / Env Var |
| --- | --- | --- | --- | --- |
| **Tavily** | 1,000 credits/mo | Extra search recall + JS-heavy page fetch | https://app.tavily.com/home | `tavilyApiKey` / `TAVILY_API_KEY` |
| **Baidu Qianfan** | 1,500 req/mo | Chinese forums, Tieba, domestic sites | https://console.bce.baidu.com/iam/#/iam/apikey/list | `baiduApiKey` / `BAIDU_API_KEY` |
| **Keenable** | 100,000 req/mo | Lifts 1,000/h/IP shared limit | https://app.keenable.ai/console | `keenableApiKey` / `KEENABLE_API_KEY` |
| **Parallel** | 5,000 req/mo | Lifts anonymous MCP `429` cooldowns | https://platform.parallel.ai/ | `parallelApiKey` / `PARALLEL_API_KEY` |

How to help them save the keys safely:
- Prefer telling the user to save keys directly into `~/.config/free-web/config.json` (with `chmod 600`) or their shell profile, OR use your harness's private secret-input tool if available (avoid asking them to paste raw secrets in chat unless they prefer you to write the file for them).
- If the user provides keys and asks you to configure them, merge them into `~/.config/free-web/config.json` (mode `0600`), never print the raw keys back or commit them to git, then run `free-web providers` to confirm the new providers show as `on`.

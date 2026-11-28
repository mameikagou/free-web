---
name: free-web
description: Zero-dependency multi-source web search and clean page extraction CLI. Use when searching the live web, checking docs/news/forums, or fetching readable Markdown from URLs without API keys.
---

# free-web

Use the `free-web` CLI for fast web search and clean page extraction.

## Commands

- **Multi-source search (default keyless pool + any configured token providers)**:
  ```bash
  free-web search "<query>" [-n 10] [--provider auto|free|dual|keenable|parallel|exa|v2ex|ddg|tavily|baidu] [--domain d1,d2] [--recency day|week|month|year] [--json]
  ```
- **Clean page fetch (local HTML-to-Markdown -> automatic Keenable/Parallel fallback)**:
  ```bash
  free-web fetch "<url>" [--max-chars 12000] [--objective "<what to extract>"] [--provider auto|local|keenable|parallel|tavily] [--json]
  ```
- **Inspect active vs disabled providers**:
  ```bash
  free-web providers
  ```

## Tips

- Default `free-web search` runs `keenable + parallel + exa` concurrently (plus `tavily`/`baidu` automatically if `TAVILY_API_KEY`/`BAIDU_API_KEY` is set) and ranks multi-source consensus hits first.
- Use `--provider v2ex` (or `--provider keenable,exa,v2ex`) when searching Chinese developer discussions on V2EX.
- Pass `--objective "<question>"` to `free-web fetch` on large documentation pages to extract only the relevant sections and save context tokens.

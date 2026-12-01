# free-web

[English](./README.md)

一个极简、**零依赖**的免费多源聚合联网搜索与网页正文提取 CLI（也支持 JS API 与 AI Agent Skill）。

- **零依赖**：纯 Node.js ESM（`node >= 20`），不装 `node_modules`。
- **开箱即用**：不需要注册账号、不需要填任何 API Key，装完就能搜。
- **需要 Token 的渠道默认关闭**：`tavily`、`baidu` 等免费额度 API 默认不启用，只有当你配了对应环境变量或配置文件后才自动加入搜索池；付费的 `deepseek` 工具接口除非给 free-web 单独配 Key，否则绝不进默认池。
- **并发聚合 + 软超时保护**：多源同时发起，优先排交叉命中的高置信结果；只要有 ≥2 个源先返回，就不会被慢源或抽风源拖死。
- **给人和 AI Agent 都顺手**：默认输出紧凑 Markdown（防刷爆上下文），支持 `--json`，仓库自带 [`SKILL.md`](./SKILL.md)。

## 快速上手

免安装直接运行：

```bash
npx github:mameikagou/free-web search "Node.js 24 LTS 新特性"
```

全局安装：

```bash
npm i -g github:mameikagou/free-web

free-web search "Claude Code 使用技巧"
free-web fetch "https://nodejs.org/en/about/previous-releases" --objective "Node 24 LTS 时间表"
free-web providers
```

或者直接 clone 后用 `node` 跑（不需要 `npm install`）：

```bash
git clone https://github.com/mameikagou/free-web.git
node free-web/bin/free-web.mjs search "TypeScript 5.8 更新内容"
```

## 渠道一览

| 渠道 | 默认状态 | 是否需 Token | 能力 | 说明 |
| --- | --- | --- | --- | --- |
| **`keenable`** | **默认开启** | 免 Key | 搜索 + 抓正文 | 免费公开接口（~400–800ms，每 IP 1,000 次/小时）；配 `KEENABLE_API_KEY` 可免费升至 10 万次/月 |
| **`parallel`** | **默认开启** | 免 Key | 搜索 + 抓正文 | 免费公开 MCP（`mcp.parallel.ai/mcp` 优先 + `search.parallel.ai/mcp` 自动回退）；匿名均触发 `429` 后静默冷却 10 分钟；配 `PARALLEL_API_KEY` 切换原生 REST API |
| **`exa`** | **默认开启** | 免 Key | 搜索 | 免费公开 MCP；技术文档、GitHub 及微信/知乎/Linux.do/V2EX 收录表现突出 |
| **`ddg`** | 兜底回退 | 免 Key | 搜索 | DuckDuckGo HTML，仅在主渠道全挂时自动兜底，或手动 `--provider ddg` |
| **`v2ex`** | 按需 / 自动路由 | 免 Key | 搜索 | SOV2EX 站内引擎，支持正文 + 评论高亮（`site:v2ex.com` / `--domain v2ex.com` 自动直达，或 `--provider v2ex`） |
| **`hn`** | 按需 / 自动路由 | 免 Key | 搜索 | Hacker News Algolia 公开索引，覆盖全部帖子与评论（`site:news.ycombinator.com` 自动直达，或 `--provider hn`） |
| **`github`** | 按需 / 自动路由 | 免 Key | 搜索 + 抓正文 | 仓库 + Issue/PR 搜索（`site:github.com[/owner/repo]` 自动直达）；`fetch` Issue/PR/Release/源码链接时自动走 API 专路，返回状态、最新评论与 commits（匿名 60 次/小时，配 `GITHUB_TOKEN` 5000 次/小时） |
| **`arxiv`** | 按需 / 自动路由 | 免 Key | 搜索 | arXiv 论文检索，返回作者、摘要与 PDF 链接（`site:arxiv.org` 自动直达，或 `--provider arxiv`） |
| **`wikipedia`** | 按需 / 自动路由 | 免 Key | 搜索 | 中英文维基百科检索，自动识别语种（`site:wikipedia.org` 自动直达，或 `--provider wiki`） |
| **`fxtwitter`** | 自动抓正文 | 免 Key | 抓正文 | 遇到 `x.com` / `twitter.com` 推文链接自动直读正文、引用推文与媒体，绕开登录墙 |
| **`jina`** | 抓正文兜底 | 免 Key | 抓正文 | `r.jina.ai` 无头渲染转 Markdown，接在 `fetch` 兜底链末尾（配 `JINA_API_KEY` 解除 20 RPM 限制） |
| **`tavily`** | **默认关闭** | `TAVILY_API_KEY` | 搜索 + 抓正文 | 配了 Key 自动加入默认池（免费额度 1,000 次/月，中文论坛补漏好用） |
| **`baidu`** | **默认关闭** | `BAIDU_API_KEY` | 搜索 | 百度千帆 v2 AI 搜索，配了 Key 自动加入默认池（免费 1,500 次/月，贴吧/中文老论坛全） |
| **`searxng`** | **默认关闭** | `SEARXNG_ENDPOINT` | 搜索 | 自托管 SearXNG JSON 接口，配了实例地址自动加入默认池（支持 Bearer / Basic 鉴权） |
| **`deepseek`** | **默认关闭（付费）** | `FREE_WEB_DEEPSEEK_API_KEY` | 搜索 + 抓正文 | DeepSeek 工具接口，**¥5 / 千次，无免费额度**，与聊天余额共用。仅有通用 `DEEPSEEK_API_KEY` 时只在显式 `--provider deepseek` 时使用；配专用 Key（或配置 `deepseekApiKey`）才加入默认池与抓取兜底链 |

随时查看本机当前哪些源开启、哪些关闭：

```bash
free-web providers
```

## 常用命令

> 完整参数与可配置项（环境变量、配置文件）以 `free-web --help` → `free-web <子命令> --help` → `free-web help config`（全部环境变量/配置键）和 `free-web providers` 为准，本文只保留核心用法。

```bash
# 搜索：免 Key 多源并发，多源共识优先
free-web search "NVIDIA Q3 FY27 财报"
free-web search "site:v2ex.com Claude Code"            # site: 自动路由垂直引擎
free-web search vite hmr 报错 -site:csdn.net            # -site: 排除域名；命令行参数/报错码无需加引号
free-web search "CVE advisory" --recency week --json

# 抓正文：自动分流，不用手选 --provider
free-web fetch "https://example.com/long-article"                  # 页脚给出总字数和下一段 --offset
free-web fetch "https://example.com/long-article" --offset 12000   # 10 分钟内同 URL 翻页走本地缓存秒出
free-web fetch "https://github.com/owner/repo/pull/123"            # 状态、最新评论/commits、维护者标注
free-web fetch "https://github.com/owner/repo/blob/main/src/x.ts#L10-L40"
free-web fetch "https://docs.example.com/api" --objective "限流与鉴权头"
```

原则：

- **默认 `auto`**：搜索源池与抓取路由（X 推文、GitHub Issue/PR/Release/源码、JS 重页面）全自动；`--provider` 仅用于排障。
- **翻页诚实**：页脚（及 `--json` 的 `totalChars` / `offset` / `nextOffset` / `hasMore` / `upstreamTruncated`）如实给出总长度与续读位置。
- **新版本提示**：每天最多一次在后台（脱离进程、不阻塞命令）读取 GitHub 上最新 `package.json`，有新版时在 stderr 打一行升级命令；设 `FREE_WEB_NO_UPDATE_CHECK=1` 关闭。
- **Key 全部可选**：免 Key 即可用；想提额或加源再配环境变量或 `~/.config/free-web/config.json`（权限 `0600`），变量名与申请链接见 `free-web providers`。
- **不偷读 GitHub 凭据**：默认不读取 `gh auth token`；配 `GITHUB_TOKEN` 可升到 5000 次/小时，或设 `FREE_WEB_GITHUB_USE_GH_CLI=1` 复用本机 `gh` 登录。

> 给 AI Agent：[`SKILL.md`](./SKILL.md) 里有引导用户申请免费 Key 的说明。

## 代理支持

如果你的终端设置了 `HTTP_PROXY` / `HTTPS_PROXY`，在 Node `>= 22.16`（含 Node 24）下 CLI 会自动开启原生 `NODE_USE_ENV_PROXY=1`，无需额外代理依赖。

## 代码结构

零第三方运行依赖：

```text
bin/free-web.mjs         CLI（分子命令参数解析、Markdown/JSON 输出、代理引导）
integrations/pi/         Pi 扩展（web_search / fetch_content），软链到 Pi 扩展目录即可
src/
├── index.mjs            search()、fetchPage()、渠道解析、结果后处理
├── cache.mjs            10 分钟两级页面缓存（内存 LRU + 0600 文件、原子写）
├── content.mjs          分页窗口、GitHub 行号锚点、页脚
├── cli-args.mjs         search 宽松 / fetch 严格的参数解析
├── query.mjs            site: / -site: 指令与垂直路由
├── config.mjs           环境变量 + ~/.config/free-web/config.json + 默认开关
├── http.mjs / html.mjs  安全 fetch、HTML 转 Markdown、摘要清洗
├── merge.mjs            软超时并发调度 + 共识优先去重合并
├── update-check.mjs     非阻塞的每日新版本提示
└── providers/           每个源一个小适配器（含 github-fetch.mjs 结构化 GitHub 抓取）
```

## 测试

```bash
npm test
```

## License

[MIT](./LICENSE)

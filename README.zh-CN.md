# free-web

[English](./README.md)

一个极简、**零依赖**的免费多源聚合联网搜索与网页正文提取 CLI（也支持 JS API 与 AI Agent Skill）。

- **零依赖**：纯 Node.js ESM（`node >= 20`），不装 `node_modules`。
- **开箱即用**：不需要注册账号、不需要填任何 API Key，装完就能搜。
- **需要 Token 的渠道默认关闭**：`tavily`、`baidu` 等免费额度 API 默认不启用，只有当你配了对应环境变量或配置文件后才自动加入搜索池。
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
| **`github`** | 按需 / 自动路由 | 免 Key | 搜索 | GitHub 官方仓库 + Issue/PR 搜索（`site:github.com` / `site:github.com/owner/repo` 自动直达；配 `GITHUB_TOKEN` 可升至 30 次/分） |
| **`arxiv`** | 按需 / 自动路由 | 免 Key | 搜索 | arXiv 论文检索，返回作者、摘要与 PDF 链接（`site:arxiv.org` 自动直达，或 `--provider arxiv`） |
| **`wikipedia`** | 按需 / 自动路由 | 免 Key | 搜索 | 中英文维基百科检索，自动识别语种（`site:wikipedia.org` 自动直达，或 `--provider wiki`） |
| **`fxtwitter`** | 自动抓正文 | 免 Key | 抓正文 | 遇到 `x.com` / `twitter.com` 推文链接自动直读正文、引用推文与媒体，绕开登录墙 |
| **`jina`** | 抓正文兜底 | 免 Key | 抓正文 | `r.jina.ai` 无头渲染转 Markdown，接在 `fetch` 兜底链末尾（配 `JINA_API_KEY` 解除 20 RPM 限制） |
| **`tavily`** | **默认关闭** | `TAVILY_API_KEY` | 搜索 + 抓正文 | 配了 Key 自动加入默认池（免费额度 1,000 次/月，中文论坛补漏好用） |
| **`baidu`** | **默认关闭** | `BAIDU_API_KEY` | 搜索 | 百度千帆 v2 AI 搜索，配了 Key 自动加入默认池（免费 1,500 次/月，贴吧/中文老论坛全） |
| **`searxng`** | **默认关闭** | `SEARXNG_ENDPOINT` | 搜索 | 自托管 SearXNG JSON 接口，配了实例地址自动加入默认池（支持 Bearer / Basic 鉴权） |

随时查看本机当前哪些源开启、哪些关闭：

```bash
free-web providers
```

## 常用命令

### 搜索 (`search` / `s`)

```bash
# 默认：所有免 Key 通用源并发（如果你配了 Tavily/百度 Key 也会自动加入）
free-web search "英伟达最新财报 营收 guidance"

# 强制只跑免 Key 源（忽略已配的 Token 源）
free-web search "rust async traits" --provider free

# 写 site: 自动识别并秒级路由到垂直引擎（HN / V2EX），失败自动回退通用池
free-web search "site:news.ycombinator.com antigravity"
free-web search "site:v2ex.com Claude Code"

# 限定域名、时间范围、输出 JSON
free-web search "CVE advisory" --domain github.com,nvd.nist.gov --recency week -n 8 --json
```

### 抓正文 (`fetch` / `f`)

```bash
# 自动链路：本地零依赖 HTML 转 Markdown → 遇 JS 墙/Cloudflare 自动回退 Keenable → Parallel（有 Key 再退 Tavily）
free-web fetch "https://example.com/article"

# 定向提炼（长文档省 token 神器）
free-web fetch "https://docs.example.com/api" --objective "限流规则和鉴权请求头" --max-chars 8000
```

## 可选 Token 配置（默认不需要）

不配任何东西即可直接使用。需要启用 `tavily` / `baidu` 或解除免 Key 限流时，可按需去下面免费领 Key（均提供免费额度）：

| 渠道 | 免费额度 | 适合场景 | 申请入口 | 环境变量 / `config.json` 字段 |
| --- | --- | --- | --- | --- |
| **Tavily** | 1,000 credits/月 | 补全搜索召回 + JS 渲染页抓取 | https://app.tavily.com/home | `TAVILY_API_KEY` / `tavilyApiKey` |
| **百度千帆** | 1,500 次/月 | 中文老论坛、贴吧、国内站 | https://console.bce.baidu.com/iam/#/iam/apikey/list | `BAIDU_API_KEY` / `baiduApiKey` |
| **Keenable** | 10 万次/月 | 解除匿名每 IP 1,000 次/小时限流 | https://app.keenable.ai/console | `KEENABLE_API_KEY` / `keenableApiKey` |
| **Parallel** | 5,000 次/月 | 解除匿名 MCP `429` 限流冷却 | https://platform.parallel.ai/ | `PARALLEL_API_KEY` / `parallelApiKey` |

> 给 AI Agent 的提示：[`SKILL.md`](./SKILL.md) 已内置引导规则——Agent 默认免 Key 直接开搜，但在首次配置、频繁遇到匿名 `429` 限流或需要更全中文结果时，会自动把上述免费申请地址发给用户并协助完成配置。

拿到 Key 后配置方式二选一：

1. 环境变量：

```bash
export TAVILY_API_KEY="tvly-..."
export BAIDU_API_KEY="bce-v3/..."
export KEENABLE_API_KEY="..."
export PARALLEL_API_KEY="..."
```

2. 配置文件 `~/.config/free-web/config.json`：

```json
{
  "tavilyApiKey": "tvly-...",
  "baiduApiKey": "bce-v3/...",
  "keenableApiKey": "",
  "parallelApiKey": ""
}
```

## 代理支持

如果你的终端设置了 `HTTP_PROXY` / `HTTPS_PROXY`，在 Node `>= 22.16`（含 Node 24）下 CLI 会自动开启原生 `NODE_USE_ENV_PROXY=1`，无需额外代理依赖。

## 代码结构

全仓仅十来个小文件，零第三方运行依赖：

```text
bin/free-web.mjs         CLI 参数解析、代理引导、Markdown/JSON 输出
src/
├── index.mjs            主入口：search()、fetchPage()、渠道解析
├── config.mjs           环境变量 + ~/.config/free-web/config.json + 默认开关
├── http.mjs             安全 fetch、SSE/JSON-RPC 解析、URL 归一化
├── html.mjs             零依赖 HTML 转 Markdown + DDG 解析 + 反爬页检测
├── merge.mjs            软超时并发调度 + 交叉命中优先去重合并
└── providers/           7 个独立单文件适配器（keenable / parallel / exa / ddg / sov2ex / tavily / baidu）
```

## 测试

```bash
npm test
```

## License

[MIT](./LICENSE)

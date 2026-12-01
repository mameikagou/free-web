import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const APP_NAME = "oh-my-search";
const LEGACY_APP_NAME = "free-web";

/**
 * Read a setting from the environment: `OMS_<suffix>` wins, the legacy `FREE_WEB_<suffix>` still works.
 * Empty / whitespace-only values count as unset.
 */
export function readEnv(suffix, env = process.env) {
	for (const name of [`OMS_${suffix}`, `FREE_WEB_${suffix}`]) {
		const v = env[name];
		if (v !== undefined && String(v).trim() !== "") return String(v).trim();
	}
	return "";
}

export function isTruthy(v) {
	return v === true || ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());
}

/**
 * Config file: OMS_CONFIG → FREE_WEB_CONFIG → ~/.config/oh-my-search/config.json (if present)
 * → legacy ~/.config/free-web/config.json (if present) → ~/.config/oh-my-search/config.json.
 */
export function getConfigPath(env = process.env) {
	const explicit = readEnv("CONFIG", env);
	if (explicit) return explicit;
	const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	const current = path.join(base, APP_NAME, "config.json");
	const legacy = path.join(base, LEGACY_APP_NAME, "config.json");
	if (fs.existsSync(current)) return current;
	if (fs.existsSync(legacy)) return legacy;
	return current;
}

/** Cache/state dir: OMS_CACHE_DIR → FREE_WEB_CACHE_DIR → $XDG_CACHE_HOME/oh-my-search. */
export function getCacheDir(env = process.env) {
	const explicit = readEnv("CACHE_DIR", env);
	if (explicit) return explicit;
	const base = env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
	return path.join(base, APP_NAME);
}

function normalizeHostList(value) {
	if (!Array.isArray(value)) return [];
	const out = [];
	for (const v of value) {
		const h = String(v || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^\*\./, "").replace(/^www\./, "").replace(/\/.*$/, "");
		if (h && !out.includes(h)) out.push(h);
	}
	return out;
}

export function readJsonSafe(filePath) {
	try {
		return JSON.parse(fs.readFileSync(filePath, "utf8"));
	} catch {
		return null;
	}
}

export function loadConfig() {
	const raw = readJsonSafe(getConfigPath());
	const fileCfg = raw && typeof raw === "object" ? raw : {};

	const pick = (envName, cfgKey) =>
		String(process.env[envName] || fileCfg[cfgKey] || "").trim();
	// DeepSeek is paid: only an oh-my-search-specific key authorizes default use; a generic DEEPSEEK_API_KEY
	// (often present for LLM work) is honored on demand only (explicit --provider deepseek).
	const deepseekExplicit = readEnv("DEEPSEEK_API_KEY") || String(fileCfg.deepseekApiKey || "").trim();
	const deepseekGeneric = String(process.env.DEEPSEEK_API_KEY || "").trim();
	const truthy = isTruthy;
	const rank = fileCfg.rank && typeof fileCfg.rank === "object" ? fileCfg.rank : {};

	return {
		keys: {
			keenable: pick("KEENABLE_API_KEY", "keenableApiKey"),
			parallel: pick("PARALLEL_API_KEY", "parallelApiKey"),
			exa: pick("EXA_API_KEY", "exaApiKey"),
			anysearch: pick("ANYSEARCH_API_KEY", "anysearchApiKey"),
			tavily: pick("TAVILY_API_KEY", "tavilyApiKey"),
			baidu: pick("BAIDU_API_KEY", "baiduApiKey"),
			github: String(process.env.GITHUB_TOKEN || process.env.GH_TOKEN || fileCfg.githubToken || "").trim(),
			jina: pick("JINA_API_KEY", "jinaApiKey"),
			deepseek: deepseekExplicit || deepseekGeneric,
		},
		deepseek: {
			// "explicit" = joins the default search pool + fetch fallback chain; "env-generic" = on demand only.
			keySource: deepseekExplicit ? "explicit" : deepseekGeneric ? "env-generic" : "",
		},
		github: {
			// Opt-in only: never read `gh auth token` unless explicitly enabled.
			useGhCli: truthy(readEnv("GITHUB_USE_GH_CLI")) || truthy(fileCfg.githubUseGhCli),
		},
		searxng: {
			endpoint: pick("SEARXNG_ENDPOINT", "searxngEndpoint"),
			token: pick("SEARXNG_TOKEN", "searxngToken"),
			basicUsername: pick("SEARXNG_BASIC_USERNAME", "searxngBasicUsername"),
			basicPassword: pick("SEARXNG_BASIC_PASSWORD", "searxngBasicPassword"),
		},
		clientName: String(readEnv("CLIENT_NAME") || fileCfg.clientName || APP_NAME).trim(),
		// Search ranking overrides (config file only): extra hosts to demote / prefer.
		rank: {
			demoteHosts: normalizeHostList(rank.demoteHosts),
			preferHosts: normalizeHostList(rank.preferHosts),
		},
	};
}

export const PROVIDER_CATALOG = [
	{
		id: "keenable",
		aliases: ["kn", "keenable"],
		defaultGroup: "general",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: true,
		envVar: "KEENABLE_API_KEY",
		configKey: "keenableApiKey",
		freeQuota: "100,000 req/mo free (lifts 1,000/h/IP shared cap)",
		signupUrl: "https://app.keenable.ai/console",
		note: "Keyless /v1/search/public & /v1/fetch/public (1,000 req/h/IP; optional free key lifts to 100k/mo)",
	},
	{
		id: "parallel",
		aliases: ["pl", "parallel"],
		defaultGroup: "general",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: true,
		envVar: "PARALLEL_API_KEY",
		configKey: "parallelApiKey",
		freeQuota: "5,000 req/mo free (lifts anonymous 429)",
		signupUrl: "https://platform.parallel.ai/",
		note: "Keyless MCP (mcp.parallel.ai + search.parallel.ai fallback); optional PARALLEL_API_KEY switches to native REST API",
	},
	{
		id: "exa",
		aliases: ["exa"],
		defaultGroup: "general",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: false,
		envVar: "EXA_API_KEY",
		configKey: "exaApiKey",
		freeQuota: "Keyless public MCP (optional EXA_API_KEY switches to REST API & avoids 429)",
		signupUrl: "https://dashboard.exa.ai/api-keys",
		note: "Keyless MCP web_search_exa with 429 cooldown; optional EXA_API_KEY uses native REST /search",
	},
	{
		id: "anysearch",
		aliases: ["as", "anysearch"],
		defaultGroup: "general",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: true,
		envVar: "ANYSEARCH_API_KEY",
		configKey: "anysearchApiKey",
		freeQuota: "1,000 req/day free (resets 00:00 UTC; lifts anonymous IP cap)",
		signupUrl: "https://www.anysearch.com/console/api-keys",
		note: "Keyless REST /v1/search & /v1/extract with 402/429 cooldown; optional free ANYSEARCH_API_KEY gives 1,000 req/day",
	},
	{
		id: "ddg",
		aliases: ["ddg", "duckduckgo"],
		defaultGroup: "fallback",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: false,
		envVar: null,
		configKey: null,
		freeQuota: "Keyless HTML fallback",
		signupUrl: null,
		note: "Keyless DuckDuckGo HTML fallback (used automatically only if all primary sources fail)",
	},
	{
		id: "v2ex",
		aliases: ["v2ex", "sov2ex"],
		defaultGroup: "on-demand",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: false,
		envVar: null,
		configKey: null,
		freeQuota: "Keyless public API",
		signupUrl: null,
		note: "Keyless SOV2EX search for V2EX forum (auto-routed on site:v2ex.com / --domain v2ex.com, or --provider v2ex)",
	},
	{
		id: "hn",
		aliases: ["hn", "hackernews", "yc"],
		defaultGroup: "on-demand",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: false,
		envVar: null,
		configKey: null,
		freeQuota: "Keyless Algolia HN API",
		signupUrl: null,
		note: "Keyless Hacker News Algolia search (auto-routed on site:news.ycombinator.com, or --provider hn)",
	},
	{
		id: "github",
		aliases: ["github", "gh"],
		defaultGroup: "on-demand",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: true,
		envVar: "GITHUB_TOKEN",
		configKey: "githubToken",
		freeQuota: "Keyless: search 10 req/min, REST 60 req/h (GITHUB_TOKEN/GH_TOKEN: 30/min, 5,000/h)",
		signupUrl: null,
		note: "Keyless GitHub repo & issue/PR search (auto-routed on site:github.com) + structured fetch of issue/PR/release/blob URLs (auto). Reuse a local `gh` login only via OMS_GITHUB_USE_GH_CLI=1 (off by default)",
	},
	{
		id: "arxiv",
		aliases: ["arxiv"],
		defaultGroup: "on-demand",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: false,
		envVar: null,
		configKey: null,
		freeQuota: "Keyless public Atom API",
		signupUrl: null,
		note: "Keyless arXiv paper search (auto-routed on site:arxiv.org, or --provider arxiv)",
	},
	{
		id: "wikipedia",
		aliases: ["wikipedia", "wiki"],
		defaultGroup: "on-demand",
		requiresToken: false,
		supportsSearch: true,
		supportsFetch: false,
		envVar: null,
		configKey: null,
		freeQuota: "Keyless MediaWiki API",
		signupUrl: null,
		note: "Keyless Wikipedia search with auto EN/ZH detection (auto-routed on site:wikipedia.org, or --provider wiki)",
	},
	{
		id: "fxtwitter",
		aliases: ["fxtwitter", "x", "twitter"],
		defaultGroup: "fetch-only",
		requiresToken: false,
		supportsSearch: false,
		supportsFetch: true,
		envVar: null,
		configKey: null,
		freeQuota: "Keyless public API",
		signupUrl: null,
		note: "Keyless X/Twitter post reader (auto-used by fetch on x.com/twitter.com status URLs)",
	},
	{
		id: "jina",
		aliases: ["jina"],
		defaultGroup: "fetch-only",
		requiresToken: false,
		supportsSearch: false,
		supportsFetch: true,
		envVar: "JINA_API_KEY",
		configKey: "jinaApiKey",
		freeQuota: "Keyless 20 RPM (10M free tokens with key)",
		signupUrl: "https://jina.ai/reader/",
		note: "Keyless r.jina.ai Markdown reader fallback in fetch chain",
	},
	{
		id: "tavily",
		aliases: ["tavily", "tvly"],
		defaultGroup: "opt-in-token",
		requiresToken: true,
		supportsSearch: true,
		supportsFetch: true,
		envVar: "TAVILY_API_KEY",
		configKey: "tavilyApiKey",
		freeQuota: "1,000 credits/mo free",
		signupUrl: "https://app.tavily.com/home",
		note: "OFF by default. Auto-enabled when TAVILY_API_KEY is set (1,000 credits/mo free tier)",
	},
	{
		id: "baidu",
		aliases: ["baidu", "qianfan"],
		defaultGroup: "opt-in-token",
		requiresToken: true,
		supportsSearch: true,
		supportsFetch: false,
		envVar: "BAIDU_API_KEY",
		configKey: "baiduApiKey",
		freeQuota: "1,500 req/mo free (Qianfan v2)",
		signupUrl: "https://console.bce.baidu.com/iam/#/iam/apikey/list",
		note: "OFF by default. Auto-enabled when BAIDU_API_KEY is set (Baidu Qianfan v2, 1,500 req/mo free)",
	},
	{
		id: "deepseek",
		aliases: ["deepseek", "ds"],
		defaultGroup: "paid-opt-in",
		requiresToken: true,
		paid: true,
		supportsSearch: true,
		supportsFetch: true,
		envVar: "OMS_DEEPSEEK_API_KEY",
		configKey: "deepseekApiKey",
		freeQuota: "paid: ¥5 / 1k successful requests (no free tier; shares the DeepSeek chat balance)",
		signupUrl: "https://platform.deepseek.com/api_keys",
		note: "PAID. Joins auto only with OMS_DEEPSEEK_API_KEY / deepseekApiKey; a generic DEEPSEEK_API_KEY is used only with an explicit --provider deepseek",
	},
	{
		id: "searxng",
		aliases: ["searxng", "sxng"],
		defaultGroup: "opt-in-endpoint",
		requiresToken: true,
		supportsSearch: true,
		supportsFetch: false,
		envVar: "SEARXNG_ENDPOINT",
		configKey: "searxngEndpoint",
		freeQuota: "Self-hosted instance",
		signupUrl: null,
		note: "OFF by default. Auto-enabled when SEARXNG_ENDPOINT is set (optional SEARXNG_TOKEN or basic auth)",
	},
];

export function getProviderStatuses(config = loadConfig()) {
	return PROVIDER_CATALOG.map((p) => {
		const hasKey = Boolean(config.keys?.[p.id]);
		let status;
		let inDefaultPool = false;

		if (p.defaultGroup === "general") {
			status = hasKey ? "on (keyed)" : "on (keyless)";
			inDefaultPool = true;
		} else if (p.defaultGroup === "fallback") {
			status = "fallback (keyless)";
		} else if (p.defaultGroup === "on-demand") {
			status = hasKey ? "on-demand (keyed)" : "on-demand (keyless)";
		} else if (p.defaultGroup === "fetch-only") {
			status = hasKey ? "fetch (keyed)" : "fetch (keyless)";
		} else if (p.defaultGroup === "opt-in-endpoint") {
			const hasEndpoint = Boolean(config.searxng?.endpoint);
			status = hasEndpoint ? "on (configured)" : "off (no endpoint)";
			inDefaultPool = hasEndpoint;
		} else if (p.defaultGroup === "paid-opt-in") {
			const src = config.deepseek?.keySource;
			status = src === "explicit" ? "on (paid key)" : src === "env-generic" ? "on-demand (env key)" : "off (paid, no key)";
			inDefaultPool = src === "explicit";
		} else if (hasKey) {
			status = "on (key configured)";
			inDefaultPool = true;
		} else {
			status = "off (no token)";
		}

		return {
			id: p.id,
			status,
			inDefaultPool,
			supportsSearch: p.supportsSearch,
			supportsFetch: p.supportsFetch,
			envVar: p.envVar,
			configKey: p.configKey,
			freeQuota: p.freeQuota,
			paid: Boolean(p.paid),
			signupUrl: p.signupUrl,
			note: p.note,
		};
	});
}

export function getDefaultSearchProviders(config = loadConfig()) {
	const list = ["keenable", "parallel", "exa", "anysearch"];
	if (config.keys?.tavily) list.push("tavily");
	if (config.keys?.baidu) list.push("baidu");
	if (config.searxng?.endpoint) list.push("searxng");
	if (config.deepseek?.keySource === "explicit") list.push("deepseek");
	return list;
}

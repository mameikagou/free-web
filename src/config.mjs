import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function getConfigPath() {
	if (process.env.FREE_WEB_CONFIG) return process.env.FREE_WEB_CONFIG;
	const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
	return path.join(xdg, "free-web", "config.json");
}

export function getCacheDir() {
	if (process.env.FREE_WEB_CACHE_DIR) return process.env.FREE_WEB_CACHE_DIR;
	const xdg = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
	return path.join(xdg, "free-web");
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

	return {
		keys: {
			keenable: pick("KEENABLE_API_KEY", "keenableApiKey"),
			parallel: pick("PARALLEL_API_KEY", "parallelApiKey"),
			tavily: pick("TAVILY_API_KEY", "tavilyApiKey"),
			baidu: pick("BAIDU_API_KEY", "baiduApiKey"),
		},
		clientName: String(process.env.FREE_WEB_CLIENT_NAME || fileCfg.clientName || "free-web").trim(),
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
		envVar: null,
		configKey: null,
		freeQuota: "Keyless public MCP",
		signupUrl: null,
		note: "Keyless MCP web_search_exa (strong for docs, GitHub, WeChat/Zhihu/Linux.do/V2EX)",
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
];

export function getProviderStatuses(config = loadConfig()) {
	return PROVIDER_CATALOG.map((p) => {
		const hasKey = Boolean(config.keys[p.id]);
		let status;
		let inDefaultPool = false;

		if (p.defaultGroup === "general") {
			status = hasKey ? "on (keyed)" : "on (keyless)";
			inDefaultPool = true;
		} else if (p.defaultGroup === "fallback") {
			status = "fallback (keyless)";
		} else if (p.defaultGroup === "on-demand") {
			status = "on-demand (keyless)";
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
			signupUrl: p.signupUrl,
			note: p.note,
		};
	});
}

export function getDefaultSearchProviders(config = loadConfig()) {
	const list = ["keenable", "parallel", "exa"];
	if (config.keys.tavily) list.push("tavily");
	if (config.keys.baidu) list.push("baidu");
	return list;
}

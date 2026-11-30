import {
	getDefaultSearchProviders,
	getProviderStatuses,
	loadConfig,
	PROVIDER_CATALOG,
} from "./config.mjs";
import { htmlToMarkdown, isBlockedOrThinContent } from "./html.mjs";
import { assertHttpUrl, fetchText, USER_AGENT } from "./http.mjs";
import { mergeMultiHits, runProvidersWithSoftQuorum } from "./merge.mjs";
import { searchArxiv } from "./providers/arxiv.mjs";
import { searchBaidu } from "./providers/baidu.mjs";
import { searchDdg } from "./providers/ddg.mjs";
import { isExaCoolingDown, searchExa } from "./providers/exa.mjs";
import {
	canonicalizeXStatusUrl,
	fetchFxTwitter,
	isXDomainUrl,
	isXNoiseUrl,
	parseXStatusUrl,
} from "./providers/fxtwitter.mjs";
import { searchGithub } from "./providers/github.mjs";
import { searchHn } from "./providers/hn.mjs";
import { fetchJina } from "./providers/jina.mjs";
import { fetchKeenable, searchKeenable } from "./providers/keenable.mjs";
import { fetchParallel, isParallelCoolingDown, searchParallel } from "./providers/parallel.mjs";
import { searchSearxng } from "./providers/searxng.mjs";
import { searchSov2ex } from "./providers/sov2ex.mjs";
import { fetchTavily, searchTavily } from "./providers/tavily.mjs";
import { searchWikipedia } from "./providers/wikipedia.mjs";
import { parseSearchQuery, resolveVerticalRoute } from "./query.mjs";

const SEARCH_ALIAS_MAP = new Map();
for (const p of PROVIDER_CATALOG) {
	if (!p.supportsSearch) continue;
	SEARCH_ALIAS_MAP.set(p.id, p.id);
	for (const alias of p.aliases) SEARCH_ALIAS_MAP.set(alias, p.id);
}

const SEARCH_RUNNERS = {
	keenable: searchKeenable,
	parallel: searchParallel,
	exa: searchExa,
	ddg: searchDdg,
	v2ex: searchSov2ex,
	hn: searchHn,
	github: searchGithub,
	arxiv: searchArxiv,
	wikipedia: searchWikipedia,
	tavily: searchTavily,
	baidu: searchBaidu,
	searxng: searchSearxng,
};

const VERTICAL_PROVIDERS = new Set(["v2ex", "hn", "github", "arxiv", "wikipedia"]);

export function resolveProviderList(rawProvider, config = loadConfig()) {
	const key = String(rawProvider || "auto").trim().toLowerCase();
	if (key === "auto" || key === "all") {
		return getDefaultSearchProviders(config);
	}
	if (key === "free" || key === "keyless" || key === "fast") {
		return ["keenable", "parallel", "exa"];
	}
	if (key === "dual") {
		return ["keenable", "parallel"];
	}

	const parts = key.split(",").map((s) => s.trim()).filter(Boolean);
	if (!parts.length) return null;

	const resolved = [];
	for (const part of parts) {
		const mapped = SEARCH_ALIAS_MAP.get(part);
		if (!mapped) return null;
		if (!resolved.includes(mapped)) resolved.push(mapped);
	}
	return resolved;
}

export async function search(query, options = {}) {
	const config = options.config || loadConfig();
	const rawProvider = String(options.provider || "auto").trim().toLowerCase();
	const providerList = resolveProviderList(rawProvider, config);
	if (!providerList) {
		throw new Error(
			`Unsupported provider "${options.provider}". Use auto, free, dual, keenable, parallel, exa, v2ex, hn, github, arxiv, wiki, ddg, tavily, baidu, searxng, or a comma list.`,
		);
	}

	const parsedQuery = parseSearchQuery(query, options.domains);
	const cleanQuery = parsedQuery.cleanQuery;
	const domains = parsedQuery.domains;
	const isDefaultMode =
		rawProvider === "auto" || rawProvider === "all" || rawProvider === "free" || rawProvider === "keyless";

	const defaultNum = providerList.length >= 3 ? 10 : providerList.length === 2 ? 8 : 5;
	const num = Math.max(1, Math.min(20, Number(options.num) || defaultNum));
	const maxSnippet = Math.max(100, Math.min(2000, Number(options.maxSnippet) || 600));
	const recency = options.recency ? String(options.recency).toLowerCase() : undefined;

	let activeProviders = [...providerList];
	if (activeProviders.length > 1 && activeProviders.includes("parallel") && isParallelCoolingDown(config)) {
		activeProviders = activeProviders.filter((p) => p !== "parallel");
	}
	if (activeProviders.length > 1 && activeProviders.includes("exa") && isExaCoolingDown(config)) {
		activeProviders = activeProviders.filter((p) => p !== "exa");
	}

	const verticalRoute = isDefaultMode ? resolveVerticalRoute(domains) : { exclusive: null, extra: [] };
	if (verticalRoute.extra.length) {
		for (const vp of [...verticalRoute.extra].reverse()) {
			if (!activeProviders.includes(vp)) activeProviders.unshift(vp);
		}
	}

	const runForPool = (pool) => {
		const perSource = pool.length === 1
			? num
			: Math.max(4, Math.min(10, Math.ceil(num * 0.6) + 1));

		const runner = (name, signal) => {
			const providerQuery = VERTICAL_PROVIDERS.has(name)
				? cleanQuery
				: cleanQuery || parsedQuery.rawQuery;
			return SEARCH_RUNNERS[name](providerQuery, {
				config,
				num: perSource,
				domains,
				recency,
				maxSnippet,
				rawQuery: parsedQuery.rawQuery,
				signal,
			});
		};
		return runProvidersWithSoftQuorum(pool, runner);
	};

	let fulfilled = [];
	let errors = [];

	// Fast-path exclusive vertical (e.g. site:news.ycombinator.com -> hn, site:github.com -> github).
	// Falls back to the general pool automatically if the vertical fails or returns 0 hits.
	if (verticalRoute.exclusive) {
		const verticalRes = await runForPool([verticalRoute.exclusive]);
		if (verticalRes.fulfilled.length && verticalRes.fulfilled[0].hits.length > 0) {
			fulfilled = verticalRes.fulfilled;
			errors = verticalRes.errors;
		} else {
			if (verticalRes.errors.length) {
				errors = [...verticalRes.errors];
			} else {
				errors = [`${verticalRoute.exclusive}: 0 hits, fell back to general pool`];
			}
			const generalRes = await runForPool(activeProviders);
			fulfilled = generalRes.fulfilled;
			errors = [...errors, ...generalRes.errors];
		}
	} else {
		const res = await runForPool(activeProviders);
		fulfilled = res.fulfilled;
		errors = res.errors;
	}

	// Last-resort keyless fallback when default search gets 0 fulfilled sources.
	if (fulfilled.length === 0 && isDefaultMode && !activeProviders.includes("ddg")) {
		const fallback = await runForPool(["ddg"]);
		fulfilled = fallback.fulfilled;
		errors = [...errors, ...fallback.errors];
	}

	if (fulfilled.length === 0) {
		throw new Error(`All search providers failed: ${errors.join(" | ")}`);
	}

	const targetsX = (domains || []).some((d) => d === "x.com" || d === "twitter.com");
	const cleanedFulfilled = targetsX
		? fulfilled.map((sr) => ({
				...sr,
				hits: (sr.hits || [])
					.filter((h) => !isXNoiseUrl(h.url, domains))
					.map((h) => {
						const canonical = canonicalizeXStatusUrl(h.url);
						return canonical !== h.url ? { ...h, url: canonical } : h;
					}),
			}))
		: fulfilled;

	const singleDomainScoped = Boolean(domains && domains.length === 1) || Boolean(verticalRoute.exclusive);
	const maxPerHost = singleDomainScoped ? 0 : 2;
	const hits = cleanedFulfilled.length === 1 && singleDomainScoped
		? cleanedFulfilled[0].hits.slice(0, num)
		: mergeMultiHits(cleanedFulfilled, num, { maxPerHost });

	return {
		query,
		providers: fulfilled.map((r) => r.provider),
		errors,
		hits,
	};
}

async function fetchLocalPage(url, { raw = false, timeoutMs = 10000 } = {}) {
	const href = assertHttpUrl(url);
	const { response, body } = await fetchText(href, {
		method: "GET",
		headers: {
			accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8",
			"accept-language": "en-US,en;q=0.9,zh-CN;q=0.8",
			"user-agent": USER_AGENT,
		},
		redirect: "follow",
		timeoutMs,
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}`);
	}

	const finalUrl = response.url || href;
	const contentType = (response.headers.get("content-type") || "").toLowerCase();

	if (raw || contentType.includes("text/plain") || contentType.includes("text/markdown") || contentType.includes("application/json")) {
		const clean = body.trim();
		if (!clean) throw new Error("empty response body");
		return { title: finalUrl, finalUrl, content: clean, source: "local" };
	}

	const { title, content } = htmlToMarkdown(body, finalUrl);
	if (isBlockedOrThinContent(title, content)) {
		throw new Error("local HTML looks JS-gated, blocked, or too short");
	}
	return { title, finalUrl, content, source: "local" };
}

const FETCH_MODE_ALIASES = {
	auto: "auto",
	local: "local",
	fxtwitter: "fxtwitter",
	x: "fxtwitter",
	twitter: "fxtwitter",
	keenable: "keenable",
	kn: "keenable",
	parallel: "parallel",
	pl: "parallel",
	jina: "jina",
	tavily: "tavily",
	tvly: "tavily",
};

export async function fetchPage(url, options = {}) {
	const config = options.config || loadConfig();
	const maxChars = Math.max(500, Math.min(40000, Number(options.maxChars) || 12000));
	const objective = options.objective ? String(options.objective).trim() : undefined;
	const rawMode = options.raw
		? "local"
		: String(options.provider || "auto").trim().toLowerCase();

	const mode = FETCH_MODE_ALIASES[rawMode];
	if (!mode) {
		throw new Error(
			`Unsupported fetch provider "${options.provider}". Use auto, local, fxtwitter, keenable, parallel, jina, or tavily.`,
		);
	}

	let chain;
	if (mode === "auto") {
		if (parseXStatusUrl(url)) {
			chain = ["fxtwitter", "keenable", "parallel", "jina"];
		} else if (isXDomainUrl(url)) {
			// X/Twitter non-status pages (profiles, search, etc.) always fail or login-gate on local fetch.
			chain = ["keenable", "parallel", "jina"];
		} else {
			chain = objective
				? ["keenable", "parallel", "local", "jina"]
				: ["local", "keenable", "parallel", "jina"];
		}
		if (config.keys?.tavily) chain.push("tavily");
		if (isParallelCoolingDown(config)) {
			chain = chain.filter((step) => step !== "parallel");
		}
	} else {
		chain = [mode];
	}

	const errors = [];
	for (const step of chain) {
		try {
			let res;
			if (step === "local") {
				res = await fetchLocalPage(url, {
					raw: Boolean(options.raw),
					timeoutMs: mode === "auto" ? 8000 : 15000,
				});
			} else if (step === "fxtwitter") {
				res = await fetchFxTwitter(url);
			} else if (step === "keenable") {
				res = await fetchKeenable(url, { config, maxChars, objective });
			} else if (step === "parallel") {
				res = await fetchParallel(url, { config, objective });
			} else if (step === "jina") {
				res = await fetchJina(url, { config });
			} else if (step === "tavily") {
				res = await fetchTavily(url, { config });
			}
			return { ...res, fallbacks: errors };
		} catch (err) {
			errors.push(`${step}: ${err?.message || err}`);
		}
	}

	throw new Error(`All fetch providers failed: ${errors.join(" | ")}`);
}

export { getProviderStatuses, loadConfig };

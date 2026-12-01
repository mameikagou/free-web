import {
	getDefaultSearchProviders,
	getProviderStatuses,
	loadConfig,
	PROVIDER_CATALOG,
} from "./config.mjs";
import { canonicalCacheUrl, getPageStore, isCacheDisabledByEnv } from "./cache.mjs";
import { parseLineAnchor, sliceContent, sliceLines } from "./content.mjs";
import { cleanSnippet, htmlToMarkdown, isBlockedOrThinContent } from "./html.mjs";
import { assertHttpUrl, fetchText, USER_AGENT } from "./http.mjs";
import { mergeMultiHits, rankHits, runProvidersWithSoftQuorum } from "./merge.mjs";
import { extractByObjective } from "./objective.mjs";
import { fetchAnysearch, isAnysearchCoolingDown, searchAnysearch } from "./providers/anysearch.mjs";
import { searchArxiv } from "./providers/arxiv.mjs";
import { searchBaidu } from "./providers/baidu.mjs";
import { searchDdg } from "./providers/ddg.mjs";
import { fetchDeepseek, searchDeepseek } from "./providers/deepseek.mjs";
import { isExaCoolingDown, searchExa } from "./providers/exa.mjs";
import {
	canonicalizeXStatusUrl,
	fetchFxTwitter,
	isXDomainUrl,
	isXNoiseUrl,
	parseXStatusUrl,
} from "./providers/fxtwitter.mjs";
import { searchGithub } from "./providers/github.mjs";
import { fetchGithub, parseGithubUrl } from "./providers/github-fetch.mjs";
import { searchHn } from "./providers/hn.mjs";
import { fetchJina } from "./providers/jina.mjs";
import { fetchKeenable, searchKeenable } from "./providers/keenable.mjs";
import { fetchParallel, isParallelCoolingDown, searchParallel } from "./providers/parallel.mjs";
import { searchSearxng } from "./providers/searxng.mjs";
import { searchSov2ex } from "./providers/sov2ex.mjs";
import { fetchTavily, searchTavily } from "./providers/tavily.mjs";
import { searchWikipedia } from "./providers/wikipedia.mjs";
import { parseSearchQuery, resolveVerticalRoute, urlMatchesAnyDomain } from "./query.mjs";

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
	anysearch: searchAnysearch,
	ddg: searchDdg,
	v2ex: searchSov2ex,
	hn: searchHn,
	github: searchGithub,
	arxiv: searchArxiv,
	wikipedia: searchWikipedia,
	tavily: searchTavily,
	baidu: searchBaidu,
	searxng: searchSearxng,
	deepseek: searchDeepseek,
};

const VERTICAL_PROVIDERS = new Set(["v2ex", "hn", "github", "arxiv", "wikipedia"]);

export function resolveProviderList(rawProvider, config = loadConfig()) {
	const key = String(rawProvider || "auto").trim().toLowerCase();
	if (key === "auto" || key === "all") {
		return getDefaultSearchProviders(config);
	}
	if (key === "free" || key === "keyless" || key === "fast") {
		return ["keenable", "parallel", "exa", "anysearch"];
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

/**
 * Per-source hit cleanup applied before merging (and on single-source paths):
 * exclusion hard-filter, snippet/title sanitizing, X/Twitter URL canonicalization.
 */
export function postprocessHits(hits, { domains, excludeDomains } = {}) {
	const targetsX = (domains || []).some((d) => d === "x.com" || d === "twitter.com");
	const out = [];
	for (const h of hits || []) {
		if (!h?.url) continue;
		if (excludeDomains?.length && urlMatchesAnyDomain(h.url, excludeDomains)) continue;
		if (targetsX && isXNoiseUrl(h.url, domains)) continue;
		let url = h.url;
		if (targetsX) url = canonicalizeXStatusUrl(url);
		out.push({
			...h,
			url,
			title: cleanSnippet(h.title) || url,
			snippet: cleanSnippet(h.snippet),
		});
	}
	return out;
}

export async function search(query, options = {}) {
	const config = options.config || loadConfig();
	const rawProvider = String(options.provider || "auto").trim().toLowerCase();
	const providerList = resolveProviderList(rawProvider, config);
	if (!providerList) {
		throw new Error(
			`Unsupported provider "${options.provider}". Use auto, free, dual, keenable, parallel, exa, anysearch, v2ex, hn, github, arxiv, wiki, ddg, tavily, baidu, deepseek, searxng, or a comma list.`,
		);
	}

	const parsedQuery = parseSearchQuery(query, options.domains, options.excludeDomains);
	const cleanQuery = parsedQuery.cleanQuery;
	const domains = parsedQuery.domains;
	const excludeDomains = parsedQuery.excludeDomains;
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
	if (activeProviders.length > 1 && activeProviders.includes("anysearch") && isAnysearchCoolingDown(config)) {
		activeProviders = activeProviders.filter((p) => p !== "anysearch");
	}

	const verticalRoute = isDefaultMode ? resolveVerticalRoute(domains) : { exclusive: null, extra: [] };
	if (verticalRoute.extra.length) {
		for (const vp of [...verticalRoute.extra].reverse()) {
			if (!activeProviders.includes(vp)) activeProviders.unshift(vp);
		}
	}

	const runForPool = (pool) => {
		let perSource = pool.length === 1
			? num
			: Math.max(4, Math.min(10, Math.ceil(num * 0.6) + 1));
		// Ask for a little extra when we will hard-filter excluded domains afterwards.
		if (excludeDomains?.length) perSource = Math.min(20, perSource + 2);

		const runner = (name, signal) => {
			const providerQuery = VERTICAL_PROVIDERS.has(name)
				? cleanQuery
				: cleanQuery || parsedQuery.rawQuery;
			return SEARCH_RUNNERS[name](providerQuery, {
				config,
				num: perSource,
				domains,
				excludeDomains,
				recency,
				maxSnippet,
				rawQuery: parsedQuery.rawQuery,
				signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
			});
		};
		return runProvidersWithSoftQuorum(pool, runner, { signal: options.signal });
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

	// Every exit path (single-source fast path included) goes through the same cleanup.
	const cleanedFulfilled = fulfilled.map((sr) => ({
		...sr,
		hits: postprocessHits(sr.hits, { domains, excludeDomains }),
	}));

	const singleDomainScoped = Boolean(domains && domains.length === 1) || Boolean(verticalRoute.exclusive);
	const maxPerHost = singleDomainScoped ? 0 : 2;
	const rank = {
		recency,
		domains,
		demoteHosts: config.rank?.demoteHosts,
		preferHosts: config.rank?.preferHosts,
	};
	const hits = cleanedFulfilled.length === 1 && singleDomainScoped
		? rankHits(cleanedFulfilled[0].hits, rank).slice(0, num)
		: mergeMultiHits(cleanedFulfilled, num, { maxPerHost, rank });

	return {
		query,
		providers: fulfilled.map((r) => r.provider),
		errors,
		hits,
		...(excludeDomains?.length ? { excludeDomains } : {}),
	};
}

async function fetchLocalPage(url, { raw = false, timeoutMs = 10000, signal } = {}) {
	const href = assertHttpUrl(url);
	const { response, body, truncated } = await fetchText(href, {
		method: "GET",
		headers: {
			accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8",
			"accept-language": "en-US,en;q=0.9,zh-CN;q=0.8",
			"user-agent": USER_AGENT,
		},
		redirect: "follow",
		timeoutMs,
		signal,
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}`);
	}

	const finalUrl = response.url || href;
	const contentType = (response.headers.get("content-type") || "").toLowerCase();

	if (raw || contentType.includes("text/plain") || contentType.includes("text/markdown") || contentType.includes("application/json")) {
		const clean = body.trim();
		if (!clean) throw new Error("empty response body");
		return { title: finalUrl, finalUrl, content: clean, source: "local", upstreamTruncated: Boolean(truncated) };
	}

	const { title, content } = htmlToMarkdown(body, finalUrl);
	if (isBlockedOrThinContent(title, content)) {
		throw new Error("local HTML looks JS-gated, blocked, or too short");
	}
	return { title, finalUrl, content, source: "local", upstreamTruncated: Boolean(truncated) };
}

const FETCH_MODE_ALIASES = {
	auto: "auto",
	local: "local",
	fxtwitter: "fxtwitter",
	x: "fxtwitter",
	twitter: "fxtwitter",
	github: "github",
	gh: "github",
	keenable: "keenable",
	kn: "keenable",
	parallel: "parallel",
	pl: "parallel",
	anysearch: "anysearch",
	as: "anysearch",
	jina: "jina",
	tavily: "tavily",
	tvly: "tavily",
	deepseek: "deepseek",
	ds: "deepseek",
};

/** First fetch pulls up to this many chars from length-aware upstreams (keenable). */
export const FETCH_CAP = 60000;
/** Hard ceiling of a cached document (lazy expansion stops here). */
export const FETCH_CAP_MAX = 200000;
const OBJECTIVE_STEPS = new Set(["keenable", "parallel"]);
/** Lifetime of a degraded fallback (specialized route failed) — memory only. */
const DEGRADED_TTL_MS = 60_000;

function resolveFetchChain(mode, href, { objective, config, githubRoute }) {
	if (mode !== "auto") return [mode];
	let chain;
	if (parseXStatusUrl(href)) {
		chain = ["fxtwitter", "keenable", "parallel", "anysearch", "jina"];
	} else if (isXDomainUrl(href)) {
		// X/Twitter non-status pages (profiles, search, etc.) always fail or login-gate on local fetch.
		chain = ["keenable", "parallel", "anysearch", "jina"];
	} else if (githubRoute) {
		chain = ["github", "local", "keenable", "parallel", "anysearch", "jina"];
	} else {
		chain = objective
			? ["keenable", "parallel", "local", "anysearch", "jina"]
			: ["local", "keenable", "parallel", "anysearch", "jina"];
	}
	if (config.keys?.tavily) chain.push("tavily");
	// Paid: last resort, and only when the user gave oh-my-search its own DeepSeek key.
	if (config.deepseek?.keySource === "explicit") chain.push("deepseek");
	if (isParallelCoolingDown(config)) {
		chain = chain.filter((step) => step !== "parallel");
	}
	if (isAnysearchCoolingDown(config)) {
		chain = chain.filter((step) => step !== "anysearch");
	}
	return chain;
}

async function runFetchStep(step, href, { config, raw, mode, objective, fetchCap, signal }) {
	if (step === "local") {
		return fetchLocalPage(href, { raw, timeoutMs: mode === "auto" ? 8000 : 15000, signal });
	}
	if (step === "fxtwitter") return fetchFxTwitter(href, { signal });
	if (step === "github") return fetchGithub(href, { config, signal });
	if (step === "keenable") {
		const res = await fetchKeenable(href, { config, maxChars: fetchCap, objective, signal });
		return objective ? { ...res, extraction: "excerpt" } : res;
	}
	if (step === "parallel") {
		const res = await fetchParallel(href, { config, objective, signal });
		return objective && res.extraction !== "full" ? { ...res, extraction: "excerpt" } : res;
	}
	if (step === "anysearch") return fetchAnysearch(href, { config, signal });
	if (step === "jina") return fetchJina(href, { config, signal });
	if (step === "tavily") return fetchTavily(href, { config, signal });
	if (step === "deepseek") return fetchDeepseek(href, { config, signal });
	throw new Error(`unknown step ${step}`);
}

/** Normalize a provider result into a cacheable full document (content capped at FETCH_CAP_MAX). */
function toDocument(res) {
	let content = String(res.content ?? "").replace(/\s+$/, "");
	let upstreamTruncated = Boolean(res.upstreamTruncated);
	let upstreamTotalChars = res.upstreamTotalChars;
	let cappedByUs = false;
	if (content.length > FETCH_CAP_MAX) {
		cappedByUs = true;
		upstreamTotalChars = Math.max(upstreamTotalChars || 0, content.length);
		content = content.slice(0, FETCH_CAP_MAX);
		upstreamTruncated = true;
	}
	if (upstreamTruncated && upstreamTotalChars && upstreamTotalChars <= content.length) {
		upstreamTotalChars = undefined;
	}
	const doc = {
		title: res.title,
		finalUrl: res.finalUrl,
		content,
		source: res.source,
		extraction: res.extraction || "full",
		upstreamTruncated,
	};
	if (cappedByUs) doc.truncatedBy = "oh-my-search";
	for (const k of ["upstreamTotalChars", "publishedAt", "githubKind", "meta", "private", "apiCalls", "etagHits", "apiRemaining", "authSource"]) {
		const v = k === "upstreamTotalChars" ? upstreamTotalChars : res[k];
		if (v !== undefined && v !== null && v !== "") doc[k] = v;
	}
	return doc;
}

/**
 * Fetch a page as clean Markdown with honest pagination metadata.
 *
 * options: { provider, maxChars (window, 500–40000, default 12000), offset, objective, raw, noCache, config }
 * Returns { title, finalUrl, content (window only), source, totalChars, offset, shownChars, nextOffset, hasMore,
 *           cached, cacheAgeMs?, upstreamTruncated, upstreamTotalChars?, extraction, objectiveApplied?, fallbacks, ... }
 */
export async function fetchPage(url, options = {}) {
	const config = options.config || loadConfig();
	const maxChars = Math.max(500, Math.min(40000, Number(options.maxChars) || 12000));
	const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
	const objective = options.objective ? String(options.objective).trim() || undefined : undefined;
	const raw = Boolean(options.raw);
	// noCache = bypass *reads* only: a fresh successful fetch still refreshes the cache (so a bad entry self-heals).
	// OMS_NO_CACHE=1 (or legacy FREE_WEB_NO_CACHE=1) disables reads and writes entirely (enforced inside the store).
	const bypassRead = Boolean(options.noCache) || isCacheDisabledByEnv();
	const signal = options.signal;
	const rawMode = raw ? "local" : String(options.provider || "auto").trim().toLowerCase();

	const mode = FETCH_MODE_ALIASES[rawMode];
	if (!mode) {
		throw new Error(
			`Unsupported fetch provider "${options.provider}". Use auto (recommended), local, keenable, parallel, anysearch, jina, tavily, or deepseek.`,
		);
	}

	const href = assertHttpUrl(url);
	const githubRoute = parseGithubUrl(href);
	const chain = resolveFetchChain(mode, href, { objective: offset === 0 ? objective : undefined, config, githubRoute });
	const store = options.store || getPageStore();
	const cacheKey = `${canonicalCacheUrl(href)}|${mode}|${raw ? "raw" : "md"}`;

	// Objective: a cached full copy (or any full document a step returns, e.g. GitHub/local/jina) is answered by the
	// local BM25 extractor in buildView(). Only an uncached regular page tries remote objective-aware readers first.
	const localObjective = Boolean(objective) && offset === 0;

	// Specialized routes (GitHub API / FxTwitter): when they fail and a generic reader answers instead, that answer
	// is a degraded page shell — keep it briefly in memory only, never on disk, so one network blip can't stick.
	const primaryStep = mode === "auto" && (chain[0] === "github" || chain[0] === "fxtwitter") ? chain[0] : null;
	const remember = (doc) => {
		if (doc.extraction !== "full") return;
		if (primaryStep && doc.source !== primaryStep) {
			store.set(cacheKey, doc, { disk: false, ttlMs: DEGRADED_TTL_MS });
		} else {
			store.set(cacheKey, doc, { disk: !doc.private });
		}
	};

	let cachedEntry = bypassRead ? null : store.get(cacheKey);
	const fetchCapFor = (need) => Math.min(FETCH_CAP_MAX, Math.max(FETCH_CAP, need));

	// Lazy expansion: the reader paged past what we hold, but upstream (keenable) has more.
	if (
		cachedEntry &&
		cachedEntry.value.source === "keenable" &&
		cachedEntry.value.upstreamTruncated &&
		!cachedEntry.value.expansionExhausted &&
		// paging past what we hold, or extracting an objective (which should see the whole document)
		(offset + maxChars > cachedEntry.value.content.length || localObjective) &&
		cachedEntry.value.content.length < FETCH_CAP_MAX
	) {
		try {
			const held = cachedEntry.value.content.length;
			const want = fetchCapFor(Math.max((cachedEntry.value.upstreamTotalChars || 0) + 100, offset + maxChars + 1000, held * 2));
			const expanded = toDocument(await fetchKeenable(href, { config, maxChars: want, signal }));
			if (expanded.content.length > held) {
				remember(expanded);
				cachedEntry = null;
				return buildView(expanded, { offset, maxChars, cached: false, objective, href, fallbacks: [] });
			}
			// Upstream gave nothing more: remember that so later pages don't re-request (keeps the original expiry).
			const exhausted = { ...cachedEntry.value, expansionExhausted: true };
			const left = store.ttlMs - (Date.now() - cachedEntry.storedAt);
			if (left > 1000) store.set(cacheKey, exhausted, { disk: !exhausted.private, ttlMs: left });
			cachedEntry = { ...cachedEntry, value: exhausted };
		} catch (err) {
			if (signal?.aborted) throw err;
			// transient failure: keep the cached prefix
		}
	}

	if (cachedEntry) {
		return buildView(cachedEntry.value, {
			offset,
			maxChars,
			cached: true,
			cacheAgeMs: Date.now() - cachedEntry.storedAt,
			objective,
			href,
			fallbacks: [],
		});
	}

	const flightKey = `${cacheKey}|${localObjective ? `obj:${objective}` : "full"}|${bypassRead ? "nc" : "c"}`;
	const run = async () => {
		const errors = [];
		for (const step of chain) {
			signal?.throwIfAborted();
			try {
				const res = await runFetchStep(step, href, {
					config,
					raw,
					mode,
					objective: OBJECTIVE_STEPS.has(step) && localObjective ? objective : undefined,
					fetchCap: fetchCapFor(offset + maxChars + 1000),
					signal,
				});
				const doc = toDocument(res);
				remember(doc);
				return { doc, cached: false, errors };
			} catch (err) {
				if (signal?.aborted) throw signal.reason ?? err;
				errors.push(`${step}: ${err?.message || err}`);
			}
		}
		throw new Error(`All fetch providers failed: ${errors.join(" | ")}`);
	};
	// Callers with their own abort signal don't share in-flight work (one caller's cancel must not fail another).
	const { doc, cached, cacheAgeMs, errors } = signal ? await run() : await store.coalesce(flightKey, run);
	return buildView(doc, { offset, maxChars, cached, cacheAgeMs, objective, href, fallbacks: errors });
}

function buildView(doc, { offset, maxChars, cached, cacheAgeMs, objective, href, fallbacks }) {
	let text = doc.content;
	let lineRange;
	if (doc.githubKind === "blob") {
		let fragment = "";
		try {
			fragment = new URL(href).hash;
		} catch {}
		const anchor = parseLineAnchor(fragment);
		if (anchor) {
			const sel = sliceLines(doc.content, anchor.from, anchor.to);
			lineRange = { from: sel.from, to: sel.to, totalLines: sel.totalLines };
			text = sel.text;
		}
	}
	const win = sliceContent(text, offset, maxChars);
	const out = {
		title: doc.title,
		finalUrl: doc.finalUrl,
		content: win.text,
		source: doc.source,
		totalChars: win.totalChars,
		offset: win.offset,
		shownChars: win.shownChars,
		nextOffset: win.nextOffset,
		hasMore: win.hasMore,
		cached: Boolean(cached),
		upstreamTruncated: Boolean(doc.upstreamTruncated),
		extraction: doc.extraction || "full",
		fallbacks: fallbacks || [],
	};
	if (cached && typeof cacheAgeMs === "number") out.cacheAgeMs = cacheAgeMs;
	if (doc.upstreamTotalChars) out.upstreamTotalChars = doc.upstreamTotalChars;
	if (doc.truncatedBy) out.truncatedBy = doc.truncatedBy;
	if (objective) {
		out.objective = objective;
		if (doc.extraction === "excerpt") {
			out.objectiveApplied = true;
			out.objectiveSource = doc.source;
		} else if (offset > 0) {
			out.objectiveApplied = false;
			out.objectiveNote = "objective ignored because offset was given (offsets address the full document)";
		} else if (lineRange) {
			out.objectiveApplied = false;
			out.objectiveNote = "objective ignored: the URL's #L line anchor selects the text";
		} else {
			// Local BM25 over the full document; never written back to the cache (the cache keeps the full page).
			const ex = extractByObjective(doc.content, objective, { maxChars });
			if (ex.applied) {
				Object.assign(out, {
					content: ex.content,
					extraction: "excerpt",
					shownChars: ex.content.length,
					offset: 0,
					nextOffset: null,
					hasMore: false,
					objectiveApplied: true,
					objectiveSource: "local-bm25",
					excerptOf: { totalChars: win.totalChars, matchedBlocks: ex.matchedBlocks, totalBlocks: ex.totalBlocks },
				});
			} else {
				out.objectiveApplied = false;
				out.objectiveNote = `objective not applied (${ex.note}); returned the document from the start — page with offset`;
			}
		}
	}
	if (lineRange) out.lineRange = lineRange;
	for (const k of ["publishedAt", "githubKind", "meta", "private", "apiCalls", "etagHits", "apiRemaining", "authSource"]) {
		if (doc[k] !== undefined) out[k] = doc[k];
	}
	return out;
}

// Public API surface used by the frontends (CLI, MCP server, Pi extension). Keep it the only entry they need.
export { getProviderStatuses, loadConfig };
export {
	APP_NAME,
	getCacheDir,
	getConfigPath,
	getDefaultSearchProviders,
	isTruthy,
	PROVIDER_CATALOG,
	readEnv,
} from "./config.mjs";
export { formatPageFooter, sliceContent } from "./content.mjs";
export { clampText } from "./http.mjs";
export { extractByObjective } from "./objective.mjs";
export {
	AGENT_TOOLS,
	FETCH_CONTENT_TOOL,
	formatDateTag,
	formatFetchedPageForTool,
	formatSearchResultForTool,
	runFetchContent,
	runWebSearch,
	ToolInputError,
	WEB_SEARCH_TOOL,
} from "./agent-tools.mjs";

/** Version of the core package (read once from packages/core/package.json). */
export { CORE_VERSION } from "./version.mjs";

import { normalizeUrlForDedup, recencyToIsoDate } from "./http.mjs";
import { LOCALE_SEGMENTS } from "./locale.mjs";
import { urlMatchesPathFilter } from "./query.mjs";

/**
 * Conservative built-in demotion list: content-farm / scraper mirrors that mostly re-host other people's posts.
 * Original-content communities (github.com, v2ex.com, zhihu.com, juejin.cn, linux.do, official docs…) are never here.
 * Extend with config `rank.demoteHosts`; `rank.preferHosts` (or an explicit site:/--domain) overrides a demotion.
 */
export const DEFAULT_DEMOTE_HOSTS = Object.freeze([
	"csdn.net",
	"jb51.net",
	"codenong.com",
	"iter01.com",
	"programmersought.com",
	"codeleading.com",
	"developpaper.com",
	"twblogs.net",
]);

function hostOf(rawUrl) {
	try {
		return new URL(String(rawUrl || "").trim()).hostname.toLowerCase().replace(/^www\./, "");
	} catch {
		return "";
	}
}

function hostMatches(host, list) {
	return Boolean(host) && list.some((d) => host === d || host.endsWith(`.${d}`));
}

const DAY_MS = 86400 * 1000;

function isoDaysAgo(days, now = Date.now()) {
	return new Date(now - days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Cutoff date used for *local* ranking/filtering. Providers keep the looser `recencyToIsoDate` window (day = 2 days)
 * as an upstream filter so timezone skew never drops a fresh post; locally "day" means since yesterday (UTC date),
 * so a post from three days ago is no longer treated as in-window.
 */
export function rankCutoffIso(recency, now = Date.now()) {
	if (!recency) return undefined;
	if (recency === "day") return isoDaysAgo(1, now);
	return recencyToIsoDate(recency);
}

function hitDate(hit) {
	const date = String(hit.publishedAt || hit.updatedAt || "").slice(0, 10);
	return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "";
}

/**
 * Which bucket a hit falls in for a recency window: 0 = dated inside the window, 1 = undated, 2 = dated before it.
 * The date is publishedAt, else updatedAt (crawl time never counts).
 */
export function recencyBucket(hit, cutoffIso) {
	if (!cutoffIso) return 0;
	const date = hitDate(hit);
	if (!date) return 1;
	return date >= cutoffIso ? 0 : 2;
}

/** Tier offset that keeps every stale hit behind every in-window / undated hit, whatever prefer/path bonuses apply. */
const STALE_TIER = 10;

/**
 * Stable bucket re-ranking. Every hit gets a tier; hits are stably sorted by tier, so inside a tier the
 * consensus / round-robin order produced by the merger is untouched.
 *   tier = recency bucket (only when `recency` is set: 0 in-window, 1 undated, stale → STALE_TIER)
 *        + 1 if the host is demoted (built-in list + rank.demoteHosts; skipped when the user targeted that host)
 *        - 1 if the host is in rank.preferHosts
 *        - 1 if the URL sits under a `site:host/path` prefix the user asked for (pathFilters)
 *        + 2 for machine-oriented `llms.txt` / `llms-full.txt` dumps (unless the query mentions llms or targets the host)
 *        + 2 if the title is a loading / bot-check shell ("Just a moment..."), else + 1 if only the snippet is
 * Non-stale tiers span -2..5 and stale ones start at STALE_TIER-2, so no bonus or penalty can move a hit across the
 * fresh/stale boundary: preferHosts / path matches reorder hits within each group only.
 * @param {Array} hits
 * @param {{ recency?: string, demoteHosts?: string[], preferHosts?: string[], domains?: string[], useDefaultDemotions?: boolean, pathFilters?: Array<{host: string, pathPrefix: string}>, now?: number }} opts
 */
function computeRankedEntries(hits, opts = {}) {
	const cutoff = rankCutoffIso(opts.recency, opts.now);
	const prefer = opts.preferHosts || [];
	const pathFilters = opts.pathFilters || [];
	const targeted = (opts.domains || []).map((d) => String(d).toLowerCase().replace(/^www\./, ""));
	const isTargeted = (host) => targeted.some((t) => host === t || host.endsWith(`.${t}`));
	const demote = [...(opts.useDefaultDemotions === false ? [] : DEFAULT_DEMOTE_HOSTS), ...(opts.demoteHosts || [])].filter(
		(d) => !hostMatches(d, prefer) && !targeted.some((t) => t === d || t.endsWith(`.${d}`) || d.endsWith(`.${t}`)),
	);
	const wantsLlmsTxt = /llms/i.test(String(opts.query || ""));
	const qualityPenalty = (h) => {
		let p = 0;
		if (!wantsLlmsTxt && isLlmsTxtUrl(h.url) && !isTargeted(hostOf(h.url))) p += 2;
		if (isShellText(h.title)) p += 2;
		else if (isShellText(h.snippet)) p += 1;
		return p;
	};
	const tiered = hits.map((h, i) => {
		const host = hostOf(h.url);
		const bucket = recencyBucket(h, cutoff);
		const demoted = hostMatches(host, demote);
		const qPenalty = qualityPenalty(h);
		const penalized = demoted || qPenalty > 0;
		const band = bucket === 2 ? 2 : penalized ? 1 : 0;
		const tier =
			(bucket === 2 ? STALE_TIER : bucket) +
			(demoted ? 1 : 0) +
			qPenalty -
			(hostMatches(host, prefer) ? 1 : 0) -
			(pathFilters.some((f) => urlMatchesPathFilter(h.url, f)) ? 1 : 0);
		return { h, i, tier, band };
	});
	tiered.sort((a, b) => a.tier - b.tier || a.i - b.i);
	return tiered;
}

export function rankHits(hits, opts = {}) {
	if (!hits?.length) return hits;
	const entries = computeRankedEntries(hits, opts);
	// Nothing moved → hand back the caller's array (callers and tests rely on identity for the no-op case).
	if (entries.every((t, idx) => t.i === idx)) return hits;
	return entries.map((t) => t.h);
}

const RECENCY_SPAN_DAYS = { day: 1, week: 7, month: 30, year: 365 };

/**
 * Keep clearly out-of-window hits out of a `recency` result list (input should already be rank-ordered):
 *   - no in-window/undated hit at all → keep everything (stale hits beat an empty answer);
 *   - at least min(limit, 3) in-window/undated hits → drop every stale hit;
 *   - otherwise backfill only "near-stale" hits dated within one more window (at least 7 days) before the cutoff,
 *     and drop the ancient ones (e.g. a 2022 post under --recency day).
 * Undated hits count as fresh because many engines never report a date; the ranker already puts dated
 * in-window hits first.
 */
export function applyRecencyCutoff(hits, recency, limit, now = Date.now()) {
	const cutoff = rankCutoffIso(recency, now);
	if (!cutoff || !hits?.length) return hits;
	const isStale = (h) => recencyBucket(h, cutoff) === 2;
	const mark = (h) => (isStale(h) ? { ...h, recencyBackfilled: true } : h);
	const fresh = hits.filter((h) => !isStale(h));
	if (!fresh.length) return hits.map(mark);
	const enough = Math.min(Math.max(1, Number(limit) || 1), 3);
	if (fresh.length >= enough) return fresh;
	const spanDays = Math.max(RECENCY_SPAN_DAYS[recency] || 7, 7);
	const floor = new Date(Date.parse(`${cutoff}T00:00:00Z`) - spanDays * DAY_MS).toISOString().slice(0, 10);
	return hits.filter((h) => !isStale(h) || hitDate(h) >= floor).map(mark);
}

/** `…/llms.txt` and `…/llms-full.txt`: whole-site dumps written for crawlers, rarely the page a reader wants. */
export function isLlmsTxtUrl(rawUrl) {
	try {
		return /\/llms(?:-full|-small|-ctx)?\.txt$/i.test(new URL(String(rawUrl || "")).pathname);
	} catch {
		return false;
	}
}

const SHELL_TEXTS = new Set([
	"loading",
	"loading please wait",
	"please wait",
	"just a moment",
	"one moment please",
	"redirecting",
	"attention required cloudflare",
	"checking your browser before accessing",
	"checking if the site connection is secure",
	"verifying you are human this may take a few seconds",
	"you need to enable javascript to run this app",
	"please enable javascript to continue",
	"please enable javascript and cookies to continue",
	"enable javascript and cookies to continue",
	"javascript is required",
	"this site requires javascript",
	"请稍候",
	"加载中",
	"正在加载",
	"正在加载 请稍候",
	"页面加载中",
]);

const REPEATED_SHELL_RE =
	/^(?:loading|please wait|just a moment|加载中|正在加载|请稍候)(?:\s+(?:loading|please wait|just a moment|加载中|正在加载|请稍候))*$/;

/**
 * True when the whole text is a loading / bot-check / "enable JavaScript" placeholder (what CSR apps and challenge
 * pages show crawlers). Exact phrase match (or repeated loading tokens) after folding punctuation, so a real title
 * such as "Enable JavaScript in Chrome" is never treated as a shell.
 */
export function isShellText(text) {
	const raw = String(text || "").trim();
	if (!raw || raw.length > 600) return false;
	const norm = raw
		.toLowerCase()
		.replace(/[’']/g, "'")
		.replace(/[^\p{L}\p{N}']+/gu, " ")
		.trim();
	if (!norm) return false;
	if (REPEATED_SHELL_RE.test(norm)) return true;
	if (raw.length > 160) return false;
	// Vue CLI's default noscript text names the app: "We're sorry but <app> doesn't work properly without JavaScript…"
	return SHELL_TEXTS.has(norm) || /^we're sorry but .{1,60} doesn't work properly without javascript enabled( please enable it to continue)?$/.test(norm);
}

/**
 * Default multi-source search budget. Kept inside an agent's ~10s synchronous window:
 * - hardTimeoutMs: absolute cap for one pool;
 * - quorum (>= 2 sources with hits): close at max(quorumAt + graceMs, start + softTotalMs);
 * - only 1 source with hits: close at max(firstOkAt + graceMs, start + soloTotalMs);
 * - nobody with hits: wait for every source to settle or for hardTimeoutMs.
 */
export const SEARCH_BUDGET = Object.freeze({
	hardTimeoutMs: 9000,
	softTotalMs: 4000,
	graceMs: 1200,
	soloTotalMs: 6500,
	singleTimeoutMs: 12000,
});

/**
 * Runs `runner(name, signal)` for every provider in parallel and resolves with
 * `{ fulfilled, errors, timings }` following the SEARCH_BUDGET timeline. Losers are aborted.
 * `timings[]`: `{ name, ms, status: "ok"|"empty"|"error"|"cut", hits }` (cut = we stopped waiting).
 */
export async function runProvidersWithSoftQuorum(providerNames, runner, options = {}) {
	const singleTimeoutMs = options.singleTimeoutMs ?? SEARCH_BUDGET.singleTimeoutMs;
	const hardTimeoutMs = options.hardTimeoutMs ?? SEARCH_BUDGET.hardTimeoutMs;
	const softTotalMs = options.softTotalMs ?? SEARCH_BUDGET.softTotalMs;
	const graceMs = options.softGraceMs ?? options.graceMs ?? SEARCH_BUDGET.graceMs;
	const soloTotalMs = options.soloTotalMs ?? SEARCH_BUDGET.soloTotalMs;
	const outer = options.signal;
	outer?.throwIfAborted();
	const tStart = Date.now();

	if (providerNames.length === 1) {
		const name = providerNames[0];
		const ctrl = new AbortController();
		const timer = setTimeout(
			() => ctrl.abort(Object.assign(new Error("timeout"), { abortKind: "timeout" })),
			singleTimeoutMs,
		);
		try {
			const val = await runner(name, outer ? AbortSignal.any([ctrl.signal, outer]) : ctrl.signal);
			const hits = val?.hits?.length || 0;
			return {
				fulfilled: [val],
				errors: [],
				timings: [{ name, ms: Date.now() - tStart, status: hits ? "ok" : "empty", hits }],
			};
		} catch (err) {
			if (outer?.aborted) throw outer.reason ?? err;
			const cut = ctrl.signal.aborted;
			return {
				fulfilled: [],
				errors: [`${name}: ${cut ? "timeout" : err?.message || err}`],
				timings: [{ name, ms: Date.now() - tStart, status: cut ? "cut" : "error", hits: 0 }],
			};
		} finally {
			clearTimeout(timer);
		}
	}

	const controllers = providerNames.map(() => new AbortController());
	const results = new Array(providerNames.length).fill(null);
	const timings = new Array(providerNames.length).fill(null);
	let settledCount = 0;
	let okCount = 0;
	let firstOkAt = 0;
	let quorumAt = 0;
	let softTimer = null;
	let softTarget = Number.POSITIVE_INFINITY;
	let hardTimer = null;
	const minQuorum = Math.min(2, providerNames.length);
	let onOuterAbort = null;

	await new Promise((resolve) => {
		let finished = false;
		const finish = (kind = "soft-timeout") => {
			if (finished) return;
			finished = true;
			if (softTimer) clearTimeout(softTimer);
			if (hardTimer) clearTimeout(hardTimer);
			const ms = Date.now() - tStart;
			for (let i = 0; i < controllers.length; i++) {
				if (!results[i]) {
					const abortReason = kind === "outer"
						? (outer?.reason ?? Object.assign(new Error("aborted"), { abortKind: "caller" }))
						: Object.assign(new Error(kind), { abortKind: kind });
					results[i] = { status: "rejected", name: providerNames[i], reason: kind === "outer" ? (abortReason?.message || "aborted") : kind };
					timings[i] = { name: providerNames[i], ms, status: "cut", hits: 0 };
					controllers[i].abort(abortReason);
				}
			}
			resolve();
		};

		hardTimer = setTimeout(() => finish("hard-timeout"), hardTimeoutMs);
		onOuterAbort = () => finish("outer");
		outer?.addEventListener("abort", onOuterAbort, { once: true });

		const rescheduleSoftDeadline = () => {
			if (okCount === 0) return;
			let target = Number.POSITIVE_INFINITY;
			if (okCount >= minQuorum) target = Math.max(quorumAt + graceMs, tStart + softTotalMs);
			if (okCount >= 1) target = Math.min(target, Math.max(firstOkAt + graceMs, tStart + soloTotalMs));
			if (target >= softTarget) return;
			softTarget = target;
			if (softTimer) clearTimeout(softTimer);
			softTimer = setTimeout(() => finish("soft-timeout"), Math.max(0, target - Date.now()));
		};

		const settle = (idx, record, timing) => {
			if (results[idx]) return;
			results[idx] = record;
			timings[idx] = timing;
			settledCount++;
			if (settledCount === providerNames.length) finish();
			else rescheduleSoftDeadline();
		};

		providerNames.forEach((name, idx) => {
			Promise.resolve()
				.then(() => runner(name, controllers[idx].signal))
				.then((val) => {
					if (results[idx]) return;
					const hits = val?.hits?.length || 0;
					if (hits) {
						okCount++;
						const now = Date.now();
						if (okCount === 1) firstOkAt = now;
						if (okCount === minQuorum) quorumAt = now;
					}
					settle(idx, { status: "fulfilled", name, value: val }, {
						name,
						ms: Date.now() - tStart,
						status: hits ? "ok" : "empty",
						hits,
					});
				})
				.catch((err) => {
					settle(idx, { status: "rejected", name, reason: err?.message || String(err) }, {
						name,
						ms: Date.now() - tStart,
						status: "error",
						hits: 0,
					});
				});
		});
	});

	if (onOuterAbort) outer?.removeEventListener("abort", onOuterAbort);
	outer?.throwIfAborted();
	const fulfilled = [];
	const errors = [];
	for (const r of results) {
		if (r?.status === "fulfilled") fulfilled.push(r.value);
		else if (r) errors.push(`${r.name}: ${r.reason}`);
	}
	return { fulfilled, errors, timings: timings.filter(Boolean) };
}

const CC_SLDS = new Set(["com", "net", "org", "edu", "gov", "ac", "co", "or", "ne", "go"]);
const MULTI_TENANT_BASES = new Set([
	"github.io",
	"gitlab.io",
	"readthedocs.io",
	"substack.com",
	"pages.dev",
	"vercel.app",
	"netlify.app",
	"blogspot.com",
	"wordpress.com",
	"notion.site",
	"hashnode.dev",
]);

export function getBaseHost(rawUrl) {
	try {
		const host = new URL(String(rawUrl || "").trim()).hostname.toLowerCase().replace(/^www\./, "");
		// Collapse common mobile / regional mirror subdomains (e.g. m.sina.cn, 3g.sina.com.cn, finance.sina.com.cn),
		// while preserving 3-label country-code SLDs (com.tw, co.uk, edu.cn…) and multi-tenant hosts (user.github.io…).
		const parts = host.split(".");
		if (parts.length >= 3) {
			const tail2 = parts.slice(-2).join(".");
			const tld = parts[parts.length - 1];
			const sld = parts[parts.length - 2];
			if (MULTI_TENANT_BASES.has(tail2) || (tld.length === 2 && CC_SLDS.has(sld))) {
				return parts.slice(-3).join(".");
			}
			return tail2;
		}
		return host;
	} catch {
		return "";
	}
}

export function normalizeTitleFingerprint(title) {
	const raw = String(title || "").trim();
	if (!raw) return "";
	// Strip trailing " - Site Name" / " | Site Name" / " — Site Name" suffixes before fingerprinting
	// (up to two levels: "Topic - Category - Forum"), as long as a meaningful head remains.
	const fold = (s) => s.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
	let head = raw;
	for (let i = 0; i < 2; i += 1) {
		const next = head.replace(/\s+(?:[-–—|_·]\s+[^-–—|_·]{1,40})$/, "").trim();
		if (!next || next === head || fold(next).length < 10) break;
		head = next;
	}
	const norm = fold(head);
	// Only fingerprint meaningful titles (>= 10 chars) so short generic labels don't collide
	return norm.length >= 10 ? norm.slice(0, 64) : "";
}

/** Head of a title with up to two " - Site" suffixes removed (same rule as normalizeTitleFingerprint). */
function titleHead(title) {
	const fold = (s) => s.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
	let head = String(title || "").trim();
	for (let i = 0; i < 2; i += 1) {
		const next = head.replace(/\s+(?:[-–—|_·]\s+[^-–—|_·]{1,40})$/, "").trim();
		if (!next || next === head || fold(next).length < 10) break;
		head = next;
	}
	return head;
}

/**
 * Is a title specific enough that the same headline on two different sites means a syndicated copy?
 * Generic doc titles ("Getting Started | Rollup" vs "Getting Started - Vite") are not.
 */
export function isSpecificTitle(title) {
	const head = titleHead(title);
	const cjk = (head.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu) || []).length;
	if (cjk >= 14) return true;
	const latin = head.replace(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu, " ").trim();
	const words = latin.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
	return latin.replace(/\s+/g, " ").length >= 24 && words.length >= 4;
}

/**
 * Title-dedup keys: same registrable site + fingerprint always dedups (translated / mirrored copies);
 * across sites only high-specificity headlines do (news syndication), never short generic titles.
 */
function titleDedupKeys(item) {
	const fp = normalizeTitleFingerprint(item?.title);
	if (!fp) return null;
	return { site: `${getBaseHost(item.url)}|${fp}`, cross: isSpecificTitle(item.title) ? fp : "" };
}


/** Leading locale segment of a URL path (`/en-US/news/1` → "en-us"), or "" when there is none. */
export function urlLocale(rawUrl) {
	try {
		const segs = new URL(String(rawUrl || "").trim()).pathname.split("/").filter(Boolean);
		if (segs.length < 2) return ""; // `/en` alone is a locale home page, not a mirror of anything
		const first = segs[0].toLowerCase().replace(/_/g, "-");
		return LOCALE_SEGMENTS.has(first) ? first : "";
	} catch {
		return "";
	}
}

/**
 * Dedup key that folds language mirrors together: `site.com/ja-JP/news/1` and `site.com/news/1` share a key.
 * The locale prefix is only stripped when a non-empty path follows, so `site.com/en` and `site.com/` stay apart.
 * Built on normalizeUrlForDedup, whose own public behavior is unchanged.
 */
export function normalizeLocaleMirrorKey(rawUrl) {
	return mirrorInfo(rawUrl).key;
}

/** Query parameters that only pick a UI / translation language (`?tl=zh`, `?hl=en`). */
const LOCALE_QUERY_PARAMS = ["hl", "tl", "lang", "locale", "language"];
/** Discourse topic URLs: `/t/<slug>/<id>[/<post>]`, `/t/<id>[/<post>]`, optionally under one sub-folder. */
const DISCOURSE_TOPIC_RE = /^((?:\/[^/]+)?)\/t\/([^/]+)(?:\/(\d+))?(?:\/(\d+))?\/?$/;

/**
 * Mirror folding for dedup:
 *   - leading locale path segment (`/ja-JP/news/1` → `/news/1`);
 *   - language-only query params (`?tl=zh-hans`);
 *   - Discourse topic variants: slug / no slug / `/<post>` floor and the `?u=` share tag all fold to `/t/<id>`.
 * `penalty` ranks variants of one key (lower = more canonical): floor link 4, slug-less 2, locale param 1.
 */
function mirrorInfo(rawUrl) {
	const locale = urlLocale(rawUrl);
	let u;
	try {
		u = new URL(String(rawUrl || "").trim());
	} catch {
		return { key: normalizeUrlForDedup(rawUrl), locale, penalty: 0 };
	}
	let penalty = 0;
	if (locale) u.pathname = `/${u.pathname.split("/").filter(Boolean).slice(1).join("/")}`;
	for (const p of LOCALE_QUERY_PARAMS) {
		if (u.searchParams.has(p)) {
			u.searchParams.delete(p);
			penalty = Math.max(penalty, 1);
		}
	}
	const topic = u.pathname.match(DISCOURSE_TOPIC_RE);
	if (topic) {
		const [, prefix, first, second, third] = topic;
		const firstIsId = /^\d+$/.test(first);
		let id = "";
		let floor = false;
		let slugless = false;
		if (!firstIsId && second) {
			id = second;
			floor = Boolean(third);
		} else if (firstIsId && !third) {
			id = first;
			slugless = true;
			floor = Boolean(second);
		}
		if (id) {
			u.pathname = `${prefix}/t/${id}`;
			u.searchParams.delete("u");
			penalty += (floor ? 4 : 0) + (slugless ? 2 : 0);
		}
	}
	return { key: normalizeUrlForDedup(u.toString()), locale, penalty };
}

/** Lower is better: which variant of one mirror key to show (canonical URL first, then the reader's language). */
function mirrorScore(rawUrl, preferChinese) {
	const info = mirrorInfo(rawUrl);
	return info.penalty * 10 + localeScore(info.locale, preferChinese);
}

/** Lower is better: which language mirror to keep for the reader's query language. */
function localeScore(locale, preferChinese) {
	const lang = locale.split("-")[0];
	if (preferChinese) {
		if (lang === "zh") return 0;
		if (!locale) return 1;
		if (lang === "en") return 2;
		if (lang === "ja" || lang === "ko") return 4;
		return 3;
	}
	if (!locale || lang === "en") return 0;
	if (lang === "ja" || lang === "ko") return 3;
	return 2;
}

export function mergeMultiHits(sourceResults, limit, options = {}) {
	const maxPerHost = options.maxPerHost === undefined ? 2 : options.maxPerHost;
	const preferChinese = Boolean(options.preferChinese);
	// With re-ranking, order the whole candidate set first, then bucket, then cut to `limit`.
	const finalLimit = limit;
	if (options.rank) limit = Number.POSITIVE_INFINITY;
	const byKey = new Map();
	const orders = sourceResults.map(() => []);

	sourceResults.forEach((sr, sIdx) => {
		(sr.hits || []).forEach((h, rank) => {
			const key = normalizeLocaleMirrorKey(h.url);
			if (!key) return;
			const existing = byKey.get(key);
			if (existing) {
				for (const s of h.sources || [sr.provider]) {
					if (!existing.sources.includes(s)) existing.sources.push(s);
				}
				const score = mirrorScore(h.url, preferChinese);
				if (score < existing._localeScore) {
					// A more canonical / better-language variant: keep its URL/title/snippet together.
					existing.url = String(h.url || "").trim();
					if (h.title && !isShellText(h.title)) existing.title = String(h.title).trim();
					if (h.snippet && !isShellText(h.snippet)) existing.snippet = String(h.snippet).trim();
					existing._localeScore = score;
				} else if (snippetWeight(h.snippet) > snippetWeight(existing.snippet) && (score === existing._localeScore || isShellText(existing.snippet))) {
					existing.snippet = h.snippet;
				}
				if (isShellText(existing.title) && h.title && !isShellText(h.title)) existing.title = String(h.title).trim();
				if (!existing.title && h.title) existing.title = h.title;
				if (!existing.publishedAt && h.publishedAt) existing.publishedAt = h.publishedAt;
				if (!existing.updatedAt && h.updatedAt) existing.updatedAt = h.updatedAt;
				if (!existing.crawledAt && h.crawledAt) existing.crawledAt = h.crawledAt;
				if (existing.url.startsWith("http://") && h.url.startsWith("https://") && urlLocale(h.url) === urlLocale(existing.url)) {
					existing.url = h.url;
				}
				existing._rankSum += rank;
				existing._bestRank = Math.min(existing._bestRank, rank);
			} else {
				byKey.set(key, {
					title: String(h.title || h.url || "").trim(),
					url: String(h.url || "").trim(),
					snippet: String(h.snippet || "").trim(),
					publishedAt: String(h.publishedAt || "").trim(),
					updatedAt: h.updatedAt ? String(h.updatedAt).trim() : undefined,
					crawledAt: h.crawledAt ? String(h.crawledAt).trim() : undefined,
					sources: [...(h.sources || [sr.provider])],
					_rankSum: rank,
					_bestRank: rank,
					_localeScore: mirrorScore(h.url, preferChinese),
				});
				orders[sIdx].push(key);
			}
		});
	});

	const picked = [];
	const deferred = [];
	const seen = new Set();
	const seenTitles = new Set();
	const titleSeen = (k) => Boolean(k && (seenTitles.has(`s:${k.site}`) || (k.cross && seenTitles.has(`x:${k.cross}`))));
	const markTitle = (k) => {
		if (!k) return;
		seenTitles.add(`s:${k.site}`);
		if (k.cross) seenTitles.add(`x:${k.cross}`);
	};
	const hostCounts = new Map();

	const tryPick = (key, item) => {
		if (seen.has(key)) return false;
		seen.add(key);

		const titleFp = titleDedupKeys(item);
		if (titleSeen(titleFp)) {
			// Skip duplicate translated / syndicated mirror of the exact same headline
			return false;
		}

		// When options.rank is set, enforce maxPerHost AFTER ranking so a dated 3rd/4th hit from one host
		// cannot jump back into the top results ahead of diverse hosts (while keeping penalized/stale hits behind).
		if (!options.rank) {
			const host = getBaseHost(item.url);
			if (maxPerHost > 0 && host && (hostCounts.get(host) || 0) >= maxPerHost) {
				deferred.push({ item, titleFp });
				return false;
			}
			if (host) hostCounts.set(host, (hostCounts.get(host) || 0) + 1);
		}

		markTitle(titleFp);
		picked.push(item);
		return true;
	};

	// 1. Multi-source consensus hits first (more agreeing providers, then best rank)
	const consensus = [...byKey.entries()]
		.filter(([, item]) => item.sources.length >= 2)
		.sort((a, b) =>
			(b[1].sources.length - a[1].sources.length) ||
			(a[1]._bestRank - b[1]._bestRank) ||
			(a[1]._rankSum - b[1]._rankSum),
		);

	for (const [key, item] of consensus) {
		if (picked.length >= limit) break;
		tryPick(key, item);
	}

	// 2. Round-robin interleave remaining unique hits across sources
	const cursors = orders.map(() => 0);
	let progressed = true;
	while (picked.length < limit && progressed) {
		progressed = false;
		for (let sIdx = 0; sIdx < orders.length && picked.length < limit; sIdx++) {
			const list = orders[sIdx];
			while (cursors[sIdx] < list.length) {
				const key = list[cursors[sIdx]++];
				if (seen.has(key)) continue;
				if (tryPick(key, byKey.get(key))) {
					progressed = true;
					break;
				}
			}
		}
	}

	// 3. Backfill from per-host deferred items only if we still have fewer than `limit` hits
	for (const { item, titleFp } of deferred) {
		if (picked.length >= limit) break;
		if (titleSeen(titleFp)) continue;
		markTitle(titleFp);
		picked.push(item);
	}

	let ordered;
	if (options.rank) {
		const entries = computeRankedEntries(picked, options.rank);
		if (maxPerHost > 0) {
			// Apply per-host cap within each priority band (0 = clean fresh/undated, 1 = penalized/demoted/shell, 2 = stale):
			// diverse hosts fill each band first, overflow backfills within the same band before spilling to worse bands.
			ordered = [];
			for (const bandId of [0, 1, 2]) {
				const counts = new Map();
				const diverse = [];
				const overflow = [];
				for (const entry of entries) {
					if (entry.band !== bandId) continue;
					const host = getBaseHost(entry.h.url);
					if (host && (counts.get(host) || 0) >= maxPerHost) {
						overflow.push(entry.h);
					} else {
						if (host) counts.set(host, (counts.get(host) || 0) + 1);
						diverse.push(entry.h);
					}
				}
				ordered.push(...diverse, ...overflow);
			}
		} else {
			ordered = entries.map((e) => e.h);
		}
	} else {
		ordered = picked;
	}
	return ordered.slice(0, finalLimit).map(({ _rankSum, _bestRank, _localeScore, ...clean }) => dropEmptyDates(clean));
}

/** Snippet length for merge decisions; loading / bot-check placeholders count as empty. */
function snippetWeight(snippet) {
	return isShellText(snippet) ? 0 : String(snippet || "").length;
}

function dropEmptyDates(item) {
	if (!item.updatedAt) delete item.updatedAt;
	if (!item.crawledAt) delete item.crawledAt;
	return item;
}

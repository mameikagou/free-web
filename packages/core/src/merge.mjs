import { normalizeUrlForDedup, recencyToIsoDate } from "./http.mjs";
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
 * Non-stale tiers span -2..2 and stale ones STALE_TIER-2..STALE_TIER+1, so preferHosts / path matches reorder
 * hits within the fresh group and within the stale group but can never lift a stale hit above a fresh one.
 * @param {Array} hits
 * @param {{ recency?: string, demoteHosts?: string[], preferHosts?: string[], domains?: string[], useDefaultDemotions?: boolean, pathFilters?: Array<{host: string, pathPrefix: string}>, now?: number }} opts
 */
export function rankHits(hits, opts = {}) {
	const cutoff = rankCutoffIso(opts.recency, opts.now);
	const prefer = opts.preferHosts || [];
	const pathFilters = opts.pathFilters || [];
	const targeted = (opts.domains || []).map((d) => String(d).toLowerCase().replace(/^www\./, ""));
	const demote = [...(opts.useDefaultDemotions === false ? [] : DEFAULT_DEMOTE_HOSTS), ...(opts.demoteHosts || [])].filter(
		(d) => !hostMatches(d, prefer) && !targeted.some((t) => t === d || t.endsWith(`.${d}`) || d.endsWith(`.${t}`)),
	);
	if (!cutoff && !demote.length && !prefer.length && !pathFilters.length) return hits;
	const tiered = hits.map((h, i) => {
		const host = hostOf(h.url);
		const bucket = recencyBucket(h, cutoff);
		const tier =
			(bucket === 2 ? STALE_TIER : bucket) +
			(hostMatches(host, demote) ? 1 : 0) -
			(hostMatches(host, prefer) ? 1 : 0) -
			(pathFilters.some((f) => urlMatchesPathFilter(h.url, f)) ? 1 : 0);
		return { h, i, tier };
	});
	tiered.sort((a, b) => a.tier - b.tier || a.i - b.i);
	return tiered.map((t) => t.h);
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
	const fresh = hits.filter((h) => recencyBucket(h, cutoff) !== 2);
	if (!fresh.length) return hits;
	const enough = Math.min(Math.max(1, Number(limit) || 1), 3);
	if (fresh.length >= enough) return fresh;
	const spanDays = Math.max(RECENCY_SPAN_DAYS[recency] || 7, 7);
	const floor = new Date(Date.parse(`${cutoff}T00:00:00Z`) - spanDays * DAY_MS).toISOString().slice(0, 10);
	return hits.filter((h) => recencyBucket(h, cutoff) !== 2 || hitDate(h) >= floor);
}

export async function runProvidersWithSoftQuorum(providerNames, runner, options = {}) {
	const singleTimeoutMs = options.singleTimeoutMs ?? 18000;
	const hardTimeoutMs = options.hardTimeoutMs ?? 14000;
	const softTotalMs = options.softTotalMs ?? 5500;
	const softGraceMs = options.softGraceMs ?? 2500;
	const outer = options.signal;
	outer?.throwIfAborted();

	if (providerNames.length === 1) {
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(new Error("timeout")), singleTimeoutMs);
		try {
			const val = await runner(providerNames[0], outer ? AbortSignal.any([ctrl.signal, outer]) : ctrl.signal);
			return { fulfilled: [val], errors: [] };
		} catch (err) {
			if (outer?.aborted) throw outer.reason ?? err;
			return { fulfilled: [], errors: [`${providerNames[0]}: ${err?.message || err}`] };
		} finally {
			clearTimeout(timer);
		}
	}

	const controllers = providerNames.map(() => new AbortController());
	const results = new Array(providerNames.length).fill(null);
	let settledCount = 0;
	let okCount = 0;
	let softTimer = null;
	let hardTimer = null;

	const minQuorum = Math.min(2, providerNames.length);
	const tStart = Date.now();
	let onOuterAbort = null;

	await new Promise((resolve) => {
		let finished = false;
		const finish = () => {
			if (finished) return;
			finished = true;
			if (softTimer) clearTimeout(softTimer);
			if (hardTimer) clearTimeout(hardTimer);
			for (let i = 0; i < controllers.length; i++) {
				if (!results[i]) {
					results[i] = { status: "rejected", name: providerNames[i], reason: "soft-timeout" };
					controllers[i].abort(new Error("soft-timeout"));
				}
			}
			resolve();
		};

		hardTimer = setTimeout(finish, hardTimeoutMs);
		onOuterAbort = finish;
		outer?.addEventListener("abort", onOuterAbort, { once: true });

		const maybeArmSoftDeadline = () => {
			if (softTimer || okCount === 0) return;
			const remaining = providerNames.length - settledCount;
			// Arm once quorum is reached OR when surviving providers can no longer reach minQuorum
			// (prevents 1 fast + 1 dead + 1 stalled source from waiting the full 14s hard timeout).
			const quorumReached = okCount >= minQuorum;
			const onlyOneSlowLeft = remaining <= 1 && okCount + remaining <= minQuorum;
			if (!quorumReached && !onlyOneSlowLeft) return;
			const elapsed = Date.now() - tStart;
			const delay = Math.max(softGraceMs, softTotalMs - elapsed);
			softTimer = setTimeout(finish, delay);
		};

		providerNames.forEach((name, idx) => {
			runner(name, controllers[idx].signal)
				.then((val) => {
					if (!results[idx]) {
						results[idx] = { status: "fulfilled", name, value: val };
						if (val?.hits?.length) okCount++;
						settledCount++;
						if (settledCount === providerNames.length) finish();
						else maybeArmSoftDeadline();
					}
				})
				.catch((err) => {
					if (!results[idx]) {
						results[idx] = { status: "rejected", name, reason: err?.message || String(err) };
						settledCount++;
						if (settledCount === providerNames.length) finish();
						else maybeArmSoftDeadline();
					}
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
	return { fulfilled, errors };
}

function getBaseHost(rawUrl) {
	try {
		const host = new URL(String(rawUrl || "").trim()).hostname.toLowerCase().replace(/^www\./, "");
		// Collapse common mobile / regional mirror subdomains (e.g. m.sina.cn, 3g.sina.com.cn, finance.sina.com.cn)
		const parts = host.split(".");
		if (parts.length >= 3) {
			const tail2 = parts.slice(-2).join(".");
			if (tail2 === "com.cn" || tail2 === "net.cn" || tail2 === "org.cn" || tail2 === "co.uk" || tail2 === "co.jp") {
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
	const head = raw.replace(/\s+(?:[-–—|_·]\s+[^-–—|_·]{1,40})$/, "").trim() || raw;
	const norm = head
		.toLowerCase()
		.replace(/[\p{P}\p{S}\s]+/gu, "");
	// Only fingerprint meaningful titles (>= 10 chars) so short generic labels don't collide
	return norm.length >= 10 ? norm.slice(0, 64) : "";
}

const LOCALE_SEGMENTS = new Set([
	"en", "en-us", "en-gb", "zh", "zh-cn", "zh-tw", "zh-hk", "zh-hans", "zh-hant", "ja", "ja-jp", "ko", "ko-kr",
	"fr", "de", "es", "pt", "pt-br", "ru", "vi", "th", "id", "tr", "ar", "it", "nl", "pl",
]);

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
	const key = normalizeUrlForDedup(rawUrl);
	const locale = urlLocale(rawUrl);
	if (!locale) return key;
	const slash = key.indexOf("/");
	if (slash === -1) return key;
	const host = key.slice(0, slash);
	const rest = key.slice(slash + 1);
	const firstEnd = rest.indexOf("/");
	return firstEnd === -1 ? key : `${host}/${rest.slice(firstEnd + 1)}`;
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
				const score = localeScore(urlLocale(h.url), preferChinese);
				if (score < existing._localeScore) {
					// A language mirror that suits the reader better: keep its URL/title/snippet together.
					existing.url = String(h.url || "").trim();
					if (h.title) existing.title = String(h.title).trim();
					if (h.snippet) existing.snippet = String(h.snippet).trim();
					existing._localeScore = score;
				} else if (score === existing._localeScore && (h.snippet || "").length > (existing.snippet || "").length) {
					existing.snippet = h.snippet;
				}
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
					_localeScore: localeScore(urlLocale(h.url), preferChinese),
				});
				orders[sIdx].push(key);
			}
		});
	});

	const picked = [];
	const deferred = [];
	const seen = new Set();
	const seenTitles = new Set();
	const hostCounts = new Map();

	const tryPick = (key, item) => {
		if (seen.has(key)) return false;
		seen.add(key);

		const titleFp = normalizeTitleFingerprint(item.title);
		if (titleFp && seenTitles.has(titleFp)) {
			// Skip duplicate translated / syndicated mirror of the exact same headline
			return false;
		}

		const host = getBaseHost(item.url);
		if (maxPerHost > 0 && host && (hostCounts.get(host) || 0) >= maxPerHost) {
			deferred.push({ item, titleFp });
			return false;
		}

		if (titleFp) seenTitles.add(titleFp);
		if (host) hostCounts.set(host, (hostCounts.get(host) || 0) + 1);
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
		if (titleFp && seenTitles.has(titleFp)) continue;
		if (titleFp) seenTitles.add(titleFp);
		picked.push(item);
	}

	const ordered = options.rank ? rankHits(picked, options.rank) : picked;
	return ordered.slice(0, finalLimit).map(({ _rankSum, _bestRank, _localeScore, ...clean }) => dropEmptyDates(clean));
}

function dropEmptyDates(item) {
	if (!item.updatedAt) delete item.updatedAt;
	if (!item.crawledAt) delete item.crawledAt;
	return item;
}

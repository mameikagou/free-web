import { normalizeUrlForDedup } from "./http.mjs";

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

export function mergeMultiHits(sourceResults, limit, options = {}) {
	const maxPerHost = options.maxPerHost === undefined ? 2 : options.maxPerHost;
	const byKey = new Map();
	const orders = sourceResults.map(() => []);

	sourceResults.forEach((sr, sIdx) => {
		(sr.hits || []).forEach((h, rank) => {
			const key = normalizeUrlForDedup(h.url);
			if (!key) return;
			const existing = byKey.get(key);
			if (existing) {
				for (const s of h.sources || [sr.provider]) {
					if (!existing.sources.includes(s)) existing.sources.push(s);
				}
				if ((h.snippet || "").length > (existing.snippet || "").length) {
					existing.snippet = h.snippet;
				}
				if (!existing.title && h.title) existing.title = h.title;
				if (!existing.publishedAt && h.publishedAt) existing.publishedAt = h.publishedAt;
				if (!existing.updatedAt && h.updatedAt) existing.updatedAt = h.updatedAt;
				if (!existing.crawledAt && h.crawledAt) existing.crawledAt = h.crawledAt;
				if (existing.url.startsWith("http://") && h.url.startsWith("https://")) {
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

	return picked.slice(0, limit).map(({ _rankSum, _bestRank, ...clean }) => dropEmptyDates(clean));
}

function dropEmptyDates(item) {
	if (!item.updatedAt) delete item.updatedAt;
	if (!item.crawledAt) delete item.crawledAt;
	return item;
}

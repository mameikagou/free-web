/**
 * Lightweight inline `site:` directive parser and vertical domain router.
 *
 * Extracts `site:example.com` (and `site:example.com/path`) tokens from a
 * query, merges them with any explicit `--domain` list, and returns a clean
 * keyword query so each provider can translate domains into its native filter.
 */

const SITE_TOKEN_RE = /(?:^|\s)site:([^\s)"']+)/gi;

const VERTICAL_ROUTES = [
	{ domain: "v2ex.com", provider: "v2ex" },
	{ domain: "news.ycombinator.com", provider: "hn" },
	{ domain: "github.com", provider: "github" },
	{ domain: "arxiv.org", provider: "arxiv" },
	{ domain: "wikipedia.org", provider: "wikipedia" },
];

export function normalizeHost(raw) {
	let s = String(raw || "").trim().toLowerCase();
	s = s.replace(/^https?:\/\//, "");
	s = s.split(/[/?#]/, 1)[0];
	s = s.replace(/^www\./, "").replace(/\.+$/, "");
	return s;
}

export function matchesDomain(host, targetDomain) {
	const h = normalizeHost(host);
	const t = normalizeHost(targetDomain);
	return Boolean(h && t && (h === t || h.endsWith(`.${t}`)));
}

export function parseSearchQuery(rawQuery, explicitDomains) {
	const input = String(rawQuery || "").trim();
	const foundHosts = [];

	const stripped = input
		.replace(SITE_TOKEN_RE, (_match, rawTarget) => {
			const host = normalizeHost(rawTarget);
			if (host && !foundHosts.includes(host)) {
				foundHosts.push(host);
			}
			return " ";
		})
		.replace(/\(\s*\)/g, " ")
		.replace(/\s+/g, " ")
		.trim();

	const mergedDomains = [];
	for (const d of [...(explicitDomains || []), ...foundHosts]) {
		const host = normalizeHost(d);
		if (host && !mergedDomains.includes(host)) {
			mergedDomains.push(host);
		}
	}

	return {
		rawQuery: input,
		cleanQuery: foundHosts.length > 0 ? stripped : input,
		domains: mergedDomains.length ? mergedDomains : undefined,
		inlineSites: foundHosts,
	};
}

/**
 * Determine whether `domains` maps to a dedicated keyless vertical provider.
 * - `exclusive`: every target domain belongs to one vertical (try it first, fall back to general pool if empty/failed).
 * - `extra`: mixed domain list that includes one or more verticals (prepend into concurrent pool).
 */
export function resolveVerticalRoute(domains) {
	if (!domains?.length) return { exclusive: null, extra: [] };

	const matchedProviders = [];
	let allMatched = true;

	for (const host of domains) {
		const route = VERTICAL_ROUTES.find((r) => matchesDomain(host, r.domain));
		if (route) {
			if (!matchedProviders.includes(route.provider)) {
				matchedProviders.push(route.provider);
			}
		} else {
			allMatched = false;
		}
	}

	if (allMatched && matchedProviders.length === 1) {
		return { exclusive: matchedProviders[0], extra: [] };
	}
	return { exclusive: null, extra: matchedProviders };
}

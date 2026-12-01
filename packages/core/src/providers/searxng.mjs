import { appendExcludeSites, buildDomainQuery, fetchText, normalizeDateTag } from "../http.mjs";

export function parseSearxngResponse(parsed) {
	return (parsed?.results || [])
		.map((item) => {
			const url = String(item?.url || "").trim();
			if (!/^https?:\/\//i.test(url)) return null;
			return {
				title: String(item.title || url).trim(),
				url,
				snippet: String(item.content || "").replace(/\s+/g, " ").trim(),
				publishedAt: normalizeDateTag(item.publishedDate || item.pubdate),
				sources: ["searxng"],
			};
		})
		.filter(Boolean);
}

export async function searchSearxng(query, opts) {
	const { config, num = 8, domains, excludeDomains, recency, signal } = opts;
	const endpoint = config?.searxng?.endpoint;
	if (!endpoint) {
		throw new Error(
			"SearXNG is disabled (no SEARXNG_ENDPOINT configured). Set SEARXNG_ENDPOINT or searxngEndpoint in the oh-my-search config file (see `oh-my-search help config`).",
		);
	}

	const url = new URL("/search", endpoint.endsWith("/") ? endpoint : `${endpoint}/`);
	url.searchParams.set("q", appendExcludeSites(buildDomainQuery(query, domains), excludeDomains));
	url.searchParams.set("format", "json");
	url.searchParams.set("safesearch", "0");
	if (recency && ["day", "week", "month", "year"].includes(recency)) {
		url.searchParams.set("time_range", recency);
	}

	const headers = {
		accept: "application/json",
		"user-agent": config?.clientName || "oh-my-search/0.4",
	};
	if (config.searxng.token) {
		headers.authorization = `Bearer ${config.searxng.token}`;
	} else if (config.searxng.basicUsername && config.searxng.basicPassword) {
		const cred = Buffer.from(`${config.searxng.basicUsername}:${config.searxng.basicPassword}`).toString("base64");
		headers.authorization = `Basic ${cred}`;
	}

	const { response, body } = await fetchText(url.href, {
		method: "GET",
		headers,
		timeoutMs: 12000,
		signal,
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}: ${body.slice(0, 180)}`);
	}
	return { provider: "searxng", hits: parseSearxngResponse(JSON.parse(body)).slice(0, num) };
}

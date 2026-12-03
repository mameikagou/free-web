import { fetchText, normalizeDateTag } from "../http.mjs";

const CJK_RE = /[\u4e00-\u9fff]/;

function detectWikiLang(query, domains) {
	for (const d of domains || []) {
		const m = String(d || "").toLowerCase().match(/^([a-z]{2,3})\.wikipedia\.org$/);
		if (m) return m[1];
	}
	return CJK_RE.test(String(query || "")) ? "zh" : "en";
}

function cleanWikiSnippet(raw) {
	return String(raw || "")
		.replace(/<[^>]+>/g, "")
		.replace(/&quot;/g, '"')
		.replace(/&#0?39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/\s+/g, " ")
		.trim();
}

export function parseWikipediaResponse(parsed, lang = "en") {
	return (parsed?.query?.search || [])
		.map((item) => {
			const title = String(item?.title || "").trim();
			if (!title) return null;
			// Wikipedia's canonical form keeps ':' ',' '/' readable (Talk:Foo, AC/DC); everything else is escaped,
			// so titles with '?', '#', '&' or '%' still produce a valid article URL.
			const slug = encodeURIComponent(title.replace(/ /g, "_")).replace(/%3A/gi, ":").replace(/%2C/gi, ",").replace(/%2F/gi, "/");
			return {
				title,
				url: `https://${lang}.wikipedia.org/wiki/${slug}`,
				snippet: cleanWikiSnippet(item.snippet),
				// `timestamp` is the last-edit time of the article, not its creation date.
				publishedAt: "",
				updatedAt: normalizeDateTag(item.timestamp) || undefined,
				sources: ["wikipedia"],
			};
		})
		.filter(Boolean);
}

export async function searchWikipedia(query, opts) {
	const { num = 8, domains, signal } = opts;
	const lang = detectWikiLang(query, domains);
	const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
	url.searchParams.set("action", "query");
	url.searchParams.set("list", "search");
	url.searchParams.set("srsearch", query);
	url.searchParams.set("srlimit", String(Math.max(1, Math.min(20, num))));
	url.searchParams.set("format", "json");
	url.searchParams.set("utf8", "1");

	const { response, body } = await fetchText(url.href, {
		method: "GET",
		headers: {
			accept: "application/json",
			"user-agent": "oh-my-search/0.4 (https://github.com/mameikagou/oh-my-search)",
		},
		timeoutMs: 10000,
		signal,
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}: ${body.slice(0, 180)}`);
	}
	return { provider: "wikipedia", hits: parseWikipediaResponse(JSON.parse(body), lang).slice(0, num) };
}

import { fetchText, normalizeDateTag } from "../http.mjs";

const ARXIV_API_URL = "https://export.arxiv.org/api/query";

function decodeXmlEntities(text) {
	return String(text || "")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();
}

function tagValue(block, tagName) {
	const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
	const m = block.match(re);
	return m ? decodeXmlEntities(m[1]) : "";
}

export function parseArxivAtomXml(xml) {
	const entries = String(xml || "").match(/<entry>[\s\S]*?<\/entry>/gi) || [];
	const hits = [];

	for (const entry of entries) {
		const rawId = tagValue(entry, "id");
		const title = tagValue(entry, "title");
		if (!rawId || !title) continue;

		const url = rawId.replace(/^http:\/\//i, "https://");
		const arxivId = url.match(/\/abs\/([^/?#]+)/)?.[1] || "";
		const summary = tagValue(entry, "summary").slice(0, 600);
		const published = normalizeDateTag(tagValue(entry, "published"));
		const updated = normalizeDateTag(tagValue(entry, "updated"));

		const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi)]
			.map((m) => decodeXmlEntities(m[1]))
			.filter(Boolean);
		const authorLabel =
			authors.length > 3 ? `${authors.slice(0, 3).join(", ")} et al.` : authors.join(", ");

		const meta = [];
		if (arxivId) meta.push(`arXiv:${arxivId}`);
		if (authorLabel) meta.push(authorLabel);
		if (arxivId) meta.push(`PDF: https://arxiv.org/pdf/${arxivId}`);

		hits.push({
			title,
			url,
			snippet: [meta.length ? `[${meta.join(" · ")}]` : "", summary].filter(Boolean).join(" ").slice(0, 800),
			publishedAt: published,
			updatedAt: updated && updated !== published ? updated : undefined,
			sources: ["arxiv"],
		});
	}
	return hits;
}

export async function searchArxiv(query, opts) {
	const { num = 8, recency, signal } = opts;
	const url = new URL(ARXIV_API_URL);
	url.searchParams.set("search_query", `all:${query}`);
	url.searchParams.set("start", "0");
	url.searchParams.set("max_results", String(Math.max(1, Math.min(20, num))));
	url.searchParams.set("sortBy", recency ? "submittedDate" : "relevance");
	url.searchParams.set("sortOrder", "descending");

	const { response, body } = await fetchText(url.href, {
		method: "GET",
		headers: {
			accept: "application/atom+xml, application/xml, text/xml",
			"user-agent": "oh-my-search/0.4",
		},
		timeoutMs: 12000,
		signal,
	});
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}: ${body.slice(0, 180)}`);
	}
	return { provider: "arxiv", hits: parseArxivAtomXml(body).slice(0, num) };
}

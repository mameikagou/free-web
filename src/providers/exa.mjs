import { buildDomainQuery, fetchText, normalizeDateTag, parseSseOrJsonRpc } from "../http.mjs";

const EXA_MCP_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa";

function httpUrl(value) {
	if (typeof value !== "string") return null;
	try {
		const u = new URL(value.trim());
		return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
	} catch {
		return null;
	}
}

function extractExaSnippet(text, highlights) {
	if (typeof text === "string" && text.trim()) {
		return text.replace(/\s+/g, " ").trim().slice(0, 800);
	}
	if (Array.isArray(highlights)) {
		const joined = highlights.filter((s) => typeof s === "string").join(" ").replace(/\s+/g, " ").trim();
		if (joined) return joined.slice(0, 800);
	}
	return "";
}

export function parseExaTextPayload(payloadText) {
	try {
		const json = JSON.parse(payloadText);
		if (Array.isArray(json?.results)) {
			return json.results
				.map((r) => {
					const url = httpUrl(r?.url);
					if (!url) return null;
					return {
						title: typeof r?.title === "string" && r.title.trim() ? r.title.trim() : url,
						url,
						snippet: extractExaSnippet(r?.text, r?.highlights),
						publishedAt: normalizeDateTag(r?.publishedDate || r?.published_date),
						sources: ["exa"],
					};
				})
				.filter(Boolean);
		}
	} catch {
		// Exa MCP commonly returns structured Title:/URL:/Highlights: text blocks
	}

	const blocks = String(payloadText || "")
		.split(/(?=^Title: )/m)
		.filter((b) => b.trim().length > 0);
	const hits = [];

	for (const block of blocks) {
		const title = block.match(/^Title: (.+)/m)?.[1]?.trim() || "";
		const url = httpUrl(block.match(/^URL: (.+)/m)?.[1]);
		if (!url) continue;
		const publishedRaw = block.match(/^Published(?: Date)?: (.+)/m)?.[1]?.trim() || "";
		let snippet = "";
		const marker = block.match(/\n(?:Text|Highlights):[ \t]*\n?/);
		if (marker && marker.index !== undefined) {
			snippet = block
				.slice(marker.index + marker[0].length)
				.replace(/\n---\s*$/, "")
				.replace(/\s+/g, " ")
				.trim()
				.slice(0, 800);
		}
		hits.push({
			title: title || url,
			url,
			snippet,
			publishedAt: normalizeDateTag(publishedRaw),
			sources: ["exa"],
		});
	}
	return hits;
}

export function parseExaMcpBody(rawBody) {
	const rpc = parseSseOrJsonRpc(rawBody);
	if (!rpc) throw new Error("Exa MCP returned empty or unparseable response");
	if (rpc.error) throw new Error(rpc.error.message || "Exa MCP error");

	const texts = Array.isArray(rpc.result?.content)
		? rpc.result.content
				.filter((item) => item?.type === "text" && typeof item.text === "string")
				.map((item) => item.text.trim())
				.filter(Boolean)
		: [];

	if (rpc.result?.isError) {
		throw new Error(texts.join(" ").slice(0, 180) || "Exa MCP tool error");
	}
	if (texts.length === 0) {
		throw new Error("Exa MCP returned empty content");
	}

	const hits = texts.flatMap(parseExaTextPayload);
	return hits;
}

function filterByDomains(hits, domains) {
	if (!domains?.length) return hits;
	const lowered = domains.map((d) => d.toLowerCase().replace(/^www\./, ""));
	const filtered = hits.filter((h) => {
		try {
			const host = new URL(h.url).hostname.toLowerCase().replace(/^www\./, "");
			return lowered.some((d) => host === d || host.endsWith(`.${d}`));
		} catch {
			return false;
		}
	});
	return filtered.length > 0 ? filtered : hits;
}

export async function searchExa(query, opts) {
	const { config, num = 8, domains, recency, signal } = opts;
	const withDomains = buildDomainQuery(query, domains);
	const mcpQuery = recency
		? `${withDomains} ${recency === "day" ? "past 24 hours" : `past ${recency}`}`
		: withDomains;

	const { response, body } = await fetchText(EXA_MCP_URL, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"x-exa-source": config.clientName || "free-web",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "web_search_exa",
				arguments: { query: mcpQuery, numResults: num },
			},
		}),
		redirect: "error",
		timeoutMs: 15000,
		signal,
	});

	if (!response.ok) {
		if (response.status === 429) {
			throw new Error("HTTP 429 rate limited");
		}
		throw new Error(`HTTP ${response.status}: ${body.slice(0, 180)}`);
	}

	const hits = filterByDomains(parseExaMcpBody(body), domains).slice(0, num);
	return { provider: "exa", hits };
}

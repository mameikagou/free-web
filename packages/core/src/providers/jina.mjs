import { isBlockedOrThinContent } from "../html.mjs";
import { assertHttpUrl, fetchText, normalizeTimestamp } from "../http.mjs";

const JINA_READER_BASE = "https://r.jina.ai/";

export function parseJinaReaderBody(rawBody, fallbackUrl) {
	const text = String(rawBody || "").trim();
	if (!text) throw new Error("Jina Reader returned empty body");

	const title = text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || "";
	const urlSource = text.match(/^URL Source:\s*(.+)$/m)?.[1]?.trim() || fallbackUrl;
	// Where the reader actually landed after redirects (e.g. a geo-routed `/` → `/en/`); not always present.
	const finalUrl = text.match(/^Final URL:\s*(\S+)/m)?.[1]?.trim() || urlSource;
	const publishedRaw = text.match(/^Published Time:\s*(.+)$/m)?.[1]?.trim() || "";
	const publishedAt = publishedRaw ? normalizeTimestamp(publishedRaw) : "";

	let content = text;
	const marker = text.match(/^Markdown Content:\s*\n?/m);
	if (marker && marker.index !== undefined) {
		content = text.slice(marker.index + marker[0].length).trim();
	}

	if (!content || isBlockedOrThinContent(title, content)) {
		throw new Error("Jina Reader returned blocked or empty content");
	}

	return {
		title: title || urlSource,
		finalUrl,
		content,
		source: "jina",
		...(publishedAt ? { publishedAt } : {}),
	};
}

/** opts.noCache: ask Jina to render the page now instead of serving its own cached copy (`x-no-cache: true`). */
export async function fetchJina(url, opts = {}) {
	const { config, signal, noCache } = opts;
	const href = assertHttpUrl(url);
	const headers = {
		accept: "text/markdown, text/plain;q=0.9",
		"x-return-format": "markdown",
		"user-agent": "oh-my-search/0.4",
	};
	if (noCache) headers["x-no-cache"] = "true";
	if (config?.keys?.jina) {
		headers.authorization = `Bearer ${config.keys.jina}`;
	}

	const { response, body } = await fetchText(`${JINA_READER_BASE}${href}`, {
		method: "GET",
		headers,
		timeoutMs: 18000,
		signal,
	});
	if (response.status === 429) {
		throw new Error("HTTP 429 rate limited (set JINA_API_KEY from https://jina.ai/reader/ for higher limits)");
	}
	if (!response.ok) {
		throw new Error(`HTTP ${response.status}: ${body.slice(0, 180)}`);
	}
	return parseJinaReaderBody(body, href);
}

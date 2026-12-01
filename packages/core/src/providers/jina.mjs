import { isBlockedOrThinContent } from "../html.mjs";
import { assertHttpUrl, fetchText } from "../http.mjs";

const JINA_READER_BASE = "https://r.jina.ai/";

export function parseJinaReaderBody(rawBody, fallbackUrl) {
	const text = String(rawBody || "").trim();
	if (!text) throw new Error("Jina Reader returned empty body");

	const title = text.match(/^Title:\s*(.+)$/m)?.[1]?.trim() || "";
	const urlSource = text.match(/^URL Source:\s*(.+)$/m)?.[1]?.trim() || fallbackUrl;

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
		finalUrl: urlSource,
		content,
		source: "jina",
	};
}

export async function fetchJina(url, opts = {}) {
	const { config, signal } = opts;
	const href = assertHttpUrl(url);
	const headers = {
		accept: "text/markdown, text/plain;q=0.9",
		"x-return-format": "markdown",
		"user-agent": "oh-my-search/0.4",
	};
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

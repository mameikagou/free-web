export const USER_AGENT =
	"Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0";

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export function assertHttpUrl(rawUrl) {
	let parsed;
	try {
		parsed = new URL(String(rawUrl || "").trim());
	} catch {
		throw new Error(`Invalid URL: ${rawUrl}`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
	}
	return parsed.href;
}

export function decodeResponseBuffer(buf, contentType = "") {
	const ct = String(contentType || "");
	const headerCharset = ct.match(/charset\s*=\s*["']?([a-zA-Z0-9._-]+)/i)?.[1];
	let charset = headerCharset ? headerCharset.trim().toLowerCase() : "";

	// Only sniff HTML <meta charset> for HTML/XML responses or when content-type is absent;
	// JSON responses can contain raw HTML snippets that must never re-decode the whole payload as GBK.
	const shouldSniffMeta = !ct.trim() || /\b(?:html|xml|xhtml)\b/i.test(ct);
	if (!charset && shouldSniffMeta && buf.byteLength > 0) {
		const headAscii = buf.subarray(0, Math.min(buf.byteLength, 4096)).toString("latin1");
		const metaCharset =
			headAscii.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i)?.[1] ||
			headAscii.match(/<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i)?.[1];
		if (metaCharset) charset = metaCharset.trim().toLowerCase();
	}

	if (charset && charset !== "utf-8" && charset !== "utf8") {
		const normalized = charset === "gb2312" || charset === "gbk" ? "gb18030" : charset;
		try {
			return new TextDecoder(normalized, { fatal: false }).decode(buf);
		} catch {
			// Fall back to UTF-8 if label is unrecognized
		}
	}
	return buf.toString("utf8");
}

export async function readBodyLimited(response, maxBytes = DEFAULT_MAX_BYTES) {
	return (await readBodyLimitedWithMeta(response, maxBytes)).text;
}

/** Like readBodyLimited, but also reports whether the body hit the byte cap. */
export async function readBodyLimitedWithMeta(response, maxBytes = DEFAULT_MAX_BYTES) {
	if (!response.body) return { text: "", truncated: false };
	let truncated = false;
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;

	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				truncated = true;
				const keep = value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes)));
				if (keep.byteLength > 0) chunks.push(keep);
				await reader.cancel().catch(() => {});
				break;
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	const contentType = response.headers?.get?.("content-type") || "";
	return { text: decodeResponseBuffer(Buffer.concat(chunks), contentType), truncated };
}

export async function fetchText(url, options = {}) {
	const {
		maxBytes = DEFAULT_MAX_BYTES,
		timeoutMs = 15000,
		signal,
		...init
	} = options;

	const href = assertHttpUrl(url);
	const mergedSignal = signal
		? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
		: AbortSignal.timeout(timeoutMs);

	const response = await fetch(href, {
		...init,
		signal: mergedSignal,
	});
	const { text: body, truncated } = await readBodyLimitedWithMeta(response, maxBytes);
	return { response, body, truncated };
}

export function parseSseOrJsonRpc(rawText) {
	const trimmed = String(rawText || "").trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("{")) {
		try {
			return JSON.parse(trimmed);
		} catch {
			return null;
		}
	}

	const events = trimmed
		.replace(/\r\n?/g, "\n")
		.split("\n\n")
		.map((block) =>
			block
				.split("\n")
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).replace(/^ /, ""))
				.join("\n")
				.trim(),
		)
		.filter((payload) => payload && payload !== "[DONE]");

	let chosen = null;
	for (const payload of events) {
		try {
			const obj = JSON.parse(payload);
			if (obj && (Object.hasOwn(obj, "result") || Object.hasOwn(obj, "error"))) {
				chosen = obj;
			}
		} catch {
			// Ignore non-JSON SSE keepalive events
		}
	}
	return chosen;
}

export function normalizeUrlForDedup(rawUrl) {
	try {
		const u = new URL(String(rawUrl || "").trim());
		u.hash = "";
		for (const key of [...u.searchParams.keys()]) {
			if (key.startsWith("utm_") || key === "spm" || key === "ref" || key === "fbclid" || key === "gclid") {
				u.searchParams.delete(key);
			}
		}
		const host = u.hostname.toLowerCase().replace(/^www\./, "");
		const port = u.port ? `:${u.port}` : "";
		const pathname = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
		return `${host}${port}${pathname}${u.search}`;
	} catch {
		return String(rawUrl || "").trim();
	}
}

export function recencyToIsoDate(recency) {
	const daysMap = { day: 2, week: 7, month: 30, year: 365 };
	const days = daysMap[recency];
	if (!days) return undefined;
	return new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);
}

/** True when `(y, m, d)` is a real calendar date (rejects e.g. 2026-13-45 or 2026-02-31). */
export function isValidYmd(y, m, d) {
	if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
	if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
	const dt = new Date(Date.UTC(y, m - 1, d));
	return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

/**
 * Convert a numeric Unix timestamp (seconds, ms, µs, or ns) to an ISO-8601 UTC string,
 * or "" if out of range / invalid. Never throws RangeError.
 */
export function safeIsoFromTimestamp(raw) {
	const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
	if (!Number.isFinite(n) || n <= 0) return "";
	let ms;
	if (n < 1e11) ms = n * 1000; // seconds
	else if (n < 1e14) ms = n; // milliseconds
	else if (n < 1e17) ms = n / 1000; // microseconds
	else if (n < 1e20) ms = n / 1e6; // nanoseconds
	else return "";
	if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return "";
	const dt = new Date(ms);
	if (Number.isNaN(dt.getTime())) return "";
	const yr = dt.getUTCFullYear();
	if (yr < 1970 || yr > 2100) return "";
	return dt.toISOString();
}

export function normalizeDateTag(raw) {
	if (!raw) return "";
	if (typeof raw === "number") {
		const iso = safeIsoFromTimestamp(raw);
		return iso ? iso.slice(0, 10) : "";
	}
	const s = String(raw).trim();
	const m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
	if (m) {
		const y = Number(m[1]);
		const mo = Number(m[2]);
		const d = Number(m[3]);
		return isValidYmd(y, mo, d) ? `${m[1]}-${m[2]}-${m[3]}` : "";
	}
	return "";
}

/**
 * Like normalizeDateTag, but keeps the time when the input has one: a full UTC ISO string
 * (`2026-12-02T17:49:52.000Z`) for timestamps, `YYYY-MM-DD` for date-only input, "" when unparseable.
 * Use it where the time of day matters (a crawl 8 minutes ago vs. "yesterday" in UTC).
 */
export function normalizeTimestamp(raw) {
	if (!raw) return "";
	if (typeof raw === "number") {
		return safeIsoFromTimestamp(raw);
	}
	const s = String(raw).trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return normalizeDateTag(s);
	if (/\d{1,2}:\d{2}/.test(s)) {
		const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
		if (ymd && !isValidYmd(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]))) return "";
		const ms = Date.parse(s);
		if (Number.isFinite(ms) && Math.abs(ms) <= 8.64e15) {
			const dt = new Date(ms);
			const yr = dt.getUTCFullYear();
			if (!Number.isNaN(dt.getTime()) && yr >= 1970 && yr <= 2100) return dt.toISOString();
		}
	}
	return normalizeDateTag(s);
}

export function clampText(text, maxChars) {
	const clean = String(text ?? "").trim();
	if (clean.length <= maxChars) return clean;
	return `${clean.slice(0, maxChars)}\n\n[truncated: shown ${maxChars} / ${clean.length} chars]`;
}

/** Append `-site:` operators for engines that understand them in the query string (DDG, SearXNG). */
export function appendExcludeSites(query, excludeDomains) {
	if (!excludeDomains?.length) return query;
	return `${query} ${excludeDomains.map((d) => `-site:${d}`).join(" ")}`;
}

export function buildDomainQuery(query, domains) {
	if (!domains?.length) return query;
	if (domains.length === 1) return `${query} site:${domains[0]}`;
	return `${query} (${domains.map((d) => `site:${d}`).join(" OR ")})`;
}

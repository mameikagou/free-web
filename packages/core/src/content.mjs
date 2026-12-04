/**
 * Content windowing helpers shared by the CLI and the Pi extension.
 *
 * All offsets are JS string indices (UTF-16 code units) into the exact cached
 * document string, so `--offset <nextOffset>` always resumes without overlap or gaps.
 */

function isHighSurrogate(code) {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code) {
	return code >= 0xdc00 && code <= 0xdfff;
}

function snapStartToCodePoint(text, idx) {
	if (idx > 0 && idx < text.length && isLowSurrogate(text.charCodeAt(idx)) && isHighSurrogate(text.charCodeAt(idx - 1))) {
		return idx - 1;
	}
	return idx;
}

function snapEndToCodePoint(text, idx) {
	if (idx > 0 && idx < text.length && isHighSurrogate(text.charCodeAt(idx - 1)) && isLowSurrogate(text.charCodeAt(idx))) {
		return idx - 1;
	}
	return idx;
}

/**
 * Pick a natural break (paragraph > line > sentence > space) in (minEnd, hardEnd].
 * Returns the index right after the break, or hardEnd if none found.
 */
function findSoftBreak(text, start, hardEnd, window) {
	const minEnd = Math.max(start + 1, hardEnd - window);
	const region = text.slice(minEnd, hardEnd);
	const tryLast = (needle) => {
		const i = region.lastIndexOf(needle);
		return i >= 0 ? minEnd + i + needle.length : -1;
	};
	for (const needle of ["\n\n", "\n"]) {
		const pos = tryLast(needle);
		if (pos > minEnd) return pos;
	}
	let best = -1;
	for (const needle of ["。", "！", "？", ". ", "! ", "? ", "; ", "；"]) {
		best = Math.max(best, tryLast(needle));
	}
	if (best > minEnd) return best;
	const sp = tryLast(" ");
	if (sp > minEnd) return sp;
	return hardEnd;
}

/**
 * Slice a document window with honest metadata.
 * @param {string} text Full document (exact cached string)
 * @param {number} offset Start index (clamped; snapped to code point boundary)
 * @param {number} maxChars Window size
 */
export function sliceContent(text, offset = 0, maxChars = 12000) {
	const doc = String(text ?? "");
	const total = doc.length;
	let start = Math.max(0, Math.min(total, Math.floor(Number(offset) || 0)));
	start = snapStartToCodePoint(doc, start);
	const size = Math.max(1, Math.floor(Number(maxChars) || 12000));
	let end = Math.min(total, start + size);
	if (end < total) {
		end = findSoftBreak(doc, start, end, Math.max(80, Math.floor(size * 0.1)));
		end = snapEndToCodePoint(doc, end);
		// Always make progress by at least one whole code point (maxChars 1 on an emoji must not loop forever).
		if (end <= start) end = Math.min(total, start + Math.max(size, String.fromCodePoint(doc.codePointAt(start)).length));
	}
	const hasMore = end < total;
	return {
		text: doc.slice(start, end),
		totalChars: total,
		offset: start,
		shownChars: end - start,
		nextOffset: hasMore ? end : null,
		hasMore,
	};
}

/**
 * Parse a GitHub-style line anchor (#L10, #L10-L20, #L10-20).
 * @returns {{ from: number, to: number } | null}
 */
export function parseLineAnchor(fragment) {
	const m = String(fragment || "").replace(/^#/, "").match(/^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i);
	if (!m) return null;
	const a = Number(m[1]);
	const b = m[2] ? Number(m[2]) : a;
	if (!a || !b) return null;
	return { from: Math.min(a, b), to: Math.max(a, b) };
}

/** Render selected lines with right-aligned line numbers. */
export function sliceLines(text, from, to) {
	const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
	const total = lines.length;
	const a = Math.max(1, Math.min(from, total));
	const b = Math.max(a, Math.min(to, total));
	const width = String(b).length;
	const body = lines
		.slice(a - 1, b)
		.map((line, i) => `${String(a + i).padStart(width, " ")}  ${line}`)
		.join("\n");
	return { from: a, to: b, totalLines: total, text: body };
}

function formatAge(ms) {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	return `${Math.round(s / 60)}m`;
}

/**
 * One-line footer describing the current window. Returns "" when the full
 * document fits in a single view and nothing noteworthy happened.
 * @param {object} meta fetchPage() result
 * @param {{ style?: "cli" | "tool" }} [opts]
 */
export function formatPageFooter(meta, opts = {}) {
	const style = opts.style || "cli";
	const parts = [];
	if (meta.objectiveSource === "local-bm25" && meta.excerptOf) {
		const ex = meta.excerptOf;
		parts.push(`objective excerpt: ${ex.matchedBlocks} of ${ex.totalBlocks} passages, ${meta.shownChars} of ${ex.totalChars} chars`);
		parts.push(style === "tool" ? "full text: same url without objective (offset=N jumps to a section)" : "full text: drop --objective (--offset N jumps to a section)");
		if (meta.cached && typeof meta.cacheAgeMs === "number") parts.push(`cached ${formatAge(meta.cacheAgeMs)} ago`);
		return `[oh-my-search: ${parts.join(" · ")}]`;
	}
	const start = meta.offset || 0;
	const end = start + (meta.shownChars ?? String(meta.content || "").length);
	const total = meta.totalChars ?? end;
	const paginated = meta.hasMore || start > 0;
	if (!paginated && !meta.upstreamTruncated) return "";

	parts.push(`chars ${start}–${end} of ${total}`);
	if (meta.hasMore && meta.nextOffset != null) {
		parts.push(style === "tool" ? `next: offset=${meta.nextOffset}` : `next: --offset ${meta.nextOffset}`);
	} else if (paginated) {
		parts.push("end of document");
	}
	if (meta.upstreamTruncated) {
		parts.push(
			meta.truncatedBy === "oh-my-search"
				? `document capped by oh-my-search at ${total} of ${meta.upstreamTotalChars || "more"} chars; use ${style === "tool" ? "objective" : "--objective"} for later sections`
				: meta.upstreamTotalChars
				? `source text truncated upstream (${meta.upstreamTotalChars} chars reported)`
				: "source text truncated upstream; content beyond this point is unavailable",
		);
	}
	if (meta.cached && typeof meta.cacheAgeMs === "number") {
		parts.push(`cached ${formatAge(meta.cacheAgeMs)} ago`);
	}
	return `[oh-my-search: ${parts.join(" · ")}]`;
}

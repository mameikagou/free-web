const NAMED_ENTITIES = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	hellip: "…",
	copy: "©",
	reg: "®",
	trade: "™",
	middot: "·",
	laquo: "«",
	raquo: "»",
};

export function decodeHtmlEntities(input) {
	return String(input || "").replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
		if (body.startsWith("#x") || body.startsWith("#X")) {
			const code = Number.parseInt(body.slice(2), 16);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		}
		if (body.startsWith("#")) {
			const code = Number.parseInt(body.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		}
		return NAMED_ENTITIES[body.toLowerCase()] ?? match;
	});
}

// Whitelisted presentational tags that leak into search snippets (highlight spans, <em>, <br>...).
// Anything else (e.g. `Vec<T>`, a literal `<script>` discussion) is left untouched.
const SNIPPET_BLOCK_TAG_RE = /<\/?(?:p|br|div|li|ul|ol|hr)\b[^<>]*\/?>/gi;
const SNIPPET_INLINE_TAG_RE = /<\/?(?:span|em|strong|b|i|u|a|font|mark|code|small|sup|sub|hl|highlight)\b[^<>]*\/?>/gi;

/**
 * Clean a search snippet/title: decode (possibly double-escaped) HTML entities and
 * strip a whitelist of presentational tags. At most two decode+strip rounds.
 */
export function cleanSnippet(input) {
	let out = String(input ?? "");
	for (let round = 0; round < 2; round++) {
		if (!/[&<]/.test(out)) break;
		out = decodeHtmlEntities(out)
			.replace(SNIPPET_BLOCK_TAG_RE, " ")
			.replace(SNIPPET_INLINE_TAG_RE, "");
	}
	return out.replace(/\s+/g, " ").trim();
}

function stripTags(html) {
	return decodeHtmlEntities(String(html || "").replace(/<[^>]+>/g, " "))
		.replace(/\s+/g, " ")
		.trim();
}

function resolveHref(rawHref, baseUrl) {
	const href = decodeHtmlEntities(rawHref || "").trim();
	if (!href || href.startsWith("#") || /^(javascript|mailto|tel|data):/i.test(href)) {
		return null;
	}
	try {
		return new URL(href, baseUrl).href;
	} catch {
		return null;
	}
}

function extractTitle(html, fallbackUrl) {
	const ogMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
		|| html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
	if (ogMatch?.[1]) {
		const t = decodeHtmlEntities(ogMatch[1]).replace(/\s+/g, " ").trim();
		if (t) return t;
	}
	const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
	if (titleMatch?.[1]) {
		const t = stripTags(titleMatch[1]);
		if (t) return t;
	}
	return fallbackUrl;
}

function extractBalancedTagBlocks(html, tag) {
	const tokenRe = new RegExp(`<(\\/?)${tag}(?:\\s[^>]*)?>`, "gi");
	const blocks = [];
	const stack = [];
	let m;
	while ((m = tokenRe.exec(html)) !== null) {
		const isClose = m[1] === "/";
		if (!isClose) {
			stack.push(m.index + m[0].length);
		} else if (stack.length > 0) {
			const innerStart = stack.pop();
			// Capture outermost balanced blocks (stack.length === 0) so nested <article> cards don't truncate the outer article.
			if (stack.length === 0) {
				blocks.push(html.slice(innerStart, m.index));
			}
		}
	}
	return blocks;
}

// ---------------------------------------------------------------------------
// Noise removal (conservative): page chrome that often sits *inside* <article>/<main>.
// Every rule is capped by NOISE_MAX_TEXT so a mislabeled wrapper can never take the article with it.
// ---------------------------------------------------------------------------

const NOISE_MAX_TEXT = 3000;
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const NOISE_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "dialog", "alertdialog", "search"]);
// Whole class/id tokens (optionally followed by -suffix / _suffix).
const NOISE_TOKEN_RE =
	/^(?:cookie|cookies|cookie-banner|consent|gdpr|share|sharing|social-share|share-buttons|sharedaddy|breadcrumb|breadcrumbs|toc|table-of-contents|newsletter|subscribe|subscription|signup-form|related-posts|related-articles|recommended|sidebar|advert|advertisement|ad-slot|adsbygoogle|popup|modal|paywall-prompt|skip-link)(?:[-_][\w-]*)?$/i;
const ASIDE_KEEP_RE = /\b(note|tip|warning|caution|danger|admonition|callout|info|important|aside-(?:note|tip))/i;

function attrValue(attrs, name) {
	const m = attrs.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
	return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function isNoiseElement(tag, attrs) {
	if (tag === "dialog" || tag === "nav") return true;
	if (/\shidden(?:[\s=/>]|$)/i.test(attrs)) return true;
	if (String(attrValue(attrs, "aria-hidden")).toLowerCase() === "true") return true;
	const role = String(attrValue(attrs, "role") || "").toLowerCase();
	if (NOISE_ROLES.has(role)) return true;
	const cls = `${attrValue(attrs, "class") || ""} ${attrValue(attrs, "id") || ""}`;
	if (tag === "aside") return !ASIDE_KEEP_RE.test(cls);
	return cls.split(/\s+/).some((t) => t && NOISE_TOKEN_RE.test(t));
}

/** End index (exclusive) of the element whose start tag ends at `from`, or -1 when unbalanced. */
function findElementEnd(html, tag, from) {
	const re = new RegExp(`<(\\/?)${tag}(?=[\\s/>])[^>]*>`, "gi");
	re.lastIndex = from;
	let depth = 1;
	let m;
	while ((m = re.exec(html)) !== null) {
		if (m[1] === "/") depth--;
		else if (!m[0].endsWith("/>")) depth++;
		if (depth === 0) return m.index + m[0].length;
	}
	return -1;
}

/**
 * Remove page chrome (nav, dialogs, hidden/aria-hidden blocks, cookie/share/breadcrumb/TOC/newsletter shells,
 * non-admonition asides). Elements with more than NOISE_MAX_TEXT chars of text are kept.
 */
export function stripNoiseElements(html) {
	let out = String(html || "");
	const startRe = /<([a-z][a-z0-9-]*)(\s[^>]*)?>/gi;
	let m;
	while ((m = startRe.exec(out)) !== null) {
		const tag = m[1].toLowerCase();
		const attrs = m[2] || "";
		if (VOID_TAGS.has(tag) || m[0].endsWith("/>") || !isNoiseElement(tag, attrs)) continue;
		const end = findElementEnd(out, tag, m.index + m[0].length);
		if (end === -1) continue;
		if (stripTags(out.slice(m.index, end)).length > NOISE_MAX_TEXT) continue;
		out = `${out.slice(0, m.index)} ${out.slice(end)}`;
		startRe.lastIndex = m.index;
	}
	return out;
}

function pickPrimaryContainer(html) {
	const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
	const body = bodyMatch ? bodyMatch[1] : html;

	// Strip non-content boilerplate tags before checking container sizes.
	const cleaned = stripNoiseElements(
		body
			.replace(/<!--[\s\S]*?-->/g, "")
			.replace(/<(script|style|noscript|svg|template|iframe|canvas|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ""),
	);

	const candidates = [];
	for (const tag of ["article", "main"]) {
		for (const inner of extractBalancedTagBlocks(cleaned, tag)) {
			const textLen = stripTags(inner).length;
			if (textLen >= 200) {
				candidates.push({ html: inner, textLen });
			}
		}
	}
	if (candidates.length > 0) {
		candidates.sort((a, b) => b.textLen - a.textLen);
		return candidates[0].html;
	}

	return cleaned.replace(/<(nav|footer|header|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
}

export function htmlToMarkdown(html, url) {
	const raw = String(html || "");
	const title = extractTitle(raw, url);
	let chunk = pickPrimaryContainer(raw);

	// Preserve fenced code blocks before collapsing inline whitespace.
	const codeBlocks = [];
	chunk = chunk.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
		const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\r\n?/g, "\n").trim();
		const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
		codeBlocks.push(code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : "");
		return token;
	});

	// Inline code
	chunk = chunk.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
		const code = stripTags(inner).replace(/`/g, "'");
		return code ? `\`${code}\`` : "";
	});

	// Links
	chunk = chunk.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
		const label = stripTags(inner);
		if (!label) return "";
		const abs = resolveHref(href, url);
		if (!abs || label === abs) return label;
		return `[${label}](${abs})`;
	});

	// Headings
	chunk = chunk.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
		const text = stripTags(inner);
		return text ? `\n\n${"#".repeat(Number(level))} ${text}\n\n` : "\n\n";
	});

	// Lists, paragraphs, blockquotes, line breaks, table cells
	chunk = chunk
		.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
			const text = decodeHtmlEntities(inner.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
			return text ? `\n- ${text}` : "";
		})
		.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
			const text = stripTags(inner);
			return text ? `\n\n> ${text}\n\n` : "";
		})
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|section|tr|ul|ol|dl|dt|dd|table|hr)>/gi, "\n\n")
		.replace(/<(td|th)\b[^>]*>/gi, " | ")
		.replace(/<[^>]+>/g, "");

	let text = decodeHtmlEntities(chunk)
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n[ \t]+/g, "\n")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	for (let i = 0; i < codeBlocks.length; i++) {
		text = text.replace(`@@CODEBLOCK_${i}@@`, codeBlocks[i]);
	}

	return {
		title,
		content: text.replace(/\n{3,}/g, "\n\n").trim(),
	};
}

export function isBlockedOrThinContent(title, content) {
	const t = String(title || "").toLowerCase();
	const c = String(content || "").trim();
	if (c.length < 120) return true;
	if (
		/just a moment|attention required|access denied|verify you are human|checking your browser|enable javascript|安全验证|访问受限|人机验证/i.test(t) &&
		c.length < 1500
	) {
		return true;
	}
	if (
		/performing security verification|cloudflare ray id|please enable javascript and cookies|javascript is not available|log in to x|sign in to x|don't miss what's happening|请完成安全验证|拖动滑块|环境异常|访问过于频繁|请开启\s*javascript/i.test(c) &&
		c.length < 2000
	) {
		return true;
	}
	return false;
}

export function decodeDdgUrl(rawHref) {
	try {
		const link = new URL(decodeHtmlEntities(rawHref), "https://html.duckduckgo.com/html/");
		const target = link.searchParams.get("uddg") || link.href;
		const parsed = new URL(target);
		return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
	} catch {
		return null;
	}
}

export function parseDdgHtml(html) {
	const hits = [];
	const src = String(html || "");
	const openRe = /<div[^>]+class="([^"]*\bresult\b[^"]*)"[^>]*>/gi;
	const matches = [...src.matchAll(openRe)];

	for (let i = 0; i < matches.length; i++) {
		const m = matches[i];
		const cls = m[1] || "";
		if (/\bresult--ad\b/i.test(cls)) continue;
		const start = m.index + m[0].length;
		const end = i + 1 < matches.length ? matches[i + 1].index : src.length;
		const block = src.slice(start, end);

		const linkMatch = block.match(/<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
			|| block.match(/<a[^>]+href="([^"]+)"[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
		if (!linkMatch) continue;
		const url = decodeDdgUrl(linkMatch[1]);
		const title = stripTags(linkMatch[2]);
		if (!url || !title) continue;
		const snipMatch = block.match(/<(?:a|div)[^>]+class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i);
		const snippet = snipMatch ? stripTags(snipMatch[1]) : "";
		hits.push({ title, url, snippet, publishedAt: "", sources: ["ddg"] });
	}
	return hits;
}

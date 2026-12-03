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

/** Drop tags and collapse whitespace but keep entities escaped (htmlToMarkdown decodes once at the very end). */
function stripTagsKeepEntities(html) {
	return String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Re-escape text that is already decoded so the final single decode pass leaves it unchanged. */
function escapeForFinalDecode(text) {
	return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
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

// Navigation-ish class/id tokens. Unlike NOISE_TOKEN_RE these are only removed when the element is clearly a link
// list (see isLinkDense), at any size: "footer", "menu" or "portlet" alone is not proof of chrome.
const NAV_TOKEN_RE =
	/^(?:nav|navbar|navigation|menu|menubar|mega-menu|site-nav|site-header|site-footer|global-nav|global-header|global-footer|top-nav|topbar|top-bar|footer|header-nav|catlinks|navbox|portlet|mw-portlet|interlanguage|langlinks|lang-list|language-list|languages|language-selector|locale-switcher)(?:[-_][\w-]*)?$/i;
const STRONG_NAV_ROLES = new Set(["navigation", "banner", "contentinfo"]);
const LINK_DENSE_MIN_LINKS = 8;
const LINK_DENSE_RATIO = 0.6;

/**
 * "chrome": page furniture, removed when it holds <= NOISE_MAX_TEXT chars of text;
 * "nav": <nav> / navigation landmarks, removed when small OR link-dense at any size;
 * "navToken": nav-like class/id, removed only when link-dense.
 */
function noiseKind(tag, attrs) {
	if (tag === "dialog") return "chrome";
	if (tag === "nav") return "nav";
	if (/\shidden(?:[\s=/>]|$)/i.test(attrs)) return "chrome";
	if (String(attrValue(attrs, "aria-hidden")).toLowerCase() === "true") return "chrome";
	const role = String(attrValue(attrs, "role") || "").toLowerCase();
	if (STRONG_NAV_ROLES.has(role)) return "nav";
	if (NOISE_ROLES.has(role)) return "chrome";
	const cls = `${attrValue(attrs, "class") || ""} ${attrValue(attrs, "id") || ""}`;
	if (tag === "aside") return ASIDE_KEEP_RE.test(cls) ? "" : "chrome";
	const tokens = cls.split(/\s+/).filter(Boolean);
	if (tokens.some((t) => NOISE_TOKEN_RE.test(t))) return "chrome";
	if (tokens.some((t) => NAV_TOKEN_RE.test(t))) return "navToken";
	return "";
}

/** Text length, link-text length and link count of an HTML fragment. */
function linkStats(fragment) {
	const text = stripTags(fragment).length;
	let linkText = 0;
	let links = 0;
	for (const m of String(fragment).matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
		links += 1;
		linkText += stripTags(m[1]).length;
	}
	return { text, linkText, links };
}

function isLinkDense(stats) {
	return stats.links >= LINK_DENSE_MIN_LINKS && stats.text > 0 && stats.linkText / stats.text >= LINK_DENSE_RATIO;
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
 * Remove page chrome: dialogs, hidden/aria-hidden blocks, cookie/share/breadcrumb/TOC/newsletter shells and
 * non-admonition asides (each only up to NOISE_MAX_TEXT chars of text), plus navigation: <nav> and navigation
 * landmarks when small or link-dense, nav-like class/id blocks only when link-dense (>= 8 links, >= 60% link text).
 * Pass { linkDenseNav: false } for the conservative v0.4.0 behavior (no size-unbounded removals).
 */
export function stripNoiseElements(html, { linkDenseNav = true } = {}) {
	let out = String(html || "");
	const startRe = /<([a-z][a-z0-9-]*)(\s[^>]*)?>/gi;
	let m;
	while ((m = startRe.exec(out)) !== null) {
		const tag = m[1].toLowerCase();
		const attrs = m[2] || "";
		if (VOID_TAGS.has(tag) || m[0].endsWith("/>")) continue;
		const kind = noiseKind(tag, attrs);
		if (!kind || (kind === "navToken" && !linkDenseNav)) continue;
		const end = findElementEnd(out, tag, m.index + m[0].length);
		if (end === -1) continue;
		const fragment = out.slice(m.index, end);
		let remove;
		if (kind === "navToken") remove = isLinkDense(linkStats(fragment));
		else {
			const textLen = stripTags(fragment).length;
			remove = textLen <= NOISE_MAX_TEXT || (kind === "nav" && linkDenseNav && isLinkDense(linkStats(fragment)));
		}
		if (!remove) continue;
		out = `${out.slice(0, m.index)} ${out.slice(end)}`;
		startRe.lastIndex = m.index;
	}
	return out;
}

// ---------------------------------------------------------------------------
// Primary container selection
// ---------------------------------------------------------------------------

const SCORE_CONTAINERS = new Set(["div", "section", "article", "main", "td", "body"]);
/** Non-link text runs at least this long count as prose; shorter ones are labels, buttons, menu items. */
const PROSE_RUN_MIN = 20;

/**
 * Text-density container pick for pages without a usable <article>/<main> (portal news pages, forums, CMS
 * templates). One pass over the tags: every container accumulates prose (non-link text runs >= 20 chars) and total
 * text; score = 2 * prose - total, so link lists and menus cost score and the tightest prose-holding block wins.
 * Returns null when no block holds at least 40% of the page's prose (content spread out: keep the whole page).
 */
function pickByTextDensity(html) {
	const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g;
	const root = { tag: "#root", innerStart: 0, innerEnd: html.length, prose: 0, text: 0, linkDepth: 0 };
	const stack = [root];
	const nodes = [];
	let inLink = 0;
	let last = 0;
	const addText = (from, to) => {
		if (to <= from) return;
		const len = decodeHtmlEntities(html.slice(from, to)).replace(/\s+/g, " ").trim().length;
		if (!len) return;
		const node = stack[stack.length - 1];
		node.text += len;
		if (!inLink && len >= PROSE_RUN_MIN) node.prose += len;
	};
	let m;
	while ((m = tagRe.exec(html)) !== null) {
		addText(last, m.index);
		last = m.index + m[0].length;
		const close = m[1] === "/";
		const tag = m[2].toLowerCase();
		if (tag === "a") {
			inLink = close ? Math.max(0, inLink - 1) : inLink + 1;
			continue;
		}
		if (!SCORE_CONTAINERS.has(tag) || (!close && m[0].endsWith("/>"))) continue;
		if (!close) {
			// A block container opened inside a link is a card (`<a><div>headline + summary</div></a>`): its text is
			// the page's content on hub/listing pages, so it counts as prose. The link depth is restored on close.
			stack.push({ tag, innerStart: last, innerEnd: -1, prose: 0, text: 0, linkDepth: inLink });
			inLink = 0;
			continue;
		}
		let i = stack.length - 1;
		while (i > 0 && stack[i].tag !== tag) i -= 1;
		if (i === 0) continue; // stray close tag
		while (stack.length > i) {
			const node = stack.pop();
			node.innerEnd = m.index;
			const parent = stack[stack.length - 1];
			parent.prose += node.prose;
			parent.text += node.text;
			nodes.push(node);
			// Back to the link depth the container was opened at: closing a card's inner block does not end the
			// enclosing link, and a link left unclosed inside the container does not leak past it.
			inLink = node.linkDepth;
		}
	}
	addText(last, html.length);
	while (stack.length > 1) {
		const node = stack.pop();
		node.innerEnd = html.length;
		stack[stack.length - 1].prose += node.prose;
		stack[stack.length - 1].text += node.text;
		nodes.push(node);
	}
	if (root.prose < 200) return null;
	let best = null;
	for (const node of nodes) {
		if (node.prose < 0.4 * root.prose || node.text < 200) continue;
		const score = 2 * node.prose - node.text;
		if (!best || score > best.score) best = { node, score };
	}
	if (!best || best.node.tag === "body") return null;
	return html.slice(best.node.innerStart, best.node.innerEnd);
}

/** Remove whole <link>/<meta> tags, quote-aware: `media="(width >= 40rem)"` must not end the tag early. */
function dropHeadOnlyTags(html) {
	return html.replace(/<(?:link|meta)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi, " ");
}

/**
 * Pages rendered by a JS app often ship their crawler view inside <noscript> (Discourse forums do).
 * When everything outside <noscript> is nearly empty and <noscript> holds real text, unwrap it.
 */
function unwrapNoscriptIfOnlyContent(body) {
	if (!/<noscript\b/i.test(body)) return body;
	const outside = stripTags(
		body.replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " "),
	).length;
	if (outside >= 400) return body;
	let inside = 0;
	for (const m of body.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript>/gi)) inside += stripTags(m[1]).length;
	return inside >= 400 && inside > outside * 2 ? body.replace(/<\/?noscript\b[^>]*>/gi, " ") : body;
}

function preparedBody(html) {
	const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
	const body = unwrapNoscriptIfOnlyContent(dropHeadOnlyTags(bodyMatch ? bodyMatch[1] : html));
	return body
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<(script|style|noscript|svg|template|iframe|canvas|form)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
}

function largestArticleOrMain(cleaned) {
	const candidates = [];
	for (const tag of ["article", "main"]) {
		for (const inner of extractBalancedTagBlocks(cleaned, tag)) {
			const textLen = stripTags(inner).length;
			if (textLen >= 200) candidates.push({ html: inner, textLen });
		}
	}
	candidates.sort((a, b) => b.textLen - a.textLen);
	return candidates[0]?.html ?? null;
}

function stripLooseChrome(html) {
	return html.replace(/<(nav|footer|header|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
}

/** The v0.4.0 selection, kept as the safety-net baseline. */
function pickPrimaryContainerConservative(body) {
	const cleaned = stripNoiseElements(body, { linkDenseNav: false });
	return largestArticleOrMain(cleaned) ?? stripLooseChrome(cleaned);
}

/** Below this share of the conservative result (and under SAFETY_MIN_CHARS) the new denoise is assumed wrong. */
const SAFETY_RATIO = 0.25;
const SAFETY_MIN_CHARS = 600;

function pickPrimaryContainer(html) {
	const body = preparedBody(html);
	const cleaned = stripNoiseElements(body);
	let picked = largestArticleOrMain(cleaned);
	// A link-dense <main>/<article> (a portal page wrapping everything) is no better than no container at all.
	if (picked && linkStats(picked).linkText / Math.max(1, stripTags(picked).length) > 0.5) picked = null;
	if (!picked) picked = pickByTextDensity(cleaned) ?? stripLooseChrome(cleaned);

	const pickedLen = stripTags(picked).length;
	// The safety net can only trigger below SAFETY_MIN_CHARS: skip the second (conservative) pass otherwise.
	if (pickedLen >= SAFETY_MIN_CHARS) return picked;
	const baseline = pickPrimaryContainerConservative(body);
	const baselineLen = stripTags(baseline).length;
	if (pickedLen < SAFETY_RATIO * baselineLen) return baseline;
	return picked;
}

export function htmlToMarkdown(html, url) {
	const raw = String(html || "");
	const title = extractTitle(raw, url);
	// Entities are decoded exactly once, at the end. Every step below works on still-escaped text, so `&lt;T&gt;`
	// in a heading, link or inline code can't turn into a `<T>` tag that the final tag strip would delete, and
	// `&amp;lt;` stays the literal text `&lt;`. Code blocks are decoded on their own and parked behind
	// private-use placeholders (stripped from the input first, so page text can't collide with them).
	let chunk = pickPrimaryContainer(raw).replace(/[\uE000\uE001]/g, "");

	// Preserve fenced code blocks before collapsing inline whitespace.
	const codeBlocks = [];
	chunk = chunk.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
		const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).replace(/\r\n?/g, "\n").trim();
		codeBlocks.push(code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : "");
		return `\uE000${codeBlocks.length - 1}\uE001`;
	});

	// Inline code (still escaped; decoded by the final pass)
	chunk = chunk.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => {
		const code = stripTagsKeepEntities(inner).replace(/`/g, "'");
		return code ? `\`${code}\`` : "";
	});

	// Links: the href is decoded once to resolve it, then re-escaped so the final decode restores it exactly.
	chunk = chunk.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, inner) => {
		const label = stripTagsKeepEntities(inner);
		if (!label) return "";
		const abs = resolveHref(href, url);
		if (!abs || decodeHtmlEntities(label) === abs) return label;
		return `[${label}](${escapeForFinalDecode(abs)})`;
	});

	// Headings
	chunk = chunk.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
		const text = stripTagsKeepEntities(inner);
		return text ? `\n\n${"#".repeat(Number(level))} ${text}\n\n` : "\n\n";
	});

	// Lists, paragraphs, blockquotes, line breaks, table cells
	chunk = chunk
		.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
			const text = stripTagsKeepEntities(inner);
			return text ? `\n- ${text}` : "";
		})
		.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
			const text = stripTagsKeepEntities(inner);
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

	// Function replacement: code may contain `$&`, `$'`, `$$`, which a string replacement would expand.
	text = text.replace(/\uE000(\d+)\uE001/g, (_, i) => codeBlocks[Number(i)] ?? "");

	return {
		title,
		content: text.replace(/\n{3,}/g, "\n\n").trim(),
	};
}

const CHALLENGE_TITLE_RE =
	/^\s*(?:(?:just a moment|attention required|access denied|verify you are human|checking your browser|one more step|ddos-guard)\b|安全验证|访问受限|人机验证|请稍候)/i;
const CHALLENGE_BODY_RE =
	/performing security verification|cloudflare ray id|verifying you are human|checking if the site connection is secure|checking your browser before accessing|enable javascript and cookies to continue|please enable javascript and cookies|cdn-cgi\/challenge-platform|_cf_chl_opt|cf-browser-verification|ddos protection by|ddos-guard|请完成安全验证|拖动滑块|向右滑动|环境异常|访问过于频繁|当前访问疑似黑客攻击/i;

/**
 * Bot-check / challenge page (Cloudflare, DDoS-Guard, slider captchas), judged only by challenge markers:
 * a short legitimate page is NOT a challenge. Challenge pages are short, so long documents that merely quote
 * one of these phrases (an article about Cloudflare) are never flagged.
 */
export function looksLikeChallengePage(title, content) {
	const raw = String(content || "").slice(0, 200_000);
	const visible = raw
		.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (CHALLENGE_TITLE_RE.test(String(title || "")) && visible.length < 1500) return true;
	return visible.length < 2500 && CHALLENGE_BODY_RE.test(raw);
}

export function isBlockedOrThinContent(title, content) {
	const t = String(title || "").toLowerCase();
	const c = String(content || "").trim();
	if (c.length < 120) return true;
	if (looksLikeChallengePage(title, content)) return true;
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

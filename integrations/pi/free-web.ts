/**
 * Pi extension for free-web: registers `web_search` and `fetch_content`.
 *
 * Single source of truth: symlink this file into your Pi extensions directory, e.g.
 *   ln -s /path/to/free-web/integrations/pi/free-web.ts ~/.pi/agent/extensions/free-web.ts
 * The free-web core is resolved from the symlink target (../../src/index.mjs).
 * Set FREE_WEB_HOME=/path/to/free-web to override (e.g. when copying instead of linking).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MAX_QUERIES = 4;
const MAX_URLS = 5;
const MAX_SEARCH_OUTPUT_CHARS = 16000;
const DEFAULT_FETCH_CHARS = 12000;
const MULTI_URL_BUDGET = 24000;

type FreeWebModule = {
	search: (query: string, options?: Record<string, unknown>) => Promise<any>;
	fetchPage: (url: string, options?: Record<string, unknown>) => Promise<any>;
};
type ContentModule = {
	formatPageFooter: (meta: any, opts?: { style?: "cli" | "tool" }) => string;
};

function resolveFreeWebRoot(): string {
	const fromEnv = process.env.FREE_WEB_HOME?.trim();
	if (fromEnv) return resolve(fromEnv);
	let here = "";
	try {
		here = fileURLToPath(import.meta.url);
	} catch {
		// CJS-transpiled fallback
		here = typeof __filename === "string" ? __filename : "";
	}
	if (!here) throw new Error("free-web: cannot locate extension file; set FREE_WEB_HOME=/path/to/free-web");
	return resolve(dirname(realpathSync(here)), "..", "..");
}

let modulesPromise: Promise<{ core: FreeWebModule; content: ContentModule }> | null = null;
function loadFreeWeb() {
	if (!modulesPromise) {
		const root = resolveFreeWebRoot();
		modulesPromise = Promise.all([
			import(pathToFileURL(resolve(root, "src/index.mjs")).href),
			import(pathToFileURL(resolve(root, "src/content.mjs")).href),
		]).then(([core, content]) => ({ core: core as FreeWebModule, content: content as ContentModule }));
		modulesPromise.catch(() => {
			modulesPromise = null;
		});
	}
	return modulesPromise;
}

function clampText(text: string, maxChars: number): string {
	const s = String(text || "");
	if (s.length <= maxChars) return s;
	return `${s.slice(0, maxChars)}\n\n[output clipped at ${maxChars} chars]`;
}

function uniqueStrings(...inputs: unknown[]): string[] {
	const out: string[] = [];
	const push = (v: unknown) => {
		if (typeof v !== "string") return;
		const clean = v.trim();
		if (clean && !out.includes(clean)) out.push(clean);
	};
	for (const input of inputs) {
		if (Array.isArray(input)) input.forEach(push);
		else push(input);
	}
	return out;
}

function formatDateTag(h: { publishedAt?: string; updatedAt?: string }): string {
	const parts: string[] = [];
	if (h.publishedAt) parts.push(h.publishedAt);
	if (h.updatedAt && h.updatedAt !== h.publishedAt) parts.push(`updated ${h.updatedAt}`);
	return parts.length ? ` (${parts.join(", ")})` : "";
}

function formatSearchResult(res: {
	query: string;
	providers: string[];
	hits: Array<{ title: string; url: string; snippet: string; publishedAt?: string; updatedAt?: string; sources: string[] }>;
	errors: string[];
	excludeDomains?: string[];
}): string {
	const lines: string[] = [`## Search (${res.providers.join("+")}): ${res.query}`];
	if (res.excludeDomains?.length) lines.push(`_Excluded: ${res.excludeDomains.join(", ")}_`);
	if (res.errors.length > 0) lines.push(`_Partial fallback: ${res.errors.join(" | ")}_`);
	lines.push("");
	if (!res.hits.length) {
		lines.push("(no results)");
		return lines.join("\n");
	}
	res.hits.forEach((h, idx) => {
		const title = String(h.title || h.url || "").replace(/\s+/g, " ").trim();
		const tag = Array.isArray(h.sources) && h.sources.length ? `[${h.sources.join("+")}] ` : "";
		const snip = String(h.snippet || "").replace(/\s+/g, " ").trim().slice(0, 600);
		lines.push(`${idx + 1}. ${tag}**${title}**${formatDateTag(h)}`);
		lines.push(`   URL: ${h.url}`);
		if (snip) lines.push(`   ${snip}`);
		lines.push("");
	});
	return lines.join("\n").trim();
}

export default function freeWebExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_search",
		label: "Web Search (free-web)",
		description:
			"Multi-source concurrent web search (free-web). Searches several keyless engines in parallel and ranks multi-source consensus first; inline site:example.com restricts and -site:example.com excludes domains (site:github.com, site:arxiv.org, site:news.ycombinator.com, site:v2ex.com, site:wikipedia.org auto-route to vertical sources). CLI flags, error codes and quoted phrases can be searched literally.",
		promptSnippet:
			"Use web_search for live web lookup, docs, news, and forums. Supports inline site: / -site: and queries[] with 2-3 varied angles.",
		promptGuidelines: [
			"Use web_search for routine live web searches (fast, multi-source, zero model quota). Omit provider to use the default pool.",
			"Use inline site: to target a site (site:github.com/owner/repo, site:arxiv.org, site:v2ex.com …) and -site: (or domainFilter entries like '-csdn.net') to exclude noisy domains.",
			"For time-sensitive questions (latest/today/still working?), set recencyFilter and check the dates shown next to each result.",
			"Follow up with fetch_content when you need the full text of a result URL.",
		],
		parameters: {
			type: "object",
			properties: {
				query: {
					type: "string",
					maxLength: 500,
					description: "Single search query (supports inline site: and -site: directives).",
				},
				queries: {
					type: "array",
					items: { type: "string", maxLength: 500 },
					maxItems: MAX_QUERIES,
					description: "Up to 4 queries executed in parallel.",
				},
				numResults: {
					type: "integer",
					minimum: 1,
					maximum: 20,
					description: "Max merged results per query (default 8-10).",
				},
				provider: {
					type: "string",
					description: "Optional. Leave unset (auto). Advanced: free, dual, or a comma list of search sources.",
				},
				domainFilter: {
					type: "array",
					items: { type: "string", maxLength: 253 },
					maxItems: 8,
					description: "Restrict to domains (e.g. ['nodejs.org']); prefix with '-' to exclude (e.g. ['-csdn.net']).",
				},
				recencyFilter: {
					type: "string",
					enum: ["day", "week", "month", "year"],
					description: "Optional recency window: day, week, month, or year.",
				},
				includeContent: {
					type: "boolean",
					description: "If true, also fetch clean content for up to 3 top unique URLs.",
				},
			},
		} as any,
		async execute(_id, params: any, signal, onUpdate) {
			const { core } = await loadFreeWeb();
			const queries = uniqueStrings(params?.query, params?.queries).slice(0, MAX_QUERIES);
			if (queries.length === 0) {
				throw new Error("No query provided. Pass `query` or `queries`.");
			}
			const provider = typeof params?.provider === "string" && params.provider.trim() ? params.provider.trim() : "auto";
			const filters = uniqueStrings(params?.domainFilter);
			const domains = filters.filter((d) => !d.startsWith("-"));
			const excludeDomains = filters.filter((d) => d.startsWith("-")).map((d) => d.replace(/^-+/, ""));
			const recency = typeof params?.recencyFilter === "string" ? params.recencyFilter.toLowerCase() : undefined;
			const num = typeof params?.numResults === "number" ? params.numResults : undefined;

			onUpdate?.({
				content: [{ type: "text", text: `Searching ${queries.length} quer${queries.length === 1 ? "y" : "ies"} via free-web...` }],
			});

			const settled = await Promise.allSettled(
				queries.map((q) =>
					core.search(q, {
						provider,
						num,
						domains: domains.length ? domains : undefined,
						excludeDomains: excludeDomains.length ? excludeDomains : undefined,
						recency,
						signal,
					}),
				),
			);

			const sections: string[] = [];
			const successes: any[] = [];
			const failures: string[] = [];

			settled.forEach((s, idx) => {
				if (s.status === "fulfilled") {
					successes.push(s.value);
					sections.push(formatSearchResult(s.value));
				} else {
					const msg = s.reason instanceof Error ? s.reason.message : String(s.reason);
					failures.push(`"${queries[idx]}": ${msg}`);
					sections.push(`## Search failed: ${queries[idx]}\nError: ${msg}`);
				}
			});

			if (successes.length === 0) {
				throw new Error(`web_search failed: ${failures.join(" | ")}`);
			}

			if (params?.includeContent === true) {
				const topUrls = [
					...new Set(successes.flatMap((r) => (r.hits || []).map((h: any) => h.url)).filter(Boolean)),
				].slice(0, 3) as string[];
				if (topUrls.length > 0) {
					const pages = await Promise.allSettled(topUrls.map((u) => core.fetchPage(u, { maxChars: 4000, signal })));
					for (const p of pages) {
						if (p.status === "fulfilled") {
							const more = p.value.hasMore ? `\n\n[more: fetch_content url=${p.value.finalUrl} offset=${p.value.nextOffset}]` : "";
							sections.push(`---\n### Fetched: ${p.value.title}\nURL: ${p.value.finalUrl} (via ${p.value.source})\n\n${p.value.content}${more}`);
						}
					}
				}
			}

			return {
				content: [{ type: "text", text: clampText(sections.join("\n\n"), MAX_SEARCH_OUTPUT_CHARS) }],
				details: {
					queries: successes.map((r) => ({ query: r.query, providers: r.providers, hitCount: r.hits.length, errors: r.errors })),
				},
			};
		},
	});

	pi.registerTool({
		name: "fetch_content",
		label: "Fetch Content (free-web)",
		description:
			"Fetch public HTTP(S) URL(s) and return clean Markdown. Routing is automatic: X/Twitter posts and GitHub issue/PR/release/file URLs get structured output (state, latest comments/commits), other pages fall back across several readers. Long pages are paginated: the footer reports total length and the next `offset`; re-reading the same URL within 10 minutes is served from a local cache.",
		promptSnippet:
			"Use fetch_content to read web pages, X posts, and GitHub issues/PRs/releases/files cleanly. Page long docs with `offset`; pass `objective` to extract only relevant passages.",
		promptGuidelines: [
			"Use fetch_content to read public HTTP(S) pages; leave provider unset — routing (X posts, GitHub issues/PRs/releases/files, JS-heavy pages) is automatic.",
			"When the footer says more text remains, call fetch_content again with the same url and the given offset (served from cache, no refetch).",
			"Pass `objective` on long docs to get only relevant passages; the output says when the objective could not be applied.",
			"For a specific line range of a GitHub file, fetch the blob URL with an anchor like #L10-L40.",
		],
		parameters: {
			type: "object",
			properties: {
				url: {
					type: "string",
					maxLength: 2048,
					description: "Single HTTP(S) URL to fetch.",
				},
				urls: {
					type: "array",
					items: { type: "string", maxLength: 2048 },
					maxItems: MAX_URLS,
					description: "Up to 5 URLs fetched in parallel (offset not supported in multi-URL mode).",
				},
				offset: {
					type: "integer",
					minimum: 0,
					description: "Character offset to continue reading a long page (use the value from the previous footer). Single url only.",
				},
				objective: {
					type: "string",
					maxLength: 400,
					description: "Optional extraction goal; returns only relevant passages when supported.",
				},
				maxChars: {
					type: "integer",
					minimum: 500,
					maximum: 40000,
					description: `Window size in characters (default ${DEFAULT_FETCH_CHARS}).`,
				},
				mode: {
					type: "string",
					enum: ["readable", "raw"],
					description: "readable (default, clean Markdown) or raw (local raw text).",
				},
				provider: {
					type: "string",
					enum: ["auto", "local", "keenable", "parallel", "jina", "tavily", "deepseek"],
					description: "Leave unset (auto). Override only to troubleshoot a failing page (deepseek is paid and needs a key).",
				},
			},
		} as any,
		async execute(_id, params: any, signal, onUpdate) {
			const { core, content } = await loadFreeWeb();
			const urls = uniqueStrings(params?.url, params?.urls).slice(0, MAX_URLS);
			if (urls.length === 0) {
				throw new Error("No URL provided. Pass `url` or `urls`.");
			}
			const offset = Math.max(0, Math.floor(Number(params?.offset) || 0));
			if (offset > 0 && urls.length > 1) {
				throw new Error("`offset` works with a single `url`; page one URL at a time.");
			}
			const maxChars = Math.max(500, Math.min(40000, Number(params?.maxChars ?? DEFAULT_FETCH_CHARS) || DEFAULT_FETCH_CHARS));
			const perPageCap = urls.length > 1 ? Math.max(500, Math.min(maxChars, Math.floor(MULTI_URL_BUDGET / urls.length))) : maxChars;
			const raw = params?.mode === "raw";
			const provider = typeof params?.provider === "string" && params.provider.trim() ? params.provider.trim() : "auto";
			const objective = typeof params?.objective === "string" && params.objective.trim() ? params.objective.trim() : undefined;

			onUpdate?.({
				content: [{ type: "text", text: `Fetching ${urls.length} URL(s) via free-web...` }],
			});

			const settled = await Promise.allSettled(
				urls.map((u) => core.fetchPage(u, { provider, maxChars: perPageCap, offset, objective, raw, signal })),
			);

			const blocks: string[] = [];
			let okCount = 0;
			const errors: string[] = [];
			const pageMeta: any[] = [];

			settled.forEach((s, idx) => {
				if (s.status === "fulfilled") {
					okCount++;
					const r = s.value;
					pageMeta.push({
						url: urls[idx],
						finalUrl: r.finalUrl,
						source: r.source,
						totalChars: r.totalChars,
						offset: r.offset,
						shownChars: r.shownChars,
						nextOffset: r.nextOffset,
						hasMore: r.hasMore,
						cached: r.cached,
						upstreamTruncated: r.upstreamTruncated,
					});
					const head = [`# ${r.title}`, `URL: ${r.finalUrl}`, `Source: ${r.source}${r.cached ? " (cached)" : ""}`];
					if (r.fallbacks?.length) head.push(`Fallbacks: ${r.fallbacks.join(" | ")}`);
					if (r.lineRange) head.push(`Lines: ${r.lineRange.from}–${r.lineRange.to} of ${r.lineRange.totalLines}`);
					if (r.objectiveNote) head.push(`Note: ${r.objectiveNote}`);
					let body = String(r.content || "").replace(/\s+$/, "");
					if (!body && r.totalChars > 0 && r.offset >= r.totalChars) {
						body = `(offset ${r.offset} is past the end; the document has ${r.totalChars} chars)`;
					}
					const footer = content.formatPageFooter(r, { style: "tool" });
					blocks.push(`${head.join("\n")}\n\n${body}${footer ? `\n\n${footer}` : ""}`);
				} else {
					const msg = s.reason instanceof Error ? s.reason.message : String(s.reason);
					errors.push(`${urls[idx]}: ${msg}`);
					pageMeta.push({ url: urls[idx], error: msg });
					blocks.push(`# Fetch failed\nURL: ${urls[idx]}\nError: ${msg}`);
				}
			});

			if (okCount === 0) {
				throw new Error(`fetch_content failed: ${errors.join(" | ")}`);
			}

			return {
				content: [{ type: "text", text: blocks.join("\n\n---\n\n") }],
				details: { pages: pageMeta },
			};
		},
	});
}

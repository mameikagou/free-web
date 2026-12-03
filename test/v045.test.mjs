// v0.4.5 regressions: Round 1 joint review fixes (#1–#10, N1–N15, cheap P3).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "oms-v045-"));
process.env.OMS_CACHE_DIR = TMP;
process.env.OMS_NO_UPDATE_CHECK = "1";
delete process.env.GITHUB_TOKEN;
delete process.env.GH_TOKEN;

const core = await import("../packages/core/src/index.mjs");
const { createStore } = await import("../packages/core/src/cache.mjs");
const html = await import("../packages/core/src/html.mjs");
const merge = await import("../packages/core/src/merge.mjs");
const health = await import("../packages/core/src/health.mjs");
const stateFile = await import("../packages/core/src/state-file.mjs");
const http = await import("../packages/core/src/http.mjs");
const query = await import("../packages/core/src/query.mjs");
const objective = await import("../packages/core/src/objective.mjs");
const config = await import("../packages/core/src/config.mjs");
const agentTools = await import("../packages/core/src/agent-tools.mjs");
const { parseFxTwitterResponse } = await import("../packages/core/src/providers/fxtwitter.mjs");
const { fetchParallel } = await import("../packages/core/src/providers/parallel.mjs");
const { parseGithubUrl, fetchGithub, _setGithubEtagStore } = await import("../packages/core/src/providers/github-fetch.mjs");
const { buildArxivQuery } = await import("../packages/core/src/providers/arxiv.mjs");
const { searchSearxng } = await import("../packages/core/src/providers/searxng.mjs");
const { filterAnysearchByDomains } = await import("../packages/core/src/providers/anysearch.mjs");
const { filterExaByDomains } = await import("../packages/core/src/providers/exa.mjs");
const { parseWikipediaResponse } = await import("../packages/core/src/providers/wikipedia.mjs");
const { parseHnResponse } = await import("../packages/core/src/providers/hn.mjs");
const uc = await import("../packages/cli/src/update-check.mjs");
const { createMcpServer, resolveToolFilter } = await import("../packages/mcp/src/server.mjs");

const BASE_CONFIG = Object.freeze({ keys: {}, github: { useGhCli: false }, clientName: "oms-test", rank: {} });
const freshStore = () => createStore({ dir: fs.mkdtempSync(path.join(TMP, "store-")) });
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

function installFetch(routes) {
	const calls = [];
	const original = globalThis.fetch;
	globalThis.fetch = async (input, init = {}) => {
		const url = typeof input === "string" ? input : input.url;
		calls.push({ url, init });
		for (const [matcher, handler] of routes) {
			if (typeof matcher === "string" ? url === matcher : matcher.test(url)) return handler(url, init);
		}
		return new Response("not found", { status: 404 });
	};
	return {
		calls,
		restore: () => {
			globalThis.fetch = original;
		},
	};
}
const json = (data, status = 200, headers = {}) =>
	new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
const md = (body) => html.htmlToMarkdown(`<html><body><article>${body}</article></body></html>`, "https://a.test/").content;

// ---------- #1 / #2 html: code blocks and entities ----------

test("#1 code blocks keep $$ $& $' literally", () => {
	const out = md(`<p>intro text long enough to be content here.</p><pre><code>echo $$ and "$&amp;" and $' \`x\`</code></pre><p>after</p>`);
	assert.match(out, /echo \$\$ and "\$&" and \$' `x`/);
	assert.match(out, /after/);
	assert.doesNotMatch(out, /CODEBLOCK|\uE000|\uE001/);
});

test("#2 entities decode exactly once: inline code, headings, links, literal escapes", () => {
	const out = md(
		[
			"<h2>Option&lt;T&gt; API</h2>",
			"<p>Use <code>Vec&lt;T&gt;</code> and <code>a &lt; b &amp;&amp; c &gt; d</code>.</p>",
			"<p>Escaped: <code>&amp;lt;div&amp;gt;</code> text &amp;lt;b&amp;gt;</p>",
			'<p><a href="/s?a=1&amp;lt=2">List&lt;String&gt;</a></p>',
			"<p>Body that literally says @@CODEBLOCK_0@@ stays.</p><pre>x = 1</pre>",
		].join(""),
	);
	assert.match(out, /## Option<T> API/);
	assert.match(out, /`Vec<T>`/);
	assert.match(out, /`a < b && c > d`/);
	assert.match(out, /`&lt;div&gt;` text &lt;b&gt;/, "double-escaped text is decoded once, not twice");
	assert.match(out, /\[List<String>\]\(https:\/\/a\.test\/s\?a=1&lt=2\)/);
	assert.match(out, /literally says @@CODEBLOCK_0@@ stays/);
});

test("#6a card links: text inside <a><div>…</div></a> counts as content", () => {
	const card = (i) =>
		`<a href="/story/${i}"><div class="card"><h3>Headline number ${i}</h3><p>A summary paragraph for story ${i} with enough words to be real prose on a hub page.</p></div></a>`;
	const page = `<html><body><nav>${Array.from({ length: 12 }, (_, i) => `<a href="/n${i}">Nav ${i}</a>`).join(" ")}</nav>
<div id="feed">${Array.from({ length: 8 }, (_, i) => card(i)).join("")}</div>
<div id="promo"><p>Explore more videos</p><a href="/v">Watch</a></div></body></html>`;
	const out = html.htmlToMarkdown(page, "https://a.test/").content;
	assert.match(out, /Headline number 7/);
	assert.match(out, /summary paragraph for story 0/);
});

// ---------- #3 single-source single-domain search still merges ----------

test("#3 single provider + single domain goes through mergeMultiHits (mirror dedup, empty dates dropped)", async () => {
	const f = installFetch([
		[
			/api\.keenable\.ai/,
			() =>
				json({
					results: [
						{ url: "https://gate.com/news/detail/1", title: "Gate news one", snippet: "en", published_at: "", acquired_at: "" },
						{ url: "https://gate.com/zh/news/detail/1", title: "Gate news one zh", snippet: "zh" },
						{ url: "https://gate.com/news/detail/2", title: "Gate news two", snippet: "two" },
					],
				}),
		],
	]);
	try {
		const res = await core.search("site:gate.com listing", { config: BASE_CONFIG, provider: "keenable", num: 5 });
		assert.deepEqual(
			res.hits.map((h) => h.url),
			["https://gate.com/news/detail/1", "https://gate.com/news/detail/2"],
		);
		assert.ok(!Object.hasOwn(res.hits[0], "updatedAt") && !Object.hasOwn(res.hits[0], "crawledAt"), "empty dates dropped");
	} finally {
		f.restore();
	}
});

// ---------- #4 shared atomic state files; health re-reads ----------

test("#4 state-file: atomic write 0600, fresh read-merge-write, no tmp leftovers", () => {
	const dir = fs.mkdtempSync(path.join(TMP, "state-"));
	const file = path.join(dir, "sub", "s.json");
	assert.equal(stateFile.writeJsonFileAtomic(file, { a: 1 }), true);
	assert.equal(fs.statSync(file).mode & 0o777, 0o600);
	assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
	// another process writes in between: updateJsonFile must merge into the fresh copy
	fs.writeFileSync(file, JSON.stringify({ a: 1, b: 2 }));
	const { ok, state } = stateFile.updateJsonFile(file, (cur) => ({ ...cur, c: 3 }));
	assert.equal(ok, true);
	assert.deepEqual(state, { a: 1, b: 2, c: 3 });
	assert.deepEqual(stateFile.readJsonFile(file), { a: 1, b: 2, c: 3 });
	assert.deepEqual(fs.readdirSync(path.dirname(file)), ["s.json"]);
	assert.deepEqual(stateFile.readJsonFile(path.join(dir, "missing.json")), {});
});

test("#4 health state is re-read from disk (another process's record is visible, and kept)", () => {
	const file = path.join(TMP, "provider-health.json");
	fs.rmSync(file, { force: true });
	assert.equal(health.providerCooldown("exa"), null);
	const until = Date.now() + 60_000;
	fs.writeFileSync(file, JSON.stringify({ exa: { until, reason: "HTTP 5xx", strikes: 2 } }));
	assert.equal(health.providerCooldown("exa")?.until, until);
	health.recordProviderSuccess("keenable");
	assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).exa?.until, until, "other provider's record survives our write");
	fs.rmSync(file, { force: true });
});

// ---------- #5 maxPerHost survives ranking ----------

test("#5 per-host cap applies after ranking (fresh same-host overflow does not crowd out other hosts)", () => {
	const fresh = daysAgo(1);
	const src = {
		provider: "p",
		hits: [
			{ url: "https://a.com/1", title: "A one", publishedAt: fresh },
			{ url: "https://a.com/2", title: "A two", publishedAt: fresh },
			{ url: "https://a.com/3", title: "A three", publishedAt: fresh },
			{ url: "https://a.com/4", title: "A four", publishedAt: fresh },
			{ url: "https://b.com/1", title: "B one", publishedAt: fresh },
			{ url: "https://c.com/1", title: "C one", publishedAt: fresh },
		],
	};
	const out = merge.mergeMultiHits([src], 4, { maxPerHost: 2, rank: { recency: "week" } });
	const hosts = out.map((h) => new URL(h.url).host);
	assert.deepEqual(hosts.slice(0, 4), ["a.com", "a.com", "b.com", "c.com"]);
});

test("rankHits returns the same array when nothing moves", () => {
	const hits = [{ url: "https://a.com/x" }, { url: "https://b.com/y" }];
	assert.strictEqual(merge.rankHits(hits, {}), hits);
});

// ---------- #7 abort / timer / date safety ----------

test("#7c parallel MCP: an aborted call does not try the second endpoint", async () => {
	const controller = new AbortController();
	const f = installFetch([
		[
			/parallel\.ai\/mcp/,
			() => {
				controller.abort(new Error("caller gave up"));
				throw Object.assign(new Error("aborted"), { name: "AbortError" });
			},
		],
	]);
	try {
		await assert.rejects(fetchParallel("https://example.com/x", { config: BASE_CONFIG, signal: controller.signal }));
		assert.equal(f.calls.filter((c) => /parallel\.ai/.test(c.url)).length, 1);
	} finally {
		f.restore();
	}
});

test("#7d / N10 fxtwitter and date helpers never throw on bad timestamps", () => {
	const tweet = (ts) => ({ tweet: { id: "1", text: "hello", author: { screen_name: "a" }, created_timestamp: ts } });
	assert.doesNotThrow(() => parseFxTwitterResponse(tweet("not-a-number"), "https://x.com/a/status/1"));
	assert.doesNotThrow(() => parseFxTwitterResponse(tweet(1e300), "https://x.com/a/status/1"));
	const ok = parseFxTwitterResponse(tweet(1764547200), "https://x.com/a/status/1");
	assert.match(ok.publishedAt || "", /^2025-12-01/);
	assert.equal(http.safeIsoFromTimestamp("abc"), "");
	assert.equal(http.safeIsoFromTimestamp(1e300), "");
	assert.equal(http.normalizeDateTag("2026-13-45"), "");
	assert.equal(http.normalizeDateTag("2026-02-31"), "");
	assert.equal(http.normalizeDateTag("2026-02-28T10:00:00Z"), "2026-02-28");
});

// ---------- #8 base host ----------

test("#8 getBaseHost: ccSLDs fold to the registrable domain, multi-tenant hosts stay separate", () => {
	assert.equal(merge.getBaseHost("https://news.bbc.co.uk/x"), "bbc.co.uk");
	assert.equal(merge.getBaseHost("https://www.tsinghua.edu.cn/a"), "tsinghua.edu.cn");
	assert.equal(merge.getBaseHost("https://foo.com.hk/a"), "foo.com.hk");
	assert.equal(merge.getBaseHost("https://alice.github.io/p"), "alice.github.io");
	assert.notEqual(merge.getBaseHost("https://a.substack.com/"), merge.getBaseHost("https://b.substack.com/"));
	assert.equal(merge.getBaseHost("https://docs.example.com/"), "example.com");
});

// ---------- #9 / N14 MCP ----------

function mcp(options = {}) {
	const sent = [];
	const server = createMcpServer({ version: "0.4.5", send: (m) => sent.push(m), ...options });
	return { server, sent, call: async (msg) => { await server.handleLine(JSON.stringify(msg)); return sent.at(-1); } };
}

test("#9 MCP instructions come from the tools' promptGuidelines (noCache, -site:, free-key hint)", async () => {
	const { call } = mcp();
	const res = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
	const text = res.result.instructions;
	assert.match(text, /noCache: true/);
	assert.match(text, /-site:/);
	assert.match(text, /providers/);
	const fetchOnly = mcp({ enabledTools: ["fetch_content"] });
	const r2 = await fetchOnly.call({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
	assert.doesNotMatch(r2.result.instructions, /recencyFilter/);
});

test("N14 MCP: null id, array arguments, duplicate in-flight id, no progress after cancel, --tools ,", async () => {
	let release;
	const gate = new Promise((r) => (release = r));
	const progressSeen = [];
	const tools = [
		{
			name: "web_search",
			title: "t",
			description: "d",
			inputSchema: { type: "object" },
			run: async (_args, { signal, onProgress }) => {
				onProgress?.("start");
				await gate;
				onProgress?.("late");
				signal.throwIfAborted();
				return { text: "ok" };
			},
		},
	];
	const { server, sent, call } = mcp({ tools });
	const nullId = await call({ jsonrpc: "2.0", id: null, method: "tools/list" });
	assert.equal(nullId.error.code, -32600);
	assert.equal(nullId.id, null);
	const arr = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "web_search", arguments: ["q"] } });
	assert.equal(arr.error.code, -32602);

	server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "web_search", arguments: {}, _meta: { progressToken: "p" } } }));
	await new Promise((r) => setTimeout(r, 10));
	const dup = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "web_search", arguments: {} } });
	assert.equal(dup.error.code, -32600);
	await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } }));
	const before = sent.length;
	release();
	await server.idle();
	for (const m of sent) if (m.method === "notifications/progress") progressSeen.push(m.params.message);
	assert.deepEqual(progressSeen, ["start"], "no progress after cancel");
	assert.equal(sent.length, before, "cancelled request gets no response");

	assert.throws(() => resolveToolFilter(","), /at least one tool/);
	assert.throws(() => resolveToolFilter(""), /at least one tool/);
	assert.equal(resolveToolFilter("all"), null);
	assert.deepEqual(resolveToolFilter("fetch"), ["fetch_content"]);
});

// ---------- #10 breaker: cuts ----------

test("#10 breaker: 3 soft-timeout cuts within the window trip a cooldown; success clears", () => {
	const file = path.join(TMP, "provider-health.json");
	fs.rmSync(file, { force: true });
	const t0 = Date.now();
	health.recordProviderCut("anysearch", t0);
	health.recordProviderCut("anysearch", t0 + 1000);
	assert.equal(health.providerCooldown("anysearch", t0 + 1500), null);
	health.recordProviderCut("anysearch", t0 + 2000);
	const cd = health.providerCooldown("anysearch", t0 + 2500);
	assert.ok(cd && cd.until > t0 + 2500);
	assert.match(health.describeCooldown("anysearch", cd, t0 + 2500), /no response/);
	health.recordProviderSuccess("anysearch");
	assert.equal(health.providerCooldown("anysearch", t0 + 3000), null);
	fs.rmSync(file, { force: true });
});

test("#10 soft quorum aborts carry an abortKind", async () => {
	const kinds = [];
	const runner = (name, signal) =>
		new Promise((resolve, reject) => {
			if (name === "fast") return resolve({ provider: name, hits: [{ url: "https://a.com", title: "a" }] });
			signal.addEventListener("abort", () => {
				kinds.push(signal.reason?.abortKind);
				reject(signal.reason);
			});
		});
	await merge.runProvidersWithSoftQuorum(["fast", "stall"], runner, { softTotalMs: 30, graceMs: 10, soloTotalMs: 40, hardTimeoutMs: 1000 });
	assert.deepEqual(kinds, ["soft-timeout"]);
});

// ---------- N1 GitHub traversal, N15 PR commits ----------

test("N1 GitHub blob URLs cannot escape owner/repo", () => {
	assert.equal(parseGithubUrl("https://github.com/nodejs/node/blob/main/..%2F..%2F..%2Fexpressjs%2Fexpress%2Fmaster%2FReadme.md"), null);
	assert.equal(parseGithubUrl("https://raw.githubusercontent.com/nodejs/node/main/%2E%2E/x"), null);
	assert.equal(parseGithubUrl("https://github.com/nodejs/node/blob/main/a%5Cb.js"), null);
	assert.equal(parseGithubUrl("https://github.com/../node/issues/1"), null);
	const ok = parseGithubUrl("https://github.com/nodejs/node/blob/feature/x/lib/a%20b.js");
	assert.equal(ok?.kind, "blob");
});

test("N15 PR with a short last commits page also fetches the previous page", async () => {
	_setGithubEtagStore(freshStore());
	const commit = (i) => ({ sha: `${i}`.padStart(40, "0"), commit: { message: `commit number ${i}`, author: { name: "a", date: "2026-11-01T00:00:00Z" } }, author: { login: "a" } });
	const f = installFetch([
		[/\/pulls\/7\/commits\?per_page=100&page=2$/, () => json([commit(101), commit(102)])],
		[/\/pulls\/7\/commits\?per_page=100&page=1$/, () => json(Array.from({ length: 100 }, (_, i) => commit(i + 1)))],
		[/\/pulls\/7\/reviews/, () => json([])],
		[/\/issues\/7\/comments/, () => json([])],
		[
			/\/repos\/o\/r\/pulls\/7$/,
			() =>
				json({
					number: 7, title: "T", state: "open", commits: 102, comments: 0, user: { login: "u" }, base: { ref: "main", repo: { private: false } },
					head: { ref: "f" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z", html_url: "https://github.com/o/r/pull/7", body: "b",
				}),
		],
	]);
	try {
		const res = await fetchGithub("https://github.com/o/r/pull/7", { config: BASE_CONFIG });
		assert.ok(f.calls.some((c) => /page=1$/.test(c.url)));
		assert.match(res.content, /commit number 102/);
		assert.match(res.content, /commit number 99/, "previous page fills the recent history");
	} finally {
		f.restore();
		_setGithubEtagStore(null);
	}
});

// ---------- N2 / N11 update ----------

test("N2 detectInstall: only an oh-my-search checkout is pulled; N11 npm spec, win32 shell, no spawn when unwritable", () => {
	const host = fs.mkdtempSync(path.join(TMP, "host-"));
	fs.mkdirSync(path.join(host, ".git"));
	fs.writeFileSync(path.join(host, "package.json"), JSON.stringify({ name: "some-app" }));
	const vendored = path.join(host, "vendor", "oms", "packages", "cli");
	fs.mkdirSync(vendored, { recursive: true });
	assert.equal(uc.detectInstall(vendored).kind, "npm", "a host project's git repo is never pulled");

	const nm = path.join(host, "node_modules", "@oh-my-search", "cli");
	fs.mkdirSync(nm, { recursive: true });
	fs.writeFileSync(path.join(nm, "package.json"), JSON.stringify({ name: "@oh-my-search/cli" }));
	const inst = uc.detectInstall(nm);
	assert.deepEqual(inst, { kind: "npm", spec: uc.STANDALONE_NPM_SPEC });
	assert.equal(uc.updateCommandFor(inst, "win32").shell, true);
	assert.equal(uc.updateCommandFor(inst, "linux").shell, false);

	const prev = process.env.OMS_CACHE_DIR;
	const blocker = path.join(TMP, "not-a-dir");
	fs.writeFileSync(blocker, "x");
	process.env.OMS_CACHE_DIR = path.join(blocker, "cache");
	try {
		assert.equal(uc.maybeScheduleUpdateCheck("/nonexistent.mjs", { env: {} }), false);
	} finally {
		process.env.OMS_CACHE_DIR = prev;
	}
});

// ---------- N3 / N4 objective ----------

test("N3 heading regex is linear (no ReDoS) and keeps C#", () => {
	const t0 = Date.now();
	objective.splitMarkdownBlocks(`#${" ".repeat(20000)}x`);
	objective.splitMarkdownBlocks(`## a${" ".repeat(20000)}#${" ".repeat(20000)}b`);
	assert.ok(Date.now() - t0 < 200, `took ${Date.now() - t0}ms`);
	assert.deepEqual(objective.splitMarkdownBlocks("## Title ##\ntext\n## C#\nmore").map((b) => b.path), [["Title"], ["C#"]]);
});

test("N4 tokenizer splits Latin and CJK runs", () => {
	const toks = objective.tokenize("使用Python编写脚本");
	assert.ok(toks.includes("python"));
	assert.ok(toks.includes("编写"));
	assert.ok(!toks.some((t) => /python./.test(t)));
	assert.ok(objective.tokenize("ラーメン").includes("ラー"));
});

// ---------- N5 arXiv ----------

test("N5 arXiv query is an AND of terms; arXiv syntax passes through", () => {
	assert.equal(buildArxivQuery("mixture of experts routing"), "all:mixture AND all:experts AND all:routing");
	assert.equal(buildArxivQuery('"state space" model gpt-4'), 'all:"state space" AND all:model AND all:"gpt-4"');
	assert.equal(buildArxivQuery("ti:transformer AND au:vaswani"), "ti:transformer AND au:vaswani");
	assert.equal(buildArxivQuery("the of"), "all:the of");
});

// ---------- N6 / N8 query parsing ----------

test("N6 site: stops at punctuation; N8 IDN domains match punycode results", () => {
	const p = query.parseSearchQuery("最新动态（site:example.com，测试）");
	assert.deepEqual(p.domains, ["example.com"]);
	const q = query.parseSearchQuery("site:例え.jp ラーメン");
	assert.deepEqual(q.domains, ["xn--r8jz45g.jp"]);
	// CJK full stop '。' must terminate the host (domainToASCII would otherwise turn it into a DNS dot label).
	const jpStop = query.parseSearchQuery("site:例え.jp。検索");
	assert.deepEqual(jpStop.domains, ["xn--r8jz45g.jp"]);
	// Comma-separated -site: directives are both parsed, and single-label invalid hosts stay in query text.
	const twoExcl = query.parseSearchQuery("-site:csdn.net，-site:jianshu.com");
	assert.deepEqual(twoExcl.excludeDomains, ["csdn.net", "jianshu.com"]);
	assert.equal(query.buildKeywordQuery(twoExcl), "");
	const bad = query.parseSearchQuery("site:invalid!!! test");
	assert.equal(bad.domains, undefined);
	assert.equal(bad.cleanQuery, "site:invalid!!! test");
	assert.equal(query.parseSearchQuery("（site:arxiv.org）transformer").cleanQuery, "transformer");
	const hits = [{ url: "https://xn--r8jz45g.jp/a" }, { url: "https://b.com/" }];
	assert.equal(filterAnysearchByDomains(hits, ["例え.jp"]).length, 1);
	assert.equal(filterExaByDomains(hits, q.domains).length, 1);
	assert.equal(query.buildKeywordQuery(query.parseSearchQuery("-site:csdn.net")), "");
});

// ---------- N7 SearXNG ----------

test("N7 SearXNG keeps a sub-path endpoint and moves URL credentials into a header", async () => {
	const f = installFetch([[/searx\.test/, () => json({ results: [] })]]);
	try {
		const cfg = { ...BASE_CONFIG, searxng: { endpoint: "https://user:p%40ss@searx.test/searx" } };
		await searchSearxng("hello", { config: cfg, num: 3 });
		const call = f.calls[0];
		assert.match(call.url, /^https:\/\/searx\.test\/searx\/search\?/);
		assert.doesNotMatch(call.url, /user|p%40ss/);
		assert.equal(call.init.headers.authorization, `Basic ${Buffer.from("user:p@ss").toString("base64")}`);
		// Raw '%' in password must not crash with URIError.
		const cfgPct = { ...BASE_CONFIG, searxng: { endpoint: "https://user:100%pass@searx.test/searx" } };
		await searchSearxng("hello", { config: cfgPct, num: 3 });
		assert.equal(f.calls[1].init.headers.authorization, `Basic ${Buffer.from("user:100%pass").toString("base64")}`);
	} finally {
		f.restore();
	}
});

// ---------- N9 charset ----------

test("N9 JSON bodies are never re-decoded by an embedded <meta charset>", () => {
	const body = Buffer.from(JSON.stringify({ html: '<meta charset="gbk">', text: "中文" }), "utf8");
	assert.match(http.decodeResponseBuffer(body, "application/json"), /中文/);
	const gbk = Buffer.from([0x3c, 0x6d, 0x65, 0x74, 0x61, 0x20, 0x63, 0x68, 0x61, 0x72, 0x73, 0x65, 0x74, 0x3d, 0x67, 0x62, 0x6b, 0x3e, 0xd6, 0xd0]);
	assert.match(http.decodeResponseBuffer(gbk, "text/html"), /中/);
});

// ---------- N12 fetch_content > 5 URLs ----------

test("N12 fetch_content with more than 5 URLs fetches 5 and lists the skipped ones", async () => {
	const urls = Array.from({ length: 7 }, (_, i) => `https://a.test/${i}`);
	const fetched = [];
	const fakeFetch = async (u) => {
		fetched.push(u);
		return { title: u, finalUrl: u, source: "local", content: `body ${u}`, totalChars: 10, offset: 0, shownChars: 10, hasMore: false };
	};
	const res = await agentTools.runFetchContent({ urls }, { deps: { fetchPage: fakeFetch } });
	assert.equal(fetched.length, 5);
	assert.match(res.text, /^Note: fetched 5 of 7 URLs \(max 5 per call\); skipped: https:\/\/a\.test\/5, https:\/\/a\.test\/6/);
	assert.deepEqual(res.details.skipped, urls.slice(5));
});

// ---------- N13 config warnings ----------

test("N13 malformed config JSON or wrong types warn once on stderr and fall back", () => {
	const dir = fs.mkdtempSync(path.join(TMP, "cfg-"));
	const file = path.join(dir, "config.json");
	const prev = process.env.OMS_CONFIG;
	const write = process.stderr.write;
	const lines = [];
	process.stderr.write = (s) => {
		lines.push(String(s));
		return true;
	};
	process.env.OMS_CONFIG = file;
	try {
		config._resetConfigWarnings();
		fs.writeFileSync(file, '{ "keenableApiKey": "k", }');
		config.loadConfig();
		config.loadConfig();
		assert.equal(lines.filter((l) => /invalid JSON/.test(l)).length, 1);
		fs.writeFileSync(file, JSON.stringify({ keenableApiKey: 123, rank: [] }));
		const cfg = config.loadConfig();
		assert.equal(cfg.keys.keenable, process.env.KEENABLE_API_KEY || "");
		assert.ok(lines.some((l) => /keenableApiKey.*expected a string/.test(l)));
		assert.ok(lines.some((l) => /rank.*expected an object/.test(l)));
		fs.writeFileSync(file, JSON.stringify({ rank: { demoteHosts: "csdn.net", preferHosts: 42 } }));
		config.loadConfig();
		assert.ok(lines.some((l) => /rank\.demoteHosts.*expected an array/.test(l)));
		assert.ok(lines.some((l) => /rank\.preferHosts.*expected an array/.test(l)));
		fs.rmSync(file);
		lines.length = 0;
		config.loadConfig();
		assert.equal(lines.length, 0, "missing file is silent");
	} finally {
		process.stderr.write = write;
		if (prev === undefined) delete process.env.OMS_CONFIG;
		else process.env.OMS_CONFIG = prev;
		config._resetConfigWarnings();
	}
});

// ---------- cheap P3 ----------

test("P3 Wikipedia slugs and HN entities", () => {
	const [hit] = parseWikipediaResponse({ query: { search: [{ title: "AC/DC: Who? 100%", snippet: "" }] } });
	assert.equal(hit.url, "https://en.wikipedia.org/wiki/AC/DC:_Who%3F_100%25");
	const hn = parseHnResponse({ hits: [{ objectID: "1", story_title: "t", comment_text: "bad &#99999999; ok &#x1F600;", created_at: "2026-11-01T00:00:00Z" }] });
	assert.match(hn[0].snippet, /bad \uFFFD ok 😀/);
});

#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Automatically enable Node's native env-proxy support (>= 22.16 / 24) when HTTP(S)_PROXY is set.
function maybeReexecWithEnvProxy() {
	const hasProxy = Boolean(
		process.env.HTTPS_PROXY ||
			process.env.HTTP_PROXY ||
			process.env.https_proxy ||
			process.env.http_proxy,
	);
	if (!hasProxy || process.env.NODE_USE_ENV_PROXY === "1" || process.env.FREE_WEB_PROXY_REEXEC === "1") {
		return;
	}
	const [major, minor] = process.versions.node.split(".").map(Number);
	if (major > 22 || (major === 22 && minor >= 16)) {
		const res = spawnSync(process.execPath, process.argv.slice(1), {
			stdio: "inherit",
			env: { ...process.env, NODE_USE_ENV_PROXY: "1", FREE_WEB_PROXY_REEXEC: "1" },
		});
		process.exit(res.status ?? 1);
	}
}

maybeReexecWithEnvProxy();

import { parseArgs, FETCH_SPEC, PROVIDERS_SPEC, SEARCH_SPEC } from "../src/cli-args.mjs";
import { getConfigPath, PROVIDER_CATALOG } from "../src/config.mjs";
import { formatPageFooter } from "../src/content.mjs";
import { clampText } from "../src/http.mjs";
import { fetchPage, getProviderStatuses, loadConfig, search } from "../src/index.mjs";
import { isUpdateCheckDisabled, maybeScheduleUpdateCheck, runUpdateCheck, updateNotice } from "../src/update-check.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_VERSION = JSON.parse(
	fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
).version;

const HELP_FOOTER = "More: free-web <command> --help · free-web help config";

function printMainHelp() {
	console.log(`free-web v${PKG_VERSION} — zero-dependency multi-source web search & clean page fetch

Commands:
  search <query...>   multi-source search, consensus first            (alias: s)
  fetch <url>         clean Markdown with honest pagination            (alias: f)
  providers           active sources, quotas and optional keys         (alias: status)
  help config         environment variables, config file, optional keys

Examples:
  free-web search "vite hmr broken" -site:csdn.net --recency month
  free-web search claude --dangerously-skip-permissions
  free-web fetch https://github.com/owner/repo/pull/123
  free-web fetch <url> --offset 12000    # continue a long page (the footer prints the next offset)

Leave --provider unset: auto already routes X posts, GitHub issue/PR/release/file URLs and JS-heavy pages.
${HELP_FOOTER}`);
}

function printSearchHelp() {
	console.log(`free-web search <query...> [options]

  -n, --num <1-20>         Max results (default 5–10 by pool size)
  --domain <d1,d2>         Only these domains (inline site:example.com also works)
  --exclude-domain <d,..>  Drop these domains (inline -site:example.com also works)
  --recency <window>       day | week | month | year
  --max-snippet <chars>    Snippet length (default 600)
  --json                   Machine-readable output
  --provider <spec>        auto (default) | free | dual | comma list, e.g. keenable,exa,hn,github
                           (see \`free-web providers\`; paid ones such as deepseek only when named or authorized)

Unknown -x/--xxx words are searched literally (e.g. --dangerously-skip-permissions); words after -- always are.

Examples:
  free-web search "rust async cancel" site:github.com
  free-web search 回滚 公告 --recency week -n 8
  free-web search "ERR_PNPM_PEER_DEP_ISSUES" -site:csdn.net --json`);
}

function printFetchHelp() {
	console.log(`free-web fetch <url> [options]

  --max-chars <n>          Window size, 500–40000 (default 12000)
  --offset <n>             Continue reading at char n (the footer prints the next offset)
  --objective <goal>       Only the passages relevant to the goal (output says when not applied)
  --no-cache               Re-fetch now (bypasses and refreshes the 10-minute local page cache)
  --raw                    Local fetch without HTML→Markdown cleanup
  --json                   Machine-readable output (content + totalChars/offset/nextOffset/hasMore)
  --provider <mode>        Troubleshooting only: auto (default) | local | keenable | parallel | jina | tavily | deepseek

auto routes X/Twitter posts and GitHub issue/PR/release/file URLs (#L10-L40 anchors) by itself.

Examples:
  free-web fetch https://github.com/owner/repo/blob/main/src/index.ts#L10-L60
  free-web fetch https://example.com/terms --objective "refund policy"
  free-web fetch https://example.com/long-post --offset 12000`);
}

function printProvidersHelp() {
	console.log(`free-web providers [--json]   (alias: status)

Lists every source with its status (on / on-demand / fallback / off), whether it is in the default
search pool, search/fetch capability, env var, free quota and signup page. Paid sources are marked.
Configure keys: free-web help config`);
}

function printConfigHelp() {
	const lines = [
		`free-web configuration (all optional; free-web works with no keys)`,
		``,
		`Config file: ${getConfigPath()}  (override path with FREE_WEB_CONFIG)`,
		`  JSON object of the config keys below, e.g. { "keenableApiKey": "..." }. Env vars win over the file.`,
		``,
		`Provider keys (env var / config key — quota — signup):`,
	];
	for (const p of PROVIDER_CATALOG) {
		if (!p.envVar && !p.configKey) continue;
		const keys = [p.envVar, p.configKey].filter(Boolean).join(" / ");
		lines.push(`  ${p.id.padEnd(9)} ${keys}`);
		lines.push(`            ${p.freeQuota}${p.signupUrl ? ` — ${p.signupUrl}` : ""}`);
	}
	lines.push(
		`  deepseek: a generic DEEPSEEK_API_KEY is only used with an explicit --provider deepseek (never by auto).`,
		`  github: GH_TOKEN also works.`,
		``,
		`Behavior:`,
		`  FREE_WEB_GITHUB_USE_GH_CLI=1   reuse \`gh auth token\` (config: githubUseGhCli). Default OFF: gh credentials are never read.`,
		`  FREE_WEB_NO_CACHE=1            disable the 10-minute page cache (reads and writes)`,
		`  FREE_WEB_CACHE_DIR=<dir>       cache/state location (default $XDG_CACHE_HOME/free-web)`,
		`  FREE_WEB_NO_UPDATE_CHECK=1     no daily "new version available" hint (read-only, never auto-updates)`,
		`  SEARXNG_TOKEN, SEARXNG_BASIC_USERNAME/PASSWORD   auth for a self-hosted SearXNG endpoint`,
		`  HTTPS_PROXY / HTTP_PROXY       honored automatically (Node ≥ 22.16)`,
		``,
		`Helping a user add a key: pick a source from \`free-web providers\`, open its signup page, then`,
		`export the env var in their shell profile or add the config key to the file above (chmod 600).`,
		`Paid sources (deepseek) bill per request — only enable them when the user asks.`,
	);
	console.log(lines.join("\n"));
}

const HELP_BY_TOPIC = {
	search: printSearchHelp,
	s: printSearchHelp,
	fetch: printFetchHelp,
	f: printFetchHelp,
	providers: printProvidersHelp,
	status: printProvidersHelp,
	config: printConfigHelp,
	env: printConfigHelp,
};

function exitWithUsageError(message) {
	console.error(`${message}\nRun "free-web --help" for usage.`);
	process.exit(2);
}

function formatDateTag(h) {
	const parts = [];
	if (h.publishedAt) parts.push(h.publishedAt);
	if (h.updatedAt && h.updatedAt !== h.publishedAt) parts.push(`updated ${h.updatedAt}`);
	return parts.length ? ` (${parts.join(", ")})` : "";
}

function formatSearchMarkdown(result, maxSnippet) {
	const providerLabel = result.providers.join("+");
	const lines = [`# Search (${providerLabel}): ${result.query}`, ""];
	if (result.excludeDomains?.length) {
		lines.splice(1, 0, `Excluded: ${result.excludeDomains.join(", ")}`);
	}
	if (!result.hits.length) {
		lines.push("(no results)");
		return lines.join("\n");
	}
	result.hits.forEach((h, idx) => {
		const title = String(h.title || h.url || "").replace(/\s+/g, " ").trim();
		const snip = String(h.snippet || "").replace(/\s+/g, " ").trim().slice(0, maxSnippet);
		const tag = Array.isArray(h.sources) && h.sources.length ? `[${h.sources.join("+")}] ` : "";
		lines.push(`${idx + 1}. ${tag}**${title}**${formatDateTag(h)}`);
		lines.push(`   URL: ${h.url}`);
		if (snip) lines.push(`   ${snip}`);
		lines.push("");
	});
	return clampText(lines.join("\n"), 14000);
}

function splitList(value) {
	return value
		? String(value).split(",").map((s) => s.trim()).filter(Boolean)
		: undefined;
}

async function cmdSearch(argv) {
	const parsed = parseArgs(argv, SEARCH_SPEC);
	if (parsed.error) exitWithUsageError(parsed.error);
	const { flags, pos } = parsed;
	if (parsed.help || pos.length === 0) {
		printSearchHelp();
		process.exit(parsed.help ? 0 : 2);
	}
	for (const n of parsed.notices) console.error(`[note] ${n}`);

	const query = pos.join(" ").trim();
	const num = flags["-n"] ?? flags["--num"];
	const maxSnippet = Math.max(100, Math.min(2000, Number(flags["--max-snippet"] ?? 600) || 600));
	const recency = flags["--recency"] ? String(flags["--recency"]).toLowerCase() : undefined;
	if (recency && !["day", "week", "month", "year"].includes(recency)) {
		exitWithUsageError(`Invalid --recency "${recency}" (use day, week, month, or year)`);
	}

	const result = await search(query, {
		provider: flags["--provider"] || "auto",
		num: num ? Number(num) : undefined,
		domains: splitList(flags["--domain"]),
		excludeDomains: splitList(flags["--exclude-domain"]),
		recency,
		maxSnippet,
	});

	if (result.errors.length && !flags["--json"]) {
		console.error(`[warn] partial fallback (${result.errors.join(" | ")})`);
	}
	if (flags["--json"]) {
		console.log(JSON.stringify(result, null, 2));
		return;
	}
	console.log(formatSearchMarkdown(result, maxSnippet));
}

async function cmdFetch(argv) {
	const parsed = parseArgs(argv, FETCH_SPEC);
	if (parsed.error) exitWithUsageError(parsed.error);
	const { flags, pos } = parsed;
	if (parsed.help || pos.length === 0) {
		printFetchHelp();
		process.exit(parsed.help ? 0 : 2);
	}
	if (pos.length > 1) exitWithUsageError(`fetch takes one URL (got ${pos.length}: ${pos.join(" ")})`);

	const url = pos[0];
	const maxChars = Math.max(500, Math.min(40000, Number(flags["--max-chars"] ?? 12000) || 12000));
	const res = await fetchPage(url, {
		provider: flags["--provider"] || "auto",
		maxChars,
		offset: flags["--offset"] ? Number(flags["--offset"]) : 0,
		objective: flags["--objective"],
		raw: Boolean(flags["--raw"]),
		noCache: Boolean(flags["--no-cache"]),
	});

	if (flags["--json"]) {
		console.log(JSON.stringify(res, null, 2));
		return;
	}
	if (res.fallbacks.length) {
		console.error(`[info] fetch fallback -> ${res.source} (${res.fallbacks.join(" | ")})`);
	}
	const header = [`# ${res.title}`, `URL: ${res.finalUrl}`, `Source: ${res.source}${res.cached ? " (cached)" : ""}`];
	if (res.lineRange) header.push(`Lines: ${res.lineRange.from}–${res.lineRange.to} of ${res.lineRange.totalLines}`);
	if (res.objectiveNote) header.push(`Note: ${res.objectiveNote}`);
	let body = String(res.content || "").replace(/\s+$/, "");
	if (!body && res.totalChars > 0 && res.offset >= res.totalChars) {
		body = `(offset ${res.offset} is past the end; the document has ${res.totalChars} chars)`;
	}
	const footer = formatPageFooter(res, { style: "cli" });
	console.log(`${header.join("\n")}\n\n${body}${footer ? `\n\n${footer}` : ""}`);
}

function cmdProviders(argv) {
	const parsed = parseArgs(argv, PROVIDERS_SPEC);
	if (parsed.error) exitWithUsageError(parsed.error);
	if (parsed.help) {
		printProvidersHelp();
		return;
	}
	const { flags } = parsed;
	const config = loadConfig();
	const rows = getProviderStatuses(config);
	if (flags["--json"]) {
		console.log(JSON.stringify({ configPath: getConfigPath(), providers: rows }, null, 2));
		return;
	}

	console.log(`free-web providers (config: ${getConfigPath()})\n`);
	console.log("Provider   Status               Default  Capabilities   Env Var");
	console.log("---------  -------------------  -------  -------------  ----------------");
	// Full key/config reference: free-web help config
	for (const r of rows) {
		const caps = [r.supportsSearch ? "search" : null, r.supportsFetch ? "fetch" : null]
			.filter(Boolean)
			.join("+");
		console.log(
			`${r.id.padEnd(9)}  ${r.status.padEnd(19)}  ${(r.inDefaultPool ? "yes" : "no").padEnd(7)}  ${caps.padEnd(13)}  ${r.envVar || "-"}`,
		);
	}

	const upgradeable = rows.filter((r) => !r.paid && r.signupUrl && !r.status.includes("keyed") && !r.status.includes("configured"));
	if (upgradeable.length) {
		console.log("\nOptional free-tier API keys (set env var or add to config file):");
		for (const r of upgradeable) {
			console.log(`  - ${r.id.padEnd(8)} ${r.envVar.padEnd(17)} ${r.signupUrl}  (${r.freeQuota})`);
		}
	}
	const paid = rows.filter((r) => r.paid);
	if (paid.length) {
		console.log("\nPaid (no free tier; never used by auto unless authorized for free-web):");
		for (const r of paid) {
			console.log(`  - ${r.id.padEnd(8)} ${r.envVar}  ${r.signupUrl}  (${r.freeQuota})`);
		}
	}
	const gh = rows.find((r) => r.id === "github");
	if (gh) {
		console.log(`\nGitHub: ${gh.freeQuota}.`);
		console.log(
			config.github?.useGhCli
				? "  FREE_WEB_GITHUB_USE_GH_CLI is ON: `gh auth token` is used when GITHUB_TOKEN/GH_TOKEN are unset."
				: "  `gh auth token` is NOT read by default; set FREE_WEB_GITHUB_USE_GH_CLI=1 to reuse a local gh login.",
		);
	}
	console.log("\nAll env vars and config keys: free-web help config");
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const INSTALL_DIR = path.resolve(__dirname, "..");

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "--internal-update-check") {
	await runUpdateCheck();
	process.exit(0);
}

const wantsJson = rest.includes("--json");
try {
	if (!cmd || cmd === "-h" || cmd === "--help") {
		printMainHelp();
	} else if (cmd === "-v" || cmd === "--version") {
		console.log(PKG_VERSION);
	} else if (cmd === "help") {
		(HELP_BY_TOPIC[String(rest[0] || "").toLowerCase()] || printMainHelp)();
	} else if (cmd === "config" || cmd === "env") {
		printConfigHelp();
	} else if (cmd === "search" || cmd === "s") {
		await cmdSearch(rest);
	} else if (cmd === "fetch" || cmd === "f") {
		await cmdFetch(rest);
	} else if (cmd === "providers" || cmd === "status") {
		cmdProviders(rest);
	} else {
		console.error(`Unknown subcommand: ${cmd}\nRun "free-web --help" for usage.`);
		process.exitCode = 2;
	}
} catch (err) {
	console.error(`Error: ${err?.message || err}`);
	process.exitCode = 1;
}

// Update hint: local file read only (no network on this path); refresh happens in a detached child.
if (!isUpdateCheckDisabled()) {
	if (!wantsJson && process.exitCode !== 2) {
		const notice = updateNotice({ currentVersion: PKG_VERSION, installDir: INSTALL_DIR });
		if (notice) console.error(notice);
	}
	maybeScheduleUpdateCheck(SCRIPT_PATH);
}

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

import { getConfigPath } from "../src/config.mjs";
import { clampText } from "../src/http.mjs";
import { fetchPage, getProviderStatuses, loadConfig, search } from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_VERSION = JSON.parse(
	fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
).version;

function printHelp() {
	console.log(`free-web v${PKG_VERSION} — Zero-dependency multi-source web search & fetch CLI

Usage:
  free-web search <query> [options]        (alias: s)
  free-web fetch <url> [options]           (alias: f)
  free-web providers [--json]              (alias: status)

Search options:
  -n, --num <1-20>          Max results (default: 10 for 3+ sources, 8 for 2, 5 for 1)
  --provider <spec>         auto (default: keyless + any configured token/self-hosted providers)
                            free (keenable+parallel+exa, strictly keyless)
                            dual (keenable+parallel)
                            or any comma list: keenable,parallel,exa,v2ex,hn,github,arxiv,wiki,ddg,tavily,baidu,searxng
  --domain <d1,d2>          Restrict to specific domain(s) (inline site: also supported)
  --recency <window>        day | week | month | year
  --max-snippet <chars>     Max snippet length per result (default: 600)
  --json                    Output machine-readable JSON

Fetch options:
  --max-chars <chars>       Max output characters (default: 12000)
  --provider <mode>         auto (default) | local | fxtwitter | keenable | parallel | jina | tavily
  --objective <goal>        Extract only sections relevant to your goal
  --raw                     Local fetch without HTML-to-Markdown cleanup
  --json                    Output machine-readable JSON

Zero-config defaults:
  Search: keenable + parallel + exa (ddg fallback; v2ex/hn/github/arxiv/wiki auto-routed on site:).
  Fetch:  local -> keenable -> parallel -> jina (x.com/twitter.com auto-routed to fxtwitter).
  Optional token / self-hosted providers stay OFF until configured via env or ${getConfigPath()}:
    TAVILY_API_KEY / BAIDU_API_KEY / SEARXNG_ENDPOINT / KEENABLE_API_KEY / PARALLEL_API_KEY / EXA_API_KEY / JINA_API_KEY / GITHUB_TOKEN`);
}

const VALUE_FLAGS = new Set([
	"-n",
	"--num",
	"--provider",
	"--domain",
	"--recency",
	"--max-snippet",
	"--max-chars",
	"--objective",
]);

const BOOL_FLAGS = new Set(["--json", "--raw", "-h", "--help", "-v", "--version"]);

function parseFlags(argv) {
	const flags = {};
	const pos = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--") {
			pos.push(...argv.slice(i + 1));
			break;
		}
		if (arg.startsWith("--") && arg.includes("=")) {
			const eq = arg.indexOf("=");
			const k = arg.slice(0, eq);
			if (!VALUE_FLAGS.has(k)) {
				console.error(`Unknown option: ${k}`);
				process.exit(2);
			}
			flags[k] = arg.slice(eq + 1);
			continue;
		}
		if (VALUE_FLAGS.has(arg)) {
			if (i + 1 >= argv.length) {
				console.error(`Missing value for ${arg}`);
				process.exit(2);
			}
			flags[arg] = argv[++i];
			continue;
		}
		if (BOOL_FLAGS.has(arg)) {
			flags[arg] = true;
			continue;
		}
		if (arg.startsWith("-")) {
			console.error(`Unknown option: ${arg}`);
			process.exit(2);
		}
		pos.push(arg);
	}
	return { flags, pos };
}

function formatSearchMarkdown(result, maxSnippet) {
	const providerLabel = result.providers.join("+");
	const lines = [`# Search (${providerLabel}): ${result.query}`, ""];
	if (!result.hits.length) {
		lines.push("(no results)");
		return lines.join("\n");
	}
	result.hits.forEach((h, idx) => {
		const title = String(h.title || h.url || "").replace(/\s+/g, " ").trim();
		const dateTag = h.publishedAt ? ` (${h.publishedAt})` : "";
		const snip = String(h.snippet || "").replace(/\s+/g, " ").trim().slice(0, maxSnippet);
		const tag = Array.isArray(h.sources) && h.sources.length ? `[${h.sources.join("+")}] ` : "";
		lines.push(`${idx + 1}. ${tag}**${title}**${dateTag}`);
		lines.push(`   URL: ${h.url}`);
		if (snip) lines.push(`   ${snip}`);
		lines.push("");
	});
	return clampText(lines.join("\n"), 14000);
}

async function cmdSearch(argv) {
	const { flags, pos } = parseFlags(argv);
	if (flags["-h"] || flags["--help"] || pos.length === 0) {
		printHelp();
		process.exit(pos.length === 0 && !flags["-h"] && !flags["--help"] ? 2 : 0);
	}

	const query = pos.join(" ").trim();
	const num = flags["-n"] ?? flags["--num"];
	const maxSnippet = Math.max(100, Math.min(2000, Number(flags["--max-snippet"] ?? 600) || 600));
	const domains = flags["--domain"]
		? String(flags["--domain"]).split(",").map((s) => s.trim()).filter(Boolean)
		: undefined;
	const recency = flags["--recency"] ? String(flags["--recency"]).toLowerCase() : undefined;
	if (recency && !["day", "week", "month", "year"].includes(recency)) {
		console.error(`Invalid --recency "${recency}" (use day, week, month, or year)`);
		process.exit(2);
	}

	const result = await search(query, {
		provider: flags["--provider"] || "auto",
		num: num ? Number(num) : undefined,
		domains,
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
	const { flags, pos } = parseFlags(argv);
	if (flags["-h"] || flags["--help"] || pos.length === 0) {
		printHelp();
		process.exit(pos.length === 0 && !flags["-h"] && !flags["--help"] ? 2 : 0);
	}

	const url = pos[0];
	const maxChars = Math.max(500, Math.min(40000, Number(flags["--max-chars"] ?? 12000) || 12000));
	const res = await fetchPage(url, {
		provider: flags["--provider"] || "auto",
		maxChars,
		objective: flags["--objective"],
		raw: Boolean(flags["--raw"]),
	});

	if (flags["--json"]) {
		console.log(JSON.stringify({ ...res, content: clampText(res.content, maxChars) }, null, 2));
		return;
	}
	if (res.fallbacks.length) {
		console.error(`[info] fetch fallback -> ${res.source} (${res.fallbacks.join(" | ")})`);
	}
	console.log(`# ${res.title}\nURL: ${res.finalUrl}\nSource: ${res.source}\n\n${clampText(res.content, maxChars)}`);
}

function cmdProviders(argv) {
	const { flags } = parseFlags(argv);
	const config = loadConfig();
	const rows = getProviderStatuses(config);
	if (flags["--json"]) {
		console.log(JSON.stringify({ configPath: getConfigPath(), providers: rows }, null, 2));
		return;
	}

	console.log(`free-web providers (config: ${getConfigPath()})\n`);
	console.log("Provider   Status               Default  Capabilities   Env Var");
	console.log("---------  -------------------  -------  -------------  ----------------");
	for (const r of rows) {
		const caps = [r.supportsSearch ? "search" : null, r.supportsFetch ? "fetch" : null]
			.filter(Boolean)
			.join("+");
		console.log(
			`${r.id.padEnd(9)}  ${r.status.padEnd(19)}  ${(r.inDefaultPool ? "yes" : "no").padEnd(7)}  ${caps.padEnd(13)}  ${r.envVar || "-"}`,
		);
	}

	const upgradeable = rows.filter((r) => r.signupUrl && !r.status.includes("keyed") && !r.status.includes("configured"));
	if (upgradeable.length) {
		console.log("\nOptional free-tier API keys (set env var or add to config file):");
		for (const r of upgradeable) {
			console.log(`  - ${r.id.padEnd(8)} ${r.envVar.padEnd(17)} ${r.signupUrl}  (${r.freeQuota})`);
		}
	}
}

try {
	const [cmd, ...rest] = process.argv.slice(2);
	if (!cmd || cmd === "-h" || cmd === "--help") {
		printHelp();
	} else if (cmd === "-v" || cmd === "--version") {
		console.log(PKG_VERSION);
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

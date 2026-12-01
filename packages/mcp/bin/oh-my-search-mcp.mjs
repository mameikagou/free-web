#!/usr/bin/env node
// oh-my-search MCP server (stdio). Standalone: depends on @oh-my-search/core only, never on the CLI.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

// stdout is the protocol channel: route any stray console output to stderr.
console.log = console.error;
console.info = console.error;
console.debug = console.error;

function maybeReexecWithEnvProxy() {
	const env = process.env;
	const hasProxy = Boolean(env.HTTPS_PROXY || env.HTTP_PROXY || env.https_proxy || env.http_proxy);
	if (!hasProxy || env.NODE_USE_ENV_PROXY === "1" || env.OMS_PROXY_REEXEC === "1" || env.FREE_WEB_PROXY_REEXEC === "1") {
		return;
	}
	const [major, minor] = process.versions.node.split(".").map(Number);
	if (major > 22 || (major === 22 && minor >= 16)) {
		const res = spawnSync(process.execPath, process.argv.slice(1), {
			stdio: "inherit",
			env: { ...env, NODE_USE_ENV_PROXY: "1", OMS_PROXY_REEXEC: "1" },
		});
		process.exit(res.status ?? 1);
	}
}

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const HELP = `oh-my-search-mcp v${VERSION} — MCP server (stdio) with web_search and fetch_content

Usage: oh-my-search-mcp [--tools search,fetch]

  --tools <list>   Expose only these tools: search (web_search), fetch (fetch_content). Default: both.
  -h, --help       This help        -v, --version   Print version

Setup (any MCP client that launches stdio servers):
  Claude Code:  claude mcp add oh-my-search -- npx -y @oh-my-search/mcp
  Codex:        codex mcp add oh-my-search -- npx -y @oh-my-search/mcp
  JSON config:  { "mcpServers": { "oh-my-search": { "command": "npx", "args": ["-y", "@oh-my-search/mcp"] } } }
  From a checkout (no npm install needed):
                { "command": "node", "args": ["/path/to/oh-my-search/packages/mcp/bin/oh-my-search-mcp.mjs"] }

Keys, cache and other settings are shared with the CLI (env vars / config file): oh-my-search help config`;

const argv = process.argv.slice(2);
let toolsSpec;
for (let i = 0; i < argv.length; i++) {
	const a = argv[i];
	if (a === "-h" || a === "--help") {
		console.error(HELP);
		process.exit(0);
	} else if (a === "-v" || a === "--version") {
		process.stdout.write(`${VERSION}\n`);
		process.exit(0);
	} else if (a === "--tools") {
		toolsSpec = argv[++i];
		if (toolsSpec === undefined) {
			console.error("--tools needs a value, e.g. --tools search,fetch");
			process.exit(2);
		}
	} else if (a.startsWith("--tools=")) {
		toolsSpec = a.slice("--tools=".length);
	} else {
		console.error(`Unknown option: ${a}\n\n${HELP}`);
		process.exit(2);
	}
}

maybeReexecWithEnvProxy();

const { resolveToolFilter, serveStdio } = await import("../src/server.mjs");
let enabledTools;
try {
	enabledTools = resolveToolFilter(toolsSpec);
} catch (err) {
	console.error(err.message);
	process.exit(2);
}
const { done } = serveStdio({ version: VERSION, enabledTools });
await done;
process.exit(0);

#!/usr/bin/env node
// oh-my-search CLI entry (also installed as `oms`). Kept tiny: proxy re-exec first, then load the CLI.
import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import { fileURLToPath } from "node:url";

// Enable Node's native env-proxy support when HTTP(S)_PROXY is set, before any module that might open a
// connection is loaded. NODE_USE_ENV_PROXY exists since Node 22.21 and 24.5 (22.16–22.20 ignore it).
// The child is spawned asynchronously so SIGINT/SIGTERM/SIGHUP reach it (no orphaned child when the
// parent is killed), its signal death is re-raised here, and a spawn failure falls back to running in-process.
async function maybeReexecWithEnvProxy() {
	const env = process.env;
	const hasProxy = Boolean(env.HTTPS_PROXY || env.HTTP_PROXY || env.https_proxy || env.http_proxy);
	if (!hasProxy || env.NODE_USE_ENV_PROXY === "1" || env.OMS_PROXY_REEXEC === "1" || env.FREE_WEB_PROXY_REEXEC === "1") {
		return;
	}
	const [major, minor] = process.versions.node.split(".").map(Number);
	const supported = major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);
	if (!supported) return;
	const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
		stdio: "inherit",
		env: { ...env, NODE_USE_ENV_PROXY: "1", OMS_PROXY_REEXEC: "1" },
	});
	const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
	const forward = (sig) => {
		try {
			child.kill(sig);
		} catch {}
	};
	for (const sig of signals) process.on(sig, forward);
	const outcome = await new Promise((resolve) => {
		child.once("error", (err) => resolve({ error: err }));
		child.once("exit", (code, signal) => resolve({ code, signal }));
	});
	for (const sig of signals) process.off(sig, forward);
	if (outcome.error) {
		process.stderr.write(`[oh-my-search] proxy re-exec failed (${outcome.error.message}); continuing without NODE_USE_ENV_PROXY\n`);
		return;
	}
	if (outcome.signal) {
		process.kill(process.pid, outcome.signal);
		process.exit(128 + (osConstants.signals[outcome.signal] || 0));
	}
	process.exit(outcome.code ?? 1);
}

await maybeReexecWithEnvProxy();

const { main } = await import("../src/main.mjs");
await main(process.argv.slice(2), { scriptPath: fileURLToPath(import.meta.url) });

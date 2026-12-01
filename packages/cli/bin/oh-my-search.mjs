#!/usr/bin/env node
// oh-my-search CLI entry (also installed as `oms`). Kept tiny: proxy re-exec first, then load the CLI.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Enable Node's native env-proxy support (>= 22.16 / 24) when HTTP(S)_PROXY is set — before any module that
// might open a connection is loaded (the CLI and core are imported dynamically below).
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

maybeReexecWithEnvProxy();

const { main } = await import("../src/main.mjs");
await main(process.argv.slice(2), { scriptPath: fileURLToPath(import.meta.url) });

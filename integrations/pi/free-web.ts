// Legacy name kept so existing symlinks (~/.pi/agent/extensions/free-web.ts) keep working.
// Link only one of free-web.ts / oh-my-search.ts, otherwise the tools register twice.
// The loader may not resolve relative imports through a symlink, so locate oh-my-search.ts via realpath.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export default async function freeWebLegacyExtension(pi: ExtensionAPI) {
	const fromEnv = (process.env.OMS_HOME || process.env.FREE_WEB_HOME || "").trim();
	const dir = fromEnv
		? resolve(fromEnv, "integrations", "pi")
		: dirname(realpathSync(typeof __filename === "string" && __filename ? __filename : fileURLToPath(import.meta.url)));
	const mod = await import(resolve(dir, "oh-my-search.ts"));
	return (mod.default ?? mod)(pi);
}

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { getCacheDir } from "./config.mjs";

// Read-only "new version available" hint. The command itself never waits on the network:
// it only reads a local state file; a detached child refreshes that file at most once per 24h.
export const UPDATE_SOURCE_URL = "https://raw.githubusercontent.com/mameikagou/free-web/main/package.json";
export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const UPDATE_RETRY_MS = 6 * 60 * 60 * 1000; // after a failed check
const SPAWN_GUARD_MS = 2 * 60 * 1000; // concurrent CLI calls spawn at most one checker

export function isUpdateCheckDisabled(env = process.env) {
	return ["1", "true", "yes", "on"].includes(String(env.FREE_WEB_NO_UPDATE_CHECK || "").trim().toLowerCase());
}

function stateFile() {
	return path.join(getCacheDir(), "update-check.json");
}

export function readUpdateState() {
	try {
		const s = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
		return s && typeof s === "object" ? s : null;
	} catch {
		return null;
	}
}

function writeUpdateState(state) {
	try {
		fs.mkdirSync(getCacheDir(), { recursive: true, mode: 0o700 });
		const tmp = `${stateFile()}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
		fs.renameSync(tmp, stateFile());
	} catch {
		// non-fatal
	}
}

/** Numeric semver compare; a prerelease sorts before its release. Returns -1, 0 or 1. */
export function compareVersions(a, b) {
	const parse = (v) => {
		const [core, pre = ""] = String(v || "").trim().replace(/^v/, "").split("-", 2);
		return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre };
	};
	const x = parse(a);
	const y = parse(b);
	for (let i = 0; i < 3; i++) {
		const d = (x.nums[i] || 0) - (y.nums[i] || 0);
		if (d) return d > 0 ? 1 : -1;
	}
	if (x.pre === y.pre) return 0;
	if (!x.pre) return 1;
	if (!y.pre) return -1;
	return x.pre > y.pre ? 1 : -1;
}

/** One stderr line when the cached latest version is newer than ours, else null. */
export function updateNotice({ currentVersion, installDir, state = readUpdateState() }) {
	const latest = state?.latestVersion;
	if (!latest || compareVersions(latest, currentVersion) <= 0) return null;
	const how = installDir && fs.existsSync(path.join(installDir, ".git"))
		? `git -C ${installDir} pull --ff-only`
		: "npm i -g github:mameikagou/free-web";
	return `[free-web] v${latest} is available (you have v${currentVersion}). Update: ${how}  (silence: FREE_WEB_NO_UPDATE_CHECK=1)`;
}

/** Whether a background refresh is due (24h after success, 6h after failure, not while one is running). */
export function isUpdateCheckDue(state, now = Date.now()) {
	if (!state) return true;
	if (state.checkingAt && now - state.checkingAt < SPAWN_GUARD_MS) return false;
	const last = Number(state.checkedAt) || 0;
	return now - last > (state.ok === false ? UPDATE_RETRY_MS : UPDATE_INTERVAL_MS);
}

/** Fire-and-forget: spawn a detached `--internal-update-check` child if due. Never throws, never waits. */
export function maybeScheduleUpdateCheck(scriptPath, { env = process.env } = {}) {
	if (isUpdateCheckDisabled(env)) return false;
	try {
		const state = readUpdateState();
		if (!isUpdateCheckDue(state)) return false;
		writeUpdateState({ ...(state || {}), checkingAt: Date.now() });
		const child = spawn(process.execPath, [scriptPath, "--internal-update-check"], {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
		});
		child.on("error", () => {});
		child.unref();
		return true;
	} catch {
		return false;
	}
}

/** Body of the detached child: one 5s GET of package.json on raw.githubusercontent.com (no GitHub API quota). */
export async function runUpdateCheck({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
	const prev = readUpdateState() || {};
	try {
		const res = await fetchImpl(UPDATE_SOURCE_URL, {
			headers: { accept: "application/json", "user-agent": "free-web-update-check" },
			signal: AbortSignal.timeout(5000),
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const version = String((await res.json())?.version || "").trim();
		if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error("no version");
		writeUpdateState({ checkedAt: now(), ok: true, latestVersion: version });
		return version;
	} catch {
		// keep the last known version; retry later
		writeUpdateState({ checkedAt: now(), ok: false, ...(prev.latestVersion ? { latestVersion: prev.latestVersion } : {}) });
		return null;
	}
}

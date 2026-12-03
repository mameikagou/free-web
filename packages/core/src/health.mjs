import fs from "node:fs";
import path from "node:path";

import { getCacheDir } from "./config.mjs";

/**
 * Short-lived circuit breaker for search providers, keyed by the canonical provider id
 * (e.g. "v2ex", not "sov2ex").
 *
 * Only server-side / transport failures count as strikes (HTTP 5xx, connection resets, DNS
 * failures, the provider's own network timeout). Query problems (HTTP 4xx), quota answers
 * (402/429 keep their per-provider cooldowns) and our own soft-timeout cuts never count.
 * STRIKES_TO_TRIP consecutive strikes within STRIKE_WINDOW_MS open the breaker for COOLDOWN_MS;
 * any success clears the record.
 */
export const HEALTH_COOLDOWN_MS = 5 * 60_000;
const STRIKES_TO_TRIP = 2;
const STRIKE_WINDOW_MS = 10 * 60_000;
const FILE_NAME = "provider-health.json";

let memoryState = null;
let memoryDir = null;

function stateFile() {
	return path.join(getCacheDir(), FILE_NAME);
}

function loadState() {
	const dir = getCacheDir();
	if (memoryState && memoryDir === dir) return memoryState;
	let data = {};
	try {
		data = JSON.parse(fs.readFileSync(stateFile(), "utf8")) || {};
	} catch {
		data = {};
	}
	memoryState = typeof data === "object" && !Array.isArray(data) ? data : {};
	memoryDir = dir;
	return memoryState;
}

function saveState(state) {
	memoryState = state;
	memoryDir = getCacheDir();
	try {
		fs.mkdirSync(memoryDir, { recursive: true, mode: 0o700 });
		const file = stateFile();
		const tmp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch {
		// Health tracking is best-effort; never fail a search because the cache dir is read-only.
	}
}

/** Test hook: forget the in-memory copy so the next call re-reads the state file. */
export function _resetProviderHealthMemory() {
	memoryState = null;
	memoryDir = null;
}

/** Returns a short reason when `err` is a provider-side failure worth a strike, else "". */
export function classifyProviderFailure(err) {
	const msg = String(err?.message || err || "");
	const status = msg.match(/\bHTTP (\d{3})\b/);
	if (status) return Number(status[1]) >= 500 ? `HTTP ${status[1]}` : "";
	if (/aborted due to timeout|TimeoutError/i.test(msg) || err?.name === "TimeoutError") return "network timeout";
	if (/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|UND_ERR/i.test(msg)) {
		return "network error";
	}
	return "";
}

export function recordProviderSuccess(name, now = Date.now()) {
	const state = loadState();
	if (!state[name]) return;
	delete state[name];
	saveState(state);
	void now;
}

/** Records a failure; returns true when this strike opened the breaker. */
export function recordProviderFailure(name, err, now = Date.now()) {
	const reason = classifyProviderFailure(err);
	if (!reason) return false;
	const state = loadState();
	const prev = state[name] || {};
	const fresh = typeof prev.lastStrikeAt === "number" && now - prev.lastStrikeAt <= STRIKE_WINDOW_MS;
	const strikes = (fresh ? prev.strikes || 0 : 0) + 1;
	const next = { strikes, lastStrikeAt: now, reason };
	let tripped = false;
	if (strikes >= STRIKES_TO_TRIP) {
		next.until = now + HEALTH_COOLDOWN_MS;
		tripped = !(typeof prev.until === "number" && prev.until > now);
	}
	state[name] = next;
	saveState(state);
	return tripped;
}

/** `{ until, reason, strikes }` while the breaker is open, else null. */
export function providerCooldown(name, now = Date.now()) {
	const entry = loadState()[name];
	if (!entry || typeof entry.until !== "number" || entry.until <= now) return null;
	return { until: entry.until, reason: entry.reason || "errors", strikes: entry.strikes || STRIKES_TO_TRIP };
}

export function describeCooldown(name, cd, now = Date.now()) {
	const mins = Math.max(1, Math.ceil((cd.until - now) / 60_000));
	return `${name} (cooling down: ${cd.reason} x${cd.strikes}, ${mins}m left)`;
}

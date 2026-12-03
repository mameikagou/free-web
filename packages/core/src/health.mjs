import path from "node:path";

import { getCacheDir } from "./config.mjs";
import { readJsonFile, updateJsonFile } from "./state-file.mjs";

/**
 * Short-lived circuit breaker for search providers, keyed by the canonical provider id
 * (e.g. "v2ex", not "sov2ex").
 *
 * - Server-side / transport failures (HTTP 5xx, connection resets, DNS failures, network
 *   timeouts, 9s hard-timeout / 12s single-timeout) count as strikes: STRIKES_TO_TRIP (2)
 *   within STRIKE_WINDOW_MS (10m) open the breaker for HEALTH_COOLDOWN_MS (5m).
 * - Repeated no-response cuts (soft-timeout or hedge-cut after >= softTotalMs) count as
 *   cuts: CUTS_TO_TRIP (3) consecutive cuts within STRIKE_WINDOW_MS open the breaker for
 *   HEALTH_COOLDOWN_MS with reason "no response (cut)".
 * - Query problems (HTTP 4xx), quota answers (402/429 keep per-provider cooldowns), caller
 *   aborts and fast hedge-cuts never count. Any success (including 0 hits) clears the record.
 */
export const HEALTH_COOLDOWN_MS = 5 * 60_000;
const STRIKES_TO_TRIP = 2;
export const CUTS_TO_TRIP = 3;
const STRIKE_WINDOW_MS = 10 * 60_000;
const FILE_NAME = "provider-health.json";

function stateFile() {
	return path.join(getCacheDir(), FILE_NAME);
}

/** Test hook (kept for API compatibility; health now re-reads disk on every call). */
export function _resetProviderHealthMemory() {}

/** Returns a short reason when `err` is a provider-side failure worth a strike, else "". */
export function classifyProviderFailure(err) {
	const msg = String(err?.message || err || "");
	const status = msg.match(/\bHTTP (\d{3})\b/);
	if (status) return Number(status[1]) >= 500 ? `HTTP ${status[1]}` : "";
	if (/^(?:hard-timeout|timeout)$/i.test(msg.trim()) || /aborted due to timeout|TimeoutError/i.test(msg) || err?.name === "TimeoutError") {
		return "network timeout";
	}
	if (/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|socket hang up|UND_ERR/i.test(msg)) {
		return "network error";
	}
	return "";
}

export function recordProviderSuccess(name, now = Date.now()) {
	updateJsonFile(stateFile(), (state) => {
		if (!state[name]) return null;
		delete state[name];
		return state;
	});
	void now;
}

/** Records a provider-side failure strike; returns true when this strike opened the breaker. */
export function recordProviderFailure(name, err, now = Date.now()) {
	const reason = classifyProviderFailure(err);
	if (!reason) return false;
	let tripped = false;
	updateJsonFile(stateFile(), (state) => {
		const prev = state[name] || {};
		const fresh = typeof prev.lastStrikeAt === "number" && now - prev.lastStrikeAt <= STRIKE_WINDOW_MS;
		const strikes = (fresh ? prev.strikes || 0 : 0) + 1;
		const next = { ...prev, strikes, lastStrikeAt: now, reason };
		if (strikes >= STRIKES_TO_TRIP) {
			next.until = now + HEALTH_COOLDOWN_MS;
			next.tripCount = strikes;
			tripped = !(typeof prev.until === "number" && prev.until > now);
		}
		state[name] = next;
		return state;
	});
	return tripped;
}

/**
 * Records a no-response cut (soft-timeout or slow hedge-cut).
 * CUTS_TO_TRIP consecutive cuts within STRIKE_WINDOW_MS open the breaker for HEALTH_COOLDOWN_MS.
 * Returns true when this cut opened the breaker.
 */
export function recordProviderCut(name, now = Date.now()) {
	let tripped = false;
	updateJsonFile(stateFile(), (state) => {
		const prev = state[name] || {};
		const fresh = typeof prev.lastCutAt === "number" && now - prev.lastCutAt <= STRIKE_WINDOW_MS;
		const cuts = (fresh ? prev.cuts || 0 : 0) + 1;
		const next = { ...prev, cuts, lastCutAt: now };
		if (cuts >= CUTS_TO_TRIP) {
			next.until = now + HEALTH_COOLDOWN_MS;
			next.reason = "no response (cut)";
			next.tripCount = cuts;
			tripped = !(typeof prev.until === "number" && prev.until > now);
		}
		state[name] = next;
		return state;
	});
	return tripped;
}

/** `{ until, reason, strikes }` while the breaker is open, else null. */
export function providerCooldown(name, now = Date.now()) {
	const entry = readJsonFile(stateFile())[name];
	if (!entry || typeof entry.until !== "number" || entry.until <= now) return null;
	return {
		until: entry.until,
		reason: entry.reason || "errors",
		strikes: entry.tripCount || entry.strikes || entry.cuts || STRIKES_TO_TRIP,
	};
}

export function describeCooldown(name, cd, now = Date.now()) {
	const mins = Math.max(1, Math.ceil((cd.until - now) / 60_000));
	return `${name} (cooling down: ${cd.reason} x${cd.strikes}, ${mins}m left)`;
}

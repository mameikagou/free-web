import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Read a JSON object from disk. Always returns a fresh plain object (never null/array).
 * Re-reads on every call so long-lived hosts (MCP / Pi) see cross-process updates.
 */
export function readJsonFile(file) {
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8"));
		return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	} catch {
		return {};
	}
}

/**
 * Atomically write a JSON file (dir 0700, file 0600, random temp suffix + rename).
 * Returns true on success, false if the directory/file could not be written.
 */
export function writeJsonFileAtomic(file, data) {
	let tmp = "";
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
		fs.renameSync(tmp, file);
		return true;
	} catch {
		if (tmp) {
			try {
				fs.unlinkSync(tmp);
			} catch {
				// ignore cleanup error
			}
		}
		return false;
	}
}

/**
 * Read-modify-write a JSON state file from disk atomically.
 * `mutator(current)` receives a fresh object from disk; returning `null` or `undefined` skips writing.
 * @returns {{ ok: boolean, state: object }}
 */
export function updateJsonFile(file, mutator) {
	const current = readJsonFile(file);
	const next = mutator(current);
	if (next === null || next === undefined) return { ok: true, state: current };
	const ok = writeJsonFileAtomic(file, next);
	return { ok, state: next };
}

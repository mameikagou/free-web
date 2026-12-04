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

const LOCK_STALE_MS = 5_000;
const LOCK_WAIT_MS = 250;
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms) => Atomics.wait(sleepBuffer, 0, 0, ms);

/**
 * Best-effort cross-process lock (`<file>.lock`, created with O_EXCL). Waits up to LOCK_WAIT_MS; a lock older than
 * LOCK_STALE_MS (crashed holder) is broken. Returns a release function, or null when the lock could not be taken
 * (callers then proceed unlocked: these are caches/counters, never worth blocking a search for).
 */
function acquireLock(file) {
	const lock = `${file}.lock`;
	const deadline = Date.now() + LOCK_WAIT_MS;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	} catch {
		return null;
	}
	for (;;) {
		try {
			const fd = fs.openSync(lock, "wx", 0o600);
			fs.closeSync(fd);
			return () => {
				try {
					fs.unlinkSync(lock);
				} catch {
					// already gone
				}
			};
		} catch (err) {
			if (err?.code !== "EEXIST") return null;
			try {
				if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
					fs.unlinkSync(lock);
					continue;
				}
			} catch {
				continue; // released meanwhile
			}
			if (Date.now() >= deadline) return null;
			sleepSync(2 + Math.floor(Math.random() * 4));
		}
	}
}

/**
 * Read-modify-write a JSON state file from disk atomically, under a short cross-process lock so concurrent
 * CLI / MCP / Pi processes don't drop each other's updates.
 * `mutator(current)` receives a fresh object from disk; returning `null` or `undefined` skips writing.
 * @returns {{ ok: boolean, state: object }}
 */
export function updateJsonFile(file, mutator) {
	const release = acquireLock(file);
	try {
		const current = readJsonFile(file);
		const next = mutator(current);
		if (next === null || next === undefined) return { ok: true, state: current };
		const ok = writeJsonFileAtomic(file, next);
		return { ok, state: next };
	} finally {
		release?.();
	}
}

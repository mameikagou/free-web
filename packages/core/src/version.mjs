import { readFileSync } from "node:fs";

/** Version string of @oh-my-search/core (from its package.json). */
export const CORE_VERSION = (() => {
	try {
		return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "0.0.0";
	} catch {
		return "0.0.0";
	}
})();

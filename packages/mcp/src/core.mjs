// Resolve @oh-my-search/core without requiring `npm install`.
//
// 1. Repo checkout / root-package install (`npm i -g github:…`, `npx github:…`): the sibling
//    packages/core belongs to the same oh-my-search checkout as this file — use it directly.
//    The checkout is identified by its root package.json (name "oh-my-search"), so a hoisted
//    node_modules/@oh-my-search/core of another version is never mistaken for the sibling.
// 2. Standalone npm install of this package: no checkout around it, so the declared dependency
//    `@oh-my-search/core` is resolved from node_modules.
// The checks are plain fs reads (no try/catch around import), so a real error inside core is
// never mistaken for "not installed".
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function isOwnCheckout() {
	try {
		const root = JSON.parse(readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8"));
		return root?.name === "oh-my-search";
	} catch {
		return false;
	}
}

const sibling = new URL("../../core/src/index.mjs", import.meta.url);
const core =
	isOwnCheckout() && existsSync(fileURLToPath(sibling)) ? await import(sibling.href) : await import("@oh-my-search/core");

export default core;

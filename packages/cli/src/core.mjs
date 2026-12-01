// Resolve @oh-my-search/core without requiring `npm install`.
//
// 1. Repo checkout / root-package install (`npm i -g github:…`, `npx github:…`): the sibling
//    packages/core is always present and is the same revision as this file — use it directly.
// 2. Standalone npm install of this package: no sibling, so the declared dependency
//    `@oh-my-search/core` is resolved from node_modules.
// The sibling check is a plain existsSync (no try/catch around import), so a real error inside core
// is never mistaken for "not installed".
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const sibling = new URL("../../core/src/index.mjs", import.meta.url);
const core = existsSync(fileURLToPath(sibling)) ? await import(sibling.href) : await import("@oh-my-search/core");

export default core;

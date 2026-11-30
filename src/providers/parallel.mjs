import fs from "node:fs";
import path from "node:path";
import { getCacheDir, readJsonSafe } from "../config.mjs";
import { buildDomainQuery, fetchText, normalizeDateTag, parseSseOrJsonRpc } from "../http.mjs";

const PARALLEL_MCP_URL = "https://mcp.parallel.ai/mcp";
const SESSION_TTL_MS = 20 * 60 * 1000;
const ANON_COOLDOWN_MS = 10 * 60 * 1000;

function statePath() {
	return path.join(getCacheDir(), "parallel-mcp-session.json");
}

function loadState() {
	return readJsonSafe(statePath()) || {};
}

function saveState(patch) {
	try {
		const p = statePath();
		fs.mkdirSync(path.dirname(p), { recursive: true });
		const next = { ...loadState(), ...patch };
		fs.writeFileSync(p, JSON.stringify(next), { mode: 0o600 });
	} catch {
		// Cache persistence is best-effort only
	}
}

export function isParallelCoolingDown(config) {
	if (config?.keys?.parallel) return false;
	const data = loadState();
	return typeof data.cooldownUntil === "number" && Date.now() < data.cooldownUntil;
}

function loadSession() {
	const data = loadState();
	if (
		typeof data.sessionId === "string" &&
		data.sessionId &&
		typeof data.createdAt === "number" &&
		Date.now() - data.createdAt < SESSION_TTL_MS
	) {
		return data.sessionId;
	}
	return null;
}

function baseHeaders(config, sessionId) {
	const headers = {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	};
	if (config.keys.parallel) {
		headers.authorization = `Bearer ${config.keys.parallel}`;
	}
	if (sessionId) {
		headers["mcp-session-id"] = sessionId;
	}
	return headers;
}

async function initSession(config, signal) {
	const { response, body } = await fetchText(PARALLEL_MCP_URL, {
		method: "POST",
		headers: baseHeaders(config, null),
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-03-26",
				capabilities: {},
				clientInfo: { name: config.clientName || "free-web", version: "0.1.0" },
			},
		}),
		redirect: "error",
		timeoutMs: 12000,
		signal,
	});
	if (response.status === 429) {
		if (!config.keys.parallel) {
			saveState({ cooldownUntil: Date.now() + ANON_COOLDOWN_MS });
		}
		throw new Error("HTTP 429 anonymous rate limit (get a free key at https://platform.parallel.ai/ and set PARALLEL_API_KEY to lift)");
	}
	if (!response.ok) {
		throw new Error(`init HTTP ${response.status}: ${body.slice(0, 180)}`);
	}
	const sid = response.headers.get("mcp-session-id");
	if (sid) saveState({ sessionId: sid, createdAt: Date.now() });
	return sid;
}

async function callParallelTool(config, toolName, args, signal) {
	let sid = loadSession();
	let retried = false;

	while (true) {
		if (!sid) sid = await initSession(config, signal);
		const { response, body } = await fetchText(PARALLEL_MCP_URL, {
			method: "POST",
			headers: baseHeaders(config, sid),
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: toolName, arguments: args },
			}),
			redirect: "error",
			timeoutMs: 18000,
			signal,
		});
		const obj = parseSseOrJsonRpc(body);
		const stale =
			!retried &&
			(response.status === 400 ||
				response.status === 401 ||
				response.status === 404 ||
				response.status === 410 ||
				/session/i.test(obj?.error?.message || ""));
		if (stale) {
			saveState({ sessionId: null, createdAt: 0 });
			sid = null;
			retried = true;
			continue;
		}
		if (response.status === 429) {
			if (!config.keys.parallel) {
				saveState({ cooldownUntil: Date.now() + ANON_COOLDOWN_MS });
			}
			throw new Error("HTTP 429 anonymous rate limit (get a free key at https://platform.parallel.ai/ and set PARALLEL_API_KEY to lift)");
		}
		if (!response.ok) {
			throw new Error(`HTTP ${response.status}: ${body.slice(0, 180)}`);
		}
		if (obj?.error) {
			throw new Error(obj.error.message || JSON.stringify(obj.error).slice(0, 180));
		}
		if (obj?.result?.isError) {
			const msg = obj.result.content?.map((c) => c.text || "").join(" ") || "tool error";
			throw new Error(msg.slice(0, 180));
		}
		const text = obj?.result?.content?.map((c) => c.text || "").join("\n") || "";
		if (!text.trim()) throw new Error("empty MCP tool response");
		return JSON.parse(text);
	}
}

export async function searchParallel(query, opts) {
	const { config, num = 8, domains, recency, signal } = opts;
	const searchQuery = buildDomainQuery(query, domains);
	const objective = recency
		? `${query} (focus on results from the past ${recency})`
		: query;

	const parsed = await callParallelTool(
		config,
		"web_search",
		{ objective, search_queries: [searchQuery] },
		signal,
	);
	const hits = (parsed.results || [])
		.slice(0, num)
		.map((r) => ({
			title: String(r.title || r.url || "").trim(),
			url: String(r.url || "").trim(),
			snippet: Array.isArray(r.excerpts)
				? r.excerpts.join("\n\n").trim()
				: String(r.snippet || "").trim(),
			publishedAt: normalizeDateTag(r.publish_date),
			sources: ["parallel"],
		}))
		.filter((h) => h.url);

	return { provider: "parallel", hits };
}

export async function fetchParallel(url, opts) {
	const { config, objective, signal } = opts;
	const args = objective
		? { urls: [url], objective }
		: { urls: [url], full_content: true };

	const parsed = await callParallelTool(config, "web_fetch", args, signal);
	const item = (parsed.results || [])[0];
	if (!item) {
		const errItem = (parsed.errors || [])[0];
		throw new Error(errItem?.content || errItem?.error_type || "no content returned");
	}
	const body =
		typeof item.full_content === "string" && item.full_content.trim()
			? item.full_content
			: Array.isArray(item.excerpts)
				? item.excerpts.join("\n\n")
				: "";
	if (!body.trim()) throw new Error("empty content");

	return {
		title: String(item.title || item.url || url).trim(),
		finalUrl: String(item.url || url).trim(),
		content: body,
		source: "parallel",
	};
}

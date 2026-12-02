/**
 * Locale helpers shared by search (language-mirror dedup) and fetch (geo-redirect warnings, Accept-Language).
 */

/** Leading path segments that name a language/region (`/en-US/…`). Used to fold language mirrors in search. */
export const LOCALE_SEGMENTS = new Set([
	"en", "en-us", "en-gb", "zh", "zh-cn", "zh-tw", "zh-hk", "zh-hans", "zh-hant", "ja", "ja-jp", "ko", "ko-kr",
	"fr", "de", "es", "pt", "pt-br", "ru", "vi", "th", "id", "tr", "ar", "it", "nl", "pl",
]);

/** Region-routing segments some sites use instead of a language code. */
const REGION_SEGMENTS = new Set(["global", "intl", "international", "en-intl", "us-en", "en-ww", "ww"]);

/** `xx` or `xx-yy` / `xx_YY` (language[-region]) — only trusted together with the redirect shape check below. */
const LANG_TAG_RE = /^[a-z]{2}(?:[-_][a-z]{2,4})?$/i;

function isLocaleLikeSegment(seg) {
	const s = String(seg || "").toLowerCase().replace(/_/g, "-");
	return LOCALE_SEGMENTS.has(s) || REGION_SEGMENTS.has(s) || LANG_TAG_RE.test(s);
}

function bareHost(hostname) {
	return String(hostname || "").toLowerCase().replace(/^www\./, "");
}

function pathSegments(pathname) {
	return String(pathname || "").split("/").filter(Boolean);
}

/**
 * Did a remote reader land on a language/region copy of the page instead of the requested one?
 * True only when: same host (www-insensitive), the requested path has no locale prefix, and the final path is
 * exactly `/<locale>` + the requested path (`/` → `/en/`, `/about` → `/en-us/about`). Requiring that shape keeps
 * two-letter real paths (`/go/…`, `/db/…`) from being mistaken for locales.
 * @returns {{ from: string, to: string, locale: string } | null}
 */
export function detectLocaleRedirect(requestUrl, finalUrl) {
	let req;
	let fin;
	try {
		req = new URL(String(requestUrl));
		fin = new URL(String(finalUrl));
	} catch {
		return null;
	}
	if (bareHost(req.hostname) !== bareHost(fin.hostname)) return null;
	const reqSegs = pathSegments(req.pathname);
	const finSegs = pathSegments(fin.pathname);
	if (finSegs.length !== reqSegs.length + 1) return null;
	if (reqSegs.length && isLocaleLikeSegment(reqSegs[0])) return null;
	if (!isLocaleLikeSegment(finSegs[0])) return null;
	const rest = finSegs.slice(1);
	if (rest.some((seg, i) => decodeSafe(seg).toLowerCase() !== decodeSafe(reqSegs[i]).toLowerCase())) return null;
	return { from: req.pathname || "/", to: fin.pathname, locale: finSegs[0].toLowerCase() };
}

function decodeSafe(s) {
	try {
		return decodeURIComponent(s);
	} catch {
		return String(s);
	}
}

const ZH_CN = "zh-CN,zh;q=0.9,en;q=0.8";
const ZH_TW = "zh-TW,zh;q=0.9,en;q=0.8";
const EN = "en-US,en;q=0.9";

/**
 * Accept-Language for local fetches: Chinese for Chinese ccTLDs, else follow the user's locale
 * (LC_ALL > LC_MESSAGES > LANG), else English. Never asks overseas users' sites for Chinese.
 */
export function acceptLanguageFor(url, env = process.env) {
	let host = "";
	try {
		host = new URL(String(url)).hostname.toLowerCase();
	} catch {}
	if (/\.(?:cn)$/.test(host)) return ZH_CN;
	if (/\.(?:tw|hk|mo)$/.test(host)) return ZH_TW;
	const loc = String(env.LC_ALL || env.LC_MESSAGES || env.LANG || "").toLowerCase();
	if (loc.startsWith("zh")) return /^zh[_-](?:tw|hk|mo)|hant/.test(loc) ? ZH_TW : ZH_CN;
	return EN;
}

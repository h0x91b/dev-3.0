/**
 * Where a `<media>` element's file is, and whether dev3 may load it inside the chat. The address comes from text an
 * agent wrote, so everything but an `https:` host name and a file in the task's worktree is refused, never fetched.
 * See `decisions/2026/12/23/inline-media-element.md`.
 */
import { FILE_LINK_CONTENT_TYPES, fileLinkExt } from "./file-link-types";
import { modelMime } from "./model-media";
import { isDrivePath, isRelativeUrl } from "./relative-url";

export type MediaKind = "image" | "video" | "audio" | "model";
export type MediaRefusal = "insecure" | "local" | "dev3" | "address";

export type MediaSource =
	| { at: "worktree"; path: string }
	| { at: "web"; url: string; origin: string; host: string }
	/** `href` only when opening it in the browser is still the reader's call. */
	| { at: "refused"; reason: MediaRefusal; href?: string; host?: string };

/** Names that only a private network answers. A bare IP address is refused whole, so no range table is needed. */
const LOCAL_SUFFIXES = ["localhost", "local", "internal", "intranet", "lan", "home", "corp", "private", "home.arpa"];
/** Stricter than the URL parser, which lets `*`, `;` and `'` through: this name goes into a Content-Security-Policy. */
const HOST_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?$/;
const IPV4 = /^\d+\.\d+\.\d+\.\d+\.?$/;

function isLocalHost(hostname: string): boolean {
	const name = hostname.replace(/\.$/, "");
	if (name.startsWith("[") || IPV4.test(name) || !name.includes(".")) return true;
	return LOCAL_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

/** `appHost` is dev3's own address when it runs in a browser: a request there would carry the session. */
export function mediaSource(src: string, appHost?: string): MediaSource {
	if (isRelativeUrl(src) && !isDrivePath(src)) return { at: "worktree", path: src };
	let url: URL;
	try {
		url = new URL(src);
	} catch {
		return { at: "refused", reason: "address" };
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return { at: "refused", reason: "address" };
	url.username = "";
	url.password = "";
	if (appHost && url.host === appHost) return { at: "refused", reason: "dev3" };
	const seen = { href: url.href, host: url.host };
	if (isLocalHost(url.hostname)) return { at: "refused", reason: "local", ...seen };
	if (!HOST_NAME.test(url.hostname)) return { at: "refused", reason: "address" };
	if (url.protocol === "http:") return { at: "refused", reason: "insecure", ...seen };
	return { at: "web", url: url.href, origin: url.origin, host: url.host };
}

export function mediaKindOf(type: string | undefined): MediaKind | undefined {
	const kind = type?.split("/")[0];
	return kind === "image" || kind === "video" || kind === "audio" || kind === "model" ? kind : undefined;
}

export function mediaMime(path: string): string {
	return FILE_LINK_CONTENT_TYPES[fileLinkExt(path)] ?? modelMime(path) ?? "";
}

/** What the file most likely is: the agent's hint, else the name's extension. Only a guess until it has loaded. */
export function guessMediaKind(src: string, hint?: MediaKind): MediaKind | undefined {
	return hint ?? mediaKindOf(mediaMime(src.replace(/[?#].*$/, "")));
}

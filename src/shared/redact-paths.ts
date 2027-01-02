// Up to whitespace or a double quote: `'` and `)` are legal inside a URL, so
// stopping there would leave the rest of a signed link in the text.
// The scheme is bounded: unbounded, a long unbroken text takes quadratic time.
const URL_PATTERN = /[a-z][a-z0-9+.-]{0,40}:\/\/[^\s"<>`]+/gi;
const TRAILING_PUNCTUATION = /['),.;\]]+$/;
const LOCAL_SCHEME = /^(?:file|views):/i;
const SCRIPT_NAME = /^[\w.-]+\.(?:m?js|css)(?::\d+){0,2}$/i;

// Absolute paths in either OS's spelling. Deliberately greedy up to whitespace or
// a quote: the point is to remove the whole path, not to parse it.
const ABSOLUTE_PATH_PATTERN =
	/(?:\/(?:Users|home|var|tmp|private|opt|root|mnt|Volumes)\/[^\s'"`)]*)|(?:[A-Za-z]:\\[^\s'"`)]*)|(?:(?<![\w/])~[/\\][^\s'"`)]*)/gi;
/** In quotes a path may hold spaces. An unknown root needs an opening quote: the one in `"$HOME"/work` closes. */
const QUOTED_PATH =
	/(?<=(["'`]))(?:\/(?:Users|home|var|tmp|private|opt|root|mnt|Volumes)\/|(?<=(?:^|[\s=([{:,>*\\])["'`])\/|~[/\\]|[A-Za-z]:[\\/]|\\\\)(?:(?!\1)[^\r\n])+(?=\1)/;
// For the screen: stops at markup and knows `C:/`. It blurs the tail of `src/home/a.ts` too: a stricter start
// would show `/c/Users/…` and `-I/Users/…`, and blurring too much costs less than a name on a stream.
const PLAIN_PATH =
	/(?:\/(?:Users|home|var|tmp|private|opt|root|mnt|Volumes)\/|[A-Za-z]:(?:\\|\/(?!\/))|(?<![\w/])~[/\\])[^\s'"`)<>]*/;
const SHOWN_PATH_PATTERN = new RegExp(`${QUOTED_PATH.source}|${PLAIN_PATH.source}`, "gi");
/** A home folder alone: its last segment is the user's name. */
const HOME_FOLDER = /^(?:\/(?:Users|home)|[A-Za-z]:\\Users)[/\\]+[^/\\]*[/\\]*$/i;

function lastSegment(path: string): string {
	return path.split(/[/\\]/).filter(Boolean).pop() ?? "";
}

/** Only our own bundle's file name survives: a web address says what the user opened. */
function redactUrl(match: string): string {
	const tail = TRAILING_PUNCTUATION.exec(match)?.[0] ?? "";
	const url = match.slice(0, match.length - tail.length);
	const name = lastSegment(url.split(/[?#]/)[0]);
	// The main process has no page of its own, so there every web address goes.
	const ownOrigin = globalThis.location?.origin;
	const ownScript = ownOrigin !== undefined && url.startsWith(`${ownOrigin}/`) && SCRIPT_NAME.test(name);
	return `${name && (LOCAL_SCHEME.test(url) || ownScript) ? `…/${name}` : "…"}${tail}`;
}

/**
 * Remove URLs and absolute paths before a free-form string leaves the machine or lands in a vent.
 *
 * An app that wraps git, worktrees and filesystem operations puts paths in error
 * messages constantly, and a path carries the very thing the README promises never
 * to send: the customer's repo name, the NDA'd codename, the user's own name. The
 * basename is what makes a crash diagnosable; the directory tree above it is not.
 */
export function redactPaths(text: string): string {
	return text.replace(URL_PATTERN, redactUrl).replace(ABSOLUTE_PATH_PATTERN, (match) => {
		if (HOME_FOLDER.test(match)) return "…";
		const name = lastSegment(match);
		return name ? `…/${name}` : "…";
	});
}

/** Cut a text shown on screen around its absolute paths, so they can be blurred; the parts join back into it. */
export function splitAbsolutePaths(text: string): { text: string; path: boolean }[] {
	const parts: { text: string; path: boolean }[] = [];
	let end = 0;
	for (const match of text.matchAll(SHOWN_PATH_PATTERN)) {
		if (match.index > end) parts.push({ text: text.slice(end, match.index), path: false });
		parts.push({ text: match[0], path: true });
		end = match.index + match[0].length;
	}
	if (end < text.length) parts.push({ text: text.slice(end), path: false });
	return parts;
}

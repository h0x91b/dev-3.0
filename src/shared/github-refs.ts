// GitHub issue and PR mentions in task text: `owner/repo#123`, GitHub's own
// cross-repo form. The bare `#123` stays text: it collides with task seqs.
// Grammar and why: decisions/2026/12/02/github-issue-refs-in-task-text.md.

export interface GitHubRef {
	owner: string;
	repo: string;
	number: number;
}

export interface GitHubRefMatch {
	ref: GitHubRef;
	/** Exact matched text. */
	raw: string;
	start: number;
	/** Exclusive end index in the scanned text. */
	end: number;
}

/** What a reference's hover preview shows; `pr` comes back from the same issues endpoint. */
export interface GitHubRefPreviewItem {
	kind: "issue" | "pr";
	/** `open`, `closed`, `merged`, or `draft` for an open draft PR. */
	state: "open" | "closed" | "merged" | "draft";
	/** An issue closed as `not_planned` reads differently from a completed one. */
	notPlanned: boolean;
	title: string;
	url: string;
	author: string | null;
	labels: string[];
	comments: number;
}

export type GitHubRefPreview =
	| { status: "ok"; item: GitHubRefPreviewItem; /** Set when another gh account than the board's answered. */ via?: string }
	/** No account that was asked can see it: GitHub answers 404 for a private repo too. */
	| { status: "not-visible"; accounts: string[] }
	| { status: "no-gh" }
	/** The board pins a GitHub account that gh has no github.com sign-in for; nobody else is asked. */
	| { status: "pinned-unavailable"; login: string }
	| { status: "error"; message: string };

// A GitHub login: letters, digits and single hyphens, at most 39 characters.
const OWNER = String.raw`[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}`;
const REPO = String.raw`[\w.-]{1,100}`;
const BODY = String.raw`(${OWNER})\/(${REPO})#(\d{1,9})`;
// Not glued to a word (any script), path, URL query or email on the left; no word char or `.1` after.
const TEXT_REGEX = new RegExp(String.raw`(?<![\w\p{L}\p{N}/:.@<#=&?%+~-])${BODY}(?![\w]|\.\d)`, "gu");
const EXACT_REGEX = new RegExp(String.raw`^${BODY}$`);
// A repo named like a source or doc file is a path with an anchor (`docs/guide.md#3`).
// `.js` and `.css` stay out: `vercel/next.js` and `animate-css/animate.css` are real repos.
const FILE_LIKE_REPO = /\.(?:md|mdx|ts|tsx|mts|cts|jsx|py|go|rs|json|ya?ml|toml|txt)$/i;

function build(owner: string, repo: string, digits: string): GitHubRef | null {
	const number = Number.parseInt(digits, 10);
	if (repo === "." || repo === ".." || FILE_LIKE_REPO.test(repo) || !(number > 0)) return null;
	return { owner, repo, number };
}

/** Every `owner/repo#N` in one piece of plain text, in order. */
export function findGitHubRefsInText(text: string): GitHubRefMatch[] {
	const found: GitHubRefMatch[] = [];
	if (!text || !text.includes("#")) return found;
	TEXT_REGEX.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = TEXT_REGEX.exec(text)) !== null) {
		const ref = build(match[1], match[2], match[3]);
		if (ref) found.push({ ref, raw: match[0], start: match.index, end: match.index + match[0].length });
	}
	return found;
}

/** `owner/repo#N` as a whole string, or null. */
export function parseGitHubRef(raw: string): GitHubRef | null {
	const match = EXACT_REGEX.exec(raw.trim());
	return match ? build(match[1], match[2], match[3]) : null;
}

export function formatGitHubRef(ref: GitHubRef): string {
	return `${ref.owner}/${ref.repo}#${ref.number}`;
}

/** The issues URL; GitHub redirects it to `/pull/N` when the number is a PR. */
export function gitHubRefUrl(ref: GitHubRef): string {
	return `https://github.com/${ref.owner}/${ref.repo}/issues/${ref.number}`;
}

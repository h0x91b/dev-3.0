/**
 * The dev3 machine envelopes a chat view may meet in a user-role turn's text, split back out for display only.
 *
 * Producers, all in `agent-message-envelope.ts` and `coordinator-board.ts`: `<dev3-ai-message>` (a task's agent, an
 * external sender, a held-batch pointer, an extension's button), `<dev3-pr-status>` (a `dev3 pr watch` event), `<dev3-board>` (the snapshot
 * that rides every delivery to a coordinator), `<dev3-artifact-message>` (a human writing from an artifact), and
 * `review.ts`'s `<reviews>` (the user's review comments, recognized only with the producer's `---` footer).
 *
 * The split is lossless and strict: an envelope is recognized only as whole lines, outside a fenced code block, with
 * its closing line present and every line in the shape its producer writes. Anything else (an inline mention, a
 * literal example in a fence, a block cut short, an unknown tag) stays text, byte for byte. Nothing here proves who
 * wrote a block: the view decides how much to trust it (`decisions/2026/12/21/harness-chat-dev3-event-rows.md`).
 */

import { REVIEW_FOOTER } from "./review";

export type Dev3Segment =
	| { kind: "text"; text: string }
	| PrStatusEvent
	| BoardEvent
	| EnvelopeMessageEvent
	| ArtifactMessageEvent
	| ReviewsEvent;

export type PrNoticeView =
	| { kind: "merged"; ref: string; guidance: string }
	| { kind: "closed"; ref: string }
	| { kind: "ci-passed"; ref: string; sha: string; total: number }
	| { kind: "ci-failed"; ref: string; sha: string; failed: number; total: number; guidance: string }
	| { kind: "conflict" | "ready"; ref: string }
	| { kind: "new-commits"; ref: string; sha: string }
	/** Written by dev3 before December 2026; saved chats still hold it. */
	| { kind: "replaced"; ref: string; guidance: string }
	| { kind: "other"; text: string };

export interface PrStatusEvent {
	kind: "pr-status";
	raw: string;
	/** The PR the block is about, as its `<pr:…>` token; null when no sentence names one. */
	ref: string | null;
	notices: PrNoticeView[];
	url: string | null;
	/** dev3's hint on which watch to start next (`prNextStepSentence`); null when the block has none. */
	nextStep: string | null;
	/** The watches left after this event, on this PR and on others; null when the block has no watch line. */
	watch: { remaining: string[]; otherPrs: string[] } | null;
}

export type BoardActivity =
	| { kind: "moved" | "finished"; ageMs: number }
	| { kind: "moved-unknown" | "draft" | "hibernated" }
	| { kind: "other"; text: string };

export type BoardRowView =
	| { kind: "row"; ref: string; variant: number | null; id: string | null; priority: string; column: string; title: string; truncated: boolean; activity: BoardActivity }
	| { kind: "line"; text: string };

export interface BoardEvent {
	kind: "board";
	raw: string;
	at: string | null;
	project: string | null;
	/** The counts the tag declares: the rows below can be fewer, when the board was over its cap. */
	liveCount: number | null;
	finishedCount: number | null;
	/** Set on a board that lists only what changed since the board of this time. */
	since: string | null;
	live: BoardRowView[];
	finished: BoardRowView[];
	omitted: number;
}

/** Where a review comment points, reduced to what a person reads: no tags, no paths beyond a file's name. */
export type ReviewAnchorView =
	| { kind: "quote"; excerpt: string }
	| { kind: "terminal"; excerpt: string }
	| { kind: "file"; name: string; line: string | null }
	| { kind: "artifact"; title: string; version: string; excerpt: string }
	| { kind: "image"; name: string; caption: string | null }
	| { kind: "video"; name: string; time: string | null; caption: string | null }
	| { kind: "compare" }
	| { kind: "other"; excerpt: string };

export interface ReviewView {
	github: boolean;
	author: string | null;
	anchor: ReviewAnchorView;
	/** Null on a reply in a thread: the block points at the thread's history and leaves the comment out. */
	comment: string | null;
	replies: { author: string; body: string }[];
}

/** The user's review comments (`buildReviewPrompt`): the agent reads the whole block, the view shows the comments. */
export interface ReviewsEvent {
	kind: "reviews";
	raw: string;
	reviews: ReviewView[];
}

export type EnvelopeSender =
	| { kind: "task"; ref: string; title?: string; role?: string }
	| { kind: "external"; id: string; label: string }
	| null;

export interface EnvelopeMessageEvent {
	kind: "envelope-message";
	raw: string;
	from: EnvelopeSender;
	subject?: string;
	body: string;
	/** The printed reply command; absent when the message has no route back. */
	replyWith?: string;
}

export interface ArtifactMessageEvent {
	kind: "artifact-message";
	raw: string;
	title: string;
	version: number;
	versionCount: number;
	body: string;
}

const PR_TOKEN = String.raw`<pr:(?:[A-Za-z0-9][\w.-]{0,63}\/)?\d{1,9}>`;
const SEQ_TOKEN = String.raw`<seq:(?:[A-Za-z0-9][\w.-]{0,63}\/)?\d{1,9}>`;

const PR_SENTENCES: Array<[RegExp, (m: RegExpExecArray) => PrNoticeView]> = [
	[new RegExp(String.raw`^(${PR_TOKEN}) merged[.,]\s*(.*)$`), (m) => ({ kind: "merged", ref: m[1], guidance: m[2] })],
	[new RegExp(String.raw`^(${PR_TOKEN}) closed without merge\.$`), (m) => ({ kind: "closed", ref: m[1] })],
	[new RegExp(String.raw`^(${PR_TOKEN}): CI finished on ([0-9a-f]{7,40}): all (\d+) checks GitHub listed passed\.$`), (m) => ({ kind: "ci-passed", ref: m[1], sha: m[2], total: Number(m[3]) })],
	[new RegExp(String.raw`^(${PR_TOKEN}): CI finished on ([0-9a-f]{7,40}): (\d+) of (\d+) checks GitHub listed failed;\s*(.*)$`), (m) => ({ kind: "ci-failed", ref: m[1], sha: m[2], failed: Number(m[3]), total: Number(m[4]), guidance: m[5] })],
	[new RegExp(String.raw`^(${PR_TOKEN}) has merge conflicts with its base branch: .+$`), (m) => ({ kind: "conflict", ref: m[1] })],
	[new RegExp(String.raw`^(${PR_TOKEN}) left draft and is ready for review\.$`), (m) => ({ kind: "ready", ref: m[1] })],
	[new RegExp(String.raw`^(${PR_TOKEN}) has new commits; its head is now ([0-9a-f]{7,40})\.$`), (m) => ({ kind: "new-commits", ref: m[1], sha: m[2] })],
	[new RegExp(String.raw`^(${PR_TOKEN}) is no longer this branch's open PR; watch ended\.\s*(.*)$`), (m) => ({ kind: "replaced", ref: m[1], guidance: m[2] })],
];

const WATCH_COMMAND = "`dev3 pr watch [^`]*`";
const NEXT_STEP_LINE = new RegExp(
	String.raw`^(?:The PR is finished: do not watch it again\.|After you push a fix or rerun CI, run ${WATCH_COMMAND}; .+|The merge watch also covers your next push\. .+ run ${WATCH_COMMAND}\.|Still waiting for the merge\? Run ${WATCH_COMMAND}\. .+|Run ${WATCH_COMMAND} again if you still need it\.)$`,
);
const PR_LIST = String.raw`${PR_TOKEN}(?:, ${PR_TOKEN})*`;
const WATCH_LINE = new RegExp(
	String.raw`^(?:Watch until ([^.]+) stays active\. )?(?:Still watching (${PR_LIST})\. )?(?:No watch is left\. )?(?:Open without a watch: ${PR_LIST}\. )?Act per your task rules\.$`,
);
const PULL_URL = /^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/pull\/\d{1,9}$/;

function prStatus(inner: string[], raw: string): PrStatusEvent | null {
	const lines = [...inner];
	let watch: PrStatusEvent["watch"] = null;
	const watchMatch = lines.length ? WATCH_LINE.exec(lines[lines.length - 1]) : null;
	if (watchMatch) {
		lines.pop();
		const list = (text: string | undefined, by: string) => (text ? text.split(by).map((each) => each.trim()).filter(Boolean) : []);
		watch = { remaining: list(watchMatch[1], " and "), otherPrs: list(watchMatch[2], ", ") };
	}
	let nextStep: string | null = null;
	if (lines.length && NEXT_STEP_LINE.test(lines[lines.length - 1])) nextStep = lines.pop() as string;
	let url: string | null = null;
	if (lines.length && PULL_URL.test(lines[lines.length - 1])) url = lines.pop() as string;
	const notices = lines.map((line): PrNoticeView => {
		for (const [pattern, build] of PR_SENTENCES) {
			const match = pattern.exec(line);
			if (match) return build(match);
		}
		return { kind: "other", text: line };
	});
	if (!watch && !notices.some((notice) => notice.kind !== "other")) return null;
	if (notices.some((notice) => notice.kind === "other" && !notice.text.trim())) return null;
	const first = notices.find((notice): notice is Exclude<PrNoticeView, { kind: "other" }> => notice.kind !== "other");
	return { kind: "pr-status", raw, ref: first?.ref ?? null, notices, url, nextStep, watch };
}

const BOARD_OPEN = /^<dev3-board((?:\s+[a-z][\w-]*="[^"]*")*)\s*>$/;
const BOARD_ATTR = /([a-z][\w-]*)="([^"]*)"/g;
const BOARD_ROW = new RegExp(String.raw`^(${SEQ_TOKEN})(?: v(\d{1,4}))?(?: \(([0-9a-f]{8})\))?\s{2,}(\S.*)$`);
const FINISHED_HEADING = "Finished in the last 24 hours:";
const OMITTED_LINE = /^\((\d+) more rows not shown\b.*\)$/;
const OLDER_LINE = /^\(\d+ more finished earlier: .*\)$/;
const AGE = /^(\d+)(s|m|h|d) ago$/;
const AGE_UNIT_MS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

function ageMs(text: string): number | null {
	const match = AGE.exec(text);
	return match ? Number(match[1]) * AGE_UNIT_MS[match[2]] : null;
}

function activity(cell: string): BoardActivity {
	if (cell === "draft, never started") return { kind: "draft" };
	if (cell === "hibernated") return { kind: "hibernated" };
	if (cell === "moved at an unknown time") return { kind: "moved-unknown" };
	for (const kind of ["moved", "finished"] as const) {
		if (!cell.startsWith(`${kind} `)) continue;
		const age = ageMs(cell.slice(kind.length + 1));
		if (age !== null) return { kind, ageMs: age };
	}
	return { kind: "other", text: cell };
}

function boardRow(line: string): BoardRowView {
	const match = BOARD_ROW.exec(line);
	if (!match) return { kind: "line", text: line };
	const cells = match[4].split(/\s{2,}/);
	// An empty title pads to spaces that merge with its neighbours' gaps.
	const [priority, column, title, last] = cells.length === 3 ? [cells[0], cells[1], "", cells[2]] : cells;
	if ((cells.length !== 3 && cells.length !== 4) || !/^P\d$/.test(priority) || !column) return { kind: "line", text: line };
	return {
		kind: "row",
		ref: match[1],
		variant: match[2] ? Number(match[2]) : null,
		id: match[3] ?? null,
		priority,
		column,
		title,
		truncated: title.endsWith("…"),
		activity: activity(last),
	};
}

function unescapeXml(value: string): string {
	return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

function count(value: string | undefined): number | null {
	return value !== undefined && /^\d+$/.test(value) ? Number(value) : null;
}

function board(openLine: string, inner: string[], raw: string): BoardEvent | null {
	const open = BOARD_OPEN.exec(openLine);
	if (!open) return null;
	const attrs = new Map<string, string>();
	for (const match of open[1].matchAll(BOARD_ATTR)) attrs.set(match[1], unescapeXml(match[2]));
	const event: BoardEvent = {
		kind: "board",
		raw,
		at: attrs.get("at") ?? null,
		project: attrs.get("project") ?? null,
		liveCount: count(attrs.get("live")),
		finishedCount: count(attrs.get("finished-24h")),
		since: attrs.get("since") ?? null,
		live: [],
		finished: [],
		omitted: 0,
	};
	let at = 0;
	// The instruction paragraph is protocol for the agent: dropped from the view, kept in `raw`.
	if (inner.length && boardRow(inner[0]).kind === "line") {
		while (at < inner.length && inner[at] !== "") at++;
	}
	let section: BoardRowView[] = event.live;
	for (; at < inner.length; at++) {
		const line = inner[at];
		if (line === "") continue;
		if (line === FINISHED_HEADING) {
			section = event.finished;
			continue;
		}
		// The header already says how many finished.
		if (OLDER_LINE.test(line)) continue;
		const omitted = OMITTED_LINE.exec(line);
		if (omitted) {
			event.omitted = Number(omitted[1]);
			continue;
		}
		section.push(boardRow(line));
	}
	return event;
}

const REVIEW_TEXT_TAG = /&lt;(\/?)(reviews|review|file|artifact|compare|image|video|model|point|box|arrow|ellipse|freehand|terminal|quote|anchor|comment|reply|history)\b/gi;
const REVIEW_OPEN = /^<review((?: (?:id|origin|author)="[^"]*")*)>$/;
const REPLY_OPEN = /^<reply(?: n="\d+")? author="([^"]*)">/;
const HISTORY_LINE = /^<history(?: src="[^"<]*")? messages="[1-9]\d*"\/>$/;
const FOOTER_SUBJECTS = new Set<string>([REVIEW_FOOTER.github, REVIEW_FOOTER.other, REVIEW_FOOTER.code]);
/** Written under replies before December 31, 2026, just above `resolve`; saved chats still hold it. */
const SAVED_REPLIES_FOOTER = "<reply> entries are the thread under that comment, oldest first; the last one is my newest message to you.";
const FOOTER_ORDER: string[] = Object.values(REVIEW_FOOTER)
	.filter((line) => !FOOTER_SUBJECTS.has(line))
	.flatMap((line) => (line === REVIEW_FOOTER.resolve ? [SAVED_REPLIES_FOOTER, line] : [line]));

/** What `escapeText` turned into `&lt;tag`, back as the person wrote it. */
function restoreReviewText(text: string): string {
	return text.replace(REVIEW_TEXT_TAG, "<$1$2");
}

function attrsOf(line: string): Map<string, string> {
	const attrs = new Map<string, string>();
	for (const match of line.matchAll(BOARD_ATTR)) attrs.set(match[1], unescapeXml(match[2]));
	return attrs;
}

function fileName(path: string | undefined): string {
	return (path ?? "").split(/[\\/]/).pop() ?? "";
}

/** The body between an opening line and its `</tag>` line, or null when the shape is not the producer's. */
function wrapped(lines: string[], open: string, tag: string): string | null {
	if (lines[0] !== open || lines[lines.length - 1] !== `</${tag}>` || lines.length < 2) return null;
	return restoreReviewText(lines.slice(1, -1).join("\n"));
}

function reviewAnchor(lines: string[]): ReviewAnchorView | null {
	const [first] = lines;
	if (!first) return null;
	if (first === "<quote>") {
		const excerpt = wrapped(lines, "<quote>", "quote");
		return excerpt === null ? null : { kind: "quote", excerpt };
	}
	if (first === "<terminal>") {
		const excerpt = wrapped(lines, "<terminal>", "terminal");
		return excerpt === null ? null : { kind: "terminal", excerpt };
	}
	const tag = /^<(file|artifact|image|video|model|compare|anchor) /.exec(first)?.[1];
	if (!tag) return null;
	const attrs = attrsOf(first);
	const selfClosed = first.endsWith("/>");
	if (!selfClosed && lines[lines.length - 1] !== `</${tag}>`) return null;
	if (selfClosed && lines.length !== 1) return null;
	const body = restoreReviewText(lines.slice(1, -1).join("\n"));
	switch (tag) {
		case "file": {
			const line = /\bline=(?:"([^"]*)"|(\d+))/.exec(first);
			return { kind: "file", name: fileName(attrs.get("src")), line: line ? line[1] ?? line[2] : null };
		}
		case "artifact":
			return { kind: "artifact", title: attrs.get("title") ?? "", version: attrs.get("version") ?? "", excerpt: body };
		case "image":
		case "model":
			return { kind: "image", name: fileName(attrs.get("src")), caption: attrs.get("caption") ?? null };
		case "video":
			return { kind: "video", name: fileName(attrs.get("src")), time: attrs.get("time") ?? null, caption: attrs.get("caption") ?? null };
		case "compare":
			return { kind: "compare" };
		default:
			return { kind: "other", excerpt: body };
	}
}

/** One multi-line `<open>…</tag>` run starting at `at`: its text and the index after it, or null. */
function tagged(inner: string[], at: number, open: RegExp, tag: string): { head: RegExpExecArray; text: string; next: number } | null {
	const head = open.exec(inner[at] ?? "");
	if (!head) return null;
	const close = `</${tag}>`;
	for (let end = at; end < inner.length; end++) {
		if (!inner[end].endsWith(close)) continue;
		const text = [inner[at].slice(head[0].length), ...inner.slice(at + 1, end + 1)].join("\n");
		return { head, text: restoreReviewText(text.slice(0, -close.length)), next: end + 1 };
	}
	return null;
}

function reviewsBlock(inner: string[], raw: string): ReviewsEvent | null {
	const reviews: ReviewView[] = [];
	let at = 0;
	while (at < inner.length) {
		const open = REVIEW_OPEN.exec(inner[at]);
		if (!open) return null;
		const attrs = attrsOf(open[1]);
		let anchorEnd = at + 1;
		while (anchorEnd < inner.length && !inner[anchorEnd].startsWith("<comment>") && !REPLY_OPEN.test(inner[anchorEnd])) anchorEnd++;
		const anchor = reviewAnchor(inner.slice(at + 1, anchorEnd));
		const comment = tagged(inner, anchorEnd, /^<comment>/, "comment");
		if (!anchor) return null;
		at = comment ? comment.next : anchorEnd;
		const replies: ReviewView["replies"] = [];
		for (let reply = tagged(inner, at, REPLY_OPEN, "reply"); reply; reply = tagged(inner, at, REPLY_OPEN, "reply")) {
			replies.push({ author: unescapeXml(reply.head[1]), body: reply.text });
			at = reply.next;
		}
		const history = HISTORY_LINE.test(inner[at] ?? "");
		if (history) at++;
		// The producer writes a comment, or else replies ending in the user's and the history that holds the comment.
		if (comment ? history : !history || replies[replies.length - 1]?.author !== "user") return null;
		if (inner[at] !== "</review>") return null;
		at++;
		reviews.push({ github: attrs.get("origin") === "github", author: attrs.get("author") ?? null, anchor, comment: comment?.text ?? null, replies });
	}
	return reviews.length ? { kind: "reviews", raw, reviews } : null;
}

/** A review block ends on `---`, one subject line and the producer's own footer lines, in its order. */
function reviewsFooterEnd(lines: string[], close: number): number | null {
	if (lines[close + 1] !== "---" || !FOOTER_SUBJECTS.has(lines[close + 2] ?? "")) return null;
	let end = close + 2;
	let order = -1;
	while (end + 1 < lines.length) {
		const next = FOOTER_ORDER.indexOf(lines[end + 1]);
		if (next <= order) break;
		order = next;
		end++;
	}
	return end;
}

const HEADER_TAGS = ["from-task", "from-title", "from-role", "from-reminder", "from-extension", "from-button", "subject", "reply-with", "final-reply-with", "reply-unavailable", "message-id"] as const;
type HeaderTag = (typeof HEADER_TAGS)[number];
const HEADER_LINE = new RegExp(String.raw`^<(${HEADER_TAGS.join("|")})>(.*)</\1>$`);
const SENDER_LINE = /^<from-sender id="([^"]*)">(.*)<\/from-sender>$/;

/** The body between `<message>` and the last `</message>` line, and the header lines above it; null when absent. */
function messageBody(inner: string[]): { header: string[]; body: string } | null {
	const start = inner.indexOf("<message>");
	if (start < 0 || inner[inner.length - 1] !== "</message>" || inner.length - 1 <= start) return null;
	return { header: inner.slice(0, start), body: inner.slice(start + 1, -1).join("\n") };
}

/** The producer escapes a body's envelope-closing `<` as `&lt;`; the view shows what the sender wrote. */
function restoreNeutralized(body: string): string {
	return body.replace(/&lt;(?=\s*\/\s*message\b|\s*\/?\s*dev3-ai-message\b)/gi, "<");
}

function envelopeMessage(inner: string[], raw: string): EnvelopeMessageEvent | null {
	const split = messageBody(inner);
	if (!split) return null;
	const header = new Map<HeaderTag, string>();
	let sender: { id: string; label: string } | null = null;
	for (const line of split.header) {
		const senderMatch = SENDER_LINE.exec(line);
		if (senderMatch && !sender) {
			sender = { id: unescapeXml(senderMatch[1]), label: unescapeXml(senderMatch[2]) };
			continue;
		}
		const match = HEADER_LINE.exec(line);
		if (!match || header.has(match[1] as HeaderTag)) return null;
		header.set(match[1] as HeaderTag, unescapeXml(match[2]));
	}
	const task = header.get("from-task");
	if (task !== undefined && sender) return null;
	const from: EnvelopeSender = task !== undefined
		? { kind: "task", ref: task, ...(header.has("from-title") ? { title: header.get("from-title") } : {}), ...(header.has("from-role") ? { role: header.get("from-role") } : {}) }
		: sender
			? { kind: "external", ...sender }
			: header.has("from-extension")
				? { kind: "external", id: "extension", label: header.get("from-extension") as string }
				: null;
	return {
		kind: "envelope-message",
		raw,
		from,
		...(header.has("subject") ? { subject: header.get("subject") } : {}),
		body: restoreNeutralized(split.body),
		...(header.has("reply-with") ? { replyWith: header.get("reply-with") } : {}),
	};
}

const ARTIFACT_TITLE = /^<artifact-title>(.*)<\/artifact-title>$/;
const ARTIFACT_VERSION = /^<artifact-version>(\d+) of (\d+)<\/artifact-version>$/;

function artifactMessage(inner: string[], raw: string): ArtifactMessageEvent | null {
	const split = messageBody(inner);
	if (!split || split.header.length !== 2) return null;
	const title = ARTIFACT_TITLE.exec(split.header[0]);
	const version = ARTIFACT_VERSION.exec(split.header[1]);
	if (!title || !version) return null;
	return { kind: "artifact-message", raw, title: unescapeXml(title[1]), version: Number(version[1]), versionCount: Number(version[2]), body: split.body };
}

interface EnvelopeKind {
	tag: string;
	opens: (line: string) => boolean;
	parse: (openLine: string, inner: string[], raw: string) => Exclude<Dev3Segment, { kind: "text" }> | null;
	/** Lines the block keeps after its closing tag: the index of its last line, or null when they are not there. */
	end?: (lines: string[], close: number) => number | null;
}

const KINDS: EnvelopeKind[] = [
	{ tag: "dev3-pr-status", opens: (line) => line === "<dev3-pr-status>", parse: (_open, inner, raw) => prStatus(inner, raw) },
	{ tag: "dev3-board", opens: (line) => BOARD_OPEN.test(line), parse: board },
	{ tag: "dev3-ai-message", opens: (line) => line === "<dev3-ai-message>", parse: (_open, inner, raw) => envelopeMessage(inner, raw) },
	{ tag: "dev3-artifact-message", opens: (line) => line === "<dev3-artifact-message>", parse: (_open, inner, raw) => artifactMessage(inner, raw) },
	{ tag: "reviews", opens: (line) => line === "<reviews>", parse: (_open, inner, raw) => reviewsBlock(inner, raw), end: reviewsFooterEnd },
];

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Cheap gate for the common case: text with no envelope opening at a line start. */
const ANY_OPEN = /(?:^|\n)(?:<dev3-(?:pr-status|board|ai-message|artifact-message)[\s>]|<reviews>(?:\n|$))/;

/**
 * `text` as its plain runs and the dev3 envelopes between them, in order. Joining each segment's `text` or `raw`
 * gives `text` back exactly.
 */
export function splitDev3Envelopes(text: string): Dev3Segment[] {
	if (!ANY_OPEN.test(text)) return text ? [{ kind: "text", text }] : [];
	const lines = text.split("\n");
	const starts: number[] = [];
	let offset = 0;
	for (const line of lines) {
		starts.push(offset);
		offset += line.length + 1;
	}
	const segments: Dev3Segment[] = [];
	let textFrom = 0;
	let fence: string | null = null;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const fenceMatch = FENCE.exec(line);
		if (fence) {
			if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && !line.slice(fenceMatch[0].length).trim()) fence = null;
			continue;
		}
		if (fenceMatch) {
			fence = fenceMatch[1];
			continue;
		}
		const kind = KINDS.find((each) => each.opens(line));
		if (!kind) continue;
		const close = lines.indexOf(`</${kind.tag}>`, index + 1);
		if (close < 0) continue;
		const last = kind.end ? kind.end(lines, close) : close;
		if (last === null) continue;
		const from = starts[index];
		const to = starts[last] + lines[last].length;
		const event = kind.parse(line, lines.slice(index + 1, close), text.slice(from, to));
		if (!event) continue;
		if (from > textFrom) segments.push({ kind: "text", text: text.slice(textFrom, from) });
		segments.push(event);
		textFrom = to;
		index = last;
	}
	if (textFrom < text.length) segments.push({ kind: "text", text: text.slice(textFrom) });
	return segments;
}

/**
 * What the user wrote now in `text`, piece by piece: the words around the envelopes, the newest part of each review
 * thread when it is theirs (the rest travelled before), and their artifact message.
 */
export function userOwnWords(text: string): string[] {
	return splitDev3Envelopes(text)
		.flatMap((segment) => {
			// An envelope that did not parse is text to the split: nobody can say whose words are in it.
			if (segment.kind === "text") return /^<(?:reviews>|dev3-)/m.test(segment.text) ? [] : [segment.text];
			if (segment.kind === "artifact-message") return [segment.body];
			if (segment.kind !== "reviews") return [];
			return segment.reviews.flatMap(({ github, comment, replies }) => {
				const last = replies[replies.length - 1];
				if (last) return last.author === "user" ? [last.body] : [];
				return github || comment === null ? [] : [comment];
			});
		})
		.map((each) => each.trim())
		.filter(Boolean);
}

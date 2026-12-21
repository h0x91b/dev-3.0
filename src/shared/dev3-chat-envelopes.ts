/**
 * The dev3 machine envelopes a chat view may meet in a user-role turn's text, split back out for display only.
 *
 * Producers, all in `agent-message-envelope.ts` and `coordinator-board.ts`: `<dev3-ai-message>` (a task's agent, an
 * external sender, a held-batch pointer), `<dev3-pr-status>` (a `dev3 pr watch` event), `<dev3-board>` (the snapshot
 * that rides every delivery to a coordinator) and `<dev3-artifact-message>` (a human writing from an artifact).
 *
 * The split is lossless and strict: an envelope is recognized only as whole lines, outside a fenced code block, with
 * its closing line present and every line in the shape its producer writes. Anything else (an inline mention, a
 * literal example in a fence, a block cut short, an unknown tag) stays text, byte for byte. Nothing here proves who
 * wrote a block: the view decides how much to trust it (`decisions/2026/12/21/harness-chat-dev3-event-rows.md`).
 */

export type Dev3Segment =
	| { kind: "text"; text: string }
	| PrStatusEvent
	| BoardEvent
	| EnvelopeMessageEvent
	| ArtifactMessageEvent;

export type PrNoticeView =
	| { kind: "merged"; ref: string; guidance: string }
	| { kind: "closed"; ref: string }
	| { kind: "ci-passed"; ref: string; sha: string; total: number }
	| { kind: "ci-failed"; ref: string; sha: string; failed: number; total: number; guidance: string }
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
	/** The watches left after this event; null when the block has no watch line. */
	watch: { remaining: string[] } | null;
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
	/** The printed reply command, or why there is none. */
	replyWith?: string;
	replyUnavailable?: string;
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
	[new RegExp(String.raw`^(${PR_TOKEN}) is no longer this branch's open PR; watch ended\.\s*(.*)$`), (m) => ({ kind: "replaced", ref: m[1], guidance: m[2] })],
];

const WATCH_COMMAND = "`dev3 pr watch [^`]*`";
const NEXT_STEP_LINE = new RegExp(
	String.raw`^(?:The PR is finished: do not watch it again\.|After you push a fix or rerun CI, run ${WATCH_COMMAND}; .+|Still waiting for the merge\? Run ${WATCH_COMMAND}\. .+|Run ${WATCH_COMMAND} again if you still need it\.)$`,
);
const WATCH_LINE = /^(?:Watch until (.+) stays active\.|No watch is left\.) Act per your task rules\.$/;
const PULL_URL = /^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+\/pull\/\d{1,9}$/;

function prStatus(inner: string[], raw: string): PrStatusEvent | null {
	const lines = [...inner];
	let watch: PrStatusEvent["watch"] = null;
	const watchMatch = lines.length ? WATCH_LINE.exec(lines[lines.length - 1]) : null;
	if (watchMatch) {
		lines.pop();
		watch = { remaining: watchMatch[1] ? watchMatch[1].split(" and ").map((each) => each.trim()).filter(Boolean) : [] };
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
		const omitted = OMITTED_LINE.exec(line);
		if (omitted) {
			event.omitted = Number(omitted[1]);
			continue;
		}
		section.push(boardRow(line));
	}
	return event;
}

const HEADER_TAGS = ["from-task", "from-title", "from-role", "subject", "reply-with", "reply-unavailable", "message-id"] as const;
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
			: null;
	return {
		kind: "envelope-message",
		raw,
		from,
		...(header.has("subject") ? { subject: header.get("subject") } : {}),
		body: restoreNeutralized(split.body),
		...(header.has("reply-with") ? { replyWith: header.get("reply-with") } : {}),
		...(header.has("reply-unavailable") ? { replyUnavailable: header.get("reply-unavailable") } : {}),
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
}

const KINDS: EnvelopeKind[] = [
	{ tag: "dev3-pr-status", opens: (line) => line === "<dev3-pr-status>", parse: (_open, inner, raw) => prStatus(inner, raw) },
	{ tag: "dev3-board", opens: (line) => BOARD_OPEN.test(line), parse: board },
	{ tag: "dev3-ai-message", opens: (line) => line === "<dev3-ai-message>", parse: (_open, inner, raw) => envelopeMessage(inner, raw) },
	{ tag: "dev3-artifact-message", opens: (line) => line === "<dev3-artifact-message>", parse: (_open, inner, raw) => artifactMessage(inner, raw) },
];

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Cheap gate for the common case: text with no envelope opening at a line start. */
const ANY_OPEN = /(?:^|\n)<dev3-(?:pr-status|board|ai-message|artifact-message)[\s>]/;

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
		const from = starts[index];
		const to = starts[close] + lines[close].length;
		const event = kind.parse(line, lines.slice(index + 1, close), text.slice(from, to));
		if (!event) continue;
		if (from > textFrom) segments.push({ kind: "text", text: text.slice(textFrom, from) });
		segments.push(event);
		textFrom = to;
		index = close;
	}
	if (textFrom < text.length) segments.push({ kind: "text", text: text.slice(textFrom) });
	return segments;
}

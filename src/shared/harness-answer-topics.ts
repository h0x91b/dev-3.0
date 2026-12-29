import type { KnowledgeLevel } from "./user-profile";

/**
 * The hidden line a dev3 Agent answer ends with to name the profile topics it is about, main one first:
 * `<!-- dev3-topics: Backend, Databases -->`. The host takes it out of every text it hands on, live or stored, so no
 * reader but the model ever sees it (`decisions/2026/12/24/profile-level-label-under-answers.md`).
 */
export const MAX_ANSWER_TOPICS = 3;
/** A shorter reply is a status, not an explanation: it gets no label. */
export const MIN_LABELLED_ANSWER_CHARS = 600;

export const ANSWER_TOPICS_RULE =
	"End a reply that explains something with one hidden line naming up to 3 topics from this list it is about, main first: <!-- dev3-topics: Name, Name -->. Leave it out when none fits or the reply is a short status. Never mention it.";

/** A topic of an ended turn's answer, by its id in the profile: no name, so an erased profile leaves none in the ledger. */
export interface HarnessAnswerTopic {
	id: string;
	/** The level the answer was written for; absent: the topic had none. */
	level?: KnowledgeLevel;
	/** The agent recorded the user's level in it while it worked on this answer: the answer shows it to be corrected. */
	guess?: { previous?: KnowledgeLevel; /** The first record ever: it also explains the profile. */ first?: true };
}

/**
 * A `dev3-topics:` line, or a coordinator's `dev3-matter:` one that says where its reply is filed. An unclosed one ends
 * with its line: a cut-off answer must not show it either.
 */
const HIDDEN_LINE = /<!--[ \t]*dev3-(topics?|matter)[ \t]*:([^\n]*?)(?:-->|(?=\n)|$)/gi;
const OPENINGS = ["<!--dev3-topics:", "<!--dev3-matter:"];
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/gm;

/** Whether the text up to `at` leaves a code fence or an inline code span open: there the line is only quoted. */
function insideCode(text: string, at: number): boolean {
	const before = text.slice(0, at);
	let fence = "";
	// Only its own character, at least as many and with nothing after, closes a fence.
	for (const [, marks, rest] of before.matchAll(FENCE)) {
		if (!fence) fence = marks;
		else if (marks[0] === fence[0] && marks.length >= fence.length && !rest.trim()) fence = "";
	}
	if (fence) return true;
	return ((before.slice(before.lastIndexOf("\n") + 1).match(/`+/g)?.length ?? 0) % 2) === 1;
}

/** Where the text ends in the first characters of a hidden line, or -1. */
function cutOffStart(text: string, streaming: boolean): number {
	const at = text.lastIndexOf("<");
	if (at < 0 || text.length - at > 40) return -1;
	const tail = text.slice(at).replace(/[ \t]+/g, "").toLowerCase();
	if (!OPENINGS.some((opening) => opening.startsWith(tail))) return -1;
	// A finished text may really end in "<": only what stands on a line of its own, or opens a comment, is ours.
	const alone = /(?:^|\n)[ \t]*$/.test(text.slice(0, at));
	return streaming || alone || tail.startsWith("<!--") ? at : -1;
}

/**
 * The text without its hidden lines, and what they held. `streaming`: more may come, so anything that could still
 * become one is held back. As a streaming text grows, what it shows only ever grows too. `cutShort`: the length limit
 * ended the text.
 */
function cut(text: string, streaming: boolean, cutShort?: boolean): { text: string; names: string[]; matters: string[] } {
	const names: string[] = [];
	const matters: string[] = [];
	if (!text.includes("<")) return { text, names, matters };
	let shown = "";
	let from = 0;
	for (const match of text.matchAll(HIDDEN_LINE)) {
		const end = match.index + match[0].length;
		if (insideCode(text, match.index)) {
			if (text.slice(end).trim()) continue;
			// Last thing in an open fence: quoted if the fence goes on, else named by a model that never closed it.
			if (streaming) return { text: shown + text.slice(from, match.index), names, matters };
			if (cutShort) continue;
		}
		const [line, kind, body] = match;
		const matter = kind.toLowerCase() === "matter";
		if (matter) {
			const lead = /[^\n]*$/.exec(shown + text.slice(from, match.index))?.[0] ?? "";
			const alone = /^ {0,3}$/.test(lead);
			// Only one that ends the text files the reply. Alone on its line it is hidden anyway; else, or in indented code, it is quoted.
			const after = text.slice(end).replace(HIDDEN_LINE, "");
			// While it streams, a half-written hidden line may still follow.
			const next = streaming ? cutOffStart(after, true) : -1;
			const last = !(next < 0 ? after : after.slice(0, next)).trim();
			if (!alone && (!lead.trim() || !last)) continue;
			if (!alone && streaming) return { text: shown + text.slice(from, match.index), names, matters };
			if (last && line.endsWith("-->")) matters.push(body.trim());
		} else if (line.endsWith("-->")) names.push(...body.split(/[,;]/).map((name) => name.trim()).filter(Boolean));
		shown += text.slice(from, match.index);
		from = end;
	}
	const rest = text.slice(from);
	const start = cutOffStart(rest, streaming);
	const open = start >= 0 && cutShort && insideCode(text, from + start) ? -1 : start;
	return { text: shown + (open < 0 ? rest : rest.slice(0, open)), names, matters };
}

/** A finished text without its hidden lines; one that has none comes back as it is. */
export function withoutTopicLine(text: string, cutShort?: boolean): string {
	const { text: shown } = cut(text, false, cutShort);
	return shown === text ? text : shown.trimEnd();
}

/** The names a finished text's topic lines hold, as the model wrote them. */
export const namedTopics = (text: string): string[] => cut(text, false).names;

/** Where a reply's `dev3-matter:` line files it. `next` is as the model wrote it: the host checks it. */
export type AnswerMatter = { kind: "note" } | { kind: "topic"; id: string; next: string } | { kind: "new"; title: string; next: string };

/** What a finished text's last `dev3-matter:` line says; undefined with none, or one that cannot be read. */
export function answerMatter(text: string, cutShort?: boolean): AnswerMatter | undefined {
	const { matters } = cut(text, false, cutShort);
	const body = matters[matters.length - 1];
	if (!body) return undefined;
	if (/^note$/i.test(body)) return { kind: "note" };
	const started = /^new\s+["“](.+)["”]\s*;\s*(\w+)$/i.exec(body);
	if (started) return { kind: "new", title: started[1].replace(/\s+/g, " ").trim(), next: started[2].toLowerCase() };
	const named = /^(d-[\w-]+)\s*;\s*(\w+)$/i.exec(body);
	return named ? { kind: "topic", id: named[1], next: named[2].toLowerCase() } : undefined;
}

/** One text as it streams: takes the model's deltas and gives back the ones to show. */
export class TopicLineFilter {
	private written = "";
	private shown = 0;

	add(delta: string): string {
		this.written += delta;
		return this.show(true);
	}

	/** The text is over: what was held back in case it became a topic line, and did not. */
	end(): string {
		return this.show(false);
	}

	private show(streaming: boolean): string {
		const { text } = cut(this.written, streaming);
		const fresh = text.slice(this.shown);
		this.shown = Math.max(this.shown, text.length);
		return fresh;
	}
}

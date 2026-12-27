/**
 * Quote blocks in the user's own chat messages: the lines between two lines that hold only `"""`, or only `!!!`.
 * Display only: the stored text and what the model gets keep the marks (`decisions/2026/12/27/user-quote-blocks.md`).
 */
export interface UserTextPiece {
	kind: "text" | "quote";
	/** The lines as typed, a quote's without its marks. */
	text: string;
	/** The mark line's own characters, on a quote. */
	mark?: '"""' | "!!!";
	/** Its lines in the message, marks included: `end` is past the last one. */
	start: number;
	end: number;
}

const MARK = /^[ \t]*("""|!!!)[ \t]*\r?$/;
const FENCE = /^[ \t]*(`{3,})[^`]*$/;

/**
 * The message as text and closed quote blocks, in order. An unclosed mark is text, and so is an empty block. Nothing is
 * read inside a ``` fence; one that never closes runs to the end, as in Markdown.
 */
export function splitUserText(text: string): UserTextPiece[] {
	const lines = text.split("\n");
	const pieces: UserTextPiece[] = [];
	const add = (kind: UserTextPiece["kind"], start: number, end: number, mark?: UserTextPiece["mark"]) =>
		pieces.push({ kind, text: (mark ? lines.slice(start + 1, end - 1) : lines.slice(start, end)).join("\n"), ...(mark ? { mark } : {}), start, end });
	if (!text.includes('"""') && !text.includes("!!!")) {
		add("text", 0, lines.length);
		return pieces;
	}
	let from = 0;
	let fence = "";
	/** Marks with no line left to close them: a long message is not read again for each. */
	const unclosed = new Set<string>();
	for (let at = 0; at < lines.length; at++) {
		const run = FENCE.exec(lines[at])?.[1];
		if (fence) {
			if (run && run.length >= fence.length && lines[at].trim() === run) fence = "";
			continue;
		}
		if (run) {
			fence = run;
			continue;
		}
		const mark = MARK.exec(lines[at])?.[1] as UserTextPiece["mark"];
		if (!mark || unclosed.has(mark)) continue;
		let close = at + 1;
		while (close < lines.length && MARK.exec(lines[close])?.[1] !== mark) close++;
		if (close === lines.length) {
			unclosed.add(mark);
			continue;
		}
		if (lines.slice(at + 1, close).some((line) => line.trim())) {
			if (at > from) add("text", from, at);
			add("quote", at, close + 1, mark);
			from = close + 1;
		}
		at = close;
	}
	if (from < lines.length) add("text", from, lines.length);
	return pieces;
}

/** The message as the reader sees it, for a search or a one-line preview: the marks of its quote blocks left out. */
export function userTextWithoutMarks(text: string): string {
	const pieces = splitUserText(text);
	return pieces.some((piece) => piece.kind === "quote") ? pieces.map((piece) => piece.text).join("\n") : text;
}

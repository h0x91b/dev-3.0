/**
 * How Codex frames the answer to its own async question: `> <title>`, a blank line, the answer. Read by the Codex
 * hook and by the reader of words typed in a terminal.
 */

/** A question's title as Codex quotes it back: one line, at most 512 bytes. */
export function framedQuestionTitle(title: string): string {
	let prefix = "";
	for (const character of title) {
		if (Buffer.byteLength(prefix + character, "utf8") > 512) break;
		prefix += character;
	}
	return prefix.replace(/[\r\n]/g, " ");
}

/** The quoted title of a submitted answer; undefined for any other text. */
export function answeredQuestionTitle(prompt: string): string | undefined {
	return /^> ([^\n]*)\n\n/.exec(prompt)?.[1];
}

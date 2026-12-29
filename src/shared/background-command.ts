import { redactSecrets } from "./redact-secrets";
import { visibleApprovalText } from "./visible-text";

const TITLE_CHARS = 100;
/** Fallbacks are lines too, never a script. */
const GIST_CHARS = 200;
const NAME_SOURCE_CHARS = 8_000;

const oneLine = (text: string, max: number): string => {
	const line = visibleApprovalText(redactSecrets(text.slice(0, NAME_SOURCE_CHARS)).replace(/\s+/g, " ").trim());
	const chars = [...line];
	return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : line;
};

/** What the agent says a background command is for, as one line of plain text; undefined when it said nothing. */
export function commandTitle(value: unknown): string | undefined {
	return typeof value === "string" ? oneLine(value, TITLE_CHARS) || undefined : undefined;
}

/** The first index from `from` on where `stop` holds outside quotes and brackets, or the end. */
function outside(text: string, from: number, stop: (at: number) => boolean): number {
	const inside: string[] = [];
	for (let at = from; at < text.length; at++) {
		const ch = text[at];
		const top = inside[inside.length - 1];
		if (!top && stop(at)) return at;
		if (ch === "\\" && top !== "'") at++;
		else if (top === "'" || ch === top) {
			if (ch === top) inside.pop();
		} else if (ch === "`" || (top !== '"' && (ch === "'" || ch === '"'))) inside.push(ch);
		else if (ch === "(" && (top !== '"' || text[at - 1] === "$")) inside.push(")");
	}
	return text.length;
}

const SEPARATOR = /(?:&&|\|\||;|\n)/y;
const ASSIGNMENT = /[A-Za-z_]\w*\+?=/y;
/** They prepare the shell for the command and say nothing of it. */
const SETUP = /(?:export|cd|set|unset|source|\.)(?=\s|$)/y;

const matchAt = (pattern: RegExp, text: string, at: number): string | null => {
	pattern.lastIndex = at;
	return pattern.exec(text)?.[0] ?? null;
};
const separatorAt = (text: string, at: number) => matchAt(SEPARATOR, text, at);

/** A command without the comments, `export`, `cd` and assignments it starts with; the whole of it when it is nothing else. */
export function commandGist(command: string): string {
	const text = command.slice(0, NAME_SOURCE_CHARS);
	let at = 0;
	const skipStatement = () => {
		at = outside(text, at, (index) => separatorAt(text, index) !== null);
		const separator = separatorAt(text, at) ?? "";
		at += separator.length;
		// `cd x || exit 1`: what follows a failed setup is setup too.
		if (separator === "||") skipStatement();
	};
	while (at < text.length) {
		if (/\s/.test(text[at])) at++;
		else if (text[at] === "#") at = text.indexOf("\n", at) + 1 || text.length;
		else if (matchAt(ASSIGNMENT, text, at)) {
			at = outside(text, at, (index) => /\s/.test(text[index]) || separatorAt(text, index) !== null);
			while (text[at] === " " || text[at] === "\t") at++;
			at += separatorAt(text, at)?.length ?? 0;
		} else if (matchAt(SETUP, text, at)) skipStatement();
		else break;
	}
	return oneLine(text.slice(at).replace(/\\\n/g, " "), GIST_CHARS) || oneLine(text, GIST_CHARS) || "bash";
}

/** How a background command is called wherever it is named: by the agent's title, or by what it runs. */
export const commandName = ({ title, command }: { title?: string; command: string }): string => title ?? commandGist(command);

/**
 * The permission menu as the terminal shows it: for the reader only, never to match or answer a request. Copied whole,
 * because the command inside it is the agent's own text and could imitate a warning if dev3 picked lines out.
 */
import { visibleApprovalText } from "../../shared/visible-text";

/** `none`: the screen was read and shows no menu at all. `unreadable`: anything dev3 cannot be sure of. */
export type PromptScreen = { kind: "menu"; text: string } | { kind: "none" } | { kind: "unreadable" };

const RULE = /^[\s─━╌]*[─━]{20,}[\s─━╌]*$/;
const DASHES = /^\s*╌{20,}\s*$/;
const FIRST_CHOICE = /^\s*[❯›>]?\s*1\.\s+Yes\b/;

const squeezed = (text: string) => text.replace(/[\s│]/g, "");

/** The menu's own margin goes, on every line alike. */
function dedented(block: string): string {
	const lines = block.replace(/^(?:\s*\n)+/, "").trimEnd().split("\n");
	const margin = Math.min(...lines.filter(Boolean).map((line) => line.length - line.trimStart().length));
	return lines.map((line) => line.slice(margin)).join("\n");
}

function lastIndex(lines: string[], matches: (line: string) => boolean): number {
	for (let index = lines.length - 1; index >= 0; index--) if (matches(lines[index])) return index;
	return -1;
}

export function readPromptScreen(captured: string, subject: string | null): PromptScreen {
	const lines = captured.split("\n").map((line) => line.trimEnd());
	const choice = lastIndex(lines, (line) => FIRST_CHOICE.test(line));
	if (choice < 0) return { kind: "none" };
	const top = lastIndex(lines.slice(0, choice), (line) => RULE.test(line));
	if (top < 0 || !subject) return { kind: "unreadable" };
	const block = lines.slice(top + 1).filter((line) => !DASHES.test(line)).map((line) => line.replace(/^( {0,2})│ ?/, "$1")).join("\n");
	if (!squeezed(block).includes(squeezed(subject))) return { kind: "unreadable" };
	return { kind: "menu", text: visibleApprovalText(dedented(block)) };
}

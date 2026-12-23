/**
 * What an agent's input box holds, read off a captured screen (`capture-pane -e`). Used right before dev3 types a
 * user's message there. Claude Code's and Codex's boxes are known; any other screen is `unknown`, never a guess.
 */
import { dropFaintText, stripTerminalEscapes } from "./task-peek";

/** `prompt`: a menu or a yes/no question waits there, so text and Enter would answer it. */
export type TerminalInputBox = "prompt" | "draft" | "empty" | "unknown";

const GLYPH = /^[❯›>]/;
const RULE = /^[╭┌]?[─━]{8,}/;
const OPTION = /^\d+[.)]\s/;
const QUESTION = /\[y\/n\]|\(y\/n\)|\besc to cancel\b|\benter to (?:confirm|select|submit)\b/i;
/** Codex draws no line above its box, so only a `›` this close to the bottom is one. */
const CODEX_ROWS_BELOW = 6;
const MENU_REACH = 8;

export function readTerminalInputBox(screen: string): TerminalInputBox {
	const rows = stripTerminalEscapes(dropFaintText(screen))
		.split("\n")
		.map((row) => row.replace(/^[\s│┃|]+|[\s│┃|]+$/g, ""))
		.filter(Boolean);
	const at = rows.map((row) => GLYPH.test(row)).lastIndexOf(true);
	if (at >= 0) {
		const content = rows[at].slice(1).trim();
		const around = [...rows.slice(Math.max(0, at - MENU_REACH), at), ...rows.slice(at + 1, at + 1 + MENU_REACH)];
		const boxed = RULE.test(rows[at - 1] ?? "") || (rows[at].startsWith("›") && rows.length - at <= CODEX_ROWS_BELOW);
		if (OPTION.test(content) && around.some((row) => OPTION.test(row))) return "prompt";
		// One leftover character is the drawn cursor over a faint suggestion, not a draft.
		if (boxed) return content.length > 1 ? "draft" : "empty";
	}
	return rows.slice(-MENU_REACH).some((row) => QUESTION.test(row)) ? "prompt" : "unknown";
}

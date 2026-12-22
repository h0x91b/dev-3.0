/**
 * Text written by others (task titles, column names, reasons, memos) as one plain line for a model: no controls or
 * bidi marks, and no `<`/`>` a parser could read as a dev3 block boundary, so a title cannot close `<dev3-board>` or
 * forge a `<dev3-ai-message>`. Canonical `<seq:N>` / `<pr:N>` refs stay whole: they are links, not markup.
 */
import { QUALIFIER } from "./task-refs";

/* eslint-disable no-control-regex */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const REF = new RegExp(String.raw`<(?:seq|pr):(?:${QUALIFIER}\/)?\d{1,9}>`, "gi");

function neutralize(text: string): string {
	return text.replace(/</g, "‹").replace(/>/g, "›");
}

export function plainText(raw: unknown, max: number): string {
	const flat = String(raw ?? "").replace(CONTROLS, " ").replace(/\s+/g, " ").trim();
	let text = "";
	let at = 0;
	for (const ref of flat.matchAll(REF)) {
		text += neutralize(flat.slice(at, ref.index)) + ref[0];
		at = (ref.index ?? 0) + ref[0].length;
	}
	text += neutralize(flat.slice(at));
	if (text.length <= max) return text;
	let cut = text.slice(0, max - 1);
	// Every `<` left is a ref's: never end on half of one.
	if (cut.lastIndexOf("<") > cut.lastIndexOf(">")) cut = cut.slice(0, cut.lastIndexOf("<"));
	return `${cut.trimEnd()}…`;
}

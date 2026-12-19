/**
 * Text the user pasted as chips (A2). The host, never the renderer, builds the prompt: the typed text, then each
 * paste under a short header, fenced longer than any backtick run inside it, so a paste can never close its own
 * fence. Each piece's length and hash go into the turn's `run-start`; `user-parts.ts` splits a stored message back
 * only where every piece matches that record.
 */
import { MAX_MESSAGE_CHARS, MAX_PROMPT_PASTES, PROMPT_SEPARATOR, pastedPiece } from "../../shared/harness-conversation";
import { inboxTextHash } from "./inbox";
import type { PromptPiece } from "./ledger";

/** The pasted texts as sent over RPC; throws a message the composer can show. */
export function checkPromptPastes(pastes: unknown): string[] {
	if (pastes === undefined || pastes === null) return [];
	if (!Array.isArray(pastes)) throw new Error("Pasted text is malformed");
	if (pastes.length > MAX_PROMPT_PASTES) throw new Error(`A message takes at most ${MAX_PROMPT_PASTES} pasted texts`);
	let total = 0;
	for (const paste of pastes) {
		if (typeof paste !== "string") throw new Error("Pasted text is malformed");
		// Counted before anything scans it: a crafted huge string is refused by its length alone.
		total += paste.length;
		if (total > MAX_MESSAGE_CHARS) throw new Error(`A message is limited to ${MAX_MESSAGE_CHARS} characters`);
		if (!paste.trim()) throw new Error("A pasted text is empty");
	}
	return pastes;
}

/** The paste inside a piece `pastedPiece` built: called only on a piece whose hash matched the record. */
export function pastedBody(piece: string): string {
	const header = piece.indexOf("\n");
	const fenceEnd = piece.indexOf("\n", header + 1);
	const fence = fenceEnd - header - 1;
	return piece.slice(fenceEnd + 1, piece.length - fence - 1);
}

/** The prompt for `typed` (already trimmed) and `pastes`, with the pieces `run-start` records. */
export function composePrompt(typed: string, pastes: readonly string[]): { prompt: string; pieces: PromptPiece[] } {
	const texts = [...(typed ? [{ kind: "text" as const, text: typed }] : []), ...pastes.map((paste) => ({ kind: "pasted" as const, text: pastedPiece(paste) }))];
	return {
		prompt: texts.map((piece) => piece.text).join(PROMPT_SEPARATOR),
		pieces: texts.map((piece) => ({ kind: piece.kind, chars: piece.text.length, sha256: inboxTextHash(piece.text) })),
	};
}

/**
 * What went wrong in an extension's agent part, and what dev3 makes of it
 * (`decisions/2026/12/29/a-broken-extension-is-paused.md`).
 */
export type ExtensionFaultKind =
	/** It threw while loading, or is not the code the user agreed to. */
	| "load"
	| "load-timeout"
	/** A hook threw, or did not answer in time. */
	| "hook"
	| "hook-timeout"
	/** A hook would have lost the user's words, dev3's instructions, or a readable history: dev3 kept its own. */
	| "refused-change"
	/** One tool or command could not be added; the rest of the extension runs. */
	| "tool-left-out"
	/** A tool answered with something dev3 could not read. */
	| "bad-result";

/** A hook may fail for a reason that passes; one that failed this often in a chat is paused there. */
export const EXTENSION_FAULTS_TO_PAUSE = 3;

export const pausesAtOnce = (kind: ExtensionFaultKind): boolean => kind === "load" || kind === "load-timeout";

/** A tool's fault is the agent's to see in its call: it never pauses the extension. */
export const countsToPause = (kind: ExtensionFaultKind): boolean => kind !== "tool-left-out" && kind !== "bad-result";

/** An extension this chat goes on without, or without one of its tools. */
export interface ChatExtensionFault {
	id: string;
	name: string;
	kind: ExtensionFaultKind;
	why: string;
	paused: boolean;
	at: string;
}

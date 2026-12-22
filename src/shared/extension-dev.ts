import type { ExtensionFailureEvent } from "./extension-failures";

/** What `dev3 extension dev` prints: one object per line with `--json`, a sentence otherwise. */
export const EXTENSION_DEV_VERB = "__extension-dev-host";

/**
 * - `ok`: the plugin runs and, when the extension has a board view, that view was drawn.
 * - `failed`: a window reported a failure of this code.
 * - `invalid` / `incompatible`: the folder was refused before any window saw it.
 * - `unsupported`: agent part only, which this command does not run.
 * - `timeout`: a window was open and none of the above happened in time.
 * - `superseded`: the files changed again before the outcome was known.
 */
export type ExtensionDevResult = "ok" | "failed" | "invalid" | "incompatible" | "unsupported" | "timeout" | "superseded";

export interface ExtensionDevOutcome {
	event: "outcome";
	/** Counts the versions of the folder this run has seen, from 1. */
	revision: number;
	result: ExtensionDevResult;
	extensionId: string | null;
	codeHash: string | null;
	reason?: string;
	failure?: ExtensionFailureEvent;
	rendered?: string[];
	/** Declared items nothing has drawn: dev3 conversation items always, further board views until they are picked. */
	notRendered?: string[];
	/** The manifest names `agent.js`, which this command never runs. */
	agentNotRun?: true;
}

export type ExtensionDevEvent =
	| { event: "ready"; url: string; status: string; root: string; watching: string }
	| { event: "waiting"; reason: string }
	| ExtensionDevOutcome
	/** Something broke after the outcome, e.g. a click handler dev3 calls. */
	| { event: "failure"; revision: number; extensionId: string; failure: ExtensionFailureEvent };

/** The part of a stack that names the extension's own file. */
function bundleFrames(stack: string | undefined): string[] {
	return (stack ?? "").split("\n").map((line) => line.trim()).filter((line) => /index\.js:\d+/.test(line)).slice(0, 5);
}

function failureLines(failure: ExtensionFailureEvent): string[] {
	const where = failure.itemId ? ` in ${failure.itemId}` : "";
	return [`  ${failure.kind} failure${where}: ${failure.message}`, ...bundleFrames(failure.stack).map((frame) => `    ${frame}`)];
}

function outcomeLines(outcome: ExtensionDevOutcome): string[] {
	const lines = [`#${outcome.revision} ${outcome.result}${outcome.extensionId ? ` ${outcome.extensionId}` : ""}${outcome.codeHash ? ` (${outcome.codeHash.slice(0, 8)})` : ""}`];
	if (outcome.reason) lines.push(`  ${outcome.reason}`);
	if (outcome.failure) lines.push(...failureLines(outcome.failure));
	if (outcome.result === "ok" && outcome.notRendered?.length) lines.push(`  not drawn, so not checked: ${outcome.notRendered.join(", ")}`);
	if (outcome.agentNotRun) lines.push("  agent.js is not run here, so not checked");
	return lines;
}

export function formatExtensionDevEvent(event: ExtensionDevEvent, json: boolean): string {
	if (json) return `${JSON.stringify(event)}\n`;
	const lines = ((): string[] => {
		switch (event.event) {
			case "ready":
				return [`Watching ${event.watching}`, `Open     ${event.url}`, `Status   ${event.status}`, `Data     ${event.root} (removed on exit)`, "Ctrl-C stops it.", ""];
			case "waiting":
				return [`waiting: ${event.reason}`];
			case "outcome":
				return outcomeLines(event);
			case "failure":
				return [`#${event.revision} later failure ${event.extensionId}`, ...failureLines(event.failure)];
		}
	})();
	return `${lines.join("\n")}\n`;
}

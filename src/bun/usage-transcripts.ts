import { open } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { claudeTranscriptBilling, codexRolloutBilling, type UsageBilling } from "../shared/agent-billing";
import { beginCodexRollout, foldClaudeEntry, foldCodexEntry, type UsageState } from "./rpc-handlers/agent-usage-parse";

const READ_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

/** Parse in short slices so a caller on the host thread keeps answering. */
const SLICE_MS = 20;
let sliceStartedAt = performance.now();

async function yieldToEventLoop(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
	sliceStartedAt = performance.now();
}

/** Whole lines, about 1 MB of them at a time: a transcript can be larger than any string may be. */
export async function* transcriptText(file: string, readBytes = READ_BYTES): AsyncGenerator<string> {
	const handle = await open(file, "r");
	try {
		let pending: Buffer[] = [];
		for (;;) {
			const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(readBytes), 0, readBytes, null);
			if (bytesRead === 0) break;
			const chunk = buffer.subarray(0, bytesRead);
			const end = chunk.lastIndexOf(NEWLINE) + 1;
			if (end === 0) { pending.push(chunk); continue; }
			yield Buffer.concat([...pending, chunk.subarray(0, end)]).toString("utf8");
			pending = end < bytesRead ? [chunk.subarray(end)] : [];
		}
		if (pending.length > 0) yield Buffer.concat(pending).toString("utf8");
	} finally {
		await handle.close();
	}
}

/** How one agent's transcripts are folded. */
export interface TranscriptFormat {
	fold: (state: UsageState, entry: unknown) => void;
	/** Only a line holding one of these can carry usage; the rest are not parsed. */
	markers: readonly string[];
	billing: (text: string) => UsageBilling | undefined;
	/** Prepares the state for a file, given the billing its own text proves. */
	begin: (state: UsageState, file: string, own: UsageBilling | undefined) => void | Promise<void>;
}

async function transcriptBilling(file: string, billing: TranscriptFormat["billing"]): Promise<UsageBilling | undefined> {
	for await (const text of transcriptText(file)) {
		const found = billing(text);
		if (found) return found;
	}
	return undefined;
}

/** Folds one transcript. `onProgress` runs between pieces, and may empty `state.records` and `state.superseded`. */
export async function foldTranscript(file: string, state: UsageState, format: TranscriptFormat, onProgress?: () => void): Promise<void> {
	await format.begin(state, file, await transcriptBilling(file, format.billing));
	for await (const text of transcriptText(file)) {
		for (let start = 0; start < text.length;) {
			const newline = text.indexOf("\n", start);
			const end = newline === -1 ? text.length : newline;
			const line = text.slice(start, end);
			start = end + 1;
			if (format.markers.some((marker) => line.includes(marker))) {
				try {
					format.fold(state, JSON.parse(line));
				} catch {
					// tolerate a truncated / partially-written last line
				}
			}
			if (performance.now() - sliceStartedAt >= SLICE_MS) await yieldToEventLoop();
		}
		onProgress?.();
	}
}

export const SESSION_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function sessionOf(path: string): string | undefined {
	return basename(path).match(SESSION_UUID)?.[0];
}

/** A subagent transcript sits in `<session>/subagents/`; the session's own file holds the login evidence. */
export function claudeParentTranscript(file: string): string | null {
	for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
		if (basename(dir) === "subagents") return `${dirname(dir)}.jsonl`;
	}
	return null;
}

/** Whether a Claude transcript, or the session a subagent belongs to, ran in a dev3 API-profile pane. */
export function launchedOnApiKey(file: string, apiKeySessions: ReadonlySet<string>): boolean {
	const session = sessionOf(claudeParentTranscript(file) ?? file);
	return !!session && apiKeySessions.has(session);
}

/**
 * Stamps each Claude file with the billing its own session proves; parents are read once per scan.
 * An API key leaves no trace in the log, so a conversation dev3 launched on an API profile is `api`.
 */
export function claudeFormat(apiKeySessions: ReadonlySet<string> = new Set()): TranscriptFormat {
	const parents = new Map<string, UsageBilling | undefined>();
	return {
		fold: foldClaudeEntry,
		markers: ["\"assistant\""],
		billing: claudeTranscriptBilling,
		begin: async (state, file, own) => {
			const parent = claudeParentTranscript(file);
			if (!own && parent && !parents.has(parent)) {
				parents.set(parent, await transcriptBilling(parent, claudeTranscriptBilling).catch(() => undefined /* parent pruned: unknown */));
			}
			state.fileBilling = own ?? (parent ? parents.get(parent) : undefined) ?? (launchedOnApiKey(file, apiKeySessions) ? "api" : undefined);
		},
	};
}

export const CODEX_FORMAT: TranscriptFormat = {
	fold: foldCodexEntry,
	markers: ["\"session_meta\"", "\"turn_context\"", "\"token_usage_record\"", "\"token_count\""],
	billing: codexRolloutBilling,
	begin: (state, _file, own) => {
		beginCodexRollout(state);
		state.fileBilling = own;
	},
};

/**
 * Reads a harness task's conversation from pi's session file on the main thread, without pi.
 * The session is a tree; the conversation is the path from the newest entry back to the root.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";

interface SessionEntry {
	type: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string;
	message?: {
		role?: string;
		content?: unknown;
		provider?: string;
		model?: string;
		stopReason?: string;
		errorMessage?: string;
	};
}

/** pi names the file `<timestamp>_<sessionId>.jsonl`; the newest wins if there are several. */
export function findHarnessSessionFile(dir: string, sessionId: string): string | null {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return null;
	}
	const matches = names.filter((name) => name.endsWith(`_${sessionId}.jsonl`)).sort();
	return matches.length > 0 ? join(dir, matches[matches.length - 1]) : null;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n\n");
}

function parseEntries(path: string): SessionEntry[] {
	const entries: SessionEntry[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const entry = JSON.parse(line) as SessionEntry;
			if (entry && typeof entry.type === "string") entries.push(entry);
		} catch {
			// A torn last line: the write in progress, or a crash mid-write.
		}
	}
	return entries;
}

/** Text-only user and assistant messages on the active branch, oldest first. */
export function readHarnessTranscript(dir: string, sessionId: string): HarnessTranscriptMessage[] {
	const file = findHarnessSessionFile(dir, sessionId);
	if (!file) return [];
	const byId = new Map<string, SessionEntry>();
	let leaf: SessionEntry | undefined;
	for (const entry of parseEntries(file)) {
		if (typeof entry.id !== "string") continue;
		byId.set(entry.id, entry);
		leaf = entry;
	}
	const path: SessionEntry[] = [];
	const seen = new Set<string>();
	for (let entry = leaf; entry?.id && !seen.has(entry.id); entry = entry.parentId ? byId.get(entry.parentId) : undefined) {
		seen.add(entry.id);
		path.push(entry);
	}
	const messages: HarnessTranscriptMessage[] = [];
	for (const entry of path.reverse()) {
		const { message } = entry;
		if (entry.type !== "message" || (message?.role !== "user" && message?.role !== "assistant")) continue;
		const text = textOf(message.content);
		const failed = message.stopReason === "error" || message.stopReason === "aborted";
		// Tool-call-only assistant messages carry no text; H3 renders them as cards.
		if (!text && !failed) continue;
		messages.push({
			id: entry.id as string,
			role: message.role,
			text,
			at: entry.timestamp ?? "",
			...(message.role === "assistant" && message.provider && message.model ? { model: `${message.provider}/${message.model}` } : {}),
			...(failed ? { error: message.errorMessage || message.stopReason } : {}),
		});
	}
	return messages;
}

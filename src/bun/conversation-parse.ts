import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import {
	detectConversationSource,
	parseConversation,
	type ParseConversationOptions,
} from "../shared/conversation-parsers";
import type { ConversationSource, ParsedConversation } from "../shared/conversation-model";
import { DEFAULT_DUMP_BUDGET, projectConversationForDump, type DumpBudget } from "../shared/conversation-dump";
import { atomicWriteFile } from "./atomic-write";
import { transcriptFilesForWorktree } from "./conversation-search";
import { readTranscriptWindow, transcriptWindowWarning, TRANSCRIPT_READ_BUDGET_BYTES } from "./transcript-window";

/**
 * Filesystem layer over the pure transcript parsers: find a worktree's native
 * transcripts, read them, and write the parsed JSON out.
 *
 * Dumps live in the task's own container directory, next to the `logs/` and
 * `diffs/` it already owns: `<worktrees>/<slug>/<taskShortId>/conversations/`.
 * That directory outlives the worktree — teardown removes only `worktree/`, never
 * its parent — so a completed task keeps its parsed conversations while a task
 * with many agents and compactions keeps its files scoped to itself. A new
 * subdirectory of a directory dev3 already owns is additive: nothing is renamed
 * or rewritten (see the on-disk invariants in AGENTS.md).
 */

/** Locator kinds the parser layer understands. Gemini is discovered but not parsed yet. */
const PARSEABLE_KINDS = new Set<string>(["claude", "codex", "cursor"]);

export interface ParsedTranscript {
	conversation: ParsedConversation;
	/** File mtime, so callers can order sessions newest-first. */
	mtimeMs: number;
}

/** Parse one transcript file. Source is sniffed from the content when not given. */
export function parseTranscriptFile(
	path: string,
	source?: ConversationSource,
	options?: ParseConversationOptions,
	readBudgetBytes: number = TRANSCRIPT_READ_BUDGET_BYTES,
): ParsedConversation | null {
	let window: ReturnType<typeof readTranscriptWindow>;
	try {
		window = readTranscriptWindow(path, readBudgetBytes);
	} catch {
		return null;
	}
	const resolved = source ?? detectConversationSource(window.text);
	if (!resolved) return null;
	const parsed = parseConversation(resolved, window.text, path, options);
	const warning = transcriptWindowWarning(window);
	if (!warning) return parsed;
	return { ...parsed, fidelity: { level: "partial", warnings: [warning, ...parsed.fidelity.warnings] } };
}

const SESSION_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Does this transcript belong to one of `sessionIds`? Every store puts the id in
 * the file name. Null keeps everything: the folder is the task's own.
 */
export function transcriptInSessions(path: string, sessionIds: readonly string[] | null | undefined): boolean {
	if (!sessionIds) return true;
	const id = path.slice(path.lastIndexOf("/") + 1).match(SESSION_UUID)?.[0]?.toLowerCase();
	return !!id && sessionIds.some((known) => known.toLowerCase() === id);
}

/** Limits a scan of a folder other tasks share to this task's own sessions (`task-sessions.ts`). */
interface SessionScope {
	sessionIds?: readonly string[] | null;
}

/** Every parseable conversation belonging to one worktree, newest file first. */
export function parseWorktreeConversations(
	worktreePath: string,
	options: ParseConversationOptions & { home?: string } & SessionScope = {},
): ParsedTranscript[] {
	const home = options.home ?? homedir();
	const parsed: ParsedTranscript[] = [];

	for (const file of transcriptFilesForWorktree(worktreePath, home)) {
		if (!PARSEABLE_KINDS.has(file.kind) || !transcriptInSessions(file.path, options.sessionIds)) continue;
		const conversation = parseTranscriptFile(file.path, file.kind as ConversationSource, options);
		if (!conversation) continue;
		let mtimeMs = 0;
		try {
			mtimeMs = statSync(file.path).mtimeMs;
		} catch {
			// A transcript that vanished mid-scan still parsed; order it last.
		}
		parsed.push({ conversation, mtimeMs });
	}

	return parsed.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** A transcript file as seen by `stat`, before anything reads its contents. */
export interface TranscriptFingerprint {
	path: string;
	size: number;
	mtimeMs: number;
}

export interface NewestTranscript extends ParsedTranscript {
	fingerprint: TranscriptFingerprint;
}

/**
 * The worktree's newest parseable conversation, reading as few files as possible:
 * candidates are ordered by `stat` and parsed newest-first until one parses, so
 * the usual cost is one file rather than every session the task ever had.
 */
export function newestWorktreeConversation(
	worktreePath: string,
	options: ParseConversationOptions & SessionScope & { home?: string; unchanged?: (fingerprint: TranscriptFingerprint) => boolean } = {},
): NewestTranscript | "unchanged" | null {
	const home = options.home ?? homedir();
	const candidates: { kind: ConversationSource; fingerprint: TranscriptFingerprint }[] = [];
	for (const file of transcriptFilesForWorktree(worktreePath, home)) {
		if (!PARSEABLE_KINDS.has(file.kind) || !transcriptInSessions(file.path, options.sessionIds)) continue;
		try {
			const stat = statSync(file.path);
			candidates.push({ kind: file.kind as ConversationSource, fingerprint: { path: file.path, size: stat.size, mtimeMs: stat.mtimeMs } });
		} catch {
			// Vanished between discovery and stat: nothing to parse.
		}
	}
	candidates.sort((a, b) => b.fingerprint.mtimeMs - a.fingerprint.mtimeMs);

	for (const [index, { kind, fingerprint }] of candidates.entries()) {
		if (index === 0 && options.unchanged?.(fingerprint)) return "unchanged";
		const conversation = parseTranscriptFile(fingerprint.path, kind, options);
		if (conversation) return { conversation, mtimeMs: fingerprint.mtimeMs, fingerprint };
	}
	return null;
}

/** The task container directory that holds `worktree/`, `logs/`, `diffs/`; harness tasks sit under `harness-worktrees`. */
export function taskContainerDir(dev3Home: string, projectSlug: string, taskShortId: string, rootName: "worktrees" | "harness-worktrees" = "worktrees"): string {
	return `${dev3Home}/${rootName}/${projectSlug}/${taskShortId}`;
}

/** Where one task's parsed conversations are kept. */
export function conversationDumpDir(taskContainer: string): string {
	return `${taskContainer}/conversations`;
}

/** Filename for one dump. The directory is already per-task, so agent + session
 *  is enough to keep every agent and every compaction of a task side by side. */
export function conversationDumpName(conversation: ParsedConversation): string {
	const session = conversation.sessionId ?? "no-session";
	return `${conversation.source}-${session}.json`;
}

export interface WriteDumpOptions {
	budget?: DumpBudget;
	/** Keep everything, at full length — format archaeology, not a normal dump. */
	verbatim?: boolean;
	/** Write the JSON on one line. Indentation costs ~16% of the file, but a dump
	 *  a human opens to read is worth that, so indenting is the default. */
	compact?: boolean;
}

/**
 * Write one conversation's dump. By default this writes the *projection*
 * (see conversation-dump.ts): duplicates omitted, session bookkeeping collapsed
 * to counts, payloads truncated per role.
 */
export async function writeConversationDump(
	dir: string,
	fileName: string,
	conversation: ParsedConversation,
	options: WriteDumpOptions = {},
): Promise<string> {
	mkdirSync(dir, { recursive: true });
	const path = `${dir}/${fileName}`;
	const payload = options.verbatim
		? conversation
		: projectConversationForDump(conversation, options.budget ?? DEFAULT_DUMP_BUDGET);
	const json = options.compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2);
	await atomicWriteFile(path, `${json}\n`);
	return path;
}

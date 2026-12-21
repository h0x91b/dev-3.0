import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import type { Task } from "../shared/types";
import type { HandoffPreview } from "../shared/conversation-handoff-model";
import { CONVERSATION_SOURCE_LABELS } from "../shared/conversation-import-model";
import type { RenderTarget } from "../shared/conversation-render";
import { conversationDumpDir, type TranscriptFingerprint } from "./conversation-parse";
import { runHandoffJob } from "./conversation-handoff-runner";
import type { HandoffJobResult } from "./conversation-handoff-job";
import { atomicWriteFile } from "./atomic-write";

/**
 * Handing one task's live conversation to a different agent.
 *
 * A cross-client resume does not exist and cannot be built: `--resume` reads only
 * its own store, Claude signs its reasoning blocks, and the two tool sets do not
 * intersect. So this is a *retelling* — `renderHandoffFile` writes it, and the new
 * agent is told where to read it.
 *
 * Terminal delivery is a file plus a one-line pointer, never the text itself: the retelling
 * runs to tens of thousands of characters, and pane input silently truncates long
 * bodies. The file also outlives the pane, so the takeover can be re-read.
 */

export interface PreparedHandoff extends HandoffPreview {
	path: string;
	/** Characters actually written, after the file budget trimmed the tail to fit. */
	chars: number;
}

/** Where a task's handoff files live: beside its dumps, in the durable container. */
function handoffDir(worktreePath: string, containerDir?: string): string {
	return conversationDumpDir(containerDir ?? dirname(worktreePath));
}

/** Long enough for a multi-GB rollout under memory pressure, short of the 2-minute RPC timeout. */
const PREVIEW_TIMEOUT_MS = 90_000;
const RENDER_TIMEOUT_MS = 100_000;
const PREVIEW_CACHE_LIMIT = 200;

interface CachedPreview {
	fingerprint: TranscriptFingerprint;
	preview: HandoffPreview;
}

/** Per scanned scope: newest-transcript fingerprint → preview, so reopening + Agent parses nothing unless the file moved. */
const previewCache = new Map<string, CachedPreview>();
/** One scan per worktree at a time: reopening the dialog joins the running one. */
const previewsInFlight = new Map<string, Promise<HandoffPreview | null>>();

function rememberPreview(key: string, entry: CachedPreview): void {
	previewCache.delete(key);
	previewCache.set(key, entry);
	if (previewCache.size > PREVIEW_CACHE_LIMIT) previewCache.delete(previewCache.keys().next().value as string);
}

async function scanPreview(key: string, worktreePath: string, home: string, sessionIds: string[] | null): Promise<HandoffPreview | null> {
	const cached = previewCache.get(key);
	const result = await runHandoffJob(
		{ kind: "preview", worktreePath, home, known: cached?.fingerprint ?? null, sessionIds },
		{ timeoutMs: PREVIEW_TIMEOUT_MS },
	);
	if (result.kind === "unchanged" && cached) return cached.preview;
	if (result.kind === "preview") {
		rememberPreview(key, { fingerprint: result.fingerprint, preview: result.preview });
		return result.preview;
	}
	previewCache.delete(key);
	return null;
}

/**
 * The conversation a handoff would retell: the task's most recently written
 * transcript. Null when the task has no worktree, or nothing parseable ran in it.
 * The parse runs in the handoff worker, never on the host thread. In a folder
 * other tasks share, `sessionIds` keeps the scan to this task's own sessions.
 */
export function previewTaskHandoff(
	task: Task,
	options: { home?: string; sessionIds?: string[] | null } = {},
): Promise<HandoffPreview | null> {
	const worktreePath = task.worktreePath;
	if (!worktreePath) return Promise.resolve(null);
	// Keyed by task too: tasks sharing one folder must not share a preview; by scope, so one pane's is not another's.
	const key = `${task.id}\0${worktreePath}\0${options.sessionIds?.join(",") ?? "*"}`;
	const running = previewsInFlight.get(key);
	if (running) return running;
	const scan = scanPreview(key, worktreePath, options.home ?? homedir(), options.sessionIds ?? null)
		.finally(() => previewsInFlight.delete(key));
	previewsInFlight.set(key, scan);
	return scan;
}

/** Test seam: forget cached previews between cases. */
export function _resetHandoffPreviewCacheForTests(): void {
	previewCache.clear();
	previewsInFlight.clear();
}

interface HandoffOptions {
	home?: string;
	target?: RenderTarget;
	/** The task's container when its folder is not a managed worktree, so its parent is not. */
	containerDir?: string;
	/** This task's own sessions when its folder is shared (`task-sessions.ts`). */
	sessionIds?: string[] | null;
}

type InlineHandoff = Extract<HandoffJobResult, { kind: "render" }>;

/** A dev3 account worker takes the retelling in memory, so it cannot overwrite a pane's handoff file. */
export function prepareTaskHandoff(task: Task, options: HandoffOptions & { inline: true }): Promise<InlineHandoff | null>;
export function prepareTaskHandoff(task: Task, options?: HandoffOptions): Promise<PreparedHandoff | null>;
export async function prepareTaskHandoff(task: Task, options: HandoffOptions & { inline?: true } = {}): Promise<PreparedHandoff | InlineHandoff | null> {
	if (!task.worktreePath) return null;
	const result = await runHandoffJob(
		{
			kind: "render",
			worktreePath: task.worktreePath,
			home: options.home ?? homedir(),
			target: options.target ?? "claude",
			sessionIds: options.sessionIds ?? null,
		},
		{ timeoutMs: RENDER_TIMEOUT_MS },
	);
	if (result.kind !== "render") return null;
	if (options.inline) return result;

	const { preview, text } = result;
	const dir = handoffDir(task.worktreePath, options.containerDir);
	mkdirSync(dir, { recursive: true });
	const path = `${dir}/handoff-${preview.source}-${preview.sessionId ?? "no-session"}.md`;
	await atomicWriteFile(path, text);

	return { path, ...preview, chars: text.length };
}

/**
 * The line typed into the new agent's pane. Short by necessity and blunt on
 * purpose: the one thing that must not be misread is that the actions in the file
 * belong to a previous agent and nothing in it is still running.
 *
 * A non-blank `instruction` is the user's next message in that conversation: it
 * replaces "continue from where it stopped", never the retelling itself.
 */
export function handoffPrompt(handoff: PreparedHandoff, instruction?: string): string {
	const previous = CONVERSATION_SOURCE_LABELS[handoff.source];
	const preamble =
		`You are taking over work that ran in ${previous}, in this same worktree. ` +
		`Read ${handoff.path} in full before anything else. ` +
		`It is a RETELLING of that conversation written by dev3, not a transcript of your own: ` +
		`prompts and replies are verbatim, tool calls are reduced to what they did, and tool output is truncated. ` +
		`You did none of it, and nothing in it is still running. `;
	const next = instruction?.trim();
	if (!next) return `${preamble}Re-read any file you need to be sure about, then continue the work from where it stopped.`;
	return (
		`${preamble}Re-read any file you need to be sure about. ` +
		`Then do not simply resume: the user's next message in that conversation follows below, and it takes priority over any plan in the retelling.\n\n` +
		next
	);
}

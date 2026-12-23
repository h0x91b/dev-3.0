/**
 * Hands one message to a live Claude Code session through the mod dev3 launches it with (`shared/claude-mod.ts`).
 * A transport only, for every kind of message: who
 * sent one is its `origin`, and what happens with its outcome is its owner's. The text waits in this process's memory until
 * the session asks for it, once; nothing is typed, so neither a draft nor a permission dialog can swallow it.
 * See decisions/2026/12/22/send-to-claude-terminal-through-a-mod.md.
 */
import { randomUUID } from "node:crypto";
import {
	type ClaudeInboxMessage, type ClaudeInboxState, type ClaudeInboxOrigin, dropClaudeInboxReceipt, isClaudeInboxId, readClaudeInboxLink, readClaudeInboxReceipt, ringClaudeInboxBell, writeClaudeInboxReceipt,
} from "../shared/claude-inbox";
import { mainPaneEntry } from "../shared/main-pane-entry";
import type { PaneSessionEntry, Task } from "../shared/types";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("claude-inbox");

/** The mod looks every second and starts one CLI process. Never asked for in this time means never sent. */
export const TAKE_TIMEOUT_MS = 10_000;
/** The mod reports within two seconds of taking a message, whether Claude is busy or not. */
export const ACK_TIMEOUT_MS = 20_000;

export interface ClaudeInboxTarget {
	taskId: string;
	sessionId: string;
	paneId: string | null;
}

/**
 * `missed`: it never asked, so nothing went. `withdrawn`: the last
 * look at the recipient said no. `silent`: the session has the text and said nothing more, so nobody knows.
 * `acked`: the outcome is with the message's owner.
 */
export type ClaudeInboxDelivery = "missed" | "withdrawn" | "silent" | "acked";

interface Waiting {
	id: string;
	target: ClaudeInboxTarget;
	origin: ClaudeInboxOrigin;
	text: string;
	owner: ClaudeInboxOwner;
	atNextStep: boolean;
	taken: boolean;
	stillWanted: () => Promise<boolean>;
	finish: (outcome: ClaudeInboxDelivery | Promise<ClaudeInboxDelivery>) => void;
	timer?: ReturnType<typeof setTimeout>;
}

/** By message id, in the order they were sent. */
const waiting = new Map<string, Waiting>();
let endpoint: string | null = null;

/** Where a session can reach this very process: the CLI socket, once it listens. */
export function setClaudeInboxEndpoint(path: string | null): void {
	endpoint = path;
}

/**
 * One of a task's Claude sessions (its main one unless `pane` names another) when it can take messages right now, or
 * null: not Claude, started before this existed or by an older Claude, or its pane now runs something else.
 */
export function claudeInboxTarget(task: Task, pane: PaneSessionEntry | undefined = mainPaneEntry(task.sessionState?.panes ?? [])): ClaudeInboxTarget | null {
	if (!endpoint || !pane?.sessionId || pane.parked) return null;
	const link = readClaudeInboxLink(pane.sessionId, DEV3_HOME);
	if (!link || link.taskId !== task.id || link.paneId !== (pane.paneId ?? null)) return null;
	return { taskId: task.id, sessionId: pane.sessionId, paneId: link.paneId };
}

const samePlace = (a: ClaudeInboxTarget, b: ClaudeInboxTarget) => a.sessionId === b.sessionId && a.taskId === b.taskId && a.paneId === b.paneId;

/** The part of a stored owner that says who records an outcome. */
export interface ClaudeInboxOwner {
	kind: string;
}

type AckRecorder = (owner: ClaudeInboxOwner, state: ClaudeInboxState, detail?: string) => Promise<void>;
const recorders = new Map<string, AckRecorder>();

/** Registers who records the outcomes of one kind of message. They may come long after the delivery, or after a restart. */
export function recordClaudeInboxAcks(kind: string, recorder: AckRecorder): void {
	recorders.set(kind, recorder);
}

export async function deliverToClaude(message: {
	/** A UUID of the caller's own: a session submits one id once, also after a restart of the app. */
	id?: string;
	target: ClaudeInboxTarget;
	origin: ClaudeInboxOrigin;
	text: string;
	/** Stored on disk with the message's id: whoever hears the outcome records it for this owner. */
	owner: ClaudeInboxOwner;
	/** Peer only: see `ClaudeInboxMessage`. */
	atNextStep?: boolean;
	/** Asked once more at the moment the session takes the text. */
	stillWanted: () => Promise<boolean>;
}): Promise<ClaudeInboxDelivery> {
	const { target } = message;
	if (!endpoint) return "missed";
	const id = message.id ?? randomUUID();
	if (!isClaudeInboxId(id) || waiting.has(id)) throw new Error("A Claude inbox message needs a UUID of its own");
	return new Promise<ClaudeInboxDelivery>((resolve, reject) => {
		const entry: Waiting = {
			id, target, origin: message.origin, text: message.text, owner: message.owner, atNextStep: message.atNextStep === true && message.origin === "peer", taken: false, stillWanted: message.stillWanted,
			finish: (outcome) => {
				clearTimeout(entry.timer);
				waiting.delete(id);
				if (!entry.taken) dropClaudeInboxReceipt(id, DEV3_HOME);
				resolve(outcome);
			},
		};
		waiting.set(id, entry);
		entry.timer = setTimeout(() => entry.finish("missed"), TAKE_TIMEOUT_MS);
		try {
			writeClaudeInboxReceipt(id, { sessionId: target.sessionId, taskId: target.taskId, owner: message.owner }, DEV3_HOME);
			ringClaudeInboxBell(target.sessionId, endpoint!, id, DEV3_HOME);
		} catch (error) {
			clearTimeout(entry.timer);
			waiting.delete(id);
			reject(error);
		}
	});
}

/** The session asks for its next message. Whoever asks gets it once, and only from the pane and task it was sent to. */
export async function takeForClaude(from: ClaudeInboxTarget): Promise<ClaudeInboxMessage | null> {
	if (!isClaudeInboxId(from.sessionId)) return null;
	const entry = [...waiting.values()].find((candidate) => !candidate.taken && samePlace(candidate.target, from));
	if (!entry) return null;
	const wanted = await entry.stillWanted().catch((error) => {
		log.warn("Could not check the recipient again; nothing is sent", { error: String(error) });
		return false;
	});
	// It may have timed out, or gone to a second asker, while the recipient was looked at.
	if (waiting.get(entry.id) !== entry || entry.taken) return null;
	if (!wanted) {
		entry.finish("withdrawn");
		return takeForClaude(from);
	}
	writeClaudeInboxReceipt(entry.id, { sessionId: from.sessionId, taskId: from.taskId, owner: entry.owner, taken: true }, DEV3_HOME);
	entry.taken = true;
	clearTimeout(entry.timer);
	entry.timer = setTimeout(() => entry.finish("silent"), ACK_TIMEOUT_MS);
	return { id: entry.id, origin: entry.origin, sessionId: entry.target.sessionId, text: entry.text, ...(entry.atNextStep ? { atNextStep: true as const } : {}) };
}

/** The session reports on a message; its owner records it, whichever dev3 sent it. False when it is not that session's. */
export async function ackFromClaude(from: Pick<ClaudeInboxTarget, "taskId" | "sessionId">, id: string, state: ClaudeInboxState, detail?: string): Promise<boolean> {
	const receipt = readClaudeInboxReceipt(id, DEV3_HOME);
	if (!receipt || receipt.sessionId !== from.sessionId || receipt.taskId !== from.taskId) return false;
	const owner = receipt.owner as ClaudeInboxOwner;
	const recorded = Promise.resolve(recorders.get(owner?.kind)?.(owner, state, detail));
	const entry = waiting.get(id);
	if (entry?.taken) entry.finish(recorded.then(() => "acked" as const));
	await recorded;
	if (state !== "queued") dropClaudeInboxReceipt(id, DEV3_HOME);
	return true;
}

export function resetClaudeInboxForTests(): void {
	for (const entry of waiting.values()) clearTimeout(entry.timer);
	waiting.clear();
	endpoint = null;
}

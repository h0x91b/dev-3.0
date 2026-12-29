import { closeSync, openSync, readSync, statSync, unwatchFile, watchFile } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { createLogger } from "./logger";

const log = createLogger("codex-turn-watch");

/**
 * Codex fires no hook when an API error (403, usage limit, auth) ends a turn —
 * no `Stop`, nothing — so the board would keep saying "Agent is Working".
 * The rollout still records it as a `task_complete` carrying an `error`, so the
 * turn's rollout is tailed from the prompt until that record lands.
 */
export interface CodexTurnObservation {
	projectId: string;
	taskId: string;
	/** The conversation the rollout belongs to: a subagent has one of its own. */
	sessionId: string;
	/** Set for a subagent: the session it works for. */
	parentSessionId?: string;
	transcriptPath: string;
}

export interface CodexTurnFailure extends CodexTurnObservation {
	message: string;
}

export type CodexTurnEnd =
	| { kind: "finished" }
	/** The user pressed Esc, or the turn was stopped another way. */
	| { kind: "interrupted" }
	/** A newer turn took its place at once. */
	| { kind: "replaced" }
	| { kind: "failed"; message: string };

/** How a rollout line ends a turn, or null when it does not. */
export function codexTurnEnd(line: string): CodexTurnEnd | null {
	try {
		const record = JSON.parse(line) as { type?: unknown; payload?: { type?: unknown; reason?: unknown; error?: { message?: unknown } | null } };
		if (record.type !== "event_msg") return null;
		if (record.payload?.type === "turn_aborted") return { kind: record.payload.reason === "replaced" ? "replaced" : "interrupted" };
		if (record.payload?.type !== "task_complete") return null;
		const error = record.payload.error;
		if (!error) return { kind: "finished" };
		return { kind: "failed", message: typeof error.message === "string" && error.message.trim() ? error.message : "" };
	} catch {
		return null;
	}
}

/** What a rollout tells besides an error. */
export interface CodexTurnFollower {
	onGrowth?(): void;
	onEnd(end: CodexTurnEnd): Promise<void>;
}

const TAIL_BYTES = 256 * 1024;

export interface CodexTurnState {
	state: "running" | "over";
	/** When the rollout was last written. */
	writtenAt: number;
}

/** Whether the last turn in a rollout is over. False when the file cannot say. */
export const codexTurnIsOver = (transcriptPath: string): boolean => codexTurnState(transcriptPath)?.state === "over";

/** The last turn in a rollout, or null when the file cannot say. */
export function codexTurnState(transcriptPath: string): CodexTurnState | null {
	let fd: number | null = null;
	try {
		fd = openSync(transcriptPath, "r");
		const { size, mtimeMs: writtenAt } = statSync(transcriptPath);
		const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
		const read = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
		for (const line of buffer.toString("utf8", 0, read).split("\n").reverse()) {
			if (codexTurnEnd(line)) return { state: "over", writtenAt };
			if (/"type":\s*"task_started"/.test(line)) return { state: "running", writtenAt };
		}
		// A turn's end is among its last lines, so a long tail without one is a long turn.
		return size > TAIL_BYTES ? { state: "running", writtenAt } : null;
	} catch {
		return null;
	} finally {
		if (fd !== null) closeSync(fd);
	}
}

interface Observation {
	input: CodexTurnObservation;
	offset: number;
	partial: string;
	decoder: StringDecoder;
	changed: () => void;
	onFailure: (failure: CodexTurnFailure) => Promise<void>;
	follower?: CodexTurnFollower;
}

export class CodexTurnWatches {
	private observations = new Map<string, Observation>();
	private readonly rollouts = new Map<string, string>();

	/** The rollout a hook named for a session: it may live in a home only that agent was started with. */
	rolloutOf(sessionId: string): string | null { return this.rollouts.get(sessionId) ?? null; }

	/** Whether a turn of this conversation is still followed. */
	isWatching(taskId: string, sessionId: string): boolean { return this.observations.has(this.key(taskId, sessionId)); }

	/** A subagent's turn, followed to its end. A turn already followed keeps its place in the file. */
	follow(input: CodexTurnObservation, follower: CodexTurnFollower): void {
		if (this.isWatching(input.taskId, input.sessionId)) return;
		this.observe(input, async () => {}, follower);
	}

	observe(input: CodexTurnObservation, onFailure: Observation["onFailure"], follower?: CodexTurnFollower): void {
		const key = this.key(input.taskId, input.sessionId);
		this.remove(key);
		this.rollouts.set(input.sessionId, input.transcriptPath);
		// Codex creates a fresh session's rollout lazily, so a missing file is watched from its start.
		let offset = 0;
		try { offset = statSync(input.transcriptPath).size; } catch { /* not written yet */ }
		const changed = () => { void this.check(input.taskId, input.sessionId).catch(error => log.warn("Rollout check failed", { error: String(error) })); };
		this.observations.set(key, { input, offset, partial: "", decoder: new StringDecoder("utf8"), changed, onFailure, follower });
		// ponytail: lost on app restart mid-turn; the next prompt re-arms it.
		try { watchFile(input.transcriptPath, { persistent: false, interval: 1000 }, changed); }
		catch { this.remove(key); }
	}

	async check(taskId: string, sessionId: string): Promise<void> {
		const key = this.key(taskId, sessionId);
		const observation = this.observations.get(key);
		if (!observation) return;
		const chunk = this.readAppended(observation);
		if (chunk === null) { this.remove(key); return; }
		if (chunk) observation.follower?.onGrowth?.();
		const lines = (observation.partial + chunk).split("\n");
		observation.partial = lines.pop() ?? "";
		for (const line of lines) {
			const end = codexTurnEnd(line);
			if (!end) continue;
			this.remove(key);
			await observation.follower?.onEnd(end);
			if (end.kind === "failed") await observation.onFailure({ ...observation.input, message: end.message });
			return;
		}
	}

	endTurn(taskId: string, sessionId: string): void { this.remove(this.key(taskId, sessionId)); }

	/** A session that is gone took its subagents along. */
	endSubagents(taskId: string, parentSessionId: string): void {
		for (const [key, { input }] of this.observations) if (input.taskId === taskId && input.parentSessionId === parentSessionId) this.remove(key);
	}

	forgetTask(taskId: string): void {
		for (const [key, observation] of this.observations) if (observation.input.taskId === taskId) this.remove(key);
	}

	close(): void { for (const key of this.observations.keys()) this.remove(key); }

	private readAppended(observation: Observation): string | null {
		let fd: number | null = null;
		let size: number;
		try { size = statSync(observation.input.transcriptPath).size; } catch { return ""; }
		try {
			if (size < observation.offset) return null;
			const length = size - observation.offset;
			if (length === 0) return "";
			const buffer = Buffer.alloc(length);
			fd = openSync(observation.input.transcriptPath, "r");
			const read = readSync(fd, buffer, 0, length, observation.offset);
			observation.offset += read;
			return observation.decoder.write(buffer.subarray(0, read));
		} catch {
			return null;
		} finally {
			if (fd !== null) closeSync(fd);
		}
	}

	private key(taskId: string, sessionId: string): string { return `${taskId}:${sessionId}`; }
	private remove(key: string): void {
		const observation = this.observations.get(key);
		if (observation) unwatchFile(observation.input.transcriptPath, observation.changed);
		this.observations.delete(key);
	}
}

export const codexTurnWatches = new CodexTurnWatches();

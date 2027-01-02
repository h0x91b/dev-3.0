/**
 * What the next dev3 needs to go on with a subagent at work, kept beside its session from the moment it starts to its
 * end. Its session says what it did; this says what it runs as and which of its parent's words it has not read.
 * decisions/2026/12/27/subagents-go-on-after-a-restart.md
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SubagentRoute } from "../../shared/harness-subagent-roles";
import type { PlannedRestart } from "./ledger";
import { syncFile } from "./planned-restart";
import { type HarnessTurnRequest, SUBAGENT_DIR } from "./protocol";
import { type HeldSubagent, storedRequest } from "./subagent-held";

/** What a parent wrote to its subagent at work. */
export interface SentMessage {
	id: string;
	/** The call that sent it. */
	toolCallId: string;
	/** As its parent wrote it, and as the child reads it. */
	said: string;
	text: string;
	read: boolean;
}

export interface RunningSubagent extends Omit<HeldSubagent, "format" | "route"> {
	format: 1;
	route: SubagentRoute;
	/** When this run first began: what its session holds from then on is this run's. */
	began: string;
	/** When it last went to work: `wallMs` is what it had left then. */
	since: string;
	worktree?: string;
	workedMs: number;
	queuedMs: number;
	toolCalls: number;
	/** Not known to be read as this was written. */
	messages: SentMessage[];
	/** How often in a row dev3 or its process was lost with it at work. */
	losses: number;
	/** What it was last started again with, when that was a message: a session that lacks it never got it. */
	again?: string;
	/** Paused after a complete batch, for a restart. */
	planned?: PlannedRestart;
	/** Paused with its answer given, while commands of its own ran. */
	waits?: true;
	/** Only a successful AWS sign-in may send another request. */
	awsSignIn?: true;
	/** That sign-in succeeded, and the child has not gone back to work yet. */
	signedIn?: true;
	/** Its subscription was spent mid-work: it goes on where it stood, on the one its chat uses then. */
	limit?: true;
	/** dev3 ended on purpose: that is no failure of the subagent's. */
	quit?: true;
}

const runningFile = (dir: string, sessionId: string) => join(dir, SUBAGENT_DIR, `${sessionId}.run.json`);
/** Those this dev3 runs. */
const atWork = new Set<string>();

function write(file: string, saved: RunningSubagent, sync: boolean): void {
	const temp = `${file}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify(saved), { mode: 0o600 });
		if (sync) syncFile(temp);
		renameSync(temp, file);
	} finally {
		rmSync(temp, { force: true });
	}
}

export function keepRunningSubagent(dir: string, child: Omit<RunningSubagent, "format" | "request"> & { request: HarnessTurnRequest }): void {
	const file = runningFile(dir, child.request.sessionId);
	mkdirSync(join(dir, SUBAGENT_DIR), { recursive: true });
	write(file, { ...child, format: 1, request: storedRequest(child.request) }, !!child.planned || !!child.waits || !!child.awsSignIn || !!child.limit);
	atWork.add(file);
}

export function dropRunningSubagent(dir: string, sessionId: string): void {
	const file = runningFile(dir, sessionId);
	atWork.delete(file);
	rmSync(file, { force: true });
}

/** Whether dev3 can tell what the subagent of run `id` was at. */
export function isSubagentKept(dir: string, sessionId: string, id: string): boolean {
	return existsSync(runningFile(dir, sessionId)) && readRunningSubagent(dir, sessionId, id) !== null;
}

/** Null when it cannot be read, a newer dev3 wrote it, or it is about another run of the same session. */
export function readRunningSubagent(dir: string, sessionId: string, id: string): RunningSubagent | null {
	try {
		const saved = JSON.parse(readFileSync(runningFile(dir, sessionId), "utf8")) as RunningSubagent;
		return saved.format === 1 && saved.request?.sessionId === sessionId && saved.spawn?.childId === id && !!saved.route ? saved : null;
	} catch {
		return null;
	}
}

/** dev3 is on its way out, on purpose. One paused for a restart has its exact step on record already. */
export function noteSubagentsQuit(): void {
	for (const file of atWork) {
		try {
			const saved = JSON.parse(readFileSync(file, "utf8")) as RunningSubagent;
			if (!saved.planned && !saved.waits && !saved.awsSignIn && !saved.limit) write(file, { ...saved, quit: true }, false);
		} catch {
			// Without the mark it counts as a loss, and still goes on.
		}
	}
}

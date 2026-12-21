/**
 * The answer a user gave to a waiting question while a turn ran beside it, kept next to the conversation's ledger
 * until it goes. On disk, so a planned restart (or a click while the restart gate is sealed) never loses a click the
 * card already confirmed. It only ever goes to the question it names: see `sendQueuedAnswer` in `conversation.ts`.
 */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export interface QueuedAnswer {
	toolCallId: string;
	text: string;
}

const FILE = "queued-answer.json";

export function hasQueuedAnswer(dir: string): boolean {
	return existsSync(join(dir, FILE));
}

/** Null when none waits, or when the file is not one this version wrote (it is then never sent). */
export function readQueuedAnswer(dir: string): QueuedAnswer | null {
	try {
		const value = JSON.parse(readFileSync(join(dir, FILE), "utf8")) as Partial<QueuedAnswer> | null;
		return typeof value?.toolCallId === "string" && value.toolCallId && typeof value.text === "string" && value.text ? { toolCallId: value.toolCallId, text: value.text } : null;
	} catch {
		return null;
	}
}

/** Synced before it returns: the card says "your answer goes" only once a restart can no longer lose it. */
export function writeQueuedAnswer(dir: string, answer: QueuedAnswer): void {
	const target = join(dir, FILE);
	const tmp = `${target}.${process.pid}.tmp`;
	const fd = openSync(tmp, "w", 0o600);
	try {
		writeSync(fd, JSON.stringify({ toolCallId: answer.toolCallId, text: answer.text }));
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(tmp, target);
}

export function clearQueuedAnswer(dir: string): void {
	rmSync(join(dir, FILE), { force: true });
}

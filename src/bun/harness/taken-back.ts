/**
 * Messages the user took back into the composer, in the chat's `taken-back.json` until the page says its box is on disk.
 * Written before the queue's own copy goes: a crash between the two leaves the text twice, never nowhere.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessQueuedMessage } from "../../shared/harness-conversation";

const TAKEN_BACK_FILE = "taken-back.json";

/** Oldest first. */
export function readTakenBack(dir: string): Map<string, HarnessQueuedMessage> {
	try {
		return new Map(JSON.parse(readFileSync(join(dir, TAKEN_BACK_FILE), "utf8")) as [string, HarnessQueuedMessage][]);
	} catch {
		return new Map();
	}
}

function write(dir: string, messages: ReadonlyMap<string, HarnessQueuedMessage>): void {
	const file = join(dir, TAKEN_BACK_FILE);
	if (messages.size === 0) return rmSync(file, { force: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, JSON.stringify([...messages]), { mode: 0o600 });
	renameSync(temp, file);
}

export function keepTakenBack(dir: string, id: string, message: HarnessQueuedMessage): void {
	write(dir, readTakenBack(dir).set(id, message));
}

export function dropTakenBack(dir: string, id: string): void {
	const messages = readTakenBack(dir);
	if (messages.delete(id)) write(dir, messages);
}

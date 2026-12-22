/** An answer an older dev3 kept in a file until the running turn ended: read once and turned into a ledger record. */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const FILE = "queued-answer.json";

export function readQueuedAnswer(dir: string): { toolCallId: string; text: string } | null {
	try {
		const value = JSON.parse(readFileSync(join(dir, FILE), "utf8")) as { toolCallId?: unknown; text?: unknown } | null;
		return typeof value?.toolCallId === "string" && value.toolCallId && typeof value.text === "string" && value.text ? { toolCallId: value.toolCallId, text: value.text } : null;
	} catch {
		return null;
	}
}

export function clearQueuedAnswer(dir: string): void {
	rmSync(join(dir, FILE), { force: true });
}

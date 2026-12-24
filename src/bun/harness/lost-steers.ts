import { readFileSync } from "node:fs";
import { noticePartOf, readInboxLog } from "./inbox";
import { appendLedger, harnessSessionId, latestRun, readLedger, returnedSteers } from "./ledger";
import { pidAlive } from "./lock";
import { findHarnessSessionFile, type SessionEntry, textOf } from "./transcript";
import { splitRecordedPrompt } from "./user-parts";

/** The user messages stored since `since`, oldest first; null when the file cannot be read whole. */
function storedSince(file: string | null, since: number): string[] | null {
	// pi writes no file before the first reply, and no tool runs before one: nothing was acted on.
	if (!file) return [];
	try {
		return readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as SessionEntry)
			.filter((entry) => entry.type === "message" && entry.message?.role === "user" && !(Date.parse(entry.timestamp ?? "") < since))
			.map((entry) => textOf(entry.message?.content).trim());
	} catch {
		return null;
	}
}

/**
 * dev3 died in the newest run: the steers, and the queued messages it began with, that its stored conversation does not
 * hold wait in the queue again. pi stores a
 * message before it asks the model, so one missing there was never acted on. Any doubt (an unreadable file, a stored
 * message no record explains, such as an expanded `/skill:`) leaves all of them taken: at most once. Hold the run lock.
 */
export function returnLostSteers(dir: string, taskId: string): string[] {
	const records = readLedger(dir);
	const run = latestRun(records);
	if (!run || run.end || run.planned || run.marked("cancelled") || pidAlive(run.start.pid)) return [];
	const back = returnedSteers(records, run.start.runId);
	const began = (run.start.inbox ?? []).filter((id) => !back.includes(id));
	if (!run.steers.length && !began.length) return [];
	const log = readInboxLog(dir);
	if (![...began, ...run.steers].every((id) => log.has(id))) return [];
	const stored = storedSince(findHarnessSessionFile(dir, harnessSessionId(taskId, records)), Date.parse(run.start.at));
	if (!stored) return [];
	// The run's own prompt is stored first: with nothing stored, it never was.
	const missing = [...(stored.length ? [] : began), ...run.steers];
	for (const [position, text] of stored.entries()) {
		const index = missing.findIndex((id) => splitRecordedPrompt(text, [log.get(id)!]));
		if (index >= 0) missing.splice(index, 1);
		// The run's own prompt comes first.
		else if (position > 0) return [];
	}
	// A notice about a question or a discussion has its own way back.
	const lost = missing.filter((id) => !noticePartOf(log.get(id)));
	if (lost.length) appendLedger(dir, { type: "steers-returned", runId: run.start.runId, at: new Date().toISOString(), inbox: lost });
	return lost;
}

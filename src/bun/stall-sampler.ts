import { chmodSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The parts of the stall watch that need no thread: when to take a stack, and what the saved file holds. */

export const CHECK_MS = 250;
/** The host beats every 250 ms, so this is a stall of at least half a second, the length the loop monitor reports. */
export const SILENT_MS = 750;
/** Between two stacks. On a machine that stalls once a minute this is under 1 % of one core. */
export const COOLDOWN_MS = 2 * 60_000;
/** A stall that ended before the stack was taken must not hide the long one after it. */
export const MISSED_COOLDOWN_MS = 15_000;
export const MAX_FILES = 30;
export const MAX_FILE_BYTES = 1024 * 1024;

/** The longest the watcher woke late since the last tick, ms. */
export const WATCHER_LATE = 1;
/** When it last woke, ms by the clock, cut to 32 bits; 0 before its first. */
export const WATCHER_WOKE = 2;

const FILE_RE = /^stall-\d{4}-\d{2}-\d{2}T[\d-]+Z-\d+\.txt$/;

/** Decides from the host's beat counter when its thread is stuck. One stack per stall. */
export class StallJudge {
	#beat: number;
	#movedAt: number;
	#resumedAt: number | null = null;
	#checkedAt: number;
	#quietUntil = 0;
	#taken = false;

	constructor(private readonly beats: () => number, now: number) {
		this.#beat = beats();
		this.#movedAt = now;
		this.#checkedAt = now;
	}

	/** True once, when the host has been silent for long enough. */
	check(now: number): boolean {
		const late = now - this.#checkedAt > 3 * CHECK_MS;
		this.#checkedAt = now;
		const beat = this.beats();
		if (beat !== this.#beat) {
			this.#beat = beat;
			this.#movedAt = now;
			this.#resumedAt = now;
			this.#taken = false;
			return false;
		}
		if (late) {
			// This thread did not run either: the Mac slept, or had no core for anybody. Count the silence afresh.
			this.#movedAt = now;
			return false;
		}
		if (this.#taken || now < this.#quietUntil || this.silentMs(now) < SILENT_MS) return false;
		this.#taken = true;
		this.#resumedAt = null;
		this.#quietUntil = now + COOLDOWN_MS;
		return true;
	}

	silentMs(now: number): number {
		return now - this.#movedAt;
	}

	/** When the host moved again after the last stack was asked for; null while it is still stuck. */
	get resumedAt(): number | null {
		return this.#resumedAt;
	}

	missed(now: number): void {
		this.#quietUntil = now + MISSED_COOLDOWN_MS;
	}
}

/** The call tree of one thread. `sample` names a thread by the same number as `pthread_threadid_np`. */
export function threadSection(report: string, threadId: string): string | null {
	const lines = report.split("\n");
	const from = lines.findIndex((line) => new RegExp(`^ +\\d+ Thread_${threadId}\\b`).test(line));
	if (from < 0) return null;
	const length = lines.slice(from + 1).findIndex((line) => line.trim() === "" || /^ +\d+ Thread_\d+/.test(line));
	return lines.slice(from, length < 0 ? undefined : from + 1 + length).join("\n");
}

export interface StallSample {
	report: string;
	threadId: string;
	silentMs: number;
	/** How long the thread stayed stuck after sampling began. */
	seenMs: number;
}

/** The app's own thread comes first, so the size cap cuts the others. */
export function stallFileText({ report, threadId, silentMs, seenMs }: StallSample): string {
	const own = threadSection(report, threadId);
	const text = [
		"dev3 stall stack. Local only: dev3 sends this file nowhere.",
		`The thread that runs dev3's JavaScript is Thread_${threadId}. It had been silent for ${silentMs} ms when the sample was asked for,`,
		`and it stayed stuck for ${seenMs} ms after sampling began. The "Event loop stall detected" line of that moment in the`,
		"daily log says what dev3 was doing. Frames named ??? are JavaScript or Bun's own code; the last named frame is the wait.",
		"",
		own ?? "",
		"",
		"=== Every thread ===",
		report,
	].join("\n");
	return Buffer.from(text).subarray(0, MAX_FILE_BYTES).toString("utf8");
}

/** Saves one stack and drops the oldest beyond {@link MAX_FILES}. Only files of this module's own naming are touched. */
export function saveStall(directory: string, text: string, pid: number, at: Date): string {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const name = `stall-${at.toISOString().replace(/[:.]/g, "-")}-${pid}.txt`;
	writeFileSync(join(directory, name), text, { mode: 0o600 });
	chmodSync(directory, 0o700);
	const saved = readdirSync(directory).filter((file) => FILE_RE.test(file)).sort();
	for (const file of saved.slice(0, -MAX_FILES)) {
		try { unlinkSync(join(directory, file)); } catch { /* another dev3 process dropped it */ }
	}
	return name;
}

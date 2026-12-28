import { stat } from "node:fs/promises";
import type { GlobalSettings } from "../shared/types";
import { loadSettingsSync, readSettings, SETTINGS_SOURCE_FILES } from "./settings";

const CHECK_EVERY_MS = 1_000;

let known: Readonly<GlobalSettings> | null = null;
/** Which files `known` was read from; null when that is not known, so the next check reads them once. */
let knownStamp: string | null = null;
let generation = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let checking = false;

async function stampOf(file: string): Promise<string> {
	try {
		const { ino, size, mtimeMs } = await stat(file);
		return `${ino}:${size}:${mtimeMs}`;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return "none";
		throw err;
	}
}

/** Another dev3 can write these files too. A failed check keeps the last good settings and tries again. */
async function check(): Promise<void> {
	if (checking || !known) return;
	checking = true;
	const started = generation;
	try {
		// Taken before the read: a write in between shows as a new stamp next time.
		const stamp = (await Promise.all(SETTINGS_SOURCE_FILES.map(stampOf))).join("|");
		if (stamp === knownStamp) return;
		const read = await readSettings();
		if (started !== generation) return;
		known = read;
		knownStamp = stamp;
	} catch {
		// Unreadable right now.
	} finally {
		checking = false;
	}
}

/**
 * The settings for a synchronous path that runs all the time: no disk on this thread, up to about a second behind
 * another process. Never the base of a save, and never the answer to a telemetry or approval question: load those.
 */
export function settingsInMemory(): Readonly<GlobalSettings> {
	known ??= loadSettingsSync();
	if (!timer) {
		timer = setInterval(() => void check(), CHECK_EVERY_MS);
		timer.unref?.();
	}
	return known;
}

/** After a save in this process: the next read sees it at once. */
export function forgetSettingsInMemory(): void {
	generation++;
	known = null;
	knownStamp = null;
}

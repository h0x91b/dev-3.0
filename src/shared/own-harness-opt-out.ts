import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * An explicit "off" for dev3 Agent, kept beside `settings.json`: builds up to v1.68.0 load `false` as "unset" and drop it
 * on their next save, which would turn the agent back on. Read only when `settings.json` holds no choice.
 */
const OPT_OUT_VERSION = 1;
export const ownHarnessOptOutFile = (dev3Home: string) => `${dev3Home}/own-harness-opt-out.json`;

export function ownHarnessOptedOut(dev3Home: string): boolean {
	try {
		return isOwnHarnessOptOut(readFileSync(ownHarnessOptOutFile(dev3Home), "utf-8"));
	} catch {
		return false;
	}
}

/** What the opt-out file's text says; null is a missing file. */
export function isOwnHarnessOptOut(text: string | null): boolean {
	if (text === null) return false;
	try {
		const raw = JSON.parse(text) as { version?: unknown; optedOut?: unknown } | null;
		return raw?.version === OPT_OUT_VERSION && raw.optedOut === true;
	} catch {
		return false;
	}
}

/** Records what the user chose; no choice leaves the file alone. */
export function recordOwnHarnessChoice(dev3Home: string, choice: boolean | undefined): void {
	const file = ownHarnessOptOutFile(dev3Home);
	if (choice === undefined || (choice && !existsSync(file))) return;
	writeFileSync(`${file}.tmp`, JSON.stringify({ version: OPT_OUT_VERSION, optedOut: !choice }, null, 2));
	renameSync(`${file}.tmp`, file);
}

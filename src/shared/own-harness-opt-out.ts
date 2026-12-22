import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * An explicit "off" for dev3 Agent, kept beside `settings.json`: builds up to v1.68.0 load `false` as "unset" and drop it
 * on their next save, which would turn the agent back on in Canary. Read only when `settings.json` holds no choice.
 */
const OPT_OUT_VERSION = 1;
const optOutFile = (dev3Home: string) => `${dev3Home}/own-harness-opt-out.json`;

export function ownHarnessOptedOut(dev3Home: string): boolean {
	try {
		const raw = JSON.parse(readFileSync(optOutFile(dev3Home), "utf-8")) as { version?: unknown; optedOut?: unknown } | null;
		return raw?.version === OPT_OUT_VERSION && raw.optedOut === true;
	} catch {
		return false;
	}
}

/** Records what the user chose; no choice leaves the file alone. */
export function recordOwnHarnessChoice(dev3Home: string, choice: boolean | undefined): void {
	const file = optOutFile(dev3Home);
	if (choice === undefined || (choice && !existsSync(file))) return;
	writeFileSync(`${file}.tmp`, JSON.stringify({ version: OPT_OUT_VERSION, optedOut: !choice }, null, 2));
	renameSync(`${file}.tmp`, file);
}

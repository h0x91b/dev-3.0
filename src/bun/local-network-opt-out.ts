import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * An explicit "off" for local network access, kept beside `settings.json`: builds that predate the switch drop the key
 * on their next save, which would put the app back on the network. Read only when `settings.json` holds no choice.
 */
const OPT_OUT_VERSION = 1;
export const localNetworkOptOutFile = (dev3Home: string) => `${dev3Home}/local-network-opt-out.json`;

export function localNetworkOptedOut(dev3Home: string): boolean {
	try {
		return isLocalNetworkOptOut(readFileSync(localNetworkOptOutFile(dev3Home), "utf-8"));
	} catch {
		return false;
	}
}

/** What the opt-out file's text says; null is a missing file. */
export function isLocalNetworkOptOut(text: string | null): boolean {
	if (text === null) return false;
	try {
		const raw = JSON.parse(text) as { version?: unknown; optedOut?: unknown } | null;
		return raw?.version === OPT_OUT_VERSION && raw.optedOut === true;
	} catch {
		return false;
	}
}

/** Records what the user chose; no choice leaves the file alone. */
export function recordLocalNetworkChoice(dev3Home: string, choice: boolean | undefined): void {
	const file = localNetworkOptOutFile(dev3Home);
	if (choice === undefined || (choice && !existsSync(file))) return;
	writeFileSync(`${file}.tmp`, JSON.stringify({ version: OPT_OUT_VERSION, optedOut: !choice }, null, 2));
	renameSync(`${file}.tmp`, file);
}

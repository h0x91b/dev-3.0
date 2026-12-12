/**
 * D2's version refusal (W8): the pi dev3 embeds never opens a session a newer pi wrote, because
 * pi migrates an older session header in place and an old pi would "migrate" a newer file.
 */
import { closeSync, openSync, readSync } from "node:fs";

/** Compares dotted numeric versions (`1.7.0` < `1.10.0`); a prerelease suffix is ignored. */
export function compareVersions(a: string, b: string): number {
	const parts = (v: string) => v.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
	const [pa, pb] = [parts(a), parts(b)];
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
		const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
		if (diff !== 0) return Math.sign(diff);
	}
	return 0;
}

/** The `version` of a pi session file's header line, read without parsing the rest. */
export function readSessionHeaderVersion(path: string): number | undefined {
	let fd: number;
	try {
		// The file can vanish between pi finding it and this read.
		fd = openSync(path, "r");
	} catch {
		return undefined;
	}
	try {
		const buffer = Buffer.alloc(64 * 1024);
		const read = readSync(fd, buffer, 0, buffer.length, 0);
		const firstLine = buffer.subarray(0, read).toString("utf8").split("\n", 1)[0];
		const header = JSON.parse(firstLine) as { type?: string; version?: unknown };
		return header.type === "session" && typeof header.version === "number" ? header.version : undefined;
	} catch {
		return undefined;
	} finally {
		closeSync(fd);
	}
}

/** pi's `CURRENT_SESSION_VERSION` in the bundled pi, so the host can judge a session without loading pi. */
export const BUNDLED_PI_SESSION_VERSION = 3;

export interface VersionFacts {
	piVersion: string;
	/** pi's `CURRENT_SESSION_VERSION`. */
	sessionVersion: number;
	newestLedgerPiVersion?: string;
	sessionHeaderVersion?: number;
}

/** Why this pi must not open the session, or null when it may. */
export function versionRefusal(facts: VersionFacts): string | null {
	if (facts.newestLedgerPiVersion && compareVersions(facts.newestLedgerPiVersion, facts.piVersion) > 0) {
		return `This conversation was written by pi ${facts.newestLedgerPiVersion}, newer than this dev3's pi ${facts.piVersion}. Update dev3 to continue.`;
	}
	if (facts.sessionHeaderVersion !== undefined && facts.sessionHeaderVersion > facts.sessionVersion) {
		return `This conversation uses session format ${facts.sessionHeaderVersion}, newer than this dev3's pi reads (${facts.sessionVersion}). Update dev3 to continue.`;
	}
	return null;
}

/**
 * The own harness's approvals opt-in (H4b-2a) lives beside settings.json, not only in it: every released build
 * rewrites settings.json from a key whitelist that predates it, so one save from an older co-installed build would
 * silently turn approvals off while the user believes them on (review 2577 W2). Same pattern as the Auto exclusions
 * (`decisions/2026/11/04/auto-account-exclusions-sidecar.md`): the sidecar wins, settings.json is the fallback.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEV3_HOME } from "./paths";

export const HARNESS_APPROVALS_FILE = "harness-approvals.json";
const VERSION = 1;

/** The sidecar's value, or null when there is no readable sidecar of this version (settings.json's copy then stands). */
export function readHarnessApprovalsSidecar(home = DEV3_HOME): boolean | null {
	try {
		const path = join(home, HARNESS_APPROVALS_FILE);
		if (!existsSync(path)) return null;
		const raw = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; enabled?: unknown };
		return raw?.version === VERSION && typeof raw.enabled === "boolean" ? raw.enabled : null;
	} catch {
		return null;
	}
}

/** Written on every settings save, off included, so turning approvals off is never undone by a stale copy. */
export function writeHarnessApprovalsSidecar(enabled: boolean, home = DEV3_HOME): void {
	mkdirSync(home, { recursive: true });
	const path = join(home, HARNESS_APPROVALS_FILE);
	writeFileSync(`${path}.tmp`, JSON.stringify({ version: VERSION, enabled }, null, 2));
	renameSync(`${path}.tmp`, path);
}

/** Whether approvals are on, read from disk at each turn's start: the sidecar, else an explicit `true` in settings.json. */
export function harnessApprovalsOn(home = DEV3_HOME): boolean {
	const sidecar = readHarnessApprovalsSidecar(home);
	if (sidecar !== null) return sidecar;
	try {
		return (JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { harnessApprovals?: unknown }).harnessApprovals === true;
	} catch {
		return false;
	}
}

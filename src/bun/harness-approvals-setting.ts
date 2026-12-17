/**
 * The global approvals toggle that preceded per-variant modes (H4b-2a). Nothing writes it any more; the one-time
 * import of legacy harness tasks reads it once, so a task the user ran with approvals on keeps asking
 * (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`). Its sidecar won over settings.json, as it did then.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEV3_HOME } from "./paths";

const SIDECAR_FILE = "harness-approvals.json";
const SIDECAR_VERSION = 1;

function readSidecar(home: string): boolean | null {
	try {
		const path = join(home, SIDECAR_FILE);
		if (!existsSync(path)) return null;
		const raw = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; enabled?: unknown };
		return raw?.version === SIDECAR_VERSION && typeof raw.enabled === "boolean" ? raw.enabled : null;
	} catch {
		return null;
	}
}

/** Whether the retired global toggle was on: the sidecar, else an explicit `true` in settings.json. */
export function legacyHarnessApprovalsOn(home = DEV3_HOME): boolean {
	const sidecar = readSidecar(home);
	if (sidecar !== null) return sidecar;
	try {
		return (JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { harnessApprovals?: unknown }).harnessApprovals === true;
	} catch {
		return false;
	}
}

/**
 * The token limits every dev3 chat runs on (`shared/harness-context-budget.ts`), in a file of their own: an older dev3
 * drops keys it does not know from `settings.json`. A chat's exception lives on its task or chat record.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type HarnessContextBudget, parseContextBudget } from "../../shared/harness-context-budget";
import { withFileLock } from "../file-lock";
import { DEV3_HOME } from "../paths";

export const CONTEXT_BUDGET_FILE = "harness-context-budget.json";
const defaultFile = () => join(DEV3_HOME, CONTEXT_BUDGET_FILE);

/** Missing, damaged or out of order reads as not set. */
export function readSharedBudget(file = defaultFile()): HarnessContextBudget | null {
	try {
		return parseContextBudget((JSON.parse(readFileSync(file, "utf8")) as { budget?: unknown } | null)?.budget);
	} catch {
		return null;
	}
}

function writeSharedBudget(budget: HarnessContextBudget | null, file: string): void {
	const temp = `${file}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify({ budget }, null, 2), { mode: 0o600 });
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

/** Runs `change` with the current set while no other dev3 may write it. */
export async function changeSharedBudget<T>(change: (current: HarnessContextBudget | null, write: (next: HarnessContextBudget | null) => void) => Promise<T>, file = defaultFile()): Promise<T> {
	mkdirSync(dirname(file), { recursive: true });
	return withFileLock(file, () => change(readSharedBudget(file), (next) => writeSharedBudget(next, file)));
}

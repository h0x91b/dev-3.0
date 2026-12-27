/**
 * The user's switches for what a coordinator settles itself, in a file of its own: an older dev3 drops keys it does not
 * know from `settings.json`, and a lost "off" would read as the default "on". No CLI command and no tool writes it.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type CoordinatorAutonomy, type DecisionKind, DEFAULT_DECISION_KINDS, parseDecisionKinds } from "../../shared/coordinator-autonomy";
import { withFileLock } from "../file-lock";
import { DEV3_HOME } from "../paths";

export const AUTONOMY_FILE = "coordinator-autonomy.json";
const defaultFile = () => join(DEV3_HOME, AUTONOMY_FILE);

/** Null when the file is damaged; a missing one is the default. */
function stored(file: string): CoordinatorAutonomy | null {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? { all: [...DEFAULT_DECISION_KINDS], boards: {} } : null;
	}
	try {
		const value = JSON.parse(text) as { all?: unknown; boards?: unknown } | null;
		const all = parseDecisionKinds(value?.all);
		const boards = value?.boards ?? {};
		if (!all || typeof boards !== "object" || Array.isArray(boards)) return null;
		// A board whose own list cannot be read asks about everything, rather than follow the wider one.
		return { all, boards: Object.fromEntries(Object.entries(boards).map(([id, kinds]) => [id, parseDecisionKinds(kinds) ?? []])) };
	} catch {
		return null;
	}
}

/** What cannot be read gives the coordinator nothing. */
export const readAutonomy = (file = defaultFile()): CoordinatorAutonomy => stored(file) ?? { all: [], boards: {} };

/** `projectId` null: for all boards. `kinds` null: that board follows all boards again. */
export async function saveAutonomy(projectId: string | null, kinds: readonly DecisionKind[] | null, file = defaultFile()): Promise<CoordinatorAutonomy> {
	mkdirSync(dirname(file), { recursive: true });
	return withFileLock(file, async () => {
		const next = readAutonomy(file);
		if (projectId === null) next.all = [...(kinds ?? [])];
		else if (kinds) next.boards[projectId] = [...kinds];
		else delete next.boards[projectId];
		const temp = `${file}.${randomUUID()}.tmp`;
		try {
			writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
			renameSync(temp, file);
		} catch (error) {
			rmSync(temp, { force: true });
			throw error;
		}
		return next;
	});
}

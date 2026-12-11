import { existsSync, readFileSync } from "node:fs";
import { projectTaskFiles, type StorageProject } from "./project-storage";

/**
 * The one way code outside the bun data layer reads a project's task records.
 *
 * A project keeps them in two files: `tasks.json` and the parallel
 * `harness-tasks.json` (`decisions/2026/12/09/own-harness-design.md`, D5). Every
 * direct reader goes through here so none of them can forget the second file —
 * `task-visibility-callers.test.ts` fails on a new direct parse of either.
 */

export type TaskRecordVisibility = "visible" | "all";

/** Whether `settings.json` under `dev3Home` turns the own-harness beta on. Read straight from disk, as the CLI has no host cache. */
export function ownHarnessEnabledSync(dev3Home: string): boolean {
	try {
		const parsed = JSON.parse(readFileSync(`${dev3Home}/settings.json`, "utf-8")) as { experimentalOwnHarness?: unknown };
		return parsed.experimentalOwnHarness === true;
	} catch {
		return false;
	}
}

function parseRecords<T>(file: string): T[] {
	const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
	return Array.isArray(parsed) ? (parsed as T[]) : [];
}

/**
 * A project's task records, or `null` when it has no task file at all.
 *
 * `"visible"` drops harness tasks unless the beta is on in `dev3Home`'s settings;
 * `"all"` keeps them, for readers that must never mistake a hidden task for a
 * missing one (doctor, storage switches). A broken `tasks.json` throws, as each
 * caller's direct parse used to; a broken `harness-tasks.json` contributes nothing,
 * so it can never take the ordinary board down with it.
 */
export function readProjectTaskRecordsSync<T extends object = Record<string, unknown>>(
	dev3Home: string,
	project: StorageProject,
	visibility: TaskRecordVisibility,
): T[] | null {
	const files = projectTaskFiles(dev3Home, project);
	const hasBoard = existsSync(files.board);
	// The file check first: most boards have no harness file, so settings.json is rarely parsed.
	const hasHarness = existsSync(files.harness) && (visibility === "all" || ownHarnessEnabledSync(dev3Home));
	if (!hasBoard && !hasHarness) return null;
	const records: T[] = hasBoard ? parseRecords<T>(files.board) : [];
	if (hasHarness) {
		try {
			for (const record of parseRecords<T>(files.harness)) records.push({ ...record, agentHost: "harness" });
		} catch {
			// unreadable harness file: the board still answers
		}
	}
	return records;
}

/**
 * The records `seq:N` names within one project: the tasks holding N now, or, only when
 * none does, the renumbered harness tasks that once held it (`Task.seqAliases`).
 */
export function recordsAnsweringToSeq<T extends { seq?: unknown; seqAliases?: unknown }>(records: T[], seq: number): T[] {
	const holders = records.filter((r) => r.seq === seq);
	if (holders.length > 0) return holders;
	return records.filter((r) => Array.isArray(r.seqAliases) && r.seqAliases.includes(seq));
}

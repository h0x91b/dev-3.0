import { existsSync, readFileSync } from "node:fs";
import { isDev3Variant } from "./dev3-agent";
import { projectTasksFile, type StorageProject } from "./project-storage";

/**
 * The one way code outside the bun data layer reads a project's task records, so none of them can forget that dev3
 * tasks are hidden while the own harness is off (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`) —
 * `task-visibility-callers.test.ts` fails on a new direct parse of `tasks.json`.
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

/**
 * A project's task records, or `null` when it has no task file at all.
 *
 * `"visible"` drops dev3 tasks unless the beta is on in `dev3Home`'s settings; `"all"` keeps them, for readers that
 * must never mistake a hidden task for a missing one (doctor, storage switches). A broken `tasks.json` throws, as each
 * caller's direct parse used to.
 */
export function readProjectTaskRecordsSync<T extends object = Record<string, unknown>>(
	dev3Home: string,
	project: StorageProject,
	visibility: TaskRecordVisibility,
): T[] | null {
	const file = projectTasksFile(dev3Home, project);
	if (!existsSync(file)) return null;
	const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
	const records = Array.isArray(parsed) ? (parsed as T[]) : [];
	if (visibility === "all" || !records.some((record) => isDev3Variant(record as { agentId?: string | null }))) return records;
	// Only a board holding a dev3 task pays for reading settings.json.
	return ownHarnessEnabledSync(dev3Home) ? records : records.filter((record) => !isDev3Variant(record as { agentId?: string | null }));
}

import { existsSync, readFileSync } from "node:fs";
import { readTaskIndex, taskFileIdentity, type TaskIdentity } from "./task-context-index";
import type { Task } from "./types";
import { isDev3Variant } from "./dev3-agent";
import { ownHarnessOn } from "./own-harness";
import { ownHarnessOptedOut } from "./own-harness-opt-out";
import { projectTasksFile, type StorageProject } from "./project-storage";

/**
 * The one way code outside the bun data layer reads a project's task records, so none of them can forget that dev3
 * tasks are hidden while the own harness is off (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`) —
 * `task-visibility-callers.test.ts` fails on a new direct parse of `tasks.json`.
 */

export type TaskRecordVisibility = "visible" | "all";

/** Whether dev3 Agent is on for this build and `dev3Home`. Read straight from disk, as the CLI has no host cache. */
export function ownHarnessEnabledSync(dev3Home: string): boolean {
	let choice: unknown;
	try {
		choice = (JSON.parse(readFileSync(`${dev3Home}/settings.json`, "utf-8")) as { experimentalOwnHarness?: unknown } | null)?.experimentalOwnHarness;
	} catch {
		// Missing or broken settings hold no choice, exactly as in the host's loader.
	}
	if (typeof choice !== "boolean" && ownHarnessOptedOut(dev3Home)) return false;
	return ownHarnessOn({ experimentalOwnHarness: choice });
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
	return visibility === "all" ? records : visibleTaskRecords(dev3Home, records);
}

function visibleTaskRecords<T extends object>(dev3Home: string, records: T[]): T[] {
	if (!records.some((record) => isDev3Variant(record as { agentId?: string | null }))) return records;
	// Only a board holding a dev3 task pays for reading settings.json.
	return ownHarnessEnabledSync(dev3Home) ? records : records.filter((record) => !isDev3Variant(record as { agentId?: string | null }));
}

type StoredTask = Task & Record<string, unknown>;
type Snapshot = { source: string; identities: TaskIdentity[]; full?: StoredTask[] };

// Shared by dispatch, socket discovery and offline commands in one CLI process.
// Cache unfiltered rows so a visibility toggle takes effect even without a save.
class CliTaskReader {
	private snapshots = new Map<string, Snapshot>();

	identities(home: string, project: StorageProject): TaskIdentity[] | null {
		const snapshot = this.read(home, project, false);
		return snapshot && visibleTaskRecords(home, snapshot.identities);
	}

	full(home: string, project: StorageProject): StoredTask[] | null {
		const tasks = this.read(home, project, true)?.full;
		return tasks ? visibleTaskRecords(home, tasks) : null;
	}

	private read(home: string, project: StorageProject, full: boolean): Snapshot | null {
		const file = projectTasksFile(home, project);
		let source: string;
		try {
			source = taskFileIdentity(file);
		} catch {
			return null;
		}
		const cached = this.snapshots.get(file);
		if (cached?.source === source && (!full || cached.full)) return cached;

		const identities = full ? null : readTaskIndex(file, source);
		let snapshot: Snapshot;
		if (identities) {
			snapshot = { source, identities };
		} else {
			const tasks = readProjectTaskRecordsSync<StoredTask>(home, project, "all");
			if (!tasks) return null;
			snapshot = { source, identities: tasks, full: tasks };
		}
		this.snapshots.set(file, snapshot);
		return snapshot;
	}
}

export const cliTasks = new CliTaskReader();
